import { PDFDocument } from 'pdf-lib'
import { ErroAutos } from './erros.js'

/** Um arquivo do DG Brasil vai até 50 MB; a folga é da regravação do PDF. */
const LIMITE_PARTE = 45 * 1024 * 1024

async function unir(pdfs: Buffer[]): Promise<{ pdf: Buffer; paginas: number }> {
  const saida = await PDFDocument.create()
  for (const b of pdfs) {
    try {
      // Sem ignoreEncryption: PDF protegido sairia em branco. É melhor avisar.
      const doc = await PDFDocument.load(b, { updateMetadata: false })
      for (const p of await saida.copyPages(doc, doc.getPageIndices())) saida.addPage(p)
    } catch {
      throw new ErroAutos('PDF', 'O PDF dos autos veio protegido ou danificado.')
    }
  }
  return { pdf: Buffer.from(await saida.save()), paginas: saida.getPageCount() }
}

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

/** Os autos inteiros em um ou mais PDFs que cabem no DG Brasil. Não abriu algum: erro, nunca autos pela metade. */
export async function unirEmPartes(pdfs: Buffer[], limite = LIMITE_PARTE): Promise<{ partes: Buffer[]; paginas: number }> {
  const grupos: Buffer[][] = [[]]
  let tamanho = 0
  for (const b of pdfs) {
    if (tamanho && tamanho + b.length > limite) { grupos.push([]); tamanho = 0 }
    grupos[grupos.length - 1].push(b)
    tamanho += b.length
  }
  const partes: Buffer[] = []
  let paginas = 0
  for (const g of grupos) {
    const u = await unir(g)
    paginas += u.paginas
    partes.push(...await partir(u.pdf, limite))
  }
  if (partes.length > 40) throw new ErroAutos('PDF', 'Os autos são grandes demais para o DG Brasil.')
  return { partes, paginas }
}
