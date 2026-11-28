package admin

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/httpx"
)

// MyData devolve, num arquivo JSON, os dados pessoais que o Ticket Foco guarda sobre quem está logado
// (LGPD, art. 18: confirmação e acesso). Não inclui senha nem tokens.
func MyData(pool *pgxpool.Pool, auditLog *audit.Logger) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		user, _ := auth.UserFromContext(r.Context())
		data, err := collectMyData(r.Context(), pool, user.ID)
		if err != nil {
			httpx.Internal(w, "exportar dados", err)
			return
		}
		auditLog.Log(r.Context(), audit.Entry{UserID: user.ID, Action: "user.data_export", Entity: "user", EntityID: user.ID,
			IP: httpx.ClientIP(r)})
		w.Header().Set("Content-Type", "application/json; charset=utf-8")
		w.Header().Set("Content-Disposition", fmt.Sprintf(`attachment; filename="meus-dados-ticketfoco-%s.json"`,
			time.Now().Format("2006-01-02")))
		w.Header().Set("Cache-Control", "no-store")
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		_ = enc.Encode(data)
	}
}

// Cada parte é uma consulta que já devolve JSON pronto, para não esquecer colunas novas por engano
// nem vazar as sensíveis (as colunas são listadas uma a uma).
var myDataParts = []struct{ key, sql string }{
	{"conta", `SELECT json_build_object('nome', name, 'email', email, 'cpf', cpf, 'criada_em', created_at,
	           'atualizada_em', updated_at) FROM users WHERE id = $1`},
	{"pedidos", `SELECT coalesce(json_agg(json_build_object('id', o.id, 'evento', e.title, 'situacao', o.status,
	             'total_centavos', o.total_cents, 'criado_em', o.created_at, 'pago_em', o.paid_at, 'estornado_em', o.refunded_at,
	             'itens', (SELECT json_agg(json_build_object('ingresso', i.description, 'quantidade', i.quantity,
	                       'preco_centavos', i.unit_price_cents)) FROM order_items i WHERE i.order_id = o.id))
	             ORDER BY o.created_at), '[]') FROM orders o JOIN events e ON e.id = o.event_id WHERE o.user_id = $1`},
	{"pagamentos", `SELECT coalesce(json_agg(json_build_object('pedido', p.order_id, 'meio', p.method, 'situacao', p.status,
	                'valor_centavos', p.value_cents, 'criado_em', p.created_at) ORDER BY p.created_at), '[]')
	                FROM payments p JOIN orders o ON o.id = p.order_id WHERE o.user_id = $1`},
	{"ingressos", `SELECT coalesce(json_agg(json_build_object('id', t.id, 'evento', e.title, 'situacao', t.status,
	               'usado_em', t.used_at) ORDER BY t.created_at), '[]')
	               FROM tickets t JOIN events e ON e.id = t.event_id WHERE t.holder_user_id = $1`},
	{"transferencias", `SELECT coalesce(json_agg(json_build_object('ingresso', tr.ticket_id, 'para', tr.to_email,
	                    'situacao', tr.status, 'criada_em', tr.created_at, 'resolvida_em', tr.resolved_at) ORDER BY tr.created_at), '[]')
	                    FROM ticket_transfers tr WHERE tr.from_user_id = $1 OR tr.to_user_id = $1`},
	{"pedidos_de_cancelamento", `SELECT coalesce(json_agg(json_build_object('pedido', order_id, 'motivo', reason, 'situacao', status,
	                             'resposta', response, 'criado_em', created_at, 'decidido_em', decided_at) ORDER BY created_at), '[]')
	                             FROM refund_requests WHERE user_id = $1`},
	{"produtores", `SELECT coalesce(json_agg(json_build_object('produtor', g.name, 'papel', m.role, 'desde', m.created_at)), '[]')
	                FROM organizer_members m JOIN organizers g ON g.id = m.organizer_id WHERE m.user_id = $1`},
	{"sessoes", `SELECT coalesce(json_agg(json_build_object('ip', ip, 'navegador', user_agent, 'criada_em', created_at,
	             'expira_em', expires_at) ORDER BY created_at), '[]') FROM sessions WHERE user_id = $1`},
	{"registro_de_acoes", `SELECT coalesce(json_agg(json_build_object('acao', action, 'ip', ip, 'em', created_at) ORDER BY id), '[]')
	                       FROM (SELECT * FROM audit_logs WHERE user_id = $1 ORDER BY id DESC LIMIT 500) a`},
}

func collectMyData(ctx context.Context, pool *pgxpool.Pool, userID string) (map[string]any, error) {
	out := map[string]any{
		"gerado_em": time.Now(),
		"aviso": "Estes são os dados pessoais ligados à sua conta no Ticket Foco. " +
			"Para corrigir ou excluir dados, fale com o suporte.",
	}
	for _, p := range myDataParts {
		var raw json.RawMessage
		if err := pool.QueryRow(ctx, p.sql, userID).Scan(&raw); err != nil {
			return nil, fmt.Errorf("%s: %w", p.key, err)
		}
		out[p.key] = raw
	}
	return out, nil
}
