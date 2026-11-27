// Package event cuida de eventos, tipos de ingresso e lotes.
package event

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/go-chi/chi/v5"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/organizer"
)

type Handler struct {
	store *Store
	audit *audit.Logger
}

func NewHandler(store *Store, auditLog *audit.Logger) *Handler {
	return &Handler{store: store, audit: auditLog}
}

// fail traduz os erros conhecidos do Store em respostas para a pessoa.
func (h *Handler) fail(w http.ResponseWriter, where string, err error) {
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Error(w, http.StatusNotFound, "not_found", "Não encontrado.")
	case errors.Is(err, ErrHasSales):
		httpx.Error(w, http.StatusConflict, "has_sales", "Não é possível apagar: já existem pedidos ou ingressos vendidos.")
	case errors.Is(err, ErrBelowSold):
		httpx.Error(w, http.StatusConflict, "below_sold", "A quantidade não pode ser menor que o total já vendido.")
	case errors.Is(err, ErrNoLots):
		httpx.Error(w, http.StatusConflict, "no_lots", "Crie pelo menos um lote de ingressos antes de publicar.")
	case errors.Is(err, ErrInvalidState):
		httpx.Error(w, http.StatusConflict, "invalid_state", "A situação atual do evento não permite esta ação.")
	default:
		httpx.Internal(w, where, err)
	}
}

func (h *Handler) log(r *http.Request, action, entity, id string) {
	user, _ := auth.UserFromContext(r.Context())
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: action, Entity: entity, EntityID: id, IP: httpx.ClientIP(r),
	})
}

// ---------- Eventos (produtor) ----------

type eventRequest struct {
	Title       string     `json:"title"`
	Description string     `json:"description"`
	VenueName   string     `json:"venue_name"`
	Address     string     `json:"address"`
	City        string     `json:"city"`
	State       string     `json:"state"`
	StartsAt    time.Time  `json:"starts_at"`
	EndsAt      *time.Time `json:"ends_at"`
	CoverImage  string     `json:"cover_image"`
	FeePayer    string     `json:"fee_payer"`
	// Opcional: padrão de 2 horas.
	TransferCutoffMinutes *int `json:"transfer_cutoff_minutes"`
}

var (
	stateRe = regexp.MustCompile(`^[A-Z]{2}$`)
	coverRe = regexp.MustCompile(`^/uploads/[a-f0-9]{32}\.(jpg|png|webp)$`)
)

// readEvent lê e valida os dados do evento. Em caso de erro, já responde e devolve false.
func readEvent(w http.ResponseWriter, r *http.Request) (EventInput, bool) {
	var req eventRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return EventInput{}, false
	}
	in := EventInput{
		Title:       strings.TrimSpace(req.Title),
		Description: strings.TrimSpace(req.Description),
		VenueName:   strings.TrimSpace(req.VenueName),
		Address:     strings.TrimSpace(req.Address),
		City:        strings.TrimSpace(req.City),
		State:       strings.ToUpper(strings.TrimSpace(req.State)),
		StartsAt:    req.StartsAt,
		EndsAt:      req.EndsAt,
		CoverImage:  req.CoverImage,
		FeePayer:    req.FeePayer,

		TransferCutoffMinutes: 120,
	}
	if req.TransferCutoffMinutes != nil {
		in.TransferCutoffMinutes = *req.TransferCutoffMinutes
	}
	var code, msg string
	switch {
	case !lenBetween(in.Title, 3, 120):
		code, msg = "invalid_title", "Dê um nome ao evento (de 3 a 120 caracteres)."
	case utf8.RuneCountInString(in.Description) > 5000:
		code, msg = "invalid_description", "A descrição pode ter até 5.000 caracteres."
	case !lenBetween(in.VenueName, 2, 120):
		code, msg = "invalid_venue", "Informe o nome do local."
	case !lenBetween(in.Address, 3, 200):
		code, msg = "invalid_address", "Informe o endereço do local."
	case !lenBetween(in.City, 2, 80):
		code, msg = "invalid_city", "Informe a cidade."
	case !stateRe.MatchString(in.State):
		code, msg = "invalid_state_uf", "Informe o estado com duas letras, como BA."
	case in.StartsAt.IsZero():
		code, msg = "invalid_starts_at", "Informe a data e a hora de início."
	case in.EndsAt != nil && !in.EndsAt.After(in.StartsAt):
		code, msg = "invalid_ends_at", "O término precisa ser depois do início."
	case in.CoverImage != "" && !coverRe.MatchString(in.CoverImage):
		code, msg = "invalid_cover", "Envie a imagem de capa novamente."
	case in.FeePayer != "buyer" && in.FeePayer != "organizer":
		code, msg = "invalid_fee_payer", "Escolha quem paga a taxa de serviço."
	case in.TransferCutoffMinutes < 0 || in.TransferCutoffMinutes > 10080:
		code, msg = "invalid_transfer_cutoff", "Escolha até quando os ingressos podem ser transferidos."
	default:
		return in, true
	}
	httpx.Invalid(w, code, msg)
	return EventInput{}, false
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	in, ok := readEvent(w, r)
	if !ok {
		return
	}
	e, err := h.store.Create(r.Context(), org.ID, in)
	if err != nil {
		h.fail(w, "criar evento", err)
		return
	}
	h.log(r, "event.create", "event", e.ID)
	httpx.JSON(w, http.StatusCreated, map[string]any{"event": e})
}

func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	in, ok := readEvent(w, r)
	if !ok {
		return
	}
	e, err := h.store.Update(r.Context(), org.ID, eventID, in)
	if err != nil {
		h.fail(w, "alterar evento", err)
		return
	}
	h.log(r, "event.update", "event", e.ID)
	httpx.JSON(w, http.StatusOK, map[string]any{"event": e})
}

func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	list, err := h.store.ListByOrganizer(r.Context(), org.ID)
	if err != nil {
		h.fail(w, "listar eventos", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"events": list})
}

func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	e, err := h.store.Get(r.Context(), org.ID, eventID)
	if err != nil {
		h.fail(w, "buscar evento", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"event": e})
}

func (h *Handler) Publish(w http.ResponseWriter, r *http.Request) {
	h.changeStatus(w, r, "event.publish", h.store.Publish)
}

func (h *Handler) Unpublish(w http.ResponseWriter, r *http.Request) {
	h.changeStatus(w, r, "event.unpublish", h.store.Unpublish)
}

func (h *Handler) changeStatus(w http.ResponseWriter, r *http.Request, action string,
	do func(ctx context.Context, organizerID, eventID string) error) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	if err := do(r.Context(), org.ID, eventID); err != nil {
		h.fail(w, action, err)
		return
	}
	h.log(r, action, "event", eventID)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Tipos de ingresso ----------

type ticketTypeRequest struct {
	Name        string `json:"name"`
	Description string `json:"description"`
}

func readTicketType(w http.ResponseWriter, r *http.Request) (name, description string, ok bool) {
	var req ticketTypeRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return "", "", false
	}
	name, description = strings.TrimSpace(req.Name), strings.TrimSpace(req.Description)
	if !lenBetween(name, 1, 60) {
		httpx.Invalid(w, "invalid_name", "Dê um nome ao tipo de ingresso, como Pista ou Camarote.")
		return "", "", false
	}
	if utf8.RuneCountInString(description) > 300 {
		httpx.Invalid(w, "invalid_description", "A descrição pode ter até 300 caracteres.")
		return "", "", false
	}
	return name, description, true
}

func (h *Handler) CreateTicketType(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	name, description, ok := readTicketType(w, r)
	if !ok {
		return
	}
	t, err := h.store.CreateTicketType(r.Context(), org.ID, eventID, name, description)
	if err != nil {
		h.fail(w, "criar tipo de ingresso", err)
		return
	}
	h.log(r, "ticket_type.create", "ticket_type", t.ID)
	httpx.JSON(w, http.StatusCreated, map[string]any{"ticket_type": t})
}

func (h *Handler) UpdateTicketType(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "ticketTypeID")
	if !ok {
		return
	}
	name, description, ok := readTicketType(w, r)
	if !ok {
		return
	}
	if err := h.store.UpdateTicketType(r.Context(), org.ID, id, name, description); err != nil {
		h.fail(w, "alterar tipo de ingresso", err)
		return
	}
	h.log(r, "ticket_type.update", "ticket_type", id)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) DeleteTicketType(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "ticketTypeID")
	if !ok {
		return
	}
	if err := h.store.DeleteTicketType(r.Context(), org.ID, id); err != nil {
		h.fail(w, "apagar tipo de ingresso", err)
		return
	}
	h.log(r, "ticket_type.delete", "ticket_type", id)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Lotes ----------

type lotRequest struct {
	Name       string     `json:"name"`
	PriceCents int        `json:"price_cents"`
	Quantity   int        `json:"quantity"`
	SalesStart *time.Time `json:"sales_start"`
	SalesEnd   *time.Time `json:"sales_end"`
}

const (
	maxPriceCents = 100_000_00 // R$ 100.000,00
	maxQuantity   = 100_000
)

func readLot(w http.ResponseWriter, r *http.Request) (LotInput, bool) {
	var req lotRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return LotInput{}, false
	}
	in := LotInput{
		Name: strings.TrimSpace(req.Name), PriceCents: req.PriceCents, Quantity: req.Quantity,
		SalesStart: req.SalesStart, SalesEnd: req.SalesEnd,
	}
	var code, msg string
	switch {
	case !lenBetween(in.Name, 1, 60):
		code, msg = "invalid_name", "Dê um nome ao lote, como 1º lote."
	case in.PriceCents < 0 || in.PriceCents > maxPriceCents:
		code, msg = "invalid_price", "Informe um preço válido. Use 0 para ingresso gratuito."
	case in.Quantity < 1 || in.Quantity > maxQuantity:
		code, msg = "invalid_quantity", "Informe a quantidade de ingressos do lote."
	case in.SalesStart != nil && in.SalesEnd != nil && !in.SalesEnd.After(*in.SalesStart):
		code, msg = "invalid_sales_window", "O fim das vendas precisa ser depois do início."
	default:
		return in, true
	}
	httpx.Invalid(w, code, msg)
	return LotInput{}, false
}

func (h *Handler) CreateLot(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	ticketTypeID, ok := httpx.PathUUID(w, r, "ticketTypeID")
	if !ok {
		return
	}
	in, ok := readLot(w, r)
	if !ok {
		return
	}
	l, err := h.store.CreateLot(r.Context(), org.ID, ticketTypeID, in)
	if err != nil {
		h.fail(w, "criar lote", err)
		return
	}
	h.log(r, "lot.create", "lot", l.ID)
	httpx.JSON(w, http.StatusCreated, map[string]any{"lot": l})
}

func (h *Handler) UpdateLot(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	lotID, ok := httpx.PathUUID(w, r, "lotID")
	if !ok {
		return
	}
	in, ok := readLot(w, r)
	if !ok {
		return
	}
	l, err := h.store.UpdateLot(r.Context(), org.ID, lotID, in)
	if err != nil {
		h.fail(w, "alterar lote", err)
		return
	}
	h.log(r, "lot.update", "lot", l.ID)
	httpx.JSON(w, http.StatusOK, map[string]any{"lot": l})
}

func (h *Handler) DeleteLot(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	lotID, ok := httpx.PathUUID(w, r, "lotID")
	if !ok {
		return
	}
	if err := h.store.DeleteLot(r.Context(), org.ID, lotID); err != nil {
		h.fail(w, "apagar lote", err)
		return
	}
	h.log(r, "lot.delete", "lot", lotID)
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Público ----------

// publicLot é o que o comprador vê: sem números de estoque, só se dá para comprar.
type publicLot struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	PriceCents int        `json:"price_cents"`
	State      string     `json:"state"` // on_sale, upcoming, ended, sold_out
	SalesStart *time.Time `json:"sales_start"`
	SalesEnd   *time.Time `json:"sales_end"`
}

type publicTicketType struct {
	ID          string      `json:"id"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Lots        []publicLot `json:"lots"`
}

func lotState(l Lot, now time.Time) string {
	switch {
	case l.Sold >= l.Quantity:
		return "sold_out"
	case l.SalesStart != nil && now.Before(*l.SalesStart):
		return "upcoming"
	case l.SalesEnd != nil && !now.Before(*l.SalesEnd):
		return "ended"
	default:
		return "on_sale"
	}
}

func (h *Handler) PublicList(w http.ResponseWriter, r *http.Request) {
	list, err := h.store.PublicList(r.Context())
	if err != nil {
		h.fail(w, "listar eventos públicos", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"events": list})
}

func (h *Handler) PublicGet(w http.ResponseWriter, r *http.Request) {
	e, err := h.store.PublicGet(r.Context(), chi.URLParam(r, "slug"))
	if err != nil {
		h.fail(w, "buscar evento público", err)
		return
	}
	now := time.Now()
	types := make([]publicTicketType, 0, len(e.TicketTypes))
	for _, t := range e.TicketTypes {
		pt := publicTicketType{ID: t.ID, Name: t.Name, Description: t.Description, Lots: make([]publicLot, 0, len(t.Lots))}
		for _, l := range t.Lots {
			pt.Lots = append(pt.Lots, publicLot{
				ID: l.ID, Name: l.Name, PriceCents: l.PriceCents, State: lotState(l, now),
				SalesStart: l.SalesStart, SalesEnd: l.SalesEnd,
			})
		}
		types = append(types, pt)
	}
	e.TicketTypes = nil
	httpx.JSON(w, http.StatusOK, map[string]any{"event": e, "ticket_types": types})
}

// ---------- Administração ----------

func (h *Handler) AdminList(w http.ResponseWriter, r *http.Request) {
	list, err := h.store.AdminList(r.Context())
	if err != nil {
		h.fail(w, "listar eventos (admin)", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"events": list})
}

func (h *Handler) AdminSuspend(w http.ResponseWriter, r *http.Request) { h.adminSuspend(w, r, true) }
func (h *Handler) AdminRestore(w http.ResponseWriter, r *http.Request) { h.adminSuspend(w, r, false) }

func (h *Handler) adminSuspend(w http.ResponseWriter, r *http.Request, suspended bool) {
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	if err := h.store.AdminSetSuspended(r.Context(), eventID, suspended); err != nil {
		h.fail(w, "suspender evento", err)
		return
	}
	action := "event.restore"
	if suspended {
		action = "event.suspend"
	}
	h.log(r, action, "event", eventID)
	w.WriteHeader(http.StatusNoContent)
}

func lenBetween(s string, min, max int) bool {
	n := utf8.RuneCountInString(s)
	return n >= min && n <= max
}
