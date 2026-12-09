import { bulkBlock, bulkBlockMessage, MAX_BULK_REVIEWS, type BulkDecision } from "@/server/domain/reviews/bulk-rules";
import type { BulkDecisionItemDTO, BulkDecisionResultDTO, ReviewListItem } from "@/server/domain/reviews/dto";

/**
 * "Selecionar tudo" da fila (086), a parte pura: o que entra, o que fica de
 * fora (agrupado pelo motivo) e a soma dos lotes. A decisão continua sendo a
 * de sempre: cada lote vai a `decideReviewsBulkAction`, que decide item a item.
 */

export interface SelectAllPlan {
  /** Entram na decisão, na ordem da fila. */
  included: ReviewListItem[];
  /** Ficam de fora, agrupados pelo motivo (o mais comum primeiro). */
  excluded: { message: string; count: number }[];
  excludedTotal: number;
}

export function planSelectAll(items: readonly ReviewListItem[], decision: BulkDecision, isAdmin: boolean): SelectAllPlan {
  const included: ReviewListItem[] = [];
  const reasons = new Map<string, number>();
  for (const item of items) {
    const reason = bulkBlock(item, decision, isAdmin);
    if (!reason) {
      included.push(item);
      continue;
    }
    const message = bulkBlockMessage(reason, item);
    reasons.set(message, (reasons.get(message) ?? 0) + 1);
  }
  const excluded = [...reasons].map(([message, count]) => ({ message, count })).sort((a, b) => b.count - a.count || a.message.localeCompare(b.message));
  return { included, excluded, excludedTotal: items.length - included.length };
}

/** Lotes do tamanho que o servidor aceita por pedido. */
export function chunkIds(ids: readonly string[], size = MAX_BULK_REVIEWS): string[][] {
  const out: string[][] = [];
  for (let i = 0; i < ids.length; i += size) out.push(ids.slice(i, i + size));
  return out;
}

export interface SelectAllResult {
  decision: BulkDecision;
  decided: number;
  skipped: number;
  failed: number;
  /** Só o que não foi decidido (ficou de fora na hora ou falhou), para mostrar. */
  problems: BulkDecisionItemDTO[];
  /** Itens que não chegaram a ser enviados (a pessoa parou ou um lote falhou inteiro). */
  notSent: number;
}

export function emptySelectAllResult(decision: BulkDecision): SelectAllResult {
  return { decision, decided: 0, skipped: 0, failed: 0, problems: [], notSent: 0 };
}

/** Soma o resultado de um lote ao acumulado. */
export function addBatch(acc: SelectAllResult, batch: BulkDecisionResultDTO): SelectAllResult {
  return {
    ...acc,
    decided: acc.decided + batch.decided,
    skipped: acc.skipped + batch.skipped,
    failed: acc.failed + batch.failed,
    problems: [...acc.problems, ...batch.items.filter((i) => i.outcome !== "DECIDED")],
  };
}
