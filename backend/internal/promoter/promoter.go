// Package promoter cuida dos promoters: cadastro pelo produtor, link de divulgação e painel com vendas e comissões.
// A comissão em si nasce no pagamento (pacote order).
package promoter

import (
	"errors"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/event"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/organizer"
)

type Handler struct {
	pool      *pgxpool.Pool
	audit     *audit.Logger
	appOrigin string
}

func NewHandler(pool *pgxpool.Pool, auditLog *audit.Logger, appOrigin string) *Handler {
	return &Handler{pool: pool, audit: auditLog, appOrigin: appOrigin}
}

type Stats struct {
	PaidOrders      int `json:"paid_orders"`
	Tickets         int `json:"tickets"`
	SalesCents      int `json:"sales_cents"`      // base das comissões (ingressos menos desconto)
	PendingCents    int `json:"pending_cents"`    // comissão a liberar
	ReleasedCents   int `json:"released_cents"`   // comissão liberada (o produtor paga por fora)
	CancelledOrders int `json:"cancelled_orders"` // vendas estornadas
}

type Promoter struct {
	ID            string    `json:"id"`
	EventID       string    `json:"event_id"`
	EventTitle    string    `json:"event_title"`
	EventSlug     string    `json:"event_slug"`
	EventStartsAt time.Time `json:"event_starts_at"`
	Name          string    `json:"name"`
	Email         string    `json:"email"`
	Code          string    `json:"code"`
	CommissionBPS int       `json:"commission_bps"`
	Active        bool      `json:"active"`
	Link          string    `json:"link"`
	OrganizerName string    `json:"organizer_name,omitempty"`
	Stats         Stats     `json:"stats"`
}

const promoterSelect = `SELECT p.id, p.event_id, e.title, e.slug, e.starts_at, p.name, p.email, p.code, p.commission_bps, p.active,
	org.name,
	count(c.id) FILTER (WHERE c.status <> 'cancelled')::int,
	coalesce((SELECT sum(i.quantity) FROM order_items i JOIN commissions c2 ON c2.order_id = i.order_id
	          WHERE c2.promoter_id = p.id AND c2.status <> 'cancelled'), 0)::int,
	coalesce(sum(c.base_cents) FILTER (WHERE c.status <> 'cancelled'), 0)::int,
	coalesce(sum(c.amount_cents) FILTER (WHERE c.status = 'pending'), 0)::int,
	coalesce(sum(c.amount_cents) FILTER (WHERE c.status = 'released'), 0)::int,
	count(c.id) FILTER (WHERE c.status = 'cancelled')::int
	FROM promoters p
	JOIN events e ON e.id = p.event_id
	JOIN organizers org ON org.id = e.organizer_id
	LEFT JOIN commissions c ON c.promoter_id = p.id`

const promoterGroup = ` GROUP BY p.id, e.id, org.id`

func (h *Handler) scan(row pgx.Row, p *Promoter) error {
	err := row.Scan(&p.ID, &p.EventID, &p.EventTitle, &p.EventSlug, &p.EventStartsAt, &p.Name, &p.Email, &p.Code,
		&p.CommissionBPS, &p.Active, &p.OrganizerName,
		&p.Stats.PaidOrders, &p.Stats.Tickets, &p.Stats.SalesCents, &p.Stats.PendingCents, &p.Stats.ReleasedCents,
		&p.Stats.CancelledOrders)
	p.Link = h.appOrigin + "/e/" + p.EventSlug + "?p=" + p.Code
	return err
}

func (h *Handler) list(r *http.Request, where string, args ...any) ([]Promoter, error) {
	rows, err := h.pool.Query(r.Context(), promoterSelect+" WHERE "+where+promoterGroup+" ORDER BY e.starts_at DESC, p.name", args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []Promoter{}
	for rows.Next() {
		var p Promoter
		if err := h.scan(rows, &p); err != nil {
			return nil, err
		}
		list = append(list, p)
	}
	return list, rows.Err()
}

// ---------- Produtor ----------

// List mostra os promoters de todos os eventos do produtor.
func (h *Handler) List(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	list, err := h.list(r, "e.organizer_id = $1", org.ID)
	if err != nil {
		httpx.Internal(w, "listar promoters", err)
		return
	}
	for i := range list {
		list[i].OrganizerName = ""
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"promoters": list})
}

type promoterRequest struct {
	Name          string `json:"name"`
	Email         string `json:"email"`
	Code          string `json:"code"`
	CommissionBPS int    `json:"commission_bps"`
	Active        *bool  `json:"active"`
}

var codeRe = regexp.MustCompile(`^[a-z0-9-]{3,30}$`)

func readPromoter(w http.ResponseWriter, r *http.Request) (promoterRequest, bool) {
	var req promoterRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return req, false
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))
	req.Code = strings.ToLower(strings.TrimSpace(req.Code))
	if req.Code == "" {
		req.Code = event.Slugify(req.Name)
		if len(req.Code) > 30 {
			req.Code = strings.Trim(req.Code[:30], "-")
		}
	}
	addr, mailErr := mail.ParseAddress(req.Email)
	switch {
	case utf8.RuneCountInString(req.Name) < 2 || utf8.RuneCountInString(req.Name) > 80:
		httpx.Invalid(w, "invalid_name", "Informe o nome do promoter.")
	case mailErr != nil || addr.Address != req.Email:
		httpx.Invalid(w, "invalid_email", "Informe o e-mail do promoter. É com ele que o promoter vê o próprio painel.")
	case !codeRe.MatchString(req.Code):
		httpx.Invalid(w, "invalid_code", "O código do link deve ter de 3 a 30 letras minúsculas, números ou traços.")
	case req.CommissionBPS < 0 || req.CommissionBPS > 10000:
		httpx.Invalid(w, "invalid_commission", "A comissão deve ficar entre 0% e 100%.")
	default:
		return req, true
	}
	return req, false
}

func (h *Handler) conflict(w http.ResponseWriter, err error, where string) {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		if strings.Contains(pgErr.ConstraintName, "email") {
			httpx.Error(w, http.StatusConflict, "email_taken", "Este e-mail já é promoter deste evento.")
		} else {
			httpx.Error(w, http.StatusConflict, "code_taken", "Este código de link já está em uso neste evento.")
		}
		return
	}
	httpx.Internal(w, where, err)
}

func (h *Handler) Create(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	user, _ := auth.UserFromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	req, ok := readPromoter(w, r)
	if !ok {
		return
	}
	var id string
	err := h.pool.QueryRow(r.Context(),
		`INSERT INTO promoters (event_id, name, email, code, commission_bps)
		 SELECT e.id, $3, $4, $5, $6 FROM events e WHERE e.id = $1 AND e.organizer_id = $2 RETURNING id`,
		eventID, org.ID, req.Name, req.Email, req.Code, req.CommissionBPS).Scan(&id)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return
	}
	if err != nil {
		h.conflict(w, err, "criar promoter")
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "promoter.create", Entity: "promoter", EntityID: id,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"code": req.Code, "commission_bps": req.CommissionBPS}})
	h.respondOne(w, r, id, http.StatusCreated)
}

func (h *Handler) respondOne(w http.ResponseWriter, r *http.Request, id string, status int) {
	list, err := h.list(r, "p.id = $1", id)
	if err != nil || len(list) == 0 {
		httpx.Internal(w, "buscar promoter", err)
		return
	}
	list[0].OrganizerName = ""
	httpx.JSON(w, status, map[string]any{"promoter": list[0]})
}

// Update altera nome, e-mail, código, comissão (vale para as próximas vendas) e se o link está ativo.
func (h *Handler) Update(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	user, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "promoterID")
	if !ok {
		return
	}
	req, ok := readPromoter(w, r)
	if !ok {
		return
	}
	active := true
	if req.Active != nil {
		active = *req.Active
	}
	tag, err := h.pool.Exec(r.Context(),
		`UPDATE promoters p SET name = $3, email = $4, code = $5, commission_bps = $6, active = $7, updated_at = now()
		 FROM events e WHERE e.id = p.event_id AND e.organizer_id = $2 AND p.id = $1`,
		id, org.ID, req.Name, req.Email, req.Code, req.CommissionBPS, active)
	if err != nil {
		h.conflict(w, err, "alterar promoter")
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "not_found", "Promoter não encontrado.")
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "promoter.update", Entity: "promoter", EntityID: id,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"code": req.Code, "commission_bps": req.CommissionBPS, "active": active}})
	h.respondOne(w, r, id, http.StatusOK)
}

// ---------- Painel do promoter ----------

type Sale struct {
	CreatedAt    time.Time `json:"created_at"`
	EventTitle   string    `json:"event_title"`
	Tickets      int       `json:"tickets"`
	BaseCents    int       `json:"base_cents"`
	AmountCents  int       `json:"amount_cents"`
	Status       string    `json:"status"`
	ReleaseAt    time.Time `json:"release_at"`
	BuyerInitial string    `json:"buyer"` // só o primeiro nome, por privacidade
}

// Mine é o painel de quem é promoter: links, vendas e comissões, pelo e-mail da conta.
func (h *Handler) Mine(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	list, err := h.list(r, "p.email = $1", user.Email)
	if err != nil {
		httpx.Internal(w, "painel do promoter", err)
		return
	}
	rows, err := h.pool.Query(r.Context(),
		`SELECT c.created_at, e.title,
		        coalesce((SELECT sum(quantity) FROM order_items WHERE order_id = c.order_id), 0)::int,
		        c.base_cents, c.amount_cents, c.status, c.release_at, split_part(u.name, ' ', 1)
		 FROM commissions c
		 JOIN promoters p ON p.id = c.promoter_id
		 JOIN events e ON e.id = p.event_id
		 JOIN orders o ON o.id = c.order_id
		 JOIN users u ON u.id = o.user_id
		 WHERE p.email = $1 ORDER BY c.created_at DESC LIMIT 200`, user.Email)
	if err != nil {
		httpx.Internal(w, "vendas do promoter", err)
		return
	}
	sales, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Sale, error) {
		var s Sale
		return s, row.Scan(&s.CreatedAt, &s.EventTitle, &s.Tickets, &s.BaseCents, &s.AmountCents, &s.Status, &s.ReleaseAt, &s.BuyerInitial)
	})
	if err != nil {
		httpx.Internal(w, "vendas do promoter", err)
		return
	}
	if sales == nil {
		sales = []Sale{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"promoters": list, "sales": sales})
}
