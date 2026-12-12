import type { PickerOption } from "@/components/ui/async-picker";
import { formatCNJ, formatCurrency } from "@/lib/formatting";
import type { Tone } from "@/lib/constants/status";
import type { FeeEntryDTO, FeeProcessOptionDTO } from "@/server/domain/fees/dto";
import type { FeeEntryStatus, FeeSide, FeeType } from "@/server/domain/fees/schemas";

/** Rótulos dos lançamentos de honorários (093). Puro: testável sem tela. */

export const FEE_TYPE_LABEL: Record<FeeType, string> = {
  CONTRACTUAL: "Honorário contratual",
  SUCCUMBENCY: "Honorário de sucumbência",
  OTHER: "Outro",
};

export const FEE_STATUS_LABEL: Record<FeeEntryStatus, string> = {
  PENDING: "Aguardando confirmação",
  CONFIRMED: "Confirmado",
  CONTESTED: "Contestado",
  CANCELLED: "Cancelado",
};

export const FEE_STATUS_TONE: Record<FeeEntryStatus, Tone> = {
  PENDING: "warning",
  CONFIRMED: "success",
  CONTESTED: "danger",
  CANCELLED: "neutral",
};

export function entryTitle(e: Pick<FeeEntryDTO, "kind" | "feeType">): string {
  return e.kind === "TRANSFER" ? "Repasse" : FEE_TYPE_LABEL[e.feeType ?? "OTHER"];
}

export function sideName(side: FeeSide, partnerName?: string): string {
  return side === "OWNER" ? "Escritório" : (partnerName ?? "Parceiro");
}

/** "Recebido pelo escritório" / "Escritório → Parceiro X". */
export function entryWho(e: Pick<FeeEntryDTO, "kind" | "side">, partnerName?: string): string {
  if (e.kind === "TRANSFER") {
    const to: FeeSide = e.side === "OWNER" ? "PARTNER" : "OWNER";
    return `${sideName(e.side, partnerName)} → ${sideName(to, partnerName)}`;
  }
  return `Recebido por: ${sideName(e.side, partnerName)}`;
}

/**
 * O acerto do ponto de vista de quem lê. balance > 0: o escritório deve ao
 * parceiro; < 0: o parceiro deve ao escritório.
 */
export function balanceText(balance: number, viewer: FeeSide, partnerName: string | undefined, splitTotal: number): { text: string; tone: Tone; iOwe: boolean } {
  const partner = partnerName ?? "parceiro";
  if (Math.abs(balance) < 0.005) {
    return splitTotal > 0
      ? { text: "Acertado: cada lado está com a sua parte.", tone: "success", iOwe: false }
      : { text: "Nada lançado ainda.", tone: "neutral", iOwe: false };
  }
  const amount = formatCurrency(Math.abs(balance));
  const ownerOwes = balance > 0;
  if (viewer === "OWNER") {
    return ownerOwes
      ? { text: `O escritório ainda deve repassar ${amount} a ${partner}.`, tone: "warning", iOwe: true }
      : { text: `${partner} ainda deve repassar ${amount} ao escritório.`, tone: "warning", iOwe: false };
  }
  return ownerOwes
    ? { text: `O escritório ainda deve repassar ${amount} a você.`, tone: "warning", iOwe: false }
    : { text: `Você ainda deve repassar ${amount} ao escritório.`, tone: "warning", iOwe: true };
}

/** O que cada um pode fazer com um lançamento. */
export function entryPermissions(e: Pick<FeeEntryDTO, "side" | "status">, viewer: FeeSide, finalized: boolean) {
  const mine = e.side === viewer;
  return {
    decide: !mine && e.status === "PENDING",
    edit: mine && !finalized && (e.status === "PENDING" || e.status === "CONTESTED"),
    cancel: !finalized && e.status !== "CANCELLED" && (mine || viewer === "OWNER"),
  };
}

/** Processo da busca → opção do seletor: título, cliente, CNJ, parceiro e se está finalizado. */
export function feeProcessOption(p: FeeProcessOptionDTO): PickerOption {
  return {
    id: p.id,
    label: p.title,
    description: [p.clientName, p.cnjNumber ? formatCNJ(p.cnjNumber) : "Sem número CNJ", p.partnerName ?? "Sem parceiro", p.finalized ? "Finalizado" : undefined]
      .filter(Boolean)
      .join(" · "),
  };
}
