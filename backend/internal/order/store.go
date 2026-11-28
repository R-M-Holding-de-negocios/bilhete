package order

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/jobs"
)

var (
	ErrNotFound       = errors.New("pedido não encontrado")
	ErrEventClosed    = errors.New("evento indisponível para venda")
	ErrCouponInvalid  = errors.New("cupom inválido")
	ErrTooManyPending = errors.New("muitos pedidos pendentes")
	ErrNotPending     = errors.New("pedido não está pendente")
	ErrNoWallet       = errors.New("produtor sem carteira no gateway")
)

// LotUnavailableError indica o lote que não pôde ser reservado na quantidade pedida.
type LotUnavailableError struct{ Lot string }

func (e *LotUnavailableError) Error() string { return "lote indisponível: " + e.Lot }

const (
	MaxTicketsPerOrder = 10
	maxPendingPerUser  = 3
	ReservationTime    = 15 * time.Minute
)

type ItemInput struct {
	LotID    string
	Quantity int
}

type Item struct {
	Description    string `json:"description"`
	Quantity       int    `json:"quantity"`
	UnitPriceCents int    `json:"unit_price_cents"`

	lotID string
}

// Quote é o cálculo do preço de uma compra.
type Quote struct {
	Items         []Item `json:"items"`
	SubtotalCents int    `json:"subtotal_cents"`
	DiscountCents int    `json:"discount_cents"`
	FeeCents      int    `json:"fee_cents"`   // taxa de serviço calculada
	TotalCents    int    `json:"total_cents"` // o que o comprador paga
	FeePayer      string `json:"fee_payer"`
	CouponCode    string `json:"coupon_code"`

	couponID *string
}

type Ticket struct {
	ID          string `json:"id"`
	Code        string `json:"code"`
	Status      string `json:"status"`
	Description string `json:"description"`
}

type EventSummary struct {
	ID        string    `json:"id"`
	Slug      string    `json:"slug"`
	Title     string    `json:"title"`
	VenueName string    `json:"venue_name"`
	City      string    `json:"city"`
	StartsAt  time.Time `json:"starts_at"`
}

type Order struct {
	ID            string       `json:"id"`
	Status        string       `json:"status"`
	SubtotalCents int          `json:"subtotal_cents"`
	DiscountCents int          `json:"discount_cents"`
	FeeCents      int          `json:"fee_cents"`
	TotalCents    int          `json:"total_cents"`
	FeePayer      string       `json:"fee_payer"`
	ExpiresAt     time.Time    `json:"expires_at"`
	PaidAt        *time.Time   `json:"paid_at"`
	CreatedAt     time.Time    `json:"created_at"`
	Event         EventSummary `json:"event"`
	Items         []Item       `json:"items,omitempty"`
	Tickets       []Ticket     `json:"tickets,omitempty"`
	Payment       *Payment     `json:"payment,omitempty"`
	Seller        *Seller      `json:"seller,omitempty"` // só no pedido aberto (comprovante)
	// Último pedido de cancelamento (só no pedido aberto); RefundOpen vem também na lista.
	RefundRequest *RefundRequest `json:"refund_request,omitempty"`
	RefundOpen    bool           `json:"refund_open"`
}

type RefundRequest struct {
	Status    string     `json:"status"` // open, approved, rejected, withdrawn
	Reason    string     `json:"reason"`
	Response  string     `json:"response"`
	CreatedAt time.Time  `json:"created_at"`
	DecidedAt *time.Time `json:"decided_at"`
}

// Seller é quem vendeu, para o comprovante. CPF de produtor pessoa física não é mostrado (dado pessoal).
type Seller struct {
	Name      string `json:"name"`
	LegalName string `json:"legal_name"`
	CNPJ      string `json:"cnpj"`
}

// UserTicket é um ingresso na lista "Meus ingressos".
type UserTicket struct {
	Ticket
	OrderID string     `json:"order_id"`
	UsedAt  *time.Time `json:"used_at"`
	Past    bool       `json:"past"` // o evento já terminou
	// O evento foi cancelado pelo produtor (o ingresso vem cancelado e a compra, estornada).
	EventCancelled bool         `json:"event_cancelled"`
	Event          EventSummary `json:"event"`
}

// OrdersPage é quantos pedidos a lista "Meus pedidos" traz por vez.
const OrdersPage = 30

type Store struct {
	pool   *pgxpool.Pool
	feeBPS int // taxa de serviço em centésimos de por cento (1000 = 10%)
	// requireWallet: venda paga só para produtor com carteira no gateway (necessária para o split).
	requireWallet bool
}

func NewStore(pool *pgxpool.Pool, feeBPS int, requireWallet bool) *Store {
	return &Store{pool: pool, feeBPS: feeBPS, requireWallet: requireWallet}
}

// querier é o que pool e transação têm em comum.
type querier interface {
	QueryRow(ctx context.Context, sql string, args ...any) pgx.Row
}

// Condições para um lote poder ser vendido agora: estoque, janela de vendas,
// evento publicado e ainda não encerrado, produtor aprovado.
// Parâmetros: $1 = lote, $2 = quantidade, $3 = evento.
const lotAvailable = `l.id = $1 AND l.sold + $2 <= l.quantity
	AND (l.sales_start IS NULL OR l.sales_start <= now())
	AND (l.sales_end IS NULL OR l.sales_end > now())
	AND EXISTS (
	    SELECT 1 FROM ticket_types t
	    JOIN events e ON e.id = t.event_id
	    JOIN organizers o ON o.id = e.organizer_id
	    WHERE t.id = l.ticket_type_id AND e.id = $3
	      AND e.status = 'published' AND o.status = 'approved'
	      AND coalesce(e.ends_at, e.starts_at + interval '6 hours') > now())`

const lotReturning = `l.price_cents, (SELECT t.name FROM ticket_types t WHERE t.id = l.ticket_type_id) || ' · ' || l.name`

// price calcula o preço. Com reserve = true, também baixa o estoque e consome o cupom,
// então precisa rodar dentro de uma transação.
func (s *Store) price(ctx context.Context, q querier, eventID string, inputs []ItemInput, coupon string, reserve bool) (Quote, error) {
	var quote Quote
	var walletID string
	err := q.QueryRow(ctx,
		`SELECT e.fee_payer, o.wallet_id FROM events e JOIN organizers o ON o.id = e.organizer_id WHERE e.id = $1`,
		eventID).Scan(&quote.FeePayer, &walletID)
	if errors.Is(err, pgx.ErrNoRows) {
		return quote, ErrEventClosed
	}
	if err != nil {
		return quote, err
	}

	// Sempre na mesma ordem, para duas compras simultâneas não travarem uma à outra.
	inputs = append([]ItemInput(nil), inputs...)
	sort.Slice(inputs, func(i, j int) bool { return inputs[i].LotID < inputs[j].LotID })

	for _, in := range inputs {
		item := Item{Quantity: in.Quantity, lotID: in.LotID}
		sql := `SELECT ` + lotReturning + ` FROM lots l WHERE ` + lotAvailable
		if reserve {
			// A checagem de estoque e a baixa acontecem no mesmo comando: é o que impede vender além do lote.
			sql = `UPDATE lots l SET sold = l.sold + $2, updated_at = now() WHERE ` + lotAvailable + ` RETURNING ` + lotReturning
		}
		err := q.QueryRow(ctx, sql, in.LotID, in.Quantity, eventID).Scan(&item.UnitPriceCents, &item.Description)
		if errors.Is(err, pgx.ErrNoRows) {
			var name string
			if q.QueryRow(ctx, `SELECT name FROM lots WHERE id = $1`, in.LotID).Scan(&name) != nil {
				name = "selecionado"
			}
			return quote, &LotUnavailableError{Lot: name}
		}
		if err != nil {
			return quote, err
		}
		quote.Items = append(quote.Items, item)
		quote.SubtotalCents += item.UnitPriceCents * item.Quantity
	}

	if coupon = strings.ToUpper(strings.TrimSpace(coupon)); coupon != "" {
		const valid = `event_id = $1 AND code = $2 AND active
			AND (max_uses IS NULL OR used < max_uses) AND (valid_until IS NULL OR valid_until > now())`
		sql := `SELECT id, discount_type, discount_value FROM coupons WHERE ` + valid
		if reserve {
			sql = `UPDATE coupons SET used = used + 1 WHERE ` + valid + ` RETURNING id, discount_type, discount_value`
		}
		var id, kind string
		var value int
		err := q.QueryRow(ctx, sql, eventID, coupon).Scan(&id, &kind, &value)
		if errors.Is(err, pgx.ErrNoRows) {
			return quote, ErrCouponInvalid
		}
		if err != nil {
			return quote, err
		}
		quote.couponID, quote.CouponCode = &id, coupon
		quote.DiscountCents = discount(kind, value, quote.SubtotalCents)
	}

	base := quote.SubtotalCents - quote.DiscountCents
	if base > 0 && s.requireWallet && walletID == "" {
		return quote, ErrNoWallet
	}
	quote.FeeCents = fee(base, s.feeBPS)
	quote.TotalCents = base
	if quote.FeePayer == "buyer" {
		quote.TotalCents += quote.FeeCents
	}
	return quote, nil
}

func discount(kind string, value, subtotal int) int {
	d := value
	if kind == "percent" {
		d = subtotal * value / 100
	}
	return min(d, subtotal)
}

// fee calcula a taxa de serviço, arredondando o meio centavo para cima.
func fee(base, bps int) int {
	return (base*bps + 5000) / 10000
}

// Quote calcula o preço sem reservar nada.
func (s *Store) Quote(ctx context.Context, eventID string, items []ItemInput, coupon string) (Quote, error) {
	return s.price(ctx, s.pool, eventID, items, coupon, false)
}

// Create reserva o estoque e cria o pedido. Pedido de valor zero já sai pago, com os ingressos emitidos.
func (s *Store) Create(ctx context.Context, userID, eventID string, items []ItemInput, coupon, promoterCode string) (string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return "", err
	}
	defer tx.Rollback(ctx)

	// Limita reservas simultâneas por pessoa, para ninguém segurar o estoque sem pagar.
	var pending int
	if err := tx.QueryRow(ctx,
		`SELECT count(*) FROM orders WHERE user_id = $1 AND status = 'pending' AND expires_at > now()`,
		userID).Scan(&pending); err != nil {
		return "", err
	}
	if pending >= maxPendingPerUser {
		return "", ErrTooManyPending
	}

	quote, err := s.price(ctx, tx, eventID, items, coupon, true)
	if err != nil {
		return "", err
	}

	var orderID string
	if err := tx.QueryRow(ctx,
		`INSERT INTO orders (user_id, event_id, subtotal_cents, discount_cents, fee_cents, total_cents,
		                     fee_payer, coupon_id, expires_at, promoter_id)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9,
		         (SELECT id FROM promoters WHERE event_id = $2 AND code = $10 AND active AND $10 <> ''))
		 RETURNING id`,
		userID, eventID, quote.SubtotalCents, quote.DiscountCents, quote.FeeCents, quote.TotalCents,
		quote.FeePayer, quote.couponID, time.Now().Add(ReservationTime), promoterCode).Scan(&orderID); err != nil {
		return "", err
	}
	for _, it := range quote.Items {
		if _, err := tx.Exec(ctx,
			`INSERT INTO order_items (order_id, lot_id, description, quantity, unit_price_cents)
			 VALUES ($1, $2, $3, $4, $5)`,
			orderID, it.lotID, it.Description, it.Quantity, it.UnitPriceCents); err != nil {
			return "", err
		}
	}

	if quote.TotalCents == 0 {
		if _, err := markPaid(ctx, tx, orderID); err != nil {
			return "", err
		}
	}
	return orderID, tx.Commit(ctx)
}

// MarkPaid confirma o pagamento de um pedido pendente e emite os ingressos.
// Devolve false se o pedido não estava pendente (por exemplo, aviso de pagamento repetido).
func (s *Store) MarkPaid(ctx context.Context, orderID string) (bool, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return false, err
	}
	defer tx.Rollback(ctx)
	ok, err := markPaid(ctx, tx, orderID)
	if err != nil || !ok {
		return false, err
	}
	return true, tx.Commit(ctx)
}

func markPaid(ctx context.Context, tx pgx.Tx, orderID string) (bool, error) {
	var userID, eventID string
	err := tx.QueryRow(ctx,
		`UPDATE orders SET status = 'paid', paid_at = now(), updated_at = now()
		 WHERE id = $1 AND status = 'pending' RETURNING user_id, event_id`, orderID).Scan(&userID, &eventID)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, err
	}
	// Um ingresso por unidade comprada, cada um com um código aleatório próprio.
	_, err = tx.Exec(ctx,
		`INSERT INTO tickets (order_id, order_item_id, event_id, holder_user_id, code)
		 SELECT i.order_id, i.id, $2, $3, replace(gen_random_uuid()::text, '-', '')
		 FROM order_items i, generate_series(1, i.quantity)
		 WHERE i.order_id = $1`, orderID, eventID, userID)
	if err != nil {
		return false, err
	}
	// O e-mail com os ingressos entra na fila na mesma transação: só sai se o pagamento for gravado.
	if err := jobs.Enqueue(ctx, tx, JobOrderPaidEmail, map[string]string{"order_id": orderID}); err != nil {
		return false, err
	}
	return true, createCommission(ctx, tx, orderID)
}

// JobEventCancelRefund estorna um pedido de evento cancelado (tratada no pacote admin).
const JobEventCancelRefund = "event_cancel_refund"

// JobOrderPaidEmail é o tipo da tarefa de envio dos ingressos (tratada no pacote ticket).
const JobOrderPaidEmail = "order_paid_email"

// release devolve ao lote e ao cupom o que um pedido tinha reservado.
func release(ctx context.Context, tx pgx.Tx, orderID string) error {
	if _, err := tx.Exec(ctx,
		`UPDATE lots l SET sold = l.sold - x.quantity, updated_at = now()
		 FROM (SELECT lot_id, sum(quantity)::int AS quantity FROM order_items WHERE order_id = $1 GROUP BY lot_id) x
		 WHERE l.id = x.lot_id`, orderID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`UPDATE coupons SET used = used - 1
		 WHERE id = (SELECT coupon_id FROM orders WHERE id = $1) AND used > 0`, orderID)
	return err
}

// Cancel desiste de um pedido pendente do próprio usuário e libera a reserva.
func (s *Store) Cancel(ctx context.Context, userID, orderID string) error {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer tx.Rollback(ctx)
	tag, err := tx.Exec(ctx,
		`UPDATE orders SET status = 'cancelled', updated_at = now()
		 WHERE id = $1 AND user_id = $2 AND status = 'pending'`, orderID, userID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotPending
	}
	if err := release(ctx, tx, orderID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// ExpireDue vence os pedidos pendentes cujo prazo acabou e libera as reservas.
func (s *Store) ExpireDue(ctx context.Context) ([]string, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer tx.Rollback(ctx)
	rows, err := tx.Query(ctx,
		`WITH due AS (
		     SELECT id FROM orders WHERE status = 'pending' AND expires_at <= now()
		     ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED)
		 UPDATE orders o SET status = 'expired', updated_at = now()
		 FROM due WHERE o.id = due.id RETURNING o.id`)
	if err != nil {
		return nil, err
	}
	ids, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		return nil, err
	}
	for _, id := range ids {
		if err := release(ctx, tx, id); err != nil {
			return nil, fmt.Errorf("liberar reserva do pedido %s: %w", id, err)
		}
	}
	return ids, tx.Commit(ctx)
}

// ---------- Leitura ----------

const orderCols = `o.id, o.status, o.subtotal_cents, o.discount_cents, o.fee_cents, o.total_cents, o.fee_payer,
	o.expires_at, o.paid_at, o.created_at, e.id, e.slug, e.title, e.venue_name, e.city, e.starts_at,
	EXISTS (SELECT 1 FROM refund_requests rr WHERE rr.order_id = o.id AND rr.status = 'open')`

func scanOrder(row pgx.Row, o *Order) error {
	return row.Scan(&o.ID, &o.Status, &o.SubtotalCents, &o.DiscountCents, &o.FeeCents, &o.TotalCents, &o.FeePayer,
		&o.ExpiresAt, &o.PaidAt, &o.CreatedAt,
		&o.Event.ID, &o.Event.Slug, &o.Event.Title, &o.Event.VenueName, &o.Event.City, &o.Event.StartsAt, &o.RefundOpen)
}

// ListByUser devolve uma página dos pedidos do usuário, do mais novo ao mais antigo.
// Sem all, esconde os que nunca foram pagos (prazo encerrado ou cancelados antes de pagar) e diz quantos são.
func (s *Store) ListByUser(ctx context.Context, userID string, offset int, all bool) (list []Order, hasMore bool, hidden int, err error) {
	if offset < 0 {
		offset = 0
	}
	rows, err := s.pool.Query(ctx,
		`SELECT `+orderCols+` FROM orders o JOIN events e ON e.id = o.event_id
		 WHERE o.user_id = $1 AND ($2 OR o.status NOT IN ('expired', 'cancelled'))
		 ORDER BY o.created_at DESC, o.id LIMIT $3 OFFSET $4`, userID, all, OrdersPage+1, offset)
	if err != nil {
		return nil, false, 0, err
	}
	defer rows.Close()
	list = make([]Order, 0)
	for rows.Next() {
		var o Order
		if err := scanOrder(rows, &o); err != nil {
			return nil, false, 0, err
		}
		list = append(list, o)
	}
	if err := rows.Err(); err != nil {
		return nil, false, 0, err
	}
	if len(list) > OrdersPage {
		list, hasMore = list[:OrdersPage], true
	}
	if !all {
		err = s.pool.QueryRow(ctx,
			`SELECT count(*) FROM orders WHERE user_id = $1 AND status IN ('expired', 'cancelled')`, userID).Scan(&hidden)
	}
	return list, hasMore, hidden, err
}

// Get devolve o pedido do usuário com itens e, se pago, os ingressos.
func (s *Store) Get(ctx context.Context, userID, orderID string) (Order, error) {
	var o Order
	err := scanOrder(s.pool.QueryRow(ctx,
		`SELECT `+orderCols+` FROM orders o JOIN events e ON e.id = o.event_id
		 WHERE o.id = $1 AND o.user_id = $2`, orderID, userID), &o)
	if errors.Is(err, pgx.ErrNoRows) {
		return o, ErrNotFound
	}
	if err != nil {
		return o, err
	}

	rows, err := s.pool.Query(ctx,
		`SELECT description, quantity, unit_price_cents FROM order_items WHERE order_id = $1 ORDER BY description`, orderID)
	if err != nil {
		return o, err
	}
	o.Items, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Item, error) {
		var it Item
		return it, row.Scan(&it.Description, &it.Quantity, &it.UnitPriceCents)
	})
	if err != nil {
		return o, err
	}

	rows, err = s.pool.Query(ctx,
		`SELECT t.id, t.code, t.status, i.description
		 FROM tickets t JOIN order_items i ON i.id = t.order_item_id
		 WHERE t.order_id = $1 AND t.holder_user_id = $2 ORDER BY i.description, t.id`, orderID, userID)
	if err != nil {
		return o, err
	}
	o.Tickets, err = pgx.CollectRows(rows, func(row pgx.CollectableRow) (Ticket, error) {
		var t Ticket
		return t, row.Scan(&t.ID, &t.Code, &t.Status, &t.Description)
	})
	if err != nil {
		return o, err
	}
	var seller Seller
	if err := s.pool.QueryRow(ctx,
		`SELECT g.name, CASE WHEN g.document_type = 'cnpj' THEN g.legal_name ELSE '' END,
		        CASE WHEN g.document_type = 'cnpj' THEN g.document ELSE '' END
		 FROM events e JOIN organizers g ON g.id = e.organizer_id WHERE e.id = $1`, o.Event.ID,
	).Scan(&seller.Name, &seller.LegalName, &seller.CNPJ); err != nil {
		return o, err
	}
	o.Seller = &seller
	var rr RefundRequest
	err = s.pool.QueryRow(ctx,
		`SELECT status, reason, response, created_at, decided_at FROM refund_requests
		 WHERE order_id = $1 ORDER BY created_at DESC LIMIT 1`, orderID).
		Scan(&rr.Status, &rr.Reason, &rr.Response, &rr.CreatedAt, &rr.DecidedAt)
	switch {
	case err == nil:
		o.RefundRequest = &rr
		o.RefundOpen = rr.Status == "open"
	case !errors.Is(err, pgx.ErrNoRows):
		return o, err
	}
	o.Payment, err = s.latestPayment(ctx, orderID)
	return o, err
}

func (s *Store) TicketsByUser(ctx context.Context, userID string) ([]UserTicket, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT t.id, t.code, t.status, i.description, t.order_id, t.used_at,
		        coalesce(e.ends_at, e.starts_at + interval '6 hours') < now(), e.status = 'cancelled',
		        e.id, e.slug, e.title, e.venue_name, e.city, e.starts_at
		 FROM tickets t
		 JOIN order_items i ON i.id = t.order_item_id
		 JOIN events e ON e.id = t.event_id
		 WHERE t.holder_user_id = $1
		 ORDER BY e.starts_at DESC, i.description, t.id LIMIT 300`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]UserTicket, 0)
	for rows.Next() {
		var t UserTicket
		if err := rows.Scan(&t.ID, &t.Code, &t.Status, &t.Description, &t.OrderID, &t.UsedAt, &t.Past, &t.EventCancelled,
			&t.Event.ID, &t.Event.Slug, &t.Event.Title, &t.Event.VenueName, &t.Event.City, &t.Event.StartsAt); err != nil {
			return nil, err
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

// CommissionHold é quanto tempo depois do fim do evento a comissão fica "pendente" antes de ser liberada.
// Provisório (PENDENCIAS.md, N3).
const CommissionHold = 7 * 24 * time.Hour

// createCommission registra a comissão do promoter quando o pedido é pago.
// Base: valor dos ingressos depois do desconto, sem a taxa de serviço.
func createCommission(ctx context.Context, tx pgx.Tx, orderID string) error {
	_, err := tx.Exec(ctx,
		`INSERT INTO commissions (order_id, promoter_id, base_cents, commission_bps, amount_cents, release_at)
		 SELECT o.id, p.id, o.subtotal_cents - o.discount_cents, p.commission_bps,
		        (o.subtotal_cents - o.discount_cents) * p.commission_bps / 10000,
		        coalesce(e.ends_at, e.starts_at + interval '6 hours') + $2::interval
		 FROM orders o JOIN promoters p ON p.id = o.promoter_id JOIN events e ON e.id = o.event_id
		 WHERE o.id = $1
		 ON CONFLICT (order_id) DO NOTHING`, orderID, fmt.Sprintf("%d hours", int(CommissionHold.Hours())))
	return err
}

// ReleaseCommissions libera as comissões cujo prazo de estorno passou.
func (s *Store) ReleaseCommissions(ctx context.Context) (int64, error) {
	tag, err := s.pool.Exec(ctx,
		`UPDATE commissions SET status = 'released', updated_at = now() WHERE status = 'pending' AND release_at <= now()`)
	return tag.RowsAffected(), err
}
