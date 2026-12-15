import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import { edgeHtmlParaPdf, type HtmlParaPdf } from '../ponte.js'
import { ErroAutos } from './erros.js'

/**
 * Une as peças num PDF só, com um marcador de texto por peça no índice que
 * volta junto. Despacho e decisão do PJe vêm em HTML: viram PDF pelo Edge, sem
 * script e sem rede (o mesmo conversor da ponte).
 */

export interface PecaParaUnir { titulo: string; dataHora: string; mimetype: string; conteudo: Buffer }
export interface Unido { pdf: Buffer; paginas: number; indice: string[]; falhas: string[] }

const ehPdf = (b: Buffer) => b.subarray(0, 1024).includes('%PDF-')
const ehImagem = (b: Buffer): 'jpg' | 'png' | null =>
  (b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ? 'jpg' : b.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47])) ? 'png' : null)
/** Gravação de audiência não cabe em PDF nem trava os autos: entra uma folha avisando. */
const ehMidia = (p: PecaParaUnir) => /^(audio|video)\//.test(p.mimetype)
const pareceHtml = (p: PecaParaUnir) => /html|text\/plain/.test(p.mimetype) || /^\s*(<!doctype|<html|<p|<div|<body)/i.test(p.conteudo.subarray(0, 200).toString('latin1'))

/** O PJe manda parte dos HTML em latin1: se não é UTF-8 válido, lê como windows-1252. */
export function decodificarHtml(b: Buffer): string {
  let t: string
  try { t = new TextDecoder('utf-8', { fatal: true }).decode(b) } catch { t = new TextDecoder('windows-1252').decode(b) }
  return t.replace(/<meta[^>]+charset[^>]*>/gi, '')
}

async function htmlParaPdf(conteudo: Buffer, converter: HtmlParaPdf): Promise<Buffer> {
  const pasta = await mkdtemp(join(tmpdir(), 'dg-autos-'))
  try {
    const html = join(pasta, 'peca.html')
    const pdf = join(pasta, 'peca.pdf')
    await writeFile(html, `<!doctype html><meta charset="utf-8">${decodificarHtml(conteudo)}`, 'utf8')
    await converter(html, pdf)
    return await readFile(pdf)
  } finally {
    await rm(pasta, { recursive: true, force: true, maxRetries: 3 }).catch(() => undefined)
  }
}

export async function unirPecas(pecas: PecaParaUnir[], converter: HtmlParaPdf = edgeHtmlParaPdf): Promise<Unido> {
  const saida = await PDFDocument.create()
  const indice: string[] = []
  const falhas: string[] = []
  for (const p of pecas) {
    const primeira = saida.getPageCount() + 1
    try {
      const imagem = ehImagem(p.conteudo)
      if (ehMidia(p)) {
        const fonte = await saida.embedFont(StandardFonts.Helvetica)
        const folha = saida.addPage([595, 842])
        folha.drawText('Peça em áudio ou vídeo: ouça ou veja no sistema do tribunal.', { x: 50, y: 760, size: 13, font: fonte })
        folha.drawText(p.titulo.replace(/[^\x20-\x7e\xa0-\xff]/g, ' ').slice(0, 90), { x: 50, y: 735, size: 11, font: fonte })
      } else if (imagem) {
        const img = imagem === 'jpg' ? await saida.embedJpg(p.conteudo) : await saida.embedPng(p.conteudo)
        const escala = Math.min(595 / img.width, 842 / img.height, 1)
        saida.addPage([595, 842]).drawImage(img, { x: 0, y: 842 - img.height * escala, width: img.width * escala, height: img.height * escala })
      } else {
        const bytes = ehPdf(p.conteudo) ? p.conteudo : pareceHtml(p) ? await htmlParaPdf(p.conteudo, converter) : null
        if (!bytes) throw new Error('formato')
        // Sem ignoreEncryption: PDF protegido sairia em branco. É melhor avisar.
        const doc = await PDFDocument.load(bytes, { updateMetadata: false })
        for (const pagina of await saida.copyPages(doc, doc.getPageIndices())) saida.addPage(pagina)
      }
      indice.push(`p. ${primeira}-${saida.getPageCount()}\t${p.dataHora.slice(0, 8)}\t${p.titulo}`)
    } catch {
      falhas.push(p.titulo)
    }
  }
  return { pdf: Buffer.from(await saida.save()), paginas: saida.getPageCount(), indice, falhas }
}

/** Um arquivo do DG Brasil vai até 50 MB; a folga é da regravação do PDF. */
const LIMITE_PARTE = 45 * 1024 * 1024

/** Divide ao meio, por páginas, até cada parte caber. */
async function partir(pdf: Buffer, limite: number): Promise<Buffer[]> {
  if (pdf.length <= limite) return [pdf]
  const doc = await PDFDocument.load(pdf, { updateMetadata: false })
  const n = doc.getPageCount()
  if (n < 2) throw new ErroAutos('PDF', 'Uma página dos autos é grande demais para o DG Brasil.')
  const metade = async (de: number, ate: number) => {
    const m = await PDFDocument.create()
    for (const p of await m.copyPages(doc, Array.from({ length: ate - de }, (_, i) => de + i))) m.addPage(p)
    return partir(Buffer.from(await m.save()), limite)
  }
  const meio = Math.ceil(n / 2)
  return [...await metade(0, meio), ...await metade(meio, n)]
}

/** Os autos inteiros em um ou mais PDFs que cabem no DG Brasil. Faltou peça: erro, nunca autos pela metade. */
export async function unirEmPartes(pecas: PecaParaUnir[], converter?: HtmlParaPdf, limite = LIMITE_PARTE): Promise<{ partes: Buffer[]; paginas: number }> {
  const grupos: PecaParaUnir[][] = [[]]
  let tamanho = 0
  for (const p of pecas) {
    if (tamanho && tamanho + p.conteudo.length > limite) { grupos.push([]); tamanho = 0 }
    grupos[grupos.length - 1].push(p)
    tamanho += p.conteudo.length
  }
  const partes: Buffer[] = []
  let paginas = 0
  let falhas = 0
  for (const g of grupos) {
    const u = await unirPecas(g, converter)
    falhas += u.falhas.length
    paginas += u.paginas
    if (!falhas && u.paginas) partes.push(...await partir(u.pdf, limite))
  }
  if (falhas) throw new ErroAutos('PDF', `${falhas} de ${pecas.length} peças não puderam virar PDF (planilha, arquivo compactado ou PDF protegido).`)
  if (partes.length > 40) throw new ErroAutos('PDF', 'Os autos são grandes demais para o DG Brasil.')
  return { partes, paginas }
}
