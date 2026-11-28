import { useState } from "react";
import { FormError } from "../../components/Form";
import { Badge, useLoad } from "../../components/ui";
import { api, errorMessage } from "../../lib/api";

const names: Record<string, string> = {
  failed_jobs: "Tarefas que desistiram",
  jobs_stuck: "Fila de tarefas parada",
  webhooks: "Avisos de pagamento atrasados",
  needs_refund: "Pagamentos esperando estorno",
  refund_requests: "Cancelamentos sem resposta há 2 dias",
  webhook_silence: "Asaas sem mandar avisos",
};

/** Conferências do monitor (as mesmas que mandam alerta por e-mail a cada 5 minutos). */
export function MonitorChecks() {
  const { data, reload } = useLoad(() => api.adminMonitor(), []);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function runNow() {
    setBusy(true);
    setError(null);
    setMsg(null);
    try {
      const r = await api.adminMonitorRun();
      setMsg(r.alerted.length ? `Alerta enviado por e-mail com ${r.alerted.length} problema(s).` : "Nenhum alerta novo para enviar.");
      reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  if (!data) return null;
  const problems = data.checks.filter((c) => c.value > 0);
  return (
    <section>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-lg font-semibold tracking-tight">Conferências automáticas</h2>
        <button disabled={busy} onClick={runNow} className="btn-secondary">
          Conferir e alertar agora
        </button>
      </div>
      <p className="mt-1 text-sm text-zinc-600">
        A cada 5 minutos o sistema confere estes pontos e manda e-mail para a equipe (ALERT_EMAIL, ou os administradores) quando
        algo aparece ou piora. Se o servidor inteiro cair, quem avisa é o monitor externo (README, "Monitoramento").
      </p>
      <ul className="card mt-3 divide-y divide-zinc-200">
        {data.checks.map((c) => (
          <li key={c.key} className="flex items-start justify-between gap-3 px-4 py-3 text-sm">
            <div>
              <p className="font-medium">{names[c.key] ?? c.key}</p>
              {c.value > 0 ? <p className="text-zinc-600">{c.text}</p> : null}
            </div>
            <Badge tone={c.value > 0 ? "red" : "green"}>{c.value > 0 ? "Atenção" : "Ok"}</Badge>
          </li>
        ))}
      </ul>
      {problems.length === 0 ? <p className="mt-2 text-sm text-emerald-700">Tudo certo agora.</p> : null}
      {msg ? <p className="mt-2 text-sm text-zinc-700">{msg}</p> : null}
      <FormError message={error} />
    </section>
  );
}
