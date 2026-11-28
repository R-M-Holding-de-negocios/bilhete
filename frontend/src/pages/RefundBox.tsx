import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { FormError, TextArea } from "../components/Form";
import { api, errorMessage, type Order } from "../lib/api";
import { formatDateTime } from "../lib/format";

/** Pedido de cancelamento da compra: pedir, acompanhar e desistir. Quem decide é a equipe. */
export function RefundBox({ order, onChange }: { order: Order; onChange: () => void }) {
  const rr = order.refund_request;
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const started = new Date(order.event.starts_at).getTime() <= Date.now();

  async function run(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      setOpen(false);
      setReason("");
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    run(() => api.requestRefund(order.id, reason));
  }

  const err = error ? (
    <div className="mt-3">
      <FormError message={error} />
    </div>
  ) : null;

  if (rr?.status === "open") {
    return (
      <div className="card mt-6 border-amber-200 bg-amber-50 p-5">
        <p className="font-medium text-amber-900">Cancelamento pedido em {formatDateTime(rr.created_at)}: em análise</p>
        <p className="mt-1 text-sm text-amber-900">
          A equipe vai analisar e responder por e-mail. Enquanto isso, seus ingressos continuam valendo, mas não podem ser
          transferidos.
        </p>
        <p className="mt-3 text-sm">
          <span className="text-zinc-600">Seu motivo:</span> {rr.reason}
        </p>
        <button disabled={busy} onClick={() => run(() => api.withdrawRefund(order.id))} className="btn-secondary mt-4">
          Desistir do cancelamento
        </button>
        {err}
      </div>
    );
  }

  if (order.status === "refunded" && rr?.status === "approved") {
    return rr.response ? (
      <div className="card mt-6 p-5 text-sm">
        <p className="font-medium">Cancelamento aprovado em {rr.decided_at ? formatDateTime(rr.decided_at) : ""}</p>
        <p className="mt-1">
          <span className="text-zinc-600">Mensagem da equipe:</span> {rr.response}
        </p>
      </div>
    ) : null;
  }

  if (order.status !== "paid") return null;

  const rejected =
    rr?.status === "rejected" ? (
      <div className="mb-4 rounded-lg bg-zinc-100 px-4 py-3 text-sm">
        <p className="font-medium">Seu pedido de cancelamento foi recusado{rr.decided_at ? ` em ${formatDateTime(rr.decided_at)}` : ""}.</p>
        <p className="mt-1">
          <span className="text-zinc-600">Resposta da equipe:</span> {rr.response}
        </p>
      </div>
    ) : null;

  if (started) {
    return rejected ? <div className="mt-6">{rejected}</div> : null;
  }

  return (
    <div className="mt-6">
      {rejected}
      {!open ? (
        <button onClick={() => setOpen(true)} className="tap cursor-pointer text-sm font-medium text-zinc-600 underline hover:text-zinc-900">
          {rr?.status === "rejected" ? "Pedir o cancelamento de novo" : "Quero cancelar esta compra"}
        </button>
      ) : (
        <form onSubmit={submit} className="card space-y-3 p-5">
          <p className="font-medium">Pedir cancelamento da compra</p>
          <p className="text-sm text-zinc-600">
            O pedido vale para a compra inteira ({order.tickets?.length ?? 0} ingresso(s)) e é analisado pela nossa equipe. Se
            aprovado, os ingressos são cancelados e o valor volta pelo mesmo meio de pagamento. Veja as regras em{" "}
            <Link to="/termos" className="font-medium text-brand-600 hover:underline">
              Termos de uso
            </Link>
            .
          </p>
          <TextArea
            label="Por que você quer cancelar?"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            minLength={5}
            maxLength={500}
            required
          />
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={busy} className="btn-primary">
              Enviar pedido de cancelamento
            </button>
            <button type="button" onClick={() => setOpen(false)} className="btn-secondary">
              Voltar
            </button>
          </div>
          {err}
        </form>
      )}
    </div>
  );
}
