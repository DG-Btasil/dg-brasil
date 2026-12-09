"use server";

import { runAction } from "@/server/core/action";
import * as service from "./service";
import {
  attachItemSchema,
  caseIdSchema,
  completeClientSchema,
  decideViabilitySchema,
  documentsRequestIdSchema,
  submitDocumentsSchema,
} from "./schemas";

/** "Cabe ação?" e a lista de documentos do parceiro (088). O banco revalida tudo. */

export async function decideCaseViabilityAction(input: unknown) {
  return runAction({ name: "cases.viability", permission: "cases.decide", schema: decideViabilitySchema, input, handler: service.decideViability });
}

export async function getCaseViabilityAction(input: unknown) {
  return runAction({ name: "cases.viability_get", permission: "cases.view", schema: caseIdSchema, input, handler: (ctx, v) => service.getCaseViability(ctx, v.legalCaseId) });
}

export async function getCaseClientMissingAction(input: unknown) {
  return runAction({ name: "cases.client_missing", schema: caseIdSchema, input, handler: (ctx, v) => service.getClientMissing(ctx, v.legalCaseId) });
}

export async function getDocumentsRequestAction(input: unknown) {
  return runAction({ name: "partner_documents.get", schema: documentsRequestIdSchema, input, handler: (ctx, v) => service.getDocumentsRequest(ctx, v.id) });
}

export async function attachDocumentsItemAction(input: unknown) {
  return runAction({ name: "partner_documents.attach", schema: attachItemSchema, input, handler: service.attachItem });
}

export async function detachDocumentsItemAction(input: unknown) {
  return runAction({ name: "partner_documents.detach", schema: attachItemSchema, input, handler: service.detachItem });
}

export async function completeClientFromRequestAction(input: unknown) {
  return runAction({ name: "partner_documents.complete_client", schema: completeClientSchema, input, handler: service.completeClient });
}

export async function submitPartnerDocumentsAction(input: unknown) {
  return runAction({ name: "partner_documents.submit", schema: submitDocumentsSchema, input, handler: service.submitDocuments });
}
