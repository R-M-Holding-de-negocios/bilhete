import { useEffect, useState } from "react";
import { api, type SiteConfig } from "./api";

/** Dados de contato exibidos no site. Provisórios: ver PENDENCIAS.md (N7). */
export const site = {
  name: "Ticket Foco",
  contactEmail: "contato@ticketfoco.com",
};

let cached: Promise<SiteConfig> | null = null;

/** Configuração pública da API (gateway em uso, taxa). Carregada uma vez por visita. */
export function useSiteConfig(): SiteConfig | null {
  const [config, setConfig] = useState<SiteConfig | null>(null);
  useEffect(() => {
    cached ??= api.config().catch((e) => {
      cached = null;
      throw e;
    });
    let alive = true;
    cached.then((c) => alive && setConfig(c)).catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  return config;
}
