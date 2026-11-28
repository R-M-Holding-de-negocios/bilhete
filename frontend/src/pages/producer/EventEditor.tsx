import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { Field, FormError, Select, TextArea } from "../../components/Form";
import { Badge, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type EventInput, type EventItem } from "../../lib/api";
import { fromLocalInput, toLocalInput } from "../../lib/format";
import { eventStatusBadge } from "./ProducerHome";
import { Coupons } from "./Coupons";
import { Tickets } from "./Tickets";
import { CancelEvent } from "./CancelEvent";

export function EventEditor() {
  const { id } = useParams();
  const { data, error, reload } = useLoad(async () => {
    const org = (await api.myOrganizers()).organizers.find((o) => o.status === "approved");
    if (!org) throw new Error("Seu cadastro de produtor ainda não está aprovado.");
    const event = id ? (await api.event(org.id, id)).event : null;
    return { orgId: org.id, event };
  }, [id]);

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;
  const { orgId, event } = data;

  return (
    <div className="page max-w-3xl">
      <Link to="/produtor" className="text-sm font-medium text-brand-600 hover:underline">
        ← Meus eventos
      </Link>

      {event ? <Header orgId={orgId} event={event} onChange={reload} /> : (
        <h1 className="mt-2 text-2xl font-bold tracking-tight">Criar evento</h1>
      )}

      {/* Evento cancelado não se edita mais: fica só o resumo e o andamento dos reembolsos. */}
      {event?.status === "cancelled" ? (
        <CancelEvent orgId={orgId} event={event} onChange={reload} />
      ) : (
        <DetailsForm orgId={orgId} event={event} onSaved={reload} />
      )}

      {event?.status === "cancelled" ? null : event ? (
        <>
          <Tickets orgId={orgId} eventId={event.id} ticketTypes={event.ticket_types ?? []} onChange={reload} />
          <Coupons orgId={orgId} eventId={event.id} />
          {event.status === "published" ? <CancelEvent orgId={orgId} event={event} onChange={reload} /> : null}
        </>
      ) : (
        <p className="mt-6 text-sm text-zinc-600">Depois de salvar, você cadastra os ingressos e os lotes.</p>
      )}
    </div>
  );
}

function Header({ orgId, event, onChange }: { orgId: string; event: EventItem; onChange: () => void }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const badge = eventStatusBadge[event.status];

  async function run(action: () => Promise<void>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mt-2">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="truncate text-2xl font-bold tracking-tight">{event.title}</h1>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        {event.status === "draft" ? (
          <button disabled={busy} onClick={() => run(() => api.publishEvent(orgId, event.id))} className="btn-primary">
            Publicar evento
          </button>
        ) : event.status === "published" ? (
          <div className="flex gap-2">
            <Link to={`/produtor/eventos/${event.id}/vendas`} className="btn-secondary">
              Vendas
            </Link>
            <Link to={`/e/${event.slug}`} className="btn-secondary">
              Ver página
            </Link>
            <button
              disabled={busy}
              onClick={() => run(() => api.unpublishEvent(orgId, event.id))}
              className="btn-secondary"
            >
              Tirar do ar
            </button>
          </div>
        ) : null}
      </div>
      {event.status === "cancelled" ? (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          Evento cancelado. Motivo: {event.cancel_reason.replace(/[.!s]+$/, "")}. As vendas pararam e quem comprou é
          reembolsado automaticamente, com a taxa de serviço.
        </p>
      ) : null}
      {event.status === "suspended" ? (
        <p className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          Este evento foi suspenso pela administração do Ticket Foco e não aparece para o público. Fale com nosso
          atendimento.
        </p>
      ) : null}
      <div className="mt-3">
        <FormError message={error} />
      </div>
    </div>
  );
}

function DetailsForm({ orgId, event, onSaved }: { orgId: string; event: EventItem | null; onSaved: () => void }) {
  const navigate = useNavigate();
  const [form, setForm] = useState({
    title: event?.title ?? "",
    description: event?.description ?? "",
    venue_name: event?.venue_name ?? "",
    address: event?.address ?? "",
    city: event?.city ?? "Feira de Santana",
    state: event?.state ?? "BA",
    starts_at: toLocalInput(event?.starts_at ?? null),
    ends_at: toLocalInput(event?.ends_at ?? null),
    cover_image: event?.cover_image ?? "",
    fee_payer: event?.fee_payer ?? ("buyer" as "buyer" | "organizer"),
    transfer_cutoff_minutes: String(event?.transfer_cutoff_minutes ?? 120),
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [saved, setSaved] = useState(false);

  const set = (key: keyof typeof form) => (e: { target: { value: string } }) => {
    setSaved(false);
    setForm((f) => ({ ...f, [key]: e.target.value }));
  };

  async function onPickImage(file: File | undefined) {
    if (!file) return;
    setError(null);
    setUploading(true);
    try {
      const { url } = await api.uploadImage(orgId, file);
      setSaved(false);
      setForm((f) => ({ ...f, cover_image: url }));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setUploading(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const startsAt = fromLocalInput(form.starts_at);
    if (!startsAt) {
      setError("Informe a data e a hora de início.");
      return;
    }
    const input: EventInput = {
      ...form,
      starts_at: startsAt,
      ends_at: fromLocalInput(form.ends_at),
      transfer_cutoff_minutes: Number(form.transfer_cutoff_minutes),
    };
    setBusy(true);
    try {
      if (event) {
        await api.updateEvent(orgId, event.id, input);
        setSaved(true);
        onSaved();
      } else {
        const created = await api.createEvent(orgId, input);
        navigate(`/produtor/eventos/${created.event.id}`, { replace: true });
      }
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="card mt-6 space-y-4 p-6">
      <h2 className="text-lg font-semibold tracking-tight">Dados do evento</h2>

      <Field label="Nome do evento" required minLength={3} maxLength={120} value={form.title} onChange={set("title")} />

      <div>
        <span className="mb-1 block text-sm font-medium text-zinc-800">Imagem de capa</span>
        {form.cover_image ? (
          <img src={form.cover_image} alt="" className="mb-2 aspect-video w-full rounded-lg object-cover" />
        ) : null}
        <div className="flex flex-wrap items-center gap-3">
          <label className="btn-secondary btn-sm">
            {uploading ? "Enviando…" : form.cover_image ? "Trocar imagem" : "Escolher imagem"}
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={uploading}
              onChange={(e) => onPickImage(e.target.files?.[0])}
            />
          </label>
          {form.cover_image ? (
            <button
              type="button"
              className="text-sm font-medium text-zinc-600 hover:underline"
              onClick={() => {
                setSaved(false);
                setForm((f) => ({ ...f, cover_image: "" }));
              }}
            >
              Remover
            </button>
          ) : null}
          <span className="text-xs text-zinc-500">JPG, PNG ou WebP, até 5 MB. Formato horizontal fica melhor.</span>
        </div>
      </div>

      <TextArea
        label="Descrição"
        rows={6}
        maxLength={5000}
        hint="Atrações, horários, classificação etária e o que mais o público precisa saber."
        value={form.description}
        onChange={set("description")}
      />

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Início" type="datetime-local" required value={form.starts_at} onChange={set("starts_at")} />
        <Field
          label="Término (opcional)"
          type="datetime-local"
          min={form.starts_at}
          value={form.ends_at}
          onChange={set("ends_at")}
        />
      </div>

      <Field label="Nome do local" required maxLength={120} value={form.venue_name} onChange={set("venue_name")} />
      <Field label="Endereço" required maxLength={200} value={form.address} onChange={set("address")} />
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="sm:col-span-2">
          <Field label="Cidade" required maxLength={80} value={form.city} onChange={set("city")} />
        </div>
        <Field label="Estado (UF)" required minLength={2} maxLength={2} value={form.state} onChange={set("state")} />
      </div>

      <Select
        label="Quem paga a taxa de serviço"
        hint="A taxa do Ticket Foco pode ser somada ao preço para o comprador ou descontada do seu repasse."
        value={form.fee_payer}
        onChange={set("fee_payer")}
      >
        <option value="buyer">O comprador (somada ao preço do ingresso)</option>
        <option value="organizer">O produtor (descontada do repasse)</option>
      </Select>

      <Select
        label="Transferência de ingressos"
        hint="Quem comprou pode passar o ingresso para outra pessoa até este prazo. A transferência gera um QR Code novo."
        value={form.transfer_cutoff_minutes}
        onChange={set("transfer_cutoff_minutes")}
      >
        <option value="0">Até o início do evento</option>
        <option value="60">Até 1 hora antes do início</option>
        <option value="120">Até 2 horas antes do início</option>
        <option value="360">Até 6 horas antes do início</option>
        <option value="1440">Até 1 dia antes do início</option>
        <option value="10080">Até 7 dias antes do início</option>
      </Select>

      <FormError message={error} />
      <div className="flex items-center gap-3">
        <button type="submit" disabled={busy || uploading} className="btn-primary">
          {busy ? "Salvando…" : event ? "Salvar alterações" : "Salvar e continuar"}
        </button>
        {saved ? (
          <span role="status" className="text-sm text-emerald-700">
            Alterações salvas
          </span>
        ) : null}
      </div>
    </form>
  );
}
