export type SourceAccess = 'PUBLIC' | 'INSTITUTIONAL';
export type SourceIntegrationState = 'ACTIVE' | 'CREDENTIAL_REQUIRED' | 'PILOT_REQUIRED' | 'ACCESS_BLOCKED';

export interface InstitutionalSourceCatalogItem {
  id:
    | 'PDDEINFO'
    | 'SIGEF_EXTRATO'
    | 'SIGEF_LIBERACOES'
    | 'SIGEF_EXTRATOS_PUBLICOS'
    | 'BB_GESTAO_AGIL'
    | 'PORTAL_TRANSPARENCIA'
    | 'CGU_PUBLIC_DOCUMENTS'
    | 'SIGPC_PUBLICO'
    | 'FNDE_OLINDA_FINANCEIRO'
    | 'FNDE_DADOS_ABERTOS'
    | 'PDDE_MONITORING_PANELS'
    | 'FNDE_ANTONIETA_REPASSES'
    | 'FNDE_ANTONIETA_PRODUCTS'
    | 'SIGPC_AGIL';
  label: string;
  authority: string;
  access: SourceAccess;
  integrationState: SourceIntegrationState;
  purpose: string;
  capabilities: string[];
}

export interface InstitutionalDataProduct {
  id:
    | 'PDDEINFO_REPASSES_2026'
    | 'PDDEINFO_PUBLIC_REPORTS_2026'
    | 'SIGEF_MOVIMENTACOES_2026'
    | 'SIGEF_LIBERACOES_2026'
    | 'SIGEF_EXTRATOS_PUBLICOS_2026'
    | 'BB_GESTAO_AGIL_MOVIMENTACOES_2026'
    | 'PORTAL_TRANSPARENCIA_DOCUMENTOS_2026'
    | 'CGU_PUBLIC_DOCUMENTS_2026'
    | 'SIGPC_PUBLICO_PRESTACAO_2026'
    | 'FNDE_OLINDA_FINANCEIRO_2026'
    | 'FNDE_DADOS_ABERTOS_CONTROLE_2026'
    | 'PDDE_MONITORING_PANELS_CONTROLE_2026'
    | 'FNDE_ANTONIETA_CONTROLE_2026'
    | 'FNDE_ANTONIETA_PRODUCTS_2026'
    | 'SIGPC_AGIL_CONTROLE_2026'
    | 'PDDEINFO_DISCOVERY_2027';
  label: string;
  sourceId: InstitutionalSourceCatalogItem['id'];
  fiscalYear: 2026 | 2027;
  state: SourceIntegrationState;
  purpose: string;
}

/**
 * Catálogo de capacidades do produto. Ele separa fonte descoberta de fonte
 * efetivamente integrada. "PILOT_REQUIRED" nunca pode ser apresentado como
 * cobertura corrente e "ACCESS_BLOCKED" nunca pode ser convertido em dado
 * vazio ou regularidade presumida.
 */
export const SOURCE_CATALOG: InstitutionalSourceCatalogItem[] = [
  {
    id: 'PDDEINFO',
    label: 'PDDEInfo',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'ACTIVE',
    purpose: 'Programação e pagamento por custeio/capital, cadastro e mandato da UEx, contas e ocorrências, abertura de conta, suspensões, atendimento, prestação de contas e saldos publicados no PDDEInfo.',
    capabilities: [
      'PROGRAMMED_TRANSFERS',
      'PROGRAMMED_COST_CAPITAL',
      'PAID_INFORMED',
      'PAID_COST_CAPITAL',
      'TRANSFER_ADJUSTMENTS',
      'CURRENT_ACCOUNT',
      'REPORTED_BALANCE',
      'REPORTED_INVESTMENT_BALANCE',
      'SCHOOL_CNPJ',
      'SCHOOL_STUDENT_COUNT',
      'REGISTRATION_STATUS',
      'MANDATE_STATUS',
      'ACCOUNT_OCCURRENCE',
      'ACCOUNT_OPENING_STATUS',
      'SUSPENSION_REASON',
      'PAYMENT_ORDER_DATE',
      'ACCOUNTING_STATUS',
      'PAYMENT_SUSPENSION_STATUS',
      'PUBLIC_ATTENDANCE_REPORT',
      'PUBLIC_REGISTRATION_REPORT',
      'PUBLIC_ACCOUNT_OPENING_REPORT',
      'PUBLIC_SUSPENSION_REPORT',
      'PUBLIC_ACCOUNTING_REPORT',
      'PUBLIC_BALANCE_REPORT',
    ],
  },
  {
    id: 'SIGEF_EXTRATO',
    label: 'SIGEF Web - Extrato de Conta Corrente',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'ACTIVE',
    purpose: 'Movimentações bancárias publicadas no SIGEF, com histórico, documento e contraparte quando disponíveis. A cobertura retornada precisa ser comparada com liberações posteriores para detectar defasagem da própria fonte.',
    capabilities: [
      'BANK_TRANSACTIONS',
      'COUNTERPARTY',
      'BANK_DOCUMENT',
      'ACCOUNT_FILTER',
      'PROGRAM_FILTER',
    ],
  },
  {
    id: 'SIGEF_LIBERACOES',
    label: 'SIGEF Web - Liberação de Recursos',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'ACTIVE',
    purpose: 'Segunda evidência para ordem bancária, data e conta destinatária. A implementação existe e deve ser acionada prioritariamente quando um pagamento informado não possui evidência bancária suficiente.',
    capabilities: [
      'PAYMENT_ORDER',
      'PAYMENT_ORDER_DATE',
      'DESTINATION_ACCOUNT',
      'TRANSFER_AMOUNT',
      'PROGRAM_FILTER',
      'CNPJ_FILTER',
    ],
  },
  {
    id: 'SIGEF_EXTRATOS_PUBLICOS',
    label: 'SIGEF Web - Extratos > Consultas Gerais',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'PILOT_REQUIRED',
    purpose: 'Rota pública adicional do SIGEF para geração de extratos por exercício, programa e período. Em 04/09/2026 o índice público anunciou o programa 02 (PDDE) para 2026. A descarga consolidada só poderá ser integrada após prova reproduzível sem contornar CAPTCHA ou outro controle de acesso.',
    capabilities: [
      'BANK_EXTRACT_EXPORT',
      'DATE_RANGE_FILTER',
      'PROGRAM_FILTER',
      'FISCAL_YEAR_FILTER',
      'PUBLIC_PROGRAM_DISCOVERY',
    ],
  },
  {
    id: 'BB_GESTAO_AGIL',
    label: 'BB Gestão Ágil',
    authority: 'Banco do Brasil / FNDE',
    access: 'INSTITUTIONAL',
    integrationState: 'CREDENTIAL_REQUIRED',
    purpose: 'Fonte institucional histórica para movimentações tempestivas. A Resolução CD/FNDE 20/2026 mantém as UEx no BB Gestão Ágil; SiGPC Ágil atende EEx/EM no escopo divulgado. Não há credencial nem integração de movimentações tempestivas configurada.',
    capabilities: [
      'BANK_TRANSACTIONS',
      'CNPJ_FILTER',
      'PROGRAM_FILTER',
      'DATE_RANGE_FILTER',
      'CREDIT_DEBIT_FILTER',
      'BENEFICIARY_FILTER',
      'CATEGORY_FILTER',
      'SUBCATEGORY_FILTER',
      'XLSX_EXPORT',
    ],
  },
  {
    id: 'PORTAL_TRANSPARENCIA',
    label: 'API de Dados do Portal da Transparência',
    authority: 'Controladoria-Geral da União',
    access: 'PUBLIC',
    integrationState: 'CREDENTIAL_REQUIRED',
    purpose: 'Validação independente de documentos de despesa e recursos recebidos por favorecido, usando CNPJ da UEx e dados SIAFI publicados.',
    capabilities: [
      'FAVORED_CNPJ_FILTER',
      'EXPENSE_DOCUMENTS',
      'PAYMENT_DOCUMENTS',
      'RECEIVED_RESOURCES',
      'SIAFI_DOCUMENT_REFERENCE',
      'FISCAL_YEAR_FILTER',
    ],
  },
  {
    id: 'CGU_PUBLIC_DOCUMENTS', label: 'Portal da Transparência — documentos diários',
    authority: 'Controladoria-Geral da União', access: 'PUBLIC', integrationState: 'ACTIVE',
    purpose: 'Verificação documental complementar do snapshot: ordem, CNPJ do favorecido final, data e valor. Downloads públicos sem chave, com proveniência por lote; não comprova crédito ou saldo.',
    capabilities: ['PAYMENT_DOCUMENTS','FINAL_CREDITOR_LIST','PAYMENT_ORDER_DATE','SIAFI_DOCUMENT_REFERENCE','FISCAL_YEAR_FILTER'],
  },
  {
    id: 'SIGPC_PUBLICO',
    label: 'SiGPC - Acesso Público',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'PILOT_REQUIRED',
    purpose: 'Segunda evidência independente para situação de prestação de contas. O acesso público oficial existe, mas a automação deve respeitar proteções/WAF e só será ativada após piloto reproduzível sem contorno de bloqueios.',
    capabilities: ['ACCOUNTING_STATUS', 'UEX_QUERY'],
  },
  {
    id: 'FNDE_OLINDA_FINANCEIRO',
    label: 'Olinda/FNDE - PDDE Consulta Escola Financeiro',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'ACCESS_BLOCKED',
    purpose: 'API oficial cujo metadado expõe banco, agência, conta, valor/data de pagamento e os campos DT_REC_DISPONIVEL_CONTA e REC_DISPONIVEL_CONTA. Em 26/12/2026 o metadado respondeu HTTP200, mas os dados retornaram HTTP500 ORA-04063 (view com erro); não participa de conclusões.',
    capabilities: [
      'CURRENT_ACCOUNT',
      'PAID_INFORMED',
      'PAYMENT_ORDER_DATE',
      'AVAILABLE_ACCOUNT_RESOURCE_DATE',
      'AVAILABLE_ACCOUNT_RESOURCE',
      'SCHOOL_QUERY',
    ],
  },
  {
    id: 'FNDE_DADOS_ABERTOS',
    label: 'Dados Abertos FNDE / catálogo federal',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'PILOT_REQUIRED',
    purpose: 'Controle secundário para execução, escolas atendidas, saldos e regularidade. O catálogo oficial descreve execução financeira e saldos de contas do PDDE Básico com periodicidade mensal, mas a ativação depende de acesso estável ao arquivo e comprovação de cobertura de 2026.',
    capabilities: ['FINANCIAL_EXECUTION', 'SCHOOL_COVERAGE', 'BALANCE_HISTORY', 'ACCOUNTING_STATUS'],
  },
  {
    id: 'PDDE_MONITORING_PANELS',
    label: 'Painéis oficiais PDDE Total / Básico / Ações Integradas',
    authority: 'FNDE',
    access: 'PUBLIC',
    integrationState: 'PILOT_REQUIRED',
    purpose: 'Controle secundário de cadastro, atendimento, repasses previstos/realizados, execução e prestação. Depende de uma rota de exportação estável e auditável antes de integrar conclusões.',
    capabilities: ['PROGRAMMED_TRANSFERS', 'PAID_INFORMED', 'FINANCIAL_EXECUTION', 'ACCOUNTING_STATUS'],
  },
  {
    id: 'FNDE_ANTONIETA_REPASSES',
    label: 'Plataforma Antonieta de Barros — tabela de repasses',
    authority: 'FNDE', access: 'PUBLIC', integrationState: 'PILOT_REQUIRED',
    purpose: 'Controle agregado por município, programa e competência; não demonstra INEP, CNPJ UEx, ordem bancária ou crédito escolar.',
    capabilities: ['MUNICIPAL_AGGREGATE_CONTROL'],
  },
  {
    id: 'FNDE_ANTONIETA_PRODUCTS',
    label: 'Plataforma Antonieta de Barros — produtos de dados',
    authority: 'FNDE', access: 'PUBLIC', integrationState: 'PILOT_REQUIRED',
    purpose: 'Produtos 24, 59, 66 e 70: sondagem de metadados e piloto de conteúdo separado. Produtos 66/70 validados anteriormente cobrem 2025, não 2026.',
    capabilities: ['ARTIFACT_METADATA', 'HISTORICAL_DATA_CONTROL'],
  },
  {
    id: 'SIGPC_AGIL',
    label: 'SiGPC Ágil — escopo EEx/EM',
    authority: 'FNDE', access: 'PUBLIC', integrationState: 'PILOT_REQUIRED',
    purpose: 'Portal oficial e painel público; cobertura das UEx municipais da carteira não demonstrada. Não substitui BB Gestão Ágil para UEx.',
    capabilities: ['EEX_EM_ACCOUNTING_CONTROL'],
  },
];

export const DATA_PRODUCT_CATALOG: InstitutionalDataProduct[] = [
  {
    id: 'PDDEINFO_REPASSES_2026',
    label: 'Repasses e situação informada no PDDEInfo - 2026',
    sourceId: 'PDDEINFO',
    fiscalYear: 2026,
    state: 'ACTIVE',
    purpose: 'Base programática do monitoramento: valores programados e pagos com composição custeio/capital, ajustes, ações, parcelas, contas e ocorrências.',
  },
  {
    id: 'PDDEINFO_PUBLIC_REPORTS_2026',
    label: 'Relatórios públicos complementares do PDDEInfo - 2026',
    sourceId: 'PDDEINFO',
    fiscalYear: 2026,
    state: 'ACTIVE',
    purpose: 'Atendimento, quantidade de alunos, cadastro/mandato, abertura de conta, suspensões e seus motivos, situação de prestação de contas e saldos bancários/aplicados com cobertura temporal explícita.',
  },
  {
    id: 'SIGEF_MOVIMENTACOES_2026',
    label: 'Movimentações publicadas no SIGEF - 2026',
    sourceId: 'SIGEF_EXTRATO',
    fiscalYear: 2026,
    state: 'ACTIVE',
    purpose: 'Movimentações bancárias públicas usadas para conciliação e acompanhamento do exercício.',
  },
  {
    id: 'SIGEF_LIBERACOES_2026',
    label: 'Liberações públicas do SIGEF - 2026',
    sourceId: 'SIGEF_LIBERACOES',
    fiscalYear: 2026,
    state: 'ACTIVE',
    purpose: 'Confirma ordem bancária e conta destinatária e serve como escalonamento quando o PDDEInfo informa pagamento sem evidência bancária suficiente.',
  },
  {
    id: 'SIGEF_EXTRATOS_PUBLICOS_2026',
    label: 'Extratos públicos gerais do SIGEF - 2026',
    sourceId: 'SIGEF_EXTRATOS_PUBLICOS',
    fiscalYear: 2026,
    state: 'PILOT_REQUIRED',
    purpose: 'Candidato público adicional para extratos consolidados por período e programa. Só passa a integrar conclusões quando a descarga e a granularidade forem reproduzíveis sem burlar controles do portal.',
  },
  {
    id: 'BB_GESTAO_AGIL_MOVIMENTACOES_2026',
    label: 'Movimentações BB Gestão Ágil - 2026',
    sourceId: 'BB_GESTAO_AGIL',
    fiscalYear: 2026,
    state: 'CREDENTIAL_REQUIRED',
    purpose: 'Produto de dados preparado conceitualmente para reduzir a defasagem do SIGEF após credenciamento institucional.',
  },
  {
    id: 'PORTAL_TRANSPARENCIA_DOCUMENTOS_2026',
    label: 'Documentos e recursos recebidos no Portal da Transparência - 2026',
    sourceId: 'PORTAL_TRANSPARENCIA',
    fiscalYear: 2026,
    state: 'CREDENTIAL_REQUIRED',
    purpose: 'Validação independente por CNPJ da UEx de pagamentos/documentos SIAFI e recursos federais recebidos.',
  },
  {
    id: 'CGU_PUBLIC_DOCUMENTS_2026',
    label: 'Corroboração documental CGU — 2026',
    sourceId: 'CGU_PUBLIC_DOCUMENTS', fiscalYear: 2026, state: 'ACTIVE',
    purpose: 'Observações por CNPJ, ordem, data, valor e documento/lista, vinculadas ao snapshot publicado; falha ou atraso não altera fatos financeiros.',
  },
  {
    id: 'SIGPC_PUBLICO_PRESTACAO_2026',
    label: 'Situação pública de prestação no SiGPC - 2026',
    sourceId: 'SIGPC_PUBLICO',
    fiscalYear: 2026,
    state: 'PILOT_REQUIRED',
    purpose: 'Segunda evidência para prestação de contas, sem substituir a observação original do PDDEInfo.',
  },
  {
    id: 'FNDE_OLINDA_FINANCEIRO_2026',
    label: 'Recurso disponível em conta na API Olinda/FNDE - 2026',
    sourceId: 'FNDE_OLINDA_FINANCEIRO',
    fiscalYear: 2026,
    state: 'ACCESS_BLOCKED',
    purpose: 'Candidato oficial para data e valor de recurso disponível em conta. Não integra cálculo nem diagnóstico enquanto a consulta de dados permanecer quebrada no servidor do FNDE.',
  },
  {
    id: 'FNDE_DADOS_ABERTOS_CONTROLE_2026',
    label: 'Dados Abertos FNDE como controle - 2026',
    sourceId: 'FNDE_DADOS_ABERTOS',
    fiscalYear: 2026,
    state: 'PILOT_REQUIRED',
    purpose: 'Backfill/controle condicionado à comprovação de que o recurso consultado realmente cobre o período de 2026.',
  },
  {
    id: 'PDDE_MONITORING_PANELS_CONTROLE_2026',
    label: 'Painéis oficiais do PDDE como controle - 2026',
    sourceId: 'PDDE_MONITORING_PANELS',
    fiscalYear: 2026,
    state: 'PILOT_REQUIRED',
    purpose: 'Controle secundário dos principais indicadores após comprovação de exportação estável e granularidade por escola/UEx.',
  },
  {
    id: 'FNDE_ANTONIETA_CONTROLE_2026',
    label: 'Antonieta de Barros — controle municipal 2026',
    sourceId: 'FNDE_ANTONIETA_REPASSES', fiscalYear: 2026, state: 'PILOT_REQUIRED',
    purpose: 'Somente comparação de agregados; não identifica repasse nem saldo de UEx.',
  },
  {
    id: 'FNDE_ANTONIETA_PRODUCTS_2026',
    label: 'Antonieta de Barros — investigação de cobertura 2026',
    sourceId: 'FNDE_ANTONIETA_PRODUCTS', fiscalYear: 2026, state: 'PILOT_REQUIRED',
    purpose: 'Metadados não demonstram exercício ou cobertura do arquivo. Exige conteúdo e identidade reproduzíveis.',
  },
  {
    id: 'SIGPC_AGIL_CONTROLE_2026',
    label: 'SiGPC Ágil — controle de escopo 2026',
    sourceId: 'SIGPC_AGIL', fiscalYear: 2026, state: 'PILOT_REQUIRED',
    purpose: 'Não demonstra granularidade/cobertura das UEx municipais.',
  },
  {
    id: 'PDDEINFO_DISCOVERY_2027',
    label: 'PDDEInfo — descoberta segregada de 2027',
    sourceId: 'PDDEINFO', fiscalYear: 2027, state: 'PILOT_REQUIRED',
    purpose: 'Sondas de destinação e estrutura do Atendimento municipal; não ativa coleta, conciliação ou snapshot 2027.',
  },
];
