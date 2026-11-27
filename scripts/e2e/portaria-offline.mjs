// Portaria sem internet: lista do evento, validação no aparelho, envio depois, duplicidade entre portarias.
// Usa o mesmo código do celular (frontend/src/lib/doorOffline.ts) para conferir que aparelho e servidor batem.
// Uso: node scripts/e2e/portaria-offline.mjs
import { randomUUID } from "node:crypto";
import { check, cleanup, email, fail, finish, setupEvent, sql, user } from "./lib.mjs";
import * as offline from "../../frontend/src/lib/doorOffline.ts";

try {
  const { seller, org, ev, lot, publish } = await setupEvent();
  const lotId = await lot("Pista", 4000, 50);
  await publish();
  const buy = async (who, qty) => {
    const o = (await who.call("POST", "/orders/", { event_id: ev.id, items: [{ lot_id: lotId, quantity: qty }], coupon_code: "" })).data.order;
    return (await who.call("POST", `/orders/${o.id}/dev-pay`)).data.order;
  };
  const ana = await user("ana");
  const bia = await user("bia");
  const oa = await buy(ana, 3);
  const ob = await buy(bia, 1);
  const [t1, t2, t3] = oa.tickets;
  const tb = ob.tickets[0];

  // Equipe: duas pessoas na portaria e uma no financeiro.
  const door1 = await user("porta1");
  const door2 = await user("porta2");
  const fin = await user("fin");
  for (const [who, role] of [[door1, "door"], [door2, "door"], [fin, "finance"]]) {
    await seller.call("POST", `/organizers/${org}/members`, { email: email(who === door1 ? "porta1" : who === door2 ? "porta2" : "fin"), role });
  }
  const manifestOf = (who) => who.call("GET", `/organizers/${org}/events/${ev.id}/door/manifest`);
  const syncAs = (who, device, scans) => who.call("POST", `/organizers/${org}/events/${ev.id}/door/sync`, { device_id: device, scans });

  // ---------- Lista ----------
  check("financeiro não baixa a lista", (await manifestOf(fin)).status, 403);
  const mr = await manifestOf(door1);
  const m = mr.data;
  check("portaria baixa a lista", [mr.status, m.tickets.length, m.event.title.startsWith("Evento de Teste")], [200, 4, true]);
  const text = JSON.stringify(m);
  check("lista não traz os códigos", [t1.code, t2.code, tb.code].some((c) => text.includes(c)), false);
  check("lista não traz e-mail", text.includes("@example.com"), false);
  const hash1 = await offline.codeHash(t1.code, m.hash_len);
  const index = offline.buildIndex(m);
  check("celular e servidor calculam o mesmo resumo", index.get(hash1)?.[1], t1.id);
  check("nome curto na lista", index.get(hash1)?.[3], "Teste a.");

  // ---------- Decisão no aparelho ----------
  const local = {};
  let d = offline.decide(m, index, local, hash1);
  check("sem internet: ingresso válido entra", [d.result, d.ticket_id, d.description], ["ok", t1.id, "Pista · Pista"]);
  local[hash1] = new Date().toISOString();
  check("sem internet: mesmo QR de novo é recusado", offline.decide(m, index, local, hash1).result, "already_used");
  check("sem internet: código desconhecido", offline.decide(m, index, local, await offline.codeHash("f".repeat(32), m.hash_len)).result, "not_found");
  check("código digitado é normalizado", offline.normalizeCode(" AB-12 cd "), "ab12cd");

  // ---------- Envio ----------
  const now = () => new Date().toISOString();
  const s1 = { id: randomUUID(), ticket_id: t1.id, scanned_at: now() };
  let r = await syncAs(door1, "aparelho-1", [s1]);
  check("envio registra a entrada", r.data.results.map((x) => x.result), ["ok"]);
  check("ingresso marcado como usado", sql(`select status from tickets where id='${t1.id}'`), "used");
  check("reenvio não duplica", (await syncAs(door1, "aparelho-1", [s1])).data.results[0].result, "ok");
  check("um registro de entrada só", sql(`select count(*) from checkins where ticket_id='${t1.id}'`), "1");

  // Duas portarias sem internet deixaram o mesmo ingresso passar.
  const s2a = { id: randomUUID(), ticket_id: t2.id, scanned_at: now() };
  const s2b = { id: randomUUID(), ticket_id: t2.id, scanned_at: now() };
  await syncAs(door1, "aparelho-1", [s2a]);
  r = await syncAs(door2, "aparelho-2", [s2b]);
  check("mesmo ingresso em duas portarias: avisa", [r.data.results[0].result, r.data.results[0].holder_name], ["duplicate", "Teste ana"]);

  // A resposta online se perdeu e o mesmo aparelho validou de novo sem internet: não é duplicidade.
  const online = (await door1.call("POST", `/organizers/${org}/events/${ev.id}/checkin`, { code: t3.code })).data.checkin;
  check("entrada online", online.result, "ok");
  r = await syncAs(door1, "aparelho-1", [{ id: randomUUID(), ticket_id: t3.id, scanned_at: now() }]);
  check("mesma pessoa, mesma portaria, logo depois: não acusa", r.data.results[0].result, "ok");

  // Ingresso estornado depois que a lista foi baixada.
  sql(`update tickets set status='cancelled' where id='${tb.id}'`);
  r = await syncAs(door2, "aparelho-2", [{ id: randomUUID(), ticket_id: tb.id, scanned_at: now() }]);
  check("entrou com ingresso cancelado: avisa", r.data.results[0].result, "cancelled");

  // Dados inválidos e hora do celular errada.
  r = await syncAs(door1, "aparelho-1", [{ id: randomUUID(), ticket_id: randomUUID(), scanned_at: now() }, { id: "x", ticket_id: "y" }]);
  check("ingresso de fora do evento é ignorado", r.data.results.map((x) => x.result), ["invalid", "invalid"]);
  check("sem identificação do aparelho", (await syncAs(door1, "", [])).status, 422);
  check("financeiro não envia entradas", (await syncAs(fin, "x", [])).status, 403);
  const future = new Date(Date.now() + 864e5).toISOString();
  const o2 = await buy(ana, 1);
  await syncAs(door1, "aparelho-1", [{ id: randomUUID(), ticket_id: o2.tickets[0].id, scanned_at: future }]);
  check("hora no futuro vira a hora do servidor", sql(`select used_at <= now() from tickets where id='${o2.tickets[0].id}'`), "t");

  // Lista nova e contagem.
  const m2 = (await manifestOf(door1)).data;
  check("lista nova mostra os usados", m2.tickets.filter((t) => t[2] === "u").length, 4);
  check("registro local limpo quando o servidor já sabe", offline.pruneLocal(m2, local), {});
  const doorEv = (await door1.call("GET", `/organizers/${org}/door/events`)).data.events.find((e) => e.id === ev.id);
  check("problemas sem internet contados na lista de eventos", doorEv.offline_conflicts, 2);
  check("auditoria do envio", Number(sql(`select count(*) from audit_logs where action='ticket.offline_sync' and entity_id='${ev.id}'`)) >= 5, true);
} catch (e) {
  fail(e);
} finally {
  cleanup();
  finish();
}
