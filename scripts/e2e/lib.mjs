// Utilidades dos testes de ponta a ponta contra a API local (docker compose up -d).
// Cada teste cria seus dados com e-mails terminados em <N>@example.com e apaga tudo no final.
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const B = "http://localhost:8080/api";
export const N = Math.floor(Math.random() * 1e9);
export const PASS = `Senha-teste-${N}`;
export const WEBHOOK_TOKEN = process.env.ASAAS_WEBHOOK_TOKEN || "token-de-webhook-local";
let failed = 0;

export function check(name, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) failed++;
  console.log(`${ok ? "ok  " : "FALHOU"} ${name}${ok ? "" : ` -> veio ${JSON.stringify(got)}, esperado ${JSON.stringify(want)}`}`);
  return ok;
}

const root = fileURLToPath(new URL("../..", import.meta.url));

export function sql(q) {
  return execSync(`docker compose exec -T db psql -U ticketfoco -d ticketfoco -qtAc "${q.replace(/"/g, '\\"')}"`, {
    cwd: root,
    encoding: "utf8",
  }).trim();
}

// Cada cliente de teste é um visitante com IP próprio, para os limites por IP não somarem entre testes
// seguidos. Só funciona no ambiente local: em produção o Caddy sobrescreve este cabeçalho.
let clients = 0;
const ipBase = Math.floor(Math.random() * 200) + 20;

export class Client {
  cookie = "";
  ip = `10.${ipBase}.${Math.floor(++clients / 250)}.${(clients % 250) + 1}`;
  async call(method, path, body, headers = {}) {
    const res = await fetch(B + path, {
      method,
      headers: {
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(this.cookie ? { Cookie: this.cookie } : {}),
        "X-Real-IP": this.ip,
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const set = res.headers.get("set-cookie");
    if (set) this.cookie = set.split(";")[0];
    const text = await res.text();
    let data = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { status: res.status, data };
  }
}

export function email(tag) {
  return `${tag}${N}@example.com`;
}

export async function user(tag) {
  const c = new Client();
  const r = await c.call("POST", "/auth/register", { name: `Teste ${tag}`, email: email(tag), password: PASS });
  if (r.status !== 201) throw new Error(`cadastro ${tag}: ${r.status} ${JSON.stringify(r.data)}`);
  c.user = r.data.user;
  return c;
}

export const iso = (ms) => new Date(Date.now() + ms).toISOString();
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// CNPJs válidos diferentes por execução não são necessários: o documento é único, então geramos um CPF válido.
export function randomCPF() {
  const d = Array.from({ length: 9 }, () => Math.floor(Math.random() * 10));
  for (const len of [9, 10]) {
    let s = 0;
    for (let i = 0; i < len; i++) s += d[i] * (len + 1 - i);
    const r = (s * 10) % 11;
    d.push(r === 10 ? 0 : r);
  }
  return d.join("");
}

let sellers = 0;

/** Produtor aprovado com um evento publicado e um tipo de ingresso. */
export async function setupEvent({ feePayer = "buyer", startsInMs = 30 * 864e5, wallet = "" } = {}) {
  const seller = await user(sellers++ === 0 ? "vendedor" : `vendedor${sellers}`);
  const org = (
    await seller.call("POST", "/organizers/", {
      name: "Produtora Teste",
      legal_name: "Pessoa Teste",
      document_type: "cpf",
      document: randomCPF(),
      phone: "75999990000",
      city: "Feira de Santana",
    })
  ).data.organizer.id;
  sql(`update organizers set status='approved', wallet_id='${wallet}' where id='${org}'`);
  const ev = (
    await seller.call("POST", `/organizers/${org}/events`, {
      title: `Evento de Teste ${N}`,
      description: "",
      venue_name: "Local",
      address: "Rua A, 1",
      city: "Feira de Santana",
      state: "BA",
      starts_at: iso(startsInMs),
      ends_at: null,
      cover_image: "",
      fee_payer: feePayer,
    })
  ).data.event;
  const tt = (await seller.call("POST", `/organizers/${org}/events/${ev.id}/ticket-types`, { name: "Pista", description: "" }))
    .data.ticket_type.id;
  const lot = async (name, price_cents, quantity) =>
    (
      await seller.call("POST", `/organizers/${org}/ticket-types/${tt}/lots`, {
        name,
        price_cents,
        quantity,
        sales_start: null,
        sales_end: null,
      })
    ).data.lot.id;
  return { seller, org, ev, tt, lot, publish: () => seller.call("POST", `/organizers/${org}/events/${ev.id}/publish`) };
}

/** Envia um aviso no formato do Asaas para a rota de webhook. */
export function webhook(body, token = WEBHOOK_TOKEN) {
  return new Client().call("POST", "/webhooks/asaas", body, { "asaas-access-token": token });
}

/** Apaga tudo o que foi criado pelos usuários de teste desta execução. */
export function cleanup(n = N) {
  const like = `%${n}@example.com`;
  const users = `(select id from users where email like '${like}')`;
  const orgs = `(select organizer_id from organizer_members m join users u on u.id=m.user_id where u.email like '${like}' and m.role='admin')`;
  const events = `(select id from events where organizer_id in ${orgs})`;
  const orders = `(select id from orders where user_id in ${users} or event_id in ${events})`;
  const stmts = [
    `delete from webhook_events where payload->'payment'->>'externalReference' in (select id::text from orders where id in ${orders})`,
    `delete from jobs where payload->>'order_id' in (select id::text from orders where id in ${orders})`,
    `delete from jobs where payload->>'user_id' in (select id::text from users where email like '${like}')`,
    `delete from jobs where payload->>'transfer_id' in (select id::text from ticket_transfers where from_user_id in ${users})`,
    `delete from payments where order_id in ${orders}`,
    `delete from tickets where order_id in ${orders}`,
    `delete from orders where id in ${orders}`,
    `delete from events where id in ${events}`,
    `delete from organizers where id in ${orgs}`,
    `delete from users where email like '${like}'`,
  ];
  for (const s of extraCleanup) stmts.unshift(s(users, orgs, events, orders));
  sql(stmts.join("; "));
}

/** Testes de módulos novos registram aqui as tabelas extras a limpar (antes das demais). */
export const extraCleanup = [];

export function finish() {
  console.log(failed ? `\n${failed} FALHA(S)` : "\nTudo certo. Dados de teste apagados.");
  process.exit(failed ? 1 : 0);
}

export function fail(e) {
  failed++;
  console.error("ERRO NO TESTE:", e);
}

/** Busca os e-mails recebidos pelo Mailpit (ambiente local) para um destinatário. */
export async function inbox(to, { wait = 15000, subject = "" } = {}) {
  const until = Date.now() + wait;
  for (;;) {
    const r = await fetch(`http://localhost:8025/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`);
    const list = (await r.json()).messages ?? [];
    if (list.some((m) => m.Subject.startsWith(subject)) || Date.now() > until) {
      return Promise.all(list.map(async (m) => (await fetch(`http://localhost:8025/api/v1/message/${m.ID}`)).json()));
    }
    await sleep(1000);
  }
}
