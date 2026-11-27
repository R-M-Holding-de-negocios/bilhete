import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, type OrderStatus, type ProducerOrder } from "../../lib/api";
import { formatDateTime, formatShortDateTime } from "../../lib/format";
import { orderStatusBadge } from "../OrderPage";
import { ProducerNav, Stat, useProducerOrg } from "./common";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
export const reais = (cents: number) => brl.format(cents / 100);

const methodLabel = { pix: "Pix", card: "Cartão", free: "Gratuito", "": "—" } as const;

const filters: { status: OrderStatus | ""; label: string }[] = [
  { status: "", label: "Todos" },
  { status: "paid", label: "Pagos" },
  { status: "pending", label: "Aguardando" },
  { status: "refunded", label: "Estornados" },
  { status: "needs_refund", label: "Fora do prazo" },
  { status: "expired", label: "Vencidos" },
  { status: "cancelled", label: "Cancelados" },
];

export function EventSales() {
  const { id = "" } = useParams();
  const orgState = useProducerOrg();
  const org = orgState.data;
  const { data, error, reload } = useLoad(
    async () => (org ? { event: (await api.event(org.id, id)).event, sales: await api.sales(org.id, id) } : null),
    [org?.id, id],
  );

  if (orgState.error) return <LoadError message={orgState.error} retry={orgState.reload} />;
  if (error) return <LoadError message={error} retry={reload} />;
  if (!org || !data) return <Loading />;
  const { event, sales } = data;
  const t = sales.totals;
  const capacity = sales.lots.reduce((n, l) => n + l.quantity, 0);

  return (
    <div className="page">
      <ProducerNav org={org} />
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="truncate text-2xl font-bold tracking-tight">{event.title}</h1>
          <p className="text-sm text-zinc-600">
            {formatDateTime(event.starts_at)} · {event.venue_name}
          </p>
        </div>
        <div className="flex gap-2">
          {org.role === "admin" ? (
            <Link to={`/produtor/eventos/${event.id}`} className="btn-secondary">
              Editar evento
            </Link>
          ) : null}
          <button onClick={reload} className="btn-secondary">
            Atualizar
          </button>
        </div>
      </div>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Ingressos vendidos" value={`${t.tickets_sold}`} hint={`de ${capacity} à venda · ${t.paid_orders} pedidos`} />
        <Stat label="Pago pelos compradores" value={reais(t.gross_cents)} hint={t.discount_cents ? `${reais(t.discount_cents)} em cupons` : undefined} />
        <Stat
          label="Sua parte"
          value={reais(t.net_cents)}
          hint={`Taxa de serviço: ${reais(t.fee_cents)}${event.fee_payer === "buyer" ? " (paga pelo comprador)" : ""}`}
        />
        <Stat label="Entradas na portaria" value={`${t.checked_in}`} hint={`de ${t.tickets_sold} ingressos`} />
      </div>
      {t.pending_orders || t.refunded_orders || t.needs_refund ? (
        <p className="mt-3 text-sm text-zinc-600">
          {t.pending_orders ? `${t.pending_orders} pedido(s) aguardando pagamento agora. ` : ""}
          {t.refunded_orders ? `${t.refunded_orders} estornado(s), ${reais(t.refunded_cents)}. ` : ""}
          {t.needs_refund ? `${t.needs_refund} pago(s) fora do prazo aguardando devolução pela plataforma.` : ""}
        </p>
      ) : null}

      <h2 className="mt-10 text-lg font-semibold tracking-tight">Por lote</h2>
      {sales.lots.length === 0 ? (
        <div className="mt-3">
          <Empty title="Nenhum lote cadastrado" />
        </div>
      ) : (
        <div className="card mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-zinc-500">
              <tr className="border-b border-zinc-200">
                <th className="px-4 py-3 font-medium">Ingresso</th>
                <th className="px-4 py-3 text-right font-medium">Preço</th>
                <th className="px-4 py-3 font-medium">Vendidos</th>
                <th className="px-4 py-3 text-right font-medium">Reservados</th>
                <th className="px-4 py-3 text-right font-medium">Receita</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {sales.lots.map((l) => (
                <tr key={l.lot_id}>
                  <td className="px-4 py-3">
                    {l.ticket_type} · {l.lot}
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{l.price_cents ? reais(l.price_cents) : "Gratuito"}</td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-3">
                      <span className="w-16 tabular-nums">
                        {l.paid} / {l.quantity}
                      </span>
                      <div className="h-2 w-24 overflow-hidden rounded-full bg-zinc-100" aria-hidden>
                        <div className="h-full bg-brand-600" style={{ width: `${Math.min(100, (l.paid / l.quantity) * 100)}%` }} />
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{l.reserved || "—"}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{reais(l.revenue_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Orders orgId={org.id} eventId={event.id} />
    </div>
  );
}

function Orders({ orgId, eventId }: { orgId: string; eventId: string }) {
  const [status, setStatus] = useState<OrderStatus | "">("");
  const [q, setQ] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(q), 300);
    return () => clearTimeout(timer);
  }, [q]);
  const { data, error, reload } = useLoad(() => api.eventOrders(orgId, eventId, status, query), [orgId, eventId, status, query]);

  return (
    <section className="mt-10">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">Pedidos</h2>
        <a href={api.ordersCsvUrl(orgId, eventId)} className="btn-secondary btn-sm">
          Baixar planilha
        </a>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          className="input max-w-xs"
          placeholder="Buscar por nome ou e-mail"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        {filters.map((f) => (
          <button
            key={f.status}
            onClick={() => setStatus(f.status)}
            className={`cursor-pointer rounded-lg px-3 py-2 text-sm font-medium ${
              status === f.status ? "bg-brand-600 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
            }`}
          >
            {f.label}
          </button>
        ))}
      </div>
      <div className="mt-3">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.orders.length === 0 ? (
          <Empty title="Nenhum pedido encontrado" />
        ) : (
          <ul className="card divide-y divide-zinc-200">
            {data.orders.map((o) => (
              <OrderRow key={o.id} order={o} />
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function OrderRow({ order: o }: { order: ProducerOrder }) {
  const badge = orderStatusBadge[o.status];
  return (
    <li className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-5 py-4 text-sm">
      <div className="min-w-0">
        <p className="font-medium">{o.buyer_name}</p>
        <p className="truncate text-zinc-600">{o.buyer_email}</p>
        <p className="mt-1 text-zinc-700">{o.description}</p>
        <p className="mt-1 text-xs text-zinc-500">
          {formatShortDateTime(o.created_at)} · {methodLabel[o.method]}
          {o.coupon_code ? ` · cupom ${o.coupon_code}` : ""}
          {o.promoter ? ` · promoter ${o.promoter}` : ""}
          {o.checked_in ? ` · ${o.checked_in} entrada(s)` : ""}
        </p>
      </div>
      <div className="flex items-center gap-4">
        <div className="text-right">
          <p className="tabular-nums">{o.total_cents ? reais(o.total_cents) : "Gratuito"}</p>
          {o.status === "paid" && o.total_cents ? (
            <p className="text-xs text-zinc-500 tabular-nums">sua parte {reais(o.net_cents)}</p>
          ) : null}
        </div>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>
    </li>
  );
}
