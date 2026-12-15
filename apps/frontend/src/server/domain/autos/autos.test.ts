import { constants, createDecipheriv, generateKeyPairSync, privateDecrypt } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { encryptCredential } from "@/features/autos/encrypt";
import type { AppSession } from "@/lib/auth/types";
import { createServiceContext } from "@/server/core/context";
import { overviewFromRow, processAutosFromRow, type AutosOverviewRow } from "./mappers";
import { saveAutosSettingsSchema, sendAutosCredentialSchema } from "./schemas";
import { requestProcessAutos, saveAutosSettings, sendAutosCredential } from "./service";

vi.mock("server-only", () => ({}));

const ID = "11111111-2222-4333-8444-555555555555";
const row = (state: unknown): AutosOverviewRow => ({
  can_manage: true,
  settings: { enabled: true, legalmail_enabled: true, legalmail_limit: "5.00", legalmail_certificate_id: null },
  mni_courts: 1,
  legalmail_ready: true,
  counts: { queued: 1, failed: 2, done_30_days: 3 },
  connections: [{ executor_id: ID, name: "PC", online: true, reported_at: "2026-12-15T10:00:00Z", public_key: "P", state, pending: ["LEGALMAIL"] }],
  recent: [{ process_id: ID, cnj: null, status: "DONE", mode: "MNI", source: "MNI (TJRJ eproc)", pieces: 3, pages: 9, cost: "0.00", error: null, updated_at: "2026-12-15T10:00:00Z" }],
});

describe("situação dos autos", () => {
  it("o estado vem do conector: campo estranho não derruba a tela nem vira alvo de senha", () => {
    const dto = overviewFromRow(row({
      mni: [{ id: "TJRJ:eproc", court: "TJRJ", system: "eproc", state: "OK" }, { id: "TJRJ:pje", state: "???" }, { id: "<script>", state: "OK" }, null],
      legalmail: { state: "OK", balance: 42.5, certificates: [{ id: 7, name: "A", expires: "2027-01-01" }, { id: "x" }] },
    }));
    expect(dto.connections[0].courts.map((c) => [c.id, c.state])).toEqual([["TJRJ:eproc", "OK"], ["TJRJ:pje", "SEM_SENHA"]]);
    expect(dto.connections[0].legalmail).toEqual({ state: "OK", balance: 42.5, certificates: [{ id: 7, name: "A", expires: "2027-01-01" }] });
    expect(dto.settings.legalmailLimit).toBe(5);
    expect(dto.recent[0]).toMatchObject({ cost: 0, pages: 9, cnj: undefined });
    for (const bad of [null, "x", [], {}]) expect(overviewFromRow(row(bad)).connections[0].courts).toEqual([]);
  });
  it("processo sem busca nenhuma", () => {
    expect(processAutosFromRow({ can_request: true, available: false, status: null, mode: null, source: null, fetched_at: null, pieces: null, pages: null, cost: null, error: null, waiting_tasks: 0 }))
      .toMatchObject({ canRequest: true, available: false, status: undefined, cost: undefined, waitingTasks: 0 });
  });
});

describe("senha do tribunal", () => {
  it("sai do navegador cifrada, só para o computador e o tribunal escolhidos", async () => {
    const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 3072 });
    const spki = publicKey.export({ type: "spki", format: "der" }).toString("base64");
    const cipher = await encryptCredential(spki, "MNI:TJRJ:eproc", { usuario: "RJ123", senha: "SENHA-ç" });
    expect(Buffer.from(cipher, "base64").toString("latin1")).not.toContain("SENHA");
    // O mesmo que apps/executor/src/autos/cifra.ts faz para abrir.
    const b = Buffer.from(cipher, "base64");
    const open = (target: string) => {
      const aes = privateDecrypt({ key: privateKey, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: "sha256" }, b.subarray(0, 384));
      const d = createDecipheriv("aes-256-gcm", aes, b.subarray(384, 396), { authTagLength: 16 });
      d.setAAD(Buffer.from(target));
      d.setAuthTag(b.subarray(-16));
      return JSON.parse(Buffer.concat([d.update(b.subarray(396, -16)), d.final()]).toString("utf8"));
    };
    expect(open("MNI:TJRJ:eproc")).toEqual({ usuario: "RJ123", senha: "SENHA-ç" });
    expect(() => open("MNI:TJSP:eproc")).toThrow();
    expect(sendAutosCredentialSchema.safeParse({ executorId: ID, target: "MNI:TJRJ:eproc", ciphertext: cipher }).success).toBe(true);
  });
  it("senha aberta, alvo inventado ou campo a mais não passam", () => {
    const ok = { executorId: ID, target: "LEGALMAIL", ciphertext: "A".repeat(600) };
    expect(sendAutosCredentialSchema.safeParse(ok).success).toBe(true);
    for (const bad of [{ ...ok, ciphertext: "minhaSenha123" }, { ...ok, target: "MNI:http://x" }, { ...ok, senha: "x" }]) expect(sendAutosCredentialSchema.safeParse(bad).success).toBe(false);
    expect(saveAutosSettingsSchema.safeParse({ legalmailLimit: 0 }).success).toBe(false);
  });
});

describe("quem pode", () => {
  const ctx = (role: AppSession["role"], surface: AppSession["surface"] = "INTERNAL") => {
    const rpc = vi.fn(async () => ({ data: null, error: null }));
    return { rpc, ctx: createServiceContext({ db: { rpc } as never, session: { userId: ID, role, surface } as AppSession, requestId: ID }) };
  };
  it("só ADMIN configura e cadastra senha; parceiro não pede autos; nada chega ao banco", async () => {
    for (const role of ["LAWYER", "ASSISTANT"] as const) {
      const { rpc, ctx: c } = ctx(role);
      await expect(saveAutosSettings(c, { enabled: false })).rejects.toMatchObject({ code: "FORBIDDEN" });
      await expect(sendAutosCredential(c, { executorId: ID, target: "LEGALMAIL", ciphertext: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
      expect(rpc).not.toHaveBeenCalled();
    }
    const p = ctx("PARTNER_ADMIN", "PARTNER");
    await expect(requestProcessAutos(p.ctx, { processId: ID })).rejects.toBeTruthy();
    expect(p.rpc).not.toHaveBeenCalled();
  });
  it("ADMIN manda ao banco só o que mudou", async () => {
    const a = ctx("ADMIN");
    await saveAutosSettings(a.ctx, { legalmailCertificateId: null });
    expect(a.rpc).toHaveBeenCalledWith("save_autos_settings", { p_settings: { legalmail_certificate_id: null } });
  });
});
