// Package mail monta e envia e-mails por SMTP (qualquer provedor: Brevo, SES, Resend...).
// Sem servidor configurado, os e-mails só aparecem no log.
package mail

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/tls"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"log/slog"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strings"
	"time"
)

// Inline é uma imagem embutida no corpo HTML, referenciada por cid:<CID>.
type Inline struct {
	CID         string
	ContentType string
	Data        []byte
}

type Message struct {
	To      string
	Subject string
	Text    string
	HTML    string
	Inline  []Inline
}

type Sender interface {
	Send(ctx context.Context, m Message) error
}

// ---------- SMTP ----------

type SMTP struct {
	Host     string
	Port     int
	User     string
	Password string
	From     string // ex.: "Ticket Foco <ingressos@ticketfoco.com>"
}

func (s SMTP) Send(ctx context.Context, m Message) error {
	from, err := mail.ParseAddress(s.From)
	if err != nil {
		return fmt.Errorf("MAIL_FROM inválido: %w", err)
	}
	if _, err := mail.ParseAddress(m.To); err != nil {
		return fmt.Errorf("destinatário inválido: %w", err)
	}
	raw, err := Build(s.From, m)
	if err != nil {
		return err
	}

	addr := net.JoinHostPort(s.Host, fmt.Sprint(s.Port))
	dialer := &net.Dialer{Timeout: 15 * time.Second}
	var conn net.Conn
	if s.Port == 465 { // TLS direto
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, &tls.Config{ServerName: s.Host})
	} else {
		conn, err = dialer.DialContext(ctx, "tcp", addr)
	}
	if err != nil {
		return err
	}
	if dl, ok := ctx.Deadline(); ok {
		_ = conn.SetDeadline(dl)
	}
	c, err := smtp.NewClient(conn, s.Host)
	if err != nil {
		conn.Close()
		return err
	}
	defer c.Close()
	if ok, _ := c.Extension("STARTTLS"); ok && s.Port != 465 {
		if err := c.StartTLS(&tls.Config{ServerName: s.Host}); err != nil {
			return err
		}
	}
	if s.User != "" {
		if err := c.Auth(smtp.PlainAuth("", s.User, s.Password, s.Host)); err != nil {
			return err
		}
	}
	if err := c.Mail(from.Address); err != nil {
		return err
	}
	if err := c.Rcpt(m.To); err != nil {
		return err
	}
	wc, err := c.Data()
	if err != nil {
		return err
	}
	if _, err := wc.Write(raw); err != nil {
		return err
	}
	if err := wc.Close(); err != nil {
		return err
	}
	return c.Quit()
}

// ---------- Log (sem SMTP configurado) ----------

type Log struct{}

func (Log) Send(_ context.Context, m Message) error {
	slog.Info("e-mail (SMTP não configurado, só no log)", "para", m.To, "assunto", m.Subject, "texto", m.Text)
	return nil
}

// ---------- Montagem MIME ----------

// Build monta a mensagem completa: texto + HTML, com imagens embutidas quando houver.
func Build(from string, m Message) ([]byte, error) {
	var buf bytes.Buffer
	h := func(k, v string) { fmt.Fprintf(&buf, "%s: %s\r\n", k, v) }
	h("From", from)
	h("To", m.To)
	h("Subject", mime.QEncoding.Encode("utf-8", m.Subject))
	h("Date", time.Now().Format(time.RFC1123Z))
	h("Message-ID", "<"+randomID()+"@ticketfoco>")
	h("MIME-Version", "1.0")

	related := multipart.NewWriter(&buf)
	h("Content-Type", `multipart/related; boundary="`+related.Boundary()+`"`)
	buf.WriteString("\r\n")

	altHeader := textproto.MIMEHeader{}
	alt := multipart.NewWriter(nil) // só para gerar o boundary
	altHeader.Set("Content-Type", `multipart/alternative; boundary="`+alt.Boundary()+`"`)
	altPart, err := related.CreatePart(altHeader)
	if err != nil {
		return nil, err
	}
	alt = multipart.NewWriter(altPart)
	if err := alt.SetBoundary(boundaryOf(altHeader)); err != nil {
		return nil, err
	}
	for _, p := range []struct{ ctype, body string }{{"text/plain", m.Text}, {"text/html", m.HTML}} {
		if p.body == "" {
			continue
		}
		w, err := alt.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {p.ctype + "; charset=utf-8"},
			"Content-Transfer-Encoding": {"quoted-printable"},
		})
		if err != nil {
			return nil, err
		}
		qp := quotedprintable.NewWriter(w)
		if _, err := qp.Write([]byte(p.body)); err != nil {
			return nil, err
		}
		qp.Close()
	}
	alt.Close()

	for _, in := range m.Inline {
		w, err := related.CreatePart(textproto.MIMEHeader{
			"Content-Type":              {in.ContentType},
			"Content-Transfer-Encoding": {"base64"},
			"Content-ID":                {"<" + in.CID + ">"},
			"Content-Disposition":       {`inline; filename="` + in.CID + `.png"`},
		})
		if err != nil {
			return nil, err
		}
		enc := base64.StdEncoding.EncodeToString(in.Data)
		for len(enc) > 76 {
			fmt.Fprintf(w, "%s\r\n", enc[:76])
			enc = enc[76:]
		}
		fmt.Fprintf(w, "%s\r\n", enc)
	}
	related.Close()
	return buf.Bytes(), nil
}

func boundaryOf(h textproto.MIMEHeader) string {
	_, params, _ := mime.ParseMediaType(h.Get("Content-Type"))
	return params["boundary"]
}

func randomID() string {
	b := make([]byte, 12)
	_, _ = rand.Read(b)
	return hex.EncodeToString(b)
}

// Escape protege texto do usuário (nome do evento etc.) dentro do HTML do e-mail.
func Escape(s string) string {
	return strings.NewReplacer("&", "&amp;", "<", "&lt;", ">", "&gt;", `"`, "&quot;", "'", "&#39;").Replace(s)
}
