import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Field, FormError, Select, SubmitButton } from "../../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type EventItem, type EventStatus, type Organizer } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { site, useSiteConfig } from "../../lib/site";
import { ProducerNav } from "./common";

export function ProducerHome() {
  const { data, error, reload } = useLoad(() => api.myOrganizers(), []);

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;

  // No lançamento cada pessoa trabalha com um produtor; o primeiro é o usado.
  const org = data.organizers[0];
  if (!org) return <ApplyForm onDone={reload} />;
  if (org.status !== "approved") return <StatusCard org={org} />;
  if (org.role === "door") return <DoorOnly org={org} />;
  return <EventList org={org} />;
}

// Quem é só da portaria vai direto para o leitor.
function DoorOnly({ org }: { org: Organizer }) {
  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <div className="card p-6">
        <p className="text-sm text-zinc-500">{org.name}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">Equipe de portaria</h1>
        <p className="mt-2 text-zinc-600">Seu acesso permite validar os ingressos na entrada dos eventos.</p>
        <Link to="/portaria" className="btn-primary mt-5">
          Abrir a portaria
        </Link>
      </div>
    </div>
  );
}

function ApplyForm({ onDone }: { onDone: () => void }) {
  const [form, setForm] = useState({
    name: "",
    legal_name: "",
    document_type: "cpf" as "cpf" | "cnpj",
    document: "",
    phone: "",
    city: "Feira de Santana",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (key: keyof typeof form) => (e: { target: { value: string } }) =>
    setForm((f) => ({ ...f, [key]: e.target.value }));
  const isCpf = form.document_type === "cpf";

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.applyOrganizer(form);
      onDone();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <h1 className="text-2xl font-bold tracking-tight">Venda ingressos no Ticket Foco</h1>
      <p className="mt-2 text-zinc-600">
        Preencha os dados de quem organiza os eventos. Nossa equipe analisa o cadastro antes de liberar as vendas.
      </p>

      <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-6">
        <Field
          label="Nome do produtor"
          hint="Como o público vai ver, por exemplo o nome da produtora ou da casa."
          required
          minLength={2}
          maxLength={80}
          value={form.name}
          onChange={set("name")}
        />
        <div className="grid gap-4 sm:grid-cols-3">
          <Select label="Tipo de cadastro" value={form.document_type} onChange={set("document_type")}>
            <option value="cpf">Pessoa física</option>
            <option value="cnpj">Empresa</option>
          </Select>
          <div className="sm:col-span-2">
            <Field
              label={isCpf ? "CPF" : "CNPJ"}
              required
              inputMode={isCpf ? "numeric" : "text"}
              placeholder={isCpf ? "000.000.000-00" : "00.000.000/0000-00"}
              value={form.document}
              onChange={set("document")}
            />
          </div>
        </div>
        <Field
          label={isCpf ? "Nome completo" : "Razão social"}
          required
          minLength={3}
          maxLength={150}
          value={form.legal_name}
          onChange={set("legal_name")}
        />
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="Telefone com DDD"
            type="tel"
            required
            placeholder="(75) 90000-0000"
            autoComplete="tel-national"
            value={form.phone}
            onChange={set("phone")}
          />
          <Field label="Cidade" required maxLength={80} value={form.city} onChange={set("city")} />
        </div>
        <FormError message={error} />
        <SubmitButton busy={busy}>Enviar cadastro para análise</SubmitButton>
      </form>
    </div>
  );
}

function StatusCard({ org }: { org: Organizer }) {
  const content = {
    pending: {
      title: "Cadastro em análise",
      text: "Recebemos os dados e nossa equipe está analisando. Você poderá criar eventos assim que o cadastro for aprovado.",
    },
    rejected: { title: "Cadastro não aprovado", text: "Fale com nosso atendimento para revisar o cadastro." },
    suspended: {
      title: "Produtor suspenso",
      text: "As vendas e a criação de eventos estão bloqueadas. Fale com nosso atendimento.",
    },
    approved: { title: "", text: "" },
  }[org.status];

  return (
    <div className="mx-auto max-w-xl px-4 py-10">
      <div className="card p-6">
        <p className="text-sm text-zinc-500">{org.name}</p>
        <h1 className="mt-1 text-2xl font-bold tracking-tight">{content.title}</h1>
        <p className="mt-2 text-zinc-600">{content.text}</p>
        {org.status_reason ? (
          <p className="mt-4 rounded-lg bg-zinc-100 px-3 py-2 text-sm text-zinc-800">
            <span className="font-medium">Motivo informado:</span> {org.status_reason}
          </p>
        ) : null}
      </div>
    </div>
  );
}

export const eventStatusBadge: Record<EventStatus, { tone: "gray" | "green" | "red"; label: string }> = {
  draft: { tone: "gray", label: "Rascunho" },
  published: { tone: "green", label: "À venda" },
  suspended: { tone: "red", label: "Suspenso" },
  cancelled: { tone: "red", label: "Cancelado" },
};

function EventList({ org }: { org: Organizer }) {
  const { data, error, reload } = useLoad(() => api.events(org.id), [org.id]);
  const config = useSiteConfig();

  return (
    <div className="page">
      <ProducerNav org={org} />
      <div className="flex flex-wrap items-end justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Meus eventos</h1>
        {org.role === "admin" ? (
          <Link to="/produtor/eventos/novo" className="btn-primary">
            Criar evento
          </Link>
        ) : null}
      </div>

      {config?.requires_wallet && !org.wallet_id ? (
        <p className="mt-4 rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Sua conta de recebimento ainda não foi vinculada. Por enquanto você pode publicar eventos com ingressos
          gratuitos; para vender ingressos pagos, fale com nosso atendimento em {site.contactEmail}.
        </p>
      ) : null}

      <div className="mt-6">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.events.length === 0 ? (
          <Empty title="Você ainda não criou nenhum evento">
            Crie o primeiro, cadastre os ingressos e publique quando estiver pronto.
          </Empty>
        ) : (
          <ul className="card divide-y divide-zinc-200">
            {data.events.map((e) => (
              <EventRow key={e.id} event={e} canEdit={org.role === "admin"} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

function EventRow({ event, canEdit }: { event: EventItem; canEdit: boolean }) {
  const badge = eventStatusBadge[event.status];
  return (
    <li>
      <Link
        to={canEdit ? `/produtor/eventos/${event.id}` : `/produtor/eventos/${event.id}/vendas`}
        className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-4 hover:bg-zinc-50"
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{event.title}</p>
          <p className="text-sm text-zinc-600">
            {formatDateTime(event.starts_at)} · {event.venue_name}
          </p>
        </div>
        <div className="flex items-center gap-4">
          <span className="text-sm text-zinc-600 tabular-nums">
            {event.sold ?? 0} de {event.capacity ?? 0} vendidos
          </span>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
      </Link>
    </li>
  );
}
