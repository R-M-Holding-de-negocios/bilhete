import { useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { Field, FormError } from "../components/Form";
import { QrCode } from "../components/QrCode";
import { Badge, LoadError, Loading, useLoad } from "../components/ui";
import { api, errorMessage, type TicketView } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { ticketStatus } from "./OrderPage";

/** Um ingresso do titular: QR Code e transferência. */
export function TicketPage() {
  const { id = "" } = useParams();
  const { data, error, reload } = useLoad(() => api.ticket(id), [id]);
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;
  const t = data.ticket;
  const badge = ticketStatus[t.status];

  return (
    <div className="page max-w-md">
      <Link to="/conta" className="text-sm font-medium text-brand-600 hover:underline">
        ← Minha conta
      </Link>
      <div className="card mt-3 flex flex-col items-center gap-3 p-6 text-center">
        <div className="flex w-full items-start justify-between gap-3 text-left">
          <div className="min-w-0">
            <Link to={`/e/${t.event_slug}`} className="font-semibold hover:underline">
              {t.event_title}
            </Link>
            <p className="text-sm text-zinc-600">{formatDateTime(t.starts_at)}</p>
            <p className="text-sm text-zinc-600">
              {t.venue_name} · {t.address}, {t.city}
            </p>
            <p className="mt-2 font-medium">{t.description}</p>
          </div>
          <Badge tone={badge.tone}>{badge.label}</Badge>
        </div>
        {t.status === "valid" ? (
          <>
            <QrCode value={t.code} size={240} label="QR Code do ingresso" />
            <p className="font-mono text-xs break-all text-zinc-500">{t.code}</p>
            <p className="text-xs text-zinc-500">Apresente na entrada. O código vale para uma única entrada.</p>
          </>
        ) : t.status === "used" && t.used_at ? (
          <p className="text-sm text-zinc-600">Entrada registrada em {formatDateTime(t.used_at)}.</p>
        ) : null}
      </div>
      {t.status === "valid" ? <TransferBox ticket={t} onChange={reload} /> : null}
    </div>
  );
}

function TransferBox({ ticket, onChange }: { ticket: TicketView; onChange: () => void }) {
  const [email, setEmail] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const closed = new Date(ticket.transfer_until).getTime() <= Date.now();

  async function run(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      setEmail("");
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (window.confirm(`Transferir este ingresso para ${email}? Depois do aceite, ele deixa de ser seu.`)) {
      await run(() => api.offerTransfer(ticket.id, email));
    }
  }

  async function cancelPending() {
    const list = (await api.transfers()).transfers;
    const mine = list.find((x) => x.ticket_id === ticket.id && x.direction === "out");
    if (mine) await api.cancelTransfer(mine.id);
  }

  return (
    <section className="card mt-4 p-5">
      <h2 className="font-semibold">Transferir para outra pessoa</h2>
      {ticket.pending_transfer_to ? (
        <>
          <p className="mt-2 text-sm text-zinc-700">
            Aguardando <span className="font-medium">{ticket.pending_transfer_to}</span> aceitar. Enquanto isso, o ingresso
            continua seu.
          </p>
          <button disabled={busy} onClick={() => run(cancelPending)} className="btn-secondary mt-3">
            Cancelar transferência
          </button>
        </>
      ) : closed ? (
        <p className="mt-2 text-sm text-zinc-600">O prazo para transferir ingressos deste evento já terminou.</p>
      ) : (
        <form onSubmit={onSubmit} className="mt-3 space-y-3">
          <p className="text-sm text-zinc-600">
            A pessoa recebe um e-mail e aceita com a conta dela. No aceite, o ingresso ganha um QR Code novo e o seu deixa
            de valer. Possível até {formatDateTime(ticket.transfer_until)}.
          </p>
          <Field label="E-mail de quem vai receber" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          <button type="submit" disabled={busy} className="btn-primary">
            Transferir ingresso
          </button>
        </form>
      )}
      <div className="mt-3">
        <FormError message={error} />
      </div>
    </section>
  );
}
