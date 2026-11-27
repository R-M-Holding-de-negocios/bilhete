// Painel do produtor: vendas, pedidos, planilha, financeiro e equipe com papéis.
// Uso: node scripts/e2e/painel.mjs
import { check, cleanup, email, fail, finish, setupEvent, user } from "./lib.mjs";

try {
  const { seller, org, ev, lot, publish } = await setupEvent({ feePayer: "organizer" });
  const paidLot = await lot("Inteira", 10000, 10);
  const freeLot = await lot("Cortesia", 0, 5);
  await seller.call("POST", `/organizers/${org}/events/${ev.id}/coupons`, {
    code: "DESC10", discount_type: "percent", discount_value: 10, max_uses: null, valid_until: null,
  });
  await publish();
  const buy = async (who, items, coupon_code = "", pay = true) => {
    const o = (await who.call("POST", "/orders/", { event_id: ev.id, items, coupon_code })).data.order;
    if (pay && o.status === "pending") await who.call("POST", `/orders/${o.id}/dev-pay`);
    return o;
  };
  const ana = await user("ana");
  const bia = await user("bia");
  const caio = await user("caio");
  await buy(ana, [{ lot_id: paidLot, quantity: 2 }]);
  await buy(bia, [{ lot_id: paidLot, quantity: 1 }], "DESC10");
  await buy(caio, [{ lot_id: paidLot, quantity: 1 }], "", false);
  await buy(caio, [{ lot_id: freeLot, quantity: 1 }]);

  // ---- Vendas ----
  const base = `/organizers/${org}/events/${ev.id}`;
  const s = (await seller.call("GET", `${base}/sales`)).data;
  const t = s.totals;
  check("pedidos pagos e ingressos", [t.paid_orders, t.tickets_sold, t.pending_orders], [3, 4, 1]);
  check("valores (taxa paga pelo produtor)", [t.gross_cents, t.discount_cents, t.fee_cents, t.net_cents], [29000, 1000, 2900, 26100]);
  const inteira = s.lots.find((l) => l.lot_id === paidLot);
  check("vendas por lote", [inteira.paid, inteira.reserved, inteira.revenue_cents, inteira.quantity], [3, 1, 30000, 10]);
  check("vendas por dia", s.days.length, 1);

  // ---- Pedidos ----
  let orders = (await seller.call("GET", `${base}/orders`)).data.orders;
  check("todos os pedidos", orders.length, 4);
  check("filtro por situação", (await seller.call("GET", `${base}/orders?status=paid`)).data.orders.length, 3);
  orders = (await seller.call("GET", `${base}/orders?q=${encodeURIComponent("Teste bia")}`)).data.orders;
  check("busca por nome", orders.map((o) => [o.buyer_name, o.coupon_code, o.method, o.net_cents]), [["Teste bia", "DESC10", "pix", 8100]]);
  check("busca com curinga não vaza", (await seller.call("GET", `${base}/orders?q=%25`)).data.orders.length, 0);

  const csv = await fetch(`http://localhost:8080/api${base}/orders.csv`, { headers: { Cookie: seller.cookie } });
  const body = await csv.text();
  check("planilha", [csv.status, csv.headers.get("content-type"), body.trim().split("\n").length], [200, "text/csv; charset=utf-8", 5]);
  check("planilha em reais", body.includes(";180,00;"), true);

  // ---- Financeiro ----
  const f = (await seller.call("GET", `/organizers/${org}/finance`)).data;
  check("financeiro total", [f.totals.net_cents, f.events.length, f.events[0].net_cents], [26100, 1, 26100]);
  check("por meio de pagamento", f.methods, [{ method: "pix", orders: 2, cents: 29000 }]);

  // ---- Equipe ----
  const fin = await user("financeiro");
  const port = await user("portaria");
  const add = (mail, role) => seller.call("POST", `/organizers/${org}/members`, { email: mail, role });
  check("adicionar financeiro", (await add(email("financeiro"), "finance")).status, 201);
  check("adicionar portaria", (await add(email("portaria").toUpperCase(), "door")).status, 201);
  check("e-mail sem conta", (await add(`ninguem-${Date.now()}@example.com`, "door")).data.error.code, "user_not_found");
  check("pessoa repetida", (await add(email("financeiro"), "door")).status, 409);
  check("papel inválido", (await add(email("ana"), "dono")).status, 422);
  check("equipe", (await seller.call("GET", `/organizers/${org}/members`)).data.members.map((m) => m.role), ["admin", "finance", "door"]);

  check("financeiro vê vendas", (await fin.call("GET", `${base}/sales`)).status, 200);
  check("financeiro vê eventos", (await fin.call("GET", `/organizers/${org}/events`)).status, 200);
  check("financeiro não cria evento", (await fin.call("POST", `/organizers/${org}/events`, {})).status, 403);
  check("financeiro não mexe na equipe", (await fin.call("GET", `/organizers/${org}/members`)).status, 403);
  check("financeiro não valida ingresso", (await fin.call("POST", `${base}/checkin`, { code: "x" })).status, 403);
  check("portaria não vê vendas", (await port.call("GET", `${base}/sales`)).status, 403);
  check("portaria não vê financeiro", (await port.call("GET", `/organizers/${org}/finance`)).status, 403);
  check("quem é de fora", (await ana.call("GET", `${base}/sales`)).status, 404);

  const me = seller.user.id;
  check("não pode tirar o último administrador", (await seller.call("DELETE", `/organizers/${org}/members/${me}`)).status, 409);
  check("nem rebaixar o último administrador", (await seller.call("PUT", `/organizers/${org}/members/${me}`, { role: "door" })).status, 409);
  check("promover financeiro a administrador", (await seller.call("PUT", `/organizers/${org}/members/${fin.user.id}`, { role: "admin" })).status, 204);
  check("agora o novo administrador mexe na equipe", (await fin.call("GET", `/organizers/${org}/members`)).status, 200);
  check("remover portaria", (await fin.call("DELETE", `/organizers/${org}/members/${port.user.id}`)).status, 204);
  check("portaria removida perde acesso", (await port.call("GET", `/organizers/${org}/door/events`)).status, 404);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
