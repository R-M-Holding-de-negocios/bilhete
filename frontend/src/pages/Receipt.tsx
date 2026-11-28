import { Link, useParams } from "react-router";
import { LoadError, Loading, useLoad } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime, formatDocument } from "../lib/format";
import { orderStatusBadge } from "./OrderPage";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (cents: number) => brl.format(cents / 100);
const methodLabel = { pix: "Pix", card: "Cartão de crédito" } as const;

/** Comprovante de compra para imprimir ou salvar em PDF. Não é nota fiscal. */
export function Receipt() {
  const { id = "" } = useParams();
  const { user } = useAuth();
  const { data, error, reload } = useLoad(() => api.order(id), [id]);
  const order = data?.order;
  if (error && !order) return <LoadError message={error} retry={reload} />;
  if (!order || !user) return <Loading />;

  if (order.status !== "paid" && order.status !== "refunded") {
    return (
      <div className="page max-w-2xl">
        <p>O comprovante fica disponível depois que o pagamento é confirmado.</p>
        <Link to={`/pedidos/${order.id}`} className="btn-secondary mt-4">
          Voltar ao pedido
        </Link>
      </div>
    );
  }

  const p = order.payment;
  return (
    <div className="page max-w-2xl print:max-w-none print:p-0">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3 print:hidden">
        <Link to={`/pedidos/${order.id}`} className="text-sm font-medium text-brand-600 hover:underline">
          ← Voltar ao pedido
        </Link>
        <button onClick={() => window.print()} className="btn-primary">
          Imprimir ou salvar em PDF
        </button>
      </div>

      <article className="card p-6 print:border-0 print:shadow-none">
        <header className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-200 pb-4">
          <div>
            <p className="text-lg font-bold tracking-tight text-brand-600">Ticket Foco</p>
            <h1 className="mt-1 text-xl font-semibold">Comprovante de compra</h1>
          </div>
          <div className="text-right text-sm text-zinc-600">
            <p>Pedido {order.id.slice(0, 8).toUpperCase()}</p>
            {order.paid_at ? <p>Pago em {formatDateTime(order.paid_at)}</p> : null}
            {order.status === "refunded" ? <p className="font-medium text-red-700">{orderStatusBadge.refunded.label}</p> : null}
          </div>
        </header>

        <dl className="grid gap-4 border-b border-zinc-200 py-4 text-sm sm:grid-cols-2">
          <div>
            <dt className="text-zinc-500">Comprador</dt>
            <dd className="font-medium">{user.name}</dd>
            <dd>{user.email}</dd>
          </div>
          <div>
            <dt className="text-zinc-500">Vendido por</dt>
            <dd className="font-medium">{order.seller?.name}</dd>
            {order.seller?.cnpj ? (
              <dd>
                {order.seller.legal_name} · CNPJ {formatDocument("cnpj", order.seller.cnpj)}
              </dd>
            ) : null}
          </div>
          <div className="sm:col-span-2">
            <dt className="text-zinc-500">Evento</dt>
            <dd className="font-medium">{order.event.title}</dd>
            <dd>
              {formatDateTime(order.event.starts_at)} · {order.event.venue_name}, {order.event.city}
            </dd>
          </div>
        </dl>

        <table className="mt-4 w-full text-sm">
          <thead>
            <tr className="text-left text-zinc-500">
              <th className="pb-2 font-normal">Ingresso</th>
              <th className="pb-2 text-right font-normal">Qtd.</th>
              <th className="pb-2 text-right font-normal">Preço</th>
              <th className="pb-2 text-right font-normal">Total</th>
            </tr>
          </thead>
          <tbody>
            {order.items?.map((it) => (
              <tr key={it.description} className="border-t border-zinc-100">
                <td className="py-2">{it.description}</td>
                <td className="py-2 text-right tabular-nums">{it.quantity}</td>
                <td className="py-2 text-right tabular-nums">{money(it.unit_price_cents)}</td>
                <td className="py-2 text-right tabular-nums">{money(it.quantity * it.unit_price_cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <dl className="mt-3 ml-auto max-w-xs space-y-1 border-t border-zinc-200 pt-3 text-sm">
          <Row label="Ingressos" value={money(order.subtotal_cents)} />
          {order.discount_cents > 0 ? <Row label="Desconto" value={`− ${money(order.discount_cents)}`} /> : null}
          {order.fee_payer === "buyer" && order.fee_cents > 0 ? <Row label="Taxa de serviço" value={money(order.fee_cents)} /> : null}
          <div className="flex justify-between pt-1 text-base font-semibold">
            <dt>Total pago</dt>
            <dd className="tabular-nums">{order.total_cents === 0 ? "Gratuito" : money(order.total_cents)}</dd>
          </div>
          {p && order.total_cents > 0 ? <Row label="Forma de pagamento" value={methodLabel[p.method]} /> : null}
        </dl>

        <p className="mt-6 border-t border-zinc-200 pt-4 text-xs text-zinc-500">
          Este documento comprova a compra na plataforma Ticket Foco. Não é nota fiscal.
          {order.status === "refunded" ? " O valor deste pedido foi devolvido e os ingressos foram cancelados." : ""}
        </p>
      </article>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4">
      <dt className="text-zinc-600">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}
