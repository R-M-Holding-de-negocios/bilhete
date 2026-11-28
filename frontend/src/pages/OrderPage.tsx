import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Field, FormError } from "../components/Form";
import { QrCode } from "../components/QrCode";
import { Badge, LoadError, Loading, useLoad } from "../components/ui";
import { api, errorMessage, type Order, type OrderStatus, type Payment, type PaymentMethod } from "../lib/api";
import { useAuth } from "../lib/auth";
import { formatDateTime } from "../lib/format";
import { RefundBox } from "./RefundBox";

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (cents: number) => brl.format(cents / 100);

export const orderStatusBadge: Record<OrderStatus, { tone: "gray" | "green" | "amber" | "red"; label: string }> = {
  pending: { tone: "amber", label: "Aguardando pagamento" },
  paid: { tone: "green", label: "Pago" },
  expired: { tone: "gray", label: "Prazo encerrado" },
  cancelled: { tone: "gray", label: "Cancelado" },
  refunded: { tone: "red", label: "Reembolsado" },
  needs_refund: { tone: "red", label: "Pagamento fora do prazo" },
};

export function OrderPage() {
  const { id = "" } = useParams();
  const { data, error, reload, setData } = useLoad(() => api.order(id), [id]);
  const order = data?.order;

  // Enquanto aguarda pagamento, confere a situação de tempos em tempos.
  useEffect(() => {
    if (order?.status !== "pending") return;
    const timer = setInterval(reload, 5000);
    return () => clearInterval(timer);
  }, [order?.status, reload]);

  if (error && !order) return <LoadError message={error} retry={reload} />;
  if (!order) return <Loading />;
  const badge = orderStatusBadge[order.status];

  return (
    <div className="page max-w-2xl">
      <Link to="/conta" className="text-sm font-medium text-brand-600 hover:underline">
        ← Minha conta
      </Link>
      <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-bold tracking-tight">Pedido</h1>
        <Badge tone={badge.tone}>{badge.label}</Badge>
      </div>

      <div className="card mt-6 p-5">
        <Link to={`/e/${order.event.slug}`} className="font-semibold hover:underline">
          {order.event.title}
        </Link>
        <p className="text-sm text-zinc-600">
          {formatDateTime(order.event.starts_at)} · {order.event.venue_name}, {order.event.city}
        </p>

        <ul className="mt-4 space-y-1 border-t border-zinc-200 pt-4 text-sm">
          {order.items?.map((it) => (
            <li key={it.description} className="flex justify-between gap-4">
              <span>
                {it.quantity} × {it.description}
              </span>
              <span className="tabular-nums">{money(it.quantity * it.unit_price_cents)}</span>
            </li>
          ))}
        </ul>
        <dl className="mt-3 space-y-1 border-t border-zinc-200 pt-3 text-sm text-zinc-700">
          {order.discount_cents > 0 ? <Row label="Desconto" value={`− ${money(order.discount_cents)}`} /> : null}
          {order.fee_payer === "buyer" && order.fee_cents > 0 ? (
            <Row label="Taxa de serviço" value={money(order.fee_cents)} />
          ) : null}
          <div className="flex justify-between pt-1 text-base font-semibold text-zinc-900">
            <dt>Total</dt>
            <dd>{order.total_cents === 0 ? "Gratuito" : money(order.total_cents)}</dd>
          </div>
        </dl>
        {order.status === "paid" || order.status === "refunded" ? (
          <Link to={`/pedidos/${order.id}/comprovante`} className="mt-4 inline-block text-sm font-medium text-brand-600 hover:underline">
            Ver comprovante da compra
          </Link>
        ) : null}
      </div>

      {order.status === "pending" ? <Pending order={order} onChange={(o) => setData({ order: o })} /> : null}
      {order.status === "paid" ? <Tickets order={order} /> : null}
      {order.status === "paid" || order.status === "refunded" ? <RefundBox order={order} onChange={reload} /> : null}
      {order.status === "needs_refund" ? (
        <div className="card mt-6 p-5">
          <p className="font-medium">Seu pagamento chegou depois do prazo da reserva e os ingressos já tinham esgotado.</p>
          <p className="mt-1 text-sm text-zinc-600">
            Nenhum ingresso foi emitido. Nossa equipe vai devolver o valor pago pelo mesmo meio de pagamento.
          </p>
        </div>
      ) : null}
      {order.status === "refunded" ? (
        <div className="card mt-6 p-5">
          <p className="font-medium">O valor deste pedido foi devolvido e os ingressos foram cancelados.</p>
        </div>
      ) : null}
      {order.status === "expired" || order.status === "cancelled" ? (
        <div className="card mt-6 p-5">
          <p className="font-medium">
            {order.status === "expired"
              ? "O prazo para pagar terminou e os ingressos voltaram a ficar disponíveis."
              : "Este pedido foi cancelado e os ingressos voltaram a ficar disponíveis."}
          </p>
          <Link to={`/e/${order.event.slug}`} className="btn-primary mt-4">
            Comprar de novo
          </Link>
        </div>
      ) : null}
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between">
      <dt>{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  );
}

function useCountdown(until: string): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const left = Math.max(0, Math.floor((new Date(until).getTime() - now) / 1000));
  return `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
}

function Pending({ order, onChange }: { order: Order; onChange: (o: Order) => void }) {
  const left = useCountdown(order.expires_at);
  const { user, refresh } = useAuth();
  const [payment, setPayment] = useState<Payment | null>(
    order.payment && order.payment.status === "pending" ? order.payment : null,
  );
  const [method, setMethod] = useState<PaymentMethod>(order.payment?.method ?? "pix");
  const [cpf, setCpf] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const needsCpf = !user?.has_cpf;

  async function pay() {
    setError(null);
    setBusy(true);
    try {
      const p = (await api.payOrder(order.id, method, cpf)).payment;
      setPayment(p);
      if (needsCpf) await refresh();
      if (p.method === "card" && p.invoice_url) window.open(p.invoice_url, "_blank", "noopener");
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  async function run(action: () => Promise<{ order: Order }>) {
    setError(null);
    setBusy(true);
    try {
      onChange((await action()).order);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card mt-6 p-5">
      <h2 className="text-lg font-semibold tracking-tight">Pagamento</h2>
      <p className="mt-1 text-zinc-700">
        Seus ingressos estão reservados por <span className="font-semibold tabular-nums">{left}</span>.
      </p>

      {!payment ? (
        <div className="mt-4 space-y-4">
          <fieldset>
            <legend className="mb-2 text-sm font-medium text-zinc-800">Como você quer pagar?</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {(["pix", "card"] as const).map((m) => (
                <label
                  key={m}
                  className={`flex cursor-pointer items-center gap-3 rounded-xl border px-4 py-3 ${
                    method === m ? "border-brand-600 bg-brand-50" : "border-zinc-300 bg-white"
                  }`}
                >
                  <input type="radio" name="method" checked={method === m} onChange={() => setMethod(m)} />
                  <span>
                    <span className="block font-medium">{m === "pix" ? "Pix" : "Cartão de crédito"}</span>
                    <span className="block text-xs text-zinc-600">
                      {m === "pix" ? "Aprovação na hora" : "Você paga na página segura do Asaas"}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {needsCpf ? (
            <Field
              label="CPF de quem está pagando"
              hint="Exigido pelo banco para emitir a cobrança. Pedimos só uma vez."
              inputMode="numeric"
              autoComplete="off"
              placeholder="000.000.000-00"
              value={cpf}
              onChange={(e) => setCpf(e.target.value)}
            />
          ) : null}
          <button disabled={busy || (needsCpf && cpf.trim() === "")} onClick={pay} className="btn-primary w-full sm:w-auto">
            {busy ? "Aguarde…" : method === "pix" ? "Gerar Pix" : "Pagar com cartão"}
          </button>
        </div>
      ) : payment.method === "pix" ? (
        <PixBox payment={payment} />
      ) : (
        <div className="mt-4 space-y-3">
          {payment.invoice_url ? (
            <>
              <p className="text-sm text-zinc-700">
                Conclua o pagamento na página do Asaas. Esta tela atualiza sozinha quando o pagamento for aprovado.
              </p>
              <a href={payment.invoice_url} target="_blank" rel="noopener" className="btn-primary">
                Abrir página de pagamento
              </a>
            </>
          ) : (
            <p className="text-sm text-zinc-700">Pagamento com cartão simulado (ambiente de teste).</p>
          )}
        </div>
      )}

      <div className="mt-4">
        <FormError message={error} />
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        {payment ? (
          <button disabled={busy} onClick={() => setPayment(null)} className="btn-secondary">
            Pagar de outro jeito
          </button>
        ) : null}
        {payment?.provider === "fake" || (!payment && import.meta.env.DEV) ? (
          <button disabled={busy} onClick={() => run(() => api.devPayOrder(order.id))} className="btn-secondary">
            Simular pagamento (só em teste)
          </button>
        ) : null}
        <button
          disabled={busy}
          onClick={() => {
            if (window.confirm("Cancelar este pedido e liberar os ingressos?")) run(() => api.cancelOrder(order.id));
          }}
          className="btn-secondary"
        >
          Cancelar pedido
        </button>
      </div>
    </div>
  );
}

function PixBox({ payment }: { payment: Payment }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(payment.pix_payload);
      setCopied(true);
      setTimeout(() => setCopied(false), 3000);
    } catch {
      /* navegador sem permissão: a pessoa copia manualmente do campo */
    }
  }

  return (
    <div className="mt-4 flex flex-col items-center gap-4 sm:flex-row sm:items-start">
      <QrCode value={payment.pix_payload} label="QR Code do Pix" />
      <div className="w-full min-w-0 flex-1 space-y-3">
        <p className="text-sm text-zinc-700">
          Abra o app do seu banco, escolha pagar com Pix e leia o QR Code, ou use o código copia e cola.
        </p>
        <textarea readOnly value={payment.pix_payload} rows={3} className="input font-mono text-xs" onFocus={(e) => e.target.select()} />
        <button onClick={copy} className="btn-primary">
          {copied ? "Código copiado" : "Copiar código Pix"}
        </button>
        <p className="flex items-center gap-2 text-sm text-zinc-600">
          <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-amber-500" />
          Aguardando a confirmação do pagamento…
        </p>
      </div>
    </div>
  );
}

export const ticketStatus = {
  valid: { tone: "green", label: "Válido" },
  used: { tone: "gray", label: "Utilizado" },
  cancelled: { tone: "red", label: "Cancelado" },
} as const;

function Tickets({ order }: { order: Order }) {
  const total = order.tickets?.length ?? 0;
  return (
    <div className="mt-6">
      <h2 className="text-lg font-semibold tracking-tight">Seus ingressos</h2>
      <p className="mt-1 text-sm text-zinc-600">
        Apresente o QR Code na entrada. Cada código vale para uma única entrada; não compartilhe prints.
      </p>
      <ul className="mt-4 grid gap-4 sm:grid-cols-2">
        {order.tickets?.map((t, i) => (
          <li key={t.id} className="card flex flex-col items-center gap-3 p-5 text-center">
            <div className="flex w-full items-center justify-between gap-2 text-left">
              <div className="min-w-0">
                <p className="truncate font-medium">{t.description}</p>
                <p className="text-sm text-zinc-600">
                  Ingresso {i + 1} de {total}
                </p>
              </div>
              <Badge tone={ticketStatus[t.status].tone}>{ticketStatus[t.status].label}</Badge>
            </div>
            {t.status === "valid" ? (
              <>
                <QrCode value={t.code} size={200} label={`QR Code do ingresso ${i + 1}`} />
                <p className="font-mono text-xs break-all text-zinc-500">{t.code}</p>
                <Link to={`/ingressos/${t.id}`} className="text-sm font-medium text-brand-600 hover:underline">
                  Transferir para outra pessoa
                </Link>
              </>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
