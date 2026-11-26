// Package server monta as rotas HTTP da API.
package server

import (
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/httprate"
	"github.com/jackc/pgx/v5/pgxpool"

	"meubilhete/internal/audit"
	"meubilhete/internal/auth"
	"meubilhete/internal/config"
	"meubilhete/internal/event"
	"meubilhete/internal/httpx"
	"meubilhete/internal/organizer"
	"meubilhete/internal/upload"
)

func New(cfg config.Config, pool *pgxpool.Pool) (http.Handler, error) {
	auditLog := audit.New(pool)
	authH := auth.NewHandler(auth.NewStore(pool), auditLog, cfg.SessionTTL, cfg.IsProd())
	orgH := organizer.NewHandler(organizer.NewStore(pool), auditLog)
	eventH := event.NewHandler(event.NewStore(pool), auditLog)
	uploadH, err := upload.NewHandler(cfg.UploadDir)
	if err != nil {
		return nil, err
	}

	r := chi.NewRouter()
	r.Use(middleware.RequestID)
	r.Use(middleware.RealIP) // a API só é alcançada pelo proxy (Caddy/Vite), nunca direto
	r.Use(middleware.Logger)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Timeout(30 * time.Second))
	r.Use(sameOrigin(cfg.AppOrigin))

	r.Get("/uploads/{name}", uploadH.Serve)

	r.Route("/api", func(r chi.Router) {
		r.Get("/health", func(w http.ResponseWriter, r *http.Request) {
			if err := pool.Ping(r.Context()); err != nil {
				httpx.Error(w, http.StatusServiceUnavailable, "db_down", "Banco de dados indisponível.")
				return
			}
			httpx.JSON(w, http.StatusOK, map[string]string{"status": "ok"})
		})

		r.Route("/auth", func(r chi.Router) {
			// Limite contra tentativa de adivinhar senha e cadastro em massa.
			limited := r.With(httprate.LimitByIP(10, time.Minute))
			limited.Post("/register", authH.Register)
			limited.Post("/login", authH.Login)

			r.Post("/logout", authH.Logout)
			r.With(authH.RequireUser).Get("/me", authH.Me)
		})

		// Público: vitrine de eventos.
		r.Get("/events", eventH.PublicList)
		r.Get("/events/{slug}", eventH.PublicGet)

		// Área do produtor.
		r.Route("/organizers", func(r chi.Router) {
			r.Use(authH.RequireUser)
			r.With(httprate.LimitByIP(5, time.Minute)).Post("/", orgH.Apply)
			r.Get("/mine", orgH.Mine)

			r.Route("/{orgID}", func(r chi.Router) {
				r.Use(orgH.RequireApprovedAdmin)
				r.With(httprate.LimitByIP(30, time.Minute)).Post("/uploads", uploadH.Upload)

				r.Get("/events", eventH.List)
				r.Post("/events", eventH.Create)
				r.Get("/events/{eventID}", eventH.Get)
				r.Put("/events/{eventID}", eventH.Update)
				r.Post("/events/{eventID}/publish", eventH.Publish)
				r.Post("/events/{eventID}/unpublish", eventH.Unpublish)
				r.Post("/events/{eventID}/ticket-types", eventH.CreateTicketType)

				r.Put("/ticket-types/{ticketTypeID}", eventH.UpdateTicketType)
				r.Delete("/ticket-types/{ticketTypeID}", eventH.DeleteTicketType)
				r.Post("/ticket-types/{ticketTypeID}/lots", eventH.CreateLot)

				r.Put("/lots/{lotID}", eventH.UpdateLot)
				r.Delete("/lots/{lotID}", eventH.DeleteLot)
			})
		})

		// Administração da plataforma.
		r.Route("/admin", func(r chi.Router) {
			r.Use(authH.RequireUser, auth.RequireAdmin)
			r.Get("/organizers", orgH.AdminList)
			r.Post("/organizers/{orgID}/status", orgH.AdminSetStatus)
			r.Get("/events", eventH.AdminList)
			r.Post("/events/{eventID}/suspend", eventH.AdminSuspend)
			r.Post("/events/{eventID}/restore", eventH.AdminRestore)
		})

		r.NotFound(func(w http.ResponseWriter, r *http.Request) {
			httpx.Error(w, http.StatusNotFound, "not_found", "Rota não encontrada.")
		})
	})

	return r, nil
}

// sameOrigin recusa requisições que alteram dados vindas de outro site.
// Junto com o cookie SameSite=Lax, protege contra CSRF.
func sameOrigin(appOrigin string) func(http.Handler) http.Handler {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			switch r.Method {
			case http.MethodGet, http.MethodHead, http.MethodOptions:
			default:
				if origin := r.Header.Get("Origin"); origin != "" && origin != appOrigin {
					httpx.Error(w, http.StatusForbidden, "bad_origin", "Origem não permitida.")
					return
				}
			}
			next.ServeHTTP(w, r)
		})
	}
}
