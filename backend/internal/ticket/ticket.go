// Package ticket cuida do que acontece com o ingresso depois da compra:
// e-mail com QR Code e validação na portaria.
package ticket

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/organizer"
)

type Handler struct {
	pool  *pgxpool.Pool
	audit *audit.Logger
}

func NewHandler(pool *pgxpool.Pool, auditLog *audit.Logger) *Handler {
	return &Handler{pool: pool, audit: auditLog}
}

// Resultado de uma leitura na portaria.
const (
	ResultOK          = "ok"
	ResultAlreadyUsed = "already_used"
	ResultCancelled   = "cancelled"
	ResultWrongEvent  = "wrong_event"
	ResultNotFound    = "not_found"
)

type CheckinResult struct {
	Result      string     `json:"result"`
	Description string     `json:"description,omitempty"` // tipo e lote
	HolderName  string     `json:"holder_name,omitempty"`
	UsedAt      *time.Time `json:"used_at,omitempty"`
}

// NormalizeCode aceita o código com espaços, traços ou maiúsculas (digitado à mão).
func NormalizeCode(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// Checkin valida um ingresso. Só a primeira leitura passa: a troca de "valid" para "used" é um único UPDATE.
func Checkin(ctx context.Context, pool *pgxpool.Pool, eventID, code, staffID string) (CheckinResult, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return CheckinResult{}, err
	}
	defer tx.Rollback(ctx)

	var res CheckinResult
	var ticketID string
	err = tx.QueryRow(ctx,
		`WITH t AS (
		     UPDATE tickets SET status = 'used', used_at = now()
		     WHERE code = $1 AND event_id = $2 AND status = 'valid'
		     RETURNING id, order_item_id, holder_user_id, used_at)
		 SELECT t.id, i.description, u.name, t.used_at
		 FROM t JOIN order_items i ON i.id = t.order_item_id JOIN users u ON u.id = t.holder_user_id`,
		code, eventID).Scan(&ticketID, &res.Description, &res.HolderName, &res.UsedAt)
	if err == nil {
		if _, err := tx.Exec(ctx, `INSERT INTO checkins (ticket_id, event_id, checked_by) VALUES ($1, $2, $3)`,
			ticketID, eventID, staffID); err != nil {
			return CheckinResult{}, err
		}
		res.Result = ResultOK
		return res, tx.Commit(ctx)
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return CheckinResult{}, err
	}

	// Não passou: descobre por quê.
	var status, ticketEvent string
	err = tx.QueryRow(ctx,
		`SELECT t.status, t.event_id, i.description, u.name, t.used_at
		 FROM tickets t JOIN order_items i ON i.id = t.order_item_id JOIN users u ON u.id = t.holder_user_id
		 WHERE t.code = $1`, code).Scan(&status, &ticketEvent, &res.Description, &res.HolderName, &res.UsedAt)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return CheckinResult{Result: ResultNotFound}, nil
	case err != nil:
		return CheckinResult{}, err
	case ticketEvent != eventID:
		return CheckinResult{Result: ResultWrongEvent}, nil // não revela dados de outro evento
	case status == "cancelled":
		return CheckinResult{Result: ResultCancelled, Description: res.Description}, nil
	default:
		res.Result = ResultAlreadyUsed
		return res, nil
	}
}

// ---------- HTTP (portaria) ----------

// eventOfOrg confere que o evento é do produtor do contexto. Em caso negativo, já responde 404.
func (h *Handler) eventOfOrg(w http.ResponseWriter, r *http.Request) (string, bool) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return "", false
	}
	var exists bool
	if err := h.pool.QueryRow(r.Context(),
		`SELECT EXISTS (SELECT 1 FROM events WHERE id = $1 AND organizer_id = $2)`, eventID, org.ID).Scan(&exists); err != nil {
		httpx.Internal(w, "conferir evento", err)
		return "", false
	}
	if !exists {
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return "", false
	}
	return eventID, true
}

// Checkin valida o código lido pela portaria.
func (h *Handler) Checkin(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	eventID, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	var req struct {
		Code string `json:"code"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	code := NormalizeCode(req.Code)
	var res CheckinResult
	if len(code) != 32 {
		res = CheckinResult{Result: ResultNotFound}
	} else {
		var err error
		if res, err = Checkin(r.Context(), h.pool, eventID, code, user.ID); err != nil {
			httpx.Internal(w, "validar ingresso", err)
			return
		}
	}
	if res.Result != ResultOK {
		h.audit.Log(r.Context(), audit.Entry{
			UserID: user.ID, Action: "ticket.checkin_refused", Entity: "event", EntityID: eventID, IP: httpx.ClientIP(r),
			Metadata: map[string]any{"result": res.Result},
		})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"checkin": res})
}

type DoorEvent struct {
	ID        string    `json:"id"`
	Title     string    `json:"title"`
	VenueName string    `json:"venue_name"`
	StartsAt  time.Time `json:"starts_at"`
	Tickets   int       `json:"tickets"`    // ingressos válidos + usados
	CheckedIn int       `json:"checked_in"` // já entraram
	// Entradas feitas sem internet que deram problema: o ingresso já tinha entrado ou estava cancelado.
	OfflineConflicts int `json:"offline_conflicts"`
}

// DoorEvents lista os eventos do produtor que estão acontecendo ou vão acontecer, com a contagem de entradas.
func (h *Handler) DoorEvents(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	rows, err := h.pool.Query(r.Context(),
		`SELECT e.id, e.title, e.venue_name, e.starts_at,
		        count(t.id) FILTER (WHERE t.status IN ('valid', 'used'))::int,
		        count(t.id) FILTER (WHERE t.status = 'used')::int,
		        (SELECT count(*) FROM offline_checkins oc WHERE oc.event_id = e.id AND oc.result <> 'ok')::int
		 FROM events e LEFT JOIN tickets t ON t.event_id = e.id
		 WHERE e.organizer_id = $1 AND e.status = 'published'
		   AND coalesce(e.ends_at, e.starts_at + interval '6 hours') > now() - interval '12 hours'
		 GROUP BY e.id ORDER BY e.starts_at LIMIT 50`, org.ID)
	if err != nil {
		httpx.Internal(w, "eventos da portaria", err)
		return
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (DoorEvent, error) {
		var e DoorEvent
		return e, row.Scan(&e.ID, &e.Title, &e.VenueName, &e.StartsAt, &e.Tickets, &e.CheckedIn, &e.OfflineConflicts)
	})
	if err != nil {
		httpx.Internal(w, "eventos da portaria", err)
		return
	}
	if list == nil {
		list = []DoorEvent{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"events": list})
}
