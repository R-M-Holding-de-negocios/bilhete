// Package config lê a configuração da aplicação a partir de variáveis de ambiente.
package config

import (
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	Env         string // "dev" ou "prod"
	HTTPAddr    string
	DatabaseURL string
	AppOrigin   string // endereço público do site, usado na checagem de origem
	SessionTTL  time.Duration
	UploadDir   string // pasta onde ficam as imagens enviadas
	// Taxa de serviço em centésimos de por cento (1000 = 10%).
	// Valor provisório: a taxa real depende das propostas dos gateways.
	FeeBPS int
	// Cadastros e logins por IP por minuto. Em produção fica em 10; os testes locais usam mais.
	AuthRateLimit int

	// Pagamento. Gateway "fake" (simulado) quando não há chave do Asaas; proibido em produção.
	PaymentGateway    string // asaas ou fake
	AsaasAPIKey       string
	AsaasBaseURL      string
	AsaasWebhookToken string // token que o Asaas envia no cabeçalho asaas-access-token

	// E-mail. Sem SMTP_HOST, os e-mails só vão para o log.
	SMTPHost     string
	SMTPPort     int
	SMTPUser     string
	SMTPPassword string
	MailFrom     string

	// Alertas de operação e avisos para a equipe (pedido de cancelamento novo). Vazio: vão para os
	// administradores da plataforma.
	AlertEmails []string
}

func (c Config) IsProd() bool { return c.Env == "prod" }

func Load() (Config, error) {
	c := Config{
		Env:         getenv("APP_ENV", "dev"),
		HTTPAddr:    getenv("HTTP_ADDR", ":8080"),
		DatabaseURL: os.Getenv("DATABASE_URL"),
		AppOrigin:   strings.TrimRight(getenv("APP_ORIGIN", "http://localhost:5173"), "/"),
		SessionTTL:  30 * 24 * time.Hour,
		UploadDir:   getenv("UPLOAD_DIR", "data/uploads"),
	}
	var err error
	if c.FeeBPS, err = strconv.Atoi(getenv("PLATFORM_FEE_BPS", "1000")); err != nil || c.FeeBPS < 0 || c.FeeBPS > 5000 {
		return c, errors.New("PLATFORM_FEE_BPS deve ser um número entre 0 e 5000")
	}
	c.AsaasAPIKey = os.Getenv("ASAAS_API_KEY")
	c.AsaasBaseURL = getenv("ASAAS_BASE_URL", "https://api-sandbox.asaas.com/v3")
	c.AsaasWebhookToken = os.Getenv("ASAAS_WEBHOOK_TOKEN")
	defaultGateway := "fake"
	if c.AsaasAPIKey != "" {
		defaultGateway = "asaas"
	}
	c.PaymentGateway = getenv("PAYMENT_GATEWAY", defaultGateway)
	switch {
	case c.PaymentGateway != "asaas" && c.PaymentGateway != "fake":
		return c, errors.New("PAYMENT_GATEWAY deve ser asaas ou fake")
	case c.PaymentGateway == "asaas" && c.AsaasAPIKey == "":
		return c, errors.New("ASAAS_API_KEY não definida")
	case c.Env == "prod" && c.PaymentGateway == "fake":
		return c, errors.New("em produção o pagamento simulado não é permitido: defina ASAAS_API_KEY")
	case c.PaymentGateway == "asaas" && len(c.AsaasWebhookToken) < 16:
		return c, errors.New("ASAAS_WEBHOOK_TOKEN deve ter pelo menos 16 caracteres")
	}
	if c.AuthRateLimit, err = strconv.Atoi(getenv("AUTH_RATE_LIMIT", "10")); err != nil || c.AuthRateLimit < 1 {
		return c, errors.New("AUTH_RATE_LIMIT deve ser um número positivo")
	}
	c.SMTPHost = os.Getenv("SMTP_HOST")
	c.SMTPUser = os.Getenv("SMTP_USER")
	c.SMTPPassword = os.Getenv("SMTP_PASSWORD")
	c.MailFrom = getenv("MAIL_FROM", "Ticket Foco <ingressos@ticketfoco.com>")
	for _, e := range strings.Split(os.Getenv("ALERT_EMAIL"), ",") {
		if e = strings.TrimSpace(e); e != "" {
			c.AlertEmails = append(c.AlertEmails, e)
		}
	}
	if c.SMTPPort, err = strconv.Atoi(getenv("SMTP_PORT", "587")); err != nil || c.SMTPPort < 1 || c.SMTPPort > 65535 {
		return c, errors.New("SMTP_PORT inválida")
	}
	if c.DatabaseURL == "" {
		return c, errors.New("DATABASE_URL não definida")
	}
	if c.Env != "dev" && c.Env != "prod" {
		return c, errors.New("APP_ENV deve ser dev ou prod")
	}
	return c, nil
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
