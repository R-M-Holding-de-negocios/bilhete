// Package upload recebe e serve as imagens enviadas pelos produtores.
// Por enquanto os arquivos ficam em disco; a troca por armazenamento S3 fica isolada aqui.
package upload

import (
	"crypto/rand"
	"encoding/hex"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"

	"github.com/go-chi/chi/v5"

	"meubilhete/internal/httpx"
)

const maxBytes = 5 << 20 // 5 MB

var (
	extByType = map[string]string{"image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp"}
	nameRe    = regexp.MustCompile(`^[a-f0-9]{32}\.(jpg|png|webp)$`)
)

type Handler struct {
	dir string
}

func NewHandler(dir string) (*Handler, error) {
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return nil, err
	}
	return &Handler{dir: dir}, nil
}

// Upload recebe uma imagem no campo "file" e devolve o endereço dela.
func (h *Handler) Upload(w http.ResponseWriter, r *http.Request) {
	r.Body = http.MaxBytesReader(w, r.Body, maxBytes+1<<16)
	file, _, err := r.FormFile("file")
	if err != nil {
		httpx.Invalid(w, "invalid_file", "Envie uma imagem de até 5 MB.")
		return
	}
	defer file.Close()

	data, err := io.ReadAll(io.LimitReader(file, maxBytes+1))
	if err != nil || len(data) > maxBytes {
		httpx.Invalid(w, "file_too_large", "A imagem precisa ter até 5 MB.")
		return
	}
	// O tipo é decidido pelo conteúdo do arquivo, nunca pelo nome ou pelo que o navegador declarou.
	ext, ok := extByType[http.DetectContentType(data)]
	if !ok {
		httpx.Invalid(w, "invalid_file_type", "Use uma imagem JPG, PNG ou WebP.")
		return
	}

	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		httpx.Internal(w, "nome do arquivo", err)
		return
	}
	name := hex.EncodeToString(raw) + ext
	if err := os.WriteFile(filepath.Join(h.dir, name), data, 0o644); err != nil {
		httpx.Internal(w, "gravar imagem", err)
		return
	}
	httpx.JSON(w, http.StatusCreated, map[string]string{"url": "/uploads/" + name})
}

// Serve entrega uma imagem enviada. Só aceita nomes gerados por Upload.
func (h *Handler) Serve(w http.ResponseWriter, r *http.Request) {
	name := chi.URLParam(r, "name")
	if !nameRe.MatchString(name) {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	http.ServeFile(w, r, filepath.Join(h.dir, name))
}
