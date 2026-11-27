import { Link } from "react-router";
import { Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api } from "../../lib/api";
import { formatDateTime } from "../../lib/format";
import { ProducerNav, Stat, useProducerOrg } from "./common";
import { reais } from "./EventSales";

export function Finance() {
  const orgState = useProducerOrg();
  const org = orgState.data;
  const { data, error, reload } = useLoad(async () => (org ? api.finance(org.id) : null), [org?.id]);

  if (orgState.error) return <LoadError message={orgState.error} retry={orgState.reload} />;
  if (error) return <LoadError message={error} retry={reload} />;
  if (!org || !data) return <Loading />;
  const t = data.totals;

  return (
    <div className="page">
      <ProducerNav org={org} />
      <h1 className="text-2xl font-bold tracking-tight">Financeiro</h1>
      <p className="mt-1 max-w-2xl text-sm text-zinc-600">
        Valores de pedidos pagos. Sua parte é repassada pelo gateway de pagamento para a sua conta de recebimento;
        no Pix ela fica disponível no mesmo dia e no cartão segue o prazo do gateway.
      </p>

      <div className="mt-6 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Sua parte" value={reais(t.net_cents)} hint={`${t.paid_orders} pedidos pagos`} />
        <Stat label="Pago pelos compradores" value={reais(t.gross_cents)} />
        <Stat label="Taxa de serviço" value={reais(t.fee_cents)} />
        <Stat
          label="Estornos"
          value={reais(t.refunded_cents)}
          hint={t.refunded_orders ? `${t.refunded_orders} pedido(s)` : "Nenhum"}
        />
      </div>

      {data.methods.length > 0 ? (
        <div className="mt-4 flex flex-wrap gap-x-8 gap-y-1 text-sm text-zinc-700">
          {data.methods.map((m) => (
            <span key={m.method}>
              {m.method === "pix" ? "Pix" : "Cartão"}: {reais(m.cents)} em {m.orders} pedido(s)
            </span>
          ))}
        </div>
      ) : null}

      <h2 className="mt-10 text-lg font-semibold tracking-tight">Por evento</h2>
      {data.events.length === 0 ? (
        <div className="mt-3">
          <Empty title="Nenhum evento ainda" />
        </div>
      ) : (
        <div className="card mt-3 overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-zinc-500">
              <tr className="border-b border-zinc-200">
                <th className="px-4 py-3 font-medium">Evento</th>
                <th className="px-4 py-3 text-right font-medium">Ingressos</th>
                <th className="px-4 py-3 text-right font-medium">Pago</th>
                <th className="px-4 py-3 text-right font-medium">Taxa</th>
                <th className="px-4 py-3 text-right font-medium">Estornos</th>
                <th className="px-4 py-3 text-right font-medium">Sua parte</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100">
              {data.events.map((e) => (
                <tr key={e.event_id}>
                  <td className="px-4 py-3">
                    <Link to={`/produtor/eventos/${e.event_id}/vendas`} className="font-medium hover:underline">
                      {e.title}
                    </Link>
                    <p className="text-xs text-zinc-500">{formatDateTime(e.starts_at)}</p>
                  </td>
                  <td className="px-4 py-3 text-right tabular-nums">{e.tickets_sold}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{reais(e.gross_cents)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{reais(e.fee_cents)}</td>
                  <td className="px-4 py-3 text-right tabular-nums">{e.refunded_cents ? reais(e.refunded_cents) : "—"}</td>
                  <td className="px-4 py-3 text-right font-medium tabular-nums">{reais(e.net_cents)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
