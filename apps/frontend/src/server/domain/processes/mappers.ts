import { ACTIVE_PROCESS_STATUSES, PROCESS_STATUSES, type ClientPole, type ProcessEventSource, type ProcessOrigin, type ProcessPhase, type ProcessStatus } from "@/lib/constants/status";
import type { ID } from "@/types";
import type { CaseValueCheck, CaseValueLookup, CaseValueSource, ProcessEventDTO, ProcessInternalDTO, ProcessListItem, ProcessPartnerDTO, ProcessPartyDTO, ProcessStatusCountDTO } from "./dto";
import type { AddPartyInput, CreatePartnerProcessInput, CreateProcessInput, PartyType, UpdatePartyInput, UpdateProcessInput } from "./schemas";

/**
 * Banco (snake_case) ↔ domínio (camelCase). Funções puras, testadas em
 * processes.test.ts. Componentes React nunca veem nome de coluna.
 */

/* ------------------------------------------------------------------ */
/* Linhas do banco                                                     */
/* ------------------------------------------------------------------ */

interface ClientNameRef {
  individual_client_details: { full_name: string } | { full_name: string }[] | null;
  company_client_details: { legal_name: string } | { legal_name: string }[] | null;
}

interface CaseRefRow {
  client_id: string;
  title?: string | null;
  origin_organization_id?: string | null;
  partner_organization_id?: string | null;
  clients?: ClientNameRef | ClientNameRef[] | null;
}

/** Colunas que as duas superfícies leem (legal_processes + cliente do caso). */
export interface ProcessRow {
  id: string;
  legal_case_id: string;
  title: string | null;
  cnj_number: string | null;
  technical_origin: ProcessOrigin;
  court: string | null;
  court_unit: string | null;
  district: string | null;
  state: string | null;
  legal_class: string | null;
  subject: string | null;
  client_side: ClientPole | null;
  adverse_party_summary: string | null;
  /** Só selecionado quando o papel pode ver o valor da causa. numeric chega como string ou number. */
  case_value?: number | string | null;
  currency: string;
  status: ProcessStatus;
  phase: ProcessPhase | null;
  distribution_date: string | null;
  created_at: string;
  updated_at: string;
  legal_cases: CaseRefRow | CaseRefRow[] | null;
  /** Origem do valor da causa (083): só na ficha interna, com o valor. */
  case_value_source?: CaseValueSource | null;
  case_value_note?: string | null;
  case_value_set_at?: string | null;
  case_value_lookup?: CaseValueLookup | null;
  case_value_check?: CaseValueCheck | null;
  case_value_check_note?: string | null;
  case_value_checked_at?: string | null;
  case_value_previous?: number | string | null;
  /** Só na leitura interna. */
  responsible_user_id?: string | null;
  operational_due_at?: string | null;
  created_by?: string | null;
}

export interface ProcessInternalRow {
  summary: string | null;
  notes: string | null;
  /** numeric chega como string ou number. */
  fee_amount?: number | string | null;
  fee_percentage?: number | string | null;
}

/** Linha de public.get_process_status_counts() (045). bigint pode chegar como string. */
export interface ProcessStatusCountRow {
  status: string;
  total: number | string;
}

export interface PartyRow {
  id: string;
  legal_process_id: string;
  party_type: PartyType;
  name: string;
  document_number: string | null;
  client_id: string | null;
  created_at: string;
}

export interface EventRow {
  id: string;
  legal_process_id: string;
  event_type: string;
  title: string | null;
  description: string;
  occurred_at: string;
  source: ProcessEventSource;
  important: boolean;
  created_at: string;
  external_provider?: string | null;
}

/* ------------------------------------------------------------------ */
/* Banco → domínio                                                     */
/* ------------------------------------------------------------------ */

const one = <T>(v: T | T[] | null | undefined): T | undefined => (Array.isArray(v) ? v[0] : (v ?? undefined));
const opt = <T>(v: T | null | undefined): T | undefined => (v === null ? undefined : v);
const money = (v: number | string | null | undefined): number | undefined => (v === null || v === undefined ? undefined : Number(v));

/** Data civil em America/Sao_Paulo (vencimento exibido como data). */
export function localDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));
}

export interface ProcessViewer {
  surface: "INTERNAL" | "PARTNER";
  /** `processes.caseValue.view` na matriz central. */
  canViewCaseValue: boolean;
}

/** Caso do processo: cliente, título, origem e parceiro. */
function caseRef(row: ProcessRow) {
  const c = one(row.legal_cases);
  const client = one(c?.clients ?? null);
  return {
    clientId: c?.client_id ?? "",
    clientName: one(client?.individual_client_details ?? null)?.full_name ?? one(client?.company_client_details ?? null)?.legal_name ?? "",
    caseTitle: c?.title ?? "",
    caseOriginOrganizationId: opt(c?.origin_organization_id),
    casePartnerOrganizationId: opt(c?.partner_organization_id),
  };
}

/** Sem nome nenhum (nem título próprio, nem do caso). */
export const UNNAMED_PROCESS = "Processo sem título";

/**
 * Nome do processo para exibição. O processo não tem nome próprio (o nome é o
 * do caso); o título só existe em processos antigos, importados ou vindos de
 * integração. Nunca devolve texto vazio.
 */
export function processDisplayTitle(title: string | null | undefined, caseTitle: string | null | undefined): string {
  return title?.trim() || caseTitle?.trim() || UNNAMED_PROCESS;
}

export function listItemFromRow(row: ProcessRow, viewer: ProcessViewer): ProcessListItem {
  const ref = caseRef(row);
  return {
    id: row.id,
    legalCaseId: row.legal_case_id,
    ...ref,
    actionType: opt(row.legal_class),
    origin: row.technical_origin,
    cnj: opt(row.cnj_number),
    title: processDisplayTitle(row.title, ref.caseTitle),
    court: opt(row.court),
    state: opt(row.state),
    status: row.status,
    phase: opt(row.phase),
    distributionDate: opt(row.distribution_date),
    caseValue: viewer.canViewCaseValue ? money(row.case_value) : undefined,
    caseValueSource: viewer.surface === "INTERNAL" && viewer.canViewCaseValue ? opt(row.case_value_source) : undefined,
    responsibleUserId: viewer.surface === "INTERNAL" ? opt(row.responsible_user_id) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function baseFromRow(row: ProcessRow, canViewCaseValue: boolean): ProcessPartnerDTO {
  const ref = caseRef(row);
  return {
    id: row.id,
    legalCaseId: row.legal_case_id,
    ...ref,
    cnj: opt(row.cnj_number),
    title: processDisplayTitle(row.title, ref.caseTitle),
    court: opt(row.court),
    unit: opt(row.court_unit),
    district: opt(row.district),
    state: opt(row.state),
    actionType: opt(row.legal_class),
    subject: opt(row.subject),
    clientPole: opt(row.client_side),
    opposingParty: opt(row.adverse_party_summary),
    caseValue: canViewCaseValue ? money(row.case_value) : undefined,
    currency: row.currency,
    status: row.status,
    phase: opt(row.phase),
    origin: row.technical_origin,
    distributionDate: opt(row.distribution_date),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Ficha interna: base + responsável, prazo operacional, autor e dados internos. */
export function internalProcessFromRows(row: ProcessRow, internalRow: ProcessInternalRow | null, canViewCaseValue: boolean): ProcessInternalDTO {
  return {
    ...baseFromRow(row, canViewCaseValue),
    responsibleUserId: opt(row.responsible_user_id),
    operationalDueAt: opt(row.operational_due_at),
    createdBy: opt(row.created_by),
    summary: opt(internalRow?.summary),
    notes: opt(internalRow?.notes),
    feeAmount: money(internalRow?.fee_amount),
    feePercentage: money(internalRow?.fee_percentage),
    caseValueOrigin: canViewCaseValue && row.case_value_lookup !== undefined
      ? {
          source: opt(row.case_value_source),
          note: opt(row.case_value_note),
          setAt: opt(row.case_value_set_at),
          lookup: opt(row.case_value_lookup),
          check: opt(row.case_value_check),
          checkNote: opt(row.case_value_check_note),
          checkedAt: opt(row.case_value_checked_at),
          previous: money(row.case_value_previous),
        }
      : undefined,
  };
}

/**
 * Contagem por status → todos os status, na ordem da tela, com zero onde não
 * há processo. Valor fora do vocabulário (não deveria existir) é ignorado.
 */
export function statusCountsFromRows(rows: ProcessStatusCountRow[]): ProcessStatusCountDTO[] {
  const totals = new Map<string, number>();
  for (const r of rows) totals.set(r.status, (totals.get(r.status) ?? 0) + Number(r.total));
  return PROCESS_STATUSES.map((status) => ({ status, count: totals.get(status) ?? 0 }));
}

/** Processos ativos = todos os status, exceto recebido e arquivado. */
export function activeProcessTotal(counts: readonly ProcessStatusCountDTO[]): number {
  return counts.reduce((sum, c) => (ACTIVE_PROCESS_STATUSES.includes(c.status) ? sum + c.count : sum), 0);
}

/**
 * Ficha do parceiro. Monta campo a campo (lista fechada): mesmo que a linha
 * traga coluna interna por engano, ela não tem onde entrar no DTO.
 */
export function partnerProcessFromRow(row: ProcessRow, canViewCaseValue: boolean): ProcessPartnerDTO {
  return baseFromRow(row, canViewCaseValue);
}

export function partyFromRow(row: PartyRow): ProcessPartyDTO {
  return {
    id: row.id,
    processId: row.legal_process_id,
    type: row.party_type,
    name: row.name,
    document: opt(row.document_number),
    clientId: opt(row.client_id),
    createdAt: row.created_at,
  };
}

export function eventFromRow(row: EventRow, surface: "INTERNAL" | "PARTNER"): ProcessEventDTO {
  return {
    id: row.id,
    processId: row.legal_process_id,
    type: row.event_type,
    title: opt(row.title),
    description: row.description,
    occurredAt: row.occurred_at,
    source: row.source,
    important: row.important,
    createdAt: row.created_at,
    // Parceiro não recebe nem a chave (o DTO não carrega dado de integração).
    ...(surface === "INTERNAL" && row.external_provider ? { externalProvider: row.external_provider } : {}),
  };
}

/* ------------------------------------------------------------------ */
/* Domínio → colunas (insert/update diretos; RLS + triggers conferem)  */
/* ------------------------------------------------------------------ */

type Json = Record<string, unknown>;

/** Campo do domínio → coluna de legal_processes. */
const PROCESS_FIELD_TO_COLUMN: Record<string, string> = {
  title: "title",
  cnj: "cnj_number",
  court: "court",
  unit: "court_unit",
  district: "district",
  state: "state",
  actionType: "legal_class",
  subject: "subject",
  clientPole: "client_side",
  opposingParty: "adverse_party_summary",
  distributionDate: "distribution_date",
  caseValue: "case_value",
  status: "status",
  phase: "phase",
  responsibleUserId: "responsible_user_id",
  operationalDueAt: "operational_due_at",
};

/** O que o parceiro pode gravar no cadastro: nada de status, fase, responsável ou prazo operacional. */
const PARTNER_WRITABLE = new Set([
  "title",
  "cnj",
  "court",
  "unit",
  "district",
  "state",
  "actionType",
  "subject",
  "clientPole",
  "opposingParty",
  "distributionDate",
  "caseValue",
]);
const PARTNER_FIELD_TO_COLUMN = Object.fromEntries(Object.entries(PROCESS_FIELD_TO_COLUMN).filter(([field]) => PARTNER_WRITABLE.has(field)));

/** Campos que vão para legal_process_internal_details (nunca lida por parceiro). */
const INTERNAL_DETAIL_FIELDS: Record<string, string> = { summary: "summary", notes: "notes", feeAmount: "fee_amount", feePercentage: "fee_percentage" };

function copy(source: Record<string, unknown>, map: Record<string, string>, out: Json) {
  for (const [field, column] of Object.entries(map)) {
    if (field in source) out[column] = source[field] ?? null;
  }
}

/**
 * Linha nova de legal_processes. `technical_origin` é sempre MANUAL (cadastro
 * pela tela); o id é gerado no servidor (inserção sem RETURNING — contrato do
 * banco para inserção de parceiro). `created_by` vem do trigger (auth.uid()).
 */
export function processInsertRow(id: ID, input: CreateProcessInput | CreatePartnerProcessInput, scope: "INTERNAL" | "PARTNER"): Json {
  const out: Json = { id, legal_case_id: input.legalCaseId, technical_origin: "MANUAL" };
  // Parceiro: lista fechada, mesmo que o objeto traga chave interna.
  copy(input as Record<string, unknown>, scope === "PARTNER" ? PARTNER_FIELD_TO_COLUMN : PROCESS_FIELD_TO_COLUMN, out);
  // Nada indefinido vai para o banco: coluna ausente usa o default (status PREPARING etc.).
  for (const key of Object.keys(out)) if (out[key] === null || out[key] === undefined) delete out[key];
  return out;
}

/**
 * Dados internos do cadastro (null quando não há nada a gravar). Vai para
 * create_legal_process_once como p_internal (summary, notes, fee_amount,
 * fee_percentage — 045).
 */
export function internalDetailsRow(
  id: ID,
  input: { summary?: string | null; notes?: string | null; feeAmount?: number | null; feePercentage?: number | null },
): Json | null {
  const out: Json = {};
  copy(input as Record<string, unknown>, INTERNAL_DETAIL_FIELDS, out);
  for (const key of Object.keys(out)) if (out[key] === null || out[key] === undefined) delete out[key];
  if (Object.keys(out).length === 0) return null;
  return { legal_process_id: id, ...out };
}

/** PATCH de legal_processes: só as chaves presentes; null limpa. */
export function processUpdatePatch(patch: UpdateProcessInput["patch"]): Json {
  const out: Json = {};
  copy(patch as Record<string, unknown>, PROCESS_FIELD_TO_COLUMN, out);
  return out;
}

/** PATCH dos dados internos (null quando o patch não toca neles). */
export function internalDetailsPatch(id: ID, patch: UpdateProcessInput["patch"]): Json | null {
  const p = patch as Record<string, unknown>;
  if (!Object.keys(INTERNAL_DETAIL_FIELDS).some((field) => field in p)) return null;
  const out: Json = { legal_process_id: id };
  copy(p, INTERNAL_DETAIL_FIELDS, out);
  return out;
}

export function partyInsertRow(id: ID, input: AddPartyInput): Json {
  return {
    id,
    legal_process_id: input.processId,
    party_type: input.type,
    name: input.name,
    document_number: input.document ?? null,
    client_id: input.clientId ?? null,
  };
}

const PARTY_FIELD_TO_COLUMN: Record<string, string> = { type: "party_type", name: "name", document: "document_number", clientId: "client_id" };

export function partyUpdatePatch(patch: UpdatePartyInput["patch"]): Json {
  const out: Json = {};
  copy(patch as Record<string, unknown>, PARTY_FIELD_TO_COLUMN, out);
  return out;
}

/**
 * Movimentação manual. `source` é fixo (MANUAL) e não vem do input; sem
 * provedor/ID externo nem `raw_data` (exclusivos da integração).
 */
export function manualEventRow(
  id: ID,
  input: { processId: ID; title: string; description?: string; occurredAt?: string; important: boolean; eventType: string },
  now: Date,
): Json {
  return {
    id,
    legal_process_id: input.processId,
    event_type: input.eventType,
    title: input.title,
    // description é obrigatória no banco: sem texto próprio, repete o título.
    description: input.description ?? input.title,
    occurred_at: input.occurredAt ?? now.toISOString(),
    source: "MANUAL",
    important: input.important,
  };
}
