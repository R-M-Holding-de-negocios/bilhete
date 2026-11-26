// Package config lê a configuração da aplicação a partir de variáveis de ambiente.
package config

import (
	"errors"
	"os"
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
