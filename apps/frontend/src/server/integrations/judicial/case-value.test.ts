import { describe, expect, it } from "vitest";
import type { Logger } from "@/server/core/logger";
import { caseValueFromText, checkOneCaseValue, latestCaseValue, runCaseValueChecks, type CaseValueCheckDeps, type CaseValueTarget, type PetitionResult } from "./case-value";
import { DjenError, type DjenItem } from "./djen";

const item = (available_on: string, content: string, extra: Partial<DjenItem> = {}): DjenItem => ({
  external_id: available_on, cnj: "08215065120248190002", court: "TJRJ", organ: null, communication_type: null, document_type: null, class_name: null,
  available_on, content, link: null, hash: null, cancelled: false, cancel_reason: null, ...extra,
});
const log = { info: () => {}, warn: () => {}, error: () => {} } as unknown as Logger;
const target = (over: Partial<CaseValueTarget> = {}): CaseValueTarget => ({ legal_process_id: "p1", cnj: "08215065120248190002", drive_folder_id: "pasta1", siblings: 1, ...over });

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

describe("conferência: DJEN, depois a petição inicial no Drive (084/085)", () => {
  function deps(opts: {
    djen?: CaseValueCheckDeps["djen"]["byProcess"];
    petition?: (t: CaseValueTarget) => Promise<PetitionResult>;
    queue?: CaseValueTarget[][];
  }) {
    const calls: [string, unknown[]][] = [];
    const d: CaseValueCheckDeps = {
      db: async <T,>(fn: string, args: unknown[]) => {
        calls.push([fn, args]);
        if (fn === "case_value_check_due") return (opts.queue?.shift() ?? []) as T;
        const found = args[1] as { source?: string } | null;
        return { result: args[2] ? "PENDING" : found ? "CONFIRMED" : "NOT_FOUND", source: found?.source } as T;
      },
      djen: { byProcess: opts.djen ?? (async () => []) },
      petition: opts.petition,
      log,
    };
    return { d, calls };
  }
  const drive = (amount: number): PetitionResult => ({ found: { source: "DRIVE", amount, excerpt: `Dá-se à causa o valor de R$ ${amount}`, file_name: "INICIAL.pdf" } });

  it("o DJEN traz o valor: grava e nem abre o Drive", async () => {
    let opened = false;
    const { d, calls } = deps({ djen: async () => [item("2025-04-04", "Valor da causa: R$ 7.969,17")], petition: async () => ((opened = true), drive(1)) });
    expect(await checkOneCaseValue(d, target())).toMatchObject({ result: "CONFIRMED", source: "DJEN" });
    expect(calls[0]).toEqual(["case_value_check_apply", ["p1", { source: "DJEN", amount: 7969.17, excerpt: "Valor da causa: R$ 7.969,17", available_on: "2025-04-04" }, null, null]]);
    expect(opened).toBe(false);
  });

  it("o DJEN não informa: lê a petição inicial no Drive", async () => {
    const { d, calls } = deps({ djen: async () => [item("2026-11-27", "Sem valor.")], petition: async () => drive(15000) });
    expect(await checkOneCaseValue(d, target())).toMatchObject({ result: "CONFIRMED", source: "DRIVE" });
    expect(calls[0][1][1]).toMatchObject({ source: "DRIVE", amount: 15000, file_name: "INICIAL.pdf" });
  });

  it("sem CNJ: vai direto ao Drive", async () => {
    let asked = false;
    const { d } = deps({ djen: async () => ((asked = true), []), petition: async () => drive(3000) });
    expect((await checkOneCaseValue(d, target({ cnj: null }))).source).toBe("DRIVE");
    expect(asked).toBe(false);
  });

  it("nada encontrado: grava o que foi procurado (vira agente ou \"não foi possível conferir\" no banco)", async () => {
    const { d, calls } = deps({ petition: async () => ({ found: null, note: "não há petição inicial (PDF, Word ou Google Docs) na pasta do cliente no Drive" }) });
    expect((await checkOneCaseValue(d, target())).result).toBe("NOT_FOUND");
    expect(calls[0][1]).toEqual(["p1", null, null, "O DJEN não informa o valor; no Drive, não há petição inicial (PDF, Word ou Google Docs) na pasta do cliente no Drive."]);
    const semPasta = deps({});
    await checkOneCaseValue(semPasta.d, target({ drive_folder_id: null }));
    expect(semPasta.calls[0][1][3]).toBe("O DJEN não informa o valor; o cliente não tem pasta ligada no Google Drive.");
    const semDrive = deps({});
    await checkOneCaseValue(semDrive.d, target());
    expect(semDrive.calls[0][1][3]).toBe("O DJEN não informa o valor; o Google Drive não está configurado no servidor.");
  });

  it("o DJEN falhou e o Drive não achou: fica na fila (falha passageira); o Drive achou: vale o Drive", async () => {
    const falha = async () => {
      throw new DjenError("DJEN respondeu HTTP 503");
    };
    const a = deps({ djen: falha, petition: async () => ({ found: null, note: "sem petição" }) });
    expect((await checkOneCaseValue(a.d, target())).result).toBe("PENDING");
    expect(a.calls[0][1]).toEqual(["p1", null, "DJEN respondeu HTTP 503", null]);
    const b = deps({ djen: falha, petition: async () => drive(9000) });
    expect((await checkOneCaseValue(b.d, target())).source).toBe("DRIVE");
  });

  it("o Drive caiu (5xx): fica na fila; sem acesso à pasta (403): não foi possível ler", async () => {
    const caiu = deps({ petition: async () => {
      throw Object.assign(new Error("x"), { status: 503 });
    } });
    expect((await checkOneCaseValue(caiu.d, target())).result).toBe("PENDING");
    const negado = deps({ petition: async () => {
      throw Object.assign(new Error("x"), { status: 403 });
    } });
    await checkOneCaseValue(negado.d, target());
    expect(negado.calls[0][1][3]).toBe("O DJEN não informa o valor; não foi possível ler a pasta do cliente no Drive.");
  });

  it("rodada: esvazia a fila, para depois de 3 falhas passageiras e não começa perto do prazo", async () => {
    const ok = deps({ djen: async () => [item("2025-04-04", "Valor da causa: R$ 1.000,00")], queue: [[target({ legal_process_id: "a" }), target({ legal_process_id: "b" })]] });
    expect(await runCaseValueChecks(ok.d)).toEqual({ checked: 2, failures: 0, byResult: { CONFIRMED: 2 } });
    const many = Array.from({ length: 5 }, (_, i) => target({ legal_process_id: `p${i}`, drive_folder_id: null }));
    const fora = deps({ djen: async () => {
      throw new DjenError("DJEN não respondeu (tempo esgotado)");
    }, queue: [many, many] });
    const r = await runCaseValueChecks(fora.d);
    expect([r.checked, r.failures]).toEqual([0, 3]);
    const tarde = deps({ queue: [[target()]] });
    tarde.d.deadline = 5_000;
    tarde.d.now = () => 0;
    expect(await runCaseValueChecks(tarde.d)).toEqual({ checked: 0, failures: 0, byResult: {} });
  });
});
