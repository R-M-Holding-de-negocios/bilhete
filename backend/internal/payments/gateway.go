// Package payments fala com o gateway de pagamento (Asaas) por trás de uma interface única,
// para que trocar de gateway (Pagar.me) não mexa no resto do sistema.
// Este pacote não conhece o banco: só traduz pedidos de cobrança em chamadas ao gateway.
package payments

import (
	"context"
	"errors"
	"time"
)

// Situação de uma cobrança, já traduzida do vocabulário do gateway.
const (
	StatusPending    = "pending"
	StatusConfirmed  = "confirmed" // pago (no cartão, pode ainda não estar disponível para saque)
	StatusRefunded   = "refunded"
	StatusChargeback = "chargeback"
	StatusCancelled  = "cancelled"
	StatusOverdue    = "overdue"
)

const (
	MethodPix  = "pix"
	MethodCard = "card"
)

var ErrNotFound = errors.New("cobrança não encontrada no gateway")

// GatewayError é uma recusa do gateway com mensagem que pode ser mostrada à pessoa.
type GatewayError struct {
	Status  int
	Code    string
	Message string
}

func (e *GatewayError) Error() string { return "gateway: " + e.Code + ": " + e.Message }

type Customer struct {
	ID    string // id do cliente no gateway, se já existir
	Ref   string // nosso id do usuário
	Name  string
	Email string
	CPF   string
}

type Split struct {
	WalletID   string
	FixedCents int
}

type ChargeRequest struct {
	OrderID     string // vai como externalReference
	Method      string
	ValueCents  int
	Description string
	DueDate     time.Time
	Customer    Customer
	Splits      []Split
}

type Charge struct {
	ExternalID  string
	CustomerID  string // id do cliente no gateway (para guardar e reaproveitar)
	Status      string
	Method      string
	ValueCents  int
	OrderID     string // externalReference
	InvoiceURL  string // página do gateway para pagar com cartão
	PixPayload  string // Pix copia e cola
	PixExpireAt *time.Time
}

type Gateway interface {
	// Name identifica o gateway na tabela payments ("asaas", "fake").
	Name() string
	// RequiresWallet diz se o produtor precisa de carteira no gateway para receber o split.
	RequiresWallet() bool
	// CreateCharge cria a cobrança. Se já existir uma cobrança aberta para o mesmo pedido e método,
	// devolve a existente em vez de criar outra.
	CreateCharge(ctx context.Context, req ChargeRequest) (Charge, error)
	// GetCharge consulta a situação atual da cobrança (usado na conciliação).
	GetCharge(ctx context.Context, externalID string) (Charge, error)
	// CancelCharge remove uma cobrança ainda não paga. Cobrança já paga não é afetada.
	CancelCharge(ctx context.Context, externalID string) error
	// Refund estorna uma cobrança paga, por inteiro.
	Refund(ctx context.Context, externalID string) error
}
