// Conta (nova senha, troca de senha, exportação LGPD), administração (pedidos, estorno, pessoas,
// auditoria, operação) e prévia de link do evento.
// Uso: node scripts/e2e/conta-admin.mjs
import { B, Client, PASS, check, cleanup, email, fail, finish, inbox, setupEvent, sql, user } from "./lib.mjs";

try {
  // ================= Nova senha =================
  const ana = await user("ana");
  const forgot = (mail) => new Client().call("POST", "/auth/forgot-password", { email: mail });
  check("e-mail sem conta responde igual", (await forgot(email("ninguem"))).status, 204);
  check("pedido de nova senha", (await forgot(email("ana").toUpperCase())).status, 204);
  const msg = (await inbox(email("ana"), { subject: "Criar nova senha" })).find((m) => m.Subject.startsWith("Criar nova senha"));
  const token = msg?.Text.match(/token=([A-Za-z0-9_-]+)/)?.[1];
  check("e-mail com o link", typeof token === "string" && token.length > 30, true);
  check("token não fica guardado no banco", sql(`select count(*) from password_resets where token_hash = convert_to('${token}', 'UTF8')`), "0");
  await new Promise((r) => setTimeout(r, 1500));
  check("token apagado da fila depois do envio", sql(`select count(*) from jobs where payload->>'token' = '${token}'`), "0");

  const reset = (t, password) => new Client().call("POST", "/auth/reset-password", { token: t, password });
  check("senha curta", (await reset(token, "123")).status, 422);
  check("token inválido", (await reset("abc", "Nova-senha-123")).status, 410);
  check("nova senha", (await reset(token, "Nova-senha-123")).status, 204);
  check("link vale uma vez só", (await reset(token, "Outra-senha-123")).status, 410);
  check("sessão antiga encerrada", (await ana.call("GET", "/auth/me")).status, 401);
  const login = (mail, password) => {
    const c = new Client();
    return c.call("POST", "/auth/login", { email: mail, password }).then((r) => ({ c, status: r.status }));
  };
  check("senha antiga não entra", (await login(email("ana"), PASS)).status, 401);
  const anaIn = await login(email("ana"), "Nova-senha-123");
  check("nova senha entra", anaIn.status, 200);
  for (let i = 0; i < 3; i++) await forgot(email("ana"));
  check("no máximo 3 pedidos por hora", sql(`select count(*) from password_resets r join users u on u.id=r.user_id where u.email='${email("ana")}'`), "3");

  // ================= Troca de senha logado =================
  const other = await login(email("ana"), "Nova-senha-123");
  const change = (body) => anaIn.c.call("POST", "/auth/change-password", body);
  check("senha atual errada", (await change({ current_password: "errada", new_password: "Terceira-senha-1" })).status, 401);
  check("troca de senha", (await change({ current_password: "Nova-senha-123", new_password: "Terceira-senha-1" })).status, 204);
  check("esta sessão continua", (await anaIn.c.call("GET", "/auth/me")).status, 200);
  check("outras sessões encerradas", (await other.c.call("GET", "/auth/me")).status, 401);

  // ================= Compras para os testes =================
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 5000, 10);
  await publish();
  const buy = async (who) => {
    const o = (await who.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: 1 }], coupon_code: "" })).data.order;
    return (await who.call("POST", `/orders/${o.id}/dev-pay`)).data.order;
  };
  const o1 = await buy(anaIn.c);
  const bia = await user("bia");
  const o2 = await buy(bia);
  // Simula o pagamento que chegou depois da reserva expirar e sem estoque: pedido sem vaga, a estornar.
  sql(`update orders set status = 'needs_refund' where id = '${o2.id}'; update tickets set status = 'cancelled' where order_id = '${o2.id}'; update lots set sold = sold - 1 where id = '${lotId}'`);

  // ================= Exportação LGPD =================
  const res = await fetch(B + "/auth/my-data", { headers: { Cookie: anaIn.c.cookie } });
  const text = await res.text();
  const data = JSON.parse(text);
  check("exporta meus dados", [res.status, res.headers.get("content-disposition")?.startsWith("attachment"), data.conta.email], [200, true, email("ana")]);
  check("export traz pedidos e ingressos", [data.pedidos.length, data.pedidos[0].itens[0].quantidade, data.ingressos.length], [1, 1, 1]);
  check("export não traz senha nem tokens", /password_hash|token_hash|"token"|\$argon/i.test(text), false);
  check("export sem login", (await new Client().call("GET", "/auth/my-data")).status, 401);

  // ================= Administração =================
  const admin = await user("admin");
  check("quem não é admin não entra", (await admin.call("GET", "/admin/orders")).status, 403);
  sql(`update users set is_platform_admin = true where email = '${email("admin")}'`);
  const list = (await admin.call("GET", `/admin/orders?q=${encodeURIComponent(email("bia"))}`)).data;
  check("lista pedidos com busca", [list.orders.length, list.orders[0]?.status, list.orders[0]?.payment_provider], [1, "needs_refund", "fake"]);
  check("conta os pedidos a estornar", list.needs_refund >= 1, true);
  const refund = (id, reason) => admin.call("POST", `/admin/orders/${id}/refund`, { reason });
  check("estorno exige motivo", (await refund(o2.id, "")).status, 422);
  check("estorno de pedido pago depois de expirar", (await refund(o2.id, "Pago depois do fim da reserva")).data.status, "refunded");
  check("estorno de pedido pago", (await refund(o1.id, "Pedido da compradora")).data.status, "refunded");
  check("ingresso cancelado no estorno", sql(`select status from tickets where order_id='${o1.id}'`), "cancelled");
  check("estoque devolvido", sql(`select sold from lots where id='${lotId}'`), "0");
  check("não estorna duas vezes", (await refund(o1.id, "De novo, por engano")).status, 409);
  const door = (await seller.call("POST", `/organizers/${org}/events/${ev.id}/checkin`, { code: o1.tickets[0].code })).data.checkin;
  check("ingresso estornado não entra", door.result, "cancelled");

  const users = (await admin.call("GET", `/admin/users?q=${encodeURIComponent(email("vendedor"))}`)).data.users;
  check("pessoas com papéis", [users.length, users[0]?.roles[0]], [1, "Produtora Teste: admin"]);
  const audit = (await admin.call("GET", `/admin/audit?action=admin.order_refund&q=${o1.id}`)).data.entries;
  check("auditoria do estorno com motivo", [audit.length, audit[0]?.metadata.reason, audit[0]?.user_email], [1, "Pedido da compradora", email("admin")]);
  const health = (await admin.call("GET", "/admin/health")).data;
  check("painel de operação", [Array.isArray(health.webhooks), Array.isArray(health.jobs), health.gateway], [true, true, "fake"]);
  check("repetir tarefa inexistente", (await admin.call("POST", "/admin/jobs/999999999/retry")).status, 404);

  // ================= Prévia de link =================
  const og = await (await fetch(`${B}/og/e/${ev.slug}`)).text();
  check("prévia com título do evento", og.includes(`<meta property="og:title" content="Evento de Teste`), true);
  check("prévia com data e local", /og:description" content="\d+ \w{3}, \d\dh\d\d · Local, Feira de Santana/.test(og), true);
  const og404 = await (await fetch(`${B}/og/e/nao-existe-${Date.now()}`)).text();
  check("evento inexistente cai na prévia do site", og404.includes(`content="Ticket Foco"`), true);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
