package monitor

import (
	"net/http"

	"ticketfoco/internal/httpx"
)

// Status mostra na administração o resultado de cada conferência agora.
func (m Monitor) Status(w http.ResponseWriter, r *http.Request) {
	checks, err := m.Checks(r.Context())
	if err != nil {
		httpx.Internal(w, "conferir operação", err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"checks": checks})
}

// RunNow confere e manda o alerta agora, sem esperar os 5 minutos.
func (m Monitor) RunNow(w http.ResponseWriter, r *http.Request) {
	sent, err := m.RunOnce(r.Context())
	if err != nil {
		httpx.Internal(w, "conferir operação", err)
		return
	}
	if sent == nil {
		sent = []Check{}
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"alerted": sent})
}
