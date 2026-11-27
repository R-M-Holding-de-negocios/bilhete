import { useState, type FormEvent } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router";
import { AuthCard, Field, FormError, SubmitButton } from "../components/Form";
import { useAuth } from "../lib/auth";

export function Login() {
  const { user, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const state = location.state as { from?: string; notice?: string } | null;
  const backTo = state?.from ?? "/conta";

  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (user) return <Navigate to={backTo} replace />;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await login(email, password);
      navigate(backTo, { replace: true });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Algo deu errado.");
      setBusy(false);
    }
  }

  return (
    <AuthCard
      title="Entrar"
      footer={
        <>
          Ainda não tem conta?{" "}
          <Link to="/cadastro" className="font-medium text-brand-600 hover:underline">
            Criar conta
          </Link>
        </>
      }
    >
      <form onSubmit={onSubmit} className="space-y-4">
        {state?.notice ? (
          <p role="status" className="rounded-lg bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {state.notice}
          </p>
        ) : null}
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
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <FormError message={error} />
        <SubmitButton busy={busy}>Entrar</SubmitButton>
        <p className="text-center text-sm">
          <Link to="/esqueci-senha" className="font-medium text-brand-600 hover:underline">
            Esqueci minha senha
          </Link>
        </p>
      </form>
    </AuthCard>
  );
}
