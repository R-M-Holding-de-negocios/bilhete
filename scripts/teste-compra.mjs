// Teste de ponta a ponta da compra contra a API local (docker compose up -d).
// Uso: node scripts/teste-compra.mjs   — cria dados de teste e apaga no final.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const B = "http://localhost:8080/api";
const N = Math.floor(Math.random() * 1e6);
const PASS = `Senha-teste-${N}`;
let failed = 0;

function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${ok ? "" : ` -> veio ${JSON.stringify(got)}, esperado ${JSON.stringify(want)}`}`);
}

function sql(q) {
  return execSync(`docker compose exec -T db psql -U ticketfoco -d ticketfoco -qtAc "${q}"`, {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    encoding: "utf8",
  }).trim();
}

class Client {
  cookie = "";
  async call(method, path, body) {
    const res = await fetch(B + path, {
      method,
      headers: { ...(body ? { "Content-Type": "application/json" } : {}), ...(this.cookie ? { Cookie: this.cookie } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    return { status: res.status, data: text ? JSON.parse(text) : null };
  }
}

async function user(tag) {
  const c = new Client();
  const r = await c.call("POST", "/auth/register", { name: `Teste ${tag}`, email: `${tag}${N}@example.com`, password: PASS });
  if (r.status !== 201) throw new Error(`cadastro ${tag}: ${r.status} ${JSON.stringify(r.data)}`);
  return c;
}

const iso = (ms) => new Date(Date.now() + ms).toISOString();

try {
  // ---- Preparação: produtor aprovado, evento publicado, lotes e cupom ----
  const seller = await user("vendedor");
  const org = (await seller.call("POST", "/organizers/", {
    name: "Produtora Teste", legal_name: "Empresa Teste", document_type: "cnpj", document: "11.222.333/0001-81",
    phone: "75999990000", city: "Feira de Santana",
  })).data.organizer.id;
  sql(`update organizers set status='approved' where id='${org}'`);
  const ev = (await seller.call("POST", `/organizers/${org}/events`, {
    title: "Evento de Teste de Compra", description: "", venue_name: "Local", address: "Rua A, 1", city: "Feira de Santana",
    state: "BA", starts_at: iso(30 * 864e5), ends_at: null, cover_image: "", fee_payer: "buyer",
  })).data.event;
  const tt = (await seller.call("POST", `/organizers/${org}/events/${ev.id}/ticket-types`, { name: "Pista", description: "" })).data.ticket_type.id;
  const mkLot = async (name, price_cents, quantity) =>
    (await seller.call("POST", `/organizers/${org}/ticket-types/${tt}/lots`, { name, price_cents, quantity, sales_start: null, sales_end: null })).data.lot.id;
  const lotA = await mkLot("Lote A", 5000, 5);
  const lotB = await mkLot("Lote B", 7000, 100);
  const lotFree = await mkLot("Cortesia", 0, 3);
  const lotFuture = (await seller.call("POST", `/organizers/${org}/ticket-types/${tt}/lots`,
    { name: "Futuro", price_cents: 9000, quantity: 10, sales_start: iso(864e5), sales_end: null })).data.lot.id;
  check("criar cupom", (await seller.call("POST", `/organizers/${org}/events/${ev.id}/coupons`,
    { code: "desc10", discount_type: "percent", discount_value: 10, max_uses: 1, valid_until: null })).status, 201);
  check("cupom duplicado", (await seller.call("POST", `/organizers/${org}/events/${ev.id}/coupons`,
    { code: "DESC10", discount_type: "fixed", discount_value: 500, max_uses: null, valid_until: null })).status, 409);

  const cart = (items, coupon_code = "") => ({ event_id: ev.id, items, coupon_code });
  const anon = new Client();

  check("preço antes de publicar", (await anon.call("POST", "/quote", cart([{ lot_id: lotA, quantity: 1 }]))).status, 409);
  await seller.call("POST", `/organizers/${org}/events/${ev.id}/publish`);

  // ---- Preço ----
  let q = (await anon.call("POST", "/quote", cart([{ lot_id: lotA, quantity: 2 }]))).data.quote;
  check("preço 2 x R$50 + taxa 10%", [q.subtotal_cents, q.discount_cents, q.fee_cents, q.total_cents], [10000, 0, 1000, 11000]);
  q = (await anon.call("POST", "/quote", cart([{ lot_id: lotA, quantity: 2 }], "desc10"))).data.quote;
  check("preço com cupom 10%", [q.subtotal_cents, q.discount_cents, q.fee_cents, q.total_cents], [10000, 1000, 900, 9900]);
  check("descrição do item", q.items[0].description, "Pista · Lote A");
  check("cupom inexistente", (await anon.call("POST", "/quote", cart([{ lot_id: lotA, quantity: 1 }], "NADA"))).status, 422);
  check("lote ainda não à venda", (await anon.call("POST", "/quote", cart([{ lot_id: lotFuture, quantity: 1 }]))).status, 409);
  check("mais de 10 ingressos", (await anon.call("POST", "/quote", cart([{ lot_id: lotB, quantity: 11 }]))).status, 422);
  check("carrinho vazio", (await anon.call("POST", "/quote", cart([]))).status, 422);
  check("preço não reserva estoque", sql(`select sold from lots where id='${lotA}'`), "0");
  check("pedido sem login", (await anon.call("POST", "/orders/", cart([{ lot_id: lotA, quantity: 1 }]))).status, 401);

  // ---- Concorrência: 7 pessoas disputam 5 ingressos ao mesmo tempo ----
  const buyers = [];
  for (let i = 0; i < 7; i++) buyers.push(await user(`comprador${i}`));
  const results = await Promise.all(buyers.map((b) => b.call("POST", "/orders/", cart([{ lot_id: lotA, quantity: 1 }]))));
  const won = results.map((r, i) => ({ r, b: buyers[i] })).filter((x) => x.r.status === 201);
  check("7 disputam 5: aprovados", won.length, 5);
  check("7 disputam 5: recusados com 409", results.filter((r) => r.status === 409).length, 2);
  check("estoque vendido = 5 (sem vender a mais)", sql(`select sold from lots where id='${lotA}'`), "5");
  check("pedido nasce pendente", won[0].r.data.order.status, "pending");

  // ---- Cancelar, pagar, repetir pagamento ----
  const o0 = won[0].r.data.order.id;
  check("outra pessoa vê o pedido", (await won[1].b.call("GET", `/orders/${o0}`)).status, 404);
  check("outra pessoa cancela o pedido", (await won[1].b.call("POST", `/orders/${o0}/cancel`)).status, 409);
  check("cancelar", (await won[0].b.call("POST", `/orders/${o0}/cancel`)).data.order.status, "cancelled");
  check("cancelar devolve estoque", sql(`select sold from lots where id='${lotA}'`), "4");
  check("cancelar de novo", (await won[0].b.call("POST", `/orders/${o0}/cancel`)).status, 409);

  const o1 = won[1].r.data.order.id;
  let paid = (await won[1].b.call("POST", `/orders/${o1}/dev-pay`)).data.order;
  check("pagamento simulado", [paid.status, paid.tickets.length, paid.tickets[0].status], ["paid", 1, "valid"]);
  check("código do ingresso tem 32 caracteres", paid.tickets[0].code.length, 32);
  check("pagar duas vezes não duplica ingresso", (await won[1].b.call("POST", `/orders/${o1}/dev-pay`)).status, 409);
  check("ingressos emitidos = 1", sql(`select count(*) from tickets where order_id='${o1}'`), "1");
  check("meus ingressos", (await won[1].b.call("GET", "/tickets")).data.tickets.length, 1);

  // ---- Vencimento automático ----
  const o2 = won[2].r.data.order.id;
  sql(`update orders set expires_at = now() - interval '1 minute' where id='${o2}'`);
  process.stdout.write("     aguardando o vencimento automático (até 30s)...\n");
  let status = "";
  for (let i = 0; i < 15 && status !== "expired"; i++) {
    await new Promise((r) => setTimeout(r, 2000));
    status = (await won[2].b.call("GET", `/orders/${o2}`)).data.order.status;
  }
  check("pedido vence sozinho", status, "expired");
  check("vencimento devolve estoque", sql(`select sold from lots where id='${lotA}'`), "3");
  check("pagar pedido vencido", (await won[2].b.call("POST", `/orders/${o2}/dev-pay`)).status, 409);

  // ---- Gratuito ----
  const free = (await buyers[5].call("POST", "/orders/", cart([{ lot_id: lotFree, quantity: 2 }]))).data.order;
  check("gratuito sai pago na hora", [free.status, free.total_cents, free.fee_cents, free.tickets.length], ["paid", 0, 0, 2]);

  // ---- Cupom com limite de 1 uso ----
  const c1 = await buyers[6].call("POST", "/orders/", cart([{ lot_id: lotB, quantity: 2 }], "DESC10"));
  check("pedido com cupom", [c1.status, c1.data.order.discount_cents, c1.data.order.total_cents], [201, 1400, 13860]);
  check("cupom esgotado", (await buyers[5].call("POST", "/orders/", cart([{ lot_id: lotB, quantity: 1 }], "DESC10"))).status, 422);
  check("cupom recusado não reserva estoque", sql(`select sold from lots where id='${lotB}'`), "2");
  await buyers[6].call("POST", `/orders/${c1.data.order.id}/cancel`);
  check("cancelar devolve o uso do cupom", sql(`select used from coupons where event_id='${ev.id}'`), "0");

  // ---- Limite de pedidos pendentes ----
  const fresh = await user("limite"); // sem nenhum pedido anterior
  const st = [];
  for (let i = 0; i < 4; i++) st.push((await fresh.call("POST", "/orders/", cart([{ lot_id: lotB, quantity: 1 }]))).status);
  check("no máximo 3 pedidos pendentes por pessoa", st, [201, 201, 201, 409]);

  // ---- Carrinho com lote esgotado desfaz tudo ----
  const soldB = sql(`select sold from lots where id='${lotB}'`);
  const mixed = await buyers[4].call("POST", "/orders/", cart([{ lot_id: lotB, quantity: 1 }, { lot_id: lotFree, quantity: 2 }]));
  check("carrinho com item esgotado é recusado", mixed.status, 409);
  check("e não reserva o outro item", sql(`select sold from lots where id='${lotB}'`), soldB);

  // ---- Produtor: lote com pedido não pode ser apagado ----
  check("apagar lote com pedidos", (await seller.call("DELETE", `/organizers/${org}/lots/${lotA}`)).status, 409);

  check("página pública mostra esgotado", (await anon.call("GET", `/events/${ev.slug}`)).data.ticket_types[0].lots
    .map((l) => `${l.name}=${l.state}`).join(","), "Lote A=on_sale,Lote B=on_sale,Cortesia=on_sale,Futuro=upcoming");
} catch (e) {
  failed++;
  console.error("ERRO NO TESTE:", e);
} finally {
  const like = `%${N}@example.com`;
  sql(`delete from tickets where holder_user_id in (select id from users where email like '${like}'); delete from orders where user_id in (select id from users where email like '${like}'); delete from events where organizer_id in (select organizer_id from organizer_members m join users u on u.id=m.user_id where u.email like '${like}'); delete from organizers where id in (select organizer_id from organizer_members m join users u on u.id=m.user_id where u.email like '${like}'); delete from users where email like '${like}'`);
  console.log(failed ? `\n${failed} FALHA(S)` : "\nTudo certo. Dados de teste apagados.");
  process.exit(failed ? 1 : 0);
}
