import { cnjFormatado } from '../ponte.js'

export interface Cnj {
  digitos: string
  formatado: string
  /** Justiça e tribunal: "8.19" = TJRJ. */
  segmento: string
}

/** Número CNJ conferido, com o dígito verificador (Resolução CNJ 65/2008, módulo 97). */
export function lerCnj(texto: string): Cnj | null {
  const formatado = cnjFormatado(texto.trim())
  if (!formatado) return null
  const d = formatado.replace(/\D/g, '')
  const semDv = d.slice(0, 7) + d.slice(9)
  if (98n - (BigInt(semDv) * 100n) % 97n !== BigInt(d.slice(7, 9))) return null
  return { digitos: d, formatado, segmento: `${d[13]}.${d.slice(14, 16)}` }
}
