// Package order cuida de preço, pedidos, reserva de estoque, cupons e emissão de ingressos.
package order

import (
	"errors"
	"net/http"
	"strconv"
	"strings"

	"github.com/google/uuid"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/payments"
)

type Handler struct {
	store        *Store
	audit        *audit.Logger
	gw           payments.Gateway
	webhookToken string // token que o gateway manda no cabeçalho do webhook
}

func NewHandler(store *Store, auditLog *audit.Logger, gw payments.Gateway, webhookToken string) *Handler {
	return &Handler{store: store, audit: auditLog, gw: gw, webhookToken: webhookToken}
}

func (h *Handler) fail(w http.ResponseWriter, where string, err error) {
	var lotErr *LotUnavailableError
	switch {
	case errors.As(err, &lotErr):
		httpx.Error(w, http.StatusConflict, "lot_unavailable",
			"O lote "+lotErr.Lot+" não está mais disponível na quantidade escolhida.")
	case errors.Is(err, ErrEventClosed):
		httpx.Error(w, http.StatusConflict, "event_closed", "Este evento não está à venda no momento.")
	case errors.Is(err, ErrCouponInvalid):
		httpx.Invalid(w, "coupon_invalid", "Cupom inválido ou esgotado.")
	case errors.Is(err, ErrTooManyPending):
		httpx.Error(w, http.StatusConflict, "too_many_pending",
			"Você tem pedidos aguardando pagamento. Conclua ou cancele um deles antes de fazer outro.")
	case errors.Is(err, ErrNotPending):
		httpx.Error(w, http.StatusConflict, "not_pending", "Este pedido não está mais aguardando pagamento.")
	case errors.Is(err, ErrNotFound):
		httpx.Error(w, http.StatusNotFound, "not_found", "Pedido não encontrado.")
	case errors.Is(err, ErrNoWallet):
		httpx.Error(w, http.StatusConflict, "payments_not_ready",
			"Este produtor ainda não está habilitado para receber pagamentos. Tente mais tarde.")
	default:
		httpx.Internal(w, where, err)
	}
}

type cartRequest struct {
	EventID string `json:"event_id"`
	Items   []struct {
		LotID    string `json:"lot_id"`
		Quantity int    `json:"quantity"`
	} `json:"items"`
	CouponCode string `json:"coupon_code"`
	// Código do promoter que trouxe o comprador (link ?p=codigo). Opcional; código inválido é ignorado.
	PromoterCode string `json:"promoter_code"`
}

// readCart lê e valida o carrinho. Em caso de erro, já responde e devolve false.
func readCart(w http.ResponseWriter, r *http.Request) (eventID string, items []ItemInput, coupon, promoter string, ok bool) {
	var req cartRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	if _, err := uuid.Parse(req.EventID); err != nil {
		httpx.Invalid(w, "invalid_event", "Evento inválido.")
		return
	}
	seen := make(map[string]bool, len(req.Items))
	total := 0
	for _, it := range req.Items {
		if _, err := uuid.Parse(it.LotID); err != nil || seen[it.LotID] || it.Quantity < 1 {
			httpx.Invalid(w, "invalid_items", "Seleção de ingressos inválida.")
			return
		}
		seen[it.LotID] = true
		total += it.Quantity
		items = append(items, ItemInput{LotID: it.LotID, Quantity: it.Quantity})
	}
	if total == 0 {
		httpx.Invalid(w, "empty_cart", "Escolha pelo menos um ingresso.")
		return
	}
	if total > MaxTicketsPerOrder {
		httpx.Invalid(w, "too_many_tickets", "Cada pedido pode ter até 10 ingressos.")
		return
	}
	if len(req.CouponCode) > 40 {
		httpx.Invalid(w, "coupon_invalid", "Cupom inválido ou esgotado.")
		return
	}
	if len(req.PromoterCode) > 30 {
		req.PromoterCode = ""
	}
	return req.EventID, items, req.CouponCode, strings.ToLower(strings.TrimSpace(req.PromoterCode)), true
}

// Quote calcula o preço do carrinho sem reservar nada. Não exige login.
func (h *Handler) Quote(w http.ResponseWriter, r *http.Request) {
	eventID, items, coupon, _, ok := readCart(w, r)
	if !ok {
		return
	}
	quote, err := h.store.Quote(r.Context(), eventID, items, coupon)
	if err != nil {
		h.fail(w, "calcular preço", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"quote": quote})
}

// Create reserva os ingressos e cria o pedido.
func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	eventID, items, coupon, promoter, ok := readCart(w, r)
	if !ok {
		return
	}
	orderID, err := h.store.Create(r.Context(), user.ID, eventID, items, coupon, promoter)
	if err != nil {
		h.fail(w, "criar pedido", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "order.create", Entity: "order", EntityID: orderID, IP: httpx.ClientIP(r),
	})
	h.respondOrder(w, r, user.ID, orderID, http.StatusCreated)
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	h.respondOrder(w, r, user.ID, orderID, http.StatusOK)
}

func (h *Handler) respondOrder(w http.ResponseWriter, r *http.Request, userID, orderID string, status int) {
	o, err := h.store.Get(r.Context(), userID, orderID)
	if err != nil {
		h.fail(w, "buscar pedido", err)
		return
	}
	httpx.JSON(w, status, map[string]any{"order": o})
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	all := r.URL.Query().Get("all") == "1"
	list, hasMore, hidden, err := h.store.ListByUser(r.Context(), user.ID, offset, all)
	if err != nil {
		h.fail(w, "listar pedidos", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"orders": list, "has_more": hasMore, "hidden": hidden})
}

func (h *Handler) Cancel(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	if err := h.store.Cancel(r.Context(), user.ID, orderID); err != nil {
		h.fail(w, "cancelar pedido", err)
		return
	}
	h.cancelCharges(r.Context(), []string{orderID})
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "order.cancel", Entity: "order", EntityID: orderID, IP: httpx.ClientIP(r),
	})
	h.respondOrder(w, r, user.ID, orderID, http.StatusOK)
}

func (h *Handler) Tickets(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	list, err := h.store.TicketsByUser(r.Context(), user.ID)
	if err != nil {
		h.fail(w, "listar ingressos", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"tickets": list})
}
