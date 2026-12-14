"use server";

import { z } from "zod";
import { runAction } from "@/server/core/action";
import * as manual from "./manual-revision";
import * as service from "./service";
import {
  assignReviewSchema,
  correctReviewSchema,
  decideReviewSchema,
  decideReviewsBulkSchema,
  listReviewAgentsSchema,
  listReviewPartnersSchema,
  listReviewGroupsSchema,
  listReviewSelectionSchema,
  listReviewsSchema,
  redoReviewSchema,
  reopenReviewSchema,
  reviewIdSchema,
  saveManualRevisionSchema,
} from "./schemas";

/**
 * Server Actions de revisão humana. Ler: `reviews.view`; atribuir, decidir e
 * reabrir: `reviews.decide` (ADMIN e LAWYER). Decisão só por decide_review.
 */

export async function listReviewsAction(input: unknown) {
  return runAction({ name: "reviews.list", permission: "reviews.view", schema: listReviewsSchema, input, handler: service.listReviews });
}

/** A fila agrupada por execução do agente (067): grupos com rótulos e contagens, paginados no banco. */
export async function listReviewGroupsAction(input: unknown) {
  return runAction({ name: "reviews.groups", permission: "reviews.view", schema: listReviewGroupsSchema, input, handler: service.listReviewGroups });
}

/** "Selecionar tudo" (086): tudo o que a fila mostra com os filtros (até 1000), para decidir em conjunto. */
export async function listReviewSelectionAction(input: unknown) {
  return runAction({ name: "reviews.selection", permission: "reviews.decide", schema: listReviewSelectionSchema, input, handler: service.listReviewSelection });
}

/** Agentes com itens na fila (086), com quantos itens cada um: as opções do filtro por agente. */
export async function listReviewAgentsAction(input: unknown) {
  return runAction({ name: "reviews.agents", permission: "reviews.view", schema: listReviewAgentsSchema, input, handler: service.listReviewAgents });
}

/** Parceiros com itens na fila (100), com quantos itens cada um: as opções do filtro por parceiro. */
export async function listReviewPartnersAction(input: unknown) {
  return runAction({ name: "reviews.partners", permission: "reviews.view", schema: listReviewPartnersSchema, input, handler: service.listReviewPartners });
}

/** Indicadores da fila (aguardando, urgentes/alta, vencendo em 7 dias, sem responsável), contados no banco. */
export async function getReviewSummaryAction(input?: unknown) {
  return runAction({ name: "reviews.summary", permission: "reviews.view", schema: z.unknown(), input, handler: (ctx) => service.getReviewSummary(ctx) });
}

export async function getReviewAction(input: unknown) {
  return runAction({ name: "reviews.get", permission: "reviews.view", schema: reviewIdSchema, input, handler: (ctx, { id }) => service.getReview(ctx, id) });
}

export async function assignReviewAction(input: unknown) {
  return runAction({ name: "reviews.assign", permission: "reviews.decide", schema: assignReviewSchema, input, handler: service.assignReview });
}

export async function decideReviewAction(input: unknown) {
  return runAction({ name: "reviews.decide", permission: "reviews.decide", schema: decideReviewSchema, input, handler: service.decideReview });
}

/** "Corrigir e aprovar" a proposta do agente (069): corrige os dados e aprova, numa decisão só. */
export async function correctAndApproveReviewAction(input: unknown) {
  return runAction({ name: "reviews.correct", permission: "reviews.decide", schema: correctReviewSchema, input, handler: service.correctAndApproveReview });
}

/** "Pedir para o agente refazer" (070): encerra a revisão com o recado e manda um trabalho novo ao mesmo agente. */
export async function redoReviewAction(input: unknown) {
  return runAction({ name: "reviews.redo", permission: "reviews.decide", schema: redoReviewSchema, input, handler: service.redoReview });
}

/** Aprovar ou rejeitar vários itens de uma vez: um laço sobre decide_review, com o resultado item a item (067). */
export async function decideReviewsBulkAction(input: unknown) {
  return runAction({ name: "reviews.decide_bulk", permission: "reviews.decide", schema: decideReviewsBulkSchema, input, handler: service.decideReviewsBulk });
}

export async function reopenReviewAction(input: unknown) {
  return runAction({ name: "reviews.reopen", permission: "reviews.decide", schema: reopenReviewSchema, input, handler: service.reopenReview });
}

/** Texto da versão em revisão para o editor (034). Ler registra acesso (LGPD) como um download. */
export async function getReviewContentAction(input: unknown) {
  return runAction({ name: "reviews.content", permission: "reviews.view", schema: reviewIdSchema, input, handler: (ctx, { id }) => manual.getReviewContent(ctx, id) });
}

/** Salva a edição manual como versão N+1 com revisão nova (034). Chave por intenção de envio. */
export async function saveManualRevisionAction(input: unknown) {
  return runAction({ name: "reviews.manual_revision", permission: "reviews.decide", schema: saveManualRevisionSchema, input, handler: (ctx, data) => manual.saveManualRevision(ctx, data) });
}
