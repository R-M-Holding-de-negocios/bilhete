import { useEffect } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import { Cart, rememberPromoter } from "../components/Cart";
import { LoadError, Loading, useLoad } from "../components/ui";
import { ApiError, api } from "../lib/api";
import { formatDateTime } from "../lib/format";

export function EventPage() {
  const { slug = "" } = useParams();
  const { data, error, reload } = useLoad(
    // "Não encontrado" é uma resposta válida, diferente de erro de conexão.
    () =>
      api.publicEvent(slug).catch((e) => {
        if (e instanceof ApiError && e.status === 404)
          return { event: null, ticket_types: [] };
        throw e;
      }),
    [slug],
  );

  // Link de promoter (?p=codigo): guarda para o pedido.
  const [params] = useSearchParams();
  const promoterCode = params.get("p");
  const eventId = data?.event?.id;
  useEffect(() => {
    if (eventId && promoterCode && /^[a-z0-9-]{3,30}$/i.test(promoterCode))
      rememberPromoter(eventId, promoterCode.toLowerCase());
  }, [eventId, promoterCode]);

  const title = data?.event?.title;
  useEffect(() => {
    if (title) document.title = `${title} · Ticket Foco`;
    return () => {
      document.title = "Ticket Foco";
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
        <img
          src={event.cover_image}
          alt=""
          className="aspect-video max-h-96 w-full rounded-2xl object-cover"
        />
      ) : null}

      <div className="mt-6 grid gap-8 lg:grid-cols-5">
        <div className="lg:col-span-3">
          {event.status === "cancelled" ? (
            <div
              role="alert"
              className="mb-4 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-red-900"
            >
              <p className="font-semibold">Este evento foi cancelado</p>
              <p className="mt-1 text-sm">
                Motivo informado pelo produtor: {event.cancel_reason}
              </p>
              <p className="mt-1 text-sm">
                Quem comprou recebe o valor de volta automaticamente, com a taxa
                de serviço, e um e-mail de confirmação.
              </p>
            </div>
          ) : null}
          <h1
            className={`text-3xl font-bold tracking-tight ${event.status === "cancelled" ? "text-zinc-500 line-through" : ""}`}
          >
            {event.title}
          </h1>
          <p className="mt-1 text-sm text-zinc-600">
            Organizado por {event.organizer_name}
          </p>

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
                <a
                  href={mapsUrl}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sm font-medium text-brand-600 hover:underline"
                >
                  Ver no mapa
                </a>
              </dd>
            </div>
          </dl>

          {event.description ? (
            <>
              <h2 className="mt-8 text-lg font-semibold tracking-tight">
                Sobre o evento
              </h2>
              <p className="mt-2 leading-relaxed whitespace-pre-line text-zinc-800">
                {event.description}
              </p>
            </>
          ) : null}
        </div>

        {event.status !== "cancelled" ? (
          <aside className="lg:col-span-2">
            <div className="card p-5 lg:sticky lg:top-6">
              <h2 className="text-lg font-semibold tracking-tight">
                Ingressos
              </h2>
              <Cart event={event} types={ticket_types} />
            </div>
          </aside>
        ) : null}
      </div>
    </article>
  );
}

function Missing() {
  return (
    <div className="page py-24 text-center">
      <h1 className="text-2xl font-bold tracking-tight">
        Evento não encontrado
      </h1>
      <p className="mt-2 text-zinc-600">
        Ele pode ter terminado ou saído do ar.
      </p>
      <Link to="/" className="btn-primary mt-6">
        Ver outros eventos
      </Link>
    </div>
  );
}
