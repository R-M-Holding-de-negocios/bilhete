package admin

// Cancelamento de evento pelo produtor: tira da venda, cancela pedidos não pagos e transferências abertas,
// e estorna cada compra paga numa tarefa própria (o gateway pode demorar ou falhar; a tarefa tenta de novo
// e, se desistir, aparece em Administração → Operação para tentar outra vez). Quem comprou recebe o valor
// inteiro, com a taxa de serviço (Termos: a taxa só volta quando o evento é cancelado), e um e-mail.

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

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/jobs"
	"ticketfoco/internal/mail"
	"ticketfoco/internal/order"
	"ticketfoco/internal/organizer"
)

// JobEventCancelledEmail avisa o comprador que o evento foi cancelado e o valor devolvido.
const JobEventCancelledEmail = "event_cancelled_email"

// CancelStatus é o andamento dos estornos de um evento cancelado.
type CancelStatus struct {
	Status      string     `json:"status"`
	Reason      string     `json:"cancel_reason"`
	CancelledAt *time.Time `json:"cancelled_at"`
	Refunded    int        `json:"refunded"`     // compras já devolvidas
	ToRefund    int        `json:"to_refund"`    // compras pagas ainda esperando o estorno
	FailedJobs  int        `json:"failed_jobs"`  // estornos que o gateway recusou várias vezes
	RefundCents int        `json:"refund_cents"` // total devolvido até agora
}

func (h *Handler) cancelStatus(ctx context.Context, orgID, eventID string) (CancelStatus, error) {
	var s CancelStatus
	err := h.pool.QueryRow(ctx,
		`SELECT e.status, e.cancel_reason, e.cancelled_at,
		        (SELECT count(*) FROM orders WHERE event_id = e.id AND status = 'refunded' AND refunded_at >= e.cancelled_at),
		        (SELECT count(*) FROM orders WHERE event_id = e.id AND status IN ('paid', 'needs_refund')),
		        (SELECT count(*) FROM jobs j WHERE j.kind = $3 AND j.failed_at IS NOT NULL
		           AND j.payload->>'order_id' IN (SELECT id::text FROM orders WHERE event_id = e.id)),
		        coalesce((SELECT sum(total_cents) FROM orders WHERE event_id = e.id AND status = 'refunded' AND refunded_at >= e.cancelled_at), 0)
		 FROM events e WHERE e.id = $1 AND e.organizer_id = $2`, eventID, orgID, order.JobEventCancelRefund).
		Scan(&s.Status, &s.Reason, &s.CancelledAt, &s.Refunded, &s.ToRefund, &s.FailedJobs, &s.RefundCents)
	return s, err
}

// CancelStatusHandler mostra ao produtor o andamento dos estornos.
func (h *Handler) CancelStatusHandler(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	s, err := h.cancelStatus(r.Context(), org.ID, eventID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "andamento do cancelamento", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"cancellation": s})
}

// CancelEvent cancela um evento publicado e começa os estornos.
func (h *Handler) CancelEvent(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return
	}
	reason, ok := decodeText(w, r, "reason")
	if !ok {
		return
	}
	if !validText(reason) {
		httpx.Invalid(w, "invalid_reason", "Explique o motivo do cancelamento (de 5 a 500 caracteres). Ele vai no e-mail para quem comprou.")
		return
	}
	ctx := r.Context()
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	defer tx.Rollback(ctx)

	var status string
	err = tx.QueryRow(ctx, `SELECT status FROM events WHERE id = $1 AND organizer_id = $2 FOR UPDATE`, eventID, org.ID).Scan(&status)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	if status != "published" {
		httpx.Error(w, http.StatusConflict, "invalid_state",
			"Só um evento publicado pode ser cancelado. Rascunho não tem vendas: basta não publicar.")
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE events SET status = 'cancelled', cancel_reason = $2, cancelled_at = now(), updated_at = now() WHERE id = $1`,
		eventID, reason); err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	// Pedidos esperando pagamento: cancelados, reservas devolvidas. Se o Pix for pago mesmo assim,
	// a confirmação vê o evento cancelado e manda estornar (order.ConfirmPayment).
	rows, err := tx.Query(ctx,
		`UPDATE orders SET status = 'cancelled', updated_at = now() WHERE event_id = $1 AND status = 'pending' RETURNING id`, eventID)
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	pending, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	// Devolve ao lote e ao cupom o que esses pedidos tinham reservado (mesma conta de order.release),
	// para os números do painel ficarem certos.
	if _, err := tx.Exec(ctx,
		`UPDATE lots l SET sold = l.sold - x.quantity, updated_at = now()
		 FROM (SELECT lot_id, sum(quantity)::int AS quantity FROM order_items WHERE order_id = ANY($1) GROUP BY lot_id) x
		 WHERE l.id = x.lot_id`, pending); err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE coupons c SET used = greatest(c.used - x.n, 0)
		 FROM (SELECT coupon_id, count(*)::int AS n FROM orders WHERE id = ANY($1) AND coupon_id IS NOT NULL GROUP BY coupon_id) x
		 WHERE c.id = x.coupon_id`, pending); err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	// Os ingressos pagos são cancelados no estorno de cada compra.
	if _, err := tx.Exec(ctx,
		`UPDATE ticket_transfers tr SET status = 'cancelled', resolved_at = now()
		 FROM tickets t WHERE t.id = tr.ticket_id AND t.event_id = $1 AND tr.status = 'pending'`, eventID); err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	rows, err = tx.Query(ctx, `SELECT id FROM orders WHERE event_id = $1 AND status IN ('paid', 'needs_refund')`, eventID)
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	paid, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	for _, id := range paid {
		if err := jobs.Enqueue(ctx, tx, order.JobEventCancelRefund, map[string]string{"order_id": id}); err != nil {
			httpx.Internal(w, "cancelar evento", err)
			return
		}
	}
	if err := tx.Commit(ctx); err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	h.cancelPendingCharges(ctx, pending)
	h.audit.Log(ctx, audit.Entry{UserID: user.ID, Action: "event.cancel", Entity: "event", EntityID: eventID, IP: httpx.ClientIP(r),
		Metadata: map[string]any{"reason": reason, "paid_orders": len(paid), "pending_orders": len(pending)}})
	s, err := h.cancelStatus(ctx, org.ID, eventID)
	if err != nil {
		httpx.Internal(w, "cancelar evento", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"cancellation": s, "pending_cancelled": len(pending)})
}

// cancelPendingCharges cancela no gateway as cobranças ainda em aberto (Pix não pago). Se falhar, não tem
// problema: o pagamento que chegar depois é estornado automaticamente.
func (h *Handler) cancelPendingCharges(ctx context.Context, orderIDs []string) {
	if len(orderIDs) == 0 {
		return
	}
	rows, err := h.pool.Query(ctx,
		`SELECT external_id FROM payments WHERE order_id = ANY($1) AND status = 'pending' AND provider = $2`, orderIDs, h.gw.Name())
	if err != nil {
		slog.Error("buscar cobranças do evento cancelado", "err", err)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		slog.Error("buscar cobranças do evento cancelado", "err", err)
		return
	}
	for _, ext := range ids {
		if err := h.gw.CancelCharge(ctx, ext); err != nil {
			slog.Warn("não foi possível cancelar cobrança no gateway", "cobranca", ext, "err", err)
			continue
		}
		_, _ = h.pool.Exec(ctx, `UPDATE payments SET status = 'cancelled', updated_at = now() WHERE provider = $1 AND external_id = $2`,
			h.gw.Name(), ext)
	}
}

// RefundCancelledOrder é a tarefa que estorna uma compra de evento cancelado.
func (h *Handler) RefundCancelledOrder(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		OrderID string `json:"order_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	prev, rerr := h.refundOrder(ctx, p.OrderID)
	if rerr != nil {
		if rerr.code == "not_refundable" || rerr.code == "not_found" {
			return nil // já estornado por outro caminho, ou nunca foi pago
		}
		if rerr.internalErr != nil {
			return rerr.internalErr
		}
		return fmt.Errorf("%s: %s", rerr.code, rerr.msg)
	}
	h.audit.Log(ctx, audit.Entry{Action: "event.cancel_refund", Entity: "order", EntityID: p.OrderID,
		Metadata: map[string]any{"previous_status": prev}})
	return jobs.Enqueue(ctx, h.pool, JobEventCancelledEmail, map[string]string{"order_id": p.OrderID})
}

// SendEventCancelled envia o aviso de evento cancelado com o valor devolvido.
func (m RefundMailer) SendEventCancelled(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		OrderID string `json:"order_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	var name, email, title, reason, method string
	var total int
	err := m.Pool.QueryRow(ctx,
		`SELECT u.name, u.email::text, e.title, e.cancel_reason, o.total_cents,
		        coalesce((SELECT method FROM payments WHERE order_id = o.id AND status = 'refunded' ORDER BY created_at DESC LIMIT 1), '')
		 FROM orders o JOIN users u ON u.id = o.user_id JOIN events e ON e.id = o.event_id
		 WHERE o.id = $1 AND o.status = 'refunded'`, p.OrderID).Scan(&name, &email, &title, &reason, &total, &method)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	first := name
	if f := strings.Fields(name); len(f) > 0 {
		first = f[0]
	}
	value := fmt.Sprintf("R$ %d,%02d", total/100, total%100)
	var back string
	switch {
	case total == 0:
		back = "Seus ingressos eram gratuitos e foram cancelados."
	case method == "card":
		back = "Devolvemos " + value + " no seu cartão, com a taxa de serviço. Pode levar até duas faturas para aparecer."
	default:
		back = "Devolvemos " + value + " pelo Pix, com a taxa de serviço."
	}
	link := m.AppOrigin + "/pedidos/" + p.OrderID
	text := fmt.Sprintf("Olá, %s!\n\nO evento %s foi cancelado pelo produtor.\nMotivo: %s\n\n%s\n\nVer o pedido: %s\n",
		first, title, reason, back, link)
	e := mail.Escape
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p>Olá, %s!</p><p>O evento <strong>%s</strong> foi cancelado pelo produtor.</p>`+
		`<p style="background:#f4f4f5;padding:10px 12px;border-radius:8px">Motivo: %s</p><p>%s</p>`+
		`<p><a href="%s" style="display:inline-block;background:#5b34f5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ver o pedido</a></p></div>`,
		e(first), e(title), e(reason), e(back), e(link))
	return m.Sender.Send(ctx, mail.Message{To: email, Subject: "Evento cancelado: " + title, Text: text, HTML: html})
}
