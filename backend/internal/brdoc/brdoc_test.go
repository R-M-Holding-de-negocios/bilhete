package brdoc

import "testing"

func TestCPF(t *testing.T) {
	cases := map[string]bool{
		"529.982.247-25": true,
		"529.982.247-26": false,
		"111.111.111-11": false,
		"123":            false,
	}
	for in, want := range cases {
		if got := ValidCPF(Normalize(in)); got != want {
			t.Errorf("CPF %q: got %v, want %v", in, got, want)
		}
	}
}

func TestCNPJ(t *testing.T) {
	cases := map[string]bool{
		"11.222.333/0001-81": true,
		"11.222.333/0001-82": false,
		"12.ABC.345/01DE-35": true, // exemplo alfanumérico da Receita Federal
		"12.abc.345/01de-35": true,
		"12.ABC.345/01DE-36": false,
		"00.000.000/0000-00": false,
	}
	for in, want := range cases {
		if got := ValidCNPJ(Normalize(in)); got != want {
			t.Errorf("CNPJ %q: got %v, want %v", in, got, want)
		}
	}
}
