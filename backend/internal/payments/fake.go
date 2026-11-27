package payments

import (
	"context"
	"errors"
)

// Fake é o gateway simulado usado enquanto não há chave do Asaas.
// Não guarda estado: a confirmação vem pelo botão "Simular pagamento" ou por um aviso
// enviado à rota de webhook com o token de desenvolvimento.
// Nunca é usado em produção (ver config).
type Fake struct{}

func (Fake) Name() string         { return "fake" }
func (Fake) RequiresWallet() bool { return false }

func (Fake) CreateCharge(_ context.Context, req ChargeRequest) (Charge, error) {
	if req.ValueCents <= 0 {
		return Charge{}, errors.New("valor inválido")
	}
	c := Charge{
		ExternalID: "fake_" + req.Method + "_" + req.OrderID,
		Status:     StatusPending,
		Method:     req.Method,
		ValueCents: req.ValueCents,
		OrderID:    req.OrderID,
	}
	if req.Method == MethodPix {
		c.PixPayload = "PIX-DE-TESTE-TICKETFOCO-" + req.OrderID
	} else {
		c.InvoiceURL = "" // sem página externa: o pagamento é simulado na nossa tela
	}
	return c, nil
}

func (Fake) GetCharge(context.Context, string) (Charge, error) {
	return Charge{Status: StatusPending}, nil
}
func (Fake) CancelCharge(context.Context, string) error { return nil }
func (Fake) Refund(context.Context, string) error       { return nil }
