import jsQR from "jsqr";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router";
import { Empty, LoadError, Loading, useLoad } from "../../components/ui";
import { api, errorMessage, type CheckinResult, type DoorEvent } from "../../lib/api";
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
                        <span className="text-sm whitespace-nowrap text-zinc-600 tabular-nums">
                          {e.checked_in} / {e.tickets} entraram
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

const resultView: Record<CheckinResult["result"], { tone: string; title: string }> = {
  ok: { tone: "bg-emerald-600", title: "Entrada liberada" },
  already_used: { tone: "bg-red-600", title: "Ingresso já utilizado" },
  cancelled: { tone: "bg-red-600", title: "Ingresso cancelado" },
  wrong_event: { tone: "bg-amber-600", title: "Ingresso de outro evento" },
  not_found: { tone: "bg-red-600", title: "Ingresso não encontrado" },
};

const timeFmt = new Intl.DateTimeFormat("pt-BR", { hour: "2-digit", minute: "2-digit", day: "2-digit", month: "2-digit" });

/** Leitor de QR Code da portaria. */
export function DoorScanner() {
  const { orgId = "", eventId = "" } = useParams();
  const [event, setEvent] = useState<DoorEvent | null>(null);
  const [result, setResult] = useState<(CheckinResult & { at: number }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState("");
  const busy = useRef(false);
  const recent = useRef(new Map<string, number>()); // código -> quando foi lido (evita repetir a mesma leitura)

  const refreshCount = useCallback(() => {
    api
      .doorEvents(orgId)
      .then((r) => setEvent(r.events.find((e) => e.id === eventId) ?? null))
      .catch(() => {});
  }, [orgId, eventId]);

  useEffect(() => {
    refreshCount();
    const timer = setInterval(refreshCount, 15000);
    return () => clearInterval(timer);
  }, [refreshCount]);

  const validate = useCallback(
    async (raw: string) => {
      const code = raw.trim();
      const last = recent.current.get(code);
      if (!code || busy.current || (last && Date.now() - last < 4000)) return;
      recent.current.set(code, Date.now());
      busy.current = true;
      setError(null);
      try {
        const r = (await api.checkin(orgId, eventId, code)).checkin;
        setResult({ ...r, at: Date.now() });
        navigator.vibrate?.(r.result === "ok" ? 120 : [80, 60, 80, 60, 200]);
        if (r.result === "ok") setEvent((e) => (e ? { ...e, checked_in: e.checked_in + 1 } : e));
      } catch (e) {
        setError(errorMessage(e));
      } finally {
        busy.current = false;
      }
    },
    [orgId, eventId],
  );

  // O resultado some sozinho depois de alguns segundos.
  useEffect(() => {
    if (!result) return;
    const timer = setTimeout(() => setResult(null), 3500);
    return () => clearTimeout(timer);
  }, [result]);

  function onManual(e: FormEvent) {
    e.preventDefault();
    recent.current.delete(manual.trim());
    validate(manual);
    setManual("");
  }

  const view = result ? resultView[result.result] : null;

  return (
    <div className="mx-auto max-w-xl px-4 py-4">
      <div className="flex items-center justify-between gap-3">
        <Link to="/portaria" className="text-sm font-medium text-brand-600 hover:underline">
          ← Eventos
        </Link>
        {event ? (
          <span className="text-sm text-zinc-600 tabular-nums">
            <span className="font-semibold text-zinc-900">{event.checked_in}</span> de {event.tickets} entraram
          </span>
        ) : null}
      </div>
      <h1 className="mt-2 truncate text-xl font-bold tracking-tight">{event?.title ?? "Portaria"}</h1>

      <div className="relative mt-4 overflow-hidden rounded-2xl bg-black">
        <Camera onCode={validate} />
        {view && result ? (
          <div className={`absolute inset-0 flex flex-col items-center justify-center p-6 text-center text-white ${view.tone}`}>
            <p className="text-3xl font-bold">{view.title}</p>
            {result.result === "already_used" && result.used_at ? (
              <p className="mt-2 text-lg">Entrou em {timeFmt.format(new Date(result.used_at))}</p>
            ) : null}
            {result.holder_name ? <p className="mt-3 text-xl font-medium">{result.holder_name}</p> : null}
            {result.description ? <p className="mt-1 text-lg opacity-90">{result.description}</p> : null}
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
      <p className="mt-3 text-xs text-zinc-500">A leitura precisa de internet. Mantenha o celular conectado.</p>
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
