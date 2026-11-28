import { useState } from "react";
import { Link, useNavigate } from "react-router";
import { FormError } from "../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api, errorMessage, type Order, type Transfer, type UserTicket } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { orderStatusBadge, ticketStatus } from "./OrderPage";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

type EventGroup = { event: UserTicket["event"]; past: boolean; tickets: UserTicket[] };

/** Junta os ingressos por evento. Próximos: o mais perto primeiro. Passados: o mais recente primeiro. */
export function groupTickets(tickets: UserTicket[]): { upcoming: EventGroup[]; past: EventGroup[] } {
  const byEvent = new Map<string, EventGroup>();
  for (const t of tickets) {
    const g = byEvent.get(t.event.id) ?? { event: t.event, past: t.past, tickets: [] };
    g.tickets.push(t);
    byEvent.set(t.event.id, g);
  }
  // Ingresso cancelado (estorno ou evento cancelado) vai para o histórico, mesmo que a data ainda não tenha chegado.
  for (const g of byEvent.values()) if (g.tickets.every((t) => t.status === "cancelled")) g.past = true;
  const groups = [...byEvent.values()];
  const at = (g: EventGroup) => new Date(g.event.starts_at).getTime();
  return {
    upcoming: groups.filter((g) => !g.past).sort((a, b) => at(a) - at(b)),
    past: groups.filter((g) => g.past).sort((a, b) => at(b) - at(a)),
  };
}

export function Account() {
  const { user } = useAuth();
  const { data, error, reload } = useLoad(async () => {
    const [tickets, transfers, promoter] = await Promise.all([api.tickets(), api.transfers(true), api.myPromoter()]);
    return {
      tickets: tickets.tickets,
      transfers: transfers.transfers,
      isPromoter: promoter.promoters.length > 0,
    };
  }, []);
  const [tab, setTab] = useState<"upcoming" | "past">("upcoming");
  if (!user) return null;

  const open = data?.transfers.filter((t) => t.status === "pending") ?? [];
  const incoming = open.filter((t) => t.direction === "in");
  const outgoing = open.filter((t) => t.direction === "out");
  const groups = data ? groupTickets(data.tickets) : { upcoming: [], past: [] };
  const next = groups.upcoming.find((g) => g.tickets.some((t) => t.status === "valid"));
  const shown = tab === "upcoming" ? groups.upcoming : groups.past;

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

          {next ? <NextEvent group={next} /> : null}

          <section className="mt-10">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-semibold tracking-tight">Meus ingressos</h2>
              <div role="tablist" className="inline-flex rounded-lg bg-zinc-100 p-1 text-sm">
                {(
                  [
                    ["upcoming", `Próximos (${groups.upcoming.length})`],
                    ["past", `Passados (${groups.past.length})`],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    role="tab"
                    aria-selected={tab === key}
                    onClick={() => setTab(key)}
                    className={`min-h-9 cursor-pointer rounded-md px-3 py-1.5 font-medium max-sm:min-h-10 ${
                      tab === key ? "bg-white text-zinc-900 shadow-sm" : "text-zinc-600 hover:text-zinc-900"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
            <div className="mt-4">
              {shown.length === 0 ? (
                tab === "upcoming" ? (
                  <Empty title="Nenhum ingresso para eventos que ainda vão acontecer">
                    <Link to="/" className="font-medium text-brand-600 hover:underline">
                      Ver eventos
                    </Link>
                  </Empty>
                ) : (
                  <Empty title="Nenhum evento passado ainda" />
                )
              ) : (
                <ul className="space-y-3">
                  {shown.map((g) => (
                    <EventTickets key={g.event.id} group={g} outgoing={outgoing} />
                  ))}
                </ul>
              )}
            </div>
          </section>

          <Orders />

          <History tickets={data.tickets} transfers={data.transfers.filter((t) => t.status !== "pending")} />
        </>
      )}
    </div>
  );
}

function NextEvent({ group: g }: { group: EventGroup }) {
  const valid = g.tickets.filter((t) => t.status === "valid");
  const days = Math.ceil((new Date(g.event.starts_at).getTime() - Date.now()) / 864e5);
  const when = days <= 0 ? "É hoje" : days === 1 ? "É amanhã" : `Faltam ${days} dias`;
  return (
    <section className="card mt-8 border-brand-100 bg-brand-50 p-5">
      <p className="text-sm font-medium text-brand-700">Seu próximo evento · {when}</p>
      <p className="mt-1 text-lg font-semibold">{g.event.title}</p>
      <p className="text-sm text-zinc-600">
        {formatDateTime(g.event.starts_at)} · {g.event.venue_name}, {g.event.city}
      </p>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to={valid.length > 1 ? `/ingressos/evento/${g.event.id}` : `/ingressos/${valid[0].id}`} className="btn-primary">
          {valid.length > 1 ? `Abrir ingressos (${valid.length})` : "Abrir ingresso"}
        </Link>
        <Link to={`/e/${g.event.slug}`} className="btn-secondary">
          Ver evento
        </Link>
      </div>
    </section>
  );
}

function EventTickets({ group: g, outgoing }: { group: EventGroup; outgoing: Transfer[] }) {
  const valid = g.past ? 0 : g.tickets.filter((t) => t.status === "valid").length;
  return (
    <li className="card p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <Link to={`/e/${g.event.slug}`} className="font-semibold hover:underline">
            {g.event.title}
          </Link>
          <p className="text-sm text-zinc-600">
            {formatDateTime(g.event.starts_at)} · {g.event.venue_name}
          </p>
        </div>
        {valid > 1 ? (
          <Link to={`/ingressos/evento/${g.event.id}`} className="text-sm font-medium text-brand-600 hover:underline">
            Abrir todos os QR Codes ({valid})
          </Link>
        ) : null}
      </div>
      <ul className="mt-3 divide-y divide-zinc-100 border-t border-zinc-100">
        {g.tickets.map((t) => {
          const pending = outgoing.find((x) => x.ticket_id === t.id);
          // Ingresso de evento passado que não foi usado: não vale mais, mas não foi "cancelado".
          const label =
            t.status === "cancelled"
              ? { tone: "red" as const, label: t.event_cancelled ? "Evento cancelado · reembolsado" : "Reembolsado" }
              : g.past && t.status === "valid"
                ? { tone: "gray" as const, label: "Não utilizado" }
                : ticketStatus[t.status];
          return (
            <li key={t.id}>
              <Link to={`/ingressos/${t.id}`} className="-mx-2 flex items-center justify-between gap-3 rounded-lg px-2 py-2.5 hover:bg-zinc-50">
                <div className="min-w-0 text-sm">
                  <p>{t.description}</p>
                  {t.used_at ? <p className="text-xs text-zinc-500">Entrada em {formatDateTime(t.used_at)}</p> : null}
                  {pending ? (
                    <p className="text-xs text-amber-800">Transferência para {pending.other_email} aguardando aceite</p>
                  ) : null}
                </div>
                <Badge tone={label.tone}>{label.label}</Badge>
              </Link>
            </li>
          );
        })}
      </ul>
    </li>
  );
}

function Orders() {
  const [all, setAll] = useState(false);
  const [extra, setExtra] = useState<{ orders: Order[]; hasMore: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const { data, error, reload } = useLoad(() => {
    setExtra(null);
    return api.orders(0, all);
  }, [all]);

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return null;
  const orders = [...data.orders, ...(extra?.orders ?? [])];
  const hasMore = extra ? extra.hasMore : data.has_more;
  if (orders.length === 0 && data.hidden === 0) return null;

  async function more() {
    setBusy(true);
    setMoreError(null);
    try {
      const r = await api.orders(orders.length, all);
      setExtra({ orders: [...(extra?.orders ?? []), ...r.orders], hasMore: r.has_more });
    } catch (err) {
      setMoreError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-xl font-semibold tracking-tight">Meus pedidos</h2>
        {all || data.hidden > 0 ? (
          <label className="flex cursor-pointer items-center gap-2 text-sm text-zinc-600">
            <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
            Mostrar pedidos não pagos{!all ? ` (${data.hidden})` : ""}
          </label>
        ) : null}
      </div>
      {orders.length === 0 ? (
        <p className="mt-4 text-sm text-zinc-600">Nenhum pedido pago. Marque a opção acima para ver os que não foram pagos.</p>
      ) : (
        <ul className="card mt-4 divide-y divide-zinc-200">
          {orders.map((o) => (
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
                  <span className="text-sm tabular-nums">{o.total_cents === 0 ? "Gratuito" : brl.format(o.total_cents / 100)}</span>
                  {o.refund_open ? <Badge tone="amber">Cancelamento em análise</Badge> : null}
                  <Badge tone={orderStatusBadge[o.status].tone}>{orderStatusBadge[o.status].label}</Badge>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {hasMore ? (
        <div className="mt-3 text-center">
          <button disabled={busy} onClick={more} className="btn-secondary">
            {busy ? "Carregando…" : "Ver mais pedidos"}
          </button>
        </div>
      ) : null}
      {moreError ? (
        <div className="mt-3">
          <FormError message={moreError} />
        </div>
      ) : null}
    </section>
  );
}

type HistoryItem = { at: string; text: string; detail: string; to?: string };

/** Entradas registradas e transferências feitas ou recebidas, da mais recente para a mais antiga. */
export function historyItems(tickets: UserTicket[], transfers: Transfer[]): HistoryItem[] {
  const items: HistoryItem[] = [];
  for (const t of tickets) {
    if (t.used_at) {
      items.push({ at: t.used_at, text: `Entrada no evento ${t.event.title}`, detail: t.description, to: `/ingressos/${t.id}` });
    }
  }
  for (const tr of transfers) {
    const at = tr.resolved_at ?? tr.created_at;
    const detail = `${tr.event_title} · ${tr.description}`;
    if (tr.direction === "in") {
      items.push({ at, text: `Você recebeu um ingresso de ${tr.other_name}`, detail, to: `/ingressos/${tr.ticket_id}` });
    } else if (tr.status === "accepted") {
      items.push({ at, text: `Você transferiu um ingresso para ${tr.other_name || tr.other_email}`, detail });
    } else {
      items.push({ at, text: `Transferência para ${tr.other_email} cancelada`, detail });
    }
  }
  return items.sort((a, b) => new Date(b.at).getTime() - new Date(a.at).getTime());
}

function History({ tickets, transfers }: { tickets: UserTicket[]; transfers: Transfer[] }) {
  const [limit, setLimit] = useState(10);
  const items = historyItems(tickets, transfers);
  if (items.length === 0) return null;
  return (
    <section className="mt-10">
      <h2 className="text-xl font-semibold tracking-tight">Histórico</h2>
      <p className="mt-1 text-sm text-zinc-600">Entradas nos eventos e ingressos que você transferiu ou recebeu.</p>
      <ol className="card mt-4 divide-y divide-zinc-200">
        {items.slice(0, limit).map((it, i) => {
          const body = (
            <>
              <p className="text-sm font-medium">{it.text}</p>
              <p className="text-sm text-zinc-600">
                {it.detail} · {formatDateTime(it.at)}
              </p>
            </>
          );
          return (
            <li key={i}>
              {it.to ? (
                <Link to={it.to} className="block px-5 py-3 hover:bg-zinc-50">
                  {body}
                </Link>
              ) : (
                <div className="px-5 py-3">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
      {items.length > limit ? (
        <div className="mt-3 text-center">
          <button onClick={() => setLimit(limit + 20)} className="btn-secondary">
            Ver mais
          </button>
        </div>
      ) : null}
    </section>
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
