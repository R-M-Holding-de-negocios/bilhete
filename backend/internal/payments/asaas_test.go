package payments

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

func TestCentsJSON(t *testing.T) {
	for cents, want := range map[int]string{0: "0.00", 5: "0.05", 1990: "19.90", 100000: "1000.00", -250: "-2.50"} {
		if got := centsToJSON(cents).String(); got != want {
			t.Errorf("centsToJSON(%d) = %s, want %s", cents, got, want)
		}
	}
	for in, want := range map[string]int{"19.9": 1990, "19.90": 1990, "20": 2000, "0.05": 5, "10.005": 1001, "10.004": 1000, "-3.5": -350} {
		got, err := jsonToCents(json.Number(in))
		if err != nil || got != want {
			t.Errorf("jsonToCents(%s) = %d, %v; want %d", in, got, err, want)
		}
	}
	if _, err := jsonToCents(json.Number("abc")); err == nil {
		t.Error("jsonToCents(abc) deveria falhar")
	}
}

// fakeAsaas imita as rotas do Asaas usadas pelo cliente e grava o que recebeu.
type fakeAsaas struct {
	mu        sync.Mutex
	created   []map[string]any
	customers int
	existing  []map[string]any // devolvidos na busca por externalReference
}

func (f *fakeAsaas) handler(t *testing.T) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("access_token") != "chave-teste" || r.Header.Get("User-Agent") == "" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		f.mu.Lock()
		defer f.mu.Unlock()
		var body map[string]any
		if r.Body != nil {
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, &body)
		}
		w.Header().Set("Content-Type", "application/json")
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/v3/customers":
			if body["cpfCnpj"] == "" {
				w.WriteHeader(http.StatusBadRequest)
				_, _ = io.WriteString(w, `{"errors":[{"code":"invalid_cpfCnpj","description":"CPF inválido."}]}`)
				return
			}
			f.customers++
			_, _ = io.WriteString(w, `{"id":"cus_1"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/v3/payments":
			_ = json.NewEncoder(w).Encode(map[string]any{"data": f.existing})
		case r.Method == http.MethodPost && r.URL.Path == "/v3/payments":
			f.created = append(f.created, body)
			_ = json.NewEncoder(w).Encode(map[string]any{
				"id": "pay_1", "customer": body["customer"], "status": "PENDING", "billingType": body["billingType"],
				"value": body["value"], "externalReference": body["externalReference"], "invoiceUrl": "https://asaas/i/pay_1",
			})
		case r.Method == http.MethodGet && strings.HasSuffix(r.URL.Path, "/pixQrCode"):
			_, _ = io.WriteString(w, `{"encodedImage":"x","payload":"00020126pix","expirationDate":"2026-12-01 23:59:59"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/v3/payments/pay_404":
			w.WriteHeader(http.StatusNotFound)
		case r.Method == http.MethodGet && r.URL.Path == "/v3/payments/pay_1":
			_, _ = io.WriteString(w, `{"id":"pay_1","status":"RECEIVED","billingType":"PIX","value":55.5,"externalReference":"ord"}`)
		default:
			t.Errorf("rota inesperada %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusTeapot)
		}
	})
}

func TestAsaasCreatePixCharge(t *testing.T) {
	f := &fakeAsaas{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	a := NewAsaas(srv.URL+"/v3/", "chave-teste")

	c, err := a.CreateCharge(context.Background(), ChargeRequest{
		OrderID: "ord-1", Method: MethodPix, ValueCents: 5550, Description: "Show", DueDate: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC),
		Customer: Customer{Ref: "u1", Name: "Ana", Email: "ana@x.com", CPF: "52998224725"},
		Splits:   []Split{{WalletID: "wal_prod", FixedCents: 5000}, {WalletID: "wal_zero", FixedCents: 0}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if c.ExternalID != "pay_1" || c.CustomerID != "cus_1" || c.PixPayload != "00020126pix" || c.ValueCents != 5550 ||
		c.Status != StatusPending || c.Method != MethodPix || c.PixExpireAt == nil {
		t.Fatalf("cobrança inesperada: %+v", c)
	}
	if len(f.created) != 1 {
		t.Fatalf("esperava 1 cobrança criada, veio %d", len(f.created))
	}
	body := f.created[0]
	if body["value"] != 55.5 || body["billingType"] != "PIX" || body["dueDate"] != "2026-12-01" || body["externalReference"] != "ord-1" {
		t.Errorf("corpo da cobrança: %v", body)
	}
	split, _ := body["split"].([]any)
	if len(split) != 1 {
		t.Fatalf("split deveria ter só a parte com valor: %v", body["split"])
	}
	if s := split[0].(map[string]any); s["walletId"] != "wal_prod" || s["fixedValue"] != 50.0 {
		t.Errorf("split: %v", s)
	}
}

func TestAsaasReusesOpenCharge(t *testing.T) {
	f := &fakeAsaas{existing: []map[string]any{
		{"id": "pay_old", "status": "PENDING", "billingType": "CREDIT_CARD", "value": 10, "externalReference": "ord-2", "deleted": true},
		{"id": "pay_1", "status": "PENDING", "billingType": "CREDIT_CARD", "value": 10, "externalReference": "ord-2", "invoiceUrl": "https://asaas/i/pay_1"},
	}}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	a := NewAsaas(srv.URL+"/v3", "chave-teste")

	c, err := a.CreateCharge(context.Background(), ChargeRequest{
		OrderID: "ord-2", Method: MethodCard, ValueCents: 1000, DueDate: time.Now(),
		Customer: Customer{ID: "cus_9", CPF: "52998224725"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if len(f.created) != 0 || f.customers != 0 {
		t.Fatalf("não deveria criar nada: cobranças %d, clientes %d", len(f.created), f.customers)
	}
	if c.ExternalID != "pay_1" || c.InvoiceURL != "https://asaas/i/pay_1" || c.CustomerID != "cus_9" {
		t.Fatalf("deveria reaproveitar pay_1: %+v", c)
	}
}

func TestAsaasErrors(t *testing.T) {
	f := &fakeAsaas{}
	srv := httptest.NewServer(f.handler(t))
	defer srv.Close()
	a := NewAsaas(srv.URL+"/v3", "chave-teste")

	_, err := a.CreateCharge(context.Background(), ChargeRequest{OrderID: "o", Method: MethodPix, ValueCents: 100, DueDate: time.Now()})
	var ge *GatewayError
	if !errors.As(err, &ge) || ge.Code != "invalid_cpfCnpj" || ge.Message != "CPF inválido." {
		t.Fatalf("erro do gateway não traduzido: %v", err)
	}
	if _, err := a.GetCharge(context.Background(), "pay_404"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("esperava ErrNotFound, veio %v", err)
	}
	c, err := a.GetCharge(context.Background(), "pay_1")
	if err != nil || c.Status != StatusConfirmed || c.ValueCents != 5550 {
		t.Fatalf("GetCharge: %+v %v", c, err)
	}
	bad := NewAsaas(srv.URL+"/v3", "chave-errada")
	if _, err := bad.GetCharge(context.Background(), "pay_1"); !errors.As(err, &ge) || ge.Status != 401 {
		t.Fatalf("chave errada deveria dar 401: %v", err)
	}
}

func TestParseAsaasWebhook(t *testing.T) {
	n, err := ParseAsaasWebhook([]byte(`{"id":"evt_1","event":"PAYMENT_RECEIVED","payment":{"id":"pay_1","status":"RECEIVED","billingType":"PIX","value":120.5,"externalReference":"ord-9"}}`))
	if err != nil {
		t.Fatal(err)
	}
	if n.EventID != "evt_1" || n.Effect() != EffectPaid || n.Charge.ValueCents != 12050 || n.Charge.OrderID != "ord-9" ||
		n.Charge.Status != StatusConfirmed {
		t.Fatalf("aviso: %+v", n)
	}
	for typ, want := range map[string]string{
		"PAYMENT_CONFIRMED": EffectPaid, "PAYMENT_REFUNDED": EffectRefunded, "PAYMENT_CHARGEBACK_REQUESTED": EffectRefunded,
		"PAYMENT_DELETED": EffectCancelled, "PAYMENT_OVERDUE": EffectNone, "PAYMENT_CREATED": EffectNone,
	} {
		if got := (Notification{Type: typ}).Effect(); got != want {
			t.Errorf("Effect(%s) = %q, want %q", typ, got, want)
		}
	}
	if _, err := ParseAsaasWebhook([]byte(`{"event":"PAYMENT_RECEIVED"}`)); err == nil {
		t.Error("aviso sem id deveria falhar")
	}
}
