package payments

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// centsToJSON escreve centavos como número em reais com duas casas (1990 -> 19.90),
// sem passar por ponto flutuante.
func centsToJSON(cents int) json.Number {
	sign := ""
	if cents < 0 {
		sign, cents = "-", -cents
	}
	return json.Number(fmt.Sprintf("%s%d.%02d", sign, cents/100, cents%100))
}

// jsonToCents lê um valor em reais vindo do gateway (19.9, 19.90, 20) como centavos.
func jsonToCents(n json.Number) (int, error) {
	s := strings.TrimSpace(n.String())
	if s == "" {
		return 0, nil
	}
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	whole, frac, _ := strings.Cut(s, ".")
	if len(frac) > 2 {
		// Mais de duas casas: arredonda pela terceira.
		up := frac[2] >= '5'
		frac = frac[:2]
		c, err := jsonToCents(json.Number(whole + "." + frac))
		if err != nil {
			return 0, err
		}
		if up {
			c++
		}
		if neg {
			c = -c
		}
		return c, nil
	}
	for len(frac) < 2 {
		frac += "0"
	}
	w, err := strconv.Atoi(whole)
	if err != nil {
		return 0, fmt.Errorf("valor inválido %q", n)
	}
	f, err := strconv.Atoi(frac)
	if err != nil {
		return 0, fmt.Errorf("valor inválido %q", n)
	}
	c := w*100 + f
	if neg {
		c = -c
	}
	return c, nil
}
