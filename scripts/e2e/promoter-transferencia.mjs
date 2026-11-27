// Promoters (link, comissão, painel) e transferência de ingresso.
// Uso: node scripts/e2e/promoter-transferencia.mjs
import { check, cleanup, email, fail, finish, inbox, setupEvent, sql, user, webhook } from "./lib.mjs";

try {
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 10000, 20);
  await seller.call("POST", `/organizers/${org}/events/${ev.id}/coupons`, {
    code: "DESC10", discount_type: "percent", discount_value: 10, max_uses: null, valid_until: null,
  });
  await publish();
  const buy = async (who, qty, extra = {}, pay = true) => {
    const o = (await who.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: qty }], coupon_code: "", ...extra })).data.order;
    if (pay) return (await who.call("POST", `/orders/${o.id}/dev-pay`)).data.order;
    return o;
  };

  // ================= Promoters =================
  const newPromoter = (body) => seller.call("POST", `/organizers/${org}/events/${ev.id}/promoters`, body);
  const p = await newPromoter({ name: "João Promô", email: email("promo"), code: "", commission_bps: 1000 });
  check("promoter criado com código a partir do nome", [p.status, p.data.promoter?.code], [201, "joao-promo"]);
  const pid = p.data.promoter.id;
  check("link do promoter", p.data.promoter.link.endsWith(`/e/${ev.slug}?p=joao-promo`), true);
  check("código repetido", (await newPromoter({ name: "Outro", email: email("outro"), code: "joao-promo", commission_bps: 500 })).data.error.code, "code_taken");
  check("e-mail repetido", (await newPromoter({ name: "Outro", email: email("promo"), code: "outro", commission_bps: 500 })).data.error.code, "email_taken");
  check("e-mail inválido", (await newPromoter({ name: "Outro", email: "x", code: "", commission_bps: 500 })).status, 422);
  check("comissão acima de 100%", (await newPromoter({ name: "Outro", email: email("outro"), code: "", commission_bps: 10001 })).status, 422);

  const ana = await user("ana");
  const bia = await user("bia");
  const caio = await user("caio");
  const o1 = await buy(ana, 2, { promoter_code: "JOAO-PROMO" });
  const o2 = await buy(bia, 1, { promoter_code: "joao-promo", coupon_code: "DESC10" });
  await buy(caio, 1, { promoter_code: "nao-existe" });
  await buy(caio, 1, { promoter_code: "joao-promo" }, false); // pendente: sem comissão
  check("comissões", sql(`select string_agg(amount_cents::text, ',' order by amount_cents) from commissions where promoter_id='${pid}'`), "900,2000");
  check("código inexistente não atrapalha a compra", sql(`select count(*) from orders where event_id='${ev.id}' and promoter_id is null`), "1");

  const promo = await user("promo");
  let panel = (await promo.call("GET", "/promoter")).data;
  const s = panel.promoters[0]?.stats;
  check("painel do promoter", [panel.promoters.length, s?.paid_orders, s?.tickets, s?.sales_cents, s?.pending_cents], [1, 2, 3, 29000, 2900]);
  check("vendas mostram só o primeiro nome", panel.sales.map((x) => x.buyer).sort(), ["Teste", "Teste"]);
  check("quem não é promoter vê painel vazio", (await caio.call("GET", "/promoter")).data.promoters.length, 0);

  await webhook({
    id: `evt_estorno_${o1.id}`, event: "PAYMENT_REFUNDED",
    payment: { id: `fake_pix_${o1.id}`, status: "REFUNDED", billingType: "PIX", value: 220, externalReference: o1.id },
  });
  sql(`delete from webhook_events where event_id='evt_estorno_${o1.id}'`);
  panel = (await promo.call("GET", "/promoter")).data;
  check("estorno cancela a comissão", [panel.promoters[0].stats.pending_cents, panel.promoters[0].stats.cancelled_orders], [900, 1]);

  const list = (await seller.call("GET", `/organizers/${org}/promoters`)).data.promoters;
  check("produtor vê o promoter com números", [list.length, list[0].stats.paid_orders, list[0].stats.pending_cents], [1, 1, 900]);
  const orders = (await seller.call("GET", `/organizers/${org}/events/${ev.id}/orders?status=paid`)).data.orders;
  check("pedido mostra o promoter", orders.filter((o) => o.promoter === "João Promô").length, 1);

  const off = await seller.call("PUT", `/organizers/${org}/promoters/${pid}`, { name: "João Promô", email: email("promo"), code: "joao-promo", commission_bps: 1500, active: false });
  check("desativar promoter", [off.status, off.data.promoter.active, off.data.promoter.commission_bps], [200, false, 1500]);
  const o5 = await buy(caio, 1, { promoter_code: "joao-promo" });
  check("link desativado não grava promoter", sql(`select promoter_id is null from orders where id='${o5.id}'`), "t");
  check("comissão antiga mantém a porcentagem da venda", sql(`select commission_bps from commissions where order_id='${o2.id}'`), "1000");

  // ================= Transferência =================
  const t = o2.tickets[0]; // ingresso da Bia
  const oldCode = t.code;
  const offer = (who, ticketId, mail) => who.call("POST", `/tickets/${ticketId}/transfer`, { email: mail });
  check("não transfere ingresso de outra pessoa", (await offer(ana, t.id, email("caio"))).status, 404);
  check("não transfere para si mesma", (await offer(bia, t.id, email("bia"))).status, 422);
  const of1 = await offer(bia, t.id, email("dani"));
  check("oferta criada", [of1.status, of1.data.transfers[0]?.direction, of1.data.transfers[0]?.other_email], [201, "out", email("dani")]);
  check("só uma oferta aberta por ingresso", (await offer(bia, t.id, email("caio"))).data.error.code, "transfer_pending");
  const offerMail = await inbox(email("dani"));
  check("e-mail para quem vai receber (ainda sem conta)", offerMail[0]?.Subject, "Teste bia quer transferir um ingresso para você");

  const dani = await user("dani"); // cria a conta depois da oferta
  const incoming = (await dani.call("GET", "/transfers")).data.transfers;
  check("quem recebe vê a oferta", [incoming.length, incoming[0]?.direction, incoming[0]?.other_name], [1, "in", "Teste bia"]);
  check("terceiro não aceita", (await caio.call("POST", `/transfers/${incoming[0].id}/accept`)).status, 404);
  const acc = await dani.call("POST", `/transfers/${incoming[0].id}/accept`);
  check("aceitar", acc.status, 200);
  const mine = (await dani.call("GET", `/tickets/${t.id}`)).data.ticket;
  check("ingresso mudou de dono e de código", [mine.status, mine.code !== oldCode, mine.code.length], ["valid", true, 32]);
  check("quem passou não vê mais o ingresso", (await bia.call("GET", `/tickets/${t.id}`)).status, 404);
  check("aparece em Meus ingressos de quem recebeu", (await dani.call("GET", "/tickets")).data.tickets.map((x) => x.id), [t.id]);
  const door = (code) => seller.call("POST", `/organizers/${org}/events/${ev.id}/checkin`, { code });
  check("QR antigo não entra", (await door(oldCode)).data.checkin.result, "not_found");
  const got = (await inbox(email("dani"), { subject: "Você recebeu" })).find((m) => m.Subject.startsWith("Você recebeu"));
  check("e-mail com o ingresso novo", [got?.Inline?.length, got?.Text.includes(mine.code)], [1, true]);
  check("QR novo entra", (await door(mine.code)).data.checkin.result, "ok");
  check("ingresso usado não pode ser transferido", (await offer(dani, t.id, email("ana"))).data.error.code, "not_transferable");

  // Cancelar oferta e prazo perto do evento.
  const caioTicket = o5.tickets[0];
  const of2 = await offer(caio, caioTicket.id, email("ana"));
  check("cancelar oferta", (await caio.call("POST", `/transfers/${of2.data.transfers[0].id}/cancel`)).data.transfers.length, 0);
  check("oferta cancelada não pode ser aceita", (await ana.call("POST", `/transfers/${of2.data.transfers[0].id}/accept`)).status, 404);
  sql(`update events set starts_at = now() + interval '1 hour' where id='${ev.id}'`);
  check("perto do evento não transfere", (await offer(caio, caioTicket.id, email("ana"))).data.error.code, "transfer_closed");
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
