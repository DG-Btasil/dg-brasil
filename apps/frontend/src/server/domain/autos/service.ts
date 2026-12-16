import "server-only";

import { requireInternal, requirePermission, type ServiceContext } from "@/server/core/context";
import { DomainError } from "@/server/core/errors";
import type { AutosOverviewDTO, FoundProcessAutosDTO, ProcessAutosDTO } from "./dto";
import { overviewFromRow, processAutosFromRow } from "./mappers";
import * as repo from "./repository";
import type { SaveAutosSettingsInput, SendAutosCredentialInput } from "./schemas";

/**
 * Autos pelo Legalmail (104). Ver: equipe interna (os computadores, só ADMIN: o
 * banco filtra). Configurar e cadastrar o token: ADMIN. Pedir os autos de um
 * processo (é pago): quem inicia trabalho de agente.
 */

export async function getAutosOverview(ctx: ServiceContext): Promise<AutosOverviewDTO> {
  requireInternal(ctx);
  return overviewFromRow(await repo.overview(ctx.db));
}

export async function saveAutosSettings(ctx: ServiceContext, input: SaveAutosSettingsInput): Promise<void> {
  requireInternal(ctx);
  requirePermission(ctx, "dgbrasil.manage");
  const settings: Record<string, unknown> = {};
  if (input.enabled !== undefined) settings.enabled = input.enabled;
  if (input.legalmailLimit !== undefined) settings.legalmail_limit = input.legalmailLimit;
  if (input.legalmailCertificateId !== undefined) settings.legalmail_certificate_id = input.legalmailCertificateId;
  await repo.saveSettings(ctx.db, settings);
  ctx.log.info("autos.settings_saved", { enabled: input.enabled });
}

export async function sendAutosCredential(ctx: ServiceContext, input: SendAutosCredentialInput): Promise<void> {
  requireInternal(ctx);
  requirePermission(ctx, "dgbrasil.manage");
  await repo.sendCredential(ctx.db, input.executorId, input.target, input.ciphertext);
  ctx.log.info("autos.credential_sent", { executorId: input.executorId });
}

export async function getProcessAutos(ctx: ServiceContext, input: { processId: string }): Promise<ProcessAutosDTO> {
  requireInternal(ctx);
  requirePermission(ctx, "processes.view");
  const row = await repo.ofProcess(ctx.db, input.processId);
  if (!row) throw new DomainError("NOT_FOUND");
  return processAutosFromRow(row);
}

export async function findProcessAutos(ctx: ServiceContext, input: { cnj: string }): Promise<FoundProcessAutosDTO> {
  requireInternal(ctx);
  requirePermission(ctx, "analyses.start");
  const found = await repo.findByCnj(ctx.db, input.cnj);
  // Os autos são guardados no caso: sem processo cadastrado não há onde pôr.
  if (!found) throw new DomainError("NOT_FOUND", "Este processo não está cadastrado no DG Brasil. Cadastre o processo e peça de novo.");
  return { processId: found.id, title: found.title, autos: await getProcessAutos(ctx, { processId: found.id }) };
}

export async function requestProcessAutos(ctx: ServiceContext, input: { processId: string }): Promise<ProcessAutosDTO> {
  requireInternal(ctx);
  requirePermission(ctx, "analyses.start");
  const row = await repo.requestForProcess(ctx.db, input.processId);
  ctx.log.info("autos.requested", { processId: input.processId });
  return processAutosFromRow(row);
}
