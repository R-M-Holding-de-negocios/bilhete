// Teste de carga simples (ambiente local):
//  1. muitas pessoas comprando ao mesmo tempo o último lote: não pode vender além do estoque;
//  2. página pública do evento sob acessos simultâneos: mede tempo de resposta.
// Cada comprador simulado usa um IP diferente (cabeçalho X-Real-IP, que em produção o Caddy sobrescreve).
// Uso: node scripts/e2e/carga.mjs [compradores=150] [estoque=40]
import { B, Client, PASS, check, cleanup, email, fail, finish, setupEvent, sql } from "./lib.mjs";

const buyers = Number(process.argv[2] ?? 150);
const stock = Number(process.argv[3] ?? 40);

function pct(list, p) {
  const s = [...list].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

try {
  const { ev, lot, publish } = await setupEvent();
  const lotId = await lot("Último lote", 3000, stock);
  await publish();

  // Cadastra os compradores (em paralelo, em grupos).
  const clients = [];
  for (let i = 0; i < buyers; i += 25) {
    const batch = await Promise.all(
      Array.from({ length: Math.min(25, buyers - i) }, async (_, k) => {
        const n = i + k;
        const c = new Client();
        c.ip = `10.9.${Math.floor(n / 250)}.${(n % 250) + 1}`;
        const r = await c.call("POST", "/auth/register", { name: `Teste carga ${n}`, email: email(`carga${n}-`), password: PASS }, { "X-Real-IP": c.ip });
        if (r.status !== 201) throw new Error(`cadastro ${n}: ${r.status} ${JSON.stringify(r.data)}`);
        return c;
      }),
    );
    clients.push(...batch);
  }

  // Todos tentam comprar 1 ingresso ao mesmo tempo.
  const t0 = performance.now();
  const results = await Promise.all(
    clients.map(async (c) => {
      const start = performance.now();
      const r = await c.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: 1 }], coupon_code: "" }, { "X-Real-IP": c.ip });
      return { status: r.status, code: r.data?.error?.code, ms: performance.now() - start };
    }),
  );
  const total = performance.now() - t0;
  const ok = results.filter((r) => r.status === 201).length;
  const soldOut = results.filter((r) => r.code === "sold_out" || r.code === "insufficient_stock" || r.status === 409).length;
  const other = results.filter((r) => r.status !== 201 && r.status !== 409);
  console.log(`  ${buyers} compras simultâneas em ${total.toFixed(0)} ms · p50 ${pct(results.map((r) => r.ms), 50).toFixed(0)} ms · p95 ${pct(results.map((r) => r.ms), 95).toFixed(0)} ms`);
  check("vende exatamente o estoque", ok, stock);
  check("os demais recebem esgotado", soldOut, buyers - stock);
  check("nenhum erro inesperado", other.map((r) => `${r.status} ${r.code}`), []);
  check("estoque no banco bate", sql(`select sold || '/' || quantity from lots where id='${lotId}'`), `${stock}/${stock}`);
  check("pedidos no banco batem", sql(`select count(*) from orders where event_id='${ev.id}'`), String(stock));

  // Página pública: 1000 acessos, 50 por vez.
  const times = [];
  let errors = 0;
  const t1 = performance.now();
  for (let i = 0; i < 1000; i += 50) {
    await Promise.all(
      Array.from({ length: 50 }, async (_, k) => {
        const s = performance.now();
        const r = await fetch(`${B}/events/${ev.slug}`, { headers: { "X-Real-IP": `10.8.0.${k + 1}` } });
        await r.arrayBuffer();
        if (r.status !== 200) errors++;
        times.push(performance.now() - s);
      }),
    );
  }
  const secs = (performance.now() - t1) / 1000;
  console.log(`  página do evento: ${(1000 / secs).toFixed(0)} req/s · p50 ${pct(times, 50).toFixed(0)} ms · p95 ${pct(times, 95).toFixed(0)} ms · p99 ${pct(times, 99).toFixed(0)} ms`);
  check("página do evento sem erros", errors, 0);
  check("página do evento p95 abaixo de 500 ms", pct(times, 95) < 500, true);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
