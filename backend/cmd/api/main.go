package main

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"ticketfoco/internal/auth"
	"ticketfoco/internal/config"
	"ticketfoco/internal/db"
	"ticketfoco/internal/server"
)

func main() {
	if err := run(); err != nil {
		slog.Error("encerrando com erro", "err", err)
		os.Exit(1)
	}
}

func run() error {
	cfg, err := config.Load()
	if err != nil {
		return err
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	pool, err := db.Connect(ctx, cfg.DatabaseURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	if err := db.Migrate(cfg.DatabaseURL); err != nil {
		return err
	}

	// Comandos de manutenção: `api make-admin email` e `api remove-admin email`.
	if len(os.Args) == 3 && (os.Args[1] == "make-admin" || os.Args[1] == "remove-admin") {
		admin := os.Args[1] == "make-admin"
		if err := auth.NewStore(pool).SetPlatformAdmin(ctx, os.Args[2], admin); err != nil {
			return fmt.Errorf("%s %s: %w", os.Args[1], os.Args[2], err)
		}
		slog.Info("acesso de administrador atualizado", "email", os.Args[2], "admin", admin)
		return nil
	}

	handler, err := server.New(ctx, cfg, pool)
	if err != nil {
		return err
	}

	// Limpeza periódica de sessões vencidas.
	go func() {
		store := auth.NewStore(pool)
		ticker := time.NewTicker(time.Hour)
		defer ticker.Stop()
		for {
			if err := store.DeleteExpiredSessions(ctx); err != nil && ctx.Err() == nil {
				slog.Error("limpeza de sessões", "err", err)
			}
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
			}
		}
	}()

	srv := &http.Server{
		Addr:              cfg.HTTPAddr,
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
	}

	errCh := make(chan error, 1)
	go func() {
		slog.Info("API no ar", "addr", cfg.HTTPAddr, "env", cfg.Env)
		errCh <- srv.ListenAndServe()
	}()

	select {
	case err := <-errCh:
		if !errors.Is(err, http.ErrServerClosed) {
			return err
		}
		return nil
	case <-ctx.Done():
		slog.Info("desligando")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		return srv.Shutdown(shutdownCtx)
	}
}
