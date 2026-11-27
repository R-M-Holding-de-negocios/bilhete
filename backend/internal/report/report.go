// Package report monta os painéis do produtor: vendas por evento, pedidos e financeiro.
// Só leitura. Valores sempre em centavos.
package report

import (
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/httpx"
	"ticketfoco/internal/organizer"
)

type Handler struct {
	pool *pgxpool.Pool
}

func NewHandler(pool *pgxpool.Pool) *Handler { return &Handler{pool: pool} }

// Parte do produtor em um pedido pago: ingressos menos desconto, menos a taxa quando é ele quem paga.
const organizerNet = `(o.subtotal_cents - o.discount_cents - CASE WHEN o.fee_payer = 'organizer' THEN o.fee_cents ELSE 0 END)`

type Totals struct {
	PaidOrders     int `json:"paid_orders"`
	TicketsSold    int `json:"tickets_sold"`
	GrossCents     int `json:"gross_cents"`     // pago pelos compradores
	DiscountCents  int `json:"discount_cents"`  // descontos de cupom
	FeeCents       int `json:"fee_cents"`       // taxa da plataforma
	NetCents       int `json:"net_cents"`       // parte do produtor
	RefundedOrders int `json:"refunded_orders"` // estornados
	RefundedCents  int `json:"refunded_cents"`  // valor estornado
	PendingOrders  int `json:"pending_orders"`  // aguardando pagamento agora
	NeedsRefund    int `json:"needs_refund"`    // pagos fora do prazo, sem ingresso
	CheckedIn      int `json:"checked_in"`      // entradas na portaria
}

const totalsSQL = `SELECT
	count(*) FILTER (WHERE o.status = 'paid')::int,
	coalesce((SELECT count(*) FROM tickets t WHERE t.event_id = ANY($1) AND t.status IN ('valid', 'used')), 0)::int,
	coalesce(sum(o.total_cents) FILTER (WHERE o.status = 'paid'), 0)::int,
	coalesce(sum(o.discount_cents) FILTER (WHERE o.status = 'paid'), 0)::int,
	coalesce(sum(o.fee_cents) FILTER (WHERE o.status = 'paid'), 0)::int,
	coalesce(sum(` + organizerNet + `) FILTER (WHERE o.status = 'paid'), 0)::int,
	count(*) FILTER (WHERE o.status = 'refunded')::int,
	coalesce(sum(o.total_cents) FILTER (WHERE o.status = 'refunded'), 0)::int,
	count(*) FILTER (WHERE o.status = 'pending' AND o.expires_at > now())::int,
	count(*) FILTER (WHERE o.status = 'needs_refund')::int,
	coalesce((SELECT count(*) FROM checkins c WHERE c.event_id = ANY($1)), 0)::int
	FROM orders o WHERE o.event_id = ANY($1)`

func scanTotals(row pgx.Row, t *Totals) error {
	return row.Scan(&t.PaidOrders, &t.TicketsSold, &t.GrossCents, &t.DiscountCents, &t.FeeCents, &t.NetCents,
		&t.RefundedOrders, &t.RefundedCents, &t.PendingOrders, &t.NeedsRefund, &t.CheckedIn)
}

type LotSales struct {
	LotID      string `json:"lot_id"`
	TicketType string `json:"ticket_type"`
	Lot        string `json:"lot"`
	PriceCents int    `json:"price_cents"`
	Quantity   int    `json:"quantity"`
	Paid       int    `json:"paid"`     // ingressos pagos
	Reserved   int    `json:"reserved"` // em pedidos aguardando pagamento
	Revenue    int    `json:"revenue_cents"`
}

// eventOfOrg confere que o evento é do produtor. Em caso negativo, já responde 404.
func (h *Handler) eventOfOrg(w http.ResponseWriter, r *http.Request) (string, string, bool) {
	org := organizer.FromContext(r.Context())
	eventID, ok := httpx.PathUUID(w, r, "eventID")
	if !ok {
		return "", "", false
	}
	var title string
	err := h.pool.QueryRow(r.Context(), `SELECT title FROM events WHERE id = $1 AND organizer_id = $2`, eventID, org.ID).Scan(&title)
	if errors.Is(err, pgx.ErrNoRows) {
		httpx.Error(w, http.StatusNotFound, "not_found", "Evento não encontrado.")
		return "", "", false
	}
	if err != nil {
		httpx.Internal(w, "conferir evento", err)
		return "", "", false
	}
	return eventID, title, true
}

// Sales devolve o resumo de vendas de um evento, com a quebra por lote.
func (h *Handler) Sales(w http.ResponseWriter, r *http.Request) {
	eventID, _, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	ctx := r.Context()
	var t Totals
	if err := scanTotals(h.pool.QueryRow(ctx, totalsSQL, []string{eventID}), &t); err != nil {
		httpx.Internal(w, "resumo de vendas", err)
		return
	}
	rows, err := h.pool.Query(ctx,
		`SELECT l.id, tt.name, l.name, l.price_cents, l.quantity,
		        coalesce(sum(i.quantity) FILTER (WHERE o.status = 'paid'), 0)::int,
		        coalesce(sum(i.quantity) FILTER (WHERE o.status = 'pending' AND o.expires_at > now()), 0)::int,
		        coalesce(sum(i.quantity * i.unit_price_cents) FILTER (WHERE o.status = 'paid'), 0)::int
		 FROM lots l
		 JOIN ticket_types tt ON tt.id = l.ticket_type_id
		 LEFT JOIN order_items i ON i.lot_id = l.id
		 LEFT JOIN orders o ON o.id = i.order_id
		 WHERE tt.event_id = $1
		 GROUP BY l.id, tt.name, tt.position, l.position, tt.created_at, l.created_at
		 ORDER BY tt.position, tt.created_at, l.position, l.created_at`, eventID)
	if err != nil {
		httpx.Internal(w, "vendas por lote", err)
		return
	}
	lots, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (LotSales, error) {
		var l LotSales
		return l, row.Scan(&l.LotID, &l.TicketType, &l.Lot, &l.PriceCents, &l.Quantity, &l.Paid, &l.Reserved, &l.Revenue)
	})
	if err != nil {
		httpx.Internal(w, "vendas por lote", err)
		return
	}
	if lots == nil {
		lots = []LotSales{}
	}

	// Vendas por dia (últimos 30 dias com venda), para o gráfico.
	rows, err = h.pool.Query(ctx,
		`SELECT to_char(date_trunc('day', o.paid_at AT TIME ZONE 'America/Bahia'), 'YYYY-MM-DD'),
		        sum((SELECT coalesce(sum(quantity), 0) FROM order_items WHERE order_id = o.id))::int,
		        sum(o.total_cents)::int
		 FROM orders o WHERE o.event_id = $1 AND o.status = 'paid'
		 GROUP BY 1 ORDER BY 1 DESC LIMIT 30`, eventID)
	if err != nil {
		httpx.Internal(w, "vendas por dia", err)
		return
	}
	type day struct {
		Day     string `json:"day"`
		Tickets int    `json:"tickets"`
		Cents   int    `json:"cents"`
	}
	days, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (day, error) {
		var d day
		return d, row.Scan(&d.Day, &d.Tickets, &d.Cents)
	})
	if err != nil {
		httpx.Internal(w, "vendas por dia", err)
		return
	}
	if days == nil {
		days = []day{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"totals": t, "lots": lots, "days": days})
}

type OrderRow struct {
	ID          string     `json:"id"`
	CreatedAt   time.Time  `json:"created_at"`
	PaidAt      *time.Time `json:"paid_at"`
	Status      string     `json:"status"`
	BuyerName   string     `json:"buyer_name"`
	BuyerEmail  string     `json:"buyer_email"`
	Tickets     int        `json:"tickets"`
	TotalCents  int        `json:"total_cents"`
	NetCents    int        `json:"net_cents"`
	CouponCode  string     `json:"coupon_code"`
	Method      string     `json:"method"`
	Promoter    string     `json:"promoter"`
	CheckedIn   int        `json:"checked_in"`
	Description string     `json:"description"` // itens resumidos
}

// ordersSQL lista os pedidos do evento. $1 = evento, $2 = situação (” = todas), $3 = busca por nome/e-mail.
const ordersSQL = `SELECT o.id, o.created_at, o.paid_at, o.status, u.name, u.email,
	coalesce((SELECT sum(quantity) FROM order_items WHERE order_id = o.id), 0)::int,
	o.total_cents, ` + organizerNet + `,
	coalesce(c.code, ''),
	coalesce((SELECT p.method FROM payments p WHERE p.order_id = o.id AND p.status IN ('confirmed', 'refunded', 'chargeback')
	          ORDER BY p.updated_at DESC LIMIT 1), CASE WHEN o.total_cents = 0 THEN 'free' ELSE '' END),
	coalesce(%s, ''),
	(SELECT count(*) FROM checkins ck JOIN tickets t ON t.id = ck.ticket_id WHERE t.order_id = o.id)::int,
	coalesce((SELECT string_agg(i.quantity || ' × ' || i.description, ', ' ORDER BY i.description)
	          FROM order_items i WHERE i.order_id = o.id), '')
	FROM orders o
	JOIN users u ON u.id = o.user_id
	LEFT JOIN coupons c ON c.id = o.coupon_id
	WHERE o.event_id = $1
	  AND ($2 = '' OR o.status = $2)
	  AND ($3 = '' OR u.name ILIKE '%%' || $3 || '%%' OR u.email::text ILIKE '%%' || $3 || '%%')
	ORDER BY o.created_at DESC`

// PromoterNameSQL traz o nome do promoter do pedido.
var PromoterNameSQL = `(SELECT name FROM promoters WHERE id = o.promoter_id)`

var validStatus = map[string]bool{"": true, "pending": true, "paid": true, "expired": true, "cancelled": true,
	"refunded": true, "needs_refund": true}

func (h *Handler) queryOrders(r *http.Request, eventID string, limit int) ([]OrderRow, error) {
	status := r.URL.Query().Get("status")
	if !validStatus[status] {
		status = ""
	}
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if len(q) > 100 {
		q = q[:100]
	}
	q = strings.NewReplacer(`\`, `\\`, "%", `\%`, "_", `\_`).Replace(q)
	sql := fmt.Sprintf(ordersSQL, PromoterNameSQL)
	if limit > 0 {
		sql += fmt.Sprintf(" LIMIT %d", limit)
	}
	rows, err := h.pool.Query(r.Context(), sql, eventID, status, q)
	if err != nil {
		return nil, err
	}
	list, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (OrderRow, error) {
		var o OrderRow
		return o, row.Scan(&o.ID, &o.CreatedAt, &o.PaidAt, &o.Status, &o.BuyerName, &o.BuyerEmail, &o.Tickets,
			&o.TotalCents, &o.NetCents, &o.CouponCode, &o.Method, &o.Promoter, &o.CheckedIn, &o.Description)
	})
	if list == nil {
		list = []OrderRow{}
	}
	return list, err
}

// Orders lista os pedidos do evento (até 500), com filtro por situação e busca.
func (h *Handler) Orders(w http.ResponseWriter, r *http.Request) {
	eventID, _, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	list, err := h.queryOrders(r, eventID, 500)
	if err != nil {
		httpx.Internal(w, "pedidos do evento", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"orders": list})
}

var statusLabel = map[string]string{"pending": "Aguardando pagamento", "paid": "Pago", "expired": "Vencido",
	"cancelled": "Cancelado", "refunded": "Estornado", "needs_refund": "Pago fora do prazo"}

var methodLabel = map[string]string{"pix": "Pix", "card": "Cartão", "free": "Gratuito"}

func reais(cents int) string {
	return fmt.Sprintf("%d,%02d", cents/100, cents%100)
}

// OrdersCSV baixa a lista de pedidos em planilha (separador ponto e vírgula, para abrir no Excel em português).
func (h *Handler) OrdersCSV(w http.ResponseWriter, r *http.Request) {
	eventID, title, ok := h.eventOfOrg(w, r)
	if !ok {
		return
	}
	list, err := h.queryOrders(r, eventID, 0)
	if err != nil {
		httpx.Internal(w, "planilha de pedidos", err)
		return
	}
	name := strings.Map(func(r rune) rune {
		if (r >= 'a' && r <= 'z') || (r >= 'A' && r <= 'Z') || (r >= '0' && r <= '9') {
			return r
		}
		return '-'
	}, title)
	w.Header().Set("Content-Type", "text/csv; charset=utf-8")
	w.Header().Set("Content-Disposition", `attachment; filename="pedidos-`+name+`.csv"`)
	_, _ = w.Write([]byte("\xEF\xBB\xBF")) // BOM: o Excel reconhece os acentos
	cw := csv.NewWriter(w)
	cw.Comma = ';'
	_ = cw.Write([]string{"Pedido", "Data", "Situação", "Comprador", "E-mail", "Itens", "Ingressos", "Total pago (R$)",
		"Parte do produtor (R$)", "Cupom", "Pagamento", "Promoter", "Entradas"})
	bahia := time.FixedZone("BRT", -3*60*60)
	for _, o := range list {
		_ = cw.Write([]string{o.ID[:8], o.CreatedAt.In(bahia).Format("02/01/2006 15:04"), statusLabel[o.Status],
			csvSafe(o.BuyerName), o.BuyerEmail, csvSafe(o.Description), fmt.Sprint(o.Tickets), reais(o.TotalCents),
			reais(o.NetCents), o.CouponCode, methodLabel[o.Method], csvSafe(o.Promoter), fmt.Sprint(o.CheckedIn)})
	}
	cw.Flush()
}

// csvSafe impede que um nome como "=HYPERLINK(...)" vire fórmula ao abrir a planilha.
func csvSafe(s string) string {
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}

type EventFinance struct {
	EventID  string    `json:"event_id"`
	Title    string    `json:"title"`
	StartsAt time.Time `json:"starts_at"`
	Status   string    `json:"status"`
	Totals
}

// Finance resume o financeiro de todos os eventos do produtor.
func (h *Handler) Finance(w http.ResponseWriter, r *http.Request) {
	org := organizer.FromContext(r.Context())
	ctx := r.Context()
	rows, err := h.pool.Query(ctx,
		`SELECT id, title, starts_at, status FROM events WHERE organizer_id = $1 ORDER BY starts_at DESC LIMIT 200`, org.ID)
	if err != nil {
		httpx.Internal(w, "financeiro", err)
		return
	}
	events, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (EventFinance, error) {
		var e EventFinance
		return e, row.Scan(&e.EventID, &e.Title, &e.StartsAt, &e.Status)
	})
	if err != nil {
		httpx.Internal(w, "financeiro", err)
		return
	}
	ids := make([]string, 0, len(events))
	for i := range events {
		if err := scanTotals(h.pool.QueryRow(ctx, totalsSQL, []string{events[i].EventID}), &events[i].Totals); err != nil {
			httpx.Internal(w, "financeiro", err)
			return
		}
		ids = append(ids, events[i].EventID)
	}
	var all Totals
	if err := scanTotals(h.pool.QueryRow(ctx, totalsSQL, ids), &all); err != nil {
		httpx.Internal(w, "financeiro", err)
		return
	}
	if events == nil {
		events = []EventFinance{}
	}

	// Recebido por meio de pagamento (pedidos pagos).
	rows, err = h.pool.Query(ctx,
		`SELECT p.method, count(*)::int, coalesce(sum(p.value_cents), 0)::int
		 FROM payments p JOIN orders o ON o.id = p.order_id
		 WHERE o.event_id = ANY($1) AND o.status = 'paid' AND p.status = 'confirmed'
		 GROUP BY p.method ORDER BY p.method`, ids)
	if err != nil {
		httpx.Internal(w, "financeiro por meio", err)
		return
	}
	type byMethod struct {
		Method string `json:"method"`
		Orders int    `json:"orders"`
		Cents  int    `json:"cents"`
	}
	methods, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (byMethod, error) {
		var m byMethod
		return m, row.Scan(&m.Method, &m.Orders, &m.Cents)
	})
	if err != nil {
		httpx.Internal(w, "financeiro por meio", err)
		return
	}
	if methods == nil {
		methods = []byMethod{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"totals": all, "events": events, "methods": methods})
}
