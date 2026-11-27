import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { FormError } from "../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api, errorMessage, type Transfer } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { orderStatusBadge, ticketStatus } from "./OrderPage";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function Account() {
  const { user } = useAuth();
  const { data, error, reload } = useLoad(async () => {
    const [tickets, orders, transfers, promoter] = await Promise.all([
      api.tickets(),
      api.orders(),
      api.transfers(),
      api.myPromoter(),
    ]);
    return {
      tickets: tickets.tickets,
      orders: orders.orders,
      transfers: transfers.transfers,
      isPromoter: promoter.promoters.length > 0,
    };
  }, []);
  if (!user) return null;

  const incoming = data?.transfers.filter((t) => t.direction === "in") ?? [];
  const outgoing = data?.transfers.filter((t) => t.direction === "out") ?? [];

  return (
    <div className="page">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Minha conta</h1>
          <p className="mt-1 text-zinc-600">
            {user.name} · {user.email}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {data?.isPromoter ? (
            <Link to="/promoter" className="btn-secondary">
              Painel de promoter
            </Link>
          ) : null}
          <Link to="/conta/dados" className="btn-secondary">
            Meus dados
          </Link>
        </div>
      </div>

      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
          {incoming.length > 0 ? (
            <section className="mt-8">
              <h2 className="text-xl font-semibold tracking-tight">Ingressos para você aceitar</h2>
              <ul className="mt-4 space-y-3">
                {incoming.map((t) => (
                  <IncomingTransfer key={t.id} transfer={t} onDone={reload} />
                ))}
              </ul>
            </section>
          ) : null}

          <h2 className="mt-10 text-xl font-semibold tracking-tight">Meus ingressos</h2>
          <div className="mt-4">
            {data.tickets.length === 0 ? (
              <Empty title="Você ainda não tem ingressos">
                <Link to="/" className="font-medium text-brand-600 hover:underline">
                  Ver eventos
                </Link>
              </Empty>
            ) : (
              <ul className="grid gap-3 sm:grid-cols-2">
                {data.tickets.map((t) => {
                  const pending = outgoing.find((x) => x.ticket_id === t.id);
                  return (
                    <li key={t.id}>
                      <Link to={`/ingressos/${t.id}`} className="card flex items-start justify-between gap-3 p-4 hover:bg-zinc-50">
                        <div className="min-w-0">
                          <p className="truncate font-medium">{t.event.title}</p>
                          <p className="text-sm text-zinc-600">{formatDateTime(t.event.starts_at)}</p>
                          <p className="mt-1 text-sm">{t.description}</p>
                          {pending ? (
                            <p className="mt-1 text-xs text-amber-800">Transferência para {pending.other_email} aguardando aceite</p>
                          ) : null}
                        </div>
                        <Badge tone={ticketStatus[t.status].tone}>{ticketStatus[t.status].label}</Badge>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {data.orders.length > 0 ? (
            <>
              <h2 className="mt-10 text-xl font-semibold tracking-tight">Meus pedidos</h2>
              <ul className="card mt-4 divide-y divide-zinc-200">
                {data.orders.map((o) => (
                  <li key={o.id}>
                    <Link
                      to={`/pedidos/${o.id}`}
                      className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-5 py-4 hover:bg-zinc-50"
                    >
                      <div className="min-w-0">
                        <p className="truncate font-medium">{o.event.title}</p>
                        <p className="text-sm text-zinc-600">Pedido feito em {formatDateTime(o.created_at)}</p>
                      </div>
                      <div className="flex items-center gap-4">
                        <span className="text-sm tabular-nums">
                          {o.total_cents === 0 ? "Gratuito" : brl.format(o.total_cents / 100)}
                        </span>
                        <Badge tone={orderStatusBadge[o.status].tone}>{orderStatusBadge[o.status].label}</Badge>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      )}
    </div>
  );
}

function IncomingTransfer({ transfer: t, onDone }: { transfer: Transfer; onDone: () => void }) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function accept() {
    setError(null);
    setBusy(true);
    try {
      const { ticket_id } = await api.acceptTransfer(t.id);
      navigate(`/ingressos/${ticket_id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
      onDone();
    }
  }

  return (
    <li className="card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">{t.event_title}</p>
          <p className="text-sm text-zinc-600">
            {formatDateTime(t.event_starts_at)} · {t.description}
          </p>
          <p className="mt-1 text-sm">
            Enviado por <span className="font-medium">{t.other_name}</span>
          </p>
        </div>
        <button disabled={busy} onClick={accept} className="btn-primary">
          Aceitar ingresso
        </button>
      </div>
      {error ? (
        <div className="mt-3">
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}
