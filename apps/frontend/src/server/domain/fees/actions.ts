"use server";

import { runAction } from "@/server/core/action";
import * as service from "./service";
import {
  cancelEntrySchema,
  createEntrySchema,
  dashboardSchema,
  decideEntrySchema,
  finalizeSchema,
  listEntriesSchema,
  processIdSchema,
  reopenSchema,
  searchProcessesSchema,
  saveTermsSchema,
  setSplitSchema,
  summarySchema,
  updateEntrySchema,
} from "./schemas";

/** Lançamentos de honorários do processo (093). O banco revalida tudo. */

export async function getProcessFeesAction(input: unknown) {
  return runAction({ name: "fees.get", schema: processIdSchema, input, handler: (ctx, v) => service.getProcessFees(ctx, v.processId) });
}

export async function saveProcessFeeTermsAction(input: unknown) {
  return runAction({ name: "fees.terms", permission: "finance.manage", schema: saveTermsSchema, input, handler: service.saveTerms });
}

export async function setProcessFeeSplitAction(input: unknown) {
  return runAction({ name: "fees.split", permission: "finance.manage", schema: setSplitSchema, input, handler: service.setSplit });
}

export async function createFeeEntryAction(input: unknown) {
  return runAction({ name: "fees.create", schema: createEntrySchema, input, handler: service.createEntry });
}

export async function updateFeeEntryAction(input: unknown) {
  return runAction({ name: "fees.update", schema: updateEntrySchema, input, handler: service.updateEntry });
}

export async function decideFeeEntryAction(input: unknown) {
  return runAction({ name: "fees.decide", schema: decideEntrySchema, input, handler: service.decideEntry });
}

export async function cancelFeeEntryAction(input: unknown) {
  return runAction({ name: "fees.cancel", schema: cancelEntrySchema, input, handler: service.cancelEntry });
}

export async function finalizeProcessFeesAction(input: unknown) {
  return runAction({ name: "fees.finalize", permission: "finance.manage", schema: finalizeSchema, input, handler: service.finalize });
}

export async function reopenProcessFeesAction(input: unknown) {
  return runAction({ name: "fees.reopen", permission: "finance.manage", schema: reopenSchema, input, handler: service.reopen });
}

export async function listFeeEntriesAction(input: unknown) {
  return runAction({ name: "fees.list", schema: listEntriesSchema, input, handler: service.listEntries });
}

export async function getFeeSummaryAction(input: unknown) {
  return runAction({ name: "fees.summary", schema: summarySchema, input, handler: service.getSummary });
}

/** Painel do Financeiro do escritório (094/095), com os filtros de ano, mês e parceiro. */
export async function getFeeDashboardAction(input: unknown = {}) {
  return runAction({ name: "fees.dashboard", schema: dashboardSchema, input, handler: service.getDashboard });
}

/** Busca de processo para lançar (aba Lançamentos). */
export async function searchFeeProcessesAction(input: unknown) {
  return runAction({ name: "fees.processes.search", schema: searchProcessesSchema, input, handler: service.searchProcesses });
}
