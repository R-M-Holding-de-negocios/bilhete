import { NavLink } from "react-router";
import { useLoad } from "../../components/ui";
import { api, type Organizer, type Role } from "../../lib/api";

export const roleLabel: Record<Role, string> = {
  admin: "Administrador",
  finance: "Financeiro",
  door: "Portaria",
};

export const roleHint: Record<Role, string> = {
  admin: "Tudo: eventos, ingressos, cupons, vendas, financeiro e equipe.",
  finance: "Vê vendas, pedidos e financeiro. Não altera eventos.",
  door: "Só valida ingressos na entrada.",
};

/** Produtor aprovado do usuário logado (no lançamento, cada pessoa trabalha com um produtor). */
export function useProducerOrg() {
  return useLoad(async () => {
    const org = (await api.myOrganizers()).organizers.find((o) => o.status === "approved");
    if (!org) throw new Error("Seu cadastro de produtor ainda não está aprovado.");
    return org;
  }, []);
}

const tabClass = ({ isActive }: { isActive: boolean }) =>
  `-mb-px border-b-2 pb-3 whitespace-nowrap ${
    isActive ? "border-brand-600 text-brand-700" : "border-transparent text-zinc-600 hover:text-zinc-900"
  }`;

/** Abas da área do produtor, conforme o papel. */
export function ProducerNav({ org }: { org: Organizer }) {
  const role = org.role as Role;
  return (
    <div className="mb-6">
      <p className="text-sm text-zinc-500">
        {org.name} · {roleLabel[role] ?? role}
      </p>
      <nav className="mt-3 flex gap-6 overflow-x-auto border-b border-zinc-200 text-sm font-medium">
        {role !== "door" ? (
          <NavLink to="/produtor" end className={tabClass}>
            Eventos
          </NavLink>
        ) : null}
        {role !== "door" ? (
          <NavLink to="/produtor/financeiro" className={tabClass}>
            Financeiro
          </NavLink>
        ) : null}
        {role === "admin" ? (
          <NavLink to="/produtor/promoters" className={tabClass}>
            Promoters
          </NavLink>
        ) : null}
        {role === "admin" ? (
          <NavLink to="/produtor/equipe" className={tabClass}>
            Equipe
          </NavLink>
        ) : null}
        {role !== "finance" ? (
          <NavLink to="/portaria" className={tabClass}>
            Portaria
          </NavLink>
        ) : null}
      </nav>
    </div>
  );
}

/** Cartão de número para os painéis. */
export function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="card p-4">
      <p className="text-sm text-zinc-600">{label}</p>
      <p className="mt-1 text-2xl font-semibold tracking-tight tabular-nums">{value}</p>
      {hint ? <p className="mt-1 text-xs text-zinc-500">{hint}</p> : null}
    </div>
  );
}
