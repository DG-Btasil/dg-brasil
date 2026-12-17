import type { Audience } from "@/lib/permissions";

/**
 * Domínios do mesmo app (uma única base de código e um único deploy):
 * - app.dgbrasil.adv.br    → ambiente interno (Barbara Cardoso Advocacia)
 * - portal.dgbrasil.adv.br → portal dos escritórios parceiros
 * Configuráveis por ambiente. O domínio só ajusta textos e atalhos do login:
 * quem decide o acesso é o papel do usuário (validado no backend), nunca o host.
 */
export const HOSTS: Record<Audience, string> = {
  OWNER: process.env.NEXT_PUBLIC_APP_HOST ?? "app.dgbrasil.adv.br",
  PARTNER: process.env.NEXT_PUBLIC_PORTAL_HOST ?? "portal.dgbrasil.adv.br",
};

/** Público associado ao host; undefined em localhost/preview (mostra os dois). */
export function audienceForHost(hostname: string | undefined): Audience | undefined {
  if (!hostname) return undefined;
  const host = hostname.toLowerCase();
  if (host === HOSTS.PARTNER || host.startsWith("portal.")) return "PARTNER";
  if (host === HOSTS.OWNER || host.startsWith("app.")) return "OWNER";
  return undefined;
}

/**
 * Endereço que vai nos comandos do PowerShell (conector e setup). Endereço da
 * Vercel (*.vercel.app: cópia de uma versão, protegida por login) devolve a
 * página de login no lugar do script, e o "irm | iex" quebra: troca pelo
 * endereço oficial. localhost e os domínios do escritório ficam como estão.
 */
export function commandOrigin(origin: string): string {
  try {
    if (new URL(origin).hostname.toLowerCase().endsWith(".vercel.app")) return `https://${HOSTS.OWNER}`;
  } catch {
    /* endereço ilegível: quem chama valida */
  }
  return origin;
}
