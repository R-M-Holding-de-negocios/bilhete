// Pagamento com o gateway simulado e avisos (webhook) no formato do Asaas.
// Uso: node scripts/e2e/pagamento.mjs
import { check, cleanup, fail, finish, randomCPF, setupEvent, sleep, sql, user, webhook } from "./lib.mjs";

const N_EVT = Math.floor(Math.random() * 1e9);
const notice = (n, event, orderId, valueCents) => ({
  id: `evt_teste_${N_EVT}_${n}`,
  event,
  payment: {
    id: `fake_pix_${orderId}`,
    status: event === "PAYMENT_REFUNDED" ? "REFUNDED" : "RECEIVED",
    billingType: "PIX",
    value: valueCents / 100,
    externalReference: orderId,
  },
});

async function waitStatus(client, orderId, want) {
  let status = "";
  for (let i = 0; i < 20 && status !== want; i++) {
    await sleep(2000);
    status = (await client.call("GET", `/orders/${orderId}`)).data.order.status;
  }
  return status;
}

try {
  const { ev, lot, publish } = await setupEvent();
  const lotId = await lot("Lote único", 5000, 3);
  await publish();
  const cart = (q = 1) => ({ event_id: ev.id, items: [{ lot_id: lotId, quantity: q }], coupon_code: "" });

  const ana = await user("ana");
  const o1 = (await ana.call("POST", "/orders/", cart())).data.order;
  check("pedido de R$ 55,00 (com taxa)", o1.total_cents, 5500);

  // ---- Criar a cobrança ----
  check("pagar sem CPF", (await ana.call("POST", `/orders/${o1.id}/pay`, { method: "pix", cpf: "" })).data.error.code, "cpf_required");
  check("CPF inválido", (await ana.call("POST", `/orders/${o1.id}/pay`, { method: "pix", cpf: "111.111.111-11" })).data.error.code, "invalid_cpf");
  check("método inválido", (await ana.call("POST", `/orders/${o1.id}/pay`, { method: "boleto", cpf: "" })).status, 422);
  const cpf = randomCPF();
  const p1 = await ana.call("POST", `/orders/${o1.id}/pay`, { method: "pix", cpf });
  check("cobrança Pix criada", [p1.status, p1.data.payment.provider, p1.data.payment.method, p1.data.payment.value_cents], [201, "fake", "pix", 5500]);
  check("Pix copia e cola", p1.data.payment.pix_payload.startsWith("PIX-DE-TESTE"), true);
  const p1b = await ana.call("POST", `/orders/${o1.id}/pay`, { method: "pix", cpf: "" });
  check("pagar de novo devolve a mesma cobrança", [p1b.status, p1b.data.payment.id], [200, p1.data.payment.id]);
  check("CPF guardado na conta", (await ana.call("GET", "/auth/me")).data.user.has_cpf, true);
  check("pedido mostra a cobrança", (await ana.call("GET", `/orders/${o1.id}`)).data.order.payment.id, p1.data.payment.id);
  const bob = await user("bob");
  check("outra pessoa não paga o pedido", (await bob.call("POST", `/orders/${o1.id}/pay`, { method: "pix", cpf })).status, 404);

  // ---- Webhook ----
  check("aviso sem token", (await webhook(notice(1, "PAYMENT_RECEIVED", o1.id, 5500), "")).status, 401);
  check("aviso com token errado", (await webhook(notice(1, "PAYMENT_RECEIVED", o1.id, 5500), "x".repeat(30))).status, 401);
  check("aviso inválido", (await webhook({ foo: 1 })).status, 400);
  let r = await webhook(notice(1, "PAYMENT_RECEIVED", o1.id, 5500));
  check("aviso de pagamento aceito", [r.status, r.data.status], [200, "ok"]);
  let o = (await ana.call("GET", `/orders/${o1.id}`)).data.order;
  check("pedido pago e ingresso emitido", [o.status, o.tickets.length, o.payment.status], ["paid", 1, "confirmed"]);
  r = await webhook(notice(1, "PAYMENT_RECEIVED", o1.id, 5500));
  check("mesmo aviso de novo é ignorado", r.data.status, "duplicate");
  await webhook(notice(2, "PAYMENT_CONFIRMED", o1.id, 5500));
  check("outro aviso do mesmo pagamento não duplica ingresso", sql(`select count(*) from tickets where order_id='${o1.id}'`), "1");
  check("avisos gravados", sql(`select count(*) from webhook_events where event_id like 'evt_teste_${N_EVT}_%' and processed_at is not null`), "2");

  // ---- Valor diferente do pedido ----
  const o2 = (await bob.call("POST", "/orders/", cart())).data.order;
  await bob.call("POST", `/orders/${o2.id}/pay`, { method: "pix", cpf: randomCPF() });
  await webhook(notice(3, "PAYMENT_RECEIVED", o2.id, 100));
  check("valor diferente não emite ingresso", (await bob.call("GET", `/orders/${o2.id}`)).data.order.status, "pending");
  check("motivo registrado", sql(`select error like 'valor pago%' from webhook_events where event_id='evt_teste_${N_EVT}_3'`), "t");

  // ---- Pagamento que chega depois do vencimento ----
  const cris = await user("cris");
  const o3 = (await cris.call("POST", "/orders/", cart())).data.order;
  await cris.call("POST", `/orders/${o3.id}/pay`, { method: "pix", cpf: randomCPF() });
  check("lote cheio", sql(`select sold from lots where id='${lotId}'`), "3");
  sql(`update orders set expires_at = now() - interval '1 minute' where id in ('${o2.id}', '${o3.id}')`);
  process.stdout.write("     aguardando o vencimento automático (até 40s)...\n");
  check("pedidos vencem", [await waitStatus(cris, o3.id, "expired"), await waitStatus(bob, o2.id, "expired")], ["expired", "expired"]);
  check("cobrança do pedido vencido é cancelada", sql(`select status from payments where order_id='${o3.id}'`), "cancelled");
  check("estoque liberado", sql(`select sold from lots where id='${lotId}'`), "1");

  await webhook(notice(4, "PAYMENT_RECEIVED", o3.id, 5500));
  o = (await cris.call("GET", `/orders/${o3.id}`)).data.order;
  check("pago depois do vencimento com estoque: reativado", [o.status, o.tickets.length], ["paid", 1]);
  check("estoque baixado de novo", sql(`select sold from lots where id='${lotId}'`), "2");

  const dani = await user("dani");
  check("última unidade vendida para outra pessoa", (await dani.call("POST", "/orders/", cart())).status, 201);
  await webhook(notice(5, "PAYMENT_RECEIVED", o2.id, 5500));
  o = (await bob.call("GET", `/orders/${o2.id}`)).data.order;
  check("pago depois do vencimento sem estoque: marcado para estorno", [o.status, o.tickets?.length ?? 0], ["needs_refund", 0]);
  check("estoque não passa do limite", sql(`select sold from lots where id='${lotId}'`), "3");

  // ---- Estorno ----
  await webhook(notice(6, "PAYMENT_REFUNDED", o1.id, 5500));
  o = (await ana.call("GET", `/orders/${o1.id}`)).data.order;
  check("estorno: pedido reembolsado e ingresso cancelado", [o.status, o.tickets[0].status], ["refunded", "cancelled"]);
  check("estorno devolve o estoque", sql(`select sold from lots where id='${lotId}'`), "2");
  check("ingresso estornado fica no histórico como cancelado", (await ana.call("GET", "/tickets")).data.tickets.map((t) => t.status), ["cancelled"]);
  check("auditoria do pagamento", sql(`select count(*) from audit_logs where entity_id='${o1.id}' and action in ('order.paid','order.refunded','payment.create')`), "3");
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
