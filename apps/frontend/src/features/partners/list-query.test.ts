import { describe, expect, it } from "vitest";
import { listPartnersSchema } from "@/server/domain/organizations/schemas";
import { DEFAULT_PARTNER_QUERY, PARTNER_LIST_STATUSES, partnerQueryFromSearchParams, partnerQueryToInput } from "./list-query";

describe("página Parceiros: só quem aceitou o convite", () => {
  it("a consulta da página sempre tira os escritórios com convite pendente", () => {
    const input = partnerQueryToInput(DEFAULT_PARTNER_QUERY);
    expect(input.excludePending).toBe(true);
    expect(listPartnersSchema.parse(input).excludePending).toBe(true);
  });

  it("o filtro \"Pendentes\" saiu: situação pendente na URL é ignorada", () => {
    expect(PARTNER_LIST_STATUSES).not.toContain("PENDING_INVITE");
    expect(partnerQueryFromSearchParams({ situacao: "PENDING_INVITE" }).status).toBe("");
    expect(partnerQueryFromSearchParams({ situacao: "SUSPENDED" }).status).toBe("SUSPENDED");
  });

  it("quem chama sem a opção (diretório de nomes) continua recebendo todos", () => {
    expect(listPartnersSchema.parse({}).excludePending).toBeUndefined();
  });
});
