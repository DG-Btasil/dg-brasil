import { formatDate } from "@/lib/formatting";
import type { CaseListItem } from "@/server/domain/cases/dto";

/**
 * Busca de caso nos seletores (cadastro de processo, portal, pendências,
 * rodar agente). O servidor acha o caso pelo título, pela parte contrária ou
 * pelo cliente (nome ou CPF/CNPJ): muitos casos têm títulos parecidos e o
 * nome do cliente é o que os separa.
 */
export const CASE_PICKER_PLACEHOLDER = "Buscar pelo nome do cliente ou pelo título do caso";
export const CASE_PICKER_HINT = "Digite o nome do cliente para ver todos os casos dele, ou parte do título do caso.";

/**
 * A linha de baixo de cada caso na lista: o cliente, o tipo do caso e quando
 * foi aberto. Ex.: "Maria Souza · Revisional bancária · aberto em 03/11/2026".
 */
export function caseOptionDescription(c: Pick<CaseListItem, "clientName" | "caseTypeName" | "createdAt">): string {
  return [c.clientName || "Cliente não informado", c.caseTypeName, c.createdAt ? `aberto em ${formatDate(c.createdAt)}` : undefined].filter(Boolean).join(" · ");
}
