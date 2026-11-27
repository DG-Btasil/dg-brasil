import type { LegalDocumentType } from "./types";

/**
 * Documentos legais exigidos e a versão VIGENTE de cada um. Fonte única: a
 * aplicação inteira pergunta aqui (tela de aceite em /termos e página pública
 * em /privacidade). Nova versão (mudar `version`) = novo aceite obrigatório
 * para todos no próximo acesso (user_legal_acceptances é append-only e guarda
 * a versão aceita).
 *
 * Versão 1.0: texto definitivo redigido em 26/11/2026 para a aprovação da
 * advogada responsável. Só publicar depois dessa aprovação.
 */
export interface LegalSection {
  heading?: string;
  paragraphs: string[];
}

export interface LegalDocument {
  type: LegalDocumentType;
  version: string;
  title: string;
  /** true = texto de rascunho; a tela mostra um aviso acima do documento. */
  provisional: boolean;
  sections: LegalSection[];
}

/** Quem responde pelo DG Brasil. Dados públicos da sociedade (OAB e Receita). */
export const LEGAL_CONTROLLER = {
  name: "BARBARA CARDOSO SOCIEDADE INDIVIDUAL DE ADVOCACIA",
  tradeName: "Barbara Cardoso Advocacia",
  cnpj: "60.901.175/0001-00",
  oabRegistration: "OAB/RJ RS.003.821/2025",
  address: "Estrada União e Indústria, n.º 10337, Sala 117, Itaipava, Petrópolis/RJ, CEP 25.730-736",
  dpoName: "Barbara Amaral Cardoso",
  privacyEmail: "barbaracardosoadvocacia@outlook.com",
} as const;

const C = LEGAL_CONTROLLER;
const QUEM = `${C.name}, inscrita no CNPJ sob o n.º ${C.cnpj} e registrada na ${C.oabRegistration}, com sede na ${C.address}`;

export const LEGAL_DOCUMENTS: readonly LegalDocument[] = [
  {
    type: "TERMS_OF_USE",
    version: "1.0",
    title: "Termos de Uso do DG Brasil",
    provisional: false,
    sections: [
      {
        heading: "1. O que é o DG Brasil",
        paragraphs: [
          `O DG Brasil é o sistema interno de trabalho da ${QUEM} (o "Escritório").`,
          "Nele a equipe do Escritório e os escritórios parceiros autorizados cuidam de clientes, casos, processos, prazos, documentos, financeiro e do trabalho dos agentes de inteligência artificial do Escritório. O sistema não é vendido nem oferecido ao público.",
        ],
      },
      {
        heading: "2. Acesso",
        paragraphs: [
          "O acesso é feito só por convite do Escritório. Ele é pessoal e intransferível, e exige senha e verificação em duas etapas.",
          "Você mantém a senha e o segundo fator em sigilo e avisa o Escritório na hora se perder o celular, se suspeitar que alguém usou a sua conta ou se notar qualquer acesso estranho.",
          "O Escritório pode suspender ou encerrar um acesso a qualquer momento, em especial quando o vínculo profissional termina ou quando houver uso em desacordo com estes Termos.",
        ],
      },
      {
        heading: "3. O que cada perfil vê",
        paragraphs: [
          "Cada perfil vê apenas o que a sua função exige. O escritório parceiro vê os clientes e os casos que encaminhou e o que o Escritório liberou para ele. A permissão é conferida pelo próprio banco de dados, a cada consulta.",
        ],
      },
      {
        heading: "4. Uso permitido",
        paragraphs: [
          "Você usa o DG Brasil apenas para as atividades do seu vínculo profissional com o Escritório ou com o parceiro.",
          "Não é permitido: copiar, baixar ou exportar dados além do necessário para a tarefa; levar dados de clientes para contas, aplicativos ou ferramentas pessoais, inclusive ferramentas de inteligência artificial, e-mail pessoal e armazenamento em nuvem pessoal; tentar ver ou alterar o que o seu perfil não permite; contornar qualquer medida de segurança; cadastrar dado de pessoa que não tenha relação com um caso.",
        ],
      },
      {
        heading: "5. Quem cadastra responde pelo cadastro",
        paragraphs: [
          "Quem cadastra um cliente, um documento ou um caso confere que os dados estão corretos e que eles foram obtidos de forma legítima, para a prestação do serviço jurídico.",
          "O escritório parceiro que encaminha um caso garante que o cliente sabe que o caso será conduzido em conjunto com o Escritório e que os dados enviados são os necessários para isso.",
        ],
      },
      {
        heading: "6. Agentes de inteligência artificial e revisão humana",
        paragraphs: [
          "Os agentes de inteligência artificial do Escritório preparam análises, minutas e propostas. Nada do que um agente entrega produz efeito sozinho: tudo vai para Revisões, e só a aprovação de um advogado ou de uma advogada do Escritório faz o trabalho valer.",
          "O conteúdo preparado por um agente pode conter erros. A responsabilidade técnica pela peça, pelo cálculo e pelo prazo é de quem aprova, que confere o resultado antes de usá-lo.",
        ],
      },
      {
        heading: "7. Registros",
        paragraphs: [
          "O DG Brasil registra quem abriu a ficha de cada cliente, quem baixou ou exportou cada documento, toda criação, alteração e exclusão, e o aceite destes documentos (versão, data, endereço IP e navegador).",
          "Esses registros servem à segurança, à auditoria e à defesa de direitos. Eles não podem ser alterados nem apagados pelos usuários.",
        ],
      },
      {
        heading: "8. Disponibilidade e fontes públicas",
        paragraphs: [
          "O Escritório trabalha para manter o sistema disponível, mas não garante funcionamento sem interrupções.",
          "Publicações e andamentos vêm de fontes públicas, como o Diário de Justiça Eletrônico Nacional e o DataJud do Conselho Nacional de Justiça, que podem atrasar ou falhar. O sistema ajuda no controle, e não dispensa a conferência no tribunal.",
        ],
      },
      {
        heading: "9. Propriedade do Escritório",
        paragraphs: [
          "Os modelos, as teses, os textos, os agentes, os métodos de trabalho e o próprio sistema pertencem ao Escritório e são confidenciais. O acesso não transfere nenhum direito sobre eles.",
        ],
      },
      {
        heading: "10. Fim do acesso",
        paragraphs: [
          "Quando o vínculo termina, o acesso é encerrado. O que a pessoa fez no sistema continua registrado em nome dela, e o dever de sigilo continua valendo.",
        ],
      },
      {
        heading: "11. Mudanças nestes Termos",
        paragraphs: [
          "Quando estes Termos mudarem, a nova versão aparece no próximo acesso e precisa ser aceita para continuar usando o sistema.",
        ],
      },
      {
        heading: "12. Lei aplicável e foro",
        paragraphs: [
          "Estes Termos seguem a lei brasileira. Fica eleito o foro da Comarca de Petrópolis/RJ para resolver qualquer questão sobre eles.",
        ],
      },
    ],
  },
  {
    type: "PRIVACY_POLICY",
    version: "1.0",
    title: "Política de Privacidade (LGPD)",
    provisional: false,
    sections: [
      {
        paragraphs: [
          "Esta Política explica quais dados pessoais o DG Brasil trata, para quê, com quem eles são compartilhados e como cada pessoa exerce os seus direitos, nos termos da Lei Geral de Proteção de Dados Pessoais (Lei n.º 13.709/2018, a LGPD).",
        ],
      },
      {
        heading: "1. Quem é o controlador",
        paragraphs: [
          `O controlador dos dados tratados no DG Brasil é a ${QUEM}.`,
          "Nos casos encaminhados por um escritório parceiro, o parceiro também é controlador dos dados que coletou do próprio cliente e os compartilha com o Escritório para a condução conjunta do caso.",
        ],
      },
      {
        heading: "2. Encarregado e canal de contato",
        paragraphs: [
          `Encarregada pelo tratamento de dados pessoais: ${C.dpoName}. Pedidos, dúvidas e reclamações sobre dados pessoais vão para o e-mail ${C.privacyEmail}, com o assunto "Dados pessoais".`,
        ],
      },
      {
        heading: "3. Dados de quem usa o sistema",
        paragraphs: [
          "Da equipe do Escritório e das pessoas dos parceiros, o DG Brasil guarda: nome, e-mail, como a pessoa prefere ser chamada, cargo, telefone, cidade e UF onde trabalha e número de inscrição na OAB, quando houver.",
          "Só se a pessoa informar, guarda também o gênero, para tratá-la corretamente nos textos do sistema, e a data de nascimento, para o aviso de aniversário à equipe. Os dois são opcionais e podem ser alterados ou apagados a qualquer momento em Meu perfil.",
          "Guarda ainda os dados de acesso: datas de entrada e saída, sessões abertas, endereço IP e navegador, o registro do fator de verificação em duas etapas (nunca o código) e o histórico de ações.",
          "O sistema não pede CPF, endereço residencial nem documento pessoal de quem o usa.",
        ],
      },
      {
        heading: "4. Dados de clientes e de outras pessoas",
        paragraphs: [
          "Dos clientes, o DG Brasil trata os dados necessários ao serviço jurídico: nome, CPF ou CNPJ, RG, data de nascimento, estado civil, profissão, telefones, e-mails e endereços; documentos como identidade, comprovante de residência, extratos do INSS (HISCON e HISCREN), contracheques, contratos bancários, procuração e contrato de honorários; dados dos processos, como partes, publicações, andamentos e prazos; e dados financeiros da relação com o Escritório, como honorários e recebimentos.",
          "Também aparecem nos documentos e nos processos dados de outras pessoas, como a parte contrária, representantes e sócios de clientes pessoas jurídicas.",
          "Dados sensíveis: quando o caso exige, o sistema guarda dados de saúde, como laudos, atestados e o CID de benefícios por incapacidade e de benefício assistencial. Eles são usados só para a defesa do direito do cliente.",
          "Crianças e adolescentes: em benefícios de menores, os dados da criança ou do adolescente são tratados no seu melhor interesse, para a defesa do benefício, como prevê o art. 14 da LGPD.",
        ],
      },
      {
        heading: "5. Para que os dados são usados e com que base legal",
        paragraphs: [
          "Prestar o serviço jurídico contratado pelo cliente: execução de contrato (art. 7º, V, da LGPD).",
          "Propor e acompanhar ações e defender direitos em processo judicial, administrativo ou arbitral: exercício regular de direitos (art. 7º, VI, e, para dados sensíveis, art. 11, II, d).",
          "Cumprir obrigações legais e regulatórias, como as do Estatuto da Advocacia e as fiscais: cumprimento de obrigação legal (art. 7º, II, e art. 11, II, a).",
          "Controlar acessos, garantir a segurança, manter a auditoria e prevenir fraudes: legítimo interesse do Escritório (art. 7º, IX), sempre com o mínimo de dados necessário.",
          "Gênero e data de nascimento de quem usa o sistema: consentimento (art. 7º, I), que pode ser retirado em Meu perfil.",
          "O Escritório não vende dados pessoais e não os usa para publicidade. Nenhuma decisão com efeito jurídico sobre uma pessoa é tomada só por meio automatizado: o trabalho dos agentes sempre passa pela revisão de um advogado.",
        ],
      },
      {
        heading: "6. Inteligência artificial",
        paragraphs: [
          "Os agentes de inteligência artificial do Escritório rodam no computador do Escritório e leem apenas o caso em que estão trabalhando. O modelo de linguagem é fornecido pela Anthropic, PBC, nos Estados Unidos.",
          "Dados de clientes só são enviados ao provedor de inteligência artificial sob contrato comercial em que ele atua como operador do Escritório, é proibido de usar os dados para treinar modelos e guarda o conteúdo por prazo limitado. Dados de saúde e de crianças só vão ao agente quando a peça precisar deles.",
        ],
      },
      {
        heading: "7. Com quem os dados são compartilhados",
        paragraphs: [
          "Com prestadores que tratam dados em nome do Escritório (operadores): Supabase, que guarda o banco de dados e os arquivos em São Paulo; Vercel, que hospeda o site, com processamento em São Paulo; Google, pelo Google Drive, onde ficam as pastas dos clientes; Anthropic, nas condições da seção 6; e o provedor do e-mail do Escritório. Cada um recebe só o necessário para o serviço que presta.",
          "Com órgãos públicos, quando o serviço exige: Poder Judiciário, INSS e Receita Federal, inclusive a consulta de CPF e CNPJ por meio do Serpro, quando habilitada.",
          "Com o escritório parceiro que encaminhou o caso, apenas os dados desse caso.",
          "Com autoridades, quando houver obrigação legal ou ordem judicial.",
        ],
      },
      {
        heading: "8. Transferência internacional",
        paragraphs: [
          "Alguns operadores são empresas com sede nos Estados Unidos, e parte do tratamento pode ocorrer fora do Brasil, como o processamento pela Anthropic e o armazenamento no Google Drive. Essas transferências seguem o art. 33 da LGPD e a Resolução CD/ANPD n.º 19/2024, por cláusulas contratuais ou pelas demais hipóteses previstas na lei.",
        ],
      },
      {
        heading: "9. Por quanto tempo os dados são guardados",
        paragraphs: [
          "Os dados ficam guardados enquanto durar a relação com o cliente ou com quem usa o sistema e, depois disso, pelo tempo necessário para cumprir obrigações legais, preservar o registro da atuação profissional e defender direitos, inclusive durante os prazos de prescrição.",
          "O texto dos pedidos feitos aos agentes é apagado sozinho depois de 180 dias. Os registros de acesso e de auditoria são mantidos para segurança e defesa de direitos.",
          "Vencidos os prazos, os dados são eliminados ou anonimizados, salvo quando a lei permitir guardá-los (art. 16 da LGPD).",
        ],
      },
      {
        heading: "10. Segurança",
        paragraphs: [
          "O DG Brasil usa verificação em duas etapas obrigatória, permissão por perfil conferida pelo banco de dados, arquivos privados que só se abrem por link temporário, registro de quem acessa dado pessoal e conexão criptografada.",
          "Se houver um incidente de segurança que possa causar risco ou dano relevante, o Escritório comunica a Autoridade Nacional de Proteção de Dados (ANPD) e as pessoas afetadas, como manda o art. 48 da LGPD.",
        ],
      },
      {
        heading: "11. Seus direitos",
        paragraphs: [
          "Toda pessoa cujos dados estejam no DG Brasil pode pedir: a confirmação de que há tratamento; o acesso aos dados; a correção de dados incompletos, errados ou desatualizados; a anonimização, o bloqueio ou a eliminação de dados desnecessários ou tratados em desacordo com a lei; a portabilidade; a informação sobre com quem os dados foram compartilhados; e a revisão do consentimento, quando ele for a base do tratamento (art. 18 da LGPD).",
          `O pedido é feito pelo canal da seção 2. O Escritório confere a identidade de quem pede antes de responder. Alguns pedidos podem ser atendidos em parte, quando o dado precisar ser mantido por obrigação legal, pelo sigilo profissional ou para a defesa de direitos em processo.`,
          "Quem não ficar satisfeito com a resposta pode reclamar à ANPD.",
        ],
      },
      {
        heading: "12. Cookies",
        paragraphs: [
          "O DG Brasil usa apenas os cookies necessários para manter a sessão de quem entrou e para a opção Lembrar de mim. Não há cookies de publicidade nem de análise de navegação.",
        ],
      },
      {
        heading: "13. Mudanças nesta Política",
        paragraphs: [
          "Quando esta Política mudar, a nova versão aparece no próximo acesso para aceite e fica publicada na página de privacidade do DG Brasil.",
        ],
      },
    ],
  },
  {
    type: "CONFIDENTIALITY",
    version: "1.0",
    title: "Termo de Confidencialidade",
    provisional: false,
    sections: [
      {
        heading: "1. O que é confidencial",
        paragraphs: [
          "É confidencial tudo o que você vê ou faz no DG Brasil: dados de clientes e de outras pessoas, casos, estratégias, documentos, peças, cálculos, teses, modelos, agentes, informações financeiras e informações dos escritórios parceiros.",
        ],
      },
      {
        heading: "2. Sigilo profissional",
        paragraphs: [
          "As informações dos clientes são protegidas pelo sigilo profissional da advocacia (Lei n.º 8.906/1994, art. 7º, II, e Código de Ética e Disciplina da OAB, arts. 35 a 38). Quem não é advogado ou advogada também se obriga ao mesmo sigilo por este Termo.",
        ],
      },
      {
        heading: "3. Seus compromissos",
        paragraphs: [
          "Usar as informações só para o seu trabalho no caso.",
          "Não divulgar, não copiar, não fotografar a tela e não encaminhar informações a quem não faz parte do caso.",
          "Não colocar dados de clientes em contas, aplicativos ou ferramentas pessoais, inclusive de inteligência artificial, e-mail pessoal e armazenamento em nuvem pessoal.",
          "Manter o computador e o celular com bloqueio de tela e não deixar a sessão aberta em equipamento de outra pessoa.",
          "Apagar as cópias locais que não forem mais necessárias.",
        ],
      },
      {
        heading: "4. Incidentes",
        paragraphs: [
          "Avisar o Escritório imediatamente de qualquer suspeita de vazamento, acesso indevido, perda ou furto de equipamento com acesso ao DG Brasil.",
        ],
      },
      {
        heading: "5. Duração e descumprimento",
        paragraphs: [
          "Este compromisso vale durante o acesso e continua depois que ele termina, sem prazo final.",
          "O descumprimento leva ao encerramento do acesso e pode gerar responsabilidade civil, disciplinar e penal, inclusive pelo crime de violação de segredo profissional (art. 154 do Código Penal).",
        ],
      },
    ],
  },
];

export function currentLegalVersion(type: LegalDocumentType): string {
  const doc = LEGAL_DOCUMENTS.find((d) => d.type === type);
  if (!doc) throw new Error(`Documento legal desconhecido: ${type}`);
  return doc.version;
}

/** Documentos cuja versão vigente ainda não foi aceita. */
export function pendingLegalDocuments(
  accepted: readonly { document_type: string; document_version: string }[],
): LegalDocumentType[] {
  return LEGAL_DOCUMENTS.filter(
    (doc) => !accepted.some((a) => a.document_type === doc.type && a.document_version === doc.version),
  ).map((doc) => doc.type);
}
