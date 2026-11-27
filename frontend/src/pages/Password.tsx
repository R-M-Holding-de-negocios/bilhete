import { useState, type FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { AuthCard, Field, FormError, SubmitButton } from "../components/Form";
import { api, errorMessage } from "../lib/api";

const backToLogin = (
  <Link to="/entrar" className="font-medium text-brand-600 hover:underline">
    Voltar para o login
  </Link>
);

/** Pede o link de nova senha por e-mail. */
export function ForgotPassword() {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.forgotPassword(email);
      setSent(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthCard title="Esqueci minha senha" footer={backToLogin}>
      {sent ? (
        <p role="status" className="text-sm text-zinc-700">
          Se existir uma conta com <span className="font-medium">{email}</span>, enviamos um link para criar uma nova senha.
          Ele vale por 1 hora. Confira também a caixa de spam.
        </p>
      ) : (
        <form onSubmit={onSubmit} className="space-y-4">
          <p className="text-sm text-zinc-600">Informe o e-mail da sua conta. Enviaremos um link para criar uma nova senha.</p>
          <Field label="E-mail" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <FormError message={error} />
          <SubmitButton busy={busy}>Enviar link</SubmitButton>
        </form>
      )}
    </AuthCard>
  );
}

/** Cria a nova senha a partir do link do e-mail. */
export function ResetPassword() {
  const [params] = useSearchParams();
  const token = params.get("token") ?? "";
  const navigate = useNavigate();
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (password !== confirm) {
      setError("As senhas não são iguais.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.resetPassword(token, password);
      navigate("/entrar", { replace: true, state: { notice: "Senha alterada. Entre com a nova senha." } });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (!token) {
    return (
      <AuthCard title="Link incompleto" footer={backToLogin}>
        <p className="text-sm text-zinc-700">
          Abra o link exatamente como chegou no e-mail, ou{" "}
          <Link to="/esqueci-senha" className="font-medium text-brand-600 hover:underline">
            peça um novo
          </Link>
          .
        </p>
      </AuthCard>
    );
  }

  return (
    <AuthCard title="Criar nova senha" footer={backToLogin}>
      <form onSubmit={onSubmit} className="space-y-4">
        <Field
          label="Nova senha"
          type="password"
          autoComplete="new-password"
          hint="Pelo menos 8 caracteres."
          required
          minLength={8}
          maxLength={128}
          value={password}
          onChange={(e) => setPassword(e.target.value)}
        />
        <Field
          label="Repita a nova senha"
          type="password"
          autoComplete="new-password"
          required
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
        />
        <FormError message={error} />
        <SubmitButton busy={busy}>Salvar nova senha</SubmitButton>
      </form>
    </AuthCard>
  );
}
