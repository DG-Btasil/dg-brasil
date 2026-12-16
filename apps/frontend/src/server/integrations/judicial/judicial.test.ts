import { describe, expect, it, vi } from "vitest";
import { createLogger } from "@/server/core/logger";
import { camel } from "@/server/domain/judicial/service";
import { DjenClient, DjenError, normalizeDjenItem, type DjenItem } from "./djen";
import { BACKFILL_CHUNK_DAYS, backfillWindows, runJudicialSync, type JudicialDbFunction, type JudicialSyncDeps } from "./sync";
import { addDays, fixCase, formatCnj, htmlToText, isValidCnj } from "./text";

vi.mock("server-only", () => ({}));

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
// CNJ válido do TJSP (8.26), como no teste do banco.
function cnj(seq: number, ano = "2025", j = "8", tr = "26", origem = "0100") {
  const n = String(seq).padStart(7, "0");
  const dv = 98n - (BigInt(n + ano + j + tr + origem + "00") % 97n);
  return n + String(dv).padStart(2, "0") + ano + j + tr + origem;
}
const noSleep = async () => undefined;

describe("texto e número do processo", () => {
  it("HTML do DJEN vira texto: tira head/style, troca <br> por quebra, decodifica entidades", () => {
    const html = `<html><head><style>p{color:red}</style><title>x</title></head><body><article><p>Intima&ccedil;&atilde;o da parte autora</p>
      <p>Prazo:&nbsp;15&nbsp;dias<br />art. 350 do CPC &#8212; &#x41;</p></article></body></html>`;
    expect(htmlToText(html)).toBe("Intimação da parte autora\n\nPrazo: 15 dias\nart. 350 do CPC — A");
    expect(htmlToText("Linha 1<br />Linha 2")).toBe("Linha 1\nLinha 2");
    expect(htmlToText("texto puro, sem marcação")).toBe("texto puro, sem marcação");
    expect(htmlToText(null)).toBe("");
  });
  it("entidades de espaço e invisíveis do DJEN não sobram no teor (&emsp;, &ensp;, &thinsp;, &zwnj;, &shy;, numéricas)", () => {
    expect(htmlToText("&emsp;&emsp;Vistos.&ensp;Intime-se&thinsp;a parte&zwnj; autora&#8195;em 15&nbsp;dias.&shy;")).toBe("Vistos. Intime-se a parte autora em 15 dias.");
    expect(htmlToText("<p>&emsp;Par&aacute;grafo 1</p><p>&emsp;&emsp;Par&aacute;grafo 2 &sup2; &frac12;</p>")).toBe("Parágrafo 1\nParágrafo 2 ² ½");
    expect(htmlToText("zero​largura e espaço largo")).toBe("zerolargura e espaço largo");
    // Entidade desconhecida fica como veio (não some texto).
    expect(htmlToText("R&D &naoexiste; fim")).toBe("R&D &naoexiste; fim");
  });
  it("caixa estragada do DJEN é corrigida; caixa normal fica", () => {
    expect(fixCase("AçãO PENAL")).toBe("Ação penal");
    expect(fixCase("PROCEDIMENTO DO JUIZADO ESPECIAL CÍVEL")).toBe("Procedimento do juizado especial cível");
    expect(fixCase("Intimação")).toBe("Intimação");
    expect(fixCase("  ")).toBeNull();
  });
  it("CNJ: dígito verificador e máscara", () => {
    const c = cnj(1);
    expect(isValidCnj(c)).toBe(true);
    expect(isValidCnj(c.slice(0, 7) + "00" + c.slice(9))).toBe(c.slice(7, 9) === "00");
    expect(formatCnj(c)).toMatch(/^\d{7}-\d{2}\.2025\.8\.26\.0100$/);
  });
  it("datas: soma de dias", () => {
    expect(addDays("2026-11-03", -5)).toBe("2026-10-29");
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
  });
});

const rawDjen = (over: Record<string, unknown> = {}) => ({
  id: 504112233, data_disponibilizacao: "2026-10-30", siglaTribunal: "TJSP", tipoComunicacao: "Intimação",
  nomeOrgao: "1ª Vara do Juizado Especial Cível", texto: "Manifeste-se a parte autora<br />no prazo de 15 dias.",
  numero_processo: cnj(1), numeroprocessocommascara: formatCnj(cnj(1)), link: "https://esaj.tjsp.jus.br/x",
  nomeClasse: "PROCEDIMENTO DO JUIZADO ESPECIAL CÍVEL", hash: "Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op", ativo: true, status: "P",
  motivo_cancelamento: null, data_cancelamento: null, ...over,
});

describe("DJEN", () => {
  it("normaliza o item; descarta item sem id, processo ou data", () => {
    const n = normalizeDjenItem(rawDjen())!;
    expect(n).toMatchObject({ external_id: "504112233", cnj: cnj(1), court: "TJSP", available_on: "2026-10-30", cancelled: false,
      content: "Manifeste-se a parte autora\nno prazo de 15 dias.", class_name: "Procedimento do juizado especial cível", hash: "Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op" });
    expect(normalizeDjenItem(rawDjen({ id: null }))).toBeNull();
    expect(normalizeDjenItem(rawDjen({ numero_processo: "123", numeroprocessocommascara: null }))).toBeNull();
    expect(normalizeDjenItem(rawDjen({ data_disponibilizacao: null }))).toBeNull();
    expect(normalizeDjenItem(rawDjen({ link: "javascript:alert(1)" }))!.link).toBeNull();
  });
  it("guarda o tipo do ato (tipoDocumento: Sentença, Decisão, Despacho…), 087", () => {
    expect(normalizeDjenItem(rawDjen({ tipoDocumento: "Sentença" }))!.document_type).toBe("Sentença");
    expect(normalizeDjenItem(rawDjen({ tipoDocumento: "SENTENÇA" }))!.document_type).toBe("Sentença");
    expect(normalizeDjenItem(rawDjen())!.document_type).toBeNull();
  });
  it("comunicação cancelada pelo tribunal é marcada com o motivo", () => {
    const n = normalizeDjenItem(rawDjen({ ativo: false, data_cancelamento: "2026-10-31", motivo_cancelamento: "Publicada por engano" }))!;
    expect([n.cancelled, n.cancel_reason]).toEqual([true, "Publicada por engano"]);
  });
  it("pagina de 100 em 100 até vir menos; sem repetir; manda OAB, UF e período", async () => {
    const page1 = Array.from({ length: 100 }, (_, i) => rawDjen({ id: 1000 + i }));
    const page2 = [rawDjen({ id: 1099 }), rawDjen({ id: 2000 })];
    const urls: string[] = [];
    const f = vi.fn(async (url: string | URL | Request) => {
      urls.push(String(url));
      return json({ status: "success", count: 100, items: urls.length === 1 ? page1 : page2 });
    });
    const items = await new DjenClient({ fetch: f as unknown as typeof fetch, sleep: noSleep }).byOab("225006", "rj", "2026-10-29", "2026-11-03");
    expect(items).toHaveLength(101);
    const u = new URL(urls[0]);
    expect(Object.fromEntries(u.searchParams)).toEqual({ numeroOab: "225006", ufOab: "RJ", dataDisponibilizacaoInicio: "2026-10-29",
      dataDisponibilizacaoFim: "2026-11-03", pagina: "1", itensPorPagina: "100" });
    expect(new URL(urls[1]).searchParams.get("pagina")).toBe("2");
  });
  it("429 vira erro de limite; HTTP 500 e resposta sem lista são erro", async () => {
    const c = (r: Response) => new DjenClient({ fetch: (async () => r) as unknown as typeof fetch, sleep: noSleep });
    await expect(c(new Response("", { status: 429 })).byOab("1", "SP", "2026-11-01", "2026-11-03")).rejects.toMatchObject({ rateLimited: true });
    await expect(c(new Response("", { status: 500 })).byOab("1", "SP", "2026-11-01", "2026-11-03")).rejects.toThrow(/HTTP 500/);
    await expect(c(json({ status: "success" })).byOab("1", "SP", "2026-11-01", "2026-11-03")).rejects.toThrow(/sem a lista/);
  });
  it("padrão: 3 s entre requisições (o DJEN aceita 20 por minuto)", async () => {
    const sleeps: number[] = [];
    const c = new DjenClient({ fetch: (async () => json({ items: [] })) as unknown as typeof fetch, sleep: async (ms) => void sleeps.push(ms) });
    await c.byOab("1", "SP", "2026-11-01", "2026-11-03");
    await c.byOab("2", "SP", "2026-11-01", "2026-11-03");
    expect(sleeps[0]).toBeGreaterThan(2500);
  });
  it("OAB com muitas páginas: não pede a próxima se ela não couber no tempo da rodada", async () => {
    const full = Array.from({ length: 100 }, (_, i) => rawDjen({ id: 5000 + i }));
    const f = vi.fn(async () => json({ items: full }));
    const c = new DjenClient({ fetch: f as unknown as typeof fetch, sleep: noSleep });
    await expect(c.byOab("1", "SP", "2026-11-01", "2026-11-03", Date.now() + 10_000)).rejects.toThrow(/não coube numa rodada/);
    expect(f).toHaveBeenCalledTimes(1);
  });
  it("respeita o intervalo mínimo entre requisições", async () => {
    const sleeps: number[] = [];
    const f = (async () => json({ items: [] })) as unknown as typeof fetch;
    const c = new DjenClient({ fetch: f, sleep: async (ms) => void sleeps.push(ms), minIntervalMs: 1500 });
    await c.byOab("1", "SP", "2026-11-01", "2026-11-03");
    await c.byOab("2", "SP", "2026-11-01", "2026-11-03");
    expect(sleeps.length).toBe(1);
    expect(sleeps[0]).toBeGreaterThan(1000);
  });
});

describe("rodada", () => {
  function deps(over: Partial<JudicialSyncDeps> = {}, begin: Record<string, unknown> = {}) {
    const calls: { fn: JudicialDbFunction; args: unknown[] }[] = [];
    const d: JudicialSyncDeps = {
      log: createLogger({ test: "judicial" }),
      db: (async (fn: JudicialDbFunction, args: unknown[]) => {
        calls.push({ fn, args });
        if (fn === "judicial_sync_begin") return { busy: false, run_id: "run-1", djen_enabled: true, lookback_days: 5, today: "2026-11-03",
          oabs: [{ oab_number: "225006", oab_state: "RJ" }, { oab_number: "548089", oab_state: "SP" }], ...begin };
        if (fn === "judicial_ingest_djen") return { ok: true, found: 2, new: 1, duplicates: 1, unmatched: 0 };
        return null;
      }) as JudicialSyncDeps["db"],
      djen: { byOab: async () => [] as DjenItem[] },
      ...over,
    };
    return { d, calls };
  }

  it("DJEN na janela de 5 dias, fecha COMPLETED com as contagens", async () => {
    const byOab = vi.fn(async () => [] as DjenItem[]);
    const { d, calls } = deps({ djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    expect(r.busy).toBe(false);
    if (r.busy || r.idle) return;
    expect(byOab.mock.calls).toEqual([["225006", "RJ", "2026-10-29", "2026-11-03", undefined], ["548089", "SP", "2026-10-29", "2026-11-03", undefined]]);
    expect([r.status, r.stats.oabsChecked, r.stats.publicationsNew]).toEqual(["COMPLETED", 2, 2]);
    expect(calls[0].args).toEqual(["CRON", null]);
    const fin = calls.find((c) => c.fn === "judicial_sync_finish")!;
    expect(fin.args.slice(0, 2)).toEqual(["run-1", "COMPLETED"]);
  });
  it("limite do DJEN: registra a falha, para a rodada e deixa as outras OABs para o próximo lote; PARTIAL", async () => {
    const byOab = vi.fn(async () => {
      throw new DjenError("DJEN: limite", true);
    });
    const { d, calls } = deps({ djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(byOab).toHaveBeenCalledTimes(1);
    expect([r.status, r.stats.djenErrors, r.stats.oabsLeftForNextRun]).toEqual(["PARTIAL", 1, 1]);
    expect(calls.find((c) => c.fn === "judicial_ingest_djen")!.args.slice(5, 7)).toEqual([false, "DJEN: limite"]);
  });
  it("tempo esgotado: não começa trabalho novo, mas fecha a rodada", async () => {
    let t = 0;
    const { d, calls } = deps({ now: () => (t += 1000), deadline: 1500 });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(r.stats.oabsLeftForNextRun).toBeGreaterThan(0);
    expect(calls.at(-1)!.fn).toBe("judicial_sync_finish");
  });
  it("DJEN só começa uma OAB se couber no tempo da rodada; as outras ficam para o próximo lote", async () => {
    const byOab = vi.fn(async () => [] as DjenItem[]);
    const { d } = deps({ djen: { byOab }, now: () => 30_000, deadline: 40_000, djenCallBudgetMs: 12_000 });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(byOab).not.toHaveBeenCalled();
    expect([r.status, r.stats.oabsLeftForNextRun]).toEqual(["COMPLETED", 2]);
  });
  it("OAB que não coube no fim da rodada fica para o próximo lote sem falha; a primeira da rodada, com falha", async () => {
    const byOab = vi.fn(async (n: string) => {
      if (n === "548089" || n === "1") throw new DjenError("não coube", false, true);
      return [] as DjenItem[];
    });
    const { d, calls } = deps({ djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect([r.status, r.stats.oabsChecked, r.stats.oabsLeftForNextRun, r.stats.djenErrors]).toEqual(["COMPLETED", 1, 1, 0]);
    expect(calls.filter((c) => c.fn === "judicial_ingest_djen").map((c) => c.args[5])).toEqual([true]);
    const big = deps({ djen: { byOab } }, { oabs: [{ oab_number: "1", oab_state: "SP" }] });
    const r2 = await runJudicialSync(big.d, { trigger: "CRON" });
    if (r2.busy || r2.idle) throw new Error("busy");
    expect([r2.status, r2.stats.djenErrors]).toEqual(["PARTIAL", 1]);
  });
  it("busca pedida na tela: passa quem pediu", async () => {
    const { d, calls } = deps();
    await runJudicialSync(d, { trigger: "MANUAL", requestedBy: "u1" });
    expect(calls[0].args).toEqual(["MANUAL", "u1"]);
  });
  it("nada a ler: ociosa, sem abrir rodada", async () => {
    const { d, calls } = deps({}, { idle: true, run_id: undefined });
    expect(await runJudicialSync(d, { trigger: "CRON" })).toEqual({ busy: false, idle: true });
    expect(calls).toHaveLength(1);
  });
  it("outra rodada em andamento: busy, sem fechar nada", async () => {
    const { d, calls } = deps({}, { busy: true, run_id: undefined });
    expect(await runJudicialSync(d, { trigger: "CRON" })).toEqual({ busy: true });
    expect(calls.map((c) => c.fn)).toEqual(["judicial_sync_begin"]);
  });
});

describe("dias antigos por ler (062)", () => {
  const ingests = (calls: { fn: JudicialDbFunction; args: unknown[] }[]) =>
    calls.filter((c) => c.fn === "judicial_ingest_djen").map((c) => [c.args[1], c.args[3], c.args[4], c.args[5]]);
  function deps(oabs: unknown[], over: Partial<JudicialSyncDeps> = {}) {
    const calls: { fn: JudicialDbFunction; args: unknown[] }[] = [];
    const d: JudicialSyncDeps = {
      log: createLogger({ test: "judicial" }),
      db: (async (fn: JudicialDbFunction, args: unknown[]) => {
        calls.push({ fn, args });
        if (fn === "judicial_sync_begin") return { busy: false, run_id: "run-1", djen_enabled: true, lookback_days: 5, today: "2026-11-13", oabs };
        if (fn === "judicial_ingest_djen") return { ok: true, found: 1, new: 1, duplicates: 0, unmatched: 0 };
        return null;
      }) as JudicialSyncDeps["db"],
      djen: { byOab: async () => [] as DjenItem[] },
      ...over,
    };
    return { d, calls };
  }

  it("pedaços de até 7 dias, do mais antigo para o mais novo, até a véspera da janela normal; nunca mais de 31 dias para trás", () => {
    expect(backfillWindows("2026-10-14", "2026-11-08")).toEqual([
      ["2026-10-14", "2026-10-20"], ["2026-10-21", "2026-10-27"], ["2026-10-28", "2026-11-03"], ["2026-11-04", "2026-11-07"]]);
    expect(backfillWindows("2026-11-07", "2026-11-08")).toEqual([["2026-11-07", "2026-11-07"]]);
    expect(backfillWindows("2026-11-08", "2026-11-08")).toEqual([]);
    expect(backfillWindows("2026-01-01", "2026-11-08")[0][0]).toBe("2026-10-08");
    expect(BACKFILL_CHUNK_DAYS).toBeLessThanOrEqual(7);
  });
  it("primeiro a janela normal de TODAS as OABs, depois os dias antigos de quem precisa (captura parada, OAB nova)", async () => {
    const byOab = vi.fn(async () => [] as DjenItem[]);
    const { d, calls } = deps([{ oab_number: "1", oab_state: "RJ", essential: true, from: "2026-10-30" }, { oab_number: "2", oab_state: "SP", essential: true }], { djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(ingests(calls)).toEqual([
      ["1", "2026-11-08", "2026-11-13", true], ["2", "2026-11-08", "2026-11-13", true],
      ["1", "2026-10-30", "2026-11-05", true], ["1", "2026-11-06", "2026-11-07", true]]);
    expect([r.status, r.stats.oabs, r.stats.oabsChecked, r.stats.djenBackfillWindows, r.stats.djenBackfillLeftForNextRun, r.stats.publicationsNew]).toEqual(["COMPLETED", 2, 2, 2, 0, 4]);
  });
  it("OAB já conferida hoje (essential: false): só os dias antigos, sem repetir a janela normal", async () => {
    const { d, calls } = deps([{ oab_number: "1", oab_state: "RJ", essential: false, from: "2026-11-05" }]);
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(ingests(calls)).toEqual([["1", "2026-11-05", "2026-11-07", true]]);
    expect([r.stats.oabs, r.stats.oabsChecked, r.stats.djenBackfillWindows]).toEqual([0, 0, 1]);
  });
  it("janela normal falhou: os dias antigos dessa OAB ficam para o próximo lote", async () => {
    const byOab = vi.fn(async () => {
      throw new DjenError("DJEN respondeu HTTP 503");
    });
    const { d, calls } = deps([{ oab_number: "1", oab_state: "RJ", essential: true, from: "2026-10-30" }], { djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(byOab).toHaveBeenCalledTimes(1);
    expect(ingests(calls)).toEqual([["1", "2026-11-08", "2026-11-13", false]]);
    expect([r.status, r.stats.djenErrors, r.stats.djenBackfillWindows, r.stats.djenBackfillLeftForNextRun]).toEqual(["PARTIAL", 1, 0, 1]);
  });
  it("faltou tempo no meio dos dias antigos: o que foi lido fica gravado, o resto vai para o próximo lote, sem falha", async () => {
    let n = 0;
    const byOab = vi.fn(async () => {
      if (++n === 3) throw new DjenError("não coube", false, true);
      return [] as DjenItem[];
    });
    const { d, calls } = deps([{ oab_number: "1", oab_state: "RJ", essential: true, from: "2026-10-20" }, { oab_number: "2", oab_state: "SP", essential: false, from: "2026-11-01" }], { djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "CRON" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(ingests(calls)).toEqual([["1", "2026-11-08", "2026-11-13", true], ["1", "2026-10-20", "2026-10-26", true]]);
    expect([r.status, r.stats.djenErrors, r.stats.djenBackfillWindows, r.stats.djenBackfillLeftForNextRun]).toEqual(["COMPLETED", 0, 1, 2]);
  });
  it("falha num pedaço antigo: registra a falha daquele período e não insiste na OAB nesta rodada; a janela normal continua valendo", async () => {
    const byOab = vi.fn(async (_n: string, _uf: string, from: string) => {
      if (from === "2026-10-30") throw new DjenError("DJEN respondeu HTTP 500");
      return [] as DjenItem[];
    });
    const { d, calls } = deps([{ oab_number: "1", oab_state: "RJ", essential: true, from: "2026-10-30" }], { djen: { byOab } });
    const r = await runJudicialSync(d, { trigger: "MANUAL", requestedBy: "u1" });
    if (r.busy || r.idle) throw new Error("busy");
    expect(ingests(calls)).toEqual([["1", "2026-11-08", "2026-11-13", true], ["1", "2026-10-30", "2026-11-05", false]]);
    expect([r.status, r.stats.oabsChecked, r.stats.djenErrors, r.stats.djenBackfillLeftForNextRun]).toEqual(["PARTIAL", 1, 1, 1]);
    expect(r.errors[0]).toMatch(/dias antigos, 2026-10-30 a 2026-11-05/);
  });
});

describe("DTO", () => {
  it("snake_case → camelCase, null some", () => {
    expect(camel({ last_ok_at: null, found_by: ["1"], a_b: { c_d: 1 } })).toEqual({ foundBy: ["1"], aB: { cD: 1 } });
  });
});
