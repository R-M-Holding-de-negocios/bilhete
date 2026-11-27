import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { FormError } from "../components/Form";
import { Badge, LoadError, Loading, useLoad } from "../components/ui";
import { api, errorMessage, type Order, type OrderStatus } from "../lib/api";
import { formatDateTime } from "../lib/format";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (cents: number) => brl.format(cents / 100);

export const orderStatusBadge: Record<OrderStatus, { tone: "gray" | "green" | "amber" | "red"; label: string }> = {
  pending: { tone: "amber", label: "Aguardando pagamento" },
  paid: { tone: "green", label: "Pago" },
  expired: { tone: "gray", label: "Prazo encerrado" },
  cancelled: { tone: "gray", label: "Cancelado" },
  refunded: { tone: "red", label: "Reembolsado" },
};

export function OrderPage() {
  const { id = "" } = useParams();
  const { data, error, reload, setData } = useLoad(() => api.order(id), [id]);
  const order = data?.order;

  // Enquanto aguarda pagamento, confere a situação de tempos em tempos.
  useEffect(() => {
    if (order?.status !== "pending") return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [order?.status, reload]);

  if (error && !order) return <LoadError message={error} retry={reload} />;
  if (!order) return <Loading />;
  const badge = orderStatusBadge[order.status];

  return (
    <div className="page max-w-2xl">
      <Link to="/conta" className="text-sm font-medium text-brand-600 hover:underline">
        ← Minha conta
      </Link>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Pedido</h1>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>

      <div className="card mt-6 p-5">
        <Link to={`/e/${order.event.slug}`} className="font-semibold hover:underline">
          {order.event.title}
        </Link>
        <p className="text-sm text-zinc-600">
          {formatDateTime(order.event.starts_at)} · {order.event.venue_name}, {order.event.city}
        </p>

        <ul className="mt-4 space-y-1 border-t border-zinc-200 pt-4 text-sm">
          {order.items?.map((it) => (
            <li key={it.description} className="flex justify-between gap-4">
              <span>
                {it.quantity} × {it.description}
              </span>
              <span className="tabular-nums">{money(it.quantity * it.unit_price_cents)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 border-t border-zinc-200 pt-3 text-sm text-zinc-700">
          {order.discount_cents > 0 ? <Row label="Desconto" value={`− ${money(order.discount_cents)}`} /> : null}
          {order.fee_payer === "buyer" && order.fee_cents > 0 ? (
            <Row label="Taxa de serviço" value={money(order.fee_cents)} />
          ) : null}
          <div className="flex justify-between pt-1 text-base font-semibold text-zinc-900">
            <dt>Total</dt>
            <dd>{order.total_cents === 0 ? "Gratuito" : money(order.total_cents)}</dd>
          </div>
        </dl>
      </div>

      {order.status === "pending" ? <Pending order={order} onChange={(o) => setData({ order: o })} /> : null}
      {order.status === "paid" ? <Tickets order={order} /> : null}
      {order.status === "expired" || order.status === "cancelled" ? (
        <div className="card mt-6 p-5">
          <p className="font-medium">
            {order.status === "expired"
              ? "O prazo para pagar terminou e os ingressos voltaram a ficar disponíveis."
              : "Este pedido foi cancelado e os ingressos voltaram a ficar disponíveis."}
          </p>
          <Link to={`/e/${order.event.slug}`} className="btn-primary mt-4">
            Comprar de novo
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function useCountdown(until: string): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function Pending({ order, onChange }: { order: Order; onChange: (o: Order) => void }) {
  const left = useCountdown(order.expires_at);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(action: () => Promise<{ order: Order }>) {
    setError(null);
    setBusy(true);
    try {
      onChange((await action()).order);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card mt-6 p-5">
      <h2 className="text-lg font-semibold tracking-tight">Pagamento</h2>
      <p className="mt-1 text-zinc-700">
        Seus ingressos estão reservados por <span className="font-semibold tabular-nums">{left}</span>.
      </p>
      <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">
        O pagamento por Pix e cartão ainda está sendo ligado. Por enquanto não é possível concluir compras pagas.
      </p>
      <div className="mt-4">
        <FormError message={error} />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {import.meta.env.DEV ? (
          <button disabled={busy} onClick={() => run(() => api.devPayOrder(order.id))} className="btn-primary">
            Simular pagamento (só em teste)
          </button>
        ) : null}
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm("Cancelar este pedido e liberar os ingressos?")) run(() => api.cancelOrder(order.id));
          }}
          className="btn-secondary"
        >
          Cancelar pedido
        </button>
      </div>
    </div>
  );
}

function Tickets({ order }: { order: Order }) {
  return (
    <div className="mt-6">
      <h2 className="text-lg font-semibold tracking-tight">Seus ingressos</h2>
      <ul className="mt-3 space-y-3">
        {order.tickets?.map((t, i) => (
          <li key={t.id} className="card flex items-center justify-between gap-4 p-4">
            <div>
              <p className="font-medium">{t.description}</p>
              <p className="text-sm text-zinc-600">
                Ingresso {i + 1} de {order.tickets?.length}
              </p>
            </div>
            <Badge tone={t.status === "valid" ? "green" : "gray"}>{t.status === "valid" ? "Válido" : "Utilizado"}</Badge>
          </li>
        ))}
      </ul>
      <p className="mt-3 text-sm text-zinc-600">O QR Code de cada ingresso aparecerá aqui e será enviado por e-mail.</p>
    </div>
  );
}
