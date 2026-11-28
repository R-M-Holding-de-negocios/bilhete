// Tira prints de todas as telas, no computador e no celular, com as contas da demonstração.
// Também aponta problemas que dá para medir: página mais larga que a tela (rolagem para o lado),
// erros no console, textos que ficam pequenos demais no celular e botões menores que um dedo.
//
// Antes: docker compose up -d, npm run dev (frontend) e node scripts/demo.mjs.
// Uso (na pasta frontend): node visual/telas.mjs [filtro]   — prints em frontend/visual/out/
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.join(here, "out");
const BASE = process.env.BASE_URL || "http://localhost:5173";
const filter = process.argv[2] || "";
// A senha das contas de demonstração fica em um lugar só: scripts/demo.mjs.
const SENHA = fs.readFileSync(path.join(here, "../../scripts/demo.mjs"), "utf8").match(/const SENHA = "([^"]+)"/)[1];
const conta = (n) => `${n}.demo@example.com`;

const sizes = {
  pc: { viewport: { width: 1280, height: 800 } },
  cel: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
};

fs.mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const report = [];

async function session(who, size) {
  const ctx = await browser.newContext({ ...sizes[size], locale: "pt-BR", timezoneId: "America/Bahia" });
  if (who) {
    const r = await ctx.request.post(`${BASE}/api/auth/login`, { data: { email: conta(who), password: SENHA } });
    if (!r.ok()) throw new Error(`login ${who}: ${r.status()}`);
  }
  return ctx;
}

const api = async (ctx, p) => (await ctx.request.get(`${BASE}/api${p}`)).json();

async function shot(ctx, size, name, url, act) {
  const file = `${name}.${size}`;
  if (filter && !file.includes(filter)) return;
  const page = await ctx.newPage();
  const errors = [];
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(BASE + url, { waitUntil: "networkidle" });
  if (act) await act(page);
  await page.waitForTimeout(400); // QR Codes e imagens
  await page.screenshot({ path: path.join(OUT, `${file}.png`), fullPage: true });
  const issues = await page.evaluate((mobile) => {
    const out = [];
    const doc = document.documentElement;
    if (doc.scrollWidth > window.innerWidth + 1) {
      // Quem passa da largura da tela.
      const wide = [...document.querySelectorAll("body *")]
        .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
        .slice(0, 3)
        .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).split(" ").slice(0, 3).join(".")}`);
      out.push(`rola para o lado (${doc.scrollWidth}px > ${window.innerWidth}px): ${wide.join(", ")}`);
    }
    if (mobile) {
      const small = [...document.querySelectorAll("button, a.btn, a.btn-primary, a.btn-secondary, input:not([type=checkbox]):not([type=radio]), select")]
        .filter((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 2 && r.height > 2 && r.height < 36;
        })
        .slice(0, 3)
        .map((el) => `"${(el.textContent || el.getAttribute("aria-label") || el.tagName).trim().slice(0, 30)}" (${Math.round(el.getBoundingClientRect().height)}px)`);
      if (small.length) out.push(`botões/campos baixos para o dedo: ${small.join(", ")}`);
    }
    const cut = [...document.querySelectorAll("h1, h2, button, a")]
      .filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflow === "hidden" && !el.className.includes("truncate"))
      .slice(0, 3)
      .map((el) => `"${el.textContent.trim().slice(0, 30)}"`);
    if (cut.length) out.push(`texto cortado: ${cut.join(", ")}`);
    return out;
  }, size === "cel");
  // Visitante: o site pergunta "tem alguém logado?" e a resposta 401 é esperada.
  if (ctx.visitor) errors.splice(0, errors.length, ...errors.filter((e) => !e.includes("401")));
  if (errors.length) issues.push(`erros no console: ${[...new Set(errors)].slice(0, 2).join(" | ").slice(0, 200)}`);
  report.push({ file, issues });
  console.log(`${issues.length ? "!!" : "ok"} ${file}${issues.length ? "\n     " + issues.join("\n     ") : ""}`);
  await page.close();
}

for (const size of Object.keys(sizes)) {
  // ---------- Visitante ----------
  let ctx = await session(null, size);
  ctx.visitor = true;
  const events = (await api(ctx, "/events")).events;
  const forro = events.find((e) => e.title === "Forró do Parque");
  await shot(ctx, size, "01-vitrine", "/");
  await shot(ctx, size, "02-evento", `/e/${forro.slug}`);
  await shot(ctx, size, "03-evento-cancelado", `/e/${(await api(await session("maria", size), "/tickets")).tickets.find((t) => t.event_cancelled)?.event.slug}`);
  await shot(ctx, size, "04-entrar", "/entrar");
  await shot(ctx, size, "05-cadastro", "/cadastro");
  await shot(ctx, size, "06-termos", "/termos");
  await ctx.close();

  // ---------- Compradora (Maria) ----------
  ctx = await session("maria", size);
  const tickets = (await api(ctx, "/tickets")).tickets;
  const orders = (await api(ctx, "/orders/?all=1")).orders;
  const paidForro = orders.find((o) => o.event.title === "Forró do Parque" && o.status === "paid");
  const refundOpen = orders.find((o) => o.refund_open);
  const refunded = orders.find((o) => o.status === "refunded");
  const showPaid = orders.find((o) => o.event.title === "Show na Praça" && o.status === "paid" && !o.refund_open);
  await shot(ctx, size, "10-conta", "/conta");
  await shot(ctx, size, "11-conta-passados", "/conta", (p) => p.getByRole("tab", { name: /Passados/ }).click());
  await shot(ctx, size, "12-pedido-pago", `/pedidos/${paidForro.id}`);
  await shot(ctx, size, "13-pedido-cancelar-form", `/pedidos/${showPaid.id}`, (p) => p.getByText("Quero cancelar esta compra").click());
  await shot(ctx, size, "14-pedido-cancelamento-em-analise", `/pedidos/${refundOpen.id}`);
  await shot(ctx, size, "15-pedido-reembolsado", `/pedidos/${refunded.id}`);
  await shot(ctx, size, "16-comprovante", `/pedidos/${paidForro.id}/comprovante`);
  await shot(ctx, size, "17-ingresso", `/ingressos/${tickets.find((t) => t.status === "valid").id}`);
  await shot(ctx, size, "18-ingressos-do-evento", `/ingressos/evento/${forro.id}`);
  await shot(ctx, size, "19-meus-dados", "/conta/dados");
  await ctx.close();

  // ---------- Amiga (Joana) ----------
  ctx = await session("joana", size);
  await shot(ctx, size, "20-conta-joana", "/conta");
  await ctx.close();

  // ---------- Produtor (Carlos) ----------
  ctx = await session("carlos", size);
  const org = (await api(ctx, "/organizers/mine")).organizers[0];
  const evs = (await api(ctx, `/organizers/${org.id}/events`)).events;
  const fid = evs.find((e) => e.title === "Forró do Parque").id;
  const lid = evs.find((e) => e.status === "cancelled").id;
  await shot(ctx, size, "30-produtor", "/produtor");
  await shot(ctx, size, "31-editor-evento", `/produtor/eventos/${fid}`);
  await shot(ctx, size, "32-cancelar-evento-form", `/produtor/eventos/${fid}`, (p) => p.getByText("Quero cancelar este evento").click());
  await shot(ctx, size, "33-evento-cancelado-reembolsos", `/produtor/eventos/${lid}`);
  await shot(ctx, size, "34-vendas", `/produtor/eventos/${fid}/vendas`);
  await shot(ctx, size, "35-financeiro", "/produtor/financeiro");
  await shot(ctx, size, "36-equipe", "/produtor/equipe");
  await shot(ctx, size, "37-portaria", "/portaria");
  await ctx.close();

  // ---------- Administração (Paula) ----------
  ctx = await session("paula", size);
  for (const [i, tab] of ["Produtores", "Eventos", "Pedidos", "Cancelamentos", "Pessoas", "Auditoria", "Operação"].entries()) {
    await shot(ctx, size, `4${i}-admin-${tab.toLowerCase()}`, "/admin", (p) => p.getByRole("button", { name: tab, exact: true }).click());
  }
  await ctx.close();
}

await browser.close();
const bad = report.filter((r) => r.issues.length);
fs.writeFileSync(path.join(OUT, "relatorio.json"), JSON.stringify(report, null, 2));
console.log(`\n${report.length} prints em ${OUT}; ${bad.length} com algo a conferir.`);
