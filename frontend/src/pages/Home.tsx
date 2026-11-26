import { Link } from "react-router";
import { Empty, LoadError, Loading, useLoad } from "../components/ui";
import { api, type EventItem } from "../lib/api";
import { formatDateTime, money } from "../lib/format";

export function Home() {
  const { data, error, reload } = useLoad(() => api.publicEvents(), []);

  return (
    <>
      <section className="border-b border-zinc-200 bg-white">
        <div className="mx-auto max-w-5xl px-4 py-14 sm:py-20">
          <h1 className="max-w-2xl text-4xl font-bold tracking-tight sm:text-5xl">
            Ingressos para os eventos de Feira de Santana e região.
          </h1>
          <p className="mt-4 max-w-xl text-lg text-zinc-600">
            Compre pelo celular, receba seu ingresso na hora e entre com o QR Code.
          </p>
        </div>
      </section>

      <section className="page">
        <h2 className="text-xl font-semibold tracking-tight">Próximos eventos</h2>
        <div className="mt-4">
          {error ? (
            <LoadError message={error} retry={reload} />
          ) : !data ? (
            <Loading />
          ) : data.events.length === 0 ? (
            <Empty title="Nenhum evento à venda no momento">Os próximos eventos aparecem aqui.</Empty>
          ) : (
            <ul className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
              {data.events.map((e) => (
                <EventCard key={e.id} event={e} />
              ))}
            </ul>
          )}
        </div>
      </section>
    </>
  );
}

function EventCard({ event }: { event: EventItem }) {
  return (
    <li>
      <Link to={`/e/${event.slug}`} className="card group block overflow-hidden hover:shadow-md">
        {event.cover_image ? (
          <img src={event.cover_image} alt="" loading="lazy" className="aspect-video w-full object-cover" />
        ) : (
          <div className="flex aspect-video items-center justify-center bg-brand-50 px-6 text-center text-lg font-semibold text-brand-700">
            {event.title}
          </div>
        )}
        <div className="p-4">
          <p className="text-sm font-medium text-brand-700">{formatDateTime(event.starts_at)}</p>
          <h3 className="mt-1 line-clamp-2 font-semibold group-hover:underline">{event.title}</h3>
          <p className="mt-1 truncate text-sm text-zinc-600">
            {event.venue_name} · {event.city}
          </p>
          {event.min_price_cents != null ? (
            <p className="mt-3 text-sm font-medium">
              {event.min_price_cents === 0 ? "Gratuito" : `A partir de ${money(event.min_price_cents)}`}
            </p>
          ) : null}
        </div>
      </Link>
    </li>
  );
}
