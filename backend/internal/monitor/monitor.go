// Package monitor confere de tempos em tempos se a operação está saudável e avisa a equipe por e-mail.
//
// Não substitui um monitor externo: se o servidor inteiro cair, quem avisa é um serviço como o UptimeRobot
// consultando /api/health (README, "Monitoramento"). Aqui ficam os problemas que só o próprio sistema vê:
// tarefas que desistiram, avisos do gateway que não chegam, fila parada, estornos esperando, etc.
package monitor

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/mail"
)

// Recipients devolve quem recebe os avisos da equipe: ALERT_EMAIL, ou os administradores da plataforma.
func Recipients(ctx context.Context, pool *pgxpool.Pool, configured []string) ([]string, error) {
	if len(configured) > 0 {
		return configured, nil
	}
	rows, err := pool.Query(ctx, `SELECT email::text FROM users WHERE is_platform_admin ORDER BY created_at`)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowTo[string])
}

// Check é uma conferência. Value > 0 quer dizer problema; Text explica para quem vai ler o e-mail.
type Check struct {
	Key   string `json:"key"`
	Value int    `json:"value"`
	Text  string `json:"text"`
}

// Repetir o mesmo alerta só depois deste tempo (ou antes, se o número piorar).
const repeatAfter = 12 * time.Hour

type Monitor struct {
	Pool      *pgxpool.Pool
	Sender    mail.Sender
	To        []string // ALERT_EMAIL
	AppOrigin string
	Gateway   string // "asaas" confere também se os avisos de pagamento estão chegando
	Every     time.Duration
}

// Run confere a cada Every até ctx ser cancelado. A primeira conferência é um minuto depois de subir.
func (m Monitor) Run(ctx context.Context) {
	timer := time.NewTimer(time.Minute)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-timer.C:
		}
		if _, err := m.RunOnce(ctx); err != nil {
			slog.Error("monitor: conferência falhou", "err", err)
		}
		timer.Reset(m.Every)
	}
}

// Checks roda as conferências.
func (m Monitor) Checks(ctx context.Context) ([]Check, error) {
	type q struct{ key, sql, text string }
	list := []q{
		{"failed_jobs", `SELECT count(*) FROM jobs WHERE failed_at IS NOT NULL AND done_at IS NULL`,
			"%d tarefa(s) desistiram depois de várias tentativas (e-mail que não saiu, estorno que o gateway recusou). Veja em Administração → Operação e use \"Tentar de novo\"."},
		{"jobs_stuck", `SELECT count(*) FROM jobs WHERE done_at IS NULL AND failed_at IS NULL AND attempts = 0 AND run_at < now() - interval '15 minutes'`,
			"%d tarefa(s) estão na fila há mais de 15 minutos sem ninguém processar. A API pode estar travada: veja os logs (docker compose logs api)."},
		{"webhooks", `SELECT count(*) FROM webhook_events WHERE processed_at IS NULL AND received_at < now() - interval '15 minutes'`,
			"%d aviso(s) do gateway de pagamento chegaram e não foram processados há mais de 15 minutos. Pagamentos podem não estar sendo confirmados. Veja em Administração → Operação."},
		{"needs_refund", `SELECT count(*) FROM orders WHERE status = 'needs_refund' AND updated_at < now() - interval '1 hour'`,
			"%d pagamento(s) chegaram sem ingresso disponível há mais de 1 hora e esperam estorno. Veja em Administração → Pedidos → A estornar."},
		{"refund_requests", `SELECT count(*) FROM refund_requests WHERE status = 'open' AND created_at < now() - interval '48 hours'`,
			"%d pedido(s) de cancelamento esperam resposta há mais de 2 dias. Veja em Administração → Cancelamentos."},
	}
	if m.Gateway == "asaas" {
		// Houve cobranças nas últimas 6 horas, mas nenhum aviso do Asaas: o webhook pode estar desligado ou com token errado.
		list = append(list, q{"webhook_silence",
			`SELECT CASE WHEN (SELECT count(*) FROM payments WHERE provider = 'asaas' AND created_at > now() - interval '6 hours') >= 3
			              AND NOT EXISTS (SELECT 1 FROM webhook_events WHERE received_at > now() - interval '6 hours')
			         THEN 1 ELSE 0 END`,
			"Houve cobranças nas últimas 6 horas, mas nenhum aviso do Asaas chegou (%d). Confira o webhook no painel do Asaas: endereço e token."})
	}
	out := make([]Check, 0, len(list))
	for _, c := range list {
		var n int
		if err := m.Pool.QueryRow(ctx, c.sql).Scan(&n); err != nil {
			return nil, fmt.Errorf("%s: %w", c.key, err)
		}
		out = append(out, Check{Key: c.key, Value: n, Text: fmt.Sprintf(c.text, n)})
	}
	return out, nil
}

// RunOnce confere tudo e manda um e-mail com os problemas novos ou que pioraram. Devolve o que foi avisado.
func (m Monitor) RunOnce(ctx context.Context) ([]Check, error) {
	checks, err := m.Checks(ctx)
	if err != nil {
		return nil, err
	}
	var alert []Check
	for _, c := range checks {
		if c.Value == 0 {
			// Resolvido: a próxima vez que aparecer avisa de novo na hora.
			if _, err := m.Pool.Exec(ctx, `DELETE FROM alerts WHERE key = $1`, c.Key); err != nil {
				return nil, err
			}
			continue
		}
		var send bool
		err := m.Pool.QueryRow(ctx,
			`INSERT INTO alerts (key, value, sent_at) VALUES ($1, $2, now())
			 ON CONFLICT (key) DO UPDATE SET value = excluded.value, sent_at = now()
			   WHERE alerts.value < excluded.value OR alerts.sent_at < now() - $3::interval
			 RETURNING true`, c.Key, c.Value, fmt.Sprintf("%d seconds", int(repeatAfter.Seconds()))).Scan(&send)
		if errors.Is(err, pgx.ErrNoRows) {
			continue // já avisado e não piorou
		}
		if err != nil {
			return nil, err
		}
		alert = append(alert, c)
	}
	if len(alert) == 0 {
		return nil, nil
	}
	to, err := Recipients(ctx, m.Pool, m.To)
	if err != nil {
		return nil, err
	}
	if len(to) == 0 {
		slog.Warn("monitor: há alertas, mas ninguém para receber (defina ALERT_EMAIL ou um administrador)", "alertas", len(alert))
		return alert, nil
	}
	var b strings.Builder
	b.WriteString("O Ticket Foco encontrou problemas que precisam de atenção:\n\n")
	for _, c := range alert {
		b.WriteString("- " + c.Text + "\n")
	}
	b.WriteString("\nAdministração: " + m.AppOrigin + "/admin\n")
	html := `<div style="font-family:Arial,sans-serif;max-width:600px;margin:0 auto;color:#18181b">` +
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco · alerta</p><ul>`
	for _, c := range alert {
		html += "<li style=\"margin-bottom:8px\">" + mail.Escape(c.Text) + "</li>"
	}
	html += `</ul><p><a href="` + mail.Escape(m.AppOrigin+"/admin") + `">Abrir a administração</a></p></div>`
	subject := fmt.Sprintf("[Ticket Foco] %d alerta(s) de operação", len(alert))
	for _, addr := range to {
		if err := m.Sender.Send(ctx, mail.Message{To: addr, Subject: subject, Text: b.String(), HTML: html}); err != nil {
			slog.Error("monitor: não foi possível enviar o alerta", "para", addr, "err", err)
		}
	}
	return alert, nil
}
