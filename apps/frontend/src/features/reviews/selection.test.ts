import { describe, expect, it } from "vitest";
import type { ReviewListItem } from "@/server/domain/reviews/dto";
import { allState, clearGroup, emptySelection, groupSelectable, groupState, selectAll, selectGroup, toggleItems } from "./selection";

const item = (id: string, run: string | undefined, over: Partial<ReviewListItem> = {}): ReviewListItem =>
  ({ id, agentRunId: run, legalCaseId: "caso", targetKind: "AGENT_PROPOSAL", proposalType: "CREATE_DEADLINE", requiresAdmin: false, dbStatus: "PENDING", subject: "Prazo", ...over }) as ReviewListItem;
const a1 = item("a1", "A"), a2 = item("a2", "A"), b1 = item("b1", "B");
const doc = item("doc", "A", { targetKind: "DOCUMENT_VERSION", proposalType: undefined });
const estrutural = item("adm", "B", { proposalType: "UPDATE_AGENT", requiresAdmin: true });
const A = { key: "run:A", proposals: 2, open: 3 }, B = { key: "run:B", proposals: 2, open: 2 };

describe("quadradinhos da fila de Revisões", () => {
  it("linha a linha: o grupo e o 'Selecionar tudo' passam por vazio, parte e todos", () => {
    let s = emptySelection("k");
    expect([groupState(s, A), allState(s)]).toEqual(["none", "none"]);
    s = toggleItems(s, [a1], true, false);
    expect([groupState(s, A), groupState(s, B), allState(s)]).toEqual(["some", "none", "some"]);
    s = toggleItems(s, [a2], true, false);
    expect(groupState(s, A)).toBe("all");
    s = toggleItems(s, [a1, a2], false, false);
    expect([s.items.size, groupState(s, A)]).toEqual([0, "none"]);
  });
  it("documento e proposta só de ADMIN nunca ficam marcados por quem não pode", () => {
    expect([...toggleItems(emptySelection("k"), [doc, estrutural, a1], true, false).items.keys()]).toEqual(["a1"]);
    expect([...toggleItems(emptySelection("k"), [doc, estrutural, a1], true, true).items.keys()]).toEqual(["adm", "a1"]);
  });
  it("selecionar tudo marca todos os grupos; desmarcar um vira parte; diz quantos ficaram de fora", () => {
    let s = selectAll("k", { total: 5, truncated: false, items: [a1, a2, doc, b1, estrutural] }, false);
    expect(s.all).toEqual({ selectable: 3, skipped: 2, total: 5, truncated: false });
    // B tem 2 propostas no cabeçalho, mas só 1 marcável para esta pessoa: conta como todos.
    expect([allState(s), groupState(s, A), groupState(s, B)]).toEqual(["all", "all", "all"]);
    s = toggleItems(s, [b1], false, false);
    expect([allState(s), groupState(s, A), groupState(s, B)]).toEqual(["some", "all", "none"]);
    expect(allState(toggleItems(s, [b1], true, false))).toBe("all");
  });
  it("marcar e desmarcar um grupo não mexe nos outros; grupo sem nada marcável fica apagado", () => {
    let s = selectGroup(toggleItems(emptySelection("k"), [b1], true, false), A.key, [a1, a2, doc], false);
    expect([s.items.size, groupState(s, A)]).toEqual([3, "all"]);
    s = clearGroup(s, A.key);
    expect([...s.items.keys()]).toEqual(["b1"]);
    expect(groupSelectable(s, { key: "run:C", proposals: 0, open: 2 })).toBe(false);
    expect(groupSelectable(s, { key: "run:C", proposals: 3, open: 0 })).toBe(false);
    expect(groupSelectable(s, { key: "run:C", proposals: 3, open: 3 })).toBe(true);
    expect(groupSelectable(selectGroup(s, "run:C", [item("x", "C", { requiresAdmin: true })], false), { key: "run:C", proposals: 1, open: 1 })).toBe(false);
  });
});
