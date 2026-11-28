// Dados de demonstração para ver as telas no computador (só ambiente local, pagamento falso).
// Cria um produtor com 4 eventos (2 futuros, 2 que já passaram) e uma pessoa compradora com
// ingressos, entrada registrada, transferência e um pedido não pago.
// Rodar de novo apaga só os dados de demonstração anteriores (e-mails terminados em demo@example.com) e recria.
// Uso: node scripts/demo.mjs
import { Client, cleanup, sql } from "./e2e/lib.mjs";

const SENHA = "Demo-ticketfoco-2026"; // só para o ambiente local
const contas = {
  comprador: { name: "Maria Comprador", email: "maria.demo@example.com" },
  amiga: { name: "Joana Amiga", email: "joana.demo@example.com" },
  produtor: { name: "Carlos Produtor", email: "carlos.demo@example.com" },
  admin: { name: "Paula Admin", email: "paula.demo@example.com" },
};
const day = 864e5;
const iso = (ms) => new Date(Date.now() + ms).toISOString();

async function must(p, what) {
  const r = await p;
  if (r.status >= 300) throw new Error(`${what}: ${r.status} ${JSON.stringify(r.data)}`);
  return r.data;
}

async function conta(c) {
  const cl = new Client();
  await must(cl.call("POST", "/auth/register", { ...c, password: SENHA }), `cadastro ${c.email}`);
  return cl;
}

cleanup("demo");

const maria = await conta(contas.comprador);
const joana = await conta(contas.amiga);
const carlos = await conta(contas.produtor);
await conta(contas.admin);
sql(`update users set is_platform_admin = true where email = '${contas.admin.email}'`);

const org = (
  await must(
    carlos.call("POST", "/organizers/", {
      name: "Produtora Foco Eventos",
      legal_name: "Foco Eventos LTDA",
      document_type: "cnpj",
      document: "45997418000153",
      phone: "75999990000",
      city: "Feira de Santana",
    }),
    "produtor",
  )
).organizer.id;
sql(`update organizers set status='approved' where id='${org}'`);

async function evento(title, venue, inDays, lots) {
  const ev = (
    await must(
      carlos.call("POST", `/organizers/${org}/events`, {
        title,
        description: "Evento de demonstração.",
        venue_name: venue,
        address: "Av. Getúlio Vargas, 100",
        city: "Feira de Santana",
        state: "BA",
        starts_at: iso(Math.max(inDays, 2) * day), // eventos passados são criados no futuro e depois movidos
        ends_at: null,
        cover_image: "",
        fee_payer: "buyer",
      }),
      title,
    )
  ).event;
  const ids = {};
  for (const [type, price] of lots) {
    const tt = (await must(carlos.call("POST", `/organizers/${org}/events/${ev.id}/ticket-types`, { name: type, description: "" }), type))
      .ticket_type.id;
    ids[type] = (
      await must(
        carlos.call("POST", `/organizers/${org}/ticket-types/${tt}/lots`, {
          name: "1º lote",
          price_cents: price,
          quantity: 200,
          sales_start: null,
          sales_end: null,
        }),
        "lote",
      )
    ).lot.id;
  }
  await must(carlos.call("POST", `/organizers/${org}/events/${ev.id}/publish`), "publicar");
  return { ...ev, lots: ids, inDays };
}

async function comprar(who, ev, items, { pagar = true } = {}) {
  const o = (
    await must(
      who.call("POST", "/orders/", {
        event_id: ev.id,
        items: Object.entries(items).map(([type, quantity]) => ({ lot_id: ev.lots[type], quantity })),
        coupon_code: "",
      }),
      "pedido",
    )
  ).order;
  return pagar ? (await must(who.call("POST", `/orders/${o.id}/dev-pay`), "pagar")).order : o;
}

const forro = await evento("Forró do Parque", "Parque da Cidade", 5, [["Pista", 4000], ["Camarote", 9000]]);
const show = await evento("Show na Praça", "Praça da Matriz", 40, [["Inteira", 6000], ["Meia", 3000]]);
const festival = await evento("Festival de Verão", "Centro de Convenções", -20, [["Pista", 5000]]);
const samba = await evento("Noite do Samba", "Clube de Campo", -60, [["Pista", 3500]]);

await comprar(maria, forro, { Pista: 2 });
const oShow = await comprar(maria, show, { Inteira: 1, Meia: 1 });
const oFest = await comprar(maria, festival, { Pista: 2 });
await comprar(maria, samba, { Pista: 1 });
// Pedido abandonado no Pix (fica escondido em "Meus pedidos").
const abandonado = await comprar(maria, forro, { Camarote: 1 }, { pagar: false });
await must(maria.call("POST", `/orders/${abandonado.id}/cancel`), "cancelar");

// Entrada no festival com um dos ingressos.
await must(
  carlos.call("POST", `/organizers/${org}/events/${festival.id}/checkin`, { code: oFest.tickets[0].code }),
  "entrada",
);

// Transferência aceita (meia do show para a Joana) e uma oferta cancelada.
const meia = oShow.tickets.find((t) => t.description.includes("Meia"));
const inteira = oShow.tickets.find((t) => t.description.includes("Inteira"));
const of1 = (await must(maria.call("POST", `/tickets/${meia.id}/transfer`, { email: contas.amiga.email }), "oferta")).transfers.find(
  (t) => t.ticket_id === meia.id,
);
await must(joana.call("POST", `/transfers/${of1.id}/accept`), "aceitar");
const of2 = (await must(maria.call("POST", `/tickets/${inteira.id}/transfer`, { email: "primo.demo@example.com" }), "oferta 2")).transfers.find(
  (t) => t.ticket_id === inteira.id,
);
await must(maria.call("POST", `/transfers/${of2.id}/cancel`), "cancelar oferta");

// Joana manda um ingresso do forró para a Maria aceitar na tela.
const oJoana = await comprar(joana, forro, { Camarote: 1 });
await must(joana.call("POST", `/tickets/${oJoana.tickets[0].id}/transfer`, { email: contas.comprador.email }), "oferta da Joana");

// Uma compra a mais no show com cancelamento pedido, para a fila do admin.
const oCancel = await comprar(maria, show, { Inteira: 1 });
await must(
  maria.call("POST", `/orders/${oCancel.id}/refund-request`, { reason: "Comprei duas vezes sem querer, quero cancelar esta." }),
  "pedir cancelamento",
);

// Um evento cancelado pelo produtor: a compra da Maria é reembolsada em segundo plano.
const luau = await evento("Luau na Lagoa", "Lagoa Grande", 15, [["Pista", 2500]]);
await comprar(maria, luau, { Pista: 2 });
await must(carlos.call("POST", `/organizers/${org}/events/${luau.id}/cancel`, { reason: "Previsão de chuva forte no fim de semana." }), "cancelar evento");

// Move os eventos passados para trás no tempo.
for (const ev of [festival, samba]) {
  sql(
    `update events set starts_at = now() + interval '${ev.inDays} days', ends_at = now() + interval '${ev.inDays} days' + interval '5 hours' where id='${ev.id}'`,
  );
}
sql(`update tickets set used_at = (select starts_at + interval '1 hour' from events where id='${festival.id}') where id='${oFest.tickets[0].id}'`);
sql(
  `update orders set created_at = (select starts_at - interval '10 days' from events e where e.id = orders.event_id), paid_at = (select starts_at - interval '10 days' from events e where e.id = orders.event_id) where event_id in ('${festival.id}', '${samba.id}')`,
);

console.log(`
Pronto. Abra http://localhost:5173/entrar
  Compradora:  ${contas.comprador.email}   (Minha conta, histórico, comprovante)
  Amiga:       ${contas.amiga.email}   (recebeu um ingresso transferido)
  Produtor:    ${contas.produtor.email}   (painel do produtor e portaria)
  Admin:       ${contas.admin.email}   (Administração > Cancelamentos)
  Senha das quatro: veja a constante SENHA no topo de scripts/demo.mjs
E-mails enviados: http://localhost:8025
`);
process.exit(0);
