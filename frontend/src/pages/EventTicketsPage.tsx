import { useState } from "react";
import { Link, useParams } from "react-router";
import { QrCode } from "../components/QrCode";
import { Badge, Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api } from "../lib/api";
import { formatDateTime } from "../lib/format";
import { ticketStatus } from "./OrderPage";

/** Todos os ingressos da pessoa para um evento: um QR Code grande por vez, para mostrar na portaria em sequência. */
export function EventTicketsPage() {
  const { eventId = "" } = useParams();
  const { data, error, reload } = useLoad(() => api.tickets(), []);
  const [i, setI] = useState(0);
  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;

  const mine = data.tickets.filter((t) => t.event.id === eventId);
  const valid = mine.filter((t) => t.status === "valid");
  const others = mine.filter((t) => t.status !== "valid");
  const ev = mine[0]?.event;

  if (!ev) {
    return (
      <div className="page max-w-md">
        <Empty title="Você não tem ingressos para este evento">
          <Link to="/conta" className="font-medium text-brand-600 hover:underline">
            Voltar para Minha conta
          </Link>
        </Empty>
      </div>
    );
  }

  const at = Math.min(i, Math.max(valid.length - 1, 0));
  const t = valid[at];

  return (
    <div className="page max-w-md">
      <Link to="/conta" className="text-sm font-medium text-brand-600 hover:underline">
        ← Minha conta
      </Link>
      <div className="mt-3">
        <Link to={`/e/${ev.slug}`} className="text-lg font-semibold hover:underline">
          {ev.title}
        </Link>
        <p className="text-sm text-zinc-600">
          {formatDateTime(ev.starts_at)} · {ev.venue_name}, {ev.city}
        </p>
      </div>

      {t ? (
        <div className="card mt-4 flex flex-col items-center gap-3 p-6 text-center">
          <div className="flex w-full items-center justify-between text-sm">
            <span className="font-medium">{t.description}</span>
            <span className="text-zinc-600">
              Ingresso {at + 1} de {valid.length}
            </span>
          </div>
          <QrCode value={t.code} size={240} label={`QR Code do ingresso ${at + 1} de ${valid.length}`} />
          <p className="font-mono text-xs break-all text-zinc-500">{t.code}</p>
          <p className="text-xs text-zinc-500">Cada QR Code vale para uma pessoa. Mostre um de cada vez na entrada.</p>

          {valid.length > 1 ? (
            <>
              <div className="mt-1 flex w-full gap-2">
                <button disabled={at === 0} onClick={() => setI(at - 1)} className="btn-secondary flex-1">
                  ← Anterior
                </button>
                <button disabled={at === valid.length - 1} onClick={() => setI(at + 1)} className="btn-primary flex-1">
                  Próximo →
                </button>
              </div>
              <div className="flex flex-wrap justify-center" aria-label="Escolher ingresso">
                {valid.map((v, n) => (
                  <button
                    key={v.id}
                    onClick={() => setI(n)}
                    aria-label={`Ingresso ${n + 1}`}
                    aria-current={n === at}
                    className="flex h-10 w-8 cursor-pointer items-center justify-center"
                  >
                    <span className={`h-2.5 w-2.5 rounded-full ${n === at ? "bg-brand-600" : "bg-zinc-300"}`} />
                  </button>
                ))}
              </div>
            </>
          ) : null}
          <Link to={`/ingressos/${t.id}`} className="text-sm font-medium text-brand-600 hover:underline">
            Transferir este ingresso
          </Link>
        </div>
      ) : (
        <p className="card mt-4 p-5 text-sm text-zinc-600">Nenhum ingresso válido para este evento.</p>
      )}

      {others.length > 0 ? (
        <ul className="card mt-4 divide-y divide-zinc-100">
          {others.map((o) => (
            <li key={o.id}>
              <Link to={`/ingressos/${o.id}`} className="flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-zinc-50">
                <div>
                  <p>{o.description}</p>
                  {o.used_at ? <p className="text-xs text-zinc-500">Entrada em {formatDateTime(o.used_at)}</p> : null}
                </div>
                <Badge tone={ticketStatus[o.status].tone}>{ticketStatus[o.status].label}</Badge>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
