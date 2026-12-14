import type { DocumentCategory } from "@/lib/constants/status";

/**
 * Sugere o TIPO do documento pelo nome do arquivo (14/12/2026).
 *
 * Por quê: na produção, quase todo HISCON entrou como "Documento de
 * identificação" (o tipo que vinha marcado), e o orquestrador decide o primeiro
 * passo do caso pelo tipo. Agora, ao escolher o arquivo, o tipo é preenchido
 * pelo nome ("HISCON.pdf" → extrato do INSS, "RG frente.jpg" → identificação).
 * É só uma sugestão: a pessoa pode trocar, e se ela já escolheu o tipo à mão,
 * a sugestão não passa por cima.
 *
 * As regras vão da mais específica para a mais geral: "contrato social" antes
 * de "contrato", "extrato do INSS" antes de "extrato". Nome que não bate com
 * nada devolve null (o formulário mantém o que estava).
 */

/** Minúsculas, sem acento, com separadores (_ - . +) virando espaço. */
export function normalizeFileName(name: string): string {
  return ` ${name
    .replace(/\.[a-z0-9]{1,5}$/i, "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[_\-.+()[\]{},;]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()} `;
}

type Rule = [DocumentCategory, RegExp];

/** Nomes de banco que aparecem em nome de arquivo (palavra inteira). */
const BANCOS = String.raw`\b(banco|bradesco|itau|santander|caixa|cef|bb|banco do brasil|inbursa|pan|bmg|c6|daycoval|mercantil|safra|agibank|ole|banrisul|sicoob|sicredi|nubank|inter|picpay|crefisa|facta|paulista|cetelem|digio|master|bari|sabemi|capital consig)\b`;

// Cada padrão roda sobre o nome normalizado, com um espaço nas duas pontas
// (por isso " rg " casa a sigla sozinha e não "cargo").
const RULES: Rule[] = [
  // Extrato do INSS: HISCON (empréstimos) e HISCREN (créditos)
  ["BENEFIT_STATEMENT", /his ?con|his ?cren/],
  // "Extrato de empréstimo" COM nome de banco é documento do banco (demonstrativo do contrato), não o HISCON.
  ["LOAN_CONTRACT", new RegExp(`extrato (de |do |dos )?(emprestimo|consignado).*${BANCOS}|${BANCOS}.*extrato (de |do |dos )?(emprestimo|consignado)`)],
  ["BENEFIT_STATEMENT", /historico (de )?(emprestimo|consignado|credito)|extrato (de |do |dos )?(emprestimo|consignado|inss|beneficio)|meu inss|extrato previdenciario/],

  // Assinados no fim do fluxo (procuração, hipossuficiência, honorários)
  ["POWER_OF_ATTORNEY", /procuracao|substabelecimento|\bprocur\b/],
  ["HARDSHIP_DECLARATION", /hipossuficien|declaracao de pobreza|justica gratuita|gratuidade|\bhipo\b/],
  ["FEE_RECEIPT", /(recibo|comprovante|pix|pagamento|transferencia)( de| do| dos)? honorario|honorario.*(recibo|comprovante|pix|pago)/],

  // Empresa
  ["CORPORATE_DOCUMENTS", /contrato social|alteracao contratual|estatuto social|cartao (do )?cnpj|\bcnpj\b|requerimento de empresario|certificado mei|\bccmei\b|ata (de |da )?(assembleia|reuniao)/],

  // Processo
  ["ARCHIVE_CONFIRMATION", /arquivamento|arquivado|baixa definitiva/],
  ["COURT_DECISION", /sentenca|acordao|decisao|despacho|liminar|tutela (de urgencia|antecipada)|transito em julgado|certidao de transito/],
  ["PETITION", /peticao|\binicial\b|replica|contestacao|impugnacao|apelacao|recurso|embargos|agravo|contrarrazoes|manifestacao|\bminuta\b|\bautos\b|processo na integra|\bintegra\b/],

  // Contrato de honorários não tem tipo próprio: fica como "Outro" (e não vira contrato bancário)
  ["OTHER", /contrato (de )?honorario/],

  // Contrato com o banco (depois de "contrato social" e dos honorários)
  ["LOAN_CONTRACT", /contrato|\bccb\b|cedula de credito|termo de adesao|proposta de adesao|\bproposta\b|fatura (do |de )?cartao|cartao (rmc|rcc|consignado|beneficio)|\brmc\b|\brcc\b|portabilidade|refinanciamento/],

  // Renda
  ["INCOME_PROOF", /comprovante de renda|contracheque|contra cheque|holerite|\brenda\b|extrato de pagamento|demonstrativo de pagamento|imposto de renda|\birpf\b|declaracao de ir\b|carta de concessao|\bctps\b|carteira de trabalho|\bsalario\b/],

  // Endereço (contas de consumo costumam vir com o nome da concessionária)
  ["ADDRESS_PROOF", /residencia|endereco|comprovante de res|conta de (luz|agua|energia|gas|telefone|internet)|fatura (de |da )?(luz|agua|energia|gas|telefone|internet)|\b(luz|agua|energia|enel|light|cemig|copel|celesc|coelba|celpe|cosern|equatorial|energisa|neoenergia|sabesp|cedae|copasa|embasa|compesa|sanepar|corsan|caesb)\b/],

  // Identidade (siglas soltas: RG, CNH, CPF)
  ["IDENTIFICATION", /\b(rg|cnh|cpf|rne|crnm)\b|identidade|habilitacao|passaporte|documento (pessoal|com foto|de identificacao)|doc pessoal|carteira de motorista|\bcin\b|certidao de (nascimento|casamento)/],

  // Extrato de conta, relatório do Registrato/CCS
  ["BANK_STATEMENT", /extrato|registrato|\bccs\b|movimentacao (da )?conta|saldo/],
];

/** O tipo sugerido para um arquivo com este nome, ou null se nada bater. */
export function guessDocumentCategory(fileName: string): DocumentCategory | null {
  const name = normalizeFileName(fileName);
  if (!name.trim()) return null;
  for (const [category, pattern] of RULES) {
    if (pattern.test(name)) return category;
  }
  return null;
}
