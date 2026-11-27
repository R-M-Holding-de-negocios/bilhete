package mail

import (
	"bytes"
	"io"
	"mime"
	"mime/multipart"
	"net/mail"
	"strings"
	"testing"
)

func TestBuild(t *testing.T) {
	raw, err := Build("Ticket Foco <ingressos@ticketfoco.com>", Message{
		To:      "ana@example.com",
		Subject: "Seus ingressos: Forró & Cia",
		Text:    "Olá, Ana! Linha longa " + strings.Repeat("x", 120),
		HTML:    "<p>Olá, <b>Ana</b>!</p><img src=\"cid:qr1\">",
		Inline:  []Inline{{CID: "qr1", ContentType: "image/png", Data: []byte("\x89PNG fake")}},
	})
	if err != nil {
		t.Fatal(err)
	}
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		t.Fatal(err)
	}
	subject, err := new(mime.WordDecoder).DecodeHeader(msg.Header.Get("Subject"))
	if err != nil || subject != "Seus ingressos: Forró & Cia" {
		t.Fatalf("assunto: %q %v", subject, err)
	}
	mt, params, _ := mime.ParseMediaType(msg.Header.Get("Content-Type"))
	if mt != "multipart/related" {
		t.Fatalf("tipo: %s", mt)
	}
	mr := multipart.NewReader(msg.Body, params["boundary"])
	alt, err := mr.NextPart()
	if err != nil {
		t.Fatal(err)
	}
	amt, aparams, _ := mime.ParseMediaType(alt.Header.Get("Content-Type"))
	if amt != "multipart/alternative" {
		t.Fatalf("primeira parte: %s", amt)
	}
	ar := multipart.NewReader(alt, aparams["boundary"])
	var bodies []string
	for {
		p, err := ar.NextPart() // decodifica quoted-printable sozinho
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(p)
		bodies = append(bodies, string(b))
	}
	if len(bodies) != 2 || !strings.HasPrefix(bodies[0], "Olá, Ana!") || !strings.Contains(bodies[1], "<b>Ana</b>") {
		t.Fatalf("corpos: %q", bodies)
	}
	img, err := mr.NextPart()
	if err != nil {
		t.Fatal(err)
	}
	if img.Header.Get("Content-ID") != "<qr1>" {
		t.Fatalf("imagem: %v", img.Header)
	}
}

func TestEscape(t *testing.T) {
	if got := Escape(`<script>"x" & 'y'`); got != "&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;" {
		t.Fatal(got)
	}
}
