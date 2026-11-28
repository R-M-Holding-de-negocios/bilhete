package order

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"

	"ticketfoco/internal/jobs"
)

// Resultado da confirmação de um pagamento.
type ConfirmResult string

const (
	ConfirmIssued      ConfirmResult = "issued"       // pedido pago agora, ingressos emitidos
	ConfirmAlready     ConfirmResult = "already"      // já estava pago (aviso repetido)
	ConfirmReactivated ConfirmResult = "reactivated"  // tinha vencido, havia estoque: pago e emitido
	ConfirmNeedsRefund ConfirmResult = "needs_refund" // tinha vencido e não há estoque: precisa estornar
	ConfirmIgnored     ConfirmResult = "ignored"      // pedido já estornado ou marcado para estorno
)

// ConfirmPayment trata o aviso de pagamento confirmado de um pedido.
// Se o pedido venceu antes do pagamento chegar, tenta reservar de novo; sem estoque, marca para estorno.
func (s *Store) ConfirmPayment(ctx context.Context, orderID string) (ConfirmResult, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	var status, eventStatus string
	var couponID *string
	err = tx.QueryRow(ctx,
		`SELECT o.status, o.coupon_id, e.status FROM orders o JOIN events e ON e.id = o.event_id WHERE o.id = $1 FOR UPDATE OF o`,
		orderID).Scan(&status, &couponID, &eventStatus)
	if errors.Is(err, pgx.ErrNoRows) {
		return "", ErrNotFound
	}
	if err != nil {
		return "", err
	}

	// Evento cancelado: o dinheiro entrou, mas não há mais evento. Nada de ingresso; estorno automático.
	if eventStatus == "cancelled" && (status == "pending" || status == "expired" || status == "cancelled") {
		if status == "pending" {
			if err := release(ctx, tx, orderID); err != nil {
				return "", err
			}
		}
		if _, err := tx.Exec(ctx,
			`UPDATE orders SET status = 'needs_refund', paid_at = now(), updated_at = now() WHERE id = $1`, orderID); err != nil {
			return "", err
		}
		if err := jobs.Enqueue(ctx, tx, JobEventCancelRefund, map[string]string{"order_id": orderID}); err != nil {
			return "", err
		}
		return ConfirmNeedsRefund, tx.Commit(ctx)
	}

	result := ConfirmIssued
	switch status {
	case "paid":
		return ConfirmAlready, nil
	case "refunded", "needs_refund":
		return ConfirmIgnored, nil
	case "expired", "cancelled":
		ok, err := reReserve(ctx, tx, orderID)
		if err != nil {
			return "", err
		}
		if !ok {
			if _, err := tx.Exec(ctx,
				`UPDATE orders SET status = 'needs_refund', paid_at = now(), updated_at = now() WHERE id = $1`, orderID); err != nil {
				return "", err
			}
			return ConfirmNeedsRefund, tx.Commit(ctx)
		}
		if couponID != nil {
			// O cupom já tinha sido devolvido no vencimento; volta a contar, mesmo que passe do limite.
			if _, err := tx.Exec(ctx, `UPDATE coupons SET used = used + 1 WHERE id = $1`, *couponID); err != nil {
				return "", err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE orders SET status = 'pending' WHERE id = $1`, orderID); err != nil {
			return "", err
		}
		result = ConfirmReactivated
	}

	if _, err := markPaid(ctx, tx, orderID); err != nil {
		return "", err
	}
	return result, tx.Commit(ctx)
}

// reReserve tenta baixar de novo o estoque de um pedido vencido. Tudo ou nada.
func reReserve(ctx context.Context, tx pgx.Tx, orderID string) (bool, error) {
	sp, err := tx.Begin(ctx) // savepoint
	if err != nil {
		return false, err
	}
	defer sp.Rollback(ctx)
	rows, err := sp.Query(ctx,
		`SELECT lot_id, sum(quantity)::int FROM order_items WHERE order_id = $1 GROUP BY lot_id ORDER BY lot_id`, orderID)
	if err != nil {
		return false, err
	}
	type need struct {
		lot string
		qty int
	}
	needs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (need, error) {
		var n need
		return n, r.Scan(&n.lot, &n.qty)
	})
	if err != nil {
		return false, err
	}
	for _, n := range needs {
		tag, err := sp.Exec(ctx,
			`UPDATE lots SET sold = sold + $2, updated_at = now() WHERE id = $1 AND sold + $2 <= quantity`, n.lot, n.qty)
		if err != nil {
			return false, err
		}
		if tag.RowsAffected() == 0 {
			return false, nil
		}
	}
	return true, sp.Commit(ctx)
}

// MarkRefunded registra estorno ou chargeback: cancela os ingressos e devolve o estoque.
// Devolve false se o pedido não estava pago (nada a fazer).
func (s *Store) MarkRefunded(ctx context.Context, orderID string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	var old string
	err = tx.QueryRow(ctx,
		`WITH prev AS (SELECT id, status FROM orders WHERE id = $1 FOR UPDATE)
		 UPDATE orders o SET status = 'refunded', refunded_at = now(), updated_at = now()
		 FROM prev WHERE o.id = prev.id AND prev.status IN ('paid', 'needs_refund')
		 RETURNING prev.status`, orderID).Scan(&old)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	if old == "paid" {
		if _, err := tx.Exec(ctx, `UPDATE tickets SET status = 'cancelled' WHERE order_id = $1`, orderID); err != nil {
			return false, err
		}
		if err := release(ctx, tx, orderID); err != nil {
			return false, err
		}
	}
	if _, err := tx.Exec(ctx,
		`UPDATE commissions SET status = 'cancelled', updated_at = now() WHERE order_id = $1`, orderID); err != nil {
		return false, err
	}
	// Estornado por qualquer caminho (admin, gateway, chargeback): o pedido de cancelamento aberto está resolvido.
	if _, err := tx.Exec(ctx,
		`UPDATE refund_requests SET status = 'approved', decided_at = now() WHERE order_id = $1 AND status = 'open'`, orderID); err != nil {
		return false, err
	}
	return true, tx.Commit(ctx)
}

// ---------- Pagamentos ----------

type Payment struct {
	ID         string    `json:"id"`
	Provider   string    `json:"provider"`
	Method     string    `json:"method"`
	Status     string    `json:"status"`
	ValueCents int       `json:"value_cents"`
	InvoiceURL string    `json:"invoice_url"`
	PixPayload string    `json:"pix_payload"`
	CreatedAt  time.Time `json:"created_at"`

	externalID string
}

const paymentCols = `id, provider, method, status, value_cents, invoice_url, pix_payload, created_at, external_id`

func scanPayment(row pgx.Row, p *Payment) error {
	return row.Scan(&p.ID, &p.Provider, &p.Method, &p.Status, &p.ValueCents, &p.InvoiceURL, &p.PixPayload, &p.CreatedAt, &p.externalID)
}

// latestPayment devolve a cobrança mais recente do pedido, ou nil.
func (s *Store) latestPayment(ctx context.Context, orderID string) (*Payment, error) {
	var p Payment
	err := scanPayment(s.pool.QueryRow(ctx,
		`SELECT `+paymentCols+` FROM payments WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, orderID), &p)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return &p, err
}
