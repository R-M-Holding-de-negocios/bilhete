import { Link } from "react-router";
import { Badge, Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { orderStatusBadge } from "./OrderPage";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

export function Account() {
  const { user } = useAuth();
  const { data, error, reload } = useLoad(
    async () => ({ tickets: (await api.tickets()).tickets, orders: (await api.orders()).orders }),
    [],
  );
  if (!user) return null;

  return (
    <div className="page">
      <h1 className="text-2xl font-bold tracking-tight">Minha conta</h1>
      <p className="mt-1 text-zinc-600">
        {user.name} · {user.email}
      </p>

      {error ? (
        <LoadError message={error} retry={reload} />
      ) : !data ? (
        <Loading />
      ) : (
        <>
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
                {data.tickets.map((t) => (
                  <li key={t.id}>
                    <Link to={`/pedidos/${t.order_id}`} className="card flex items-start justify-between gap-3 p-4 hover:bg-zinc-50">
                      <div className="min-w-0">
                        <p className="truncate font-medium">{t.event.title}</p>
                        <p className="text-sm text-zinc-600">{formatDateTime(t.event.starts_at)}</p>
                        <p className="mt-1 text-sm">{t.description}</p>
                      </div>
                      <Badge tone={t.status === "valid" ? "green" : "gray"}>
                        {t.status === "valid" ? "Válido" : "Utilizado"}
                      </Badge>
                    </Link>
                  </li>
                ))}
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
