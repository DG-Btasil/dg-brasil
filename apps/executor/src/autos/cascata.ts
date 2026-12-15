import { createHash } from 'node:crypto'
import { mkdir, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { HtmlParaPdf } from '../ponte.js'
import type { Cofre, Credenciais } from './credenciais.js'
import { ErroAutos, type CodigoAutos } from './erros.js'
import { Legalmail, type OpcoesLegalmail } from './legalmail.js'
import type { ClienteMni, CredencialMni, PecaMni } from './mni.js'
import { unirPecas, type PecaParaUnir } from './pdf.js'
import { pontosDoProcesso, type Cnj, type PontoMni } from './tribunais.js'

/**
 * A cascata dos autos: 1º o MNI (grátis, direto no tribunal); 2º o Legalmail
 * (pago), só quando quem chamou autorizou. O MNI sozinho nunca gasta nada.
 */

export interface Tentativa { fonte: string; codigo: CodigoAutos; motivo: string }
export interface AutosBaixados {
  arquivo: string
  fonte: string
  pecas: number
  paginas: number
  custo: number
  sha256: string
  /** Só no Legalmail: até que dia ele já buscou no tribunal. */
  atualizadoEm: string | null
  tentativas: Tentativa[]
}

export class ErroCascata extends Error {
  constructor(readonly tentativas: Tentativa[]) {
    super(tentativas.map((t) => `${t.fonte}: ${t.motivo}`).join('\n'))
  }
  get aguarde() { return this.tentativas.at(-1)?.codigo === 'AGUARDE' }
}

export interface DependenciasCascata {
  cofre: Cofre
  mni: ClienteMni
  converter?: HtmlParaPdf
  criarLegalmail?: (o: OpcoesLegalmail) => Pick<Legalmail, 'baixar'>
}
export interface OpcoesCascata { pasta: string; legalmail: boolean; importar: boolean; atualizar: boolean }

const LOTE = 5

/** Todas as peças com conteúdo, ou erro: autos pela metade fazem o agente escrever a peça errada. */
export async function pecasDoMni(mni: ClienteMni, ponto: PontoMni, cred: CredencialMni, cnj: Cnj): Promise<PecaParaUnir[]> {
  const pecas = await mni.listar(ponto, cred, cnj)
  if (!pecas.length) throw new ErroAutos('SEM_ACESSO', 'O tribunal não listou nenhuma peça deste processo.')
  const conteudo = new Map<string, PecaMni>(pecas.filter((p) => p.conteudo?.length).map((p) => [p.id, p]))
  const buscar = async (ids: string[]) => {
    for (const p of await mni.baixar(ponto, cred, cnj, ids)) if (p.conteudo?.length) conteudo.set(p.id, p)
  }
  const faltam = () => pecas.filter((p) => !conteudo.has(p.id)).map((p) => p.id)
  const ids = faltam()
  for (let i = 0; i < ids.length; i += LOTE) await buscar(ids.slice(i, i + LOTE))
  // Segunda passada, uma por uma: há tribunal que corta o lote quando a resposta fica grande.
  for (const id of faltam()) await buscar([id])
  const sobrou = faltam().length
  if (sobrou) throw new ErroAutos('INCOMPLETO', `O tribunal não entregou ${sobrou} de ${pecas.length} peças.`)
  return pecas.map((p) => {
    const c = conteudo.get(p.id)!
    return { titulo: p.titulo, dataHora: p.dataHora, mimetype: c.mimetype || p.mimetype, conteudo: c.conteudo! }
  })
}

export interface CascataMni {
  achado: { ponto: PontoMni; pecas: PecaParaUnir[] } | null
  tentativas: Tentativa[]
  /** Senhas que o tribunal negou agora: quem chama marca no cofre, para não insistir. */
  recusadas: string[]
}

/** Tenta cada sistema do tribunal, na ordem. */
export async function pecasDoMniEmCascata(cnj: Cnj, cred: Credenciais, mni: ClienteMni): Promise<CascataMni> {
  const r: CascataMni = { achado: null, tentativas: [], recusadas: [] }
  const pontos = pontosDoProcesso(cnj)
  if (!pontos.length) r.tentativas.push({ fonte: 'MNI', codigo: 'SEM_MNI', motivo: 'Este tribunal ainda não é atendido pelo MNI no DG Brasil.' })
  for (const ponto of pontos) {
    const c = cred.mni[ponto.id]
    try {
      if (!c) throw new ErroAutos('SEM_CREDENCIAL', 'Sem usuário e senha gravados neste computador.')
      if (c.recusada_em) throw new ErroAutos('CREDENCIAL_RECUSADA', 'O tribunal recusou esta senha antes. Cadastre de novo em DG Brasil → Integrações.')
      r.achado = { ponto, pecas: await pecasDoMni(mni, ponto, c, cnj) }
      return r
    } catch (e) {
      const t: Pick<Tentativa, 'codigo' | 'motivo'> = e instanceof ErroAutos ? { codigo: e.codigo, motivo: e.message } : { codigo: 'INDISPONIVEL', motivo: 'Erro inesperado.' }
      if (t.codigo === 'CREDENCIAL_RECUSADA' && c && !c.recusada_em) r.recusadas.push(ponto.id)
      r.tentativas.push({ fonte: `MNI ${ponto.tribunal} (${ponto.sistema})`, ...t })
    }
  }
  return r
}

async function salvar(cnj: Cnj, pecas: PecaParaUnir[], pasta: string, converter?: HtmlParaPdf) {
  const u = await unirPecas(pecas, converter)
  if (u.falhas.length) throw new ErroAutos('INCOMPLETO', `${u.falhas.length} de ${pecas.length} peças não puderam virar PDF (áudio, vídeo, planilha ou PDF protegido).`)
  await mkdir(pasta, { recursive: true })
  const arquivo = join(pasta, `AUTOS ${cnj.formatado}.pdf`)
  // Grava ao lado e troca: quem estiver lendo nunca vê um PDF pela metade.
  await writeFile(`${arquivo}.parcial`, u.pdf)
  await rename(`${arquivo}.parcial`, arquivo)
  return { arquivo, paginas: u.paginas, sha256: createHash('sha256').update(u.pdf).digest('hex') }
}

export async function baixarAutos(cnj: Cnj, op: OpcoesCascata, dep: DependenciasCascata): Promise<AutosBaixados> {
  const tentativas: Tentativa[] = []
  const anotar = (fonte: string, e: unknown) => {
    tentativas.push(e instanceof ErroAutos ? { fonte, codigo: e.codigo, motivo: e.message } : { fonte, codigo: 'INDISPONIVEL', motivo: 'Erro inesperado.' })
  }
  const cred = await dep.cofre.ler()

  const { achado, recusadas, ...mni } = await pecasDoMniEmCascata(cnj, cred, dep.mni)
  tentativas.push(...mni.tentativas)
  if (recusadas.length) {
    for (const id of recusadas) cred.mni[id].recusada_em = new Date().toISOString()
    await dep.cofre.gravar(cred)
  }
  if (achado) {
    const fonte = `MNI ${achado.ponto.tribunal} (${achado.ponto.sistema})`
    try {
      return { ...await salvar(cnj, achado.pecas, op.pasta, dep.converter), fonte, pecas: achado.pecas.length, custo: 0, atualizadoEm: null, tentativas }
    } catch (e) {
      anotar(fonte, e)
    }
  }

  if (op.legalmail) {
    try {
      const l = cred.legalmail
      if (!l) throw new ErroAutos('SEM_CREDENCIAL', 'Sem a chave do Legalmail neste computador.')
      const criar = dep.criarLegalmail ?? ((o: OpcoesLegalmail) => new Legalmail(o))
      const r = await criar({ chave: l.chave, certificadoId: l.certificado_id, limiteReais: l.limite_reais }).baixar(cnj, op)
      const s = await salvar(cnj, r.pdfs.map((conteudo) => ({ titulo: 'Autos (Legalmail)', dataHora: '', mimetype: 'application/pdf', conteudo })), op.pasta, dep.converter)
      return { ...s, fonte: 'Legalmail', pecas: r.pecas, custo: r.custo, atualizadoEm: r.atualizadoEm, tentativas }
    } catch (e) {
      anotar('Legalmail', e)
    }
  }
  throw new ErroCascata(tentativas)
}
