import { describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { caseOptionDescription } from "@/features/cases/case-option";
import { CASE_SEARCH_CLIENT_LIMIT, matchingClientIds } from "./repository";

/** Consulta falsa: grava cada chamada e devolve as linhas dadas. */
function fakeDb(rows: { id: string }[]) {
  const calls: [string, ...unknown[]][] = [];
  const chain: Record<string, unknown> = {};
  for (const m of ["select", "is", "or", "ilike", "order"]) {
    chain[m] = (...args: unknown[]) => {
      calls.push([m, ...args]);
      return chain;
    };
  }
  chain.limit = (n: number) => {
    calls.push(["limit", n]);
    return Promise.resolve({ data: rows, error: null });
  };
  const db = {
    from: (table: string) => {
      calls.push(["from", table]);
      return chain;
    },
  } as unknown as SupabaseClient;
  return { db, calls };
}

describe("busca de casos pelo cliente", () => {
  it("nome: procura no diretório de clientes, sem diferenciar maiúscula, e devolve os ids", async () => {
    const { db, calls } = fakeDb([{ id: "c1" }, { id: "c2" }]);
    expect(await matchingClientIds(db, "  maria souza ")).toEqual(["c1", "c2"]);
    expect(calls).toContainEqual(["from", "client_directory"]);
    expect(calls).toContainEqual(["ilike", "display_name", "%maria souza%"]);
    expect(calls).toContainEqual(["limit", CASE_SEARCH_CLIENT_LIMIT]);
  });

  it("só números (CPF/CNPJ, com ou sem máscara): procura pelo começo do documento", async () => {
    const { db, calls } = fakeDb([{ id: "c1" }]);
    expect(await matchingClientIds(db, "123.456.789")).toEqual(["c1"]);
    expect(calls).toContainEqual(["or", "cpf.like.123456789%,cnpj.like.123456789%"]);
  });

  it("curinga do usuário não vira padrão", async () => {
    const { db, calls } = fakeDb([]);
    await matchingClientIds(db, "50%_a");
    expect(calls.some(([m]) => m === "ilike")).toBe(false); // tem dígito: não é nome
    const other = fakeDb([]);
    await matchingClientIds(other.db, "ana_%");
    expect(other.calls).toContainEqual(["ilike", "display_name", "%ana\\_\\%%"]);
  });

  it("texto vazio ou misto (letras e números): não consulta clientes", async () => {
    for (const q of ["", "   ", "processo 0001234", "ação 2024"]) {
      const { db, calls } = fakeDb([{ id: "x" }]);
      expect(await matchingClientIds(db, q)).toEqual([]);
      expect(calls).toEqual([]);
    }
  });
});

describe("linha de cada caso no seletor", () => {
  it("mostra cliente, tipo e quando foi aberto", () => {
    expect(caseOptionDescription({ clientName: "Maria Souza", caseTypeName: "Revisional bancária", createdAt: "2026-11-03T12:00:00Z" })).toBe(
      "Maria Souza · Revisional bancária · aberto em 03/11/2026",
    );
  });

  it("sem cliente visível ou sem tipo, não deixa buraco", () => {
    expect(caseOptionDescription({ clientName: "", caseTypeName: undefined, createdAt: "2026-11-03T12:00:00Z" })).toBe("Cliente não informado · aberto em 03/11/2026");
  });
});
