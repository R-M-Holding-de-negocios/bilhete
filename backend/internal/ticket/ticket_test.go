package ticket

import (
	"testing"
	"time"
)

func TestNormalizeCode(t *testing.T) {
	for in, want := range map[string]string{
		"ABCDEF0123456789abcdef0123456789": "abcdef0123456789abcdef0123456789",
		" abcd-ef01 2345-6789 ":            "abcdef0123456789",
		"zzz<script>":                      "c",
		"":                                 "",
	} {
		if got := NormalizeCode(in); got != want {
			t.Errorf("NormalizeCode(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFormatDate(t *testing.T) {
	d := time.Date(2026, 12, 13, 1, 30, 0, 0, time.UTC) // 22:30 de sábado, 12/12, na Bahia
	if got := FormatDate(d); got != "sábado, 12 de dezembro de 2026, às 22:30" {
		t.Fatal(got)
	}
}
