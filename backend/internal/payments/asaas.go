package payments

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	AsaasSandboxURL    = "https://api-sandbox.asaas.com/v3"
	AsaasProductionURL = "https://api.asaas.com/v3"
)

// Asaas é o cliente da API v3 do Asaas. Referência: docs/ASAAS.md.
type Asaas struct {
	baseURL string
	apiKey  string
	http    *http.Client
}

func NewAsaas(baseURL, apiKey string) *Asaas {
	return &Asaas{
		baseURL: strings.TrimRight(baseURL, "/"),
		apiKey:  apiKey,
		http:    &http.Client{Timeout: 20 * time.Second},
	}
}

func (a *Asaas) Name() string         { return "asaas" }
func (a *Asaas) RequiresWallet() bool { return true }

type asaasErrors struct {
	Errors []struct {
		Code        string `json:"code"`
		Description string `json:"description"`
	} `json:"errors"`
}

// do faz a chamada e decodifica a resposta em out (se não for nil).
func (a *Asaas) do(ctx context.Context, method, path string, body, out any) error {
	var reader io.Reader
	if body != nil {
		b, err := json.Marshal(body)
		if err != nil {
			return err
		}
		reader = bytes.NewReader(b)
	}
	req, err := http.NewRequestWithContext(ctx, method, a.baseURL+path, reader)
	if err != nil {
		return err
	}
	req.Header.Set("access_token", a.apiKey)
	req.Header.Set("User-Agent", "TicketFoco/1.0") // obrigatório no Asaas
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	res, err := a.http.Do(req)
	if err != nil {
		return fmt.Errorf("asaas %s %s: %w", method, path, err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return err
	}
	if res.StatusCode == http.StatusNotFound {
		return ErrNotFound
	}
	if res.StatusCode >= 300 {
		var e asaasErrors
		_ = json.Unmarshal(data, &e)
		ge := &GatewayError{Status: res.StatusCode, Code: "http_" + fmt.Sprint(res.StatusCode),
			Message: "O gateway de pagamento recusou a operação."}
		if len(e.Errors) > 0 {
			ge.Code, ge.Message = e.Errors[0].Code, e.Errors[0].Description
		}
		return ge
	}
	if out == nil || len(data) == 0 {
		return nil
	}
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	return dec.Decode(out)
}

// asaasPayment é a cobrança como o Asaas devolve (e como chega no webhook).
type asaasPayment struct {
	ID                string      `json:"id"`
	Customer          string      `json:"customer"`
	Status            string      `json:"status"`
	BillingType       string      `json:"billingType"`
	Value             json.Number `json:"value"`
	ExternalReference string      `json:"externalReference"`
	InvoiceURL        string      `json:"invoiceUrl"`
	Deleted           bool        `json:"deleted"`
}

func (p asaasPayment) toCharge() (Charge, error) {
	cents, err := jsonToCents(p.Value)
	if err != nil {
		return Charge{}, err
	}
	c := Charge{
		ExternalID: p.ID,
		CustomerID: p.Customer,
		Status:     asaasStatus(p.Status),
		ValueCents: cents,
		OrderID:    p.ExternalReference,
		InvoiceURL: p.InvoiceURL,
	}
	if p.Deleted {
		c.Status = StatusCancelled
	}
	switch p.BillingType {
	case "PIX":
		c.Method = MethodPix
	case "CREDIT_CARD":
		c.Method = MethodCard
	}
	return c, nil
}

// asaasStatus traduz a situação da cobrança no Asaas.
func asaasStatus(s string) string {
	switch s {
	case "CONFIRMED", "RECEIVED", "RECEIVED_IN_CASH":
		return StatusConfirmed
	case "REFUNDED", "REFUND_REQUESTED", "REFUND_IN_PROGRESS":
		return StatusRefunded
	case "CHARGEBACK_REQUESTED", "CHARGEBACK_DISPUTE", "AWAITING_CHARGEBACK_REVERSAL":
		return StatusChargeback
	case "OVERDUE":
		return StatusOverdue
	default: // PENDING, AWAITING_RISK_ANALYSIS e outros
		return StatusPending
	}
}

func asaasBillingType(method string) string {
	if method == MethodCard {
		return "CREDIT_CARD"
	}
	return "PIX"
}

func (a *Asaas) ensureCustomer(ctx context.Context, c Customer) (string, error) {
	if c.ID != "" {
		return c.ID, nil
	}
	var out struct {
		ID string `json:"id"`
	}
	err := a.do(ctx, http.MethodPost, "/customers", map[string]any{
		"name":                 c.Name,
		"cpfCnpj":              c.CPF,
		"email":                c.Email,
		"externalReference":    c.Ref,
		"notificationDisabled": true, // os avisos ao comprador são nossos
	}, &out)
	return out.ID, err
}

// findOpen procura uma cobrança aberta do mesmo pedido e método.
// O Asaas não tem chave de idempotência; é assim que evitamos cobrança duplicada.
func (a *Asaas) findOpen(ctx context.Context, orderID, method string) (*asaasPayment, error) {
	var out struct {
		Data []asaasPayment `json:"data"`
	}
	q := url.Values{"externalReference": {orderID}, "limit": {"20"}}
	if err := a.do(ctx, http.MethodGet, "/payments?"+q.Encode(), nil, &out); err != nil {
		return nil, err
	}
	for i := range out.Data {
		p := out.Data[i]
		if !p.Deleted && p.BillingType == asaasBillingType(method) && asaasStatus(p.Status) != StatusCancelled &&
			asaasStatus(p.Status) != StatusRefunded {
			return &p, nil
		}
	}
	return nil, nil
}

func (a *Asaas) CreateCharge(ctx context.Context, req ChargeRequest) (Charge, error) {
	customerID, err := a.ensureCustomer(ctx, req.Customer)
	if err != nil {
		return Charge{}, err
	}

	p, err := a.findOpen(ctx, req.OrderID, req.Method)
	if err != nil {
		return Charge{}, err
	}
	if p == nil {
		splits := make([]map[string]any, 0, len(req.Splits))
		for _, s := range req.Splits {
			if s.FixedCents > 0 {
				splits = append(splits, map[string]any{"walletId": s.WalletID, "fixedValue": centsToJSON(s.FixedCents)})
			}
		}
		body := map[string]any{
			"customer":          customerID,
			"billingType":       asaasBillingType(req.Method),
			"value":             centsToJSON(req.ValueCents),
			"dueDate":           req.DueDate.Format("2006-01-02"),
			"description":       req.Description,
			"externalReference": req.OrderID,
		}
		if len(splits) > 0 {
			body["split"] = splits
		}
		p = &asaasPayment{}
		if err := a.do(ctx, http.MethodPost, "/payments", body, p); err != nil {
			return Charge{}, err
		}
	}

	charge, err := p.toCharge()
	if err != nil {
		return Charge{}, err
	}
	charge.CustomerID = customerID
	if req.Method == MethodPix {
		var qr struct {
			Payload        string `json:"payload"`
			ExpirationDate string `json:"expirationDate"`
		}
		if err := a.do(ctx, http.MethodGet, "/payments/"+url.PathEscape(charge.ExternalID)+"/pixQrCode", nil, &qr); err != nil {
			return Charge{}, err
		}
		charge.PixPayload = qr.Payload
		if t, err := time.ParseInLocation("2006-01-02 15:04:05", qr.ExpirationDate, brt); err == nil {
			charge.PixExpireAt = &t
		}
	}
	return charge, nil
}

// O Asaas informa datas no horário de Brasília.
var brt = time.FixedZone("BRT", -3*60*60)

func (a *Asaas) GetCharge(ctx context.Context, externalID string) (Charge, error) {
	var p asaasPayment
	if err := a.do(ctx, http.MethodGet, "/payments/"+url.PathEscape(externalID), nil, &p); err != nil {
		return Charge{}, err
	}
	return p.toCharge()
}

func (a *Asaas) CancelCharge(ctx context.Context, externalID string) error {
	err := a.do(ctx, http.MethodDelete, "/payments/"+url.PathEscape(externalID), nil, nil)
	if err == ErrNotFound {
		return nil
	}
	return err
}

func (a *Asaas) Refund(ctx context.Context, externalID string) error {
	return a.do(ctx, http.MethodPost, "/payments/"+url.PathEscape(externalID)+"/refund", map[string]any{}, nil)
}

// ---------- Webhook ----------

// Notification é um aviso do gateway já interpretado.
type Notification struct {
	EventID string // id único do aviso (evt_...)
	Type    string // ex.: PAYMENT_RECEIVED
	Charge  Charge
}

// ParseAsaasWebhook lê o corpo de um aviso do Asaas.
func ParseAsaasWebhook(body []byte) (Notification, error) {
	var raw struct {
		ID      string        `json:"id"`
		Event   string        `json:"event"`
		Payment *asaasPayment `json:"payment"`
	}
	dec := json.NewDecoder(bytes.NewReader(body))
	dec.UseNumber()
	if err := dec.Decode(&raw); err != nil {
		return Notification{}, err
	}
	if raw.ID == "" || raw.Event == "" {
		return Notification{}, fmt.Errorf("aviso sem id ou evento")
	}
	n := Notification{EventID: raw.ID, Type: raw.Event}
	if raw.Payment != nil {
		c, err := raw.Payment.toCharge()
		if err != nil {
			return Notification{}, err
		}
		n.Charge = c
	}
	return n, nil
}

// Efeito de um aviso sobre o pedido.
const (
	EffectNone      = ""
	EffectPaid      = "paid"
	EffectRefunded  = "refunded"
	EffectCancelled = "cancelled"
)

// Effect diz o que o aviso significa para o pedido. Ver docs/ASAAS.md.
func (n Notification) Effect() string {
	switch n.Type {
	case "PAYMENT_CONFIRMED", "PAYMENT_RECEIVED":
		return EffectPaid
	case "PAYMENT_REFUNDED", "PAYMENT_CHARGEBACK_REQUESTED", "PAYMENT_CHARGEBACK_DISPUTE":
		return EffectRefunded
	case "PAYMENT_DELETED":
		return EffectCancelled
	default:
		return EffectNone
	}
}
