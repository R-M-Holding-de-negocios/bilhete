// Pedido de cancelamento: comprador pede, desiste, pede de novo; equipe recusa ou aprova (estorno); e-mails.
// Uso: node scripts/e2e/cancelamento.mjs
import { check, cleanup, email, fail, finish, inbox, setupEvent, sql, user } from "./lib.mjs";

try {
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 5000, 50);
  await publish();
  const ana = await user("ana");
  const bia = await user("bia");
  const admin = await user("admin");
  sql(`update users set is_platform_admin = true where email = '${email("admin")}'`);
  const buy = async (who, qty = 1) => {
    const o = (await who.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: qty }], coupon_code: "" })).data.order;
    return (await who.call("POST", `/orders/${o.id}/dev-pay`)).data.order;
  };
  const ask = (who, orderId, reason) => who.call("POST", `/orders/${orderId}/refund-request`, { reason });
  const order = async (who, id) => (await who.call("GET", `/orders/${id}`)).data.order;
  const queue = async (all = false) => (await admin.call("GET", `/admin/refund-requests${all ? "?status=all" : ""}`)).data;

  // ---------- Pedir ----------
  const o1 = await buy(ana, 2);
  check("motivo curto demais", (await ask(ana, o1.id, "abc")).status, 422);
  check("outra pessoa não pede pela compra", (await ask(bia, o1.id, "Não vou poder ir")).status, 404);
  check("pedir cancelamento", (await ask(ana, o1.id, "Não vou poder ir ao show")).status, 201);
  check("não abre dois ao mesmo tempo", (await ask(ana, o1.id, "Não vou poder ir mesmo")).data.error.code, "already_requested");
  let o = await order(ana, o1.id);
  check("pedido mostra o cancelamento em análise", [o.status, o.refund_open, o.refund_request?.status, o.refund_request?.reason], ["paid", true, "open", "Não vou poder ir ao show"]);
  check("lista de pedidos marca", (await ana.call("GET", "/orders/")).data.orders.find((x) => x.id === o1.id).refund_open, true);
  const tr = await ana.call("POST", `/tickets/${o1.tickets[0].id}/transfer`, { email: email("bia") });
  check("em análise não transfere", tr.data.error?.code, "refund_pending");

  // ---------- Desistir ----------
  check("desistir", (await ana.call("POST", `/orders/${o1.id}/refund-request/withdraw`)).status, 204);
  check("desistir de novo", (await ana.call("POST", `/orders/${o1.id}/refund-request/withdraw`)).data.error.code, "not_open");
  check("depois de desistir", [(await order(ana, o1.id)).refund_request.status, (await order(ana, o1.id)).refund_open], ["withdrawn", false]);

  // ---------- Recusar ----------
  check("comprador não vê a fila", (await ana.call("GET", "/admin/refund-requests")).status, 403);
  await ask(ana, o1.id, "Mudei de ideia, quero o dinheiro de volta");
  let q = await queue();
  const r1 = q.requests.find((x) => x.order_id === o1.id);
  check("fila da equipe", [q.open >= 1, r1?.status, r1?.tickets, r1?.tickets_used, r1?.buyer_email, r1?.method], [true, "open", 2, 0, email("ana"), "pix"]);
  check("recusar sem resposta", (await admin.call("POST", `/admin/refund-requests/${r1.id}/reject`, { response: "" })).status, 422);
  check("recusar", (await admin.call("POST", `/admin/refund-requests/${r1.id}/reject`, { response: "Passou o prazo de 7 dias." })).status, 200);
  check("recusar de novo", (await admin.call("POST", `/admin/refund-requests/${r1.id}/reject`, { response: "De novo, não." })).data.error.code, "not_open");
  o = await order(ana, o1.id);
  check("comprador vê a recusa e a resposta", [o.status, o.refund_request.status, o.refund_request.response], ["paid", "rejected", "Passou o prazo de 7 dias."]);
  check("ingressos continuam valendo", sql(`select string_agg(distinct status, ',') from tickets where order_id='${o1.id}'`), "valid");
  const no = (await inbox(email("ana"), { subject: "Pedido de cancelamento recusado" })).find((m) => m.Subject.startsWith("Pedido de cancelamento recusado"));
  check("e-mail da recusa", [!!no, no?.Text.includes("Passou o prazo de 7 dias.")], [true, true]);

  // ---------- Aprovar ----------
  check("pode pedir de novo depois de recusado", (await ask(ana, o1.id, "Fiquei doente, tenho atestado")).status, 201);
  const r2 = (await queue()).requests.find((x) => x.order_id === o1.id);
  const soldBefore = Number(sql(`select sold from lots where id='${lotId}'`));
  const ok = await admin.call("POST", `/admin/refund-requests/${r2.id}/approve`, { response: "Melhoras!" });
  check("aprovar", ok.status, 200);
  o = await order(ana, o1.id);
  check("compra estornada", [o.status, o.refund_request.status, o.refund_request.response, o.refund_open], ["refunded", "approved", "Melhoras!", false]);
  check("ingressos cancelados", sql(`select string_agg(distinct status, ',') from tickets where order_id='${o1.id}'`), "cancelled");
  check("vagas voltam para venda", Number(sql(`select sold from lots where id='${lotId}'`)), soldBefore - 2);
  check("aprovar de novo", (await admin.call("POST", `/admin/refund-requests/${r2.id}/approve`, {})).data.error.code, "not_open");
  const yes = (await inbox(email("ana"), { subject: "Cancelamento aprovado" })).find((m) => m.Subject.startsWith("Cancelamento aprovado"));
  check("e-mail da aprovação", [!!yes, yes?.Text.includes("Melhoras!")], [true, true]);
  check("auditoria", sql(`select count(*) from audit_logs where entity_id='${o1.id}' and action in ('order.refund_request','admin.refund_reject','admin.refund_approve','order.refund_withdraw')`), "6");
  check("histórico de todos", (await queue(true)).requests.filter((x) => x.order_id === o1.id).map((x) => x.status), ["approved", "rejected", "withdrawn"]);

  // ---------- Quando não dá ----------
  ana.ip = `10.251.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250) + 1}`; // limite de 10 pedidos de cancelamento por minuto por IP
  const door = (code) => seller.call("POST", `/organizers/${org}/events/${ev.id}/checkin`, { code });
  const o2 = await buy(ana);
  await door(o2.tickets[0].code);
  check("ingresso já usado", (await ask(ana, o2.id, "Quero cancelar")).data.error.code, "ticket_used");

  const o3 = await buy(ana, 2);
  const off = (await ana.call("POST", `/tickets/${o3.tickets[0].id}/transfer`, { email: email("bia") })).data.transfers.find((x) => x.ticket_id === o3.tickets[0].id);
  check("transferência em andamento", (await ask(ana, o3.id, "Quero cancelar")).data.error.code, "transfer_pending");
  await bia.call("POST", `/transfers/${off.id}/accept`);
  check("ingresso com outra pessoa", (await ask(ana, o3.id, "Quero cancelar")).data.error.code, "ticket_transferred");

  // Entrou no evento depois de pedir: a equipe não consegue aprovar.
  const o4 = await buy(ana);
  await ask(ana, o4.id, "Quero cancelar");
  await door(o4.tickets[0].code);
  const r4 = (await queue()).requests.find((x) => x.order_id === o4.id);
  check("usado depois de pedir: aprovação recusada", (await admin.call("POST", `/admin/refund-requests/${r4.id}/approve`, {})).data.error.code, "ticket_used");
  check("e o pedido continua em análise para recusar", (await order(ana, o4.id)).refund_request.status, "open");

  // Estorno manual pelo admin resolve o pedido aberto.
  const o5 = await buy(ana);
  await ask(ana, o5.id, "Quero cancelar");
  await admin.call("POST", `/admin/orders/${o5.id}/refund`, { reason: "Estorno manual" });
  check("estorno direto fecha o pedido", (await order(ana, o5.id)).refund_request.status, "approved");

  const o6 = await buy(ana);
  sql(`update events set starts_at = now() - interval '1 hour' where id='${ev.id}'`);
  check("evento já começou", (await ask(ana, o6.id, "Quero cancelar")).data.error.code, "event_started");

  const data = (await ana.call("GET", "/auth/my-data")).data;
  check("exportação LGPD inclui os pedidos de cancelamento", data.pedidos_de_cancelamento?.length, 5);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
