// Package brdoc valida CPF e CNPJ (incluindo o CNPJ alfanumérico).
package brdoc

import "strings"

// Normalize remove pontuação e espaços e deixa letras em maiúsculas.
func Normalize(s string) string {
	var b strings.Builder
	for _, r := range strings.ToUpper(s) {
		if (r >= '0' && r <= '9') || (r >= 'A' && r <= 'Z') {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// ValidCPF recebe o CPF já normalizado (11 dígitos).
func ValidCPF(s string) bool {
	if len(s) != 11 || !allDigits(s) || allSame(s) {
		return false
	}
	return cpfDigit(s[:9]) == s[9] && cpfDigit(s[:10]) == s[10]
}

func cpfDigit(base string) byte {
	sum := 0
	for i := 0; i < len(base); i++ {
		sum += int(base[i]-'0') * (len(base) + 1 - i)
	}
	r := sum * 10 % 11
	if r == 10 {
		r = 0
	}
	return byte('0' + r)
}

// ValidCNPJ recebe o CNPJ já normalizado (14 caracteres).
// Os 12 primeiros podem ser letras ou números; os 2 últimos são dígitos verificadores.
func ValidCNPJ(s string) bool {
	if len(s) != 14 || !allDigits(s[12:]) || allSame(s) {
		return false
	}
	return cnpjDigit(s[:12]) == s[12] && cnpjDigit(s[:13]) == s[13]
}

func cnpjDigit(base string) byte {
	sum := 0
	weight := 2
	for i := len(base) - 1; i >= 0; i-- {
		sum += int(base[i]-'0') * weight // letras valem o código ASCII menos 48
		weight++
		if weight > 9 {
			weight = 2
		}
	}
	r := sum % 11
	if r < 2 {
		return '0'
	}
	return byte('0' + 11 - r)
}

func allDigits(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return false
		}
	}
	return true
}

func allSame(s string) bool {
	for i := 1; i < len(s); i++ {
		if s[i] != s[0] {
			return false
		}
	}
	return true
}
