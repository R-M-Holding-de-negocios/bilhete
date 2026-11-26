package auth

import "testing"

func TestHashAndVerify(t *testing.T) {
	hash, err := HashPassword("senha-correta-123")
	if err != nil {
		t.Fatal(err)
	}

	ok, err := VerifyPassword("senha-correta-123", hash)
	if err != nil || !ok {
		t.Fatalf("senha correta deveria passar: ok=%v err=%v", ok, err)
	}

	ok, err = VerifyPassword("senha-errada", hash)
	if err != nil || ok {
		t.Fatalf("senha errada deveria falhar: ok=%v err=%v", ok, err)
	}
}

func TestHashIsSalted(t *testing.T) {
	a, _ := HashPassword("mesma-senha")
	b, _ := HashPassword("mesma-senha")
	if a == b {
		t.Fatal("dois hashes da mesma senha não podem ser iguais")
	}
}

func TestVerifyRejectsGarbage(t *testing.T) {
	if _, err := VerifyPassword("x", "não-é-um-hash"); err == nil {
		t.Fatal("hash inválido deveria dar erro")
	}
}
