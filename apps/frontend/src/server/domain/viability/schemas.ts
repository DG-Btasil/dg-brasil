import { z } from "zod";
import { zUuid } from "@/server/core/validation";

/**
 * "Cabe ação?" e a lista de documentos do parceiro (088). A decisão e a lista
 * são do banco (decide_case_viability, submit_partner_documents…); daqui só
 * sai a entrada, conferida de novo lá.
 */

/** Itens padrão da lista (decisão da advogada, 09/12/2026). A tela pode tirar itens e acrescentar outros. */
export const DEFAULT_PARTNER_DOCUMENTS = [
  { key: "IDENTITY", label: "Documento de identificação" },
  { key: "RESIDENCE", label: "Comprovante de residência" },
  { key: "INCOME", label: "Comprovante de renda ou extrato de pagamento" },
  { key: "POWER_OF_ATTORNEY", label: "Procuração assinada" },
  { key: "FEE_CONTRACT", label: "Contrato de honorários assinado" },
  { key: "HARDSHIP_DECLARATION", label: "Declaração de hipossuficiência assinada" },
] as const;

/** Dados do cliente que a lista pode pedir (o banco calcula o que falta). */
export const CLIENT_FIELDS = ["document", "nationality", "marital_status", "profession", "email", "phone", "address"] as const;
export type ClientField = (typeof CLIENT_FIELDS)[number];
export const CLIENT_FIELD_LABEL: Record<ClientField, string> = {
  document: "CPF/CNPJ",
  nationality: "Nacionalidade",
  marital_status: "Estado civil",
  profession: "Profissão",
  email: "E-mail",
  phone: "Telefone",
  address: "Endereço completo",
};

const itemKey = z.string().regex(/^[A-Z0-9_]{1,40}$/, "Item inválido.");

export const decideViabilitySchema = z.discriminatedUnion("viable", [
  z.object({
    viable: z.literal(true),
    legalCaseId: zUuid(),
    reviewId: zUuid().optional(),
    actions: z.string().trim().min(1, "Diga quais ações vão seguir.").max(4000, "Até 4000 caracteres."),
    documents: z
      .array(z.object({ key: itemKey, label: z.string().trim().min(1, "Dê um nome ao documento.").max(200) }))
      .max(20, "No máximo 20 documentos.")
      .refine((list) => new Set(list.map((d) => d.key)).size === list.length, "Documento repetido na lista."),
    message: z.string().trim().max(3000, "Até 3000 caracteres.").optional(),
  }),
  z.object({
    viable: z.literal(false),
    legalCaseId: zUuid(),
    reviewId: zUuid().optional(),
    reason: z.string().trim().max(1500, "Até 1500 caracteres.").optional(),
    internalNote: z.string().trim().max(2000, "Até 2000 caracteres.").optional(),
  }),
]);
export type DecideViabilityInput = z.infer<typeof decideViabilitySchema>;

export const caseIdSchema = z.object({ legalCaseId: zUuid() });
export const documentsRequestIdSchema = z.object({ id: zUuid() });

export const attachItemSchema = z.object({ requestId: zUuid(), itemKey, documentId: zUuid() });

const MARITAL = ["SINGLE", "MARRIED", "DIVORCED", "WIDOWED", "SEPARATED"] as const;

export const completeClientSchema = z.object({
  requestId: zUuid(),
  data: z.object({
    /** CPF ou CNPJ, quando o cliente foi enviado sem ele (091). */
    document: z
      .string()
      .transform((v) => v.replace(/\D/g, ""))
      .refine((v) => (v.length === 11 || v.length === 14) && !/^(\d)\1*$/.test(v), "Informe o CPF (11 dígitos) ou o CNPJ (14 dígitos).")
      .optional(),
    nationality: z.string().trim().max(80).optional(),
    maritalStatus: z.enum(MARITAL).optional(),
    profession: z.string().trim().max(120).optional(),
    email: z.string().trim().toLowerCase().email("E-mail inválido.").max(200).optional(),
    phone: z
      .string()
      .transform((v) => v.replace(/\D/g, ""))
      .refine((v) => /^[1-9]\d{9,10}$/.test(v), "Telefone com DDD.")
      .optional(),
    address: z
      .object({
        zipCode: z.string().transform((v) => v.replace(/\D/g, "")).refine((v) => v.length === 8, "CEP com 8 dígitos."),
        street: z.string().trim().min(1, "Informe o logradouro.").max(200),
        number: z.string().trim().min(1, "Informe o número (ou S/N).").max(20),
        complement: z.string().trim().max(100).optional(),
        district: z.string().trim().min(1, "Informe o bairro.").max(100),
        city: z.string().trim().min(1, "Informe o município.").max(100),
        state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, "Selecione a UF."),
      })
      .optional(),
  }),
});
export type CompleteClientInput = z.infer<typeof completeClientSchema>;

export const submitDocumentsSchema = z.object({ requestId: zUuid(), note: z.string().trim().max(2000).optional() });

export const automationSettingsSchema = z.object({ viabilityAuto: z.boolean() }).strict();
