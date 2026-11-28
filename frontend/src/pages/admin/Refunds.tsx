import { useState } from "react";
import { FormError } from "../../components/Form";
import { Badge, Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type AdminRefundRequest } from "../../lib/api";
import { formatShortDateTime, money } from "../../lib/format";

// ---------- Pedidos de cancelamento ----------

const refundStatus = {
  open: { tone: "amber", label: "Em análise" },
  approved: { tone: "green", label: "Aprovado" },
  rejected: { tone: "red", label: "Recusado" },
  withdrawn: { tone: "gray", label: "Desistiu" },
} as const;

export function AdminRefunds() {
  const [all, setAll] = useState(false);
  const { data, error, reload } = useLoad(() => api.adminRefundRequests(all), [all]);
  const filters: [boolean, string][] = [
    [false, `Em análise${data ? ` (${data.open})` : ""}`],
    [true, "Todos"],
  ];

  return (
    <div className="mt-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          {filters.map(([value, label]) => (
            <button
              key={String(value)}
              onClick={() => setAll(value)}
              className={`cursor-pointer rounded-lg px-3 py-2 text-sm font-medium ${
                all === value ? "bg-brand-600 text-white" : "bg-white text-zinc-700 hover:bg-zinc-100"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <p className="max-w-md text-xs text-zinc-500">
          A regra de quem tem direito ainda não foi definida (PENDENCIAS N8). Até lá, vale o que dizem os Termos: até 7 dias
          depois da compra e antes do evento; taxa de serviço não devolvida, salvo evento cancelado.
        </p>
      </div>
      <div className="mt-4">
        {error ? (
          <LoadError message={error} retry={reload} />
        ) : !data ? (
          <Loading />
        ) : data.requests.length === 0 ? (
          <Empty title={all ? "Nenhum pedido de cancelamento" : "Nenhum pedido de cancelamento em análise"} />
        ) : (
          <ul className="card divide-y divide-zinc-200">
            {data.requests.map((r) => (
              <RefundRow key={r.id} req={r} onChange={reload} />
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}

const day = 864e5;

function RefundRow({ req: r, onChange }: { req: AdminRefundRequest; onChange: () => void }) {
  const [response, setResponse] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sincePaid = r.paid_at ? Math.floor((new Date(r.created_at).getTime() - new Date(r.paid_at).getTime()) / day) : null;
  const toEvent = Math.ceil((new Date(r.event_starts_at).getTime() - Date.now()) / day);
  const badge = refundStatus[r.status];

  async function decide(action: () => Promise<unknown>) {
    setError(null);
    setBusy(true);
    try {
      await action();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  function approve() {
    if (window.confirm(`Aprovar e devolver ${money(r.total_cents)} para ${r.buyer_name}? Os ingressos serão cancelados.`)) {
      decide(() => api.adminApproveRefund(r.id, response));
    }
  }

  return (
    <li className="px-5 py-4 text-sm">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {r.event_title} <span className="font-normal text-zinc-500">· {r.organizer}</span>
          </p>
          <p className="text-zinc-600">
            {r.buyer_name} · {r.buyer_email}
          </p>
          <p className="font-mono text-xs text-zinc-500">
            {r.order_id} · pedido em {formatShortDateTime(r.created_at)}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={badge.tone}>{badge.label}</Badge>
          <span className="font-medium tabular-nums">{money(r.total_cents)}</span>
        </div>
      </div>

      <dl className="mt-3 grid gap-x-6 gap-y-1 text-xs text-zinc-600 sm:grid-cols-2">
        <div>
          <dt className="inline">Compra paga: </dt>
          <dd className="inline">
            {r.paid_at ? formatShortDateTime(r.paid_at) : "—"}
            {sincePaid !== null ? (
              <span className={sincePaid > 7 ? "font-medium text-red-700" : ""}>
                {" "}
                (pediu {sincePaid === 0 ? "no mesmo dia" : `${sincePaid} dia(s) depois`})
              </span>
            ) : null}
          </dd>
        </div>
        <div>
          <dt className="inline">Evento: </dt>
          <dd className="inline">
            {formatShortDateTime(r.event_starts_at)} ({toEvent > 0 ? `daqui a ${toEvent} dia(s)` : "já começou"})
          </dd>
        </div>
        <div>
          <dt className="inline">Ingressos: </dt>
          <dd className={`inline ${r.tickets_used > 0 ? "font-medium text-red-700" : ""}`}>
            {r.tickets} ({r.tickets_used} usado(s))
          </dd>
        </div>
        <div>
          <dt className="inline">Pagamento: </dt>
          <dd className="inline">
            {r.method === "pix" ? "Pix" : r.method === "card" ? "Cartão" : "Gratuito"}
            {r.fee_payer === "buyer" && r.fee_cents > 0 ? ` · taxa de serviço ${money(r.fee_cents)}` : ""}
          </dd>
        </div>
      </dl>

      <p className="mt-3 rounded-lg bg-zinc-50 px-3 py-2">
        <span className="text-zinc-500">Motivo do comprador:</span> {r.reason}
      </p>
      {r.status !== "open" && r.response ? (
        <p className="mt-2 text-zinc-600">
          <span className="text-zinc-500">Resposta{r.decided_by ? ` de ${r.decided_by}` : ""}:</span> {r.response}
        </p>
      ) : null}

      {r.status === "open" ? (
        <div className="mt-3 space-y-2">
          <textarea
            aria-label="Mensagem para o comprador"
            className="input"
            rows={2}
            maxLength={500}
            placeholder="Mensagem para o comprador (obrigatória para recusar)"
            value={response}
            onChange={(e) => setResponse(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <button disabled={busy} onClick={approve} className="btn-primary">
              Aprovar e estornar
            </button>
            <button
              disabled={busy || response.trim().length < 5}
              onClick={() => decide(() => api.adminRejectRefund(r.id, response))}
              className="btn-secondary"
            >
              Recusar
            </button>
          </div>
        </div>
      ) : null}
      {error ? (
        <div className="mt-3">
          <FormError message={error} />
        </div>
      ) : null}
    </li>
  );
}
