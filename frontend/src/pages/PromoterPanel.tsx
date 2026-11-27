import { useState } from "react";
import { Badge, Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api, type Promoter } from "../lib/api";
import { formatDateTime, formatShortDateTime } from "../lib/format";
import { Stat } from "./producer/common";
import { reais } from "./producer/EventSales";

const saleStatus = {
  pending: { tone: "amber", label: "Pendente" },
  released: { tone: "green", label: "Liberada" },
  cancelled: { tone: "gray", label: "Cancelada (estorno)" },
} as const;

/** Painel de quem divulga eventos: links, vendas e comissões. */
export function PromoterPanel() {
  const { data, error, reload } = useLoad(() => api.myPromoter(), []);
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;

  const pending = data.promoters.reduce((n, p) => n + p.stats.pending_cents, 0);
  const released = data.promoters.reduce((n, p) => n + p.stats.released_cents, 0);
  const tickets = data.promoters.reduce((n, p) => n + p.stats.tickets, 0);

  return (
    <div className="page">
      <h1 className="text-2xl font-bold tracking-tight">Painel de promoter</h1>
      <p className="mt-1 max-w-2xl text-sm text-zinc-600">
        Divulgue seu link. Cada venda feita por ele conta para você. A comissão fica pendente até 7 dias depois do
        evento (prazo para estornos) e é paga diretamente pelo produtor.
      </p>

      {data.promoters.length === 0 ? (
        <div className="mt-6">
          <Empty title="Você ainda não é promoter de nenhum evento">
            Peça ao produtor para cadastrar você com o e-mail desta conta.
          </Empty>
        </div>
      ) : (
        <>
          <div className="mt-6 grid gap-3 sm:grid-cols-3">
            <Stat label="Ingressos vendidos" value={`${tickets}`} />
            <Stat label="Comissão pendente" value={reais(pending)} />
            <Stat label="Comissão liberada" value={reais(released)} />
          </div>

          <h2 className="mt-10 text-lg font-semibold tracking-tight">Seus links</h2>
          <ul className="mt-3 space-y-3">
            {data.promoters.map((p) => (
              <LinkCard key={p.id} promoter={p} />
            ))}
          </ul>

          <h2 className="mt-10 text-lg font-semibold tracking-tight">Vendas</h2>
          {data.sales.length === 0 ? (
            <div className="mt-3">
              <Empty title="Nenhuma venda pelo seu link ainda" />
            </div>
          ) : (
            <ul className="card mt-3 divide-y divide-zinc-200">
              {data.sales.map((s, i) => (
                <li key={i} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3 text-sm">
                  <div className="min-w-0">
                    <p className="font-medium">{s.event_title}</p>
                    <p className="text-zinc-600">
                      {formatShortDateTime(s.created_at)} · {s.buyer} · {s.tickets} ingresso(s) · {reais(s.base_cents)}
                    </p>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className="font-medium tabular-nums">{reais(s.amount_cents)}</span>
                    <Badge tone={saleStatus[s.status].tone}>{saleStatus[s.status].label}</Badge>
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

function LinkCard({ promoter: p }: { promoter: Promoter }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(p.link);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch {
      /* sem permissão para copiar */
    }
  }
  return (
    <li className="card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium">
            {p.event_title} {p.active ? null : <Badge tone="gray">Link desativado</Badge>}
          </p>
          <p className="text-sm text-zinc-600">
            {p.organizer_name} · {formatDateTime(p.event_starts_at)} · comissão de {(p.commission_bps / 100).toLocaleString("pt-BR")}%
          </p>
          <p className="mt-2 font-mono text-xs break-all text-zinc-600">{p.link}</p>
        </div>
        <button onClick={copy} className="btn-primary btn-sm">
          {copied ? "Link copiado" : "Copiar link"}
        </button>
      </div>
    </li>
  );
}
