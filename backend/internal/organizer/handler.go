// Package organizer cuida do cadastro e da aprovação de produtores.
package organizer

import (
	"context"
	"errors"
	"net/http"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/brdoc"
	"ticketfoco/internal/httpx"
)

type Handler struct {
	store *Store
	audit *audit.Logger
}

func NewHandler(store *Store, auditLog *audit.Logger) *Handler {
	return &Handler{store: store, audit: auditLog}
}

type applyRequest struct {
	Name         string `json:"name"`
	LegalName    string `json:"legal_name"`
	DocumentType string `json:"document_type"`
	Document     string `json:"document"`
	Phone        string `json:"phone"`
	City         string `json:"city"`
}

// Apply registra o pedido de cadastro de um produtor, que fica aguardando aprovação.
func (h *Handler) Apply(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	var req applyRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	in := Input{
		Name:         strings.TrimSpace(req.Name),
		LegalName:    strings.TrimSpace(req.LegalName),
		DocumentType: req.DocumentType,
		Document:     brdoc.Normalize(req.Document),
		Phone:        onlyDigits(req.Phone),
		City:         strings.TrimSpace(req.City),
	}
	switch {
	case !lenBetween(in.Name, 2, 80):
		httpx.Invalid(w, "invalid_name", "Informe o nome que aparecerá para o público.")
	case !lenBetween(in.LegalName, 3, 150):
		httpx.Invalid(w, "invalid_legal_name", "Informe o nome completo ou a razão social.")
	case in.DocumentType == "cpf" && !brdoc.ValidCPF(in.Document):
		httpx.Invalid(w, "invalid_document", "CPF inválido. Confira os números.")
	case in.DocumentType == "cnpj" && !brdoc.ValidCNPJ(in.Document):
		httpx.Invalid(w, "invalid_document", "CNPJ inválido. Confira os números.")
	case in.DocumentType != "cpf" && in.DocumentType != "cnpj":
		httpx.Invalid(w, "invalid_document_type", "Escolha CPF ou CNPJ.")
	case len(in.Phone) < 10 || len(in.Phone) > 11:
		httpx.Invalid(w, "invalid_phone", "Informe o telefone com DDD.")
	case !lenBetween(in.City, 2, 80):
		httpx.Invalid(w, "invalid_city", "Informe a cidade.")
	default:
		org, err := h.store.Create(r.Context(), user.ID, in)
		if errors.Is(err, ErrDocumentTaken) {
			httpx.Error(w, http.StatusConflict, "document_taken", "Já existe um produtor cadastrado com este documento.")
			return
		}
		if err != nil {
			httpx.Internal(w, "criar produtor", err)
			return
		}
		h.audit.Log(r.Context(), audit.Entry{
			UserID: user.ID, Action: "organizer.apply", Entity: "organizer", EntityID: org.ID, IP: httpx.ClientIP(r),
		})
		httpx.JSON(w, http.StatusCreated, map[string]any{"organizer": org})
	}
}

// Mine lista os produtores dos quais o usuário logado faz parte.
func (h *Handler) Mine(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	list, err := h.store.ListByUser(r.Context(), user.ID)
	if err != nil {
		httpx.Internal(w, "listar produtores", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"organizers": list})
}

// Papéis da equipe de um produtor.
const (
	RoleAdmin   = "admin"   // tudo
	RoleFinance = "finance" // vendas, pedidos e financeiro
	RoleDoor    = "door"    // só portaria
)

// RequireApprovedAdmin libera a rota só para administradores de um produtor aprovado.
func (h *Handler) RequireApprovedAdmin(next http.Handler) http.Handler {
	return h.RequireRole(RoleAdmin)(next)
}

// RequireRole libera a rota para membros de um produtor aprovado com um dos papéis indicados.
// Lê o produtor do parâmetro {orgID} e o coloca no contexto.
func (h *Handler) RequireRole(roles ...string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler { return h.requireRole(roles, next) }
}

func (h *Handler) requireRole(roles []string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		user, _ := auth.UserFromContext(r.Context())
		orgID, ok := httpx.PathUUID(w, r, "orgID")
		if !ok {
			return
		}
		org, err := h.store.Membership(r.Context(), orgID, user.ID)
		if errors.Is(err, ErrNotFound) {
			httpx.Error(w, http.StatusNotFound, "not_found", "Produtor não encontrado.")
			return
		}
		if err != nil {
			httpx.Internal(w, "conferir acesso ao produtor", err)
			return
		}
		if !slices.Contains(roles, org.Role) {
			httpx.Error(w, http.StatusForbidden, "forbidden", "Seu acesso não permite esta ação.")
			return
		}
		if org.Status != "approved" {
			httpx.Error(w, http.StatusForbidden, "organizer_not_approved", "Este produtor ainda não está aprovado.")
			return
		}
		next.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), orgKey{}, org)))
	})
}

type orgKey struct{}

func FromContext(ctx context.Context) Organizer {
	o, _ := ctx.Value(orgKey{}).(Organizer)
	return o
}

// --- Administração da plataforma ---

func (h *Handler) AdminList(w http.ResponseWriter, r *http.Request) {
	status := r.URL.Query().Get("status")
	if status != "" && !validStatus(status) {
		httpx.Invalid(w, "invalid_status", "Situação desconhecida.")
		return
	}
	list, err := h.store.AdminList(r.Context(), status)
	if err != nil {
		httpx.Internal(w, "listar produtores (admin)", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"organizers": list})
}

type statusRequest struct {
	Status string `json:"status"`
	Reason string `json:"reason"`
}

// AdminSetStatus aprova, recusa, suspende ou reativa um produtor.
func (h *Handler) AdminSetStatus(w http.ResponseWriter, r *http.Request) {
	admin, _ := auth.UserFromContext(r.Context())
	orgID, ok := httpx.PathUUID(w, r, "orgID")
	if !ok {
		return
	}
	var req statusRequest
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	req.Reason = strings.TrimSpace(req.Reason)
	if !validStatus(req.Status) || req.Status == "pending" {
		httpx.Invalid(w, "invalid_status", "Situação desconhecida.")
		return
	}
	if (req.Status == "rejected" || req.Status == "suspended") && !lenBetween(req.Reason, 5, 500) {
		httpx.Invalid(w, "reason_required", "Explique o motivo. O produtor verá este texto.")
		return
	}
	if req.Status == "approved" {
		req.Reason = ""
	}
	org, err := h.store.SetStatus(r.Context(), orgID, req.Status, req.Reason, admin.ID)
	if errors.Is(err, ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Produtor não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "alterar situação do produtor", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: admin.ID, Action: "organizer.status_change", Entity: "organizer", EntityID: org.ID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"status": req.Status, "reason": req.Reason},
	})
	httpx.JSON(w, http.StatusOK, map[string]any{"organizer": org})
}

// walletRe aceita o formato do walletId do Asaas (UUID) e similares, sem espaços.
var walletRe = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)

// AdminSetWallet cadastra a carteira do produtor no gateway, para onde vai a parte dele no split.
func (h *Handler) AdminSetWallet(w http.ResponseWriter, r *http.Request) {
	admin, _ := auth.UserFromContext(r.Context())
	orgID, ok := httpx.PathUUID(w, r, "orgID")
	if !ok {
		return
	}
	var req struct {
		WalletID string `json:"wallet_id"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	req.WalletID = strings.TrimSpace(req.WalletID)
	if req.WalletID != "" && !walletRe.MatchString(req.WalletID) {
		httpx.Invalid(w, "invalid_wallet", "Carteira inválida. Copie o walletId exatamente como aparece no Asaas.")
		return
	}
	org, err := h.store.SetWallet(r.Context(), orgID, req.WalletID)
	if errors.Is(err, ErrNotFound) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Produtor não encontrado.")
		return
	}
	if err != nil {
		httpx.Internal(w, "gravar carteira do produtor", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: admin.ID, Action: "organizer.set_wallet", Entity: "organizer", EntityID: org.ID,
		IP: httpx.ClientIP(r), Metadata: map[string]any{"wallet_id": req.WalletID},
	})
	httpx.JSON(w, http.StatusOK, map[string]any{"organizer": org})
}

func validStatus(s string) bool {
	return s == "pending" || s == "approved" || s == "rejected" || s == "suspended"
}

func lenBetween(s string, min, max int) bool {
	n := utf8.RuneCountInString(s)
	return n >= min && n <= max
}

func onlyDigits(s string) string {
	var b strings.Builder
	for _, r := range s {
		if r >= '0' && r <= '9' {
			b.WriteRune(r)
		}
	}
	return b.String()
}
