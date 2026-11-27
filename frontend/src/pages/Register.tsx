import { useState, type FormEvent } from "react";
import { Link, Navigate, useNavigate } from "react-router";
import { AuthCard, Field, FormError, SubmitButton } from "../components/Form";
import { useAuth } from "../lib/auth";

export function Register() {
  const { user, register } = useAuth();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to="/conta" replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await register(name, email, password);
      navigate("/conta", { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Algo deu errado.");
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title="Criar conta"
      footer={
        <>
          Já tem conta?{" "}
          <Link to="/entrar" className="font-medium text-brand-600 hover:underline">
            Entrar
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        <Field
          label="Nome completo"
          autoComplete="name"
          required
          minLength={2}
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="E-mail"
          type="email"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Field
          label="Senha"
          type="password"
          autoComplete="new-password"
          required
          minLength={8}
          maxLength={128}
          hint="Pelo menos 8 caracteres."
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <FormError message={error} />
        <p className="text-xs text-zinc-500">
          Ao criar a conta, você concorda com os{" "}
          <Link to="/termos" target="_blank" className="underline">
            Termos de Uso
          </Link>{" "}
          e a{" "}
          <Link to="/privacidade" target="_blank" className="underline">
            Política de Privacidade
          </Link>
          .
        </p>
        <SubmitButton busy={busy}>Criar conta</SubmitButton>
      </form>
    </AuthCard>
  );
}
