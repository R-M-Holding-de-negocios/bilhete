package organizer

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
)

var (
	ErrNotFound      = errors.New("produtor não encontrado")
	ErrDocumentTaken = errors.New("documento já cadastrado")
)

type Organizer struct {
	ID           string    `json:"id"`
	Name         string    `json:"name"`
	LegalName    string    `json:"legal_name"`
	DocumentType string    `json:"document_type"`
	Document     string    `json:"document"`
	Phone        string    `json:"phone"`
	City         string    `json:"city"`
	Status       string    `json:"status"`
	StatusReason string    `json:"status_reason"`
	WalletID     string    `json:"wallet_id"` // carteira no gateway (walletId do Asaas)
	CreatedAt    time.Time `json:"created_at"`

	Role       string `json:"role,omitempty"`        // papel do usuário logado
	OwnerName  string `json:"owner_name,omitempty"`  // só na visão do admin
	OwnerEmail string `json:"owner_email,omitempty"` // só na visão do admin
}

type Input struct {
	Name         string
	LegalName    string
	DocumentType string
	Document     string
	Phone        string
	City         string
}

const cols = `o.id, o.name, o.legal_name, o.document_type, o.document, o.phone, o.city,
	o.status, o.status_reason, o.wallet_id, o.created_at`

func scan(row pgx.Row, o *Organizer, extra ...any) error {
	dest := append([]any{&o.ID, &o.Name, &o.LegalName, &o.DocumentType, &o.Document, &o.Phone, &o.City,
		&o.Status, &o.StatusReason, &o.WalletID, &o.CreatedAt}, extra...)
	return row.Scan(dest...)
}

type Store struct {
	pool *pgxpool.Pool
}

func NewStore(pool *pgxpool.Pool) *Store { return &Store{pool: pool} }

// Create registra o pedido de cadastro; quem pediu vira administrador do produtor.
func (s *Store) Create(ctx context.Context, userID string, in Input) (Organizer, error) {
	tx, err := s.pool.Begin(ctx)
	if err != nil {
		return Organizer{}, err
	}
	defer tx.Rollback(ctx)

	var o Organizer
	err = scan(tx.QueryRow(ctx,
		`INSERT INTO organizers AS o (name, legal_name, document_type, document, phone, city)
		 VALUES ($1, $2, $3, $4, $5, $6) RETURNING `+cols,
		in.Name, in.LegalName, in.DocumentType, in.Document, in.Phone, in.City), &o)
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) && pgErr.Code == "23505" {
		return Organizer{}, ErrDocumentTaken
	}
	if err != nil {
		return Organizer{}, err
	}
	if _, err := tx.Exec(ctx,
		`INSERT INTO organizer_members (organizer_id, user_id, role) VALUES ($1, $2, 'admin')`,
		o.ID, userID); err != nil {
		return Organizer{}, err
	}
	o.Role = "admin"
	return o, tx.Commit(ctx)
}

func (s *Store) ListByUser(ctx context.Context, userID string) ([]Organizer, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+cols+`, m.role
		 FROM organizers o JOIN organizer_members m ON m.organizer_id = o.id
		 WHERE m.user_id = $1 ORDER BY o.created_at`, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Organizer, 0)
	for rows.Next() {
		var o Organizer
		if err := scan(rows, &o, &o.Role); err != nil {
			return nil, err
		}
		list = append(list, o)
	}
	return list, rows.Err()
}

// Membership devolve o produtor com o papel do usuário, ou ErrNotFound se ele não faz parte.
func (s *Store) Membership(ctx context.Context, organizerID, userID string) (Organizer, error) {
	var o Organizer
	err := scan(s.pool.QueryRow(ctx,
		`SELECT `+cols+`, m.role
		 FROM organizers o JOIN organizer_members m ON m.organizer_id = o.id
		 WHERE o.id = $1 AND m.user_id = $2`, organizerID, userID), &o, &o.Role)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organizer{}, ErrNotFound
	}
	return o, err
}

// AdminList lista produtores para a administração; status vazio traz todos.
func (s *Store) AdminList(ctx context.Context, status string) ([]Organizer, error) {
	rows, err := s.pool.Query(ctx,
		`SELECT `+cols+`, coalesce(u.name, ''), coalesce(u.email::text, '')
		 FROM organizers o
		 LEFT JOIN LATERAL (
		     SELECT us.name, us.email
		     FROM organizer_members m JOIN users us ON us.id = m.user_id
		     WHERE m.organizer_id = o.id AND m.role = 'admin'
		     ORDER BY m.created_at LIMIT 1
		 ) u ON true
		 WHERE ($1 = '' OR o.status = $1)
		 ORDER BY o.created_at DESC LIMIT 200`, status)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := make([]Organizer, 0)
	for rows.Next() {
		var o Organizer
		if err := scan(rows, &o, &o.OwnerName, &o.OwnerEmail); err != nil {
			return nil, err
		}
		list = append(list, o)
	}
	return list, rows.Err()
}

// SetWallet grava a carteira do produtor no gateway.
func (s *Store) SetWallet(ctx context.Context, organizerID, walletID string) (Organizer, error) {
	var o Organizer
	err := scan(s.pool.QueryRow(ctx,
		`UPDATE organizers o SET wallet_id = $2, updated_at = now() WHERE o.id = $1 RETURNING `+cols,
		organizerID, walletID), &o)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organizer{}, ErrNotFound
	}
	return o, err
}

func (s *Store) SetStatus(ctx context.Context, organizerID, status, reason, adminID string) (Organizer, error) {
	var o Organizer
	err := scan(s.pool.QueryRow(ctx,
		`UPDATE organizers o
		 SET status = $2, status_reason = $3, reviewed_by = $4, reviewed_at = now(), updated_at = now()
		 WHERE o.id = $1 RETURNING `+cols, organizerID, status, reason, adminID), &o)
	if errors.Is(err, pgx.ErrNoRows) {
		return Organizer{}, ErrNotFound
	}
	return o, err
}
