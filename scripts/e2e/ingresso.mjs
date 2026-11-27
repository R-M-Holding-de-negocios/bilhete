// Ingresso: e-mail com QR Code (Mailpit) e validação na portaria.
// Uso: node scripts/e2e/ingresso.mjs
import { check, cleanup, email, fail, finish, inbox, setupEvent, sql, user, webhook } from "./lib.mjs";

try {
  const A = await setupEvent();
  const lotA = await A.lot("Pista", 3000, 10);
  await A.publish();
  const B = await setupEvent();
  const lotB = await B.lot("Outro", 0, 10);
  await B.publish();

  const ana = await user("ana");
  const o1 = (await ana.call("POST", "/orders/", { event_id: A.ev.id, items: [{ lot_id: lotA, quantity: 2 }], coupon_code: "" })).data.order;
  const paid = (await ana.call("POST", `/orders/${o1.id}/dev-pay`)).data.order;
  check("pedido pago com 2 ingressos", [paid.status, paid.tickets.length], ["paid", 2]);
  const [code1, code2] = paid.tickets.map((t) => t.code);

  // ---- E-mail ----
  const mails = await inbox(email("ana"));
  check("um e-mail de ingressos", mails.length, 1);
  const m = mails[0];
  if (m) {
    check("assunto", m.Subject, `Seus ingressos: ${A.ev.title}`);
    check("dois QR Codes embutidos", m.Inline?.length, 2);
    check("códigos no texto", m.Text.includes(code1) && m.Text.includes(code2), true);
    check("link para o pedido", m.Text.includes(`/pedidos/${o1.id}`), true);
  }
  check("tarefa de e-mail concluída", sql(`select done_at is not null from jobs where payload->>'order_id'='${o1.id}'`), "t");

  // ---- Portaria ----
  const door = (who, eventId, code) => who.call("POST", `/organizers/${A.org}/events/${eventId}/checkin`, { code });
  let r = (await door(A.seller, A.ev.id, code1)).data.checkin;
  check("primeira leitura entra", [r.result, r.holder_name, r.description], ["ok", "Teste ana", "Pista · Pista"]);
  r = (await door(A.seller, A.ev.id, code1)).data.checkin;
  check("segunda leitura é recusada com horário", [r.result, typeof r.used_at], ["already_used", "string"]);
  check("código digitado com maiúsculas e espaços", (await door(A.seller, A.ev.id, ` ${code2.toUpperCase().slice(0, 16)} ${code2.toUpperCase().slice(16)} `)).data.checkin.result, "ok");
  check("código inexistente", (await door(A.seller, A.ev.id, "0".repeat(32))).data.checkin.result, "not_found");
  check("lixo", (await door(A.seller, A.ev.id, "https://exemplo.com")).data.checkin.result, "not_found");
  check("check-in registrado", sql(`select count(*) from checkins where event_id='${A.ev.id}'`), "2");

  // Ingresso de outro evento não entra e não revela dados.
  const bia = await user("bia");
  const oB = (await bia.call("POST", "/orders/", { event_id: B.ev.id, items: [{ lot_id: lotB, quantity: 1 }], coupon_code: "" })).data.order;
  r = (await door(A.seller, A.ev.id, oB.tickets[0].code)).data.checkin;
  check("ingresso de outro evento", [r.result, r.holder_name], ["wrong_event", undefined]);
  check("evento de outro produtor", (await A.seller.call("POST", `/organizers/${A.org}/events/${B.ev.id}/checkin`, { code: code1 })).status, 404);
  check("quem não é da equipe não valida", (await ana.call("POST", `/organizers/${A.org}/events/${A.ev.id}/checkin`, { code: code1 })).status, 404);

  // ---- Papel portaria ----
  const porteiro = await user("porteiro");
  sql(`insert into organizer_members (organizer_id, user_id, role) values ('${A.org}', '${porteiro.user.id}', 'door')`);
  const o2 = (await ana.call("POST", "/orders/", { event_id: A.ev.id, items: [{ lot_id: lotA, quantity: 1 }], coupon_code: "" })).data.order;
  const t3 = (await ana.call("POST", `/orders/${o2.id}/dev-pay`)).data.order.tickets[0].code;
  check("portaria não edita eventos", (await porteiro.call("GET", `/organizers/${A.org}/events`)).status, 403);
  const de = (await porteiro.call("GET", `/organizers/${A.org}/door/events`)).data.events;
  check("portaria vê o evento com contagem", de.map((e) => [e.id, e.tickets, e.checked_in]), [[A.ev.id, 3, 2]]);

  // Cinco aparelhos leem o mesmo ingresso ao mesmo tempo: só um entra.
  const all = await Promise.all([1, 2, 3, 4, 5].map(() => door(porteiro, A.ev.id, t3)));
  check("leitura simultânea: só uma entra", all.map((x) => x.data.checkin.result).sort(), ["already_used", "already_used", "already_used", "already_used", "ok"]);

  // ---- Ingresso estornado ----
  const o3 = (await ana.call("POST", "/orders/", { event_id: A.ev.id, items: [{ lot_id: lotA, quantity: 1 }], coupon_code: "" })).data.order;
  const t4 = (await ana.call("POST", `/orders/${o3.id}/dev-pay`)).data.order.tickets[0].code;
  await webhook({
    id: `evt_estorno_${o3.id}`,
    event: "PAYMENT_REFUNDED",
    payment: { id: `fake_pix_${o3.id}`, status: "REFUNDED", billingType: "PIX", value: 33, externalReference: o3.id },
  });
  check("ingresso estornado não entra", (await door(porteiro, A.ev.id, t4)).data.checkin.result, "cancelled");
  sql(`delete from webhook_events where event_id='evt_estorno_${o3.id}'`);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
