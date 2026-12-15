import { z } from "zod";
import { zUuid } from "@/server/core/validation";

export const processAutosSchema = z.object({ processId: zUuid() }).strict();

export const saveAutosSettingsSchema = z
  .object({
    enabled: z.boolean().optional(),
    legalmailEnabled: z.boolean().optional(),
    legalmailLimit: z.number().positive("Informe um valor maior que zero.").max(100, "O limite máximo é R$ 100,00.").optional(),
    legalmailCertificateId: z.number().int().positive().nullable().optional(),
  })
  .strict();
export type SaveAutosSettingsInput = z.infer<typeof saveAutosSettingsSchema>;

/** A senha já chega cifrada (features/autos/encrypt.ts). Campo aberto é recusado: aqui só passa base64. */
export const sendAutosCredentialSchema = z
  .object({
    executorId: zUuid(),
    target: z.string().regex(/^(MNI:[A-Z0-9]{3,8}:(pje|eproc)|LEGALMAIL)$/, "Tribunal inválido."),
    ciphertext: z.string().regex(/^[A-Za-z0-9+/]{540,8000}={0,2}$/, "A senha precisa sair cifrada do navegador."),
  })
  .strict();
export type SendAutosCredentialInput = z.infer<typeof sendAutosCredentialSchema>;
