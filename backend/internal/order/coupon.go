package order

import (
	"errors"
	"net/http"
	"regexp"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/organizer"
)

type Coupon struct {
	ID            string     `json:"id"`
	Code          string     `json:"code"`
	DiscountType  string     `json:"discount_type"`  // percent ou fixed
	DiscountValue int        `json:"discount_value"` // % ou centavos
	MaxUses       *int       `json:"max_uses"`
	Used          int        `json:"used"`
	ValidUntil    *time.Time `json:"valid_until"`
	Active        bool       `json:"active"`
}

const couponCols = `c.id, c.code, c.discount_type, c.discount_value, c.max_uses, c.used, c.valid_until, c.active`

func scanCoupon(row pgx.Row, c *Coupon) error {
	return row.Scan(&c.ID, &c.Code, &c.DiscountType, &c.DiscountValue, &c.MaxUses, &c.Used, &c.ValidUntil, &c.Active)
}

var codeRe = regexp.MustCompile(`^[A-Z0-9_-]{3,30}$`)

type couponRequest struct {
	Code          string     `json:"code"`
	DiscountType  string     `json:"discount_type"`
	DiscountValue int        `json:"discount_value"`
	MaxUses       *int       `json:"max_uses"`
	ValidUntil    *time.Time `json:"valid_until"`
}

// ListCoupons lista os cupons de um evento do produtor.
func (h *Handler) ListCoupons(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	rows, err := h.store.pool.Query(r.Context(),
		`SELECT `+couponCols+` FROM coupons c JOIN events e ON e.id = c.event_id
		 WHERE c.event_id = $1 AND e.organizer_id = $2 ORDER BY c.created_at DESC`, eventID, org.ID)
	if err != nil {
		httpx.Internal(w, "listar cupons", err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Coupon, error) {
		var c Coupon
		return c, scanCoupon(row, &c)
	})
	if err != nil {
		httpx.Internal(w, "listar cupons", err)
		return
	}
	if list == nil {
		list = []Coupon{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"coupons": list})
}

func (h *Handler) CreateCoupon(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	user, _ := auth.UserFromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	var req couponRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	code := strings.ToUpper(strings.TrimSpace(req.Code))
	switch {
	case !codeRe.MatchString(code):
		httpx.Invalid(w, "invalid_code", "O código deve ter de 3 a 30 letras ou números, sem espaços.")
		return
	case req.DiscountType == "percent" && (req.DiscountValue < 1 || req.DiscountValue > 100):
		httpx.Invalid(w, "invalid_discount", "O desconto em porcentagem deve ficar entre 1 e 100.")
		return
	case req.DiscountType == "fixed" && (req.DiscountValue < 1 || req.DiscountValue > maxDiscountCents):
		httpx.Invalid(w, "invalid_discount", "Informe o valor do desconto em reais.")
		return
	case req.DiscountType != "percent" && req.DiscountType != "fixed":
		httpx.Invalid(w, "invalid_discount_type", "Escolha desconto em porcentagem ou em reais.")
		return
	case req.MaxUses != nil && (*req.MaxUses < 1 || *req.MaxUses > 1_000_000):
		httpx.Invalid(w, "invalid_max_uses", "O limite de usos deve ser pelo menos 1.")
		return
	}

	var c Coupon
	err := scanCoupon(h.store.pool.QueryRow(r.Context(),
		`INSERT INTO coupons AS c (event_id, code, discount_type, discount_value, max_uses, valid_until)
		 SELECT e.id, $3, $4, $5, $6, $7 FROM events e WHERE e.id = $1 AND e.organizer_id = $2
		 RETURNING `+couponCols,
		eventID, org.ID, code, req.DiscountType, req.DiscountValue, req.MaxUses, req.ValidUntil), &c)
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return
	case errors.As(err, &pgErr) && pgErr.Code == "23505":
		httpx.Error(w, http.StatusConflict, "code_taken", "Já existe um cupom com este código neste evento.")
		return
	case err != nil:
		httpx.Internal(w, "criar cupom", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "coupon.create", Entity: "coupon", EntityID: c.ID, IP: httpx.ClientIP(r),
	})
	httpx.JSON(w, http.StatusCreated, map[string]any{"coupon": c})
}

const maxDiscountCents = 100_000_00

// SetCouponActive liga ou desliga um cupom. Cupons não são apagados para manter o histórico dos pedidos.
func (h *Handler) SetCouponActive(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	user, _ := auth.UserFromContext(r.Context())
	couponID, ok := httpx.PathUUID(w, r, "couponID")
	if !ok {
		return
	}
	var req struct {
		Active bool `json:"active"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	tag, err := h.store.pool.Exec(r.Context(),
		`UPDATE coupons c SET active = $3 FROM events e
		 WHERE e.id = c.event_id AND e.organizer_id = $2 AND c.id = $1`, couponID, org.ID, req.Active)
	if err != nil {
		httpx.Internal(w, "alterar cupom", err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "not_found", "Cupom não encontrado.")
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "coupon.set_active", Entity: "coupon", EntityID: couponID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"active": req.Active},
	})
	w.WriteHeader(http.StatusNoContent)
}
