import { z } from "zod";
import { zCnj, zUuid } from "@/server/core/validation";

export const processAutosSchema = z.object({ processId: zUuid() }).strict();

/** "Baixar processo": o número digitado, com ou sem pontuação. */
export const findProcessAutosSchema = z.object({ cnj: zCnj() }).strict();

export const saveAutosSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    legalmailLimit: z.number().positive("Informe um valor maior que zero.").max(100, "O limite máximo é R$ 100,00.").optional(),
    legalmailCertificateId: z.number().int().positive().nullable().optional(),
  })
  .strict();
export type SaveAutosSettingsInput = z.infer<typeof saveAutosSettingsSchema>;

/** O token já chega cifrado (features/autos/encrypt.ts). Campo aberto é recusado: aqui só passa base64. */
export const sendAutosCredentialSchema = z
  .object({
    executorId: zUuid(),
    target: z.literal("LEGALMAIL"),
    ciphertext: z.string().regex(/^[A-Za-z0-9+/]{540,8000}={0,2}$/, "O token precisa sair cifrado do navegador."),
  })
  .strict();
export type SendAutosCredentialInput = z.infer<typeof sendAutosCredentialSchema>;
