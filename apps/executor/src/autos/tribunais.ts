import { cnjFormatado } from '../ponte.js'

/**
 * Onde cada tribunal atende o MNI (webservice oficial, consultarProcesso).
 *
 * Só entra aqui endereço que RESPONDEU a uma chamada real (14/12/2026: CPF
 * zerado, devolveu "falha de autenticação"). Tribunal fora da lista vai para o
 * Legalmail. O e-SAJ do TJSP fica de fora de propósito: o formato dele é outro
 * e o endereço que ele publica é http (a senha iria sem criptografia).
 */

export type Sistema = 'pje' | 'eproc'

export interface PontoMni {
  /** Chave da credencial e do estado: "TJRJ:eproc". */
  id: string
  tribunal: string
  sistema: Sistema
  url: string
  /** Segmento do CNJ que ele atende: "8.19". */
  segmento: string
}

const ponto = (tribunal: string, sistema: Sistema, url: string) => ({ id: `${tribunal}:${sistema}`, tribunal, sistema, url })
const EPROC = '/eproc/ws/controlador_ws.php?srv=intercomunicacao2.2'

/** Pelo segmento e tribunal do número CNJ ("8.19" = TJRJ). O primeiro da lista é tentado primeiro. */
const ENDERECOS: Record<string, Array<Omit<PontoMni, 'segmento'>>> = {
  '8.19': [ponto('TJRJ', 'eproc', `https://eproc1g-ws.tjrj.jus.br${EPROC}`), ponto('TJRJ', 'pje', 'https://prd.tjrj.pje.jus.br/1g/intercomunicacao')],
  '8.26': [ponto('TJSP', 'eproc', `https://eproc1gws.tjsp.jus.br${EPROC}`)],
  '8.13': [ponto('TJMG', 'eproc', `https://eproc1g-ws.tjmg.jus.br${EPROC}`)],
  '8.17': [ponto('TJPE', 'pje', 'https://pje.cloud.tjpe.jus.br/1g/intercomunicacao')],
  '8.06': [ponto('TJCE', 'pje', 'https://pjews.tjce.jus.br/pje1grau/intercomunicacao')],
  '8.08': [ponto('TJES', 'pje', 'https://pje.tjes.jus.br/pje/intercomunicacao')],
  // Na 2ª Região, a Justiça Federal do Rio e o tribunal atendem em endereços separados.
  '4.02': [ponto('JFRJ', 'eproc', `https://eproc-ws.jfrj.jus.br${EPROC}`), ponto('TRF2', 'eproc', `https://eproc-ws.trf2.jus.br${EPROC}`)],
}

export const PONTOS: Record<string, PontoMni[]> =
  Object.fromEntries(Object.entries(ENDERECOS).map(([segmento, pontos]) => [segmento, pontos.map((p) => ({ ...p, segmento }))]))

export interface Cnj { digitos: string; formatado: string; segmento: string }

/** Número CNJ conferido, com o dígito verificador (Resolução CNJ 65/2008, módulo 97). */
export function lerCnj(texto: string): Cnj | null {
  const formatado = cnjFormatado(texto.trim())
  if (!formatado) return null
  const d = formatado.replace(/\D/g, '')
  const semDv = d.slice(0, 7) + d.slice(9)
  if (98n - (BigInt(semDv) * 100n) % 97n !== BigInt(d.slice(7, 9))) return null
  return { digitos: d, formatado, segmento: `${d[13]}.${d.slice(14, 16)}` }
}

/** Número bem formado que não é de ninguém (sequência 9999999 do ano 2001): serve para conferir a senha. */
export function cnjDeTeste(segmento: string): Cnj {
  const resto = `2001${segmento.replace('.', '')}0001`
  const dv = String(98n - (BigInt(`9999999${resto}`) * 100n) % 97n).padStart(2, '0')
  return lerCnj(`9999999${dv}${resto}`)!
}

export const pontosDoProcesso = (cnj: Cnj): PontoMni[] => PONTOS[cnj.segmento] ?? []
export const todosOsPontos = (): PontoMni[] => Object.values(PONTOS).flat()
