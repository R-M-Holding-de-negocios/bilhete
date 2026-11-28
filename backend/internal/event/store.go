package event

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound     = errors.New("não encontrado")
	ErrHasSales     = errors.New("já existem ingressos vendidos")
	ErrBelowSold    = errors.New("quantidade menor que o já vendido")
	ErrNoLots       = errors.New("evento sem lotes")
	ErrInvalidState = errors.New("situação do evento não permite esta ação")
)

type Event struct {
	ID          string     `json:"id"`
	OrganizerID string     `json:"organizer_id"`
	Slug        string     `json:"slug"`
	Title       string     `json:"title"`
	Description string     `json:"description"`
	VenueName   string     `json:"venue_name"`
	Address     string     `json:"address"`
	City        string     `json:"city"`
	State       string     `json:"state"`
	StartsAt    time.Time  `json:"starts_at"`
	EndsAt      *time.Time `json:"ends_at"`
	CoverImage  string     `json:"cover_image"`
	FeePayer    string     `json:"fee_payer"`
	Status      string     `json:"status"`
	CreatedAt   time.Time  `json:"created_at"`
	// Transferência de ingresso bloqueada a partir de tantos minutos antes do início.
	TransferCutoffMinutes int    `json:"transfer_cutoff_minutes"`
	CancelReason          string `json:"cancel_reason"` // preenchido quando status = cancelled

	// Preenchidos conforme a consulta.
	OrganizerName string       `json:"organizer_name,omitempty"`
	MinPriceCents *int         `json:"min_price_cents,omitempty"`
	Sold          *int         `json:"sold,omitempty"`
	Capacity      *int         `json:"capacity,omitempty"`
	TicketTypes   []TicketType `json:"ticket_types,omitempty"`
}

type TicketType struct {
	ID          string `json:"id"`
	Name        string `json:"name"`
	Description string `json:"description"`
	Lots        []Lot  `json:"lots"`
}

type Lot struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	PriceCents int        `json:"price_cents"`
	Quantity   int        `json:"quantity"`
	Sold       int        `json:"sold"`
	SalesStart *time.Time `json:"sales_start"`
	SalesEnd   *time.Time `json:"sales_end"`

	ticketTypeID string
}

type EventInput struct {
	Title       string
	Description string
	VenueName   string
	Address     string
	City        string
	State       string
	StartsAt    time.Time
	EndsAt      *time.Time
	CoverImage  string
	FeePayer    string

	TransferCutoffMinutes int
}

type LotInput struct {
	Name       string
	PriceCents int
	Quantity   int
	SalesStart *time.Time
	SalesEnd   *time.Time
}

const eventCols = `e.id, e.organizer_id, e.slug, e.title, e.description, e.venue_name, e.address,
	e.city, e.state, e.starts_at, e.ends_at, e.cover_image, e.fee_payer, e.status, e.created_at, e.transfer_cutoff_minutes,
	e.cancel_reason`

func scanEvent(row pgx.Row, e *Event, extra ...any) error {
	dest := append([]any{&e.ID, &e.OrganizerID, &e.Slug, &e.Title, &e.Description, &e.VenueName, &e.Address,
		&e.City, &e.State, &e.StartsAt, &e.EndsAt, &e.CoverImage, &e.FeePayer, &e.Status, &e.CreatedAt, &e.TransferCutoffMinutes,
		&e.CancelReason}, extra...)
	err := row.Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

const lotCols = `l.id, l.name, l.price_cents, l.quantity, l.sold, l.sales_start, l.sales_end`

func scanLot(row pgx.Row, l *Lot, extra ...any) error {
	dest := append([]any{&l.ID, &l.Name, &l.PriceCents, &l.Quantity, &l.Sold, &l.SalesStart, &l.SalesEnd}, extra...)
	err := row.Scan(dest...)
	if errors.Is(err, pgx.ErrNoRows) {
		return ErrNotFound
	}
	return err
}

// Trecho de SQL que liga um lote ou tipo de ingresso ao produtor dono do evento.
// Toda alteração passa por ele para um produtor nunca mexer no evento de outro.
const (
	ticketTypeOwned = `FROM events e WHERE e.id = t.event_id AND e.organizer_id = $2`
	lotOwned        = `FROM ticket_types t, events e
		WHERE t.id = l.ticket_type_id AND e.id = t.event_id AND e.organizer_id = $2`
)

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// ---------- Eventos (produtor) ----------

func (s *Store) Create(ctx context.Context, organizerID string, in EventInput) (Event, error) {
	slug, err := newSlug(in.Title)
	if err != nil {
		return Event{}, err
	}
	var e Event
	err = scanEvent(s.pool.QueryRow(ctx,
		`INSERT INTO events AS e (organizer_id, slug, title, description, venue_name, address, city, state,
		                          starts_at, ends_at, cover_image, fee_payer, transfer_cutoff_minutes)
		 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING `+eventCols,
		organizerID, slug, in.Title, in.Description, in.VenueName, in.Address, in.City, in.State,
		in.StartsAt, in.EndsAt, in.CoverImage, in.FeePayer, in.TransferCutoffMinutes), &e)
	return e, err
}

func (s *Store) Update(ctx context.Context, organizerID, eventID string, in EventInput) (Event, error) {
	var e Event
	err := scanEvent(s.pool.QueryRow(ctx,
		`UPDATE events e
		 SET title = $3, description = $4, venue_name = $5, address = $6, city = $7, state = $8,
		     starts_at = $9, ends_at = $10, cover_image = $11, fee_payer = $12, transfer_cutoff_minutes = $13,
		     updated_at = now()
		 WHERE e.id = $1 AND e.organizer_id = $2 AND e.status <> 'cancelled' RETURNING `+eventCols,
		eventID, organizerID, in.Title, in.Description, in.VenueName, in.Address, in.City, in.State,
		in.StartsAt, in.EndsAt, in.CoverImage, in.FeePayer, in.TransferCutoffMinutes), &e)
	return e, err
}

func (s *Store) ListByOrganizer(ctx context.Context, organizerID string) ([]Event, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+eventCols+`, coalesce(x.sold, 0), coalesce(x.capacity, 0)
		 FROM events e
		 LEFT JOIN LATERAL (
		     SELECT sum(l.sold)::int AS sold, sum(l.quantity)::int AS capacity
		     FROM lots l JOIN ticket_types t ON t.id = l.ticket_type_id WHERE t.event_id = e.id
		 ) x ON true
		 WHERE e.organizer_id = $1 ORDER BY e.starts_at DESC`, organizerID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Event, 0)
	for rows.Next() {
		var e Event
		var sold, capacity int
		if err := scanEvent(rows, &e, &sold, &capacity); err != nil {
			return nil, err
		}
		e.Sold, e.Capacity = &sold, &capacity
		list = append(list, e)
	}
	return list, rows.Err()
}

// Get devolve o evento do produtor com tipos de ingresso e lotes.
func (s *Store) Get(ctx context.Context, organizerID, eventID string) (Event, error) {
	var e Event
	if err := scanEvent(s.pool.QueryRow(ctx,
		`SELECT `+eventCols+` FROM events e WHERE e.id = $1 AND e.organizer_id = $2`,
		eventID, organizerID), &e); err != nil {
		return Event{}, err
	}
	var err error
	e.TicketTypes, err = s.ticketTypes(ctx, e.ID)
	return e, err
}

func (s *Store) ticketTypes(ctx context.Context, eventID string) ([]TicketType, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT id, name, description FROM ticket_types WHERE event_id = $1 ORDER BY position, created_at`, eventID)
	if err != nil {
		return nil, err
	}
	types, err := pgx.CollectRows(rows, func(row pgx.CollectableRow) (TicketType, error) {
		t := TicketType{Lots: make([]Lot, 0)}
		return t, row.Scan(&t.ID, &t.Name, &t.Description)
	})
	if err != nil {
		return nil, err
	}

	rows, err = s.pool.Query(ctx,
		`SELECT `+lotCols+`, l.ticket_type_id
		 FROM lots l JOIN ticket_types t ON t.id = l.ticket_type_id
		 WHERE t.event_id = $1 ORDER BY l.position, l.created_at`, eventID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	index := make(map[string]int, len(types))
	for i, t := range types {
		index[t.ID] = i
	}
	for rows.Next() {
		var l Lot
		if err := scanLot(rows, &l, &l.ticketTypeID); err != nil {
			return nil, err
		}
		if i, ok := index[l.ticketTypeID]; ok {
			types[i].Lots = append(types[i].Lots, l)
		}
	}
	if types == nil {
		types = make([]TicketType, 0)
	}
	return types, rows.Err()
}

// Publish coloca o evento à venda. Exige pelo menos um lote.
func (s *Store) Publish(ctx context.Context, organizerID, eventID string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE events e
		 SET status = 'published', published_at = coalesce(e.published_at, now()), updated_at = now()
		 WHERE e.id = $1 AND e.organizer_id = $2 AND e.status = 'draft'
		   AND EXISTS (SELECT 1 FROM lots l JOIN ticket_types t ON t.id = l.ticket_type_id WHERE t.event_id = e.id)`,
		eventID, organizerID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		return nil
	}
	var status string
	err = s.pool.QueryRow(ctx,
		`SELECT status FROM events WHERE id = $1 AND organizer_id = $2`, eventID, organizerID).Scan(&status)
	switch {
	case errors.Is(err, pgx.ErrNoRows):
		return ErrNotFound
	case err != nil:
		return err
	case status != "draft":
		return ErrInvalidState
	default:
		return ErrNoLots
	}
}

// Unpublish tira o evento do ar e o devolve para rascunho.
func (s *Store) Unpublish(ctx context.Context, organizerID, eventID string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE events SET status = 'draft', updated_at = now()
		 WHERE id = $1 AND organizer_id = $2 AND status = 'published'`, eventID, organizerID)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrInvalidState
	}
	return nil
}

// ---------- Tipos de ingresso ----------

func (s *Store) CreateTicketType(ctx context.Context, organizerID, eventID, name, description string) (TicketType, error) {
	t := TicketType{Lots: make([]Lot, 0)}
	err := s.pool.QueryRow(ctx,
		`INSERT INTO ticket_types (event_id, name, description, position)
		 SELECT e.id, $3, $4, (SELECT count(*) FROM ticket_types WHERE event_id = e.id)
		 FROM events e WHERE e.id = $1 AND e.organizer_id = $2
		 RETURNING id, name, description`,
		eventID, organizerID, name, description).Scan(&t.ID, &t.Name, &t.Description)
	if errors.Is(err, pgx.ErrNoRows) {
		return t, ErrNotFound
	}
	return t, err
}

func (s *Store) UpdateTicketType(ctx context.Context, organizerID, ticketTypeID, name, description string) error {
	tag, err := s.pool.Exec(ctx,
		`UPDATE ticket_types t SET name = $3, description = $4 `+ticketTypeOwned+` AND t.id = $1`,
		ticketTypeID, organizerID, name, description)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrNotFound
	}
	return nil
}

// DeleteTicketType apaga o tipo e seus lotes, desde que nada tenha sido vendido.
func (s *Store) DeleteTicketType(ctx context.Context, organizerID, ticketTypeID string) error {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM ticket_types t USING events e
		 WHERE e.id = t.event_id AND e.organizer_id = $2 AND t.id = $1
		   AND NOT EXISTS (SELECT 1 FROM lots l WHERE l.ticket_type_id = t.id AND l.sold > 0)`,
		ticketTypeID, organizerID)
	if isForeignKeyViolation(err) {
		return ErrHasSales
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		return nil
	}
	var exists bool
	err = s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM ticket_types t JOIN events e ON e.id = t.event_id
		                WHERE t.id = $1 AND e.organizer_id = $2)`, ticketTypeID, organizerID).Scan(&exists)
	if err != nil {
		return err
	}
	if exists {
		return ErrHasSales
	}
	return ErrNotFound
}

func isForeignKeyViolation(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "23503"
}

// ---------- Lotes ----------

func (s *Store) CreateLot(ctx context.Context, organizerID, ticketTypeID string, in LotInput) (Lot, error) {
	var l Lot
	err := scanLot(s.pool.QueryRow(ctx,
		`INSERT INTO lots AS l (ticket_type_id, name, price_cents, quantity, sales_start, sales_end, position)
		 SELECT t.id, $3, $4, $5, $6, $7, (SELECT count(*) FROM lots WHERE ticket_type_id = t.id)
		 FROM ticket_types t JOIN events e ON e.id = t.event_id
		 WHERE t.id = $1 AND e.organizer_id = $2
		 RETURNING `+lotCols,
		ticketTypeID, organizerID, in.Name, in.PriceCents, in.Quantity, in.SalesStart, in.SalesEnd), &l)
	return l, err
}

func (s *Store) UpdateLot(ctx context.Context, organizerID, lotID string, in LotInput) (Lot, error) {
	var l Lot
	err := scanLot(s.pool.QueryRow(ctx,
		`UPDATE lots l
		 SET name = $3, price_cents = $4, quantity = $5, sales_start = $6, sales_end = $7, updated_at = now()
		 `+lotOwned+` AND l.id = $1 RETURNING `+lotCols,
		lotID, organizerID, in.Name, in.PriceCents, in.Quantity, in.SalesStart, in.SalesEnd), &l)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.ConstraintName == "lots_sold_within_quantity" {
		return l, ErrBelowSold
	}
	return l, err
}

// DeleteLot apaga o lote, desde que nada tenha sido vendido nele.
func (s *Store) DeleteLot(ctx context.Context, organizerID, lotID string) error {
	tag, err := s.pool.Exec(ctx,
		`DELETE FROM lots l USING ticket_types t, events e
		 WHERE t.id = l.ticket_type_id AND e.id = t.event_id AND e.organizer_id = $2
		   AND l.id = $1 AND l.sold = 0`, lotID, organizerID)
	if isForeignKeyViolation(err) { // já apareceu em algum pedido, mesmo que vencido
		return ErrHasSales
	}
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 1 {
		return nil
	}
	var exists bool
	err = s.pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM lots l JOIN ticket_types t ON t.id = l.ticket_type_id
		                JOIN events e ON e.id = t.event_id
		                WHERE l.id = $1 AND e.organizer_id = $2)`, lotID, organizerID).Scan(&exists)
	if err != nil {
		return err
	}
	if exists {
		return ErrHasSales
	}
	return ErrNotFound
}

// ---------- Público ----------

// Só aparece para o público o evento publicado, de produtor aprovado e que ainda não acabou.
const publicFilter = `e.status = 'published' AND o.status = 'approved'
	AND coalesce(e.ends_at, e.starts_at + interval '6 hours') > now()`

func (s *Store) PublicList(ctx context.Context) ([]Event, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+eventCols+`, o.name,
		        (SELECT min(l.price_cents) FROM lots l JOIN ticket_types t ON t.id = l.ticket_type_id
		         WHERE t.event_id = e.id)
		 FROM events e JOIN organizers o ON o.id = e.organizer_id
		 WHERE `+publicFilter+`
		 ORDER BY e.starts_at LIMIT 100`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Event, 0)
	for rows.Next() {
		var e Event
		if err := scanEvent(rows, &e, &e.OrganizerName, &e.MinPriceCents); err != nil {
			return nil, err
		}
		list = append(list, e)
	}
	return list, rows.Err()
}

func (s *Store) PublicGet(ctx context.Context, slug string) (Event, error) {
	var e Event
	if err := scanEvent(s.pool.QueryRow(ctx,
		`SELECT `+eventCols+`, o.name
		 FROM events e JOIN organizers o ON o.id = e.organizer_id
		 WHERE e.slug = $1 AND (`+publicFilter+` OR (e.status = 'cancelled' AND e.starts_at > now() - interval '30 days'))`,
		slug), &e, &e.OrganizerName); err != nil {
		return Event{}, err
	}
	var err error
	e.TicketTypes, err = s.ticketTypes(ctx, e.ID)
	return e, err
}

// ---------- Administração ----------

func (s *Store) AdminList(ctx context.Context) ([]Event, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+eventCols+`, o.name
		 FROM events e JOIN organizers o ON o.id = e.organizer_id
		 ORDER BY e.created_at DESC LIMIT 200`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Event, 0)
	for rows.Next() {
		var e Event
		if err := scanEvent(rows, &e, &e.OrganizerName); err != nil {
			return nil, err
		}
		list = append(list, e)
	}
	return list, rows.Err()
}

// AdminSetSuspended suspende um evento, ou o devolve para rascunho ao reativar
// (o produtor publica de novo quando estiver regular).
func (s *Store) AdminSetSuspended(ctx context.Context, eventID string, suspended bool) error {
	from, to := "suspended", "draft"
	if suspended {
		from, to = "", "suspended"
	}
	tag, err := s.pool.Exec(ctx,
		`UPDATE events SET status = $2, updated_at = now()
		 WHERE id = $1 AND status <> $2 AND ($3 = '' OR status = $3)`, eventID, to, from)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return ErrInvalidState
	}
	return nil
}
