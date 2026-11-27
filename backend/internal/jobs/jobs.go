// Package jobs é a fila de tarefas em segundo plano, guardada no Postgres.
// Uma tarefa entra na mesma transação que a originou (ex.: e-mail do ingresso entra junto com o pagamento),
// então ela nunca se perde nem é criada para algo que não aconteceu.
package jobs

import (
	"context"
	"encoding/json"
	"fmt"
	"log/slog"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

// Execer é o que pool e transação têm em comum para gravar.
type Execer interface {
	Exec(ctx context.Context, sql string, args ...any) (pgconn.CommandTag, error)
}

// Enqueue agenda uma tarefa. Use a transação em andamento como q.
func Enqueue(ctx context.Context, q Execer, kind string, payload any) error {
	b, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	_, err = q.Exec(ctx, `INSERT INTO jobs (kind, payload) VALUES ($1, $2)`, kind, b)
	return err
}

// Handler executa uma tarefa. Erro faz a tarefa ser tentada de novo mais tarde.
type Handler func(ctx context.Context, payload json.RawMessage) error

const maxAttempts = 8

type Worker struct {
	pool     *pgxpool.Pool
	handlers map[string]Handler
}

func NewWorker(pool *pgxpool.Pool) *Worker {
	return &Worker{pool: pool, handlers: map[string]Handler{}}
}

func (w *Worker) Handle(kind string, h Handler) { w.handlers[kind] = h }

// Run processa a fila até o contexto ser cancelado.
func (w *Worker) Run(ctx context.Context) {
	ticker := time.NewTicker(3 * time.Second)
	defer ticker.Stop()
	for {
		for {
			n, err := w.RunOnce(ctx)
			if err != nil && ctx.Err() == nil {
				slog.Error("fila de tarefas", "err", err)
			}
			if n == 0 || err != nil {
				break
			}
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// RunOnce pega e executa até 10 tarefas vencidas. Devolve quantas executou.
func (w *Worker) RunOnce(ctx context.Context) (int, error) {
	tx, err := w.pool.Begin(ctx)
	if err != nil {
		return 0, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx,
		`SELECT id, kind, payload, attempts FROM jobs
		 WHERE done_at IS NULL AND failed_at IS NULL AND run_at <= now()
		 ORDER BY run_at LIMIT 10 FOR UPDATE SKIP LOCKED`)
	if err != nil {
		return 0, err
	}
	type job struct {
		id       int64
		kind     string
		payload  json.RawMessage
		attempts int
	}
	list, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (job, error) {
		var j job
		return j, r.Scan(&j.id, &j.kind, &j.payload, &j.attempts)
	})
	if err != nil {
		return 0, err
	}
	for _, j := range list {
		h, ok := w.handlers[j.kind]
		var runErr error
		if !ok {
			runErr = fmt.Errorf("tipo de tarefa desconhecido: %s", j.kind)
		} else {
			jctx, cancel := context.WithTimeout(ctx, time.Minute)
			runErr = safeRun(jctx, h, j.payload)
			cancel()
		}
		if runErr == nil {
			_, err = tx.Exec(ctx, `UPDATE jobs SET done_at = now(), attempts = attempts + 1, last_error = '', payload = payload - 'token' WHERE id = $1`, j.id)
		} else if j.attempts+1 >= maxAttempts {
			slog.Error("tarefa desistida", "id", j.id, "tipo", j.kind, "err", runErr)
			_, err = tx.Exec(ctx, `UPDATE jobs SET failed_at = now(), attempts = attempts + 1, last_error = $2, payload = payload - 'token' WHERE id = $1`,
				j.id, runErr.Error())
		} else {
			// Espera crescente: 1, 2, 4, 8... minutos.
			wait := time.Duration(1<<j.attempts) * time.Minute
			slog.Warn("tarefa falhou, nova tentativa agendada", "id", j.id, "tipo", j.kind, "em", wait, "err", runErr)
			_, err = tx.Exec(ctx, `UPDATE jobs SET run_at = now() + $2::interval, attempts = attempts + 1, last_error = $3 WHERE id = $1`,
				j.id, fmt.Sprintf("%d seconds", int(wait.Seconds())), runErr.Error())
		}
		if err != nil {
			return 0, err
		}
	}
	return len(list), tx.Commit(ctx)
}

func safeRun(ctx context.Context, h Handler, payload json.RawMessage) (err error) {
	defer func() {
		if r := recover(); r != nil {
			err = fmt.Errorf("pânico na tarefa: %v", r)
		}
	}()
	return h(ctx, payload)
}
