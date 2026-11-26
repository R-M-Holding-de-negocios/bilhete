package event

import "testing"

func TestSlugify(t *testing.T) {
	cases := map[string]string{
		"Festa de São João 2027!":   "festa-de-sao-joao-2027",
		"  Réveillon   na  Praia  ": "reveillon-na-praia",
		"Açaí & Música":             "acai-musica",
		"!!!":                       "",
	}
	for in, want := range cases {
		if got := Slugify(in); got != want {
			t.Errorf("Slugify(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestNewSlugIsUnique(t *testing.T) {
	a, _ := newSlug("Mesmo título")
	b, _ := newSlug("Mesmo título")
	if a == b {
		t.Fatal("dois slugs do mesmo título não podem ser iguais")
	}
}
