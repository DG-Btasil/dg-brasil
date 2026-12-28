import { NOTIFICATION_TYPE_LABEL, type NotificationType } from "@/lib/constants/status";
import type { NotificationDTO } from "@/server/domain/notifications/dto";

/**
 * Notificação do banco → apresentação. O banco guarda o `type` (texto em
 * MAIÚSCULAS, aberto) e as referências (caso, processo, solicitação); o
 * destino e o rótulo são decisão da tela. Puro e testado.
 */

export function notificationTypeLabel(type: string): string {
  return (NOTIFICATION_TYPE_LABEL as Record<string, string>)[type] ?? "Notificação";
}

export function isKnownType(type: string): type is NotificationType {
  return type in NOTIFICATION_TYPE_LABEL;
}

const FEE_TYPES = new Set([
  "FEE_ENTRY_PENDING",
  "FEE_ENTRY_CONFIRMED",
  "FEE_ENTRY_CONTESTED",
  "FEE_ENTRY_CANCELLED",
  "FEE_SPLIT_CHANGED",
  "PROCESS_FEES_FINALIZED",
]);

/** Aviso-resumo do dia (113): leva à lista de onde vieram os itens agrupados. */
const DIGEST_TARGET: Record<string, { href: string; label: string }> = {
  PUBLICATION_RECEIVED: { href: "/publicacoes", label: "Ver publicações" },
  DEADLINE_CREATED: { href: "/prazos", label: "Ver prazos" },
  DEADLINE_DUE_SOON: { href: "/prazos", label: "Ver prazos" },
  DEADLINE_OVERDUE: { href: "/prazos", label: "Ver prazos" },
  REVIEW_ASSIGNED: { href: "/revisoes", label: "Abrir Revisões" },
  REVIEW_DECIDED: { href: "/revisoes", label: "Abrir Revisões" },
  AGENT_RUN_ATTENTION: { href: "/dg-brasil/execucoes", label: "Ver execuções" },
};

/** Para onde a notificação leva (o mais específico primeiro). Sem referência: nenhum link. */
export function notificationTarget(
  n: Pick<NotificationDTO, "legalCaseId" | "processId" | "partnerRequestId" | "relatedType" | "relatedId"> & { type?: string },
  audience: "INTERNAL" | "PARTNER",
): { href: string; label: string } | undefined {
  // Lançamentos de honorários (093): a aba Financeiro do processo, dos dois lados.
  if (n.type && FEE_TYPES.has(n.type) && n.processId) return { href: `/processos/${n.processId}?aba=financeiro`, label: "Ver honorários" };
  // Resumo do dia (113): só a equipe interna recebe os tipos agrupados.
  if (n.relatedType === "digest") return audience === "INTERNAL" && n.type ? DIGEST_TARGET[n.type] : undefined;
  // Destino específico (037). O parceiro só recebe tipos que ele pode abrir.
  if (n.relatedType && n.relatedId) {
    if (n.relatedType === "review" && audience === "INTERNAL") return { href: `/revisoes/${n.relatedId}`, label: "Abrir revisão" };
    if (n.relatedType === "analysis" && audience === "INTERNAL" && n.legalCaseId) return { href: `/casos/${n.legalCaseId}?aba=analise`, label: "Ver análise" };
    if (n.relatedType === "transfer") return { href: "/financeiro", label: "Ver repasses" };
    if (n.relatedType === "agent_run" && audience === "INTERNAL") {
      return n.legalCaseId ? { href: `/casos/${n.legalCaseId}?aba=analise`, label: "Ver execução" } : { href: "/dg-brasil/execucoes", label: "Ver execuções" };
    }
    if (n.relatedType === "publication" && audience === "INTERNAL") return { href: `/publicacoes?id=${n.relatedId}`, label: "Abrir publicação" };
    if (n.relatedType === "deadline" && audience === "INTERNAL") {
      if (n.processId) return { href: `/processos/${n.processId}?aba=prazos`, label: "Ver prazo" };
      // Prazo só do caso (sem processo): a agenda é onde ele pode ser cumprido, cancelado ou reaberto.
      if (n.legalCaseId) return { href: `/prazos?caso=${n.legalCaseId}`, label: "Ver prazo" };
    }
  }
  if (n.partnerRequestId) {
    if (audience === "PARTNER") return { href: "/pendencias", label: "Ver pendências" };
    if (n.legalCaseId) return { href: `/casos/${n.legalCaseId}?aba=documentos`, label: "Ver solicitação" };
  }
  if (n.processId) return { href: `/processos/${n.processId}`, label: "Ver processo" };
  if (n.legalCaseId) return { href: `/casos/${n.legalCaseId}`, label: "Ver caso" };
  return undefined;
}
