import { useEffect, useState, type FormEvent } from "react";
import { FormError, TextArea } from "../../components/Form";
import { useLoad } from "../../components/ui";
import { api, errorMessage, type EventItem } from "../../lib/api";
import { formatDateTime, money } from "../../lib/format";

/**
 * Cancelar o evento: para as vendas e devolve o dinheiro de todos os compradores (com a taxa de serviço).
 * Depois de cancelado, mostra o andamento dos reembolsos.
 */
export function CancelEvent({ orgId, event, onChange }: { orgId: string; event: EventItem; onChange: () => void }) {
  if (event.status === "cancelled") return <Progress orgId={orgId} eventId={event.id} />;
  return <CancelForm orgId={orgId} event={event} onChange={onChange} />;
}

function CancelForm({ orgId, event, onChange }: { orgId: string; event: EventItem; onChange: () => void }) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const matches = confirm.trim().toLowerCase() === event.title.trim().toLowerCase();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.cancelEvent(orgId, event.id, reason);
      onChange();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <section className="mt-12 rounded-2xl border border-red-200 p-5">
      <h2 className="text-lg font-semibold tracking-tight text-red-800">Cancelar o evento</h2>
      <p className="mt-1 text-sm text-zinc-600">
        Use se o evento não vai mais acontecer. As vendas param na hora e <strong>todos os compradores recebem o valor de
        volta</strong>, com a taxa de serviço, e um e-mail com o motivo. Não dá para desfazer.
      </p>
      <p className="mt-1 text-sm text-zinc-600">
        Se o evento só mudou de data, não cancele: altere a data acima e avise os compradores.
      </p>
      {!open ? (
        <button onClick={() => setOpen(true)} className="btn-secondary mt-4 text-red-700">
          Quero cancelar este evento
        </button>
      ) : (
        <form onSubmit={submit} className="mt-4 space-y-3">
          <TextArea
            label="Motivo (vai no e-mail para quem comprou)"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            minLength={5}
            maxLength={500}
            required
          />
          <label className="block text-sm">
            <span className="font-medium">
              Para confirmar, digite o nome do evento: <span className="font-mono">{event.title}</span>
            </span>
            <input className="input mt-1" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy || !matches || reason.trim().length < 5} className="btn bg-red-600 text-white hover:bg-red-700">
              {busy ? "Cancelando…" : "Cancelar evento e reembolsar todos"}
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
              Voltar
            </button>
          </div>
          <FormError message={error} />
        </form>
      )}
    </section>
  );
}

function Progress({ orgId, eventId }: { orgId: string; eventId: string }) {
  const { data, error, reload } = useLoad(() => api.eventCancellation(orgId, eventId), [orgId, eventId]);
  const c = data?.cancellation;
  const working = !!c && c.to_refund > 0 && c.failed_jobs === 0;

  // Enquanto os estornos estão andando, atualiza sozinho.
  useEffect(() => {
    if (!working) return;
    const t = setInterval(reload, 4000);
    return () => clearInterval(t);
  }, [working, reload]);

  if (error) return <FormError message={error} />;
  if (!c) return null;
  const total = c.refunded + c.to_refund;

  return (
    <section className="mt-12 rounded-2xl border border-zinc-200 p-5">
      <h2 className="text-lg font-semibold tracking-tight">Reembolsos do cancelamento</h2>
      {c.cancelled_at ? <p className="text-sm text-zinc-600">Cancelado em {formatDateTime(c.cancelled_at)}</p> : null}
      <div className="mt-4 h-2 overflow-hidden rounded-full bg-zinc-100" role="progressbar" aria-valuenow={c.refunded} aria-valuemax={total}>
        <div className="h-full bg-emerald-500 transition-all" style={{ width: total ? `${(c.refunded / total) * 100}%` : "100%" }} />
      </div>
      <p className="mt-2 text-sm">
        {total === 0
          ? "Não havia compras pagas para reembolsar."
          : `${c.refunded} de ${total} compra(s) reembolsada(s) · ${money(c.refund_cents)} devolvidos`}
      </p>
      {working ? <p className="mt-1 text-sm text-zinc-600">Os reembolsos estão sendo feitos agora. Esta tela se atualiza sozinha.</p> : null}
      {c.failed_jobs > 0 ? (
        <p className="mt-3 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          {c.failed_jobs} reembolso(s) foram recusados pelo meio de pagamento depois de várias tentativas. A equipe do Ticket Foco
          foi avisada e vai resolver.
        </p>
      ) : null}
    </section>
  );
}
