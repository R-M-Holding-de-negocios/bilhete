package order

import "testing"

func TestDiscount(t *testing.T) {
	cases := []struct {
		kind            string
		value, subtotal int
		want            int
	}{
		{"percent", 10, 10000, 1000},
		{"percent", 100, 5000, 5000},
		{"percent", 15, 999, 149}, // arredonda para baixo, a favor do produtor
		{"fixed", 2000, 10000, 2000},
		{"fixed", 9000, 5000, 5000}, // desconto nunca passa do subtotal
	}
	for _, c := range cases {
		if got := discount(c.kind, c.value, c.subtotal); got != c.want {
			t.Errorf("discount(%s, %d, %d) = %d, want %d", c.kind, c.value, c.subtotal, got, c.want)
		}
	}
}

func TestFee(t *testing.T) {
	cases := []struct{ base, bps, want int }{
		{10000, 1000, 1000}, // 10% de R$ 100,00
		{5000, 1000, 500},
		{0, 1000, 0},     // ingresso gratuito não paga taxa
		{999, 1000, 100}, // R$ 9,99 -> 99,9 centavos -> R$ 1,00
		{994, 1000, 99},
		{10000, 0, 0},
	}
	for _, c := range cases {
		if got := fee(c.base, c.bps); got != c.want {
			t.Errorf("fee(%d, %d) = %d, want %d", c.base, c.bps, got, c.want)
		}
	}
}
