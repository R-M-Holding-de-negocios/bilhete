import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate } from "react-router";
import { api, errorMessage, type CartItem, type EventItem, type PublicLot, type PublicTicketType, type Quote } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatShortDateTime, money } from "../lib/format";
import { FormError } from "./Form";
import { Badge } from "./ui";

const MAX_PER_ORDER = 10;

const lotLabel: Record<Exclude<PublicLot["state"], "on_sale">, { tone: "amber" | "gray" | "red"; text: string }> = {
  upcoming: { tone: "amber", text: "Em breve" },
  ended: { tone: "gray", text: "Encerrado" },
  sold_out: { tone: "red", text: "Esgotado" },
};

// Promoter que trouxe a pessoa (link ?p=codigo). Vale por 7 dias para aquele evento.
const PROMOTER_TTL = 7 * 24 * 3600 * 1000;

export function rememberPromoter(eventId: string, code: string) {
  try {
    localStorage.setItem(`promoter:${eventId}`, JSON.stringify({ code, at: Date.now() }));
  } catch {
    /* armazenamento indisponível: segue sem promoter */
  }
}

function promoterFor(eventId: string): string {
  try {
    const saved = JSON.parse(localStorage.getItem(`promoter:${eventId}`) ?? "null") as { code: string; at: number } | null;
    if (saved && Date.now() - saved.at < PROMOTER_TTL) return saved.code;
  } catch {
    /* valor inválido */
  }
  return "";
}

type Saved = { qty: Record<string, number>; coupon: string };

// A seleção sobrevive à ida até a tela de login.
function loadSaved(key: string): Saved {
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as Saved | null;
    if (saved && typeof saved.qty === "object") return saved;
  } catch {
    /* seleção salva inválida: começa vazio */
  }
  return { qty: {}, coupon: "" };
}

export function Cart({ event, types }: { event: EventItem; types: PublicTicketType[] }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const storageKey = `cart:${event.id}`;

  const onSale = useMemo(
    () => new Set(types.flatMap((t) => t.lots.filter((l) => l.state === "on_sale").map((l) => l.id))),
    [types],
  );
  const [qty, setQty] = useState<Record<string, number>>(() => {
    const saved = loadSaved(storageKey).qty;
    return Object.fromEntries(Object.entries(saved).filter(([id, n]) => onSale.has(id) && n > 0));
  });
  const [coupon, setCoupon] = useState(() => loadSaved(storageKey).coupon);
  const [appliedCoupon, setAppliedCoupon] = useState(coupon);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const items: CartItem[] = useMemo(
    () => Object.entries(qty).filter(([, n]) => n > 0).map(([lot_id, quantity]) => ({ lot_id, quantity })),
    [qty],
  );
  const total = items.reduce((sum, i) => sum + i.quantity, 0);

  useEffect(() => {
    sessionStorage.setItem(storageKey, JSON.stringify({ qty, coupon: appliedCoupon }));
  }, [storageKey, qty, appliedCoupon]);

  // Recalcula o preço no servidor a cada mudança, com uma pequena espera para não disparar a cada clique.
  useEffect(() => {
    if (items.length === 0) {
      setQuote(null);
      setError(null);
      return;
    }
    let alive = true;
    const timer = setTimeout(() => {
      api
        .quote(event.id, items, appliedCoupon)
        .then((r) => {
          if (!alive) return;
          setQuote(r.quote);
          setError(null);
        })
        .catch((e) => {
          if (!alive) return;
          setQuote(null);
          setError(errorMessage(e));
        });
    }, 250);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [event.id, items, appliedCoupon]);

  function change(lotId: string, delta: number) {
    setQty((q) => {
      const next = Math.max(0, (q[lotId] ?? 0) + delta);
      if (delta > 0 && total >= MAX_PER_ORDER) return q;
      return { ...q, [lotId]: next };
    });
  }

  async function buy() {
    if (!user) {
      navigate("/entrar", { state: { from: location.pathname } });
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const { order } = await api.createOrder(event.id, items, appliedCoupon, promoterFor(event.id));
      sessionStorage.removeItem(storageKey);
      navigate(`/pedidos/${order.id}`);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(false);
    }
  }

  const withLots = types.filter((t) => t.lots.length > 0);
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
                  {l.state === "on_sale" ? (
                    <Stepper
                      label={`${t.name}, ${l.name}`}
                      value={qty[l.id] ?? 0}
                      canAdd={total < MAX_PER_ORDER}
                      onChange={(d) => change(l.id, d)}
                    />
                  ) : (
                    <Badge tone={lotLabel[l.state].tone}>{lotLabel[l.state].text}</Badge>
                  )}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>

      {onSale.size === 0 ? (
        <p className="mt-5 text-sm text-zinc-600">Nenhum ingresso à venda no momento.</p>
      ) : (
        <>
          {total > 0 ? (
            <form
              className="mt-5 flex items-end gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                setAppliedCoupon(coupon.trim());
              }}
            >
              <label className="flex-1">
                <span className="mb-1 block text-sm font-medium text-zinc-800">Cupom de desconto</span>
                <input
                  className="input uppercase"
                  maxLength={30}
                  value={coupon}
                  onChange={(e) => setCoupon(e.target.value)}
                />
              </label>
              <button type="submit" className="btn-secondary">
                Aplicar
              </button>
            </form>
          ) : null}

          {quote ? (
            <dl className="mt-5 space-y-1 border-t border-zinc-200 pt-4 text-sm">
              <Row label={`Ingressos (${total})`} value={money2(quote.subtotal_cents)} />
              {quote.discount_cents > 0 ? (
                <Row label={`Cupom ${quote.coupon_code}`} value={`− ${money2(quote.discount_cents)}`} />
              ) : null}
              {quote.fee_payer === "buyer" && quote.fee_cents > 0 ? (
                <Row label="Taxa de serviço" value={money2(quote.fee_cents)} />
              ) : null}
              <div className="flex justify-between pt-2 text-base font-semibold">
                <dt>Total</dt>
                <dd>{quote.total_cents === 0 ? "Gratuito" : money2(quote.total_cents)}</dd>
              </div>
            </dl>
          ) : null}

          <div className="mt-4">
            <FormError message={error} />
          </div>
          <button disabled={total === 0 || busy || (!quote && total > 0)} onClick={buy} className="btn-primary mt-4 w-full">
            {busy
              ? "Reservando…"
              : total === 0
                ? "Escolha seus ingressos"
                : user
                  ? "Continuar para o pagamento"
                  : "Entrar para comprar"}
          </button>
          <p className="mt-2 text-center text-xs text-zinc-500">Até {MAX_PER_ORDER} ingressos por pedido.</p>
        </>
      )}
    </>
  );
}

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money2 = (cents: number) => brl.format(cents / 100);

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between text-zinc-700">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function Stepper({
  label,
  value,
  canAdd,
  onChange,
}: {
  label: string;
  value: number;
  canAdd: boolean;
  onChange: (delta: number) => void;
}) {
  const btn = "flex size-9 cursor-pointer items-center justify-center rounded-lg border border-zinc-300 text-lg font-medium hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-40";
  return (
    <div className="flex items-center gap-2">
      <button type="button" className={btn} disabled={value === 0} aria-label={`Remover um ingresso: ${label}`} onClick={() => onChange(-1)}>
        −
      </button>
      <span className="w-6 text-center font-medium tabular-nums" aria-live="polite">
        {value}
      </span>
      <button type="button" className={btn} disabled={!canAdd} aria-label={`Adicionar um ingresso: ${label}`} onClick={() => onChange(1)}>
        +
      </button>
    </div>
  );
}
