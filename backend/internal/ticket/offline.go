package ticket

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
)

// ---------- Portaria sem internet ----------
//
// O celular da portaria baixa a lista de ingressos do evento e, se a internet cair, valida por ela.
// A lista não traz os códigos: só um resumo (hash) de cada um. Quem pegar o celular não consegue montar
// um QR válido a partir dela. Quando a conexão volta, as entradas feitas sem internet são enviadas.

// CodeHashLen é quantos caracteres do SHA-256 (em hexadecimal) vão na lista. 24 = 96 bits: sem colisão na prática.
const CodeHashLen = 24

// CodeHash é o resumo do código usado na lista offline. O celular calcula o mesmo a partir do QR lido.
func CodeHash(code string) string {
	sum := sha256.Sum256([]byte(code))
	return hex.EncodeToString(sum[:])[:CodeHashLen]
}

// shortName encurta o nome do titular para a lista offline: "Maria Souza Lima" -> "Maria L."
func shortName(name string) string {
	f := strings.Fields(name)
	switch len(f) {
	case 0:
		return ""
	case 1:
		return f[0]
	}
	last := []rune(f[len(f)-1])
	return f[0] + " " + string(last[0]) + "."
}

// Manifest devolve a lista do evento para validar sem internet. Formato compacto (listas em vez de objetos),
// porque um evento grande tem dezenas de milhares de ingressos:
// tickets: [hash, id, situação ("v" válido, "u" usado, "c" cancelado), nome curto, índice da descrição, usado em].
func (h *Handler) Manifest(w http.ResponseWriter, r *http.Request) {
	eventID, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var title, venue string
	var starts time.Time
	if err := h.pool.QueryRow(ctx, `SELECT title, venue_name, starts_at FROM events WHERE id = $1`, eventID).
		Scan(&title, &venue, &starts); err != nil {
		httpx.Internal(w, "lista da portaria", err)
		return
	}
	generated := time.Now()
	rows, err := h.pool.Query(ctx,
		`SELECT t.id, t.code, t.status, u.name, i.description, t.used_at
		 FROM tickets t JOIN order_items i ON i.id = t.order_item_id JOIN users u ON u.id = t.holder_user_id
		 WHERE t.event_id = $1`, eventID)
	if err != nil {
		httpx.Internal(w, "lista da portaria", err)
		return
	}
	defer rows.Close()
	descs := []string{}
	descIdx := map[string]int{}
	tickets := [][]any{}
	for rows.Next() {
		var id, code, status, name, desc string
		var usedAt *time.Time
		if err := rows.Scan(&id, &code, &status, &name, &desc, &usedAt); err != nil {
			httpx.Internal(w, "lista da portaria", err)
			return
		}
		idx, seen := descIdx[desc]
		if !seen {
			idx = len(descs)
			descIdx[desc] = idx
			descs = append(descs, desc)
		}
		var used any
		if usedAt != nil {
			used = usedAt.UTC().Format(time.RFC3339)
		}
		tickets = append(tickets, []any{CodeHash(code), id, status[:1], shortName(name), idx, used})
	}
	if err := rows.Err(); err != nil {
		httpx.Internal(w, "lista da portaria", err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	httpx.JSON(w, http.StatusOK, map[string]any{
		"event":        map[string]any{"id": eventID, "title": title, "venue_name": venue, "starts_at": starts},
		"generated_at": generated,
		"hash_len":     CodeHashLen,
		"descriptions": descs,
		"tickets":      tickets,
	})
}

type offlineScan struct {
	ID        string    `json:"id"`
	TicketID  string    `json:"ticket_id"`
	ScannedAt time.Time `json:"scanned_at"`
}

type SyncResult struct {
	ID          string `json:"id"`
	Result      string `json:"result"` // ok, duplicate, cancelled, invalid
	HolderName  string `json:"holder_name,omitempty"`
	Description string `json:"description,omitempty"`
}

// sameScanWindow: se o mesmo membro da equipe registrou o ingresso online até 2 minutos antes ou depois,
// é a mesma pessoa entrando (a resposta online se perdeu e o celular validou de novo sem internet).
const sameScanWindow = 2 * time.Minute

// Sync recebe as entradas feitas sem internet. Pode ser reenviado: cada leitura tem um id e só conta uma vez.
func (h *Handler) Sync(w http.ResponseWriter, r *http.Request) {
	user, _ := auth.UserFromContext(r.Context())
	eventID, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	var req struct {
		DeviceID string        `json:"device_id"`
		Scans    []offlineScan `json:"scans"`
	}
	if err := httpx.Decode(w, r, &req); err != nil {
		httpx.Error(w, http.StatusBadRequest, "invalid_body", "Dados enviados em formato inválido.")
		return
	}
	device := strings.TrimSpace(req.DeviceID)
	if device == "" || len(device) > 64 {
		httpx.Invalid(w, "invalid_device", "Identificação do aparelho inválida.")
		return
	}
	if len(req.Scans) > 500 {
		httpx.Invalid(w, "too_many", "Envie no máximo 500 leituras por vez.")
		return
	}
	results := make([]SyncResult, 0, len(req.Scans))
	counts := map[string]int{}
	for _, s := range req.Scans {
		res, err := h.syncOne(r.Context(), eventID, device, user.ID, s)
		if err != nil {
			httpx.Internal(w, "sincronizar portaria", err)
			return
		}
		counts[res.Result]++
		results = append(results, res)
	}
	if len(req.Scans) > 0 {
		h.audit.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "ticket.offline_sync", Entity: "event", EntityID: eventID,
			IP: httpx.ClientIP(r), Metadata: map[string]any{"device": device, "results": counts}})
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"results": results})
}

func validUUID(s string) bool {
	return len(s) == 36 && strings.Count(s, "-") == 4
}

func (h *Handler) syncOne(ctx context.Context, eventID, device, staffID string, s offlineScan) (SyncResult, error) {
	out := SyncResult{ID: s.ID}
	if !validUUID(s.ID) || !validUUID(s.TicketID) {
		out.Result = "invalid"
		return out, nil
	}
	// Hora do celular, dentro de limites razoáveis (relógio errado não pode registrar entrada no futuro).
	now := time.Now()
	at := s.ScannedAt
	if at.IsZero() || at.After(now) || at.Before(now.Add(-72*time.Hour)) {
		at = now
	}
	tx, err := h.pool.Begin(ctx)
	if err != nil {
		return out, err
	}
	defer tx.Rollback(ctx)

	// Reenvio da mesma leitura: devolve o que foi decidido da primeira vez.
	var prev string
	err = tx.QueryRow(ctx, `SELECT result FROM offline_checkins WHERE id = $1 AND event_id = $2`, s.ID, eventID).Scan(&prev)
	if err == nil {
		out.Result = prev
		return out, nil
	}
	if !errors.Is(err, pgx.ErrNoRows) {
		return out, err
	}

	var status string
	err = tx.QueryRow(ctx,
		`SELECT t.status, u.name, i.description FROM tickets t
		 JOIN order_items i ON i.id = t.order_item_id JOIN users u ON u.id = t.holder_user_id
		 WHERE t.id = $1 AND t.event_id = $2 FOR UPDATE OF t`, s.TicketID, eventID).Scan(&status, &out.HolderName, &out.Description)
	if errors.Is(err, pgx.ErrNoRows) {
		out.Result = "invalid"
		return out, nil
	}
	if err != nil {
		return out, err
	}
	switch status {
	case "valid":
		if _, err := tx.Exec(ctx, `UPDATE tickets SET status = 'used', used_at = $2 WHERE id = $1`, s.TicketID, at); err != nil {
			return out, err
		}
		if _, err := tx.Exec(ctx, `INSERT INTO checkins (ticket_id, event_id, checked_by, created_at) VALUES ($1, $2, $3, $4)`,
			s.TicketID, eventID, staffID, at); err != nil {
			return out, err
		}
		out.Result = "ok"
	case "cancelled":
		out.Result = "cancelled"
	default: // used
		var by *string
		var when time.Time
		if err := tx.QueryRow(ctx, `SELECT checked_by::text, created_at FROM checkins WHERE ticket_id = $1`, s.TicketID).
			Scan(&by, &when); err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return out, err
		}
		if by != nil && *by == staffID && when.Sub(at).Abs() <= sameScanWindow {
			out.Result = "ok"
		} else {
			out.Result = "duplicate"
		}
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO offline_checkins (id, ticket_id, event_id, device_id, checked_by, scanned_at, result)
		 VALUES ($1, $2, $3, $4, $5, $6, $7)`, s.ID, s.TicketID, eventID, device, staffID, at, out.Result); err != nil {
		return out, err
	}
	if out.Result == "ok" {
		out.HolderName, out.Description = "", ""
	}
	return out, tx.Commit(ctx)
}
