import { useState } from "react";
import { Link } from "react-router";
import { Field, FormError, TextArea } from "../../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type EventItem, type Organizer, type OrganizerStatus } from "../../lib/api";
import { formatDateTime, formatDocument, formatPhone } from "../../lib/format";
import { eventStatusBadge } from "../producer/ProducerHome";
import { AdminAudit, AdminHealthView, AdminOrders, AdminUsers } from "./Operations";
import { AdminRefunds } from "./Refunds";

const sections = {
  organizers: "Produtores",
  events: "Eventos",
  orders: "Pedidos",
  refunds: "Cancelamentos",
  users: "Pessoas",
  audit: "Auditoria",
  health: "Operação",
} as const;
type Section = keyof typeof sections;

const tabs: { status: OrganizerStatus; label: string }[] = [
  { status: "pending", label: "Aguardando análise" },
  { status: "approved", label: "Aprovados" },
  { status: "suspended", label: "Suspensos" },
  { status: "rejected", label: "Recusados" },
];

const tabClass = (active: boolean) =>
  `cursor-pointer rounded-lg px-3 py-2 text-sm font-medium ${
    active ? "bg-brand-600 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
  }`;

export function Admin() {
  const [section, setSection] = useState<Section>("organizers");

  return (
    <div className="page">
      <h1 className="text-2xl font-bold tracking-tight">Administração</h1>
      <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2 border-b border-zinc-200 text-sm font-medium">
        {(Object.keys(sections) as Section[]).map((s) => (
          <button
            key={s}
            onClick={() => setSection(s)}
            className={`-mb-px cursor-pointer border-b-2 pb-3 max-sm:min-h-10 max-sm:pt-2 ${
              section === s ? "border-brand-600 text-brand-700" : "border-transparent text-zinc-600 hover:text-zinc-900"
            }`}
          >
            {sections[s]}
          </button>
        ))}
      </div>
      {section === "organizers" ? <Organizers /> : null}
      {section === "events" ? <Events /> : null}
      {section === "orders" ? <AdminOrders /> : null}
      {section === "refunds" ? <AdminRefunds /> : null}
      {section === "users" ? <AdminUsers /> : null}
      {section === "audit" ? <AdminAudit /> : null}
      {section === "health" ? <AdminHealthView /> : null}
    </div>
  );
}

function Organizers() {
  const [status, setStatus] = useState<OrganizerStatus>("pending");
  const { data, error, reload } = useLoad(() => api.adminOrganizers(status), [status]);

  return (
    <>
      <div className="mt-6 flex flex-wrap gap-2">
        {tabs.map((t) => (
          <button key={t.status} onClick={() => setStatus(t.status)} className={tabClass(status === t.status)}>
            {t.label}
          </button>
        ))}
      </div>
      <div className="mt-4 space-y-4">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.organizers.length === 0 ? (
          <Empty title="Nenhum produtor nesta situação" />
        ) : (
          data.organizers.map((o) => <OrganizerCard key={o.id} org={o} onChange={reload} />)
        )}
      </div>
    </>
  );
}

function OrganizerCard({ org, onChange }: { org: Organizer; onChange: () => void }) {
  // Recusar e suspender pedem um motivo, que o produtor vê.
  const [asking, setAsking] = useState<"rejected" | "suspended" | null>(null);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function change(status: OrganizerStatus) {
    setError(null);
    setBusy(true);
    try {
      await api.adminSetOrganizerStatus(org.id, status, reason);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="card p-5">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="font-semibold">{org.name}</h2>
          <dl className="mt-2 grid gap-x-8 gap-y-1 text-sm sm:grid-cols-2">
            <Info label={org.document_type === "cpf" ? "Nome" : "Razão social"} value={org.legal_name} />
            <Info label={org.document_type.toUpperCase()} value={formatDocument(org.document_type, org.document)} />
            <Info label="Telefone" value={formatPhone(org.phone)} />
            <Info label="Cidade" value={org.city} />
            <Info label="Responsável" value={`${org.owner_name} (${org.owner_email})`} />
            <Info label="Cadastro" value={formatDateTime(org.created_at)} />
          </dl>
          {org.status_reason ? (
            <p className="mt-3 text-sm text-zinc-700">
              <span className="font-medium">Motivo:</span> {org.status_reason}
            </p>
          ) : null}
        </div>

        {asking ? null : (
          <div className="flex gap-2">
            {org.status !== "approved" ? (
              <button disabled={busy} onClick={() => change("approved")} className="btn-primary btn-sm">
                {org.status === "pending" ? "Aprovar" : "Reativar"}
              </button>
            ) : null}
            {org.status === "pending" ? (
              <button disabled={busy} onClick={() => setAsking("rejected")} className="btn-danger btn-sm">
                Recusar
              </button>
            ) : null}
            {org.status === "approved" ? (
              <button disabled={busy} onClick={() => setAsking("suspended")} className="btn-danger btn-sm">
                Suspender
              </button>
            ) : null}
          </div>
        )}
      </div>

      {asking ? (
        <div className="mt-4 space-y-3 border-t border-zinc-200 pt-4">
          <TextArea
            label={asking === "rejected" ? "Motivo da recusa" : "Motivo da suspensão"}
            hint="O produtor verá este texto."
            rows={2}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div className="flex gap-2">
            <button disabled={busy} onClick={() => change(asking)} className="btn-danger btn-sm">
              {asking === "rejected" ? "Confirmar recusa" : "Confirmar suspensão"}
            </button>
            <button disabled={busy} onClick={() => setAsking(null)} className="btn-secondary btn-sm">
              Cancelar
            </button>
          </div>
        </div>
      ) : null}
      {org.status === "approved" ? <WalletForm org={org} onChange={onChange} /> : null}
      <div className="mt-3 empty:hidden">
        <FormError message={error} />
      </div>
    </div>
  );
}

// Carteira do produtor no Asaas (walletId), para onde vai a parte dele de cada venda.
function WalletForm({ org, onChange }: { org: Organizer; onChange: () => void }) {
  const [value, setValue] = useState(org.wallet_id);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const changed = value.trim() !== org.wallet_id;

  async function save() {
    setError(null);
    setBusy(true);
    try {
      await api.adminSetWallet(org.id, value.trim());
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-4 border-t border-zinc-200 pt-4">
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-64 flex-1">
          <Field
            label="Carteira no Asaas (walletId)"
            hint={org.wallet_id ? "Vendas pagas liberadas." : "Sem carteira, o produtor só pode vender ingressos gratuitos."}
            placeholder="00000000-0000-0000-0000-000000000000"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        <button disabled={busy || !changed} onClick={save} className="btn-secondary mb-6">
          Salvar carteira
        </button>
      </div>
      <FormError message={error} />
    </div>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="text-zinc-500">{label}:</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
}

function Events() {
  const { data, error, reload } = useLoad(() => api.adminEvents(), []);
  const [actionError, setActionError] = useState<string | null>(null);

  async function toggle(e: EventItem) {
    setActionError(null);
    try {
      if (e.status === "suspended") await api.adminRestoreEvent(e.id);
      else await api.adminSuspendEvent(e.id);
      reload();
    } catch (err) {
      setActionError(errorMessage(err));
    }
  }

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;
  if (data.events.length === 0) {
    return (
      <div className="mt-6">
        <Empty title="Nenhum evento criado ainda" />
      </div>
    );
  }

  return (
    <div className="mt-6">
      <FormError message={actionError} />
      <ul className="card mt-2 divide-y divide-zinc-200">
        {data.events.map((e) => {
          const badge = eventStatusBadge[e.status];
          return (
            <li key={e.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate font-medium">
                  {e.status === "published" ? (
                    <Link to={`/e/${e.slug}`} className="hover:underline">
                      {e.title}
                    </Link>
                  ) : (
                    e.title
                  )}
                </p>
                <p className="text-sm text-zinc-600">
                  {e.organizer_name} · {formatDateTime(e.starts_at)}
                </p>
              </div>
              <div className="flex items-center gap-4">
                <Badge tone={badge.tone}>{badge.label}</Badge>
                <button onClick={() => toggle(e)} className={e.status === "suspended" ? "btn-secondary btn-sm" : "btn-danger btn-sm"}>
                  {e.status === "suspended" ? "Liberar" : "Suspender"}
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
