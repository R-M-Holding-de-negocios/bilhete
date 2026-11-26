// Package httpx reúne utilidades para ler e responder JSON.
package httpx

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"
)

type errorBody struct {
	Error errorDetail `json:"error"`
}

type errorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func JSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if v != nil {
		_ = json.NewEncoder(w).Encode(v)
	}
}

// Error responde com um erro no formato padrão da API.
// code é estável para o frontend; message é o texto para a pessoa.
func Error(w http.ResponseWriter, status int, code, message string) {
	JSON(w, status, errorBody{Error: errorDetail{Code: code, Message: message}})
}

// Decode lê o corpo JSON (até 1 MB) para dst, recusando campos desconhecidos.
func Decode(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, 1<<20)
	dec := json.NewDecoder(r.Body)
	dec.DisallowUnknownFields()
	if err := dec.Decode(dst); err != nil {
		return err
	}
	if err := dec.Decode(&struct{}{}); !errors.Is(err, io.EOF) {
		return errors.New("corpo deve conter um único objeto JSON")
	}
	return nil
}

// Invalid responde 422 para dado que não passou na validação.
func Invalid(w http.ResponseWriter, code, message string) {
	Error(w, http.StatusUnprocessableEntity, code, message)
}

// Internal registra o erro e responde 500 sem expor detalhes.
func Internal(w http.ResponseWriter, where string, err error) {
	slog.Error("erro interno", "onde", where, "err", err)
	Error(w, http.StatusInternalServerError, "internal", "Algo deu errado. Tente novamente em instantes.")
}

// PathUUID lê um parâmetro de rota que deve ser um UUID. Se não for, responde 404.
func PathUUID(w http.ResponseWriter, r *http.Request, name string) (string, bool) {
	id, err := uuid.Parse(chi.URLParam(r, name))
	if err != nil {
		Error(w, http.StatusNotFound, "not_found", "Não encontrado.")
		return "", false
	}
	return id.String(), true
}

// ClientIP devolve o IP do cliente sem a porta.
func ClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return r.RemoteAddr
	}
	return host
}
