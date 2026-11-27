import { useState, type FormEvent } from "react";
import { Field, FormError, Select } from "../../components/Form";
import { Badge, useLoad } from "../../components/ui";
import { api, errorMessage, type Coupon } from "../../lib/api";
import { formatShortDateTime, fromLocalInput, moneyInput, parseMoney } from "../../lib/format";

export function Coupons({ orgId, eventId }: { orgId: string; eventId: string }) {
  const { data, error, reload } = useLoad(() => api.coupons(orgId, eventId), [orgId, eventId]);
  const [adding, setAdding] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function toggle(c: Coupon) {
    setActionError(null);
    try {
      await api.setCouponActive(orgId, c.id, !c.active);
      reload();
    } catch (e) {
      setActionError(errorMessage(e));
    }
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold tracking-tight">Cupons de desconto</h2>
      <p className="mt-1 text-sm text-zinc-600">O desconto vale sobre o total dos ingressos do pedido.</p>

      <div className="card mt-4">
        {error ? (
          <p className="px-5 py-4 text-sm text-red-800">{error}</p>
        ) : !data ? (
          <p className="px-5 py-4 text-sm text-zinc-500">Carregando…</p>
        ) : data.coupons.length === 0 && !adding ? (
          <p className="px-5 py-4 text-sm text-zinc-600">Nenhum cupom criado.</p>
        ) : (
          <ul className="divide-y divide-zinc-200">
            {data.coupons.map((c) => (
              <li key={c.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3">
                <div>
                  <p className="font-medium">
                    {c.code} · {c.discount_type === "percent" ? `${c.discount_value}%` : `R$ ${moneyInput(c.discount_value)}`}
                  </p>
                  <p className="text-sm text-zinc-600 tabular-nums">
                    {c.used} {c.max_uses ? `de ${c.max_uses} usos` : "usos, sem limite"}
                    {c.valid_until ? ` · válido até ${formatShortDateTime(c.valid_until)}` : ""}
                  </p>
                </div>
                <div className="flex items-center gap-4">
                  <Badge tone={c.active ? "green" : "gray"}>{c.active ? "Ativo" : "Desativado"}</Badge>
                  <button onClick={() => toggle(c)} className="text-sm font-medium text-brand-600 hover:underline">
                    {c.active ? "Desativar" : "Reativar"}
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}

        <div className="border-t border-zinc-200 px-5 py-4 first:border-t-0">
          {adding ? (
            <CouponForm
              onCancel={() => setAdding(false)}
              onSubmit={async (input) => {
                await api.createCoupon(orgId, eventId, input);
                setAdding(false);
                reload();
              }}
            />
          ) : (
            <button onClick={() => setAdding(true)} className="btn-secondary btn-sm">
              Criar cupom
            </button>
          )}
          <div className="mt-3 empty:hidden">
            <FormError message={actionError} />
          </div>
        </div>
      </div>
    </section>
  );
}

function CouponForm({
  onSubmit,
  onCancel,
}: {
  onSubmit: (input: Parameters<typeof api.createCoupon>[2]) => Promise<void>;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [type, setType] = useState<"percent" | "fixed">("percent");
  const [value, setValue] = useState("");
  const [maxUses, setMaxUses] = useState("");
  const [validUntil, setValidUntil] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const discount = type === "percent" ? (/^\d{1,3}$/.test(value.trim()) ? Number(value) : null) : parseMoney(value);
    if (discount === null || discount < 1) {
      setError(type === "percent" ? "Informe a porcentagem, de 1 a 100." : "Informe o valor em reais, como 20,00.");
      return;
    }
    setBusy(true);
    try {
      await onSubmit({
        code,
        discount_type: type,
        discount_value: discount,
        max_uses: maxUses ? Number(maxUses) : null,
        valid_until: fromLocalInput(validUntil),
      });
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="grid gap-3 sm:grid-cols-3">
        <Field
          label="Código"
          placeholder="Ex.: AMIGOS10"
          required
          minLength={3}
          maxLength={30}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
        />
        <Select label="Tipo de desconto" value={type} onChange={(e) => setType(e.target.value as "percent" | "fixed")}>
          <option value="percent">Porcentagem</option>
          <option value="fixed">Valor em reais</option>
        </Select>
        <Field
          label={type === "percent" ? "Desconto (%)" : "Desconto (R$)"}
          inputMode="decimal"
          required
          placeholder={type === "percent" ? "10" : "20,00"}
          value={value}
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Limite de usos (opcional)"
          type="number"
          min={1}
          value={maxUses}
          onChange={(e) => setMaxUses(e.target.value)}
        />
        <Field
          label="Válido até (opcional)"
          type="datetime-local"
          value={validUntil}
          onChange={(e) => setValidUntil(e.target.value)}
        />
      </div>
      <FormError message={error} />
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary btn-sm">
          {busy ? "Salvando…" : "Criar cupom"}
        </button>
        <button type="button" onClick={onCancel} className="btn-secondary btn-sm">
          Cancelar
        </button>
      </div>
    </form>
  );
}
