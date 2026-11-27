import jsQR from "jsqr";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { ApiError, api, errorMessage, type CheckinResult, type DoorEvent } from "../../lib/api";
import * as offline from "../../lib/doorOffline";
import type { Manifest } from "../../lib/doorOffline";
import { formatDateTime } from "../../lib/format";

/** Lista dos eventos em que a pessoa pode trabalhar na portaria. */
export function DoorHome() {
  const { data, error, reload } = useLoad(async () => {
    const orgs = (await api.myOrganizers()).organizers.filter(
      (o) => o.status === "approved" && (o.role === "admin" || o.role === "door"),
    );
    return Promise.all(orgs.map(async (org) => ({ org, events: (await api.doorEvents(org.id)).events })));
  }, []);

  if (error) return <LoadError message={error} retry={reload} />;
  if (!data) return <Loading />;

  const total = data.reduce((n, g) => n + g.events.length, 0);
  return (
    <div className="page max-w-2xl">
      <h1 className="text-2xl font-bold tracking-tight">Portaria</h1>
      <p className="mt-1 text-zinc-600">Escolha o evento para começar a validar os ingressos.</p>
      <div className="mt-6 space-y-6">
        {total === 0 ? (
          <Empty title="Nenhum evento acontecendo agora">
            Aparecem aqui os eventos publicados que ainda não terminaram.
          </Empty>
        ) : (
          data.map(({ org, events }) =>
            events.length === 0 ? null : (
              <section key={org.id}>
                {data.length > 1 ? <h2 className="mb-2 text-sm font-medium text-zinc-500">{org.name}</h2> : null}
                <ul className="card divide-y divide-zinc-200">
                  {events.map((e) => (
                    <li key={e.id}>
                      <Link
                        to={`/portaria/${org.id}/${e.id}`}
                        className="flex items-center justify-between gap-4 px-5 py-4 hover:bg-zinc-50"
                      >
                        <div className="min-w-0">
                          <p className="truncate font-medium">{e.title}</p>
                          <p className="text-sm text-zinc-600">
                            {formatDateTime(e.starts_at)} · {e.venue_name}
                          </p>
                        </div>
                        <span className="text-right text-sm whitespace-nowrap text-zinc-600 tabular-nums">
                          {e.checked_in} / {e.tickets} entraram
                          {e.offline_conflicts > 0 ? (
                            <span className="block text-xs font-medium text-red-700">
                              {e.offline_conflicts} entrada(s) duplicada(s) sem internet
                            </span>
                          ) : null}
                        </span>
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ),
          )
        )}
      </div>
    </div>
  );
}

type Shown = CheckinResult & { at: number; offline?: boolean; hint?: string };

const resultView: Record<CheckinResult["result"], { tone: string; title: string }> = {
  ok: { tone: "bg-emerald-600", title: "Entrada liberada" },
  already_used: { tone: "bg-red-600", title: "Ingresso já utilizado" },
  cancelled: { tone: "bg-red-600", title: "Ingresso cancelado" },
  wrong_event: { tone: "bg-amber-600", title: "Ingresso de outro evento" },
  not_found: { tone: "bg-red-600", title: "Ingresso não encontrado" },
};

const timeFmt = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });
const clockFmt = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit" });

const ONLINE_TIMEOUT = 3000; // sem resposta nesse tempo, valida pela lista salva
const MANIFEST_EVERY = 60_000;
const SYNC_EVERY = 10_000;

/** Tenta online; devolve null quando é caso de usar a lista salva (sem rede, lento ou servidor fora). */
async function checkinOnline(orgId: string, eventId: string, code: string): Promise<CheckinResult | null> {
  const timeout = new Promise<null>((resolve) => setTimeout(() => resolve(null), ONLINE_TIMEOUT));
  try {
    const r = await Promise.race([api.checkin(orgId, eventId, code).then((x) => x.checkin), timeout]);
    return r;
  } catch (e) {
    if (e instanceof ApiError && (e.status === 0 || e.status === 429 || e.status >= 500)) return null;
    throw e;
  }
}

/** Leitor de QR Code da portaria. Funciona sem internet pela lista salva no aparelho. */
export function DoorScanner() {
  const { orgId = "", eventId = "" } = useParams();
  const [event, setEvent] = useState<DoorEvent | null>(null);
  const [eventAt, setEventAt] = useState(0); // quando a contagem online foi lida
  const [manifest, setManifest] = useState<Manifest | null>(() => offline.store.manifest(eventId));
  const [queueSize, setQueueSize] = useState(() => offline.store.queue(eventId).length);
  const [localCount, setLocalCount] = useState(() => Object.keys(offline.store.local(eventId)).length);
  const [conflicts, setConflicts] = useState(() => offline.store.conflicts(eventId));
  const [online, setOnline] = useState(() => navigator.onLine);
  const [offlineOnly, setOfflineOnly] = useState(() => localStorage.getItem("door:offlineOnly") === "1");
  const [result, setResult] = useState<Shown | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [storageFull, setStorageFull] = useState(false);
  const [manual, setManual] = useState("");
  const busy = useRef(false);
  const syncing = useRef(false);
  const recent = useRef(new Map<string, number>()); // código -> quando foi lido (evita repetir a mesma leitura)
  const index = useMemo(() => (manifest ? offline.buildIndex(manifest) : null), [manifest]);

  // Situação da conexão.
  useEffect(() => {
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);

  const refreshCount = useCallback(() => {
    api
      .doorEvents(orgId)
      .then((r) => {
        setEvent(r.events.find((e) => e.id === eventId) ?? null);
        setEventAt(Date.now());
        setOnline(true);
      })
      .catch(() => {});
  }, [orgId, eventId]);

  // Baixa a lista do evento (na abertura e a cada minuto, se houver internet).
  const refreshManifest = useCallback(async () => {
    try {
      const m = await api.doorManifest(orgId, eventId);
      const local = offline.pruneLocal(m, offline.store.local(eventId));
      const ok = offline.store.saveManifest(eventId, m) && offline.store.saveLocal(eventId, local);
      setStorageFull(!ok);
      setManifest(m);
      setLocalCount(Object.keys(local).length);
    } catch {
      /* sem internet: segue com a lista salva */
    }
  }, [orgId, eventId]);

  // Envia as entradas feitas sem internet.
  const sync = useCallback(async () => {
    if (syncing.current) return;
    const queue = offline.store.queue(eventId);
    if (queue.length === 0) return;
    syncing.current = true;
    try {
      const batch = queue.slice(0, 200);
      const { results } = await api.doorSync(orgId, eventId, offline.deviceId(), batch);
      const done = new Set(results.map((r) => r.id));
      const rest = offline.store.queue(eventId).filter((s) => !done.has(s.id));
      offline.store.saveQueue(eventId, rest);
      setQueueSize(rest.length);
      const fresh = results
        .filter((r) => r.result === "duplicate" || r.result === "cancelled")
        .map((r) => ({
          result: r.result as "duplicate" | "cancelled",
          holder_name: r.holder_name,
          description: r.description,
          at: batch.find((s) => s.id === r.id)?.scanned_at ?? new Date().toISOString(),
        }));
      if (fresh.length > 0) {
        const all = [...offline.store.conflicts(eventId), ...fresh];
        offline.store.saveConflicts(eventId, all);
        setConflicts(all);
      }
      setOnline(true);
      refreshCount();
    } catch {
      /* tenta de novo no próximo ciclo */
    } finally {
      syncing.current = false;
    }
  }, [orgId, eventId, refreshCount]);

  useEffect(() => {
    refreshCount();
    refreshManifest();
    sync();
    const t1 = setInterval(refreshCount, 15000);
    const t2 = setInterval(refreshManifest, MANIFEST_EVERY);
    const t3 = setInterval(sync, SYNC_EVERY);
    window.addEventListener("online", sync);
    return () => {
      clearInterval(t1);
      clearInterval(t2);
      clearInterval(t3);
      window.removeEventListener("online", sync);
    };
  }, [refreshCount, refreshManifest, sync]);

  function show(r: Shown) {
    setResult(r);
    navigator.vibrate?.(r.result === "ok" ? 120 : [80, 60, 80, 60, 200]);
  }

  /** Marca no aparelho que este código entrou (para recusar o mesmo QR se a internet cair). */
  async function markLocal(code: string, queueTicket?: string) {
    if (!manifest) return;
    const hash = await offline.codeHash(code, manifest.hash_len);
    const local = offline.store.local(eventId);
    const now = new Date().toISOString();
    local[hash] = now;
    let ok = offline.store.saveLocal(eventId, local);
    setLocalCount(Object.keys(local).length);
    if (queueTicket) {
      const queue = [...offline.store.queue(eventId), { id: crypto.randomUUID(), ticket_id: queueTicket, scanned_at: now }];
      ok = offline.store.saveQueue(eventId, queue) && ok;
      setQueueSize(queue.length);
    }
    if (!ok) setStorageFull(true);
  }

  async function validateOffline(code: string) {
    if (!manifest || !index) {
      setError("Sem internet e sem a lista do evento salva neste aparelho. Conecte-se para baixar a lista.");
      return;
    }
    const hash = await offline.codeHash(code, manifest.hash_len);
    const r = offline.decide(manifest, index, offline.store.local(eventId), hash);
    if (r.result === "ok") await markLocal(code, r.ticket_id);
    show({
      ...r,
      at: Date.now(),
      offline: true,
      hint:
        r.result === "not_found"
          ? `Não está na lista salva às ${clockFmt.format(new Date(manifest.generated_at))}. Se foi comprado depois disso, valide quando a internet voltar.`
          : undefined,
    });
  }

  const validate = async (raw: string) => {
    const code = offline.normalizeCode(raw);
    const last = recent.current.get(code);
    if (!code || busy.current || (last && Date.now() - last < 4000)) return;
    recent.current.set(code, Date.now());
    busy.current = true;
    setError(null);
    try {
      if (code.length !== 32) {
        show({ result: "not_found", at: Date.now() });
        return;
      }
      const r = offlineOnly ? null : await checkinOnline(orgId, eventId, code);
      if (r === null) {
        if (!offlineOnly) setOnline(false);
        await validateOffline(code);
        return;
      }
      setOnline(true);
      show({ ...r, at: Date.now() });
      if (r.result === "ok") {
        setEvent((e) => (e ? { ...e, checked_in: e.checked_in + 1 } : e));
        await markLocal(code);
      }
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      busy.current = false;
    }
  };
  const validateRef = useRef(validate);
  validateRef.current = validate;
  const onCode = useCallback((code: string) => validateRef.current(code), []);

  // O resultado some sozinho depois de alguns segundos.
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), result.hint ? 6000 : 3500);
    return () => clearTimeout(timer);
  }, [result]);

  function onManual(e: FormEvent) {
    e.preventDefault();
    recent.current.delete(offline.normalizeCode(manual));
    validate(manual);
    setManual("");
  }

  function toggleOfflineOnly() {
    const next = !offlineOnly;
    setOfflineOnly(next);
    localStorage.setItem("door:offlineOnly", next ? "1" : "0");
  }

  function clearConflicts() {
    offline.store.saveConflicts(eventId, []);
    setConflicts([]);
  }

  // Contagem: a do servidor (mais as entradas ainda na fila) se for recente; senão, a da lista salva.
  const manifestUsed = manifest ? manifest.tickets.filter((t) => t[2] === "u").length + localCount : 0;
  const manifestTotal = manifest ? manifest.tickets.filter((t) => t[2] !== "c").length : 0;
  const fresh = event && Date.now() - eventAt < 30000;
  const count = fresh ? { used: event.checked_in + queueSize, total: event.tickets } : manifest ? { used: manifestUsed, total: manifestTotal } : null;
  const title = event?.title ?? manifest?.event.title ?? "Portaria";
  const working = offlineOnly || !online ? "offline" : "online";
  const view = result ? resultView[result.result] : null;

  return (
    <div className="mx-auto max-w-xl px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <Link to="/portaria" className="text-sm font-medium text-brand-600 hover:underline">
          ← Eventos
        </Link>
        {count ? (
          <span className="text-sm text-zinc-600 tabular-nums">
            <span className="font-semibold text-zinc-900">{count.used}</span> de {count.total} entraram
          </span>
        ) : null}
      </div>
      <h1 className="mt-2 truncate text-xl font-bold tracking-tight">{title}</h1>

      <div
        role="status"
        className={`mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-3 py-2 text-sm ${
          working === "online" ? "bg-emerald-50 text-emerald-900" : "bg-amber-50 text-amber-900"
        }`}
      >
        <span className="flex items-center gap-2 font-medium">
          <span className={`size-2 rounded-full ${working === "online" ? "bg-emerald-500" : "bg-amber-500"}`} />
          {working === "online" ? "Online" : offlineOnly ? "Usando só a lista salva" : "Sem internet: validando pela lista salva"}
        </span>
        <span className="text-xs opacity-80">
          {manifest
            ? `Lista de ${clockFmt.format(new Date(manifest.generated_at))} · ${manifest.tickets.length} ingressos`
            : "Lista ainda não baixada"}
        </span>
        {queueSize > 0 ? <span className="text-xs font-medium">{queueSize} entrada(s) aguardando envio</span> : null}
      </div>

      {conflicts.length > 0 ? (
        <div role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-900">
          <p className="font-medium">
            {conflicts.length} entrada(s) sem internet com problema, descobertas ao sincronizar:
          </p>
          <ul className="mt-1 space-y-0.5">
            {conflicts.slice(-10).map((c, i) => (
              <li key={i}>
                {clockFmt.format(new Date(c.at))} · {c.holder_name ?? "Titular"} · {c.description} ·{" "}
                {c.result === "duplicate" ? "já tinha entrado por outra portaria" : "ingresso cancelado"}
              </li>
            ))}
          </ul>
          <button onClick={clearConflicts} className="mt-2 text-xs font-medium underline">
            Ciente, limpar avisos
          </button>
        </div>
      ) : null}

      {storageFull ? (
        <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          Sem espaço no navegador para guardar a lista. Libere espaço ou use outro aparelho para o modo sem internet.
        </p>
      ) : null}

      <div className="relative mt-4 overflow-hidden rounded-2xl bg-black">
        <Camera onCode={onCode} />
        {view && result ? (
          <div className={`absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white ${view.tone}`}>
            <p className="text-3xl font-bold">{view.title}</p>
            {result.result === "already_used" && result.used_at ? (
              <p className="mt-2 text-lg">Entrou em {timeFmt.format(new Date(result.used_at))}</p>
            ) : null}
            {result.holder_name ? <p className="mt-3 text-xl font-medium">{result.holder_name}</p> : null}
            {result.description ? <p className="mt-1 text-lg opacity-90">{result.description}</p> : null}
            {result.hint ? <p className="mt-3 text-sm opacity-90">{result.hint}</p> : null}
            {result.offline ? <p className="mt-3 rounded bg-black/20 px-2 py-0.5 text-xs">validado sem internet</p> : null}
            <button onClick={() => setResult(null)} className="mt-6 rounded-lg bg-white/20 px-4 py-2 font-medium">
              Ler o próximo
            </button>
          </div>
        ) : null}
      </div>

      {error ? (
        <p role="alert" className="mt-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800">
          {error}
        </p>
      ) : null}

      <form onSubmit={onManual} className="mt-4 flex gap-2">
        <input
          className="input font-mono"
          placeholder="Ou digite o código do ingresso"
          value={manual}
          onChange={(e) => setManual(e.target.value)}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
        />
        <button type="submit" className="btn-primary" disabled={manual.trim() === ""}>
          Validar
        </button>
      </form>

      <div className="mt-4 flex flex-wrap items-center justify-between gap-3 text-sm">
        <label className="flex cursor-pointer items-center gap-2">
          <input type="checkbox" checked={offlineOnly} onChange={toggleOfflineOnly} />
          Usar só a lista salva (internet ruim)
        </label>
        <button onClick={() => refreshManifest()} className="btn-secondary btn-sm">
          Atualizar lista agora
        </button>
      </div>
      <p className="mt-3 text-xs text-zinc-500">
        Abra esta tela com internet antes de começar: a lista do evento fica salva no aparelho. Sem internet, as entradas
        são guardadas e enviadas quando a conexão voltar. Com várias portarias sem internet ao mesmo tempo, o mesmo
        ingresso pode passar em duas delas; isso aparece aqui quando sincronizar.
      </p>
    </div>
  );
}

/** Mostra a câmera traseira e chama onCode a cada QR Code lido. */
function Camera({ onCode }: { onCode: (code: string) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let frame = 0;
    let stopped = false;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true });

    async function start() {
      if (!navigator.mediaDevices?.getUserMedia) {
        setProblem("Este navegador não permite usar a câmera aqui. Use o Chrome ou o Safari, com o site em https.");
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
      } catch {
        setProblem("Não foi possível abrir a câmera. Permita o acesso à câmera nas configurações do navegador.");
        return;
      }
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play().catch(() => {});
      scan();
    }

    function scan() {
      if (stopped) return;
      const video = videoRef.current;
      if (video && ctx && video.readyState >= 2 && video.videoWidth > 0) {
        const scale = Math.min(1, 640 / video.videoWidth);
        canvas.width = Math.round(video.videoWidth * scale);
        canvas.height = Math.round(video.videoHeight * scale);
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
        if (qr?.data) onCodeRef.current(qr.data);
      }
      frame = requestAnimationFrame(scan);
    }

    start();
    return () => {
      stopped = true;
      cancelAnimationFrame(frame);
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  if (problem) {
    return <p className="flex aspect-square items-center justify-center p-6 text-center text-white">{problem}</p>;
  }
  return (
    <div className="relative aspect-square">
      <video ref={videoRef} muted playsInline className="h-full w-full object-cover" />
      <div className="pointer-events-none absolute inset-[15%] rounded-2xl border-4 border-white/70" />
    </div>
  );
}
