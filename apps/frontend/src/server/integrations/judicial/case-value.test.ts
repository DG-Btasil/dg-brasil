import { describe, expect, it } from "vitest";
import type { Logger } from "@/server/core/logger";
import { caseValueFromText, checkOneCaseValue, latestCaseValue, runCaseValueChecks, type CaseValueCheckDeps } from "./case-value";
import { DjenError, type DjenItem } from "./djen";

const item = (available_on: string, content: string, extra: Partial<DjenItem> = {}): DjenItem => ({
  external_id: available_on, cnj: "08215065120248190002", court: "TJRJ", organ: null, communication_type: null, class_name: null,
  available_on, content, link: null, hash: null, cancelled: false, cancel_reason: null, ...extra,
});
const log = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;

describe("valor da causa no texto do DJEN (a mesma regra do banco, 083)", () => {
  it("lê os formatos que aparecem nas publicações", () => {
    expect(caseValueFromText("PROCESSO 123 Valor da causa: R$ 7.969,17 Assunto")).toEqual({ amount: 7969.17, excerpt: "Valor da causa: R$ 7.969,17" });
    expect(caseValueFromText("VALOR DA CAUSA:  R$ 1.234.567,89")?.amount).toBe(1234567.89);
    expect(caseValueFromText("Valor atribuído à causa: R$ 15.000,00")?.amount).toBe(15000);
    expect(caseValueFromText("honorários de 10% sobre o valor da causa, de R$ 6.540,10, atualizado")?.amount).toBe(6540.1);
    expect(caseValueFromText("Valor da Causa - 50000,00")?.amount).toBe(50000);
  });

  it("recusa o que não é o valor da causa", () => {
    for (const t of ["valor da causa de 10,00% sobre a condenação", "retifique o valor da causa para R$ 20.000,00", "emende o valor da causa em 15 dias", "Valor da causa: R$ 0,00", "", null]) {
      expect(caseValueFromText(t)).toBeNull();
    }
  });

  it("vale a comunicação mais recente, não cancelada, que traz o valor", () => {
    const found = latestCaseValue([
      item("2024-05-01", "Valor da causa: R$ 1.000,00"),
      item("2026-11-27", "Intimação sem valor."),
      item("2025-04-04", "Valor da causa: R$ 7.969,17"),
      item("2026-01-10", "Valor da causa: R$ 9.999,00", { cancelled: true }),
    ]);
    expect(found).toEqual({ amount: 7969.17, excerpt: "Valor da causa: R$ 7.969,17", available_on: "2025-04-04" });
    expect(latestCaseValue([item("2026-11-27", "Sem valor.")])).toBeNull();
  });
});

describe("conferência pelo DJEN (084)", () => {
  function deps(byProcess: CaseValueCheckDeps["djen"]["byProcess"], queue: { legal_process_id: string; cnj: string }[][] = []) {
    const calls: [string, unknown[]][] = [];
    const d: CaseValueCheckDeps = {
      db: async <T,>(fn: string, args: unknown[]) => {
        calls.push([fn, args]);
        if (fn === "case_value_check_due") return (queue.shift() ?? []) as T;
        return { result: args[2] ? "PENDING" : args[1] ? "CONFIRMED" : "AGENT" } as T;
      },
      djen: { byProcess },
      log,
    };
    return { d, calls };
  }

  it("um processo: grava o valor mais recente; sem valor, manda null (o banco decide agente ou não encontrado)", async () => {
    const { d, calls } = deps(async () => [item("2025-04-04", "Valor da causa: R$ 7.969,17")]);
    expect((await checkOneCaseValue(d, "p1", "08215065120248190002")).result).toBe("CONFIRMED");
    expect(calls[0]).toEqual(["case_value_check_djen", ["p1", { amount: 7969.17, excerpt: "Valor da causa: R$ 7.969,17", available_on: "2025-04-04" }, null]]);
    const vazio = deps(async () => [item("2026-11-27", "Sem valor.")]);
    expect((await checkOneCaseValue(vazio.d, "p2", "x")).result).toBe("AGENT");
    expect(vazio.calls[0][1]).toEqual(["p2", null, null]);
  });

  it("DJEN falhou: o processo continua na fila, com o motivo", async () => {
    const { d, calls } = deps(async () => {
      throw new DjenError("DJEN respondeu HTTP 503");
    });
    expect((await checkOneCaseValue(d, "p1", "x")).result).toBe("PENDING");
    expect(calls[0]).toEqual(["case_value_check_djen", ["p1", null, "DJEN respondeu HTTP 503"]]);
  });

  it("rodada: esvazia a fila e para depois de 3 falhas do DJEN", async () => {
    const ok = deps(async () => [item("2025-04-04", "Valor da causa: R$ 1.000,00")], [[{ legal_process_id: "a", cnj: "1" }, { legal_process_id: "b", cnj: "2" }]]);
    expect(await runCaseValueChecks(ok.d)).toEqual({ checked: 2, failures: 0, byResult: { CONFIRMED: 2 } });
    const many = Array.from({ length: 5 }, (_, i) => ({ legal_process_id: `p${i}`, cnj: String(i) }));
    const fora = deps(async () => {
      throw new DjenError("DJEN não respondeu (tempo esgotado)");
    }, [many, many]);
    const r = await runCaseValueChecks(fora.d);
    expect([r.checked, r.failures]).toEqual([0, 3]);
  });

  it("rodada: não começa consulta perto do prazo", async () => {
    const { d } = deps(async () => [], [[{ legal_process_id: "a", cnj: "1" }]]);
    d.deadline = 5_000;
    d.now = () => 0;
    expect(await runCaseValueChecks(d)).toEqual({ checked: 0, failures: 0, byResult: {} });
  });
});
