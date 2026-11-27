import { useState, type FormEvent } from "react";
import { Field, FormError, Select } from "../../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type EventItem, type Organizer, type Promoter } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { ProducerNav, useProducerOrg } from "./common";
import { reais } from "./EventSales";

const pct = (bps: number) => `${(bps / 100).toLocaleString("pt-BR", { maximumFractionDigits: 2 })}%`;

/** "10" ou "7,5" (porcentagem) -> centésimos de por cento. */
function parsePercent(text: string): number | null {
  const n = Number(text.trim().replace(",", "."));
  if (!Number.isFinite(n) || n < 0 || n > 100) return null;
  return Math.round(n * 100);
}

export function Promoters() {
  const orgState = useProducerOrg();
  const org = orgState.data;
  const { data, error, reload } = useLoad(
    async () => (org ? { promoters: (await api.promoters(org.id)).promoters, events: (await api.events(org.id)).events } : null),
    [org?.id],
  );

  if (orgState.error) return <LoadError message={orgState.error} retry={orgState.reload} />;
  if (error) return <LoadError message={error} retry={reload} />;
  if (!org || !data) return <Loading />;

  const byEvent = new Map<string, Promoter[]>();
  for (const p of data.promoters) byEvent.set(p.event_id, [...(byEvent.get(p.event_id) ?? []), p]);

  return (
    <div className="page">
      <ProducerNav org={org} />
      <h1 className="text-2xl font-bold tracking-tight">Promoters</h1>
      <p className="mt-1 max-w-2xl text-sm text-zinc-600">
        Cada promoter ganha um link do evento. As vendas por esse link aparecem aqui e no painel dele, com a comissão
        calculada. A comissão fica pendente até 7 dias depois do evento e o pagamento ao promoter é feito por você.
      </p>

      {data.events.length === 0 ? (
        <div className="mt-6">
          <Empty title="Crie um evento primeiro" />
        </div>
      ) : (
        <NewPromoter org={org} events={data.events} onDone={reload} />
      )}

      <div className="mt-8 space-y-8">
        {data.events
          .filter((e) => byEvent.has(e.id))
          .map((e) => (
            <section key={e.id}>
              <h2 className="font-semibold">{e.title}</h2>
              <p className="text-sm text-zinc-600">{formatDateTime(e.starts_at)}</p>
              <ul className="card mt-3 divide-y divide-zinc-200">
                {byEvent.get(e.id)!.map((p) => (
                  <PromoterRow key={p.id} orgId={org.id} promoter={p} onChange={reload} />
                ))}
              </ul>
            </section>
          ))}
      </div>
    </div>
  );
}

function NewPromoter({ org, events, onDone }: { org: Organizer; events: EventItem[]; onDone: () => void }) {
  const [form, setForm] = useState({ event_id: events[0]?.id ?? "", name: "", email: "", code: "", commission: "10" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: e.target.value }));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    const bps = parsePercent(form.commission);
    if (bps === null) {
      setError("Informe a comissão em porcentagem, de 0 a 100.");
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await api.createPromoter(org.id, form.event_id, { name: form.name, email: form.email, code: form.code, commission_bps: bps });
      setForm((f) => ({ ...f, name: "", email: "", code: "" }));
      onDone();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-5">
      <h2 className="font-semibold">Novo promoter</h2>
      <Select label="Evento" value={form.event_id} onChange={set("event_id")}>
        {events.map((e) => (
          <option key={e.id} value={e.id}>
            {e.title}
          </option>
        ))}
      </Select>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Nome" required maxLength={80} value={form.name} onChange={set("name")} />
        <Field
          label="E-mail"
          type="email"
          required
          hint="O promoter entra com este e-mail para ver o painel."
          value={form.email}
          onChange={set("email")}
        />
        <Field
          label="Código do link (opcional)"
          hint="Ex.: joao. Se ficar vazio, usamos o nome."
          maxLength={30}
          value={form.code}
          onChange={set("code")}
        />
        <Field label="Comissão (%)" inputMode="decimal" required value={form.commission} onChange={set("commission")} />
      </div>
      <FormError message={error} />
      <button type="submit" disabled={busy} className="btn-primary">
        Cadastrar promoter
      </button>
    </form>
  );
}

function PromoterRow({ orgId, promoter: p, onChange }: { orgId: string; promoter: Promoter; onChange: () => void }) {
  const [editing, setEditing] = useState(false);
  const [commission, setCommission] = useState(String(p.commission_bps / 100).replace(".", ","));
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);

  async function save(changes: { commission_bps?: number; active?: boolean }) {
    setError(null);
    setBusy(true);
    try {
      await api.updatePromoter(orgId, p.id, {
        name: p.name,
        email: p.email,
        code: p.code,
        commission_bps: changes.commission_bps ?? p.commission_bps,
        active: changes.active ?? p.active,
      });
      setEditing(false);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(p.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* sem permissão para copiar */
    }
  }

  return (
    <li className="px-5 py-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {p.name} {p.active ? null : <Badge tone="gray">Link desativado</Badge>}
          </p>
          <p className="text-zinc-600">{p.email}</p>
          <p className="mt-1 font-mono text-xs break-all text-zinc-500">{p.link}</p>
        </div>
        <div className="text-right">
          <p>
            {p.stats.tickets} ingressos · {reais(p.stats.sales_cents)}
          </p>
          <p className="text-zinc-600">
            Comissão {pct(p.commission_bps)}: {reais(p.stats.pending_cents + p.stats.released_cents)}
          </p>
          <p className="text-xs text-zinc-500">
            {reais(p.stats.pending_cents)} pendente · {reais(p.stats.released_cents)} liberada
          </p>
        </div>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button onClick={copy} className="btn-secondary btn-sm">
          {copied ? "Link copiado" : "Copiar link"}
        </button>
        {editing ? (
          <>
            <input
              aria-label="Comissão em porcentagem"
              className="input w-24 py-1.5"
              value={commission}
              onChange={(e) => setCommission(e.target.value)}
            />
            <button
              disabled={busy}
              onClick={() => {
                const bps = parsePercent(commission);
                if (bps === null) setError("Informe a comissão de 0 a 100.");
                else save({ commission_bps: bps });
              }}
              className="btn-primary btn-sm"
            >
              Salvar
            </button>
            <button onClick={() => setEditing(false)} className="btn-secondary btn-sm">
              Cancelar
            </button>
          </>
        ) : (
          <button onClick={() => setEditing(true)} className="btn-secondary btn-sm">
            Mudar comissão
          </button>
        )}
        <button disabled={busy} onClick={() => save({ active: !p.active })} className="btn-secondary btn-sm">
          {p.active ? "Desativar link" : "Reativar link"}
        </button>
      </div>
      {editing ? <p className="mt-2 text-xs text-zinc-500">A nova comissão vale para as próximas vendas.</p> : null}
      {error ? (
        <div className="mt-2">
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}
