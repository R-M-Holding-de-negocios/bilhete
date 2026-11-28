// Package auth cuida de cadastro, login e sessão.
package auth

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/mail"
	"strings"
	"time"
	"unicode/utf8"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/httpx"
)

const cookieName = "tf_session"

// Hash usado para gastar o mesmo tempo quando o e-mail não existe,
// evitando revelar quais e-mails têm conta.
var dummyHash, _ = HashPassword("senha-que-ninguem-usa")

type Handler struct {
	store      *Store
	audit      *audit.Logger
	sessionTTL time.Duration
	secure     bool // cookie só por HTTPS (produção)
}

func NewHandler(store *Store, auditLog *audit.Logger, sessionTTL time.Duration, secure bool) *Handler {
	return &Handler{store: store, audit: auditLog, sessionTTL: sessionTTL, secure: secure}
}

type registerRequest struct {
	Name     string `json:"name"`
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (h *Handler) Register(w http.ResponseWriter, r *http.Request) {
	var req registerRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	req.Name = strings.TrimSpace(req.Name)
	req.Email = strings.ToLower(strings.TrimSpace(req.Email))

	if n := utf8.RuneCountInString(req.Name); n < 2 || n > 100 {
		httpx.Error(w, http.StatusUnprocessableEntity, "invalid_name", "Informe seu nome completo.")
		return
	}
	if !validEmail(req.Email) {
		httpx.Error(w, http.StatusUnprocessableEntity, "invalid_email", "Informe um e-mail válido.")
		return
	}
	if n := utf8.RuneCountInString(req.Password); n < 8 || n > 128 {
		httpx.Error(w, http.StatusUnprocessableEntity, "invalid_password", "A senha deve ter pelo menos 8 caracteres.")
		return
	}

	hash, err := HashPassword(req.Password)
	if err != nil {
		h.internalError(w, "hash de senha", err)
		return
	}
	user, err := h.store.CreateUser(r.Context(), req.Name, req.Email, hash)
	if errors.Is(err, ErrEmailTaken) {
		httpx.Error(w, http.StatusConflict, "email_taken", "Já existe uma conta com este e-mail.")
		return
	}
	if err != nil {
		h.internalError(w, "criar usuário", err)
		return
	}

	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "auth.register", Entity: "user", EntityID: user.ID, IP: httpx.ClientIP(r),
	})
	if err := h.startSession(w, r, user); err != nil {
		h.internalError(w, "criar sessão", err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]any{"user": user})
}

type loginRequest struct {
	Email    string `json:"email"`
	Password string `json:"password"`
}

func (h *Handler) Login(w http.ResponseWriter, r *http.Request) {
	var req loginRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))

	user, err := h.store.UserByEmail(r.Context(), email)
	if err != nil && !errors.Is(err, ErrNotFound) {
		h.internalError(w, "buscar usuário", err)
		return
	}
	hash := user.passwordHash
	if errors.Is(err, ErrNotFound) {
		hash = dummyHash
	}
	ok, verr := VerifyPassword(req.Password, hash)
	if errors.Is(err, ErrNotFound) || verr != nil || !ok {
		h.audit.Log(r.Context(), audit.Entry{
			UserID: user.ID, Action: "auth.login_failed", IP: httpx.ClientIP(r),
			Metadata: map[string]any{"email": email},
		})
		httpx.Error(w, http.StatusUnauthorized, "invalid_credentials", "E-mail ou senha incorretos.")
		return
	}

	h.audit.Log(r.Context(), audit.Entry{
		UserID: user.ID, Action: "auth.login", Entity: "user", EntityID: user.ID, IP: httpx.ClientIP(r),
	})
	if err := h.startSession(w, r, user); err != nil {
		h.internalError(w, "criar sessão", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"user": user})
}

func (h *Handler) Logout(w http.ResponseWriter, r *http.Request) {
	if c, err := r.Cookie(cookieName); err == nil && c.Value != "" {
		if err := h.store.DeleteSession(r.Context(), c.Value); err != nil {
			h.internalError(w, "encerrar sessão", err)
			return
		}
	}
	h.setCookie(w, "", -1)
	w.WriteHeader(http.StatusNoContent)
}

func (h *Handler) Me(w http.ResponseWriter, r *http.Request) {
	user, _ := UserFromContext(r.Context())
	httpx.JSON(w, http.StatusOK, map[string]any{"user": user})
}

// RequireUser exige sessão válida e coloca o usuário no contexto da requisição.
// AccountHeader leva o id da conta que a página acha que está conectada.
const AccountHeader = "X-Account"

func (h *Handler) RequireUser(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		c, err := r.Cookie(cookieName)
		if err != nil || c.Value == "" {
			httpx.Error(w, http.StatusUnauthorized, "unauthenticated", "Faça login para continuar.")
			return
		}
		user, err := h.store.UserBySessionToken(r.Context(), c.Value)
		if errors.Is(err, ErrNotFound) {
			h.setCookie(w, "", -1)
			httpx.Error(w, http.StatusUnauthorized, "unauthenticated", "Sua sessão expirou. Faça login novamente.")
			return
		}
		if err != nil {
			h.internalError(w, "validar sessão", err)
			return
		}
		// O cookie de sessão vale para todas as abas do navegador. Se a pessoa entrou com outra conta em
		// outra aba, esta aba ainda pensa que é a conta antiga: o site manda qual conta espera
		// (X-Account) e recusamos, para nada ser comprado ou transferido na conta errada.
		if want := r.Header.Get(AccountHeader); want != "" && want != user.ID {
			httpx.Error(w, http.StatusConflict, "session_changed",
				"Você entrou com outra conta em outra aba. Esta página foi atualizada para a conta atual; confira e tente de novo.")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey{}, user)))
	})
}

// RequireAdmin exige que o usuário logado seja administrador da plataforma.
// Deve vir depois de RequireUser.
func RequireAdmin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if u, ok := UserFromContext(r.Context()); !ok || !u.IsPlatformAdmin {
			httpx.Error(w, http.StatusForbidden, "forbidden", "Você não tem acesso a esta área.")
			return
		}
		next.ServeHTTP(w, r)
	})
}

type userKey struct{}

func UserFromContext(ctx context.Context) (User, bool) {
	u, ok := ctx.Value(userKey{}).(User)
	return u, ok
}

func (h *Handler) startSession(w http.ResponseWriter, r *http.Request, user User) error {
	ua := r.UserAgent()
	if len(ua) > 300 {
		ua = ua[:300]
	}
	token, err := h.store.CreateSession(r.Context(), user.ID, httpx.ClientIP(r), ua, h.sessionTTL)
	if err != nil {
		return err
	}
	h.setCookie(w, token, int(h.sessionTTL.Seconds()))
	return nil
}

func (h *Handler) setCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   h.secure,
		SameSite: http.SameSiteLaxMode,
	})
}

func (h *Handler) internalError(w http.ResponseWriter, what string, err error) {
	slog.Error("erro interno", "onde", what, "err", err)
	httpx.Error(w, http.StatusInternalServerError, "internal", "Algo deu errado. Tente novamente em instantes.")
}

func validEmail(s string) bool {
	if len(s) > 254 {
		return false
	}
	addr, err := mail.ParseAddress(s)
	if err != nil || addr.Address != s {
		return false
	}
	at := strings.LastIndex(s, "@")
	return at > 0 && strings.Contains(s[at+1:], ".")
}
