// Package audit grava o registro de ações sensíveis.
package audit

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/jackc/pgx/v5/pgxpool"
)

type Entry struct {
	UserID   string // vazio quando não há usuário identificado
	Action   string // ex.: "auth.login"
	Entity   string
	EntityID string
	Metadata map[string]any
	IP       string
}

type Logger struct {
	pool *pgxpool.Pool
}

func New(pool *pgxpool.Pool) *Logger { return &Logger{pool: pool} }

// Log grava a entrada. Falha de auditoria não derruba a requisição, mas é registrada no log.
func (l *Logger) Log(ctx context.Context, e Entry) {
	meta := []byte("{}")
	if e.Metadata != nil {
		if b, err := json.Marshal(e.Metadata); err == nil {
			meta = b
		}
	}
	var userID any
	if e.UserID != "" {
		userID = e.UserID
	}
	_, err := l.pool.Exec(ctx,
		`INSERT INTO audit_logs (user_id, action, entity, entity_id, metadata, ip)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		userID, e.Action, e.Entity, e.EntityID, meta, e.IP)
	if err != nil {
		slog.Error("falha ao gravar auditoria", "action", e.Action, "err", err)
	}
}
