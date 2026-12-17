import "server-only";

import { requireAnyPermission, requireInternal, requirePermission, type ServiceContext } from "@/server/core/context";
import { unwrap } from "@/server/core/db-errors";
import { camel } from "@/server/domain/judicial/service";
import type { AutomationSettingsDTO, CaseViabilityDTO, ClientMissingDTO, DocumentsRequestDTO, ViabilitySuggestionDTO } from "./dto";
import type { CompleteClientInput, DecideViabilityInput } from "./schemas";

/**
 * "Cabe ação?" (088): o advogado decide depois da análise do caso que veio de
 * parceiro. Cabendo, o banco aceita o caso e manda ao parceiro a lista de
 * documentos (48 h); não cabendo, rejeita com o motivo que o parceiro vê. O
 * parceiro completa a lista e envia; aí o caso volta ao orquestrador.
 * O banco confere papel, escopo e o que falta: aqui é só a porta.
 */

const rpc = async <T>(ctx: ServiceContext, fn: string, args: Record<string, unknown>) => unwrap(await ctx.db.rpc(fn, args)) as T;

function requireRequestUser(ctx: ServiceContext) {
  requireAnyPermission(ctx, "partnerRequests.manage", "partnerPortal.requests.respond");
}

export async function decideViability(ctx: ServiceContext, input: DecideViabilityInput): Promise<{ viable: boolean; partnerRequestId?: string }> {
  requireInternal(ctx);
  requirePermission(ctx, "cases.decide");
  const data = input.viable
    ? { actions: input.actions, documents: input.documents, message: input.message || undefined }
    : { reason: input.reason || undefined, internal_note: input.internalNote || undefined };
  const r = await rpc<{ viable: boolean; partner_request_id?: string }>(ctx, "decide_case_viability", {
    p_legal_case_id: input.legalCaseId,
    p_viable: input.viable,
    p_data: data,
    p_review_id: input.reviewId ?? null,
  });
  ctx.log.info("case.viability_decided", { legalCaseId: input.legalCaseId, viable: input.viable, partnerRequestId: r.partner_request_id ?? null });
  return { viable: r.viable, partnerRequestId: r.partner_request_id };
}

/** Estado da decisão do caso (leitura direta, RLS: equipe interna). */
export async function getCaseViability(ctx: ServiceContext, legalCaseId: string): Promise<CaseViabilityDTO> {
  requireInternal(ctx);
  const c = unwrap(
    await ctx.db
      .from("legal_cases")
      .select("id, status, partner_organization_id, viability, viability_actions, viability_decided_at, viability_decided_by, viability_auto, rejection_reason_public")
      .eq("id", legalCaseId)
      .maybeSingle(),
  ) as {
    id: string;
    status: string;
    partner_organization_id: string | null;
    viability: "VIABLE" | "NOT_VIABLE" | null;
    viability_actions: string | null;
    viability_decided_at: string | null;
    viability_decided_by: string | null;
    viability_auto: boolean | null;
    rejection_reason_public: string | null;
  } | null;
  if (!c) return { legalCaseId, partnerCase: false, status: "", hasApprovedAnalysis: false };
  const [approved, open, request, internal] = await Promise.all([
    ctx.db.from("reviews").select("id", { count: "exact", head: true }).eq("legal_case_id", legalCaseId).eq("status", "APPROVED").not("legal_analysis_result_id", "is", null),
    ctx.db.from("reviews").select("id").eq("legal_case_id", legalCaseId).in("status", ["PENDING", "REOPENED"]).not("legal_analysis_result_id", "is", null).order("created_at", { ascending: false }).limit(1),
    ctx.db.from("partner_requests").select("id, status, due_at, answered_at").eq("legal_case_id", legalCaseId).eq("purpose", "CASE_DOCUMENTS").order("created_at", { ascending: false }).limit(1),
    c.viability === "NOT_VIABLE"
      ? ctx.db.from("legal_case_internal_details").select("rejection_reason_internal").eq("legal_case_id", legalCaseId).maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const openReview = ((open.data ?? []) as { id: string }[])[0];
  const req = ((request.data ?? []) as { id: string; status: string; due_at: string | null; answered_at: string | null }[])[0];
  return {
    legalCaseId,
    partnerCase: !!c.partner_organization_id,
    status: c.status,
    viability: c.viability ?? undefined,
    actions: c.viability_actions ?? undefined,
    decidedAt: c.viability_decided_at ?? undefined,
    decidedBy: c.viability_decided_by ?? undefined,
    automatic: c.viability_auto ?? false,
    internalReason: ((internal.data ?? null) as { rejection_reason_internal: string | null } | null)?.rejection_reason_internal ?? undefined,
    rejectionReason: c.rejection_reason_public ?? undefined,
    hasApprovedAnalysis: (approved.count ?? 0) > 0,
    openAnalysisReviewId: openReview?.id,
    documentsRequest: req ? { id: req.id, status: req.status, dueAt: req.due_at ?? undefined, answeredAt: req.answered_at ?? undefined } : undefined,
  };
}

export async function getClientMissing(ctx: ServiceContext, legalCaseId: string): Promise<ClientMissingDTO> {
  return camel<ClientMissingDTO>(await rpc(ctx, "get_case_client_missing", { p_legal_case_id: legalCaseId }));
}

export async function getDocumentsRequest(ctx: ServiceContext, id: string): Promise<DocumentsRequestDTO> {
  requireRequestUser(ctx);
  const r = camel<DocumentsRequestDTO>(await rpc(ctx, "get_documents_request", { p_request_id: id }));
  // camel tira os nulos; listas vazias ficam (o banco sempre manda as chaves).
  return { ...r, clientFields: r.clientFields ?? [], documents: r.documents ?? [], pending: { documents: r.pending?.documents ?? [], clientFields: r.pending?.clientFields ?? [] } };
}

export async function attachItem(ctx: ServiceContext, input: { requestId: string; itemKey: string; documentId: string }): Promise<void> {
  requireRequestUser(ctx);
  await rpc(ctx, "attach_partner_request_item", { p_request_id: input.requestId, p_item_key: input.itemKey, p_document_id: input.documentId });
}

export async function detachItem(ctx: ServiceContext, input: { requestId: string; itemKey: string; documentId: string }): Promise<void> {
  requireRequestUser(ctx);
  await rpc(ctx, "detach_partner_request_item", { p_request_id: input.requestId, p_item_key: input.itemKey, p_document_id: input.documentId });
}

export async function completeClient(ctx: ServiceContext, input: CompleteClientInput): Promise<ClientMissingDTO> {
  requireRequestUser(ctx);
  const d = input.data;
  const payload: Record<string, unknown> = {};
  if (d.document) payload.document = d.document;
  if (d.nationality) payload.nationality = d.nationality;
  if (d.maritalStatus) payload.marital_status = d.maritalStatus;
  if (d.profession) payload.profession = d.profession;
  if (d.email) payload.email = d.email;
  if (d.phone) payload.phone = d.phone;
  if (d.address) {
    payload.address = {
      postal_code: d.address.zipCode,
      street: d.address.street,
      number: d.address.number,
      complement: d.address.complement || null,
      neighborhood: d.address.district,
      city: d.address.city,
      state: d.address.state,
    };
  }
  return camel<ClientMissingDTO>(await rpc(ctx, "partner_complete_client", { p_request_id: input.requestId, p_data: payload }));
}

export async function submitDocuments(ctx: ServiceContext, input: { requestId: string; note?: string }): Promise<{ queued: number }> {
  requireRequestUser(ctx);
  const r = await rpc<{ queued: number; agent_run_id?: string }>(ctx, "submit_partner_documents", { p_request_id: input.requestId, p_note: input.note || null });
  ctx.log.info("partner_documents.submitted", { requestId: input.requestId, queued: r.queued });
  return { queued: Number(r.queued ?? 0) };
}

/** A conta do dano material da última análise do caso (107): o advogado confere e confirma. */
export async function getViabilitySuggestion(ctx: ServiceContext, legalCaseId: string): Promise<ViabilitySuggestionDTO> {
  requireInternal(ctx);
  const r = await rpc<Record<string, unknown>>(ctx, "get_case_viability_suggestion", { p_legal_case_id: legalCaseId });
  const num = (v: unknown) => (typeof v === "number" ? v : Number(v));
  const acts = (v: unknown) =>
    (Array.isArray(v) ? v : []).map((a: Record<string, unknown>) => ({
      nb: typeof a.nb === "string" ? a.nb : undefined,
      acao: String(a.acao ?? ""),
      bloco: typeof a.bloco === "string" && a.bloco ? a.bloco : undefined,
      banco: typeof a.banco === "string" && a.banco ? a.banco : undefined,
      dano: num(a.dano),
    }));
  if (r.available !== true) return { available: false, reason: r.reason as ViabilitySuggestionDTO["reason"] };
  return {
    available: true,
    viable: r.viable === true,
    floor: num(r.floor),
    pass: acts(r.pass),
    fail: acts(r.fail),
    actionsText: typeof r.actions_text === "string" ? r.actions_text : undefined,
    internalNote: typeof r.internal_note === "string" ? r.internal_note : undefined,
    automatic: r.automatic === true,
  };
}

/** DG Brasil → Automações (107): advogado e ADMIN leem; o banco confere. */
export async function getAutomationSettings(ctx: ServiceContext): Promise<AutomationSettingsDTO> {
  requireInternal(ctx);
  const r = camel<AutomationSettingsDTO>(await rpc(ctx, "get_automation_settings", {}));
  return {
    ...r,
    viabilityAuto: r.viabilityAuto === true,
    viabilityFloor: Number(r.viabilityFloor ?? 500),
    canManage: r.canManage === true,
    waiting: Number(r.waiting ?? 0),
    viability: {
      autoViable: Number(r.viability?.autoViable ?? 0),
      autoNotViable: Number(r.viability?.autoNotViable ?? 0),
      manual: Number(r.viability?.manual ?? 0),
      skipped: Number(r.viability?.skipped ?? 0),
    },
  };
}

/** Só ADMIN liga ou desliga. Ao ligar, o banco decide na hora os casos que esperam. */
export async function saveAutomationSettings(ctx: ServiceContext, v: { viabilityAuto: boolean }): Promise<{ decided: number }> {
  requireInternal(ctx);
  requirePermission(ctx, "dgbrasil.manage");
  const r = await rpc<{ decided?: number }>(ctx, "save_automation_settings", { p_settings: { viability_auto: v.viabilityAuto } });
  ctx.log.info("dg.automation_viability", { enabled: v.viabilityAuto, decided: r.decided ?? 0 });
  return { decided: Number(r.decided ?? 0) };
}
