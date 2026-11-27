package organizer

import (
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
)

type Member struct {
	UserID    string    `json:"user_id"`
	Name      string    `json:"name"`
	Email     string    `json:"email"`
	Role      string    `json:"role"`
	CreatedAt time.Time `json:"created_at"`
}

func validRole(r string) bool { return r == RoleAdmin || r == RoleFinance || r == RoleDoor }

// Members lista a equipe do produtor.
func (h *Handler) Members(w http.ResponseWriter, r *http.Request) {
	org := FromContext(r.Context())
	rows, err := h.store.pool.Query(r.Context(),
		`SELECT u.id, u.name, u.email, m.role, m.created_at
		 FROM organizer_members m JOIN users u ON u.id = m.user_id
		 WHERE m.organizer_id = $1 ORDER BY m.created_at`, org.ID)
	if err != nil {
		httpx.Internal(w, "listar equipe", err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (Member, error) {
		var m Member
		return m, row.Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.CreatedAt)
	})
	if err != nil {
		httpx.Internal(w, "listar equipe", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"members": list})
}

// AddMember coloca na equipe uma pessoa que já tem conta, pelo e-mail.
func (h *Handler) AddMember(w http.ResponseWriter, r *http.Request) {
	org := FromContext(r.Context())
	admin, _ := auth.UserFromContext(r.Context())
	var req struct {
		Email string `json:"email"`
		Role  string `json:"role"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	email := strings.ToLower(strings.TrimSpace(req.Email))
	if !validRole(req.Role) {
		httpx.Invalid(w, "invalid_role", "Escolha um papel: administrador, financeiro ou portaria.")
		return
	}
	var m Member
	err := h.store.pool.QueryRow(r.Context(),
		`WITH u AS (SELECT id, name, email FROM users WHERE email = $2),
		      ins AS (INSERT INTO organizer_members (organizer_id, user_id, role)
		              SELECT $1, u.id, $3 FROM u RETURNING user_id, role, created_at)
		 SELECT u.id, u.name, u.email, ins.role, ins.created_at FROM ins JOIN u ON u.id = ins.user_id`,
		org.ID, email, req.Role).Scan(&m.UserID, &m.Name, &m.Email, &m.Role, &m.CreatedAt)
	var pgErr *pgconn.PgError
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		httpx.Error(w, http.StatusNotFound, "user_not_found",
			"Não encontramos uma conta com este e-mail. Peça para a pessoa criar uma conta no site e tente de novo.")
		return
	case errors.As(err, &pgErr) && pgErr.Code == "23505":
		httpx.Error(w, http.StatusConflict, "already_member", "Esta pessoa já faz parte da equipe.")
		return
	case err != nil:
		httpx.Internal(w, "adicionar membro", err)
		return
	}
	h.audit.Log(r.Context(), audit.Entry{
		UserID: admin.ID, Action: "organizer.member_add", Entity: "organizer", EntityID: org.ID, IP: httpx.ClientIP(r),
		Metadata: map[string]any{"member": m.UserID, "role": m.Role},
	})
	httpx.JSON(w, http.StatusCreated, map[string]any{"member": m})
}

// errLastAdmin impede o produtor de ficar sem nenhum administrador.
var errLastAdmin = errors.New("último administrador")

// changeMember troca o papel (role != "") ou remove (role == "") um membro, sem deixar o produtor sem administrador.
func (h *Handler) changeMember(r *http.Request, orgID, userID, role string) error {
	ctx := r.Context()
	tx, err := h.store.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	// Trava a equipe do produtor durante a mudança, para duas remoções simultâneas não zerarem os administradores.
	if _, err := tx.Exec(ctx, `SELECT 1 FROM organizers WHERE id = $1 FOR UPDATE`, orgID); err != nil {
		return err
	}
	var tag pgconn.CommandTag
	if role == "" {
		tag, err = tx.Exec(ctx, `DELETE FROM organizer_members WHERE organizer_id = $1 AND user_id = $2`, orgID, userID)
	} else {
		tag, err = tx.Exec(ctx, `UPDATE organizer_members SET role = $3 WHERE organizer_id = $1 AND user_id = $2`, orgID, userID, role)
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	var admins int
	if err := tx.QueryRow(ctx, `SELECT count(*) FROM organizer_members WHERE organizer_id = $1 AND role = 'admin'`, orgID).
		Scan(&admins); err != nil {
		return err
	}
	if admins == 0 {
		return errLastAdmin
	}
	return tx.Commit(ctx)
}

func (h *Handler) memberResult(w http.ResponseWriter, r *http.Request, err error, action string, meta map[string]any) {
	org := FromContext(r.Context())
	admin, _ := auth.UserFromContext(r.Context())
	switch {
	case errors.Is(err, ErrNotFound):
		httpx.Error(w, http.StatusNotFound, "not_found", "Esta pessoa não faz parte da equipe.")
	case errors.Is(err, errLastAdmin):
		httpx.Error(w, http.StatusConflict, "last_admin", "A equipe precisa de pelo menos um administrador.")
	case err != nil:
		httpx.Internal(w, action, err)
	default:
		h.audit.Log(r.Context(), audit.Entry{
			UserID: admin.ID, Action: action, Entity: "organizer", EntityID: org.ID, IP: httpx.ClientIP(r), Metadata: meta,
		})
		w.WriteHeader(http.StatusNoContent)
	}
}

func (h *Handler) UpdateMember(w http.ResponseWriter, r *http.Request) {
	org := FromContext(r.Context())
	userID, ok := httpx.PathUUID(w, r, "userID")
	if !ok {
		return
	}
	var req struct {
		Role string `json:"role"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	if !validRole(req.Role) {
		httpx.Invalid(w, "invalid_role", "Escolha um papel: administrador, financeiro ou portaria.")
		return
	}
	err := h.changeMember(r, org.ID, userID, req.Role)
	h.memberResult(w, r, err, "organizer.member_role", map[string]any{"member": userID, "role": req.Role})
}

func (h *Handler) RemoveMember(w http.ResponseWriter, r *http.Request) {
	org := FromContext(r.Context())
	userID, ok := httpx.PathUUID(w, r, "userID")
	if !ok {
		return
	}
	err := h.changeMember(r, org.ID, userID, "")
	h.memberResult(w, r, err, "organizer.member_remove", map[string]any{"member": userID})
}
