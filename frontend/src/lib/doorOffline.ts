// Portaria sem internet.
//
// O celular guarda a lista de ingressos do evento (só o resumo SHA-256 de cada código, nunca o código).
// Sem internet, valida por ela e guarda as entradas numa fila, enviada quando a conexão volta.
// Tudo fica no localStorage do aparelho, separado por evento.

export type ManifestTicket = [hash: string, id: string, status: "v" | "u" | "c", name: string, desc: number, usedAt: string | null];

export type Manifest = {
  event: { id: string; title: string; venue_name: string; starts_at: string };
  generated_at: string;
  hash_len: number;
  descriptions: string[];
  tickets: ManifestTicket[];
};

export type QueuedScan = { id: string; ticket_id: string; scanned_at: string };

/** Entradas feitas neste aparelho que a lista baixada ainda não mostra (hash -> horário). */
export type LocalUsed = Record<string, string>;

export type OfflineResult = {
  result: "ok" | "already_used" | "cancelled" | "not_found";
  holder_name?: string;
  description?: string;
  used_at?: string;
  ticket_id?: string;
};

/** Resumo do código igual ao do servidor (ticket.CodeHash): SHA-256 em hexadecimal, primeiros N caracteres. */
export async function codeHash(code: string, len: number): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(code));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, len);
}

/** Mesmo tratamento do servidor para código digitado: só 0-9 e a-f, minúsculo. */
export function normalizeCode(s: string): string {
  return s.toLowerCase().replace(/[^0-9a-f]/g, "");
}

export type Index = Map<string, ManifestTicket>;

export function buildIndex(m: Manifest): Index {
  return new Map(m.tickets.map((t) => [t[0], t]));
}

/** Decide a entrada sem internet. Não grava nada: quem chama marca o uso e põe na fila quando o resultado é ok. */
export function decide(m: Manifest, index: Index, local: LocalUsed, hash: string): OfflineResult {
  const t = index.get(hash);
  if (!t) return { result: "not_found" };
  const [, id, status, name, desc, usedAt] = t;
  const base = { holder_name: name, description: m.descriptions[desc], ticket_id: id };
  if (status === "c") return { result: "cancelled", description: base.description };
  const localAt = local[hash];
  if (status === "u" || localAt) return { ...base, result: "already_used", used_at: localAt ?? usedAt ?? undefined };
  return { ...base, result: "ok" };
}

// ---------- Armazenamento ----------

const key = (eventId: string, part: string) => `door:${eventId}:${part}`;

function read<T>(k: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(k);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

/** Grava; devolve false se o aparelho não tiver espaço. */
function write(k: string, value: unknown): boolean {
  try {
    localStorage.setItem(k, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

export const store = {
  manifest: (eventId: string) => read<Manifest | null>(key(eventId, "manifest"), null),
  saveManifest: (eventId: string, m: Manifest) => write(key(eventId, "manifest"), m),
  local: (eventId: string) => read<LocalUsed>(key(eventId, "local"), {}),
  saveLocal: (eventId: string, l: LocalUsed) => write(key(eventId, "local"), l),
  queue: (eventId: string) => read<QueuedScan[]>(key(eventId, "queue"), []),
  saveQueue: (eventId: string, q: QueuedScan[]) => write(key(eventId, "queue"), q),
  /** Avisos da última sincronização (ingresso que entrou duas vezes, ou cancelado). */
  conflicts: (eventId: string) => read<SyncConflict[]>(key(eventId, "conflicts"), []),
  saveConflicts: (eventId: string, c: SyncConflict[]) => write(key(eventId, "conflicts"), c),
};

export type SyncConflict = { result: "duplicate" | "cancelled"; holder_name?: string; description?: string; at: string };

/** Identificação deste aparelho, para saber de qual portaria veio cada entrada. */
export function deviceId(): string {
  let id = localStorage.getItem("door:device");
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem("door:device", id);
  }
  return id;
}

/**
 * Junta a lista nova com o que este aparelho já fez: entradas locais que a lista nova já mostra como
 * usadas saem do registro local (o servidor já sabe delas).
 */
export function pruneLocal(m: Manifest, local: LocalUsed): LocalUsed {
  const index = buildIndex(m);
  const out: LocalUsed = {};
  for (const [hash, at] of Object.entries(local)) {
    const t = index.get(hash);
    if (t && t[2] === "v") out[hash] = at; // ainda não chegou ao servidor
  }
  return out;
}
