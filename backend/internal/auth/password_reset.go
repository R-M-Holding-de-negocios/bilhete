package auth

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/jobs"
	"ticketfoco/internal/mail"
)

// JobPasswordResetEmail envia o link de nova senha. O payload tem o token e é apagado depois do envio.
const JobPasswordResetEmail = "password_reset_email"

const resetTTL = time.Hour

// Forgot recebe o e-mail e, se houver conta, manda o link para criar uma nova senha.
// A resposta é sempre a mesma, para não revelar quais e-mails têm conta.
func (h *Handler) Forgot(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Email string `json:"email"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	ctx := r.Context()
	user, err := h.store.UserByEmail(ctx, email)
	if err != nil && !errors.Is(err, ErrNotFound) {
		h.internalError(w, "buscar usuário", err)
		return
	}
	if err == nil {
		if err := h.createReset(ctx, user.ID); err != nil {
			h.internalError(w, "criar pedido de nova senha", err)
			return
		}
		h.audit.Log(ctx, audit.Entry{UserID: user.ID, Action: "auth.password_reset_request", Entity: "user",
			EntityID: user.ID, IP: httpx.ClientIP(r)})
	}
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) createReset(ctx context.Context, userID string) error {
	raw := make([]byte, 32)
	if _, err := rand.Read(raw); err != nil {
		return err
	}
	token := base64.RawURLEncoding.EncodeToString(raw)
	tx, err := h.store.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Limita a 3 pedidos por hora por conta (evita encher a caixa de alguém).
	var recent int
	if err := tx.QueryRow(ctx,
		`SELECT count(*) FROM password_resets WHERE user_id = $1 AND created_at > now() - interval '1 hour'`, userID).
		Scan(&recent); err != nil {
		return err
	}
	if recent >= 3 {
		return nil
	}
	if _, err := tx.Exec(ctx, `INSERT INTO password_resets (token_hash, user_id, expires_at) VALUES ($1, $2, $3)`,
		hashToken(token), userID, time.Now().Add(resetTTL)); err != nil {
		return err
	}
	if err := jobs.Enqueue(ctx, tx, JobPasswordResetEmail, map[string]string{"user_id": userID, "token": token}); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// Reset troca a senha usando o token do e-mail. Encerra todas as sessões abertas da conta.
func (h *Handler) Reset(w http.ResponseWriter, r *http.Request) {
	var req struct {
		Token    string `json:"token"`
		Password string `json:"password"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	if n := utf8.RuneCountInString(req.Password); n < 8 || n > 128 {
		httpx.Invalid(w, "invalid_password", "A senha deve ter pelo menos 8 caracteres.")
		return
	}
	hash, err := HashPassword(req.Password)
	if err != nil {
		h.internalError(w, "hash de senha", err)
		return
	}
	ctx := r.Context()
	tx, err := h.store.pool.Begin(ctx)
	if err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	defer tx.Rollback(ctx)
	var userID string
	err = tx.QueryRow(ctx,
		`UPDATE password_resets SET used_at = now()
		 WHERE token_hash = $1 AND used_at IS NULL AND expires_at > now() RETURNING user_id`,
		hashToken(strings.TrimSpace(req.Token))).Scan(&userID)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusGone, "invalid_token", "Este link não vale mais. Peça um novo na tela de login.")
		return
	}
	if err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	if _, err := tx.Exec(ctx, `UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, userID, hash); err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	if _, err := tx.Exec(ctx, `DELETE FROM sessions WHERE user_id = $1`, userID); err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	// Os outros links pendentes da mesma conta deixam de valer.
	if _, err := tx.Exec(ctx, `UPDATE password_resets SET used_at = now() WHERE user_id = $1 AND used_at IS NULL`, userID); err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	if err := tx.Commit(ctx); err != nil {
		h.internalError(w, "nova senha", err)
		return
	}
	h.audit.Log(ctx, audit.Entry{UserID: userID, Action: "auth.password_reset", Entity: "user", EntityID: userID, IP: httpx.ClientIP(r)})
	w.WriteHeader(http.StatusNoContent)
}

// ChangePassword troca a senha de quem está logado, conferindo a senha atual. Encerra as outras sessões.
func (h *Handler) ChangePassword(w http.ResponseWriter, r *http.Request) {
	user, _ := UserFromContext(r.Context())
	var req struct {
		Current string `json:"current_password"`
		New     string `json:"new_password"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	if n := utf8.RuneCountInString(req.New); n < 8 || n > 128 {
		httpx.Invalid(w, "invalid_password", "A nova senha deve ter pelo menos 8 caracteres.")
		return
	}
	full, err := h.store.UserByEmail(r.Context(), user.Email)
	if err != nil {
		h.internalError(w, "trocar senha", err)
		return
	}
	if ok, err := VerifyPassword(req.Current, full.passwordHash); err != nil || !ok {
		httpx.Error(w, http.StatusUnauthorized, "invalid_credentials", "A senha atual não confere.")
		return
	}
	hash, err := HashPassword(req.New)
	if err != nil {
		h.internalError(w, "hash de senha", err)
		return
	}
	current := ""
	if c, err := r.Cookie(cookieName); err == nil {
		current = c.Value
	}
	if _, err := h.store.pool.Exec(r.Context(), `UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1`, user.ID, hash); err != nil {
		h.internalError(w, "trocar senha", err)
		return
	}
	if _, err := h.store.pool.Exec(r.Context(), `DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2`, user.ID, hashToken(current)); err != nil {
		h.internalError(w, "trocar senha", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "auth.password_change", Entity: "user", EntityID: user.ID, IP: httpx.ClientIP(r)})
	w.WriteHeader(http.StatusNoContent)
}

// ResetMailer envia o e-mail com o link de nova senha.
type ResetMailer struct {
	Pool      *pgxpool.Pool
	Sender    mail.Sender
	AppOrigin string
}

func (m ResetMailer) Send(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		UserID string `json:"user_id"`
		Token  string `json:"token"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	if p.Token == "" {
		return nil
	}
	var name, email string
	err := m.Pool.QueryRow(ctx, `SELECT name, email FROM users WHERE id = $1`, p.UserID).Scan(&name, &email)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	link := m.AppOrigin + "/redefinir-senha?token=" + p.Token
	first := name
	if f := strings.Fields(name); len(f) > 0 {
		first = f[0]
	}
	e := mail.Escape
	text := fmt.Sprintf("Olá, %s!\n\nRecebemos um pedido para criar uma nova senha na sua conta do Ticket Foco.\n\n"+
		"Use este link em até 1 hora:\n%s\n\nSe não foi você, ignore este e-mail: sua senha continua a mesma.\n", first, link)
	html := fmt.Sprintf(`<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p>Olá, %s!</p><p>Recebemos um pedido para criar uma nova senha na sua conta.</p>`+
		`<p><a href="%s" style="display:inline-block;background:#5b34f5;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Criar nova senha</a></p>`+
		`<p style="font-size:13px;color:#52525b">O link vale por 1 hora. Se não foi você, ignore este e-mail: sua senha continua a mesma.</p></div>`,
		e(first), e(link))
	return m.Sender.Send(ctx, mail.Message{To: email, Subject: "Criar nova senha no Ticket Foco", Text: text, HTML: html})
}
