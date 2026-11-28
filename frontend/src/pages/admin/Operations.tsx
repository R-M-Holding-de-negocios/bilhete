import { useState, type FormEvent } from "react";
import { FormError } from "../../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type AdminOrder } from "../../lib/api";
import { formatShortDateTime, money } from "../../lib/format";
import { orderStatusBadge } from "../OrderPage";
import { MonitorChecks } from "./MonitorChecks";

const inputClass = "input max-w-xs";

function SearchBar({ placeholder, onSearch }: { placeholder: string; onSearch: (q: string) => void }) {
  const [q, setQ] = useState("");
  return (
    <form
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSearch(q.trim());
      }}
      className="flex gap-2"
    >
      <input aria-label="Buscar" className={inputClass} placeholder={placeholder} value={q} onChange={(e) => setQ(e.target.value)} />
      <button type="submit" className="btn-secondary">
        Buscar
      </button>
    </form>
  );
}

// ---------- Pedidos ----------

const orderFilters = [
  { value: "", label: "Todos" },
  { value: "needs_refund", label: "A estornar" },
  { value: "paid", label: "Pagos" },
  { value: "pending", label: "Pendentes" },
  { value: "refunded", label: "Estornados" },
];

export function AdminOrders() {
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const { data, error, reload } = useLoad(() => api.adminOrders(status, q), [status, q]);

  return (
    <div className="mt-6">
      {data && data.needs_refund > 0 ? (
        <p role="alert" className="mb-4 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          {data.needs_refund} pedido(s) pagos depois que a reserva expirou e sem ingresso disponível. Estorne-os.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {orderFilters.map((f) => (
            <button
              key={f.value}
              onClick={() => setStatus(f.value)}
              className={`cursor-pointer rounded-lg px-3 py-2 text-sm font-medium ${
                status === f.value ? "bg-brand-600 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        <SearchBar placeholder="E-mail, nome, evento ou nº do pedido" onSearch={setQ} />
      </div>
      <div className="mt-4">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.orders.length === 0 ? (
          <Empty title="Nenhum pedido encontrado" />
        ) : (
          <ul className="card divide-y divide-zinc-200">
            {data.orders.map((o) => (
              <OrderRow key={o.id} order={o} onChange={reload} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function OrderRow({ order: o, onChange }: { order: AdminOrder; onChange: () => void }) {
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const badge = orderStatusBadge[o.status];
  const refundable = o.status === "paid" || o.status === "needs_refund";

  async function refund() {
    setError(null);
    setBusy(true);
    try {
      await api.adminRefund(o.id, reason);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <li className="px-5 py-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {o.event_title} <span className="font-normal text-zinc-500">· {o.organizer}</span>
          </p>
          <p className="text-zinc-600">
            {o.buyer_name} · {o.buyer_email}
          </p>
          <p className="font-mono text-xs text-zinc-500">
            {o.id} · {formatShortDateTime(o.created_at)}
            {o.payment_method ? ` · ${o.payment_method === "pix" ? "Pix" : "Cartão"} (${o.payment_provider}, ${o.payment_status})` : ""}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <span className="tabular-nums">{money(o.total_cents)}</span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
      </div>
      {refundable ? (
        asking ? (
          <div className="mt-3 space-y-2">
            <input
              aria-label="Motivo do estorno"
              className="input"
              placeholder="Motivo do estorno (fica registrado)"
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
            <div className="flex gap-2">
              <button disabled={busy || reason.trim().length < 5} onClick={refund} className="btn-danger btn-sm">
                {busy ? "Estornando…" : `Estornar ${money(o.total_cents)}`}
              </button>
              <button onClick={() => setAsking(false)} className="btn-secondary btn-sm">
                Cancelar
              </button>
            </div>
            <p className="text-xs text-zinc-500">
              O valor volta para o comprador pelo meio de pagamento e os ingressos deixam de valer.
            </p>
          </div>
        ) : (
          <button onClick={() => setAsking(true)} className="btn-secondary btn-sm mt-3">
            Estornar
          </button>
        )
      ) : null}
      {error ? (
        <div className="mt-2">
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}

// ---------- Pessoas ----------

export function AdminUsers() {
  const [q, setQ] = useState("");
  const { data, error, reload } = useLoad(() => api.adminUsers(q), [q]);
  return (
    <div className="mt-6">
      <SearchBar placeholder="Nome ou e-mail" onSearch={setQ} />
      <div className="mt-4">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.users.length === 0 ? (
          <Empty title="Ninguém encontrado" />
        ) : (
          <ul className="card divide-y divide-zinc-200">
            {data.users.map((u) => (
              <li key={u.id} className="flex flex-wrap items-start justify-between gap-3 px-5 py-3 text-sm">
                <div className="min-w-0">
                  <p className="font-medium">
                    {u.name} {u.is_platform_admin ? <Badge tone="green">Admin</Badge> : null}
                  </p>
                  <p className="text-zinc-600">{u.email}</p>
                  {u.roles.length > 0 ? <p className="text-xs text-zinc-500">{u.roles.join(" · ")}</p> : null}
                </div>
                <div className="text-right text-zinc-600">
                  <p>{u.paid_orders} pedido(s) pago(s)</p>
                  <p className="text-xs">desde {formatShortDateTime(u.created_at)}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- Auditoria ----------

export function AdminAudit() {
  const [action, setAction] = useState("");
  const [q, setQ] = useState("");
  const { data, error, reload } = useLoad(() => api.adminAudit(action, q), [action, q]);
  return (
    <div className="mt-6">
      <div className="flex flex-wrap gap-3">
        <select aria-label="Tipo de ação" className="input max-w-xs" value={action} onChange={(e) => setAction(e.target.value)}>
          <option value="">Todas as ações</option>
          <option value="admin.">Administração</option>
          <option value="auth.">Login e senha</option>
          <option value="order.">Pedidos</option>
          <option value="ticket.">Ingressos e portaria</option>
          <option value="organizer.">Produtores</option>
          <option value="event.">Eventos</option>
        </select>
        <SearchBar placeholder="E-mail ou id" onSearch={setQ} />
      </div>
      <div className="mt-4">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.entries.length === 0 ? (
          <Empty title="Nada registrado com esse filtro" />
        ) : (
          <ul className="card divide-y divide-zinc-200 font-mono text-xs">
            {data.entries.map((a) => (
              <li key={a.id} className="px-4 py-2">
                <span className="text-zinc-500">{formatShortDateTime(a.created_at)}</span>{" "}
                <span className="font-semibold text-zinc-900">{a.action}</span> {a.user_email || "sistema"}{" "}
                <span className="text-zinc-500">
                  {a.entity}:{a.entity_id} {a.ip}
                </span>
                {Object.keys(a.metadata ?? {}).length > 0 ? (
                  <span className="block break-all text-zinc-600">{JSON.stringify(a.metadata)}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

// ---------- Operação ----------

export function AdminHealthView() {
  const { data, error, reload } = useLoad(() => api.adminHealth(), []);
  const [retryError, setRetryError] = useState<string | null>(null);
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;

  async function retry(id: number) {
    setRetryError(null);
    try {
      await api.adminRetryJob(id);
      reload();
    } catch (err) {
      setRetryError(errorMessage(err));
    }
  }

  return (
    <div className="mt-6 space-y-8">
      <MonitorChecks />
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="card p-4">
          <p className="text-sm text-zinc-600">Meio de pagamento</p>
          <p className="text-lg font-semibold">{data.gateway === "fake" ? "Simulado (teste)" : data.gateway}</p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-zinc-600">Avisos de pagamento não processados</p>
          <p className="text-lg font-semibold">{data.unprocessed_webhooks}</p>
        </div>
        <div className="card p-4">
          <p className="text-sm text-zinc-600">Tarefas na fila (e-mails)</p>
          <p className="text-lg font-semibold">{data.queued_jobs}</p>
        </div>
      </div>

      <section>
        <h2 className="font-semibold">Tarefas com falha</h2>
        <FormError message={retryError} />
        {data.jobs.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Nenhuma.</p>
        ) : (
          <ul className="card mt-3 divide-y divide-zinc-200 text-sm">
            {data.jobs.map((j) => (
              <li key={j.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                <div className="min-w-0">
                  <p className="font-medium">
                    {j.kind} · {j.attempts} tentativa(s) {j.failed ? <Badge tone="red">Desistida</Badge> : <Badge tone="amber">Tentando</Badge>}
                  </p>
                  <p className="font-mono text-xs break-all text-zinc-600">{j.last_error}</p>
                </div>
                {j.failed ? (
                  <button onClick={() => retry(j.id)} className="btn-secondary btn-sm">
                    Tentar de novo
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section>
        <h2 className="font-semibold">Avisos de pagamento recentes</h2>
        {data.webhooks.length === 0 ? (
          <p className="mt-2 text-sm text-zinc-600">Nenhum ainda.</p>
        ) : (
          <ul className="card mt-3 divide-y divide-zinc-200 font-mono text-xs">
            {data.webhooks.map((w) => (
              <li key={w.id} className="px-4 py-2">
                <span className="text-zinc-500">{formatShortDateTime(w.received_at)}</span>{" "}
                <span className="font-semibold">{w.event_type}</span> {w.event_id}{" "}
                {w.processed_at ? <span className="text-emerald-700">ok</span> : <span className="text-amber-700">pendente</span>}
                {w.error ? <span className="block text-red-700">{w.error}</span> : null}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
