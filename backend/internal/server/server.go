// Package server monta as rotas HTTP da API.
package server

import (
	"context"
	"net/http"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/go-chi/httprate"
	"github.com/jackc/pgx/v5/pgxpool"

	"ticketfoco/internal/admin"
	"ticketfoco/internal/audit"
	"ticketfoco/internal/auth"
	"ticketfoco/internal/config"
	"ticketfoco/internal/event"
	"ticketfoco/internal/httpx"
	"ticketfoco/internal/jobs"
	"ticketfoco/internal/mail"
	"ticketfoco/internal/monitor"
	"ticketfoco/internal/order"
	"ticketfoco/internal/organizer"
	"ticketfoco/internal/payments"
	"ticketfoco/internal/promoter"
	"ticketfoco/internal/report"
	"ticketfoco/internal/ticket"
	"ticketfoco/internal/upload"
)

// New monta as rotas e inicia as tarefas de fundo, que param quando ctx é cancelado.
func New(ctx context.Context, cfg config.Config, pool *pgxpool.Pool) (http.Handler, error) {
	auditLog := audit.New(pool)
	authH := auth.NewHandler(auth.NewStore(pool), auditLog, cfg.SessionTTL, cfg.IsProd())
	orgH := organizer.NewHandler(organizer.NewStore(pool), auditLog)
	eventH := event.NewHandler(event.NewStore(pool), auditLog)
	var gw payments.Gateway = payments.Fake{}
	if cfg.PaymentGateway == "asaas" {
		gw = payments.NewAsaas(cfg.AsaasBaseURL, cfg.AsaasAPIKey)
	}
	orderStore := order.NewStore(pool, cfg.FeeBPS, gw.RequiresWallet())
	orderH := order.NewHandler(orderStore, auditLog, gw, cfg.AsaasWebhookToken)
	adminH := admin.NewHandler(pool, auditLog, gw, orderStore)
	uploadH, err := upload.NewHandler(cfg.UploadDir)
	if err != nil {
		return nil, err
	}
	go orderH.RunBackground(ctx)

	ticketH := ticket.NewHandler(pool, auditLog)
	reportH := report.NewHandler(pool)
	promoterH := promoter.NewHandler(pool, auditLog, cfg.AppOrigin)
	var sender mail.Sender = mail.Log{}
	if cfg.SMTPHost != "" {
		sender = mail.SMTP{Host: cfg.SMTPHost, Port: cfg.SMTPPort, User: cfg.SMTPUser, Password: cfg.SMTPPassword, From: cfg.MailFrom}
	}
	mailer := ticket.NewMailer(pool, sender, cfg.AppOrigin)
	worker := jobs.NewWorker(pool)
	worker.Handle(ticket.JobOrderPaidEmail, mailer.SendOrderPaid)
	worker.Handle(ticket.JobTransferOffer, mailer.SendTransferOffer)
	worker.Handle(ticket.JobTransferAccepted, mailer.SendTransferAccepted)
	worker.Handle(auth.JobPasswordResetEmail, auth.ResetMailer{Pool: pool, Sender: sender, AppOrigin: cfg.AppOrigin}.Send)
	refundMailer := admin.RefundMailer{Pool: pool, Sender: sender, AppOrigin: cfg.AppOrigin, TeamTo: cfg.AlertEmails}
	worker.Handle(admin.JobRefundNew, refundMailer.SendNew)
	worker.Handle(admin.JobRefundDecided, refundMailer.Send)
	worker.Handle(admin.JobEventCancelledEmail, refundMailer.SendEventCancelled)
	worker.Handle(order.JobEventCancelRefund, adminH.RefundCancelledOrder)
	go worker.Run(ctx)
	mon := monitor.Monitor{Pool: pool, Sender: sender, To: cfg.AlertEmails, AppOrigin: cfg.AppOrigin, Gateway: gw.Name(), Every: 5 * time.Minute}
	go mon.Run(ctx)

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

		// Configuração pública que o site precisa saber.
		r.Get("/config", func(w http.ResponseWriter, r *http.Request) {
			httpx.JSON(w, http.StatusOK, map[string]any{
				"payment_gateway": gw.Name(),
				"requires_wallet": gw.RequiresWallet(),
				"fee_bps":         cfg.FeeBPS,
			})
		})

		r.Route("/auth", func(r chi.Router) {
			// Limite contra tentativa de adivinhar senha e cadastro em massa.
			limited := r.With(httprate.LimitByIP(cfg.AuthRateLimit, time.Minute))
			limited.Post("/register", authH.Register)
			limited.Post("/login", authH.Login)
			limited.Post("/forgot-password", authH.Forgot)
			limited.Post("/reset-password", authH.Reset)

			r.Post("/logout", authH.Logout)
			r.With(authH.RequireUser).Get("/me", authH.Me)
			r.With(authH.RequireUser, httprate.LimitByIP(cfg.AuthRateLimit, time.Minute)).Post("/change-password", authH.ChangePassword)
			r.With(authH.RequireUser, httprate.LimitByIP(5, time.Minute)).Get("/my-data", admin.MyData(pool, auditLog))
		})

		// Público: vitrine de eventos.
		r.Get("/events", eventH.PublicList)
		r.Get("/events/{slug}", eventH.PublicGet)
		r.Get("/og/e/{slug}", event.OpenGraph(pool, cfg.AppOrigin))

		// Compra.
		r.With(httprate.LimitByIP(60, time.Minute)).Post("/quote", orderH.Quote)
		r.Route("/orders", func(r chi.Router) {
			r.Use(authH.RequireUser)
			r.With(httprate.LimitByIP(20, time.Minute)).Post("/", orderH.Create)
			r.Get("/", orderH.List)
			r.Get("/{orderID}", orderH.Get)
			r.Post("/{orderID}/cancel", orderH.Cancel)
			r.With(httprate.LimitByIP(20, time.Minute)).Post("/{orderID}/pay", orderH.Pay)
			r.With(httprate.LimitByIP(10, time.Minute)).Post("/{orderID}/refund-request", adminH.RequestRefund)
			r.Post("/{orderID}/refund-request/withdraw", adminH.WithdrawRefund)
			if gw.Name() == "fake" {
				r.Post("/{orderID}/dev-pay", orderH.DevPay)
			}
		})
		r.With(authH.RequireUser).Get("/tickets", orderH.Tickets)
		r.Route("/tickets/{ticketID}", func(r chi.Router) {
			r.Use(authH.RequireUser)
			r.Get("/", ticketH.Get)
			r.With(httprate.LimitByIP(10, time.Minute)).Post("/transfer", ticketH.Offer)
		})
		r.Route("/transfers", func(r chi.Router) {
			r.Use(authH.RequireUser)
			r.Get("/", ticketH.Transfers)
			r.Post("/{transferID}/accept", ticketH.Accept)
			r.Post("/{transferID}/cancel", ticketH.CancelTransfer)
		})
		r.With(authH.RequireUser).Get("/promoter", promoterH.Mine)

		// Avisos do gateway de pagamento (autenticados por token, sem sessão).
		r.With(httprate.LimitByIP(300, time.Minute)).Post("/webhooks/asaas", orderH.Webhook)

		// Área do produtor.
		r.Route("/organizers", func(r chi.Router) {
			r.Use(authH.RequireUser)
			r.With(httprate.LimitByIP(5, time.Minute)).Post("/", orgH.Apply)
			r.Get("/mine", orgH.Mine)

			r.Route("/{orgID}", func(r chi.Router) {
				// Administrador do produtor: eventos, ingressos, cupons.
				r.Group(func(r chi.Router) {
					r.Use(orgH.RequireRole(organizer.RoleAdmin))
					r.With(httprate.LimitByIP(30, time.Minute)).Post("/uploads", uploadH.Upload)

					r.Post("/events", eventH.Create)
					r.Put("/events/{eventID}", eventH.Update)
					r.Post("/events/{eventID}/publish", eventH.Publish)
					r.Post("/events/{eventID}/unpublish", eventH.Unpublish)
					r.With(httprate.LimitByIP(5, time.Minute)).Post("/events/{eventID}/cancel", adminH.CancelEvent)
					r.Post("/events/{eventID}/ticket-types", eventH.CreateTicketType)

					r.Put("/ticket-types/{ticketTypeID}", eventH.UpdateTicketType)
					r.Delete("/ticket-types/{ticketTypeID}", eventH.DeleteTicketType)
					r.Post("/ticket-types/{ticketTypeID}/lots", eventH.CreateLot)

					r.Put("/lots/{lotID}", eventH.UpdateLot)
					r.Delete("/lots/{lotID}", eventH.DeleteLot)

					r.Get("/events/{eventID}/coupons", orderH.ListCoupons)
					r.Post("/events/{eventID}/coupons", orderH.CreateCoupon)
					r.Post("/coupons/{couponID}/active", orderH.SetCouponActive)

					r.Post("/events/{eventID}/promoters", promoterH.Create)
					r.Put("/promoters/{promoterID}", promoterH.Update)

					r.Get("/members", orgH.Members)
					r.Post("/members", orgH.AddMember)
					r.Put("/members/{userID}", orgH.UpdateMember)
					r.Delete("/members/{userID}", orgH.RemoveMember)
				})

				// Leitura de eventos, vendas e financeiro (administrador ou financeiro).
				r.Group(func(r chi.Router) {
					r.Use(orgH.RequireRole(organizer.RoleAdmin, organizer.RoleFinance))
					r.Get("/events", eventH.List)
					r.Get("/events/{eventID}", eventH.Get)
					r.Get("/events/{eventID}/sales", reportH.Sales)
					r.Get("/events/{eventID}/cancellation", adminH.CancelStatusHandler)
					r.Get("/events/{eventID}/orders", reportH.Orders)
					r.Get("/events/{eventID}/orders.csv", reportH.OrdersCSV)
					r.Get("/finance", reportH.Finance)
					r.Get("/promoters", promoterH.List)
				})

				// Portaria (administrador ou portaria).
				r.Group(func(r chi.Router) {
					r.Use(orgH.RequireRole(organizer.RoleAdmin, organizer.RoleDoor))
					r.Get("/door/events", ticketH.DoorEvents)
					r.With(httprate.LimitByIP(240, time.Minute)).Post("/events/{eventID}/checkin", ticketH.Checkin)
					r.With(httprate.LimitByIP(30, time.Minute)).Get("/events/{eventID}/door/manifest", ticketH.Manifest)
					r.With(httprate.LimitByIP(60, time.Minute)).Post("/events/{eventID}/door/sync", ticketH.Sync)
				})
			})
		})

		// Administração da plataforma.
		r.Route("/admin", func(r chi.Router) {
			r.Use(authH.RequireUser, auth.RequireAdmin)
			r.Get("/organizers", orgH.AdminList)
			r.Post("/organizers/{orgID}/status", orgH.AdminSetStatus)
			r.Post("/organizers/{orgID}/wallet", orgH.AdminSetWallet)
			r.Get("/events", eventH.AdminList)
			r.Post("/events/{eventID}/suspend", eventH.AdminSuspend)
			r.Post("/events/{eventID}/restore", eventH.AdminRestore)
			r.Get("/orders", adminH.Orders)
			r.Post("/orders/{orderID}/refund", adminH.Refund)
			r.Get("/refund-requests", adminH.RefundRequests)
			r.Post("/refund-requests/{requestID}/approve", adminH.ApproveRefund)
			r.Post("/refund-requests/{requestID}/reject", adminH.RejectRefund)
			r.Get("/users", adminH.Users)
			r.Get("/audit", adminH.Audit)
			r.Get("/health", adminH.Health)
			r.Post("/jobs/{jobID}/retry", adminH.RetryJob)
			r.Get("/monitor", mon.Status)
			r.Post("/monitor/run", mon.RunNow)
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
