import { useState, type FormEvent } from "react";
import { Field, FormError } from "../../components/Form";
import { api, errorMessage, type Lot, type LotInput, type TicketType } from "../../lib/api";
import { formatShortDateTime, fromLocalInput, money, moneyInput, parseMoney, toLocalInput } from "../../lib/format";

type Props = { orgId: string; eventId: string; ticketTypes: TicketType[]; onChange: () => void };

export function Tickets({ orgId, eventId, ticketTypes, onChange }: Props) {
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function addType(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await api.createTicketType(orgId, eventId, name, "");
      setName("");
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="mt-8">
      <h2 className="text-lg font-semibold tracking-tight">Ingressos</h2>
      <p className="mt-1 text-sm text-zinc-600">
        Crie os tipos de ingresso (Pista, Camarote…) e, dentro de cada um, os lotes com preço e quantidade.
      </p>

      <div className="mt-4 space-y-4">
        {ticketTypes.map((t) => (
          <TicketTypeCard key={t.id} orgId={orgId} type={t} onChange={onChange} />
        ))}
      </div>

      <form onSubmit={addType} className="card mt-4 flex flex-wrap items-end gap-3 p-4">
        <div className="min-w-48 flex-1">
          <Field
            label="Novo tipo de ingresso"
            placeholder="Ex.: Pista"
            required
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <button type="submit" disabled={busy} className="btn-secondary">
          Adicionar tipo
        </button>
        <div className="w-full empty:hidden">
          <FormError message={error} />
        </div>
      </form>
    </section>
  );
}

function TicketTypeCard({ orgId, type, onChange }: { orgId: string; type: TicketType; onChange: () => void }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
      onChange();
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function removeType() {
    if (window.confirm(`Apagar o tipo "${type.name}" e todos os seus lotes?`)) {
      run(() => api.deleteTicketType(orgId, type.id));
    }
  }

  function removeLot(lot: Lot) {
    if (window.confirm(`Apagar o lote "${lot.name}"?`)) run(() => api.deleteLot(orgId, lot.id));
  }

  return (
    <div className="card">
      <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3">
        <h3 className="font-semibold">{type.name}</h3>
        <button onClick={removeType} className="tap text-sm font-medium text-red-700 hover:underline">
          Apagar tipo
        </button>
      </div>

      {type.lots.length === 0 && !adding ? (
        <p className="px-5 py-4 text-sm text-zinc-600">Nenhum lote ainda. Sem lote, este ingresso não fica à venda.</p>
      ) : null}

      <ul className="divide-y divide-zinc-200">
        {type.lots.map((lot) =>
          editing === lot.id ? (
            <li key={lot.id} className="px-5 py-4">
              <LotForm
                initial={lot}
                submitLabel="Salvar lote"
                onCancel={() => setEditing(null)}
                onSubmit={async (input) => {
                  await api.updateLot(orgId, lot.id, input);
                  setEditing(null);
                  onChange();
                }}
              />
            </li>
          ) : (
            <li key={lot.id} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 px-5 py-3">
              <div>
                <p className="font-medium">
                  {lot.name} · {money(lot.price_cents)}
                </p>
                <p className="text-sm text-zinc-600 tabular-nums">
                  {lot.sold} de {lot.quantity} vendidos · {salesWindow(lot)}
                </p>
              </div>
              <div className="flex gap-4 text-sm font-medium">
                <button onClick={() => setEditing(lot.id)} className="tap text-brand-600 hover:underline">
                  Editar
                </button>
                <button onClick={() => removeLot(lot)} className="tap text-red-700 hover:underline">
                  Apagar
                </button>
              </div>
            </li>
          ),
        )}
      </ul>

      <div className="border-t border-zinc-200 px-5 py-4 first:border-t-0">
        {adding ? (
          <LotForm
            submitLabel="Adicionar lote"
            onCancel={() => setAdding(false)}
            onSubmit={async (input) => {
              await api.createLot(orgId, type.id, input);
              setAdding(false);
              onChange();
            }}
          />
        ) : (
          <button onClick={() => setAdding(true)} className="btn-secondary btn-sm">
            Adicionar lote
          </button>
        )}
        <div className="mt-3 empty:hidden">
          <FormError message={error} />
        </div>
      </div>
    </div>
  );
}

function salesWindow(lot: Lot): string {
  if (lot.sales_start && lot.sales_end) {
    return `vendas de ${formatShortDateTime(lot.sales_start)} até ${formatShortDateTime(lot.sales_end)}`;
  }
  if (lot.sales_start) return `vendas a partir de ${formatShortDateTime(lot.sales_start)}`;
  if (lot.sales_end) return `vendas até ${formatShortDateTime(lot.sales_end)}`;
  return "vendas abertas até o evento";
}

function LotForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
}: {
  initial?: Lot;
  submitLabel: string;
  onSubmit: (input: LotInput) => Promise<void>;
  onCancel: () => void;
}) {
  const [name, setName] = useState(initial?.name ?? "");
  const [price, setPrice] = useState(initial ? moneyInput(initial.price_cents) : "");
  const [quantity, setQuantity] = useState(initial ? String(initial.quantity) : "");
  const [start, setStart] = useState(toLocalInput(initial?.sales_start ?? null));
  const [end, setEnd] = useState(toLocalInput(initial?.sales_end ?? null));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    const cents = parseMoney(price);
    if (cents === null) {
      setError("Informe o preço em reais, como 50,00. Use 0 para ingresso gratuito.");
      return;
    }
    setBusy(true);
    try {
      await onSubmit({
        name,
        price_cents: cents,
        quantity: Number(quantity),
        sales_start: fromLocalInput(start),
        sales_end: fromLocalInput(end),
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
          label="Nome do lote"
          placeholder="Ex.: 1º lote"
          required
          maxLength={60}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Field
          label="Preço (R$)"
          placeholder="50,00"
          inputMode="decimal"
          required
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        <Field
          label="Quantidade"
          type="number"
          min={initial ? Math.max(1, initial.sold) : 1}
          max={100000}
          required
          value={quantity}
          onChange={(e) => setQuantity(e.target.value)}
        />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field
          label="Início das vendas (opcional)"
          type="datetime-local"
          value={start}
          onChange={(e) => setStart(e.target.value)}
        />
        <Field
          label="Fim das vendas (opcional)"
          type="datetime-local"
          min={start}
          value={end}
          onChange={(e) => setEnd(e.target.value)}
        />
      </div>
      <FormError message={error} />
      <div className="flex gap-2">
        <button type="submit" disabled={busy} className="btn-primary btn-sm">
          {busy ? "Salvando…" : submitLabel}
        </button>
        <button type="button" onClick={onCancel} className="btn-secondary btn-sm">
          Cancelar
        </button>
      </div>
    </form>
  );
}
