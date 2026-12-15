import { createHash } from 'node:crypto'
import { XMLParser } from 'fast-xml-parser'
import { ErroAutos } from './erros.js'
import type { Cnj, PontoMni } from './tribunais.js'

/**
 * Cliente do MNI 2.2.2. Este arquivo sabe fazer UMA operação: consultarProcesso.
 *
 * As outras operações do serviço NÃO podem entrar aqui. A que lê o teor de uma
 * intimação registra a ciência e abre prazo; a de manifestação protocola. Há um
 * teste que falha se o nome de qualquer uma delas aparecer no código.
 */

const SERVICO = 'http://www.cnj.jus.br/servico-intercomunicacao-2.2.2/'
const TIPOS = 'http://www.cnj.jus.br/tipos-servico-intercomunicacao-2.2.2'

export interface CredencialMni {
  usuario: string
  senha: string
  /** Alguns eproc pedem SHA-256 de "DD-MM-AAAA" + senha no lugar da senha. */
  modo?: 'direta' | 'sha256-data'
}

export interface PecaMni {
  id: string
  titulo: string
  dataHora: string
  mimetype: string
  conteudo?: Buffer
}

export interface ClienteMni {
  listar(ponto: PontoMni, cred: CredencialMni, cnj: Cnj): Promise<PecaMni[]>
  baixar(ponto: PontoMni, cred: CredencialMni, cnj: Cnj, ids: string[]): Promise<PecaMni[]>
}

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export function senhaParaEnvio(c: CredencialMni, agora = new Date()): string {
  if (c.modo !== 'sha256-data') return c.senha
  const data = new Intl.DateTimeFormat('pt-BR', { timeZone: 'America/Sao_Paulo', day: '2-digit', month: '2-digit', year: 'numeric' })
    .format(agora).replace(/\//g, '-')
  return createHash('sha256').update(data + c.senha).digest('hex')
}

export function envelope(c: CredencialMni, cnj: Cnj, ids: string[]): string {
  // A ordem dos elementos é a do esquema; o servidor recusa fora de ordem.
  return `<?xml version="1.0" encoding="UTF-8"?><soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="${SERVICO}" xmlns:tip="${TIPOS}"><soapenv:Header/><soapenv:Body><ser:consultarProcesso>`
    + `<tip:idConsultante>${xml(c.usuario)}</tip:idConsultante><tip:senhaConsultante>${xml(senhaParaEnvio(c))}</tip:senhaConsultante>`
    + `<tip:numeroProcesso>${cnj.digitos}</tip:numeroProcesso><tip:movimentos>false</tip:movimentos><tip:incluirCabecalho>${ids.length === 0}</tip:incluirCabecalho>`
    + `<tip:incluirDocumentos>${ids.length === 0}</tip:incluirDocumentos>${ids.map((i) => `<tip:documento>${xml(i)}</tip:documento>`).join('')}`
    + '</ser:consultarProcesso></soapenv:Body></soapenv:Envelope>'
}

/** Separa a resposta MTOM (multipart/related): o XML e os anexos binários, pelo Content-ID. */
export function separarPartes(corpo: Buffer, tipo: string): { xml: string; anexos: Map<string, Buffer> } {
  const anexos = new Map<string, Buffer>()
  const m = /^multipart\/related/i.test(tipo) ? /boundary="?([^";]+)"?/i.exec(tipo) : null
  if (!m) return { xml: corpo.toString('utf8'), anexos }
  const marca = Buffer.from(`--${m[1]}`)
  let raiz: string | null = null
  let inicio = corpo.indexOf(marca)
  while (inicio >= 0) {
    const proximo = corpo.indexOf(marca, inicio + marca.length)
    if (proximo < 0) break
    // Entre "--marca\r\n" e "\r\n--marca". O conteúdo fica byte a byte.
    const parte = corpo.subarray(inicio + marca.length + 2, proximo - 2)
    const fimCabecalho = parte.indexOf('\r\n\r\n')
    if (fimCabecalho >= 0) {
      const cabecalho = parte.subarray(0, fimCabecalho).toString('latin1')
      const conteudo = parte.subarray(fimCabecalho + 4)
      const id = /^content-id:\s*<?([^>\r\n]+)>?/im.exec(cabecalho)?.[1]
      if (raiz === null) raiz = conteudo.toString('utf8')
      else if (id) anexos.set(id, conteudo)
    }
    inicio = proximo
  }
  return { xml: raiz ?? '', anexos }
}

const leitor = new XMLParser({
  ignoreAttributes: false, attributeNamePrefix: '@', removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false,
  isArray: (nome) => nome === 'documento' || nome === 'documentoVinculado',
})

type No = Record<string, unknown>
const no = (v: unknown): No => (v && typeof v === 'object' && !Array.isArray(v) ? v as No : {})
const texto = (v: unknown): string => (typeof v === 'string' ? v : typeof no(v)['#text'] === 'string' ? String(no(v)['#text']) : '')

function conteudoDe(v: unknown, anexos: Map<string, Buffer>): Buffer | undefined {
  const href = no(no(v).Include)['@href']
  if (typeof href === 'string') return anexos.get(decodeURIComponent(href.replace(/^cid:/i, '')))
  const b64 = texto(v).replace(/\s+/g, '')
  return b64 ? Buffer.from(b64, 'base64') : undefined
}

/** A lista de peças na ordem do processo: cada documento seguido dos anexos dele. */
export function lerResposta(corpo: Buffer, tipo: string): PecaMni[] {
  const { xml: raiz, anexos } = separarPartes(corpo, tipo)
  let corpoSoap: No
  try {
    corpoSoap = no(no(no(leitor.parse(raiz)).Envelope).Body)
  } catch {
    throw new ErroAutos('INDISPONIVEL', 'O tribunal devolveu uma resposta que não é do webservice.')
  }
  if (corpoSoap.Fault) throw new ErroAutos('INDISPONIVEL', 'O webservice do tribunal respondeu com erro.')
  const r = no(corpoSoap.consultarProcessoResposta)
  if (!('sucesso' in r)) throw new ErroAutos('INDISPONIVEL', 'O tribunal devolveu uma resposta que não é do webservice.')
  if (texto(r.sucesso) !== 'true') throw erroDoTribunal(texto(r.mensagem))

  const pecas: PecaMni[] = []
  const vistas = new Set<string>()
  const juntar = (lista: unknown, emOrdem: boolean) => {
    const docs = (Array.isArray(lista) ? lista : []).map(no)
    if (emOrdem) docs.sort((a, b) => String(a['@dataHora'] ?? '').localeCompare(String(b['@dataHora'] ?? '')))
    for (const d of docs) {
      const id = String(d['@idDocumento'] ?? '')
      if (id && !vistas.has(id)) {
        vistas.add(id)
        pecas.push({
          id, titulo: String(d['@descricao'] || d['@tipoDocumento'] || 'Documento'), dataHora: String(d['@dataHora'] ?? ''),
          mimetype: String(d['@mimetype'] ?? '').toLowerCase(), conteudo: conteudoDe(d.conteudo, anexos),
        })
      }
      juntar(d.documentoVinculado, false)
    }
  }
  juntar(no(r.processo).documento, true)
  return pecas
}

/** A mensagem do tribunal só serve para classificar: ela pode trazer o CPF de quem consultou. */
export function erroDoTribunal(mensagem: string): ErroAutos {
  const m = mensagem.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  if (/login|autentica|senha|credencia|usuario (invalid|inexist|nao (esta )?ativo)/.test(m)) return new ErroAutos('CREDENCIAL_RECUSADA', 'O tribunal recusou o usuário ou a senha.')
  if (/sigilo|segredo|permiss|acesso|autoriza|nao encontrad|inexistente|nao localizad|nao existe/.test(m)) {
    return new ErroAutos('SEM_ACESSO', 'O processo não está neste sistema ou o advogado não tem acesso a ele.')
  }
  return new ErroAutos('INDISPONIVEL', 'O tribunal não atendeu a consulta.')
}

export function criarClienteMni(fetchFn: typeof fetch = fetch, tempoLimiteMs = 180_000): ClienteMni {
  const chamar = async (ponto: PontoMni, cred: CredencialMni, cnj: Cnj, ids: string[]) => {
    if (!ponto.url.startsWith('https://')) throw new ErroAutos('CONFIG', 'Endereço do tribunal sem https: a senha não é enviada.')
    let r: Response
    let corpo: Buffer
    try {
      r = await fetchFn(ponto.url, {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(tempoLimiteMs),
        headers: { 'content-type': 'text/xml; charset=utf-8', soapaction: `"${SERVICO}consultarProcesso"` },
        body: envelope(cred, cnj, ids),
      })
      corpo = Buffer.from(await r.arrayBuffer())
    } catch {
      throw new ErroAutos('INDISPONIVEL', `O webservice do ${ponto.tribunal} (${ponto.sistema}) não respondeu.`)
    }
    if (r.status === 403) throw new ErroAutos('INDISPONIVEL', `O ${ponto.tribunal} (${ponto.sistema}) bloqueou a conexão deste computador (403).`)
    return lerResposta(corpo, r.headers.get('content-type') ?? '')
  }
  return {
    listar: (ponto, cred, cnj) => chamar(ponto, cred, cnj, []),
    baixar: (ponto, cred, cnj, ids) => chamar(ponto, cred, cnj, ids),
  }
}
