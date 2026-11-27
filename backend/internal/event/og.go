package event

import (
	"errors"
	"fmt"
	"html"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// OpenGraph devolve uma página mínima com as etiquetas de prévia (título, data, local, capa) de um evento publicado.
// O Caddy manda para cá só os robôs de prévia de link (WhatsApp, Instagram, Facebook...), que não rodam JavaScript.
// Pessoas continuam recebendo o site normal.
func OpenGraph(pool *pgxpool.Pool, appOrigin string) http.HandlerFunc {
	brt := time.FixedZone("BRT", -3*3600)
	months := []string{"jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"}
	return func(w http.ResponseWriter, r *http.Request) {
		slug := chi.URLParam(r, "slug")
		var title, desc, venue, city, cover string
		var starts time.Time
		err := pool.QueryRow(r.Context(),
			`SELECT title, description, venue_name, city, cover_image, starts_at FROM events
			 WHERE slug = $1 AND status = 'published'`, slug).Scan(&title, &desc, &venue, &city, &cover, &starts)
		pageURL := appOrigin + "/e/" + slug
		if errors.Is(err, pgx.ErrNoRows) {
			title, desc, pageURL = "Ticket Foco", "Ingressos para eventos em Feira de Santana.", appOrigin
		} else if err != nil {
			http.Error(w, "erro", http.StatusInternalServerError)
			return
		} else {
			t := starts.In(brt)
			when := fmt.Sprintf("%d %s, %02dh%02d", t.Day(), months[t.Month()-1], t.Hour(), t.Minute())
			summary := strings.Join(strings.Fields(desc), " ")
			if r := []rune(summary); len(r) > 160 {
				summary = string(r[:157]) + "…"
			}
			desc = when + " · " + venue + ", " + city
			if summary != "" {
				desc += ". " + summary
			}
		}
		if cover != "" && strings.HasPrefix(cover, "/") {
			cover = appOrigin + cover
		}
		e := html.EscapeString
		var b strings.Builder
		fmt.Fprintf(&b, `<!doctype html><html lang="pt-BR"><head><meta charset="utf-8"><title>%s</title>`, e(title))
		fmt.Fprintf(&b, `<meta name="description" content="%s">`, e(desc))
		fmt.Fprintf(&b, `<meta property="og:type" content="website"><meta property="og:site_name" content="Ticket Foco">`)
		fmt.Fprintf(&b, `<meta property="og:title" content="%s"><meta property="og:description" content="%s">`, e(title), e(desc))
		fmt.Fprintf(&b, `<meta property="og:url" content="%s"><meta property="og:locale" content="pt_BR">`, e(pageURL))
		if cover != "" {
			fmt.Fprintf(&b, `<meta property="og:image" content="%s"><meta name="twitter:card" content="summary_large_image">`, e(cover))
		}
		fmt.Fprintf(&b, `<link rel="canonical" href="%s"></head><body><h1>%s</h1><p>%s</p><p><a href="%s">Ver ingressos</a></p></body></html>`,
			e(pageURL), e(title), e(desc), e(pageURL))
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Cache-Control", "public, max-age=300")
		_, _ = w.Write([]byte(b.String()))
	}
}
