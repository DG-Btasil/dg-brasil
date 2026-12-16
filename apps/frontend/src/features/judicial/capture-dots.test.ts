import { describe, expect, it } from "vitest";
import { djenMonitorDot } from "./capture-dots";

// São Paulo = UTC−3 (sem horário de verão). 16/11/2026 é segunda-feira; 14 e 15/11, sábado e domingo.
const SP = (local: string) => new Date(`${local}-03:00`);

describe("bolinha do DJEN por OAB (074), validade hoje em São Paulo", () => {
  const monday10 = SP("2026-11-16T10:00:00");

  it("pausada é cinza, mesmo conferida hoje", () => {
    expect(djenMonitorDot({ active: false, lastSuccessAt: SP("2026-11-16T09:00:00").toISOString(), now: monday10 })).toEqual({ tone: "neutral", label: "Pausada" });
  });

  it("busca concluída hoje é verde", () => {
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-16T09:00:00").toISOString(), now: monday10 })).toEqual({ tone: "success", label: "Conferida hoje" });
  });

  it("virada do dia é a de São Paulo, não a de UTC", () => {
    // 23:30 de segunda em SP já é terça em UTC: a busca das 06:00 de segunda ainda é de hoje.
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-16T06:00:00").toISOString(), now: SP("2026-11-16T23:30:00") }).tone).toBe("success");
    // 00:30 de terça em SP: a de segunda não vale mais, e ainda é cedo.
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-16T06:00:00").toISOString(), now: SP("2026-11-17T00:30:00") })).toEqual({ tone: "warning", label: "Ainda não conferida hoje" });
    // Domingo 23:00 em SP é segunda em UTC: não conta como segunda.
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-15T23:00:00").toISOString(), now: monday10 })).toEqual({ tone: "danger", label: "Sem conferência hoje" });
  });

  it("busca entre 00:00 e 05:00 não conta como conferida no dia, como no servidor (062)", () => {
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-16T04:59:00").toISOString(), now: monday10 }).tone).toBe("danger");
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-16T05:00:00").toISOString(), now: monday10 }).tone).toBe("success");
  });

  it("dia útil: antes das 08:00 é amarelo; a partir das 08:00 é vermelho", () => {
    expect(djenMonitorDot({ active: true, now: SP("2026-11-16T07:59:00") })).toEqual({ tone: "warning", label: "Ainda não conferida hoje" });
    expect(djenMonitorDot({ active: true, now: SP("2026-11-16T08:00:00") })).toEqual({ tone: "danger", label: "Sem conferência hoje" });
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-13T09:00:00").toISOString(), now: SP("2026-11-16T08:00:00") }).tone).toBe("danger");
  });

  it("fim de semana sem busca hoje é cinza; com busca hoje, verde", () => {
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-13T09:00:00").toISOString(), now: SP("2026-11-14T10:00:00") })).toEqual({ tone: "neutral", label: "Fim de semana" });
    expect(djenMonitorDot({ active: true, now: SP("2026-11-15T20:00:00") })).toEqual({ tone: "neutral", label: "Fim de semana" });
    expect(djenMonitorDot({ active: true, lastSuccessAt: SP("2026-11-14T06:00:00").toISOString(), now: SP("2026-11-14T10:00:00") }).tone).toBe("success");
  });

  it("DJEN desligado é cinza, a qualquer hora", () => {
    expect(djenMonitorDot({ active: true, now: monday10, djenEnabled: false })).toEqual({ tone: "neutral", label: "DJEN desligado" });
    expect(djenMonitorDot({ active: true, now: SP("2026-11-16T07:00:00"), djenEnabled: false }).tone).toBe("neutral");
  });

  it("dia útil em que o servidor não cobra a busca (feriado: capture.applies falso) é cinza; quando cobra, vermelho", () => {
    expect(djenMonitorDot({ active: true, now: monday10, djenEnabled: true, captureApplies: false })).toEqual({ tone: "neutral", label: "Dia sem expediente" });
    expect(djenMonitorDot({ active: true, now: monday10, djenEnabled: true, captureApplies: true }).tone).toBe("danger");
  });
});
