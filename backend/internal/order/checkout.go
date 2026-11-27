package order

import (
	"context"
	"crypto/subtle"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/brdoc"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/payments"
)

// O Asaas informa e recebe datas no horário de Brasília.
var brt = time.FixedZone("BRT", -3*60*60)

type payRequest struct {
	Method string `json:"method"` // pix ou card
	CPF    string `json:"cpf"`    // obrigatório se a conta ainda não tiver CPF
}

// Pay cria (ou reaproveita) a cobrança do pedido no gateway.
func (h *Handler) Pay(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	var req payRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	if req.Method != payments.MethodPix && req.Method != payments.MethodCard {
		httpx.Invalid(w, "invalid_method", "Escolha Pix ou cartão.")
		return
	}

	ctx := r.Context()
	var (
		status, eventTitle, feePayer, walletID string
		total, subtotal, discount, fee         int
		expiresAt                              time.Time
		name, email, customerID                string
		savedCPF                               *string
	)
	err := h.store.pool.QueryRow(ctx,
		`SELECT o.status, o.expires_at, o.total_cents, o.subtotal_cents, o.discount_cents, o.fee_cents, o.fee_payer,
		        e.title, org.wallet_id, u.name, u.email, u.cpf, u.gateway_customer_id
		 FROM orders o
		 JOIN events e ON e.id = o.event_id
		 JOIN organizers org ON org.id = e.organizer_id
		 JOIN users u ON u.id = o.user_id
		 WHERE o.id = $1 AND o.user_id = $2`, orderID, user.ID).
		Scan(&status, &expiresAt, &total, &subtotal, &discount, &fee, &feePayer,
			&eventTitle, &walletID, &name, &email, &savedCPF, &customerID)
	if errors.Is(err, pgx.ErrNoRows) {
		h.fail(w, "pagar", ErrNotFound)
		return
	}
	if err != nil {
		h.fail(w, "pagar", err)
		return
	}
	if status != "pending" || !time.Now().Before(expiresAt) || total == 0 {
		h.fail(w, "pagar", ErrNotPending)
		return
	}
	if h.gw.RequiresWallet() && walletID == "" {
		h.fail(w, "pagar", ErrNoWallet)
		return
	}

	cpf := brdoc.Normalize(req.CPF)
	switch {
	case cpf != "" && !brdoc.ValidCPF(cpf):
		httpx.Invalid(w, "invalid_cpf", "CPF inválido. Confira os números.")
		return
	case cpf == "" && savedCPF == nil:
		httpx.Invalid(w, "cpf_required", "Informe seu CPF para pagar.")
		return
	case cpf == "":
		cpf = *savedCPF
	}

	// Parte do produtor: valor dos ingressos depois do desconto, menos a taxa se for ele quem paga.
	// A taxa do gateway sai da parte da plataforma (fica conosco o que não vai no split).
	organizerCents := subtotal - discount
	if feePayer == "organizer" {
		organizerCents -= fee
	}

	// Cobrança aberta do mesmo método: devolve a mesma.
	var existing Payment
	err = scanPayment(h.store.pool.QueryRow(ctx,
		`SELECT `+paymentCols+` FROM payments
		 WHERE order_id = $1 AND method = $2 AND provider = $3 AND status = 'pending'
		 ORDER BY created_at DESC LIMIT 1`, orderID, req.Method, h.gw.Name()), &existing)
	if err == nil {
		httpx.JSON(w, http.StatusOK, map[string]any{"payment": existing})
		return
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		h.fail(w, "pagar", err)
		return
	}

	var splits []payments.Split
	if h.gw.RequiresWallet() && organizerCents > 0 {
		splits = []payments.Split{{WalletID: walletID, FixedCents: organizerCents}}
	}
	charge, err := h.gw.CreateCharge(ctx, payments.ChargeRequest{
		OrderID:     orderID,
		Method:      req.Method,
		ValueCents:  total,
		Description: "Ticket Foco · " + eventTitle,
		DueDate:     time.Now().In(brt),
		Customer:    payments.Customer{ID: customerID, Ref: user.ID, Name: name, Email: email, CPF: cpf},
		Splits:      splits,
	})
	var ge *payments.GatewayError
	if errors.As(err, &ge) {
		slog.Warn("gateway recusou cobrança", "pedido", orderID, "code", ge.Code, "msg", ge.Message)
		httpx.Error(w, http.StatusBadGateway, "gateway_refused", "Não foi possível gerar o pagamento: "+ge.Message)
		return
	}
	if err != nil {
		slog.Error("falha ao criar cobrança", "pedido", orderID, "err", err)
		httpx.Error(w, http.StatusBadGateway, "gateway_unavailable",
			"O serviço de pagamento não respondeu. Tente de novo em instantes.")
		return
	}

	if _, err := h.store.pool.Exec(ctx,
		`UPDATE users SET cpf = $2, gateway_customer_id = CASE WHEN $3 <> '' THEN $3 ELSE gateway_customer_id END,
		        updated_at = now()
		 WHERE id = $1`, user.ID, cpf, charge.CustomerID); err != nil {
		h.fail(w, "guardar CPF", err)
		return
	}
	var p Payment
	err = scanPayment(h.store.pool.QueryRow(ctx,
		`INSERT INTO payments (order_id, provider, external_id, method, value_cents, organizer_cents, invoice_url, pix_payload)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		 ON CONFLICT (provider, external_id) DO UPDATE
		   SET invoice_url = EXCLUDED.invoice_url, pix_payload = EXCLUDED.pix_payload, updated_at = now()
		 RETURNING `+paymentCols,
		orderID, h.gw.Name(), charge.ExternalID, req.Method, total, max(organizerCents, 0), charge.InvoiceURL, charge.PixPayload), &p)
	if err != nil {
		h.fail(w, "guardar cobrança", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{
		UserID: user.ID, Action: "payment.create", Entity: "order", EntityID: orderID, IP: httpx.ClientIP(r),
		Metadata: map[string]any{"provider": h.gw.Name(), "method": req.Method, "external_id": charge.ExternalID},
	})
	httpx.JSON(w, http.StatusCreated, map[string]any{"payment": p})
}

// ---------- Avisos do gateway ----------

// Webhook recebe os avisos do Asaas. Grava, confere duplicidade e processa.
func (h *Handler) Webhook(w http.ResponseWriter, r *http.Request) {
	if h.webhookToken == "" {
		httpx.Error(w, http.StatusServiceUnavailable, "webhook_disabled", "Webhook não configurado.")
		return
	}
	token := r.Header.Get("asaas-access-token")
	if subtle.ConstantTimeCompare([]byte(token), []byte(h.webhookToken)) != 1 {
		slog.Warn("webhook com token inválido", "ip", httpx.ClientIP(r))
		httpx.Error(w, http.StatusUnauthorized, "invalid_token", "Token inválido.")
		return
	}
	body, err := io.ReadAll(http.MaxBytesReader(w, r.Body, 1<<20))
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Corpo inválido.")
		return
	}
	n, err := payments.ParseAsaasWebhook(body)
	if err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Aviso em formato inválido.")
		return
	}

	// Provedor da cobrança: em desenvolvimento os avisos simulados se referem a cobranças "fake".
	provider := "asaas"
	if h.gw.Name() == "fake" {
		provider = "fake"
	}

	ctx := r.Context()
	var id int64
	var processed *time.Time
	err = h.store.pool.QueryRow(ctx,
		`WITH ins AS (
		     INSERT INTO webhook_events (provider, event_id, event_type, payload) VALUES ($1, $2, $3, $4)
		     ON CONFLICT (provider, event_id) DO NOTHING RETURNING id, processed_at)
		 SELECT id, processed_at FROM ins
		 UNION ALL
		 SELECT id, processed_at FROM webhook_events WHERE provider = $1 AND event_id = $2
		 LIMIT 1`, provider, n.EventID, n.Type, body).Scan(&id, &processed)
	if err != nil {
		httpx.Internal(w, "gravar aviso", err)
		return
	}
	if processed != nil {
		httpx.JSON(w, http.StatusOK, map[string]string{"status": "duplicate"})
		return
	}
	if err := h.processEvent(ctx, id, provider, n); err != nil {
		slog.Error("falha ao processar aviso do gateway", "evento", n.EventID, "err", err)
		httpx.Error(w, http.StatusInternalServerError, "processing_failed", "Falha ao processar.")
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// processEvent aplica o aviso e marca como processado. Em erro, guarda o motivo e o aviso fica para nova tentativa.
func (h *Handler) processEvent(ctx context.Context, id int64, provider string, n payments.Notification) error {
	note, err := h.applyCharge(ctx, provider, n.Charge, n.Effect())
	if err != nil {
		_, _ = h.store.pool.Exec(ctx, `UPDATE webhook_events SET error = $2 WHERE id = $1`, id, err.Error())
		return err
	}
	_, err = h.store.pool.Exec(ctx, `UPDATE webhook_events SET processed_at = now(), error = $2 WHERE id = $1`, id, note)
	return err
}

// applyCharge leva a situação de uma cobrança para o pedido. Devolve uma observação para o registro do aviso.
func (h *Handler) applyCharge(ctx context.Context, provider string, c payments.Charge, effect string) (string, error) {
	if c.ExternalID == "" {
		return "aviso sem cobrança", nil
	}
	var orderID string
	var totalCents int
	err := h.store.pool.QueryRow(ctx,
		`UPDATE payments p SET status = CASE WHEN $3 = 'pending' THEN p.status ELSE $3 END, updated_at = now()
		 FROM orders o WHERE o.id = p.order_id AND p.provider = $1 AND p.external_id = $2
		 RETURNING p.order_id, o.total_cents`, provider, c.ExternalID, c.Status).Scan(&orderID, &totalCents)
	if errors.Is(err, pgx.ErrNoRows) {
		// Cobrança que não conhecemos. Se for de um pedido nosso (falha entre criar no gateway e gravar), registra.
		if _, perr := uuid.Parse(c.OrderID); perr != nil || c.ValueCents <= 0 || c.Method == "" {
			return "cobrança desconhecida", nil
		}
		err = h.store.pool.QueryRow(ctx,
			`INSERT INTO payments (order_id, provider, external_id, method, status, value_cents, organizer_cents, invoice_url)
			 SELECT o.id, $2, $3, $4, CASE WHEN $5 = 'pending' THEN 'pending' ELSE $5 END, $6, 0, $7
			 FROM orders o WHERE o.id = $1
			 RETURNING order_id, (SELECT total_cents FROM orders WHERE id = $1)`,
			c.OrderID, provider, c.ExternalID, c.Method, c.Status, c.ValueCents, c.InvoiceURL).Scan(&orderID, &totalCents)
		if errors.Is(err, pgx.ErrNoRows) {
			return "cobrança desconhecida", nil
		}
	}
	if err != nil {
		return "", err
	}

	switch effect {
	case payments.EffectPaid:
		if c.ValueCents != totalCents {
			slog.Error("valor pago diferente do pedido", "pedido", orderID, "pago", c.ValueCents, "pedido_total", totalCents)
			return fmt.Sprintf("valor pago (%d) diferente do pedido (%d): ingressos não emitidos", c.ValueCents, totalCents), nil
		}
		res, err := h.store.ConfirmPayment(ctx, orderID)
		if err != nil {
			return "", err
		}
		if res == ConfirmIssued || res == ConfirmReactivated || res == ConfirmNeedsRefund {
			h.audit.Log(ctx, audit.Entry{Action: "order.paid", Entity: "order", EntityID: orderID,
				Metadata: map[string]any{"provider": provider, "external_id": c.ExternalID, "result": string(res)}})
		}
		if res == ConfirmNeedsRefund {
			slog.Warn("pagamento depois do vencimento sem estoque: estornar", "pedido", orderID)
		}
		return string(res), nil
	case payments.EffectRefunded:
		changed, err := h.store.MarkRefunded(ctx, orderID)
		if err != nil {
			return "", err
		}
		if changed {
			h.audit.Log(ctx, audit.Entry{Action: "order.refunded", Entity: "order", EntityID: orderID,
				Metadata: map[string]any{"provider": provider, "external_id": c.ExternalID, "status": c.Status}})
		}
		return "refunded", nil
	}
	return "", nil
}

// DevPay simula a confirmação do pagamento pelo gateway. Só existe com o gateway simulado.
func (h *Handler) DevPay(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	orderID, ok := httpx.PathUUID(w, r, "orderID")
	if !ok {
		return
	}
	if h.gw.Name() != "fake" {
		httpx.Error(w, http.StatusNotFound, "not_found", "Rota não encontrada.")
		return
	}
	o, err := h.store.Get(r.Context(), user.ID, orderID)
	if err != nil {
		h.fail(w, "buscar pedido", err)
		return
	}
	if o.Status != "pending" {
		h.fail(w, "simular pagamento", ErrNotPending)
		return
	}
	method := payments.MethodPix
	if o.Payment != nil {
		method = o.Payment.Method
	}
	externalID := "fake_" + method + "_" + orderID
	if _, err := h.store.pool.Exec(r.Context(),
		`INSERT INTO payments (order_id, provider, external_id, method, value_cents, organizer_cents)
		 VALUES ($1, 'fake', $2, $3, $4, 0) ON CONFLICT (provider, external_id) DO NOTHING`,
		orderID, externalID, method, max(o.TotalCents, 1)); err != nil {
		h.fail(w, "simular pagamento", err)
		return
	}
	if _, err := h.applyCharge(r.Context(), "fake", payments.Charge{
		ExternalID: externalID, Status: payments.StatusConfirmed, ValueCents: o.TotalCents, OrderID: orderID, Method: method,
	}, payments.EffectPaid); err != nil {
		h.fail(w, "simular pagamento", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "order.dev_pay", Entity: "order", EntityID: orderID, IP: httpx.ClientIP(r),
	})
	h.respondOrder(w, r, user.ID, orderID, http.StatusOK)
}

// ---------- Tarefas de fundo ----------

// cancelCharges remove no gateway as cobranças abertas de pedidos que venceram ou foram cancelados,
// para o comprador não conseguir pagar um pedido que já não vale. Melhor esforço: falha só vai para o log.
func (h *Handler) cancelCharges(ctx context.Context, orderIDs []string) {
	if len(orderIDs) == 0 {
		return
	}
	rows, err := h.store.pool.Query(ctx,
		`SELECT id, external_id FROM payments WHERE order_id = ANY($1) AND status = 'pending' AND provider = $2`,
		orderIDs, h.gw.Name())
	if err != nil {
		slog.Error("buscar cobranças para cancelar", "err", err)
		return
	}
	type ref struct{ id, ext string }
	refs, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ref, error) {
		var x ref
		return x, r.Scan(&x.id, &x.ext)
	})
	if err != nil {
		slog.Error("buscar cobranças para cancelar", "err", err)
		return
	}
	for _, x := range refs {
		if err := h.gw.CancelCharge(ctx, x.ext); err != nil {
			slog.Warn("não foi possível cancelar cobrança no gateway", "cobranca", x.ext, "err", err)
			continue
		}
		_, _ = h.store.pool.Exec(ctx,
			`UPDATE payments SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'pending'`, x.id)
	}
}

// reconcile consulta no gateway as cobranças ainda pendentes, para pegar avisos perdidos.
func (h *Handler) reconcile(ctx context.Context) {
	rows, err := h.store.pool.Query(ctx,
		`SELECT external_id FROM payments
		 WHERE provider = $1 AND status = 'pending'
		   AND created_at < now() - interval '2 minutes' AND created_at > now() - interval '3 days'
		 ORDER BY created_at LIMIT 100`, h.gw.Name())
	if err != nil {
		slog.Error("conciliação", "err", err)
		return
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		slog.Error("conciliação", "err", err)
		return
	}
	for _, ext := range ids {
		c, err := h.gw.GetCharge(ctx, ext)
		if err != nil {
			slog.Warn("conciliação: consulta falhou", "cobranca", ext, "err", err)
			continue
		}
		c.ExternalID = ext
		effect := payments.EffectNone
		switch c.Status {
		case payments.StatusPending:
			continue
		case payments.StatusConfirmed:
			effect = payments.EffectPaid
		case payments.StatusRefunded, payments.StatusChargeback:
			effect = payments.EffectRefunded
		}
		if note, err := h.applyCharge(ctx, h.gw.Name(), c, effect); err != nil {
			slog.Error("conciliação: falha ao aplicar", "cobranca", ext, "err", err)
		} else {
			slog.Info("conciliação aplicou situação do gateway", "cobranca", ext, "situacao", c.Status, "resultado", note)
		}
	}
}

// retryWebhooks reprocessa avisos gravados que falharam.
func (h *Handler) retryWebhooks(ctx context.Context) {
	rows, err := h.store.pool.Query(ctx,
		`SELECT id, provider, payload FROM webhook_events
		 WHERE processed_at IS NULL AND received_at < now() - interval '1 minute'
		 ORDER BY received_at LIMIT 50`)
	if err != nil {
		slog.Error("reprocessar avisos", "err", err)
		return
	}
	type ev struct {
		id       int64
		provider string
		payload  []byte
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ev, error) {
		var e ev
		return e, r.Scan(&e.id, &e.provider, &e.payload)
	})
	if err != nil {
		slog.Error("reprocessar avisos", "err", err)
		return
	}
	for _, e := range list {
		n, err := payments.ParseAsaasWebhook(e.payload)
		if err != nil {
			_, _ = h.store.pool.Exec(ctx, `UPDATE webhook_events SET processed_at = now(), error = $2 WHERE id = $1`,
				e.id, "formato inválido: "+err.Error())
			continue
		}
		if err := h.processEvent(ctx, e.id, e.provider, n); err != nil {
			slog.Error("reprocessar aviso", "evento", n.EventID, "err", err)
		}
	}
}

// RunBackground roda as tarefas periódicas da compra até o contexto ser cancelado:
// vencimento de reservas (20 s), conciliação com o gateway e reprocessamento de avisos (5 min).
func (h *Handler) RunBackground(ctx context.Context) {
	expire := time.NewTicker(20 * time.Second)
	defer expire.Stop()
	slow := time.NewTicker(5 * time.Minute)
	defer slow.Stop()
	for {
		ids, err := h.store.ExpireDue(ctx)
		if err != nil && ctx.Err() == nil {
			slog.Error("vencimento de pedidos", "err", err)
		} else if len(ids) > 0 {
			slog.Info("pedidos vencidos e estoque liberado", "pedidos", len(ids))
			h.cancelCharges(ctx, ids)
		}
		select {
		case <-ctx.Done():
			return
		case <-expire.C:
		case <-slow.C:
			h.reconcile(ctx)
			h.retryWebhooks(ctx)
			if n, err := h.store.ReleaseCommissions(ctx); err != nil {
				slog.Error("liberar comissões", "err", err)
			} else if n > 0 {
				slog.Info("comissões liberadas", "quantidade", n)
			}
		}
	}
}
