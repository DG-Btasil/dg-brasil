"use server";

import { z } from "zod";
import { runAction } from "@/server/core/action";
import { findProcessAutosSchema, processAutosSchema, saveAutosSettingsSchema, sendAutosCredentialSchema } from "./schemas";
import * as service from "./service";

/** Autos pelo Legalmail (104): a porta do navegador para este domínio. */

export async function getAutosOverviewAction() {
  return runAction({ name: "autos.overview", permission: "settings.integrations.view", schema: z.object({}).optional(), input: undefined, handler: (ctx) => service.getAutosOverview(ctx) });
}

export async function saveAutosSettingsAction(input: unknown) {
  return runAction({ name: "autos.settings", permission: "dgbrasil.manage", schema: saveAutosSettingsSchema, input, handler: service.saveAutosSettings });
}

export async function sendAutosCredentialAction(input: unknown) {
  return runAction({ name: "autos.credential", permission: "dgbrasil.manage", schema: sendAutosCredentialSchema, input, handler: service.sendAutosCredential });
}

export async function getProcessAutosAction(input: unknown) {
  return runAction({ name: "autos.process", permission: "processes.view", schema: processAutosSchema, input, handler: service.getProcessAutos });
}

/** Só localiza e mostra a situação: não pede nem gasta nada. */
export async function findProcessAutosAction(input: unknown) {
  return runAction({ name: "autos.find", permission: "analyses.start", schema: findProcessAutosSchema, input, handler: service.findProcessAutos });
}

export async function requestProcessAutosAction(input: unknown) {
  return runAction({ name: "autos.request", permission: "analyses.start", schema: processAutosSchema, input, handler: service.requestProcessAutos });
}
