import type { SupabaseClient } from "@supabase/supabase-js";
import { unwrap } from "@/server/core/db-errors";
import type { AutosOverviewRow, ProcessAutosRow } from "./mappers";

/** Autos pelo Legalmail (104): só funções do banco. As tabelas de autos não têm acesso direto. */

export async function overview(db: SupabaseClient): Promise<AutosOverviewRow> {
  return unwrap(await db.rpc("get_autos_overview")) as AutosOverviewRow;
}

export async function saveSettings(db: SupabaseClient, settings: Record<string, unknown>): Promise<void> {
  unwrap(await db.rpc("save_autos_settings", { p_settings: settings }));
}

export async function sendCredential(db: SupabaseClient, executorId: string, target: string, ciphertext: string): Promise<void> {
  unwrap(await db.rpc("send_autos_credential", { p_executor_id: executorId, p_target: target, p_ciphertext: ciphertext }));
}

/** Processo da carteira pelo número (único no banco), com a RLS de quem pergunta. */
export async function findByCnj(db: SupabaseClient, cnj: string): Promise<{ id: string; title: string } | null> {
  return unwrap(await db.from("legal_processes").select("id, title").eq("cnj_number", cnj).is("deleted_at", null).maybeSingle()) as { id: string; title: string } | null;
}

/** null: processo inexistente ou apagado. */
export async function ofProcess(db: SupabaseClient, processId: string): Promise<ProcessAutosRow | null> {
  return unwrap(await db.rpc("get_process_autos", { p_legal_process_id: processId })) as ProcessAutosRow | null;
}

export async function requestForProcess(db: SupabaseClient, processId: string): Promise<ProcessAutosRow> {
  return unwrap(await db.rpc("request_process_autos", { p_legal_process_id: processId })) as ProcessAutosRow;
}
