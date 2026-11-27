package ticket

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	qrcode "github.com/skip2/go-qrcode"

	"ticketfoco/internal/mail"
)

// JobOrderPaidEmail é a tarefa que envia os ingressos por e-mail depois do pagamento.
const JobOrderPaidEmail = "order_paid_email"

// Mailer monta e envia os e-mails ligados a ingressos.
type Mailer struct {
	pool      *pgxpool.Pool
	sender    mail.Sender
	appOrigin string
}

func NewMailer(pool *pgxpool.Pool, sender mail.Sender, appOrigin string) *Mailer {
	return &Mailer{pool: pool, sender: sender, appOrigin: appOrigin}
}

// Horário da Bahia (sem horário de verão).
var bahia = time.FixedZone("BRT", -3*60*60)

var (
	weekdays = []string{"domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"}
	months   = []string{"janeiro", "fevereiro", "março", "abril", "maio", "junho", "julho", "agosto",
		"setembro", "outubro", "novembro", "dezembro"}
)

// FormatDate escreve a data por extenso: "sábado, 12 de dezembro de 2026, às 22:00".
func FormatDate(t time.Time) string {
	t = t.In(bahia)
	return fmt.Sprintf("%s, %d de %s de %d, às %02d:%02d",
		weekdays[t.Weekday()], t.Day(), months[t.Month()-1], t.Year(), t.Hour(), t.Minute())
}

type ticketLine struct {
	code, description string
}

// SendOrderPaid envia os ingressos do pedido para o e-mail de quem comprou.
func (m *Mailer) SendOrderPaid(ctx context.Context, payload json.RawMessage) error {
	var p struct {
		OrderID string `json:"order_id"`
	}
	if err := json.Unmarshal(payload, &p); err != nil {
		return err
	}
	var name, email, title, venue, address, city string
	var startsAt time.Time
	err := m.pool.QueryRow(ctx,
		`SELECT u.name, u.email, e.title, e.venue_name, e.address, e.city, e.starts_at
		 FROM orders o JOIN users u ON u.id = o.user_id JOIN events e ON e.id = o.event_id
		 WHERE o.id = $1 AND o.status = 'paid'`, p.OrderID).Scan(&name, &email, &title, &venue, &address, &city, &startsAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil // pedido estornado antes do envio: nada a mandar
	}
	if err != nil {
		return err
	}
	rows, err := m.pool.Query(ctx,
		`SELECT t.code, i.description FROM tickets t JOIN order_items i ON i.id = t.order_item_id
		 WHERE t.order_id = $1 AND t.holder_user_id = (SELECT user_id FROM orders WHERE id = $1) AND t.status = 'valid'
		 ORDER BY i.description, t.id`, p.OrderID)
	if err != nil {
		return err
	}
	lines, err := pgx.CollectRows(rows, func(r pgx.CollectableRow) (ticketLine, error) {
		var l ticketLine
		return l, r.Scan(&l.code, &l.description)
	})
	if err != nil {
		return err
	}
	if len(lines) == 0 {
		return nil
	}
	msg, err := m.orderPaidMessage(p.OrderID, name, email, title, venue, address, city, startsAt, lines)
	if err != nil {
		return err
	}
	return m.sender.Send(ctx, msg)
}

func (m *Mailer) orderPaidMessage(orderID, name, email, title, venue, address, city string, startsAt time.Time,
	lines []ticketLine) (mail.Message, error) {
	link := m.appOrigin + "/pedidos/" + orderID
	first := name
	if f := strings.Fields(name); len(f) > 0 {
		first = f[0]
	}
	when := FormatDate(startsAt)

	var text, html strings.Builder
	fmt.Fprintf(&text, "Olá, %s!\n\nSeu pagamento foi confirmado. Aqui estão seus ingressos para %s.\n\n", first, title)
	fmt.Fprintf(&text, "Quando: %s\nOnde: %s, %s, %s\n\n", when, venue, address, city)
	fmt.Fprintf(&text, "Apresente o QR Code de cada ingresso na entrada. Você também encontra os ingressos em %s\n\n", link)

	e := mail.Escape
	fmt.Fprintf(&html, `<div style="font-family:Arial,sans-serif;max-width:560px;margin:0 auto;color:#18181b">`+
		`<p style="font-size:18px;font-weight:bold;color:#5b34f5">Ticket Foco</p>`+
		`<p>Olá, %s!</p><p>Seu pagamento foi confirmado. Aqui estão seus ingressos para <b>%s</b>.</p>`+
		`<p style="margin:16px 0;padding:12px 16px;background:#f4f4f5;border-radius:8px">`+
		`<b>Quando:</b> %s<br><b>Onde:</b> %s, %s, %s</p>`,
		e(first), e(title), e(when), e(venue), e(address), e(city))

	var inline []mail.Inline
	for i, l := range lines {
		png, err := qrcode.Encode(l.code, qrcode.Medium, 320)
		if err != nil {
			return mail.Message{}, err
		}
		cid := fmt.Sprintf("ingresso%d", i+1)
		inline = append(inline, mail.Inline{CID: cid, ContentType: "image/png", Data: png})
		fmt.Fprintf(&text, "Ingresso %d de %d — %s\nCódigo: %s\n\n", i+1, len(lines), l.description, l.code)
		fmt.Fprintf(&html, `<div style="margin:16px 0;padding:16px;border:1px solid #e4e4e7;border-radius:12px;text-align:center">`+
			`<p style="margin:0 0 8px"><b>Ingresso %d de %d</b> · %s</p>`+
			`<img src="cid:%s" width="220" height="220" alt="QR Code do ingresso">`+
			`<p style="margin:8px 0 0;font-family:monospace;font-size:12px;color:#52525b">%s</p></div>`,
			i+1, len(lines), e(l.description), cid, e(l.code))
	}
	text.WriteString("Não compartilhe estes códigos: cada um vale para uma única entrada.\nSe precisar passar um ingresso para outra pessoa, use a transferência na sua conta.\n")
	fmt.Fprintf(&html, `<p><a href="%s" style="color:#5b34f5">Ver meus ingressos no site</a></p>`+
		`<p style="font-size:13px;color:#52525b">Não compartilhe estes códigos: cada um vale para uma única entrada. `+
		`Se precisar passar um ingresso para outra pessoa, use a transferência na sua conta, que gera um código novo.</p></div>`, e(link))

	return mail.Message{
		To:      email,
		Subject: "Seus ingressos: " + title,
		Text:    text.String(),
		HTML:    html.String(),
		Inline:  inline,
	}, nil
}
