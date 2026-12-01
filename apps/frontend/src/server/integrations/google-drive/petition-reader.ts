import "server-only";

import JSZip from "jszip";
import { extractText, getDocumentProxy } from "unpdf";
import { isInsideRoot } from "@/server/domain/drive/folder-scope";
import type { DriveClient } from "./client";
import {
  DOCX, GOOGLE_DOC, MAX_PETITION_BYTES, PDF, TEXT, choosePetition, docxXmlToText, petitionCandidates, petitionValueFromText,
  processHints, type PetitionCandidate, type PetitionRead,
} from "./initial-petition";

/** No máximo tantos arquivos lidos por processo (os mais novos primeiro). */
const MAX_READS = 8;

export interface PetitionLookupInput {
  folderId: string;
  /** Réu do processo (parte contrária) e título; o nome do cliente sai das palavras de busca. */
  adverseParty?: string | null;
  title?: string | null;
  clientName?: string | null;
  /** Processos do mesmo cliente (com mais de um, só vale a petição que cita o réu deste). */
  siblings: number;
}

export type PetitionLookup =
  | { found: { source: "DRIVE"; amount: number; excerpt: string; file_name: string; modified_at?: string }; note?: undefined }
  | { found: null; note: string };

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Texto do arquivo; null quando não há texto legível (PDF escaneado, por exemplo). */
async function fileText(drive: DriveClient, f: PetitionCandidate): Promise<string | null> {
  if (f.mimeType === GOOGLE_DOC) return drive.exportText(f.id);
  const bytes = await drive.download(f.id, MAX_PETITION_BYTES);
  if (f.mimeType === TEXT) return new TextDecoder().decode(bytes);
  if (f.mimeType === DOCX) {
    const zip = await JSZip.loadAsync(bytes);
    const xml = await zip.file("word/document.xml")?.async("string");
    return xml ? docxXmlToText(xml) : null;
  }
  if (f.mimeType === PDF) {
    const pdf = await getDocumentProxy(bytes);
    const { text } = await extractText(pdf, { mergePages: true });
    return text.trim() ? text : null;
  }
  return null;
}

/**
 * Procura o valor da causa na petição inicial da pasta do cliente no Drive.
 * Só lê pasta DENTRO da DG BRASIL (a mesma regra da sincronização). Nunca grava
 * nada no Drive.
 */
export async function findPetitionValue(drive: DriveClient, input: PetitionLookupInput, deadline?: number): Promise<PetitionLookup> {
  const root = drive.rootFolderId;
  if (!root) return { found: null, note: "a pasta DG BRASIL do Google Drive não está configurada" };
  if (!(await isInsideRoot(input.folderId, root, (id) => drive.parents(id)))) {
    return { found: null, note: "a pasta do cliente no Drive está fora da pasta DG BRASIL" };
  }
  const candidates = petitionCandidates(await drive.listFiles(input.folderId, 3, 800));
  if (!candidates.length) return { found: null, note: "não há petição inicial (PDF, Word ou Google Docs) na pasta do cliente no Drive" };

  const clientWords = new Set(processHints([input.clientName]));
  const hints = processHints([input.adverseParty, input.title]).filter((w) => !clientWords.has(w));
  const reads: PetitionRead[] = [];
  let unreadable = 0;
  for (const file of candidates.slice(0, MAX_READS)) {
    if (deadline !== undefined && Date.now() + 15_000 > deadline) break;
    let text: string | null = null;
    try {
      text = await fileText(drive, file);
    } catch {
      text = null;
    }
    if (!text) {
      unreadable += 1;
      continue;
    }
    const value = petitionValueFromText(text);
    if (!value) continue;
    const haystack = norm(`${file.name} ${text}`);
    reads.push({ file, ...value, matchesHints: hints.some((h) => haystack.includes(h)) });
  }

  const { chosen, why } = choosePetition(reads, input.siblings);
  if (!chosen) {
    const extra = unreadable ? ` (${unreadable} arquivo(s) sem texto legível, como PDF escaneado)` : "";
    return { found: null, note: `${why ?? "petição inicial sem o valor da causa"}${extra}` };
  }
  return {
    found: { source: "DRIVE", amount: chosen.amount, excerpt: chosen.excerpt, file_name: chosen.file.name.slice(0, 200), modified_at: chosen.file.modifiedTime },
  };
}
