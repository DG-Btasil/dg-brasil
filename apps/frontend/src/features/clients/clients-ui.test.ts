import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { callAction, mapFieldErrors, NETWORK_ERROR_MESSAGE, referenceCode } from "@/lib/actions/result";
import { companyPeoplePayload, createPayload, updatePayload } from "@/server/domain/clients/mappers";
import { createClientSchema, replaceCompanyPeopleSchema, updateClientSchema } from "@/server/domain/clients/schemas";
import type { Client } from "@/types";
import {
  clientQueryFromSearchParams,
  clientQueryToInput,
  clientQueryToSearchParams,
  DEFAULT_CLIENT_QUERY,
  hasClientFilters,
  type ClientListQuery,
} from "./list-query";
import { companyPeopleSchema, companySchema, emptyCompanyValues, emptyIndividualValues, fromAddress, individualFormSchema, newPartner, newRepresentative } from "./schemas";
import { CLIENT_FIELD_MAP, companyCreateInput, companyPatch, companyPeopleInput, countryCode, individualCreateInput, individualPatch } from "./server-input";

const ORG = "8f6c1f0e-3b7a-4d2c-9a51-2f4e5d6c7b8a";

/* ------------------------------------------------------------------ */
/* Lista: URL ↔ filtros ↔ entrada da action                            */
/* ------------------------------------------------------------------ */

describe("lista de clientes — estado na URL", () => {
  it("ida e volta: filtros, ordem e página sobrevivem a recarregar", () => {
    const q: ClientListQuery = { search: "Maria", lifecycle: "inactive", kind: "COMPANY", channel: "GOOGLE_ADS", origin: ORG, sort: "name", direction: "asc", page: 3 };
    expect(clientQueryFromSearchParams(Object.fromEntries(clientQueryToSearchParams(q)))).toEqual(q);
  });

  it("CPF/CNPJ (qualquer busca com dígitos) NUNCA vai para a URL", () => {
    const params = clientQueryToSearchParams({ ...DEFAULT_CLIENT_QUERY, search: "999.000.001" });
    expect(params.has("busca")).toBe(false);
    expect(params.toString()).not.toMatch(/\d{3}/);
    // E uma URL forjada com dígitos não vira busca.
    expect(clientQueryFromSearchParams({ busca: "99900000191" }).search).toBe("");
  });

  it("padrão não polui a URL; valores inválidos voltam ao padrão", () => {
    expect(clientQueryToSearchParams(DEFAULT_CLIENT_QUERY).toString()).toBe("");
    expect(clientQueryFromSearchParams({ pagina: "-4", tipo: "xx", ordem: "drop table", canal: "TV", origem: "1; select" })).toEqual(DEFAULT_CLIENT_QUERY);
  });

  it("entrada da action: situação → status do banco; vazio → ausente", () => {
    expect(clientQueryToInput({ ...DEFAULT_CLIENT_QUERY, lifecycle: "active" })).toMatchObject({ status: "ACTIVE", page: 1, pageSize: 25, q: undefined, kind: undefined });
    expect(clientQueryToInput({ ...DEFAULT_CLIENT_QUERY, lifecycle: "inactive", search: " 999 " })).toMatchObject({ status: "INACTIVE", q: "999" });
    expect(clientQueryToInput(DEFAULT_CLIENT_QUERY).status).toBeUndefined();
  });

  it("filtros ativos", () => {
    expect(hasClientFilters(DEFAULT_CLIENT_QUERY)).toBe(false);
    expect(hasClientFilters({ ...DEFAULT_CLIENT_QUERY, page: 4, sort: "name" })).toBe(false);
    expect(hasClientFilters({ ...DEFAULT_CLIENT_QUERY, kind: "INDIVIDUAL" })).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* Formulário → entrada das actions (validada pelo schema REAL)         */
/* ------------------------------------------------------------------ */

const ADDRESS = { zipCode: "01001-000", street: "Praça da Sé", number: "1", complement: "", district: "Sé", city: "São Paulo", state: "SP", country: "Brasil" };

function pf(overrides: Partial<ReturnType<typeof emptyIndividualValues>> = {}) {
  return {
    ...emptyIndividualValues(ORG),
    fullName: "Maria Teste",
    cpf: "999.000.001-91",
    phone: "(11) 99999-0000",
    email: "maria@exemplo.com",
    maritalStatus: "WIDOWED",
    profession: "Aposentada",
    address: ADDRESS,
    ...overrides,
  };
}

describe("cadastro de cliente — formulário → createClientAction", () => {
  it("PF completa passa no schema do servidor; vazios com formato viram ausentes", () => {
    const parsed = createClientSchema.safeParse(individualCreateInput(pf({ acquisitionChannel: "REFERRAL", acquisitionDetail: "Dona Maria", contractPaymentMethod: "BOLETO_INSTALLMENTS" })));
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.kind !== "INDIVIDUAL") return;
    expect(parsed.data.cpf).toBe("99900000191");
    expect(parsed.data.birthDate).toBeUndefined();
    expect(parsed.data.originOfficeId).toBe(ORG);
    expect([parsed.data.acquisitionChannel, parsed.data.acquisitionDetail]).toEqual(["REFERRAL", "Dona Maria"]);
    expect(parsed.data.contractPaymentMethod).toBe("BOLETO_INSTALLMENTS");
    expect(parsed.data).not.toHaveProperty("responsibleUserId");
    // Forma de pagamento ainda não combinada: vazio na tela vira ausente.
    expect(individualCreateInput(pf()).contractPaymentMethod).toBeUndefined();
  });

  it("cadastro: só o nome é obrigatório; CPF em branco fica para depois, CPF preenchido continua conferido (091)", () => {
    const issues = (o: Partial<ReturnType<typeof pf>>) => {
      const r = individualFormSchema.safeParse(pf(o));
      return r.success ? [] : [...new Set(r.error.issues.map((i) => i.path.join(".")))];
    };
    const EMPTY_ADDR = { ...ADDRESS, zipCode: "", street: "", number: "", district: "", city: "", state: "", complement: "" };
    const minimal = { nationality: "", maritalStatus: "", profession: "", email: "", phone: "", address: EMPTY_ADDR };
    expect(issues({})).toEqual([]);
    expect(issues(minimal)).toEqual([]);
    expect(issues({ ...minimal, fullName: "", cpf: "" })).toEqual(["fullName"]);
    expect(issues({ ...minimal, cpf: "123" })).toEqual(["cpf"]);
    // Sem CPF: o campo nem vai ao servidor, que grava o cliente sem documento.
    const semCpf = individualCreateInput(pf({ ...minimal, cpf: "" }));
    expect(semCpf.cpf).toBeUndefined();
    const parsedSemCpf = createClientSchema.safeParse(semCpf);
    expect(parsedSemCpf.success).toBe(true);
    if (parsedSemCpf.success) expect(createPayload(parsedSemCpf.data).document).toBeNull();
    // O que vier preenchido continua com o formato conferido.
    expect(issues({ ...minimal, email: "sem-arroba", phone: "123", address: { ...EMPTY_ADDR, zipCode: "123" } })).toEqual(["email", "phone", "address.zipCode"]);
    // O servidor aceita o cadastro mínimo: sem contato e sem endereço.
    const parsed = createClientSchema.safeParse(individualCreateInput(pf(minimal)));
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.address).toBeUndefined();
    expect(createClientSchema.safeParse({ ...individualCreateInput(pf(minimal)), fullName: "" }).success).toBe(false);
  });

  it("PJ: só a razão social (CNPJ opcional, conferido se vier); representante é opcional, mas se houver precisa de um principal", () => {
    const v = emptyCompanyValues(ORG);
    expect(v.representatives).toEqual([]);
    const ok = companySchema.safeParse({ ...v, legalName: "Empresa Teste Ltda", cnpj: "99.000.000/0001-91" });
    expect(ok.success).toBe(true);
    expect(createClientSchema.safeParse(companyCreateInput({ ...v, legalName: "Empresa Teste Ltda", cnpj: "99.000.000/0001-91" })).success).toBe(true);
    expect(companySchema.safeParse({ ...v, legalName: "Empresa Teste Ltda" }).success).toBe(true);
    expect(createClientSchema.safeParse(companyCreateInput({ ...v, legalName: "Empresa Teste Ltda" })).success).toBe(true);
    expect(companySchema.safeParse({ ...v, legalName: "Empresa Teste Ltda", cnpj: "123" }).success).toBe(false);
    const rep = { ...newRepresentative(false), name: "Rep", cpf: "999.000.002-72", role: "Sócio" };
    const noPrimary = companySchema.safeParse({ ...v, legalName: "E", cnpj: "99.000.000/0001-91", representatives: [rep] });
    expect(noPrimary.success).toBe(false);
  });

  it("endereço: 'Brasil' vira BR, UF em maiúsculas, CEP só dígitos", () => {
    const parsed = createClientSchema.parse(
      individualCreateInput(pf({ address: { zipCode: "01001-000", street: "Praça da Sé", number: "1", complement: "", district: "Sé", city: "São Paulo", state: "sp", country: "Brasil" } })),
    );
    expect(parsed.address).toMatchObject({ zipCode: "01001000", state: "SP", country: "BR" });
  });

  it("PJ com representante e sócio passa no schema do servidor", () => {
    const v = emptyCompanyValues(ORG);
    const values = {
      ...v,
      legalName: "Empresa Teste Ltda",
      cnpj: "99.000.000/0001-91",
      phone: "(11) 3333-0000",
      email: "contato@empresa.com",
      address: ADDRESS,
      representatives: [{ ...newRepresentative(true), name: "Rep Teste", cpf: "999.000.002-72", role: "Sócio" }],
      partners: [{ id: "x", name: "Sócio Teste", document: "", qualification: "", sharePercent: "50,5" }],
    };
    const parsed = createClientSchema.safeParse(companyCreateInput(values));
    expect(parsed.success).toBe(true);
    if (!parsed.success || parsed.data.kind !== "COMPANY") return;
    expect(parsed.data).not.toHaveProperty("mainCnae");
    expect(parsed.data.partners[0].sharePercent).toBe(50.5);
    // Nenhum id gerado no navegador vai para o servidor.
    expect(JSON.stringify(companyCreateInput(values))).not.toContain('"id"');
  });

  it("país: nome ou código; vazio = Brasil; o formulário mostra o nome", () => {
    expect([countryCode(""), countryCode("brasil"), countryCode("pt"), countryCode("Portugal")]).toEqual(["BR", "BR", "PT", undefined]);
    expect(fromAddress({ zipCode: "", street: "", number: "", district: "", city: "", state: "", country: "BR" }).country).toBe("Brasil");
  });
});

describe("edição de cliente — PATCH", () => {
  const original = { id: "c1", kind: "INDIVIDUAL", cpf: "99900000191" } as unknown as Client;

  it("documento só vai quando muda (corrigir CPF é decisão de ADMIN)", () => {
    expect(individualPatch(pf(), original)).not.toHaveProperty("document");
    expect(individualPatch(pf({ cpf: "999.000.003-53" }), original).document).toBe("999.000.003-53");
  });

  it("apagar texto e contato: chave presente, o servidor grava null", () => {
    const parsed = updateClientSchema.parse({ id: "8f6c1f0e-3b7a-4d2c-9a51-2f4e5d6c7b8a", patch: individualPatch(pf({ socialName: "", phone: "", address: { ...ADDRESS, zipCode: "", street: "", number: "", district: "", city: "", state: "" } }), original) });
    expect("socialName" in parsed.patch).toBe(true);
    expect(parsed.patch.socialName).toBeUndefined();
    expect(parsed.patch.contact).toHaveProperty("phone", undefined);
    expect(parsed.patch.address).toBeNull();
  });

  it("PJ: representantes e sócios não vão no PATCH", () => {
    const company = { id: "c2", kind: "COMPANY", cnpj: "99000000000191" } as unknown as Client;
    const patch = companyPatch({ ...emptyCompanyValues(ORG), legalName: "X", cnpj: "99.000.000/0001-91" }, company);
    expect(patch).not.toHaveProperty("representatives");
    expect(patch).not.toHaveProperty("partners");
    expect(patch).not.toHaveProperty("document");
  });
});

/* ------------------------------------------------------------------ */
/* PF: apagar data de nascimento, gênero, estado civil, documento       */
/* ------------------------------------------------------------------ */

describe("PF — três estados no PATCH: ausente / valor / null", () => {
  const ID = "8f6c1f0e-3b7a-4d2c-9a51-2f4e5d6c7b8a";
  const parse = (patch: Record<string, unknown>) => updateClientSchema.parse({ id: ID, patch }).patch;

  it("schema do servidor: aceita null e valor; recusa string vazia", () => {
    expect(parse({ birthDate: null, gender: null, maritalStatus: null, identityDocument: null, contractPaymentMethod: null })).toEqual({
      birthDate: null,
      gender: null,
      maritalStatus: null,
      identityDocument: null,
      contractPaymentMethod: null,
    });
    expect(parse({ birthDate: "1990-01-02", gender: "FEMALE", contractPaymentMethod: "PIX_UPFRONT" })).toEqual({ birthDate: "1990-01-02", gender: "FEMALE", contractPaymentMethod: "PIX_UPFRONT" });
    for (const bad of [{ birthDate: "" }, { gender: "" }, { maritalStatus: "" }, { identityDocument: { type: "RG", number: "" } }, { contractPaymentMethod: "" }, { contractPaymentMethod: "a_vista" }]) {
      expect(updateClientSchema.safeParse({ id: ID, patch: bad }).success).toBe(false);
    }
  });

  it("payload do banco: null → coluna null; ausente ou undefined → chave fora (não mexe); nunca \"\"", () => {
    const cleared = updatePayload(parse({ birthDate: null, gender: null, maritalStatus: null, identityDocument: null, contractPaymentMethod: null }));
    expect(cleared).toEqual({ birth_date: null, gender: null, marital_status: null, identity_document: null, contract_payment_method: null });
    const untouched = updatePayload({ profession: "Pedreiro", birthDate: undefined, gender: undefined, maritalStatus: undefined, identityDocument: undefined, contractPaymentMethod: undefined });
    expect(untouched).toEqual({ profession: "Pedreiro" });
    expect(JSON.stringify(cleared)).not.toContain('""');
  });

  it("formulário de edição: vazio na tela vira null; preenchido vira valor", () => {
    const original = { id: "c1", kind: "INDIVIDUAL", cpf: "99900000191" } as unknown as Client;
    const empty = individualPatch(pf({ maritalStatus: "" }), original);
    expect(empty).toMatchObject({ birthDate: null, gender: null, maritalStatus: null, identityDocument: null, contractPaymentMethod: null });
    const parsed = parse(empty);
    expect([parsed.birthDate, parsed.gender, parsed.maritalStatus, parsed.identityDocument, parsed.contractPaymentMethod]).toEqual([null, null, null, null, null]);
    const full = individualPatch(pf({ birthDate: "1975-06-07", gender: "MALE", maritalStatus: "SINGLE", idType: "RG", idNumber: "123", idIssuer: "SSP", idState: "sp", contractPaymentMethod: "END_OF_CASE" }), original);
    expect(parse(full)).toMatchObject({ birthDate: "1975-06-07", gender: "MALE", maritalStatus: "SINGLE", identityDocument: { type: "RG", number: "123", issuer: "SSP", state: "SP" }, contractPaymentMethod: "END_OF_CASE" });
  });

  it("documento de identidade é opcional: sem número, nada é exigido (Roadmap 2.0)", () => {
    const ok = (o: Partial<ReturnType<typeof pf>>) => individualFormSchema.safeParse(pf(o)).success;
    expect(ok({})).toBe(true);
    expect(ok({ idType: "RG", idNumber: "1" })).toBe(true);
    expect(ok({ idType: "RG" })).toBe(true);
    expect(ok({ idIssuer: "SSP" })).toBe(true);
    expect(ok({ idState: "SP" })).toBe(true);
    expect(ok({ idNumber: "1" })).toBe(false);
  });

  it("todo erro do bloco cai num campo que a tela mostra (QA 4.3, BUG-01)", () => {
    const fields = readFileSync(join(__dirname, "components", "form", "individual-fields.tsx"), "utf-8");
    for (const partial of [{ idNumber: "1" }]) {
      const r = individualFormSchema.safeParse(pf(partial));
      expect(r.success).toBe(false);
      for (const issue of r.success ? [] : r.error.issues) {
        const path = issue.path.join(".");
        expect(fields, `erro em "${path}" sem error= no campo`).toContain(`error={errors.${path}?.message}`);
      }
    }
  });
});

/* ------------------------------------------------------------------ */
/* Bloco societário de PJ (028)                                        */
/* ------------------------------------------------------------------ */

describe("representantes e sócios — estado final para replaceCompanyPeopleAction", () => {
  const REP_ID = "2c9e6f1a-7b3d-4e5f-8a9b-1c2d3e4f5a6b";
  const SH_ID = "3d0f7a2b-8c4e-4f60-9b1c-2d3e4f5a6b7c";
  const values = {
    representatives: [
      { id: REP_ID, name: "Rep Existente", cpf: "999.000.002-72", role: "Diretor", email: "", phone: "", isPrimary: false },
      { ...newRepresentative(true), name: "Rep Novo", cpf: "999.000.004-34", role: "Procurador" },
    ],
    partners: [{ id: SH_ID, name: "Sócio Existente", document: "", qualification: "", sharePercent: "40" }, { ...newPartner(), name: "Sócio Novo" }, newPartner()],
  };

  it("item novo vai SEM id (nada gerado no navegador); existente leva o id do banco", () => {
    const input = companyPeopleInput(ORG, values) as { representatives: { id?: string }[]; partners: { id?: string }[] };
    expect(input.representatives.map((r) => r.id)).toEqual([REP_ID, undefined]);
    // Linha de sócio em branco é ignorada.
    expect(input.partners.map((p) => p.id)).toEqual([SH_ID, undefined]);
    // O formulário (Front V1) exige nome em cada sócio: linha em branco é apontada antes do envio.
    expect(companyPeopleSchema.safeParse(values).success).toBe(false);
    expect(companyPeopleSchema.safeParse({ ...values, partners: values.partners.slice(0, 2) }).success).toBe(true);
  });

  it("passa no schema do servidor e vira o payload do banco", () => {
    const parsed = replaceCompanyPeopleSchema.parse(companyPeopleInput(ORG, values));
    const payload = companyPeoplePayload(parsed);
    expect(payload.representatives).toEqual([
      { id: REP_ID, name: "Rep Existente", cpf: "99900000272", role: "Diretor", email: null, phone: null, is_primary: false },
      { name: "Rep Novo", cpf: "99900000434", role: "Procurador", email: null, phone: null, is_primary: true },
    ]);
    expect(payload.shareholders[0]).toMatchObject({ id: SH_ID, share_percentage: 40 });
    expect(payload.shareholders[1]).not.toHaveProperty("id");
  });

  it("servidor recusa dois principais, id que não é UUID e lista acima do limite", () => {
    const two = companyPeopleInput(ORG, { ...values, representatives: values.representatives.map((r) => ({ ...r, isPrimary: true })) });
    expect(replaceCompanyPeopleSchema.safeParse(two).success).toBe(false);
    expect(replaceCompanyPeopleSchema.safeParse({ clientId: ORG, representatives: [{ id: "rep_123", name: "X", isPrimary: true }], partners: [] }).success).toBe(false);
    const many = Array.from({ length: 51 }, (_, i) => ({ name: `S${i}` }));
    expect(replaceCompanyPeopleSchema.safeParse({ clientId: ORG, representatives: [], partners: many }).success).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* Erros                                                               */
/* ------------------------------------------------------------------ */

describe("erros das actions na UI", () => {
  it("erros de campo do servidor vão para os nomes do formulário", () => {
    expect(
      mapFieldErrors(
        { "patch.contact.email": ["E-mail inválido."], "patch.identityDocument.number": ["Campo obrigatório."], "patch.fullName": ["Informe."] },
        CLIENT_FIELD_MAP,
        "patch.",
      ),
    ).toEqual({ email: "E-mail inválido.", idNumber: "Campo obrigatório.", fullName: "Informe." });
  });

  it("falha de rede vira erro recuperável, sem detalhe técnico", async () => {
    const r = await callAction(() => Promise.reject(new TypeError("fetch failed at 10.0.0.1")));
    expect(r).toEqual({ ok: false, error: { code: "INTERNAL", message: NETWORK_ERROR_MESSAGE }, requestId: "" });
  });

  it("código de referência curto a partir do requestId", () => {
    expect(referenceCode("3f2a9c1d-0000-4000-8000-000000000000")).toBe("3F2A9C1D");
    expect(referenceCode("")).toBeUndefined();
  });
});

describe("CPF/CNPJ recusado: o motivo certo (QA 4.3, OBS-02)", () => {
  it("dígitos repetidos = inválido; tamanho errado = quantos dígitos faltam; servidor igual", async () => {
    const { taxIdProblem } = await import("@/lib/validation");
    const { zCpf, zCnpj } = await import("@/server/core/validation");
    expect(taxIdProblem("111.111.111-11", "cpf")).toBe("CPF inválido.");
    expect(taxIdProblem("123", "cpf")).toBe("CPF deve ter 11 dígitos.");
    expect(taxIdProblem("999.000.001-91", "cpf")).toBeNull();
    expect(taxIdProblem("11.111.111/1111-11", "cnpj")).toBe("CNPJ inválido.");
    const first = (r: { success: boolean; error?: { issues: { message: string }[] } }) => r.error?.issues[0]?.message;
    expect(first(zCpf().safeParse("111.111.111-11"))).toBe("CPF inválido.");
    expect(first(zCpf().safeParse("123"))).toBe("CPF deve ter 11 dígitos.");
    expect(first(zCnpj().safeParse("11111111111111"))).toBe("CNPJ inválido.");
  });
});
