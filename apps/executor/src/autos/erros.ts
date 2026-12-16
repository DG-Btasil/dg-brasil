/**
 * Motivos de os autos não virem. `AGUARDE` não é falha: o Legalmail trabalha em
 * segundo plano e o conector volta a olhar depois.
 */
export type CodigoAutos =
  | 'SEM_CREDENCIAL' | 'CREDENCIAL_RECUSADA' | 'INDISPONIVEL' | 'INCOMPLETO'
  | 'AGUARDE' | 'FORA_DO_LEGALMAIL' | 'SEM_SALDO' | 'ACIMA_DO_LIMITE' | 'LIMITE_DE_CHAMADAS' | 'CONFIG' | 'PDF'

export class ErroAutos extends Error {
  /** `pecas`: só no AGUARDE do Legalmail, quantas peças ele já tem. */
  constructor(readonly codigo: CodigoAutos, message: string, readonly pecas?: number) {
    super(message)
  }
}
