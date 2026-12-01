import { caseValueFromText } from "@/server/integrations/judicial/case-value";
import type { DriveFile } from "./client";

/**
 * Valor da causa na PETIÇÃO INICIAL que está na pasta do cliente no Google
 * Drive do DG Brasil (085). O servidor lê o arquivo (PDF com texto, Word .docx
 * ou Google Docs) e procura a frase de fechamento da inicial ("Dá-se à causa o
 * valor de R$ 15.000,00"). Sem agente e sem o computador do escritório.
 *
 * Tudo aqui é puro (sem rede): qual arquivo é a petição inicial, como ler o
 * valor no texto e qual petição vale quando o cliente tem mais de um processo.
 */

export const PDF = "application/pdf";
export const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const GOOGLE_DOC = "application/vnd.google-apps.document";
export const TEXT = "text/plain";
const READABLE = new Set([PDF, DOCX, GOOGLE_DOC, TEXT]);
/** Arquivo maior que isso não é lido (petição inicial é pequena; autos completos não). */
export const MAX_PETITION_BYTES = 25 * 1024 * 1024;

const norm = (s: string) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

/** Nome que indica petição inicial (ou a emenda que pode ter corrigido o valor). */
export function petitionKind(name: string): "INITIAL" | "AMENDMENT" | null {
  const n = norm(name).replace(/[_.\-]+/g, " ");
  // Peças que não são a inicial, mesmo com "inicial" no nome.
  if (/\b(contestacao|replica|impugnacao|recurso|apelacao|embargos|procuracao|declaracao|contrato|substabelecimento|despacho|decisao|sentenca)\b/.test(n)) return null;
  if (/\bemenda\b/.test(n)) return "AMENDMENT";
  if (/\binicial\b|\bpeticao inicial\b|\bacao\b.*\bindenizat|^\s*pi\b|\bpi\s*[-–]/.test(n)) return "INITIAL";
  return null;
}

export interface PetitionCandidate extends DriveFile {
  kind: "INITIAL" | "AMENDMENT";
}

/** Arquivos da pasta que podem ser a petição inicial, legíveis e de tamanho razoável; os mais novos primeiro. */
export function petitionCandidates(files: DriveFile[]): PetitionCandidate[] {
  const out: PetitionCandidate[] = [];
  for (const f of files) {
    const kind = petitionKind(f.name);
    if (!kind || !READABLE.has(f.mimeType)) continue;
    if (f.size !== undefined && f.size > MAX_PETITION_BYTES) continue;
    out.push({ ...f, kind });
  }
  return out.sort((a, b) => (b.modifiedTime ?? "").localeCompare(a.modifiedTime ?? ""));
}

const AMOUNT = String.raw`((?:\d{1,3}(?:\.\d{3})+|\d+),\d{2})`;
// "Dá-se à causa o valor de R$ 15.000,00", "Atribui-se à presente demanda, para efeitos fiscais, o valor de R$ ...",
// "Dá-se ao feito o valor de R$", "atribuindo-se à causa o valor de R$". Sem dígito entre a frase e o valor.
const CLOSING = new RegExp(String.raw`(?:d[áa]|atribui|atribuindo|confere|conferindo)\s*-?\s*se\b([^\d]{0,160}?)(?:R\$\s*)?` + AMOUNT + String.raw`(?!\d)(?!\s*%)`, "gi");

/**
 * Valor da causa no texto da petição. Vale a ÚLTIMA frase de fechamento ("Dá-se
 * à causa o valor de"), que é a do fim da peça; sem ela, "Valor da causa: R$ …"
 * (a mesma regra das publicações).
 */
export function petitionValueFromText(text: string): { amount: number; excerpt: string } | null {
  const flat = text.replace(/\s+/g, " ");
  let last: { amount: number; excerpt: string } | null = null;
  for (const m of flat.matchAll(CLOSING)) {
    const between = norm(m[1]);
    if (!/\bvalor\b/.test(between) || !/\b(causa|acao|demanda|feito)\b/.test(between)) continue;
    const amount = Number(m[2].replace(/\./g, "").replace(",", "."));
    if (!Number.isFinite(amount) || amount <= 0 || amount >= 1e12) continue;
    last = { amount: Math.round(amount * 100) / 100, excerpt: m[0].slice(0, 200) };
  }
  return last ?? caseValueFromText(flat);
}

/** Palavras que identificam o processo entre os do mesmo cliente (o réu, sobretudo o banco). */
export function processHints(parts: (string | null | undefined)[]): string[] {
  const stop = new Set(["banco", "bancos", "financeira", "credito", "financiamento", "investimento", "investimentos", "sociedade",
    "anonima", "ltda", "eireli", "brasil", "brasileiro", "servicos", "consignado", "cliente", "contra", "acao", "processo", "fulano"]);
  const out = new Set<string>();
  for (const p of parts) {
    for (const w of norm(p ?? "").split(/[^a-z0-9]+/)) {
      if (w.length >= 3 && !stop.has(w) && !/^\d+$/.test(w)) out.add(w);
    }
  }
  return [...out];
}

export interface PetitionRead {
  file: PetitionCandidate;
  amount: number;
  excerpt: string;
  /** O texto (ou o nome do arquivo) cita o réu do processo. */
  matchesHints: boolean;
}

/**
 * Qual petição vale para ESTE processo.
 *  - Cliente com um processo só: a emenda mais nova com valor; senão, a inicial mais nova.
 *  - Cliente com mais de um processo: só a petição que cita o réu deste processo
 *    (nome do arquivo ou texto). Sem como saber qual é: nenhuma (a equipe confere).
 */
export function choosePetition(reads: PetitionRead[], siblings: number): { chosen: PetitionRead | null; why?: string } {
  if (!reads.length) return { chosen: null, why: "nenhuma petição inicial com o valor da causa legível" };
  let pool = reads;
  if (siblings > 1) {
    pool = reads.filter((r) => r.matchesHints);
    if (!pool.length) return { chosen: null, why: "o cliente tem mais de um processo e nenhuma petição cita o réu deste" };
  }
  const byDate = (a: PetitionRead, b: PetitionRead) => (b.file.modifiedTime ?? "").localeCompare(a.file.modifiedTime ?? "");
  const amendment = pool.filter((r) => r.file.kind === "AMENDMENT").sort(byDate)[0];
  if (amendment) return { chosen: amendment };
  const initials = pool.filter((r) => r.file.kind === "INITIAL").sort(byDate);
  const values = new Set(initials.map((r) => r.amount));
  if (values.size > 1 && siblings <= 1) {
    // Versões diferentes da inicial: vale a mais nova, mas só se ela cita o réu ou é a única com o réu.
    const withHint = initials.filter((r) => r.matchesHints);
    if (withHint.length) return { chosen: withHint[0] };
  }
  return { chosen: initials[0] ?? null, why: initials.length ? undefined : "nenhuma petição inicial com o valor da causa legível" };
}

/** Texto de um .docx: o XML do corpo, sem as marcas, com quebra de parágrafo e tabulação. */
export function docxXmlToText(xml: string): string {
  return xml
    .replace(/<w:tab\/>/g, " ")
    .replace(/<\/w:p>/g, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(Number(n)));
}
