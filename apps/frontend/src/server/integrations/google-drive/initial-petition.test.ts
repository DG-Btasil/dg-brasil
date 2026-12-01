import JSZip from "jszip";
import { describe, expect, it, vi } from "vitest";
import type { DriveClient, DriveFile } from "./client";
import {
  DOCX, GOOGLE_DOC, PDF, choosePetition, docxXmlToText, petitionCandidates, petitionKind, petitionValueFromText, processHints, type PetitionRead,
} from "./initial-petition";

vi.mock("server-only", () => ({}));
const { findPetitionValue } = await import("./petition-reader");

const file = (name: string, over: Partial<DriveFile> = {}): DriveFile => ({ id: name, name, mimeType: PDF, modifiedTime: "2025-01-01T00:00:00Z", size: 1000, ...over });

describe("qual arquivo é a petição inicial (085)", () => {
  it("pelo nome: inicial e emenda; peças que não são a inicial ficam de fora", () => {
    expect(petitionKind("PETIÇÃO INICIAL - BANCO PAN.pdf")).toBe("INITIAL");
    expect(petitionKind("Inicial_Zelia_Bradesco.docx")).toBe("INITIAL");
    expect(petitionKind("PI - Itaú.docx")).toBe("INITIAL");
    expect(petitionKind("Emenda à inicial.pdf")).toBe("AMENDMENT");
    expect(petitionKind("Réplica à contestação da inicial.pdf")).toBeNull();
    expect(petitionKind("Procuração.pdf")).toBeNull();
    expect(petitionKind("Contrato de honorários.pdf")).toBeNull();
    expect(petitionKind("RG.jpg")).toBeNull();
  });

  it("só formatos legíveis e de tamanho razoável, os mais novos primeiro", () => {
    const c = petitionCandidates([
      file("INICIAL antiga.pdf", { modifiedTime: "2024-01-01T00:00:00Z" }),
      file("INICIAL.docx", { mimeType: DOCX, modifiedTime: "2025-06-01T00:00:00Z" }),
      file("INICIAL (Google Docs)", { mimeType: GOOGLE_DOC, size: undefined, modifiedTime: "2025-03-01T00:00:00Z" }),
      file("INICIAL.doc", { mimeType: "application/msword" }),
      file("INICIAL escaneada enorme.pdf", { size: 90 * 1024 * 1024 }),
    ]);
    expect(c.map((x) => x.name)).toEqual(["INICIAL.docx", "INICIAL (Google Docs)", "INICIAL antiga.pdf"]);
  });
});

describe("valor da causa no texto da petição (085)", () => {
  it("lê a frase de fechamento, nas formas comuns", () => {
    expect(petitionValueFromText("Termos em que pede deferimento. Dá-se à causa o valor de R$ 15.000,00 (quinze mil reais).")).toEqual({
      amount: 15000, excerpt: "Dá-se à causa o valor de R$ 15.000,00",
    });
    expect(petitionValueFromText("Atribui-se à presente demanda, para fins fiscais e de alçada, o valor de R$ 22.345,67.")?.amount).toBe(22345.67);
    expect(petitionValueFromText("Dá-se ao feito o valor de R$ 8.000,00")?.amount).toBe(8000);
    expect(petitionValueFromText("DA-SE A CAUSA O VALOR DE R$ 1.234.567,89")?.amount).toBe(1234567.89);
  });

  it("vale a ÚLTIMA frase (a do fim da peça); sem ela, \"Valor da causa: R$\"", () => {
    const texto = "Cita a jurisprudência: dá-se à causa o valor de R$ 1.000,00 no caso X. [...] Dá-se à causa o valor de R$ 30.000,00.";
    expect(petitionValueFromText(texto)?.amount).toBe(30000);
    expect(petitionValueFromText("Valor da causa: R$ 4.500,00")?.amount).toBe(4500);
  });

  it("recusa o que não é o valor da causa", () => {
    expect(petitionValueFromText("dá-se o prazo de 15 dias; condenação em 10,00% do valor da causa")).toBeNull();
    expect(petitionValueFromText("Dá-se à causa o valor de R$ 0,00")).toBeNull();
    expect(petitionValueFromText("dá-se ciência do contrato no valor de R$ 3.000,00")).toBeNull();
  });

  it("texto do .docx: parágrafos e entidades", () => {
    expect(docxXmlToText("<w:p><w:r><w:t>Dá-se à causa</w:t></w:r><w:tab/><w:r><w:t>o valor de R$ 1,00 &amp; mais</w:t></w:r></w:p>")).toBe("Dá-se à causa o valor de R$ 1,00 & mais\n");
  });
});

describe("qual petição vale para o processo (085)", () => {
  const read = (name: string, amount: number, matchesHints: boolean, kind: "INITIAL" | "AMENDMENT" = "INITIAL", modifiedTime = "2025-01-01T00:00:00Z"): PetitionRead => ({
    file: { ...file(name, { modifiedTime }), kind }, amount, excerpt: "x", matchesHints,
  });

  it("palavras do réu, sem as genéricas", () => {
    expect(processHints(["BANCO PAN S.A.", "Zelia x Pan"])).toEqual(["pan", "zelia"]);
  });

  it("um processo só: a emenda com valor vale mais que a inicial", () => {
    expect(choosePetition([read("INICIAL", 10000, false), read("EMENDA", 12000, false, "AMENDMENT")], 1).chosen?.amount).toBe(12000);
    expect(choosePetition([read("INICIAL", 10000, false)], 1).chosen?.amount).toBe(10000);
  });

  it("mais de um processo do cliente: só a petição que cita o réu deste; sem nenhuma, não escolhe", () => {
    expect(choosePetition([read("INICIAL PAN", 10000, true), read("INICIAL ITAU", 20000, false)], 2).chosen?.amount).toBe(10000);
    expect(choosePetition([read("INICIAL", 10000, false)], 2)).toEqual({ chosen: null, why: "o cliente tem mais de um processo e nenhuma petição cita o réu deste" });
    expect(choosePetition([], 1).chosen).toBeNull();
  });
});

/** PDF mínimo com linhas de texto (Helvetica), para testar a leitura de verdade. */
function pdfWith(lines: string[]): Uint8Array {
  const content = lines.map((l, i) => `BT /F1 11 Tf 50 ${750 - i * 16} Td (${l.replace(/[()\\]/g, (c) => `\\${c}`)}) Tj ET`).join("\n");
  const objs = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${Buffer.byteLength(content, "latin1")} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, "latin1"));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, "latin1");
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Uint8Array(Buffer.from(out, "latin1"));
}

async function docxWith(text: string): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file("word/document.xml", `<w:document><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`);
  return zip.generateAsync({ type: "uint8array" });
}

describe("leitura no Drive (085)", () => {
  function fakeDrive(files: DriveFile[], contents: Record<string, Uint8Array | string>, parents: Record<string, string[]> = { pasta: ["DGBRASIL"] }) {
    const read: string[] = [];
    const drive = {
      rootFolderId: "DGBRASIL",
      parents: async (id: string) => parents[id] ?? [],
      listFiles: async () => files,
      download: async (id: string) => (read.push(id), contents[id] as Uint8Array),
      exportText: async (id: string) => (read.push(id), contents[id] as string),
    } as unknown as DriveClient;
    return { drive, read };
  }

  it("lê PDF, Word e Google Docs e devolve o valor com o nome do arquivo", async () => {
    const pdf = fakeDrive([file("INICIAL.pdf")], { "INICIAL.pdf": pdfWith(["EXCELENTISSIMO SENHOR JUIZ", "Dá-se à causa o valor de R$ 15.000,00."]) });
    expect(await findPetitionValue(pdf.drive, { folderId: "pasta", siblings: 1 })).toEqual({
      found: { source: "DRIVE", amount: 15000, excerpt: "Dá-se à causa o valor de R$ 15.000,00", file_name: "INICIAL.pdf", modified_at: "2025-01-01T00:00:00Z" },
    });
    const docx = fakeDrive([file("Inicial.docx", { mimeType: DOCX })], { "Inicial.docx": await docxWith("Atribui-se à causa o valor de R$ 7.500,00") });
    expect((await findPetitionValue(docx.drive, { folderId: "pasta", siblings: 1 })).found?.amount).toBe(7500);
    const gdoc = fakeDrive([file("Inicial", { mimeType: GOOGLE_DOC })], { Inicial: "Dá-se à causa o valor de R$ 2.000,00" });
    expect((await findPetitionValue(gdoc.drive, { folderId: "pasta", siblings: 1 })).found?.amount).toBe(2000);
  });

  it("pasta fora da DG BRASIL: não lê nada", async () => {
    const f = fakeDrive([file("INICIAL.pdf")], {}, { pasta: ["OUTRA"] });
    expect(await findPetitionValue(f.drive, { folderId: "pasta", siblings: 1 })).toEqual({ found: null, note: "a pasta do cliente no Drive está fora da pasta DG BRASIL" });
    expect(f.read).toEqual([]);
  });

  it("sem petição, ou PDF escaneado (sem texto): diz o motivo", async () => {
    const vazia = fakeDrive([file("RG.pdf")], {});
    expect((await findPetitionValue(vazia.drive, { folderId: "pasta", siblings: 1 })).note).toBe("não há petição inicial (PDF, Word ou Google Docs) na pasta do cliente no Drive");
    const escaneada = fakeDrive([file("INICIAL.pdf")], { "INICIAL.pdf": pdfWith([]) });
    expect((await findPetitionValue(escaneada.drive, { folderId: "pasta", siblings: 1 })).note).toBe("nenhuma petição inicial com o valor da causa legível (1 arquivo(s) sem texto legível, como PDF escaneado)");
  });

  it("cliente com dois processos: vale a petição que cita o réu (o nome do cliente não conta)", async () => {
    const f = fakeDrive(
      [file("INICIAL 1.docx", { mimeType: DOCX }), file("INICIAL 2.docx", { mimeType: DOCX })],
      {
        "INICIAL 1.docx": await docxWith("ZELIA em face de BANCO PAN S.A. Dá-se à causa o valor de R$ 10.000,00"),
        "INICIAL 2.docx": await docxWith("ZELIA em face de ITAU UNIBANCO S.A. Dá-se à causa o valor de R$ 20.000,00"),
      },
    );
    const r = await findPetitionValue(f.drive, { folderId: "pasta", siblings: 2, adverseParty: "ITAU UNIBANCO S.A.", title: "Zelia x Itau", clientName: "Zelia Drive" });
    expect(r.found?.amount).toBe(20000);
  });
});
