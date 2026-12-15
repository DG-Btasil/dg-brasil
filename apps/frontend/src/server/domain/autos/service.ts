import "server-only";

import { requireInternal, requirePermission, type ServiceContext } from "@/server/core/context";
import { DomainError } from "@/server/core/errors";
import type { AutosOverviewDTO, ProcessAutosDTO } from "./dto";
import { overviewFromRow, processAutosFromRow } from "./mappers";
import * as repo from "./repository";
import type { SaveAutosSettingsInput, SendAutosCredentialInput } from "./schemas";

/**
 * Autos automáticos (103). Ver: equipe interna (os computadores, só ADMIN: o
 * banco filtra). Configurar e cadastrar senha: ADMIN. Pedir os autos de um
 * processo: quem inicia trabalho de agente.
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
  if (input.legalmailEnabled !== undefined) settings.legalmail_enabled = input.legalmailEnabled;
  if (input.legalmailLimit !== undefined) settings.legalmail_limit = input.legalmailLimit;
  if (input.legalmailCertificateId !== undefined) settings.legalmail_certificate_id = input.legalmailCertificateId;
  await repo.saveSettings(ctx.db, settings);
  ctx.log.info("autos.settings_saved", { enabled: input.enabled, legalmailEnabled: input.legalmailEnabled });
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

export async function requestProcessAutos(ctx: ServiceContext, input: { processId: string }): Promise<ProcessAutosDTO> {
  requireInternal(ctx);
  requirePermission(ctx, "analyses.start");
  const row = await repo.requestForProcess(ctx.db, input.processId);
  ctx.log.info("autos.requested", { processId: input.processId });
  return processAutosFromRow(row);
}
