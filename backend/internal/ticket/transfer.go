package ticket

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/mail"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	qrcode "github.com/skip2/go-qrcode"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/jobs"
	mailpkg "ticketfoco/internal/mail"
)

// Tarefas de e-mail da transferência.
const (
	JobTransferOffer    = "transfer_offer_email"    // avisa quem vai receber
	JobTransferAccepted = "transfer_accepted_email" // manda o ingresso novo para quem recebeu
)

var (
	errNotHolder       = errors.New("ingresso não é seu")
	errNotTransferable = errors.New("ingresso não pode ser transferido")
	errTooLate         = errors.New("prazo de transferência encerrado")
	errPending         = errors.New("já existe uma transferência aberta")
	errSelf            = errors.New("transferência para si mesmo")
	errNoTransfer      = errors.New("transferência não encontrada")
	errRefundOpen      = errors.New("cancelamento da compra em análise")
)

func (h *Handler) transferFail(w http.ResponseWriter, where string, err error) {
	switch {
	case errors.Is(err, errNotHolder), errors.Is(err, errNoTransfer):
		httpx.Error(w, http.StatusNotFound, "not_found", "Não encontrado.")
	case errors.Is(err, errNotTransferable):
		httpx.Error(w, http.StatusConflict, "not_transferable", "Só ingressos válidos, ainda não usados, podem ser transferidos.")
	case errors.Is(err, errTooLate):
		httpx.Error(w, http.StatusConflict, "transfer_closed", "O prazo para transferir ingressos deste evento já terminou.")
	case errors.Is(err, errPending):
		httpx.Error(w, http.StatusConflict, "transfer_pending", "Já existe uma transferência aberta para este ingresso. Cancele-a antes de fazer outra.")
	case errors.Is(err, errRefundOpen):
		httpx.Error(w, http.StatusConflict, "refund_pending",
			"O cancelamento desta compra está em análise. Desista do pedido de cancelamento para poder transferir.")
	case errors.Is(err, errSelf):
		httpx.Invalid(w, "transfer_self", "Informe o e-mail de outra pessoa.")
	default:
		httpx.Internal(w, where, err)
	}
}

// transferable confere, dentro da transação, se o ingresso pode mudar de dono agora. Trava a linha do ingresso.
func transferable(ctx context.Context, tx pgx.Tx, ticketID, holderID string) error {
	var holder, status string
	var deadline time.Time
	var refundOpen bool
	err := tx.QueryRow(ctx,
		`SELECT t.holder_user_id, t.status, e.starts_at - make_interval(mins => e.transfer_cutoff_minutes),
		        EXISTS (SELECT 1 FROM refund_requests WHERE order_id = t.order_id AND status = 'open')
		 FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.id = $1 FOR UPDATE OF t`, ticketID).
		Scan(&holder, &status, &deadline, &refundOpen)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return errNotHolder
	case err != nil:
		return err
	case holder != holderID:
		return errNotHolder
	case status != "valid":
		return errNotTransferable
	case !time.Now().Before(deadline):
		return errTooLate
	case refundOpen:
		return errRefundOpen
	}
	return nil
}

// Offer inicia a transferência de um ingresso para o e-mail de outra pessoa.
func (h *Handler) Offer(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	ticketID, ok := httpx.PathUUID(w, r, "ticketID")
	if !ok {
		return
	}
	var req struct {
		Email string `json:"email"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	to := strings.ToLower(strings.TrimSpace(req.Email))
	if addr, err := mail.ParseAddress(to); err != nil || addr.Address != to || len(to) > 254 {
		httpx.Invalid(w, "invalid_email", "Informe um e-mail válido.")
		return
	}
	if strings.EqualFold(to, user.Email) {
		h.transferFail(w, "transferir", errSelf)
		return
	}
	ctx := r.Context()
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		h.transferFail(w, "transferir", err)
		return
	}
	defer tx.Rollback(ctx)
	if err := transferable(ctx, tx, ticketID, user.ID); err != nil {
		h.transferFail(w, "transferir", err)
		return
	}
	var id string
	err = tx.QueryRow(ctx,
		`INSERT INTO ticket_transfers (ticket_id, from_user_id, to_email) VALUES ($1, $2, $3) RETURNING id`,
		ticketID, user.ID, to).Scan(&id)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		h.transferFail(w, "transferir", errPending)
		return
	}
	if err != nil {
		h.transferFail(w, "transferir", err)
		return
	}
	if err := jobs.Enqueue(ctx, tx, JobTransferOffer, map[string]string{"transfer_id": id}); err != nil {
		h.transferFail(w, "transferir", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		h.transferFail(w, "transferir", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{UserID: user.ID, Action: "ticket.transfer_offer", Entity: "ticket", EntityID: ticketID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"transfer": id, "to": to}})
	h.respondTransfers(w, r, http.StatusCreated)
}

// CancelTransfer desiste de uma transferência ainda não aceita (quem ofereceu).
func (h *Handler) CancelTransfer(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "transferID")
	if !ok {
		return
	}
	tag, err := h.pool.Exec(r.Context(),
		`UPDATE ticket_transfers SET status = 'cancelled', resolved_at = now()
		 WHERE id = $1 AND from_user_id = $2 AND status = 'pending'`, id, user.ID)
	if err != nil {
		h.transferFail(w, "cancelar transferência", err)
		return
	}
	if tag.RowsAffected() == 0 {
		h.transferFail(w, "cancelar transferência", errNoTransfer)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "ticket.transfer_cancel", Entity: "ticket_transfer",
		EntityID: id, IP: httpx.ClientIP(r)})
	h.respondTransfers(w, r, http.StatusOK)
}

func newCode() (string, error) {
	b := make([]byte, 16)
	if _, err := rand.Read(b); err != nil {
		return "", err
	}
	return hex.EncodeToString(b), nil
}

// Accept recebe o ingresso. O código antigo deixa de valer: um print do QR anterior não entra mais.
func (h *Handler) Accept(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "transferID")
	if !ok {
		return
	}
	ctx := r.Context()
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	defer tx.Rollback(ctx)
	var ticketID, fromID string
	err = tx.QueryRow(ctx,
		`SELECT ticket_id, from_user_id FROM ticket_transfers
		 WHERE id = $1 AND to_email = $2 AND status = 'pending' FOR UPDATE`, id, user.Email).Scan(&ticketID, &fromID)
	if errors.Is(err, pgx.ErrNoRows) {
		h.transferFail(w, "aceitar transferência", errNoTransfer)
		return
	}
	if err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	if err := transferable(ctx, tx, ticketID, fromID); err != nil {
		// Se não dá mais (usado, prazo), a oferta é encerrada para não ficar pendurada.
		if errors.Is(err, errNotTransferable) || errors.Is(err, errTooLate) || errors.Is(err, errNotHolder) {
			_, _ = h.pool.Exec(ctx, `UPDATE ticket_transfers SET status = 'cancelled', resolved_at = now() WHERE id = $1`, id)
		}
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	code, err := newCode()
	if err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE tickets SET holder_user_id = $2, code = $3 WHERE id = $1`, ticketID, user.ID, code); err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	if _, err := tx.Exec(ctx,
		`UPDATE ticket_transfers SET status = 'accepted', to_user_id = $2, resolved_at = now() WHERE id = $1`, id, user.ID); err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	if err := jobs.Enqueue(ctx, tx, JobTransferAccepted, map[string]string{"transfer_id": id}); err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		h.transferFail(w, "aceitar transferência", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{UserID: user.ID, Action: "ticket.transfer_accept", Entity: "ticket", EntityID: ticketID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"transfer": id, "from": fromID}})
	httpx.JSON(w, http.StatusOK, map[string]any{"ticket_id": ticketID})
}

type Transfer struct {
	ID          string     `json:"id"`
	TicketID    string     `json:"ticket_id"`
	Direction   string     `json:"direction"` // in (para mim) ou out (eu ofereci)
	OtherName   string     `json:"other_name"`
	OtherEmail  string     `json:"other_email"`
	EventTitle  string     `json:"event_title"`
	EventStarts time.Time  `json:"event_starts_at"`
	Description string     `json:"description"`
	Status      string     `json:"status"` // pending, accepted, cancelled
	CreatedAt   time.Time  `json:"created_at"`
	ResolvedAt  *time.Time `json:"resolved_at"`
}

// Transfers lista as transferências abertas: recebidas (pelo e-mail da conta) e oferecidas.
// Com ?history=1, lista também as já aceitas ou canceladas (as 100 mais recentes), para o histórico da conta.
func (h *Handler) Transfers(w http.ResponseWriter, r *http.Request) {
	h.respondTransfers(w, r, http.StatusOK)
}

func (h *Handler) respondTransfers(w http.ResponseWriter, r *http.Request, status int) {
	user, _ := auth.UserFromContext(r.Context())
	history := r.URL.Query().Get("history") == "1"
	// Recebidas: abertas pelo e-mail da conta; no histórico, só as que esta conta aceitou
	// (uma oferta cancelada para o e-mail não interessa a quem nunca a viu aceita).
	rows, err := h.pool.Query(r.Context(),
		`SELECT tr.id, tr.ticket_id,
		        CASE WHEN tr.from_user_id = $1 THEN 'out' ELSE 'in' END,
		        CASE WHEN tr.from_user_id = $1 THEN coalesce(tu.name, '') ELSE fu.name END,
		        CASE WHEN tr.from_user_id = $1 THEN tr.to_email::text ELSE '' END,
		        e.title, e.starts_at, i.description, tr.status, tr.created_at, tr.resolved_at
		 FROM ticket_transfers tr
		 JOIN tickets t ON t.id = tr.ticket_id
		 JOIN events e ON e.id = t.event_id
		 JOIN order_items i ON i.id = t.order_item_id
		 JOIN users fu ON fu.id = tr.from_user_id
		 LEFT JOIN users tu ON tu.id = tr.to_user_id
		 WHERE (tr.status = 'pending' AND (tr.from_user_id = $1 OR tr.to_email = $2))
		    OR ($3 AND tr.status <> 'pending' AND (tr.from_user_id = $1 OR (tr.status = 'accepted' AND tr.to_user_id = $1)))
		 ORDER BY coalesce(tr.resolved_at, tr.created_at) DESC
		 LIMIT 100`, user.ID, user.Email, history)
	if err != nil {
		httpx.Internal(w, "listar transferências", err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Transfer, error) {
		var t Transfer
		return t, row.Scan(&t.ID, &t.TicketID, &t.Direction, &t.OtherName, &t.OtherEmail, &t.EventTitle, &t.EventStarts,
			&t.Description, &t.Status, &t.CreatedAt, &t.ResolvedAt)
	})
	if err != nil {
		httpx.Internal(w, "listar transferências", err)
		return
	}
	if list == nil {
		list = []Transfer{}
	}
	httpx.JSON(w, status, map[string]any{"transfers": list})
}

// ---------- Ingresso avulso (para quem recebeu por transferência) ----------

type TicketView struct {
	ID              string     `json:"id"`
	Code            string     `json:"code"`
	Status          string     `json:"status"`
	Description     string     `json:"description"`
	UsedAt          *time.Time `json:"used_at"`
	EventID         string     `json:"event_id"`
	EventSlug       string     `json:"event_slug"`
	EventTitle      string     `json:"event_title"`
	VenueName       string     `json:"venue_name"`
	Address         string     `json:"address"`
	City            string     `json:"city"`
	StartsAt        time.Time  `json:"starts_at"`
	TransferUntil   time.Time  `json:"transfer_until"`
	PendingTransfer *string    `json:"pending_transfer_to"` // e-mail, se houver oferta aberta
}

// Get mostra um ingresso do titular, com o QR (código) e se pode ser transferido.
func (h *Handler) Get(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	id, ok := httpx.PathUUID(w, r, "ticketID")
	if !ok {
		return
	}
	var t TicketView
	err := h.pool.QueryRow(r.Context(),
		`SELECT t.id, t.code, t.status, i.description, t.used_at, e.id, e.slug, e.title, e.venue_name, e.address, e.city,
		        e.starts_at, e.starts_at - make_interval(mins => e.transfer_cutoff_minutes),
		        (SELECT to_email::text FROM ticket_transfers WHERE ticket_id = t.id AND status = 'pending')
		 FROM tickets t JOIN order_items i ON i.id = t.order_item_id JOIN events e ON e.id = t.event_id
		 WHERE t.id = $1 AND t.holder_user_id = $2`, id, user.ID).
		Scan(&t.ID, &t.Code, &t.Status, &t.Description, &t.UsedAt, &t.EventID, &t.EventSlug, &t.EventTitle, &t.VenueName,
			&t.Address, &t.City, &t.StartsAt, &t.TransferUntil, &t.PendingTransfer)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Ingresso não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "buscar ingresso", err)
		return
	}
	if t.Status != "valid" {
		t.Code = "" // ingresso usado ou cancelado não mostra mais o QR
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ticket": t})
}

// ---------- E-mails ----------

func (m *Mailer) transferInfo(ctx context.Context, payload json.RawMessage) (toEmail, fromName, toName, title, desc, code string,
	starts time.Time, status string, err error) {
	var p struct {
		TransferID string `json:"transfer_id"`
	}
	if err = json.Unmarshal(payload, &p); err != nil {
		return
	}
	err = m.pool.QueryRow(ctx,
		`SELECT tr.to_email::text, fu.name, coalesce(tu.name, ''), e.title, i.description, t.code, e.starts_at, tr.status
		 FROM ticket_transfers tr
		 JOIN users fu ON fu.id = tr.from_user_id
		 LEFT JOIN users tu ON tu.id = tr.to_user_id
		 JOIN tickets t ON t.id = tr.ticket_id
		 JOIN order_items i ON i.id = t.order_item_id
		 JOIN events e ON e.id = t.event_id
		 WHERE tr.id = $1`, p.TransferID).Scan(&toEmail, &fromName, &toName, &title, &desc, &code, &starts, &status)
	return
}

// SendTransferOffer avisa a pessoa que alguém quer passar um ingresso para ela.
func (m *Mailer) SendTransferOffer(ctx context.Context, payload json.RawMessage) error {
	to, from, _, title, desc, _, starts, status, err := m.transferInfo(ctx, payload)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "pending") {
		return nil
	}
	if err != nil {
		return err
	}
	link := m.appOrigin + "/conta"
	e := mailpkg.Escape
	text := fmt.Sprintf("Olá!\n\n%s quer transferir um ingresso para você:\n\n%s — %s\n%s\n\n"+
		"Para receber, entre no Ticket Foco com este e-mail (%s) ou crie uma conta com ele, e aceite em %s\n\n"+
		"Se você não conhece quem enviou, ignore este e-mail.\n", from, title, desc, FormatDate(starts), to, link)
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p><b>%s</b> quer transferir um ingresso para você:</p>`+
		`<p style="padding:12px 16px;background:#f4f4f5;border-radius:8px"><b>%s</b><br>%s<br>%s</p>`+
		`<p>Para receber, entre no Ticket Foco com este e-mail (%s) ou crie uma conta com ele e aceite a transferência.</p>`+
		`<p><a href="%s" style="display:inline-block;background:#5b34f5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Ver transferência</a></p>`+
		`<p style="font-size:13px;color:#52525b">Se você não conhece quem enviou, ignore este e-mail.</p></div>`,
		e(from), e(title), e(desc), e(FormatDate(starts)), e(to), e(link))
	return m.sender.Send(ctx, mailpkg.Message{To: to, Subject: from + " quer transferir um ingresso para você", Text: text, HTML: html})
}

// SendTransferAccepted manda para quem recebeu o ingresso com o QR novo.
func (m *Mailer) SendTransferAccepted(ctx context.Context, payload json.RawMessage) error {
	to, from, toName, title, desc, code, starts, status, err := m.transferInfo(ctx, payload)
	if errors.Is(err, pgx.ErrNoRows) || (err == nil && status != "accepted") {
		return nil
	}
	if err != nil {
		return err
	}
	png, err := qrcode.Encode(code, qrcode.Medium, 320)
	if err != nil {
		return err
	}
	first := toName
	if f := strings.Fields(toName); len(f) > 0 {
		first = f[0]
	}
	link := m.appOrigin + "/conta"
	e := mailpkg.Escape
	text := fmt.Sprintf("Olá, %s!\n\nVocê recebeu de %s um ingresso para %s (%s), %s.\n\nCódigo: %s\n\nVeja o QR Code em %s\n",
		first, from, title, desc, FormatDate(starts), code, link)
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p>Olá, %s! Você recebeu de <b>%s</b> um ingresso para <b>%s</b>.</p>`+
		`<div style="margin:16px 0;padding:16px;border:1px solid #e4e4e7;border-radius:12px;text-align:center">`+
		`<p style="margin:0 0 8px">%s · %s</p><img src="cid:ingresso" width="220" height="220" alt="QR Code do ingresso">`+
		`<p style="margin:8px 0 0;font-family:monospace;font-size:12px;color:#52525b">%s</p></div>`+
		`<p><a href="%s" style="color:#5b34f5">Ver meus ingressos no site</a></p></div>`,
		e(first), e(from), e(title), e(desc), e(FormatDate(starts)), e(code), e(link))
	return m.sender.Send(ctx, mailpkg.Message{To: to, Subject: "Você recebeu um ingresso: " + title, Text: text, HTML: html,
		Inline: []mailpkg.Inline{{CID: "ingresso", ContentType: "image/png", Data: png}}})
}
