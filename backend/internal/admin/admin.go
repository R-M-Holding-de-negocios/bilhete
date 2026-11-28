// Package admin reúne as telas de suporte da plataforma: pedidos (com estorno), pessoas, auditoria,
// webhooks e tarefas com falha. Também tem a exportação de dados pessoais (LGPD) de quem está logado.
package admin

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/payments"
)

// Refunder é a parte do módulo de pedidos que o estorno usa.
type Refunder interface {
	MarkRefunded(ctx context.Context, orderID string) (bool, error)
}

type Handler struct {
	pool   *pgxpool.Pool
	audit  *audit.Logger
	gw     payments.Gateway
	orders Refunder
}

func NewHandler(pool *pgxpool.Pool, auditLog *audit.Logger, gw payments.Gateway, orders Refunder) *Handler {
	return &Handler{pool: pool, audit: auditLog, gw: gw, orders: orders}
}

// likePattern escapa % e _ para a busca por texto.
func likePattern(q string) string {
	q = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.TrimSpace(q))
	return "%" + q + "%"
}

func limitParam(r *http.Request) int {
	n, err := strconv.Atoi(r.URL.Query().Get("limit"))
	if err != nil || n <= 0 || n > 200 {
		return 100
	}
	return n
}

func collect[T any](w http.ResponseWriter, where string, rows pgx.Rows, scan func(pgx.CollectableRow) (T, error)) ([]T, bool) {
	list, err := pgx.CollectRows(rows, scan)
	if err != nil {
		httpx.Internal(w, where, err)
		return nil, false
	}
	if list == nil {
		list = []T{}
	}
	return list, true
}

// ---------- Pedidos ----------

type Order struct {
	ID          string     `json:"id"`
	Status      string     `json:"status"`
	TotalCents  int        `json:"total_cents"`
	CreatedAt   time.Time  `json:"created_at"`
	PaidAt      *time.Time `json:"paid_at"`
	RefundedAt  *time.Time `json:"refunded_at"`
	BuyerName   string     `json:"buyer_name"`
	BuyerEmail  string     `json:"buyer_email"`
	EventTitle  string     `json:"event_title"`
	Organizer   string     `json:"organizer"`
	PayProvider string     `json:"payment_provider"`
	PayMethod   string     `json:"payment_method"`
	PayStatus   string     `json:"payment_status"`
}

// Orders lista pedidos, com filtro por situação e busca por id, e-mail, nome ou evento.
// Sem filtro, mostra primeiro os que precisam de estorno.
func (h *Handler) Orders(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	q := r.URL.Query().Get("q")
	rows, err := h.pool.Query(r.Context(),
		`SELECT o.id, o.status, o.total_cents, o.created_at, o.paid_at, o.refunded_at, u.name, u.email::text, e.title, g.name,
		        coalesce(p.provider, ''), coalesce(p.method, ''), coalesce(p.status, '')
		 FROM orders o
		 JOIN users u ON u.id = o.user_id
		 JOIN events e ON e.id = o.event_id
		 JOIN organizers g ON g.id = e.organizer_id
		 LEFT JOIN LATERAL (SELECT provider, method, status FROM payments WHERE order_id = o.id ORDER BY created_at DESC LIMIT 1) p ON true
		 WHERE ($1 = '' OR o.status = $1)
		   AND ($2 = '' OR o.id::text = $2 OR u.email ILIKE $3 OR u.name ILIKE $3 OR e.title ILIKE $3)
		 ORDER BY (o.status = 'needs_refund') DESC, o.created_at DESC
		 LIMIT $4`, status, strings.TrimSpace(q), likePattern(q), limitParam(r))
	if err != nil {
		httpx.Internal(w, "listar pedidos", err)
		return
	}
	list, ok := collect(w, "listar pedidos", rows, func(row pgx.CollectableRow) (Order, error) {
		var o Order
		return o, row.Scan(&o.ID, &o.Status, &o.TotalCents, &o.CreatedAt, &o.PaidAt, &o.RefundedAt, &o.BuyerName, &o.BuyerEmail,
			&o.EventTitle, &o.Organizer, &o.PayProvider, &o.PayMethod, &o.PayStatus)
	})
	if !ok {
		return
	}
	var needsRefund int
	_ = h.pool.QueryRow(r.Context(), `SELECT count(*) FROM orders WHERE status = 'needs_refund'`).Scan(&needsRefund)
	httpx.JSON(w, http.StatusOK, map[string]any{"orders": list, "needs_refund": needsRefund})
}

// Refund estorna um pedido pago (ou pago depois de expirar) no gateway e cancela os ingressos.
// O motivo é obrigatório e fica na auditoria.
func (h *Handler) Refund(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	var req struct {
		Reason string `json:"reason"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	reason := strings.TrimSpace(req.Reason)
	if len([]rune(reason)) < 5 || len(reason) > 500 {
		httpx.Invalid(w, "invalid_reason", "Escreva o motivo do estorno (pelo menos 5 caracteres).")
		return
	}
	status, rerr := h.refundOrder(r.Context(), orderID)
	if rerr != nil {
		rerr.write(w)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "admin.order_refund", Entity: "order", EntityID: orderID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"reason": reason, "previous_status": status}})
	httpx.JSON(w, http.StatusOK, map[string]any{"status": "refunded"})
}

// refundError é uma recusa do estorno, já com a resposta HTTP.
type refundError struct {
	status      int
	code, msg   string
	internalErr error
}

func (e *refundError) write(w http.ResponseWriter) {
	if e.internalErr != nil {
		httpx.Internal(w, "estornar", e.internalErr)
		return
	}
	httpx.Error(w, e.status, e.code, e.msg)
}

// refundOrder devolve o dinheiro pelo gateway (se houve cobrança) e cancela os ingressos.
// Devolve a situação anterior do pedido.
func (h *Handler) refundOrder(ctx context.Context, orderID string) (string, *refundError) {
	internal := func(err error) *refundError { return &refundError{internalErr: err} }
	var status, provider, externalID, payStatus string
	err := h.pool.QueryRow(ctx,
		`SELECT o.status, coalesce(p.provider, ''), coalesce(p.external_id, ''), coalesce(p.status, '')
		 FROM orders o
		 LEFT JOIN LATERAL (SELECT provider, external_id, status FROM payments
		                    WHERE order_id = o.id AND status IN ('confirmed', 'refunded') ORDER BY created_at DESC LIMIT 1) p ON true
		 WHERE o.id = $1`, orderID).Scan(&status, &provider, &externalID, &payStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", &refundError{status: http.StatusNotFound, code: "not_found", msg: "Pedido não encontrado."}
	}
	if err != nil {
		return "", internal(err)
	}
	if status != "paid" && status != "needs_refund" {
		return status, &refundError{status: http.StatusConflict, code: "not_refundable", msg: "Só pedidos pagos podem ser estornados."}
	}
	// Pedido gratuito não tem cobrança: só cancela os ingressos.
	if externalID != "" && payStatus != "refunded" {
		if provider != h.gw.Name() {
			return status, &refundError{status: http.StatusConflict, code: "wrong_gateway",
				msg: "Este pedido foi pago por outro meio de pagamento. Estorne por lá."}
		}
		if err := h.gw.Refund(ctx, externalID); err != nil {
			return status, &refundError{status: http.StatusBadGateway, code: "gateway_error",
				msg: "O meio de pagamento recusou o estorno: " + err.Error()}
		}
		if _, err := h.pool.Exec(ctx, `UPDATE payments SET status = 'refunded', updated_at = now() WHERE provider = $1 AND external_id = $2`,
			provider, externalID); err != nil {
			return status, internal(err)
		}
	}
	if _, err := h.orders.MarkRefunded(ctx, orderID); err != nil {
		return status, internal(err)
	}
	return status, nil
}

// ---------- Pessoas ----------

type User struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	IsAdmin   bool      `json:"is_platform_admin"`
	CreatedAt time.Time `json:"created_at"`
	Orders    int       `json:"paid_orders"`
	Roles     []string  `json:"roles"` // "Produtor X: admin"
}

func (h *Handler) Users(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query().Get("q")
	rows, err := h.pool.Query(r.Context(),
		`SELECT u.id, u.name, u.email::text, u.is_platform_admin, u.created_at,
		        (SELECT count(*) FROM orders WHERE user_id = u.id AND status = 'paid'),
		        coalesce((SELECT array_agg(g.name || ': ' || m.role ORDER BY g.name)
		                  FROM organizer_members m JOIN organizers g ON g.id = m.organizer_id WHERE m.user_id = u.id), '{}')
		 FROM users u
		 WHERE $1 = '' OR u.email ILIKE $2 OR u.name ILIKE $2
		 ORDER BY u.created_at DESC LIMIT $3`, strings.TrimSpace(q), likePattern(q), limitParam(r))
	if err != nil {
		httpx.Internal(w, "listar pessoas", err)
		return
	}
	list, ok := collect(w, "listar pessoas", rows, func(row pgx.CollectableRow) (User, error) {
		var u User
		return u, row.Scan(&u.ID, &u.Name, &u.Email, &u.IsAdmin, &u.CreatedAt, &u.Orders, &u.Roles)
	})
	if ok {
		httpx.JSON(w, http.StatusOK, map[string]any{"users": list})
	}
}

// ---------- Auditoria ----------

type AuditEntry struct {
	ID        int64           `json:"id"`
	CreatedAt time.Time       `json:"created_at"`
	UserEmail string          `json:"user_email"`
	Action    string          `json:"action"`
	Entity    string          `json:"entity"`
	EntityID  string          `json:"entity_id"`
	IP        string          `json:"ip"`
	Metadata  json.RawMessage `json:"metadata"`
}

// Audit mostra o registro de ações. Filtros: action (prefixo, ex.: "admin."), q (e-mail ou id da entidade).
func (h *Handler) Audit(w http.ResponseWriter, r *http.Request) {
	action := strings.TrimSpace(r.URL.Query().Get("action"))
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	rows, err := h.pool.Query(r.Context(),
		`SELECT a.id, a.created_at, coalesce(u.email::text, ''), a.action, a.entity, a.entity_id, a.ip, a.metadata
		 FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
		 WHERE ($1 = '' OR a.action LIKE $2)
		   AND ($3 = '' OR a.entity_id = $3 OR u.email ILIKE $4)
		 ORDER BY a.id DESC LIMIT $5`,
		action, strings.NewReplacer(`%`, `\%`, `_`, `\_`).Replace(action)+"%", q, likePattern(q), limitParam(r))
	if err != nil {
		httpx.Internal(w, "listar auditoria", err)
		return
	}
	list, ok := collect(w, "listar auditoria", rows, func(row pgx.CollectableRow) (AuditEntry, error) {
		var a AuditEntry
		return a, row.Scan(&a.ID, &a.CreatedAt, &a.UserEmail, &a.Action, &a.Entity, &a.EntityID, &a.IP, &a.Metadata)
	})
	if ok {
		httpx.JSON(w, http.StatusOK, map[string]any{"entries": list})
	}
}

// ---------- Operação: webhooks e tarefas ----------

type WebhookEvent struct {
	ID          int64      `json:"id"`
	Provider    string     `json:"provider"`
	EventID     string     `json:"event_id"`
	EventType   string     `json:"event_type"`
	ReceivedAt  time.Time  `json:"received_at"`
	ProcessedAt *time.Time `json:"processed_at"`
	Error       string     `json:"error"`
}

type FailedJob struct {
	ID        int64     `json:"id"`
	Kind      string    `json:"kind"`
	Attempts  int       `json:"attempts"`
	LastError string    `json:"last_error"`
	CreatedAt time.Time `json:"created_at"`
	Failed    bool      `json:"failed"` // desistida (true) ou ainda tentando
}

// Health mostra webhooks com problema ou recentes e tarefas que falharam.
func (h *Handler) Health(w http.ResponseWriter, r *http.Request) {
	ctx := r.Context()
	rows, err := h.pool.Query(ctx,
		`SELECT id, provider, event_id, event_type, received_at, processed_at, error FROM webhook_events
		 ORDER BY (processed_at IS NULL) DESC, received_at DESC LIMIT 50`)
	if err != nil {
		httpx.Internal(w, "listar webhooks", err)
		return
	}
	hooks, ok := collect(w, "listar webhooks", rows, func(row pgx.CollectableRow) (WebhookEvent, error) {
		var e WebhookEvent
		return e, row.Scan(&e.ID, &e.Provider, &e.EventID, &e.EventType, &e.ReceivedAt, &e.ProcessedAt, &e.Error)
	})
	if !ok {
		return
	}
	rows, err = h.pool.Query(ctx,
		`SELECT id, kind, attempts, last_error, created_at, failed_at IS NOT NULL FROM jobs
		 WHERE done_at IS NULL AND (failed_at IS NOT NULL OR attempts > 0)
		 ORDER BY created_at DESC LIMIT 50`)
	if err != nil {
		httpx.Internal(w, "listar tarefas", err)
		return
	}
	jobs, ok := collect(w, "listar tarefas", rows, func(row pgx.CollectableRow) (FailedJob, error) {
		var j FailedJob
		return j, row.Scan(&j.ID, &j.Kind, &j.Attempts, &j.LastError, &j.CreatedAt, &j.Failed)
	})
	if !ok {
		return
	}
	var pendingHooks, queued int
	_ = h.pool.QueryRow(ctx, `SELECT count(*) FROM webhook_events WHERE processed_at IS NULL`).Scan(&pendingHooks)
	_ = h.pool.QueryRow(ctx, `SELECT count(*) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL`).Scan(&queued)
	httpx.JSON(w, http.StatusOK, map[string]any{
		"webhooks": hooks, "jobs": jobs, "unprocessed_webhooks": pendingHooks, "queued_jobs": queued,
		"gateway": h.gw.Name(),
	})
}

// RetryJob põe de novo na fila uma tarefa que desistiu (ex.: e-mail que o SMTP recusou).
func (h *Handler) RetryJob(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, err := strconv.ParseInt(chi.URLParam(r, "jobID"), 10, 64)
	if err != nil {
		httpx.Error(w, http.StatusNotFound, "not_found", "Tarefa não encontrada.")
		return
	}
	tag, err := h.pool.Exec(r.Context(),
		`UPDATE jobs SET failed_at = NULL, attempts = 0, run_at = now() WHERE id = $1 AND failed_at IS NOT NULL`, id)
	if err != nil {
		httpx.Internal(w, "repetir tarefa", err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusNotFound, "not_found", "Tarefa não encontrada ou não falhou.")
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "admin.job_retry", Entity: "job",
		EntityID: strconv.FormatInt(id, 10), IP: httpx.ClientIP(r)})
	w.WriteHeader(http.StatusNoContent)
}
