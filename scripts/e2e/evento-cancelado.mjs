// Cancelamento de evento pelo produtor: vendas param, todos reembolsados em segundo plano, e-mails,
// transferências e pedidos de cancelamento resolvidos, Pix pago depois do cancelamento estornado sozinho.
// Também: aviso à equipe de pedido de cancelamento novo e o monitor de operação.
// Uso: node scripts/e2e/evento-cancelado.mjs
import { check, cleanup, email, fail, finish, inbox, randomCPF, setupEvent, sleep, sql, user, webhook } from "./lib.mjs";

const N_EVT = Math.floor(Math.random() * 1e9);
const notice = (orderId, valueCents) => ({
  id: `evt_cancel_${N_EVT}_${orderId}`,
  event: "PAYMENT_RECEIVED",
  payment: { id: `fake_pix_${orderId}`, status: "RECEIVED", billingType: "PIX", value: valueCents / 100, externalReference: orderId },
});

try {
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 5000, 50);
  await publish();
  const ana = await user("ana");
  const bia = await user("bia");
  const carla = await user("carla");
  const fin = await user("fin");
  const admin = await user("admin");
  sql(`update users set is_platform_admin = true where email = '${email("admin")}'`);
  await seller.call("POST", `/organizers/${org}/members`, { email: email("fin"), role: "finance" });
  const cart = (q) => ({ event_id: ev.id, items: [{ lot_id: lotId, quantity: q }], coupon_code: "" });
  const buy = async (who, q) => (await who.call("POST", `/orders/${(await who.call("POST", "/orders/", cart(q))).data.order.id}/dev-pay`)).data.order;

  const oa = await buy(ana, 2);
  const ob = await buy(bia, 1);
  // Ana oferece um ingresso; Bia pede cancelamento (a equipe recebe e-mail).
  await ana.call("POST", `/tickets/${oa.tickets[0].id}/transfer`, { email: email("carla") });
  check("Bia pede cancelamento", (await bia.call("POST", `/orders/${ob.id}/refund-request`, { reason: "Não vou poder ir" })).status, 201);
  const team = (await inbox(email("admin"), { subject: "Pedido de cancelamento:" })).find((m) => m.Subject.startsWith("Pedido de cancelamento:"));
  check("equipe recebe aviso do pedido de cancelamento", [!!team, team?.Text.includes("Não vou poder ir")], [true, true]);
  // Carla gera um Pix e ainda não pagou.
  const oc = (await carla.call("POST", "/orders/", cart(1))).data.order;
  check("Pix gerado", (await carla.call("POST", `/orders/${oc.id}/pay`, { method: "pix", cpf: randomCPF() })).status, 201);
  const soldBefore = Number(sql(`select sold from lots where id='${lotId}'`));
  check("4 vagas ocupadas (3 pagas + 1 reservada)", soldBefore, 4);

  // ---------- Quem pode ----------
  const cancel = (who, reason) => who.call("POST", `/organizers/${org}/events/${ev.id}/cancel`, { reason });
  check("financeiro não cancela", (await cancel(fin, "Chuva forte prevista")).status, 403);
  check("quem não é da equipe nem vê o evento", (await cancel(ana, "Chuva forte prevista")).status, 404);
  check("motivo obrigatório", (await cancel(seller, "")).status, 422);

  // ---------- Cancelar ----------
  const r = await cancel(seller, "Chuva forte prevista para o dia");
  check("cancelado", [r.status, r.data.cancellation?.status, r.data.cancellation?.to_refund + r.data.cancellation?.refunded, r.data.pending_cancelled], [200, "cancelled", 2, 1]);
  check("cancelar de novo", (await cancel(seller, "Chuva forte prevista para o dia")).data.error.code, "invalid_state");
  check("vendas param", (await ana.call("POST", "/orders/", cart(1))).status >= 400, true);
  check("sai da vitrine", (await new (await import("./lib.mjs")).Client().call("GET", "/events")).data.events.some((e) => e.id === ev.id), false);
  const pub = (await ana.call("GET", `/events/${ev.slug}`)).data.event;
  check("página do evento avisa o cancelamento", [pub?.status, pub?.cancel_reason], ["cancelled", "Chuva forte prevista para o dia"]);
  check("Pix não pago foi cancelado", sql(`select status from orders where id='${oc.id}'`), "cancelled");
  check("transferência aberta cancelada", sql(`select status from ticket_transfers where ticket_id='${oa.tickets[0].id}'`), "cancelled");
  check("produtor não edita mais o evento", (await seller.call("PUT", `/organizers/${org}/events/${ev.id}`, { ...ev, title: "Outro" })).status >= 400, true);

  // Os estornos rodam em segundo plano (tarefas a cada 3 s).
  let st;
  for (let i = 0; i < 20; i++) {
    st = (await fin.call("GET", `/organizers/${org}/events/${ev.id}/cancellation`)).data.cancellation;
    if (st.to_refund === 0) break;
    await sleep(1500);
  }
  check("financeiro acompanha: todos reembolsados", [st.refunded, st.to_refund, st.failed_jobs, st.refund_cents], [2, 0, 0, oa.total_cents + ob.total_cents]);
  check("compras estornadas", sql(`select string_agg(status, ',' order by status) from orders where id in ('${oa.id}','${ob.id}')`), "refunded,refunded");
  check("ingressos cancelados", sql(`select count(*) from tickets where event_id='${ev.id}' and status <> 'cancelled'`), "0");
  check("pedido de cancelamento da Bia resolvido", (await bia.call("GET", `/orders/${ob.id}`)).data.order.refund_request.status, "approved");
  check("vagas liberadas", Number(sql(`select sold from lots where id='${lotId}'`)), 0);
  const mail = (await inbox(email("ana"), { subject: "Evento cancelado" })).find((m) => m.Subject.startsWith("Evento cancelado"));
  check("e-mail para quem comprou, com motivo e valor", [!!mail, mail?.Text.includes("Chuva forte"), mail?.Text.includes("R$ 110,00")], [true, true, true]);
  const t = (await ana.call("GET", "/tickets")).data.tickets;
  check("Minha conta mostra o ingresso como evento cancelado", [t.length, t.every((x) => x.status === "cancelled" && x.event_cancelled)], [2, true]);
  check("auditoria", Number(sql(`select count(*) from audit_logs where (entity_id='${ev.id}' and action='event.cancel') or (action='event.cancel_refund' and entity_id in ('${oa.id}','${ob.id}'))`)), 3);

  // ---------- Pix pago depois do cancelamento ----------
  const late = await webhook(notice(oc.id, oc.total_cents));
  check("aviso de pagamento aceito", late.status, 200);
  check("não emite ingresso", sql(`select count(*) from tickets where order_id='${oc.id}'`), "0");
  let lateStatus = "";
  for (let i = 0; i < 15 && lateStatus !== "refunded"; i++) {
    await sleep(1500);
    lateStatus = sql(`select status from orders where id='${oc.id}'`);
  }
  check("e é estornado sozinho", lateStatus, "refunded");
  check("vagas continuam liberadas", Number(sql(`select sold from lots where id='${lotId}'`)), 0);

  // ---------- Monitor ----------
  const checks = (await admin.call("GET", "/admin/monitor")).data.checks;
  check("monitor lista as conferências", checks.map((c) => c.key).sort(), ["failed_jobs", "jobs_stuck", "needs_refund", "refund_requests", "webhooks"]);
  check("comprador não vê o monitor", (await ana.call("GET", "/admin/monitor")).status, 403);
  // Um pedido de cancelamento esquecido há 3 dias vira alerta.
  const { ev: ev2, lot: lot2, publish: publish2 } = await setupEvent();
  const lot2Id = await lot2("Pista", 3000, 10);
  await publish2();
  const o2 = (await carla.call("POST", `/orders/${(await carla.call("POST", "/orders/", { event_id: ev2.id, items: [{ lot_id: lot2Id, quantity: 1 }], coupon_code: "" })).data.order.id}/dev-pay`)).data.order;
  await carla.call("POST", `/orders/${o2.id}/refund-request`, { reason: "Pedido esquecido" });
  sql(`update refund_requests set created_at = now() - interval '3 days' where order_id='${o2.id}'`);
  sql(`delete from alerts where key='refund_requests'`);
  const run1 = (await admin.call("POST", "/admin/monitor/run")).data.alerted;
  check("alerta do cancelamento esquecido", run1.some((c) => c.key === "refund_requests" && c.value >= 1), true);
  const alertMail = (await inbox(email("admin"), { subject: "[Ticket Foco]" })).find((m) => m.Subject.startsWith("[Ticket Foco]"));
  check("e-mail de alerta para o administrador", [!!alertMail, alertMail?.Text.includes("pedido(s) de cancelamento esperam resposta")], [true, true]);
  const run2 = (await admin.call("POST", "/admin/monitor/run")).data.alerted;
  check("não repete o mesmo alerta", run2.some((c) => c.key === "refund_requests"), false);
  sql(`update refund_requests set created_at = now() where order_id='${o2.id}'`);
  await admin.call("POST", "/admin/monitor/run");
  check("resolvido: registro do alerta some", sql(`select count(*) from alerts where key='refund_requests'`), "0");
} catch (e) {
  fail(e);
} finally {
  sql(`delete from alerts where key = 'refund_requests'`);
  cleanup();
  finish();
}
