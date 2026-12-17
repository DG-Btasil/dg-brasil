import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { LATEST_EXECUTOR_VERSION, RECOMMENDED_EXECUTOR_VERSION, executorVersionAccepted, executorVersionState, installerCommand } from "./executor-version";

describe("versão do conector na tela Computador", () => {
  it("LATEST é a versão do conector publicado para o instalador", () => {
    const bundle = readFileSync("public/executor/dg-executor.mjs", "utf8");
    const pkg = JSON.parse(readFileSync("../executor/package.json", "utf8")) as { version: string };
    expect(LATEST_EXECUTOR_VERSION).toBe(pkg.version);
    expect(bundle).toContain(`"${LATEST_EXECUTOR_VERSION}"`);
    expect(executorVersionAccepted(`dg-executor/${LATEST_EXECUTOR_VERSION}`, RECOMMENDED_EXECUTOR_VERSION)).toBe(true);
  });
  it("situação: nunca conectou, obrigatória, disponível, em dia", () => {
    expect([undefined, "dg-executor/1.3.3", "lixo", "dg-executor/1.6.0", "dg-executor/1.7.0", "dg-executor/1.10.0"].map(executorVersionState))
      .toEqual(["UNKNOWN", "REQUIRED", "REQUIRED", "AVAILABLE", "CURRENT", "CURRENT"]);
  });
  it("comando: curto no endereço oficial; atualização mantém o token; outro endereço vai junto", () => {
    const oficial = "https://app.dgbrasil.adv.br";
    expect(installerCommand(oficial)).toBe("irm https://app.dgbrasil.adv.br/executor/instalar.ps1 | iex");
    expect(installerCommand(oficial, { keepToken: true })).toBe("$env:DG_BRASIL_MANTER_TOKEN='1'; irm https://app.dgbrasil.adv.br/executor/instalar.ps1 | iex");
    expect(installerCommand("http://localhost:3000", { keepToken: true })).toBe(
      "$env:DG_BRASIL_URL='http://localhost:3000'; $env:DG_BRASIL_MANTER_TOKEN='1'; irm http://localhost:3000/executor/instalar.ps1 | iex");
    expect(installerCommand("https://dg-brasil-abc123-dgb-dev.vercel.app", { keepToken: true }))
      .toBe("$env:DG_BRASIL_MANTER_TOKEN='1'; irm https://app.dgbrasil.adv.br/executor/instalar.ps1 | iex");
    expect(readFileSync("public/executor/instalar.ps1", "utf8")).toContain("$env:DG_BRASIL_MANTER_TOKEN -eq '1'");
  });
});
