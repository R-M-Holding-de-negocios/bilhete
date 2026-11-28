// Área do cliente: próximos x passados, pedidos não pagos escondidos, páginas de pedidos,
// histórico de transferências, dados para o comprovante e conta trocada em outra aba.
// Uso: node scripts/e2e/conta-historico.mjs
import { check, cleanup, email, fail, finish, setupEvent, sql, user } from "./lib.mjs";

try {
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 4000, 100);
  await publish();
  const ana = await user("ana");
  const bia = await user("bia");
  const order = (who) => who.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: 1 }], coupon_code: "" });
  const buy = async (who) => (await who.call("POST", `/orders/${(await order(who)).data.order.id}/dev-pay`)).data.order;

  // ---------- Pedidos ----------
  const paid = await buy(ana);
  const unpaid = (await order(ana)).data.order;
  await ana.call("POST", `/orders/${unpaid.id}/cancel`);
  let r = (await ana.call("GET", "/orders/")).data;
  check("pedido cancelado antes de pagar fica escondido", [r.orders.map((o) => o.id), r.hidden, r.has_more], [[paid.id], 1, false]);
  r = (await ana.call("GET", "/orders/?all=1")).data;
  check("com all=1 aparece", r.orders.map((o) => o.id).sort(), [paid.id, unpaid.id].sort());

  // 31 pedidos pagos: a lista vem em páginas de 30.
  const ids = [paid.id];
  // Muda o IP de teste a cada 10 compras para não bater no limite de 20 pedidos por minuto.
  for (let i = 0; i < 30; i++) {
    if (i % 10 === 0) ana.ip = `10.250.${i}.${(Date.now() % 200) + 1}`;
    ids.push((await buy(ana)).id);
  }
  const p1 = (await ana.call("GET", "/orders/")).data;
  const p2 = (await ana.call("GET", "/orders/?offset=30")).data;
  check("primeira página", [p1.orders.length, p1.has_more], [30, true]);
  check("segunda página", [p2.orders.length, p2.has_more, p2.orders[0].id], [1, false, paid.id]);
  check("páginas sem repetir", new Set([...p1.orders, ...p2.orders].map((o) => o.id)).size, 31);
  check("offset inválido vira 0", (await ana.call("GET", "/orders/?offset=-5")).data.orders.length, 30);

  // ---------- Comprovante ----------
  const full = (await ana.call("GET", `/orders/${paid.id}`)).data.order;
  check("pedido traz quem vendeu, sem CPF de pessoa física", [full.seller?.name.length > 0, full.seller?.cnpj, full.seller?.legal_name], [true, "", ""]);
  check("lista não traz quem vendeu", p1.orders[0].seller, undefined);
  sql(`update organizers set document_type='cnpj', document='11444777000161', legal_name='Produtora Teste LTDA' where id='${org}'`);
  const withCnpj = (await ana.call("GET", `/orders/${paid.id}`)).data.order.seller;
  check("produtor com CNPJ aparece no comprovante", [withCnpj.cnpj, withCnpj.legal_name], ["11444777000161", "Produtora Teste LTDA"]);
  check("outra pessoa não abre o pedido", (await bia.call("GET", `/orders/${paid.id}`)).status, 404);

  // ---------- Próximos e passados ----------
  let tickets = (await ana.call("GET", "/tickets")).data.tickets;
  check("evento futuro: não é passado", [tickets.length, tickets.every((t) => t.past === false), tickets[0].used_at], [31, true, null]);
  const t0 = paid.tickets[0];
  const ci = await seller.call("POST", `/organizers/${org}/events/${ev.id}/checkin`, { code: t0.code });
  check("entrada", ci.data.checkin.result, "ok");
  sql(`update events set starts_at = now() - interval '2 days', ends_at = now() - interval '1 day' where id='${ev.id}'`);
  tickets = (await ana.call("GET", "/tickets")).data.tickets;
  const used = tickets.find((t) => t.id === t0.id);
  check("evento que terminou vira passado", tickets.every((t) => t.past), true);
  check("ingresso usado traz a hora da entrada", [used.status, typeof used.used_at], ["used", "string"]);
  sql(`update events set ends_at = null, starts_at = now() - interval '3 hours' where id='${ev.id}'`);
  check("sem horário de fim: ainda não passou nas primeiras 6 horas", (await ana.call("GET", "/tickets")).data.tickets[0].past, false);
  sql(`update events set starts_at = now() + interval '30 days' where id='${ev.id}'`);

  // ---------- Histórico de transferências ----------
  const [ta, tb] = [ids[1], ids[2]].map((id) => tickets.find((t) => t.order_id === id));
  const offer = (ticketId, to) => ana.call("POST", `/tickets/${ticketId}/transfer`, { email: to });
  const ofA = (await offer(ta.id, email("bia"))).data.transfers.find((x) => x.ticket_id === ta.id);
  const ofB = (await offer(tb.id, email("ninguem"))).data.transfers.find((x) => x.ticket_id === tb.id);
  await ana.call("POST", `/transfers/${ofB.id}/cancel`);
  check("aceitar", (await bia.call("POST", `/transfers/${ofA.id}/accept`)).status, 200);

  check("sem history: só as abertas", (await ana.call("GET", "/transfers")).data.transfers.length, 0);
  const histAna = (await ana.call("GET", "/transfers?history=1")).data.transfers;
  const sent = histAna.find((x) => x.id === ofA.id);
  const cancelled = histAna.find((x) => x.id === ofB.id);
  check("quem passou vê a transferência aceita, com o nome de quem recebeu", [sent?.direction, sent?.status, sent?.other_name, typeof sent?.resolved_at], ["out", "accepted", "Teste bia", "string"]);
  check("e a cancelada", [cancelled?.status, cancelled?.other_email], ["cancelled", email("ninguem")]);
  const histBia = (await bia.call("GET", "/transfers?history=1")).data.transfers;
  check("quem recebeu vê de quem veio", histBia.map((x) => [x.direction, x.status, x.other_name, x.other_email]), [["in", "accepted", "Teste ana", ""]]);
  check("ingresso sai de Meus ingressos de quem passou", (await ana.call("GET", "/tickets")).data.tickets.some((t) => t.id === ta.id), false);

  // ---------- Conta trocada em outra aba ----------
  // O cookie é da Bia, mas a aba ainda acha que é a Ana: nada pode ser feito na conta errada.
  const asAna = { "X-Account": ana.user.id };
  const stale = await bia.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: 1 }], coupon_code: "" }, asAna);
  check("compra com a conta trocada é recusada", [stale.status, stale.data.error?.code], [409, "session_changed"]);
  check("nenhum pedido criado para a Bia", sql(`select count(*) from orders o join users u on u.id=o.user_id where u.email='${email("bia")}'`), "0");
  check("leitura também avisa", (await bia.call("GET", "/tickets", undefined, asAna)).status, 409);
  check("conta certa passa", (await bia.call("GET", "/tickets", undefined, { "X-Account": bia.user.id })).status, 200);
  check("sem o cabeçalho continua como antes", (await bia.call("GET", "/tickets")).status, 200);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
