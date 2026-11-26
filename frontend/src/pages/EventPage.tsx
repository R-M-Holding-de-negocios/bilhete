import { useEffect } from "react";
import { Link, useParams } from "react-router";
import { Badge, LoadError, Loading, useLoad } from "../components/ui";
import { ApiError, api, type PublicLot, type PublicTicketType } from "../lib/api";
import { formatDateTime, formatShortDateTime, money } from "../lib/format";

export function EventPage() {
  const { slug = "" } = useParams();
  const { data, error, reload } = useLoad(
    // "Não encontrado" é uma resposta válida, diferente de erro de conexão.
    () =>
      api.publicEvent(slug).catch((e) => {
        if (e instanceof ApiError && e.status === 404) return { event: null, ticket_types: [] };
        throw e;
      }),
    [slug],
  );

  const title = data?.event?.title;
  useEffect(() => {
    if (title) document.title = `${title} · Meu Bilhete`;
    return () => {
      document.title = "Meu Bilhete";
    };
  }, [title]);

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;
  if (!data.event) return <Missing />;

  const { event, ticket_types } = data;
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    `${event.venue_name}, ${event.address}, ${event.city} - ${event.state}`,
  )}`;

  return (
    <article className="page">
      {event.cover_image ? (
        <img src={event.cover_image} alt="" className="aspect-video max-h-96 w-full rounded-2xl object-cover" />
      ) : null}

      <div className="mt-6 grid gap-8 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <h1 className="text-3xl font-bold tracking-tight">{event.title}</h1>
          <p className="mt-1 text-sm text-zinc-600">Organizado por {event.organizer_name}</p>

          <dl className="mt-6 space-y-4">
            <div>
              <dt className="text-sm font-medium text-zinc-500">Quando</dt>
              <dd className="font-medium">
                {formatDateTime(event.starts_at)}
                {event.ends_at ? ` até ${formatDateTime(event.ends_at)}` : ""}
              </dd>
            </div>
            <div>
              <dt className="text-sm font-medium text-zinc-500">Onde</dt>
              <dd className="font-medium">{event.venue_name}</dd>
              <dd className="text-zinc-700">
                {event.address} · {event.city} - {event.state}
              </dd>
              <dd>
                <a href={mapsUrl} target="_blank" rel="noreferrer" className="text-sm font-medium text-brand-600 hover:underline">
                  Ver no mapa
                </a>
              </dd>
            </div>
          </dl>

          {event.description ? (
            <>
              <h2 className="mt-8 text-lg font-semibold tracking-tight">Sobre o evento</h2>
              <p className="mt-2 leading-relaxed whitespace-pre-line text-zinc-800">{event.description}</p>
            </>
          ) : null}
        </div>

        <aside className="lg:col-span-2">
          <div className="card p-5 lg:sticky lg:top-6">
            <h2 className="text-lg font-semibold tracking-tight">Ingressos</h2>
            <TicketList types={ticket_types} />
            {event.fee_payer === "buyer" ? (
              <p className="mt-4 text-xs text-zinc-500">Os preços não incluem a taxa de serviço.</p>
            ) : null}
          </div>
        </aside>
      </div>
    </article>
  );
}

function Missing() {
  return (
    <div className="page py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight">Evento não encontrado</h1>
      <p className="mt-2 text-zinc-600">Ele pode ter terminado ou saído do ar.</p>
      <Link to="/" className="btn-primary mt-6">
        Ver outros eventos
      </Link>
    </div>
  );
}

const lotLabel: Record<PublicLot["state"], { tone: "green" | "amber" | "gray" | "red"; text: string }> = {
  on_sale: { tone: "green", text: "À venda" },
  upcoming: { tone: "amber", text: "Em breve" },
  ended: { tone: "gray", text: "Encerrado" },
  sold_out: { tone: "red", text: "Esgotado" },
};

function TicketList({ types }: { types: PublicTicketType[] }) {
  const withLots = types.filter((t) => t.lots.length > 0);
  const anyOnSale = withLots.some((t) => t.lots.some((l) => l.state === "on_sale"));

  if (withLots.length === 0) return <p className="mt-3 text-sm text-zinc-600">Os ingressos ainda não estão disponíveis.</p>;

  return (
    <>
      <div className="mt-3 space-y-5">
        {withLots.map((t) => (
          <div key={t.id}>
            <h3 className="text-sm font-semibold text-zinc-500 uppercase">{t.name}</h3>
            <ul className="mt-2 space-y-2">
              {t.lots.map((l) => (
                <li
                  key={l.id}
                  className={`flex items-center justify-between gap-3 rounded-lg border border-zinc-200 px-3 py-2.5 ${
                    l.state === "on_sale" ? "" : "bg-zinc-50 text-zinc-500"
                  }`}
                >
                  <div>
                    <p className="font-medium">{l.name}</p>
                    <p className="text-sm">{money(l.price_cents)}</p>
                    {l.state === "upcoming" && l.sales_start ? (
                      <p className="text-xs">Vendas a partir de {formatShortDateTime(l.sales_start)}</p>
                    ) : null}
                  </div>
                  <Badge tone={lotLabel[l.state].tone}>{lotLabel[l.state].text}</Badge>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <button disabled className="btn-primary mt-5 w-full">
        {anyOnSale ? "Compra online disponível em breve" : "Vendas indisponíveis no momento"}
      </button>
    </>
  );
}
