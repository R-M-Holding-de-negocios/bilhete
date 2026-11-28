import { useState, type FormEvent } from "react";
import { Field, FormError, Select } from "../../components/Form";
import { LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type Member, type Role } from "../../lib/api";
import { useAuth } from "../../lib/auth";
import { ProducerNav, roleHint, roleLabel, useProducerOrg } from "./common";

const roles: Role[] = ["admin", "finance", "door"];

export function Team() {
  const orgState = useProducerOrg();
  const org = orgState.data;
  const { data, error, reload } = useLoad(async () => (org ? api.members(org.id) : null), [org?.id]);

  if (orgState.error) return <LoadError message={orgState.error} retry={orgState.reload} />;
  if (error) return <LoadError message={error} retry={reload} />;
  if (!org || !data) return <Loading />;

  return (
    <div className="page max-w-3xl">
      <ProducerNav org={org} />
      <h1 className="text-2xl font-bold tracking-tight">Equipe</h1>
      <p className="mt-1 text-sm text-zinc-600">
        Dê acesso a sócios, financeiro e portaria. A pessoa precisa ter uma conta no site.
      </p>
      <dl className="mt-4 grid gap-2 text-sm sm:grid-cols-3">
        {roles.map((r) => (
          <div key={r} className="rounded-lg bg-zinc-100 px-3 py-2">
            <dt className="font-medium">{roleLabel[r]}</dt>
            <dd className="text-zinc-600">{roleHint[r]}</dd>
          </div>
        ))}
      </dl>

      <AddMember orgId={org.id} onDone={reload} />

      <ul className="card mt-6 divide-y divide-zinc-200">
        {data.members.map((m) => (
          <MemberRow key={m.user_id} orgId={org.id} member={m} onChange={reload} />
        ))}
      </ul>
    </div>
  );
}

function AddMember({ orgId, onDone }: { orgId: string; onDone: () => void }) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<Role>("door");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.addMember(orgId, email, role);
      setEmail("");
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card mt-6 space-y-3 p-5">
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
        <Field label="E-mail da conta" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        <Select label="Papel" value={role} onChange={(e) => setRole(e.target.value as Role)}>
          {roles.map((r) => (
            <option key={r} value={r}>
              {roleLabel[r]}
            </option>
          ))}
        </Select>
        <button type="submit" disabled={busy} className="btn-primary">
          Adicionar
        </button>
      </div>
      <FormError message={error} />
    </form>
  );
}

function MemberRow({ orgId, member, onChange }: { orgId: string; member: Member; onChange: () => void }) {
  const { user } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isMe = user?.id === member.user_id;

  async function run(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <li className="px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {member.name} {isMe ? <span className="text-sm font-normal text-zinc-500">(você)</span> : null}
          </p>
          <p className="truncate text-sm text-zinc-600">{member.email}</p>
        </div>
        <div className="flex items-center gap-2">
          <select
            aria-label={`Papel de ${member.name}`}
            className="input w-auto py-1.5 text-sm max-sm:min-h-10"
            disabled={busy}
            value={member.role}
            onChange={(e) => run(() => api.updateMember(orgId, member.user_id, e.target.value as Role))}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {roleLabel[r]}
              </option>
            ))}
          </select>
          <button
            disabled={busy}
            onClick={() => {
              if (window.confirm(`Tirar ${member.name} da equipe?`)) run(() => api.removeMember(orgId, member.user_id));
            }}
            className="btn-secondary btn-sm"
          >
            Remover
          </button>
        </div>
      </div>
      {error ? (
        <div className="mt-2">
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}
