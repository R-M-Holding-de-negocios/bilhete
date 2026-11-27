import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Field, FormError } from "../components/Form";
import { api, errorMessage } from "../lib/api";
import { useAuth } from "../lib/auth";
import { site } from "../lib/site";

/** Meus dados: troca de senha, cópia dos dados pessoais (LGPD) e como pedir correção ou exclusão. */
export function AccountData() {
  const { user } = useAuth();
  if (!user) return null;
  return (
    <div className="page max-w-2xl">
      <Link to="/conta" className="text-sm font-medium text-brand-600 hover:underline">
        ← Minha conta
      </Link>
      <h1 className="mt-3 text-2xl font-bold tracking-tight">Meus dados</h1>
      <p className="mt-1 text-zinc-600">
        {user.name} · {user.email}
      </p>
      <ChangePassword />
      <section className="card mt-6 p-5">
        <h2 className="font-semibold">Cópia dos seus dados</h2>
        <p className="mt-2 text-sm text-zinc-600">
          Baixe um arquivo com os dados pessoais que guardamos sobre você: conta, pedidos, pagamentos, ingressos,
          transferências e acessos.
        </p>
        <a href={api.myDataUrl} download className="btn-secondary mt-3 inline-flex">
          Baixar meus dados
        </a>
      </section>
      <section className="card mt-6 p-5">
        <h2 className="font-semibold">Corrigir ou excluir dados</h2>
        <p className="mt-2 text-sm text-zinc-600">
          Para corrigir dados ou excluir sua conta, escreva para{" "}
          <a href={`mailto:${site.contactEmail}`} className="font-medium text-brand-600 hover:underline">
            {site.contactEmail}
          </a>{" "}
          a partir do e-mail da conta. Dados de compras podem ser mantidos pelo prazo exigido em lei. Veja a{" "}
          <Link to="/privacidade" className="font-medium text-brand-600 hover:underline">
            Política de Privacidade
          </Link>
          .
        </p>
      </section>
    </div>
  );
}

function ChangePassword() {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(false);
    setBusy(true);
    try {
      await api.changePassword(current, next);
      setCurrent("");
      setNext("");
      setDone(true);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-5">
      <h2 className="font-semibold">Trocar senha</h2>
      <Field
        label="Senha atual"
        type="password"
        autoComplete="current-password"
        required
        value={current}
        onChange={(e) => setCurrent(e.target.value)}
      />
      <Field
        label="Nova senha"
        type="password"
        autoComplete="new-password"
        hint="Pelo menos 8 caracteres. Os outros aparelhos conectados serão desconectados."
        required
        minLength={8}
        maxLength={128}
        value={next}
        onChange={(e) => setNext(e.target.value)}
      />
      <FormError message={error} />
      <div className="flex items-center gap-3">
        <button type="submit" disabled={busy} className="btn-primary">
          Trocar senha
        </button>
        {done ? (
          <span role="status" className="text-sm text-emerald-700">
            Senha alterada
          </span>
        ) : null}
      </div>
    </form>
  );
}
