import "server-only";

import { can } from "@/lib/permissions";
import { requireAppSession } from "@/server/auth/session";
import { getProcessFeesAction } from "@/server/domain/fees/actions";

/**
 * Honorários do processo (093) para a página do processo (Server Component).
 * Só os administradores dos dois lados (ADMIN do escritório, PARTNER_ADMIN do
 * parceiro); os demais recebem `undefined` e a aba nem aparece.
 */
export async function loadProcessFees(processId: string) {
  const session = await requireAppSession();
  if (!can(session.role, "finance.manage") && !can(session.role, "partnerPortal.finance.view")) return undefined;
  return getProcessFeesAction({ processId });
}
