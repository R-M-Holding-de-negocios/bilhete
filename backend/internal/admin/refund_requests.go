package admin

// Pedido de cancelamento: o comprador pede pelo site, a equipe aprova (estorno) ou recusa com uma resposta.
// A regra de quem tem direito (7 dias, taxa de serviço) ainda é decisão jurídica (PENDENCIAS N8):
// por isso a decisão é sempre de uma pessoa da equipe, com o que precisa para decidir na tela.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/jobs"
	"ticketfoco/internal/mail"
	"ticketfoco/internal/monitor"
)

// JobRefundDecided avisa o comprador por e-mail que o pedido de cancelamento foi aprovado ou recusado.
const JobRefundDecided = "refund_request_decided_email"

// JobRefundNew avisa a equipe que chegou um pedido de cancelamento.
const JobRefundNew = "refund_request_new_email"

func decodeText(w http.ResponseWriter, r *http.Request, field string) (string, bool) {
	var req map[string]string
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return "", false
	}
	return strings.TrimSpace(req[field]), true
}

func validText(s string) bool { return len([]rune(s)) >= 5 && len(s) <= 500 }

// ---------- Comprador ----------

// RequestRefund abre um pedido de cancelamento para uma compra paga, antes do evento.
func (h *Handler) RequestRefund(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	reason, ok := decodeText(w, r, "reason")
	if !ok {
		return
	}
	if !validText(reason) {
		httpx.Invalid(w, "invalid_reason", "Conte o motivo do cancelamento (de 5 a 500 caracteres).")
		return
	}
	ctx := r.Context()
	var status string
	var started, used, elsewhere, transferring bool
	err := h.pool.QueryRow(ctx,
		`SELECT o.status, e.starts_at <= now(),
		        EXISTS (SELECT 1 FROM tickets WHERE order_id = o.id AND status = 'used'),
		        EXISTS (SELECT 1 FROM tickets WHERE order_id = o.id AND holder_user_id <> o.user_id),
		        EXISTS (SELECT 1 FROM ticket_transfers tr JOIN tickets t ON t.id = tr.ticket_id
		                WHERE t.order_id = o.id AND tr.status = 'pending')
		 FROM orders o JOIN events e ON e.id = o.event_id
		 WHERE o.id = $1 AND o.user_id = $2`, orderID, user.ID).Scan(&status, &started, &used, &elsewhere, &transferring)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Pedido não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "pedir cancelamento", err)
		return
	}
	switch {
	case status != "paid":
		httpx.Error(w, http.StatusConflict, "not_refundable", "Só compras pagas podem ter o cancelamento pedido.")
	case started:
		httpx.Error(w, http.StatusConflict, "event_started", "O evento já começou: não dá mais para pedir o cancelamento pelo site.")
	case used:
		httpx.Error(w, http.StatusConflict, "ticket_used", "Um ingresso desta compra já foi usado na entrada.")
	case elsewhere:
		httpx.Error(w, http.StatusConflict, "ticket_transferred",
			"Um ingresso desta compra foi transferido para outra pessoa. Fale com a gente pelo e-mail de contato.")
	case transferring:
		httpx.Error(w, http.StatusConflict, "transfer_pending", "Cancele a transferência em andamento antes de pedir o cancelamento.")
	default:
		var id string
		err = h.pool.QueryRow(ctx,
			`INSERT INTO refund_requests (order_id, user_id, reason) VALUES ($1, $2, $3) RETURNING id`,
			orderID, user.ID, reason).Scan(&id)
		var pgErr *pgconn.PgError
		if errors.As(err, &pgErr) && pgErr.Code == "23505" {
			httpx.Error(w, http.StatusConflict, "already_requested", "O cancelamento desta compra já foi pedido e está em análise.")
			return
		}
		if err != nil {
			httpx.Internal(w, "pedir cancelamento", err)
			return
		}
		if err := jobs.Enqueue(ctx, h.pool, JobRefundNew, map[string]string{"request_id": id}); err != nil {
			slog.Error("avisar a equipe do pedido de cancelamento", "err", err)
		}
		h.audit.Log(ctx, audit.Entry{UserID: user.ID, Action: "order.refund_request", Entity: "order", EntityID: orderID,
			IP: httpx.ClientIP(r), Metadata: map[string]any{"request_id": id}})
		httpx.JSON(w, http.StatusCreated, map[string]any{"status": "open"})
	}
}

// WithdrawRefund desiste do pedido de cancelamento em análise.
func (h *Handler) WithdrawRefund(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	tag, err := h.pool.Exec(r.Context(),
		`UPDATE refund_requests SET status = 'withdrawn', decided_at = now()
		 WHERE order_id = $1 AND user_id = $2 AND status = 'open' AND decided_by IS NULL`, orderID, user.ID)
	if err != nil {
		httpx.Internal(w, "desistir do cancelamento", err)
		return
	}
	if tag.RowsAffected() == 0 {
		httpx.Error(w, http.StatusConflict, "not_open", "Não há pedido de cancelamento em análise para esta compra.")
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "order.refund_withdraw", Entity: "order", EntityID: orderID,
		IP: httpx.ClientIP(r)})
	w.WriteHeader(http.StatusNoContent)
}

// ---------- Equipe ----------

type RefundRequest struct {
	ID          string     `json:"id"`
	Status      string     `json:"status"`
	Reason      string     `json:"reason"`
	Response    string     `json:"response"`
	CreatedAt   time.Time  `json:"created_at"`
	DecidedAt   *time.Time `json:"decided_at"`
	DecidedBy   string     `json:"decided_by"`
	OrderID     string     `json:"order_id"`
	OrderStatus string     `json:"order_status"`
	TotalCents  int        `json:"total_cents"`
	FeeCents    int        `json:"fee_cents"`
	FeePayer    string     `json:"fee_payer"`
	PaidAt      *time.Time `json:"paid_at"`
	Method      string     `json:"method"`
	EventTitle  string     `json:"event_title"`
	EventStarts time.Time  `json:"event_starts_at"`
	Organizer   string     `json:"organizer"`
	BuyerName   string     `json:"buyer_name"`
	BuyerEmail  string     `json:"buyer_email"`
	Tickets     int        `json:"tickets"`
	TicketsUsed int        `json:"tickets_used"`
}

// RefundRequests lista os pedidos de cancelamento: os em análise (padrão, mais antigos primeiro) ou todos.
func (h *Handler) RefundRequests(w http.ResponseWriter, r *http.Request) {
	open := r.URL.Query().Get("status") != "all"
	rows, err := h.pool.Query(r.Context(),
		`SELECT rr.id, rr.status, rr.reason, rr.response, rr.created_at, rr.decided_at, coalesce(du.name, ''),
		        o.id, o.status, o.total_cents, o.fee_cents, o.fee_payer, o.paid_at,
		        coalesce((SELECT method FROM payments WHERE order_id = o.id AND status IN ('confirmed', 'refunded')
		                  ORDER BY created_at DESC LIMIT 1), ''),
		        e.title, e.starts_at, g.name, u.name, u.email::text,
		        (SELECT count(*) FROM tickets WHERE order_id = o.id),
		        (SELECT count(*) FROM tickets WHERE order_id = o.id AND status = 'used')
		 FROM refund_requests rr
		 JOIN orders o ON o.id = rr.order_id
		 JOIN events e ON e.id = o.event_id
		 JOIN organizers g ON g.id = e.organizer_id
		 JOIN users u ON u.id = rr.user_id
		 LEFT JOIN users du ON du.id = rr.decided_by
		 WHERE NOT $1 OR rr.status = 'open'
		 ORDER BY CASE WHEN $1 THEN rr.created_at END ASC, rr.created_at DESC
		 LIMIT 200`, open)
	if err != nil {
		httpx.Internal(w, "listar cancelamentos", err)
		return
	}
	list, ok := collect(w, "listar cancelamentos", rows, func(row pgx.CollectableRow) (RefundRequest, error) {
		var x RefundRequest
		return x, row.Scan(&x.ID, &x.Status, &x.Reason, &x.Response, &x.CreatedAt, &x.DecidedAt, &x.DecidedBy,
			&x.OrderID, &x.OrderStatus, &x.TotalCents, &x.FeeCents, &x.FeePayer, &x.PaidAt, &x.Method,
			&x.EventTitle, &x.EventStarts, &x.Organizer, &x.BuyerName, &x.BuyerEmail, &x.Tickets, &x.TicketsUsed)
	})
	if !ok {
		return
	}
	var openCount int
	if err := h.pool.QueryRow(r.Context(), `SELECT count(*) FROM refund_requests WHERE status = 'open'`).Scan(&openCount); err != nil {
		httpx.Internal(w, "listar cancelamentos", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"requests": list, "open": openCount})
}

// ApproveRefund aprova: estorna a compra pelo mesmo caminho do estorno manual e avisa o comprador.
func (h *Handler) ApproveRefund(w http.ResponseWriter, r *http.Request) {
	admin, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "requestID")
	if !ok {
		return
	}
	response, ok := decodeText(w, r, "response")
	if !ok {
		return
	}
	if len(response) > 500 {
		httpx.Invalid(w, "invalid_response", "A mensagem para o comprador pode ter até 500 caracteres.")
		return
	}
	ctx := r.Context()
	// Reserva a decisão: duas pessoas da equipe clicando ao mesmo tempo não estornam duas vezes.
	var orderID string
	err := h.pool.QueryRow(ctx,
		`UPDATE refund_requests SET decided_by = $2, decided_at = now()
		 WHERE id = $1 AND status = 'open' AND decided_by IS NULL RETURNING order_id`, id, admin.ID).Scan(&orderID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusConflict, "not_open", "Este pedido de cancelamento já foi resolvido.")
		return
	}
	if err != nil {
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	release := func() {
		_, _ = h.pool.Exec(context.WithoutCancel(ctx),
			`UPDATE refund_requests SET decided_by = NULL, decided_at = NULL WHERE id = $1 AND status = 'open'`, id)
	}
	var used, elsewhere bool
	if err := h.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM tickets WHERE order_id = $1 AND status = 'used'),
		        EXISTS (SELECT 1 FROM tickets t JOIN orders o ON o.id = t.order_id WHERE o.id = $1 AND t.holder_user_id <> o.user_id)`,
		orderID).Scan(&used, &elsewhere); err != nil {
		release()
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	if used {
		release()
		httpx.Error(w, http.StatusConflict, "ticket_used", "Um ingresso desta compra já entrou no evento. Recuse o pedido explicando o motivo.")
		return
	}
	if elsewhere {
		release()
		httpx.Error(w, http.StatusConflict, "ticket_transferred",
			"Um ingresso desta compra está com outra pessoa: estornar cancelaria o ingresso dela. Resolva fora do site e recuse o pedido.")
		return
	}
	prev, rerr := h.refundOrder(ctx, orderID)
	if rerr != nil {
		release()
		rerr.write(w)
		return
	}
	// MarkRefunded já marcou o pedido como aprovado; falta quem decidiu e a mensagem.
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	defer tx.Rollback(ctx)
	if _, err := tx.Exec(ctx,
		`UPDATE refund_requests SET status = 'approved', response = $2, decided_by = $3, decided_at = now() WHERE id = $1`,
		id, response, admin.ID); err != nil {
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	if err := jobs.Enqueue(ctx, tx, JobRefundDecided, map[string]string{"request_id": id}); err != nil {
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		httpx.Internal(w, "aprovar cancelamento", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{UserID: admin.ID, Action: "admin.refund_approve", Entity: "order", EntityID: orderID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"request_id": id, "previous_status": prev}})
	httpx.JSON(w, http.StatusOK, map[string]any{"status": "approved"})
}

// RejectRefund recusa com uma resposta para o comprador. A compra continua valendo e ele pode pedir de novo.
func (h *Handler) RejectRefund(w http.ResponseWriter, r *http.Request) {
	admin, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "requestID")
	if !ok {
		return
	}
	response, ok := decodeText(w, r, "response")
	if !ok {
		return
	}
	if !validText(response) {
		httpx.Invalid(w, "invalid_response", "Explique ao comprador por que o pedido foi recusado (de 5 a 500 caracteres).")
		return
	}
	ctx := r.Context()
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		httpx.Internal(w, "recusar cancelamento", err)
		return
	}
	defer tx.Rollback(ctx)
	var orderID string
	err = tx.QueryRow(ctx,
		`UPDATE refund_requests SET status = 'rejected', response = $2, decided_by = $3, decided_at = now()
		 WHERE id = $1 AND status = 'open' AND decided_by IS NULL RETURNING order_id`, id, response, admin.ID).Scan(&orderID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusConflict, "not_open", "Este pedido de cancelamento já foi resolvido.")
		return
	}
	if err != nil {
		httpx.Internal(w, "recusar cancelamento", err)
		return
	}
	if err := jobs.Enqueue(ctx, tx, JobRefundDecided, map[string]string{"request_id": id}); err != nil {
		httpx.Internal(w, "recusar cancelamento", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		httpx.Internal(w, "recusar cancelamento", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{UserID: admin.ID, Action: "admin.refund_reject", Entity: "order", EntityID: orderID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"request_id": id}})
	httpx.JSON(w, http.StatusOK, map[string]any{"status": "rejected"})
}

// ---------- E-mail ----------

type RefundMailer struct {
	Pool      *pgxpool.Pool
	Sender    mail.Sender
	AppOrigin string
	TeamTo    []string // ALERT_EMAIL; vazio = administradores da plataforma
}

// SendNew avisa a equipe que um comprador pediu cancelamento.
func (m RefundMailer) SendNew(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		RequestID string `json:"request_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	var status, reason, buyer, title string
	var total int
	err := m.Pool.QueryRow(ctx,
		`SELECT rr.status, rr.reason, u.name, e.title, o.total_cents
		 FROM refund_requests rr JOIN users u ON u.id = rr.user_id
		 JOIN orders o ON o.id = rr.order_id JOIN events e ON e.id = o.event_id WHERE rr.id = $1`, p.RequestID).
		Scan(&status, &reason, &buyer, &title, &total)
	if errors.Is(err, pgx.ErrNoRows) || status != "open" {
		return nil // já resolvido ou desistiu antes do e-mail sair
	}
	if err != nil {
		return err
	}
	to, err := monitor.Recipients(ctx, m.Pool, m.TeamTo)
	if err != nil || len(to) == 0 {
		return err
	}
	link := m.AppOrigin + "/admin"
	value := fmt.Sprintf("R$ %d,%02d", total/100, total%100)
	text := fmt.Sprintf("%s pediu o cancelamento de uma compra de %s em %s.\n\nMotivo: %s\n\nResponder em Administração → Cancelamentos: %s\n",
		buyer, value, title, reason, link)
	e := mail.Escape
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco · equipe</p>`+
		`<p><strong>%s</strong> pediu o cancelamento de uma compra de %s em <strong>%s</strong>.</p>`+
		`<p style="background:#f4f4f5;padding:10px 12px;border-radius:8px">Motivo: %s</p>`+
		`<p><a href="%s">Responder em Administração → Cancelamentos</a></p></div>`, e(buyer), e(value), e(title), e(reason), e(link))
	for _, addr := range to {
		if err := m.Sender.Send(ctx, mail.Message{To: addr, Subject: "Pedido de cancelamento: " + title, Text: text, HTML: html}); err != nil {
			return err
		}
	}
	return nil
}

func (m RefundMailer) Send(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		RequestID string `json:"request_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	var status, response, name, email, title, orderID string
	err := m.Pool.QueryRow(ctx,
		`SELECT rr.status, rr.response, u.name, u.email::text, e.title, o.id
		 FROM refund_requests rr JOIN users u ON u.id = rr.user_id
		 JOIN orders o ON o.id = rr.order_id JOIN events e ON e.id = o.event_id
		 WHERE rr.id = $1`, p.RequestID).Scan(&status, &response, &name, &email, &title, &orderID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if status != "approved" && status != "rejected" {
		return nil
	}
	first := name
	if f := strings.Fields(name); len(f) > 0 {
		first = f[0]
	}
	link := m.AppOrigin + "/pedidos/" + orderID
	var subject, body string
	if status == "approved" {
		subject = "Cancelamento aprovado: " + title
		body = "Seu pedido de cancelamento foi aprovado. Os ingressos foram cancelados e o valor será devolvido pelo mesmo meio de pagamento " +
			"(no Pix, em instantes; no cartão, pode levar até duas faturas)."
	} else {
		subject = "Pedido de cancelamento recusado: " + title
		body = "Seu pedido de cancelamento não foi aprovado. Seus ingressos continuam valendo."
	}
	e := mail.Escape
	text := fmt.Sprintf("Olá, %s!\n\n%s\n", first, body)
	htmlResp := ""
	if response != "" {
		text += "\nMensagem da equipe: " + response + "\n"
		htmlResp = fmt.Sprintf(`<p style="background:#f4f4f5;padding:10px 12px;border-radius:8px">Mensagem da equipe: %s</p>`, e(response))
	}
	text += "\nVer o pedido: " + link + "\n"
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p>Olá, %s!</p><p>%s</p>%s`+
		`<p><a href="%s" style="display:inline-block;background:#5b34f5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ver o pedido</a></p></div>`,
		e(first), e(body), htmlResp, e(link))
	return m.Sender.Send(ctx, mail.Message{To: email, Subject: subject, Text: text, HTML: html})
}
