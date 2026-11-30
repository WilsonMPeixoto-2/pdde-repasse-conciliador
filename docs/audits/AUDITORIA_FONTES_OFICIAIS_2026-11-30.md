# Modernização das fontes oficiais — 30/11/2026

Escopo: 163 UEs, exercício 2026. Pesquisa/sondas independentes; não alterar snapshot, banco, credenciais ou regras de conciliação. Um HTTP 200 ou catálogo não prova cobertura financeira.

## Evidência atual de fontes
- PDDEInfo: https://webservice.fnde.gov.br/pddeinfo/ — versão 27.11.2026#ae7f3b observada em consulta web e Firecrawl sem cache (HTTP 200, ISO-8859-1). Comunicado nº 27/2026 (setembro) confirma modernização visual, sem alteração declarada dos serviços: https://www.gov.br/fnde/pt-br/acesso-a-informacao/acoes-e-programas/programas/pdde/media-pdde/comunicados/2026/ComunicadoPDDE27AtualizacaoPDDEINFO.pdf/@@display-file/file. Priorizar contrato atual da consulta individual, exportações Excel/PDF e relatórios; confirmar dados de 2026 por INEP.
- Antonieta de Barros — tabela de repasses: https://www.fnde.gov.br/plataforma-antonieta-de-barros/dados/tabela-de-repasses. Declara alimentação diária. Firecrawl live HTTP 200, porém filtros ficaram carregando; não demonstrou resultados. Investigar navegação real e granularidade CNPJ/INEP, programa, data, valor. Não confundir com produtos estáticos 66/70 já testados com dados 2025. Produto 66 e 59 ainda exibem publicação de 07/05/2026.
- CGU: https://portaldatransparencia.gov.br/download-de-dados/ — catálogo informa atualização diária para documentos, recursos transferidos e recebimento por favorecido. Rota de arquivos públicos em lote é alternativa ao token da API, ainda não homologada. https://portaldatransparencia.gov.br/download-de-dados/despesas-favorecidos (anual); https://portaldatransparencia.gov.br/download-de-dados/transferencias (mensal). API https://api.portaldatransparencia.gov.br/ dispõe de recursos-recebidos e documentos-por-favorecido. Cruzar CNPJ e ação/documento; ordem federal não prova crédito bancário.
- Webservice SIGEF: https://www.fnde.gov.br/webservices/sigef/ versão 23.09.2026#5c1d61. https://www.fnde.gov.br/webservices/sigef/teste/index/consultar-extrato exige usuário, senha, processo e exercício. Não é substituição pública comprovada para extrato de UEx; solicitar documentação e autorização institucional.
- SIGPC Ágil: https://www.gov.br/fnde/pt-br/assuntos/sistemas/sigpc-agil/sigpc-agil confirma integração bancária, mas PDDE limitado a EEx/EM, UEx não migraram. FAQ oficial https://www.gov.br/fnde/pt-br/acesso-a-informacao/perguntas-frequentes confirma consulta pública ainda indisponível. Não automatizar login.
- Painéis PDDE Total/Básico/Ações Integradas: https://www.gov.br/fnde/pt-br/acesso-a-informacao/acoes-e-programas/programas/pdde/monitore-o-pdde-1 declara exportação de relatórios; piloto de granularidade e frescor ainda necessário.
- Plano Dados Abertos FNDE 2026–2028: https://www.gov.br/fnde/pt-br/acesso-a-informacao/dados-abertos/planos-de-dados-abertos/plano_de_dados_abertos_2026_2028.pdf inventaria execução, estimativas, saldos e prestação PDDE com periodicidade mensal. Periodicidade declarada não comprova mês disponível.
- Transferegov https://api-publica.transferegov.gestao.gov.br/ possui APIs de transferências legais/discricionárias e parcerias; verificar adequação ao repasse direto para UEx antes de qualquer integração.
- Portal de Serviços FNDE: https://www.gov.br/fnde/pt-br/assuntos/noticias/fnde-disponibiliza-novo-portal-de-servicos-para-atendimento-ao-publico-externo — novo canal de atendimento e catálogo, não prova API financeira.
- SiGPC Acesso Público, BB Gestão Ágil e dados abertos permanecem candidatos condicionados à prova de acesso, escopo, data e granularidade.
- Browser Use: tentativa de consulta pública à tabela Antonieta bloqueada por créditos insuficientes do serviço, não por falha do FNDE. Firecrawl conectado nesta sessão funcionou para leitura pública; nenhuma chave de API ou contrato do serviço foi configurado no runtime do projeto.

## Próxima evidência
Sonda de diagnóstico independente (sem publicação). Comparar HTTP e navegador real para páginas oficiais; registrar status, títulos, versões, hashes de páginas e rotas XHR públicas sem parâmetros ou corpos. Provar conteúdo, não apenas acesso. Registrar resultados negativos como inconclusivos. Avaliar bibliotecas externas somente se melhorarem ganho mensurável sobre Playwright/HTTP já atualizados. Nunca transferir credenciais nem enviar dados de contas ou documentos a terceiros. 

## Evidências dos pilotos executados em 30/11/2026

O Relatório AMLAI 2025 do FNDE, publicado em 2026, identifica Olinda como defasada e migração prioritária para Antonieta de Barros (diagnóstico do PDA 2023–2025: 73% das bases disponíveis e 32% atualizadas). Fonte: https://www.gov.br/fnde/pt-br/acesso-a-informacao/servico-de-informacoes-ao-cidadao/relatorios-amlai/relatorio-amlai-2025-publicacao.pdf . A migração não implica que todos os produtos já estejam atuais.

Execução independente https://github.com/WilsonMPeixoto-2/pdde-repasse-conciliador/actions/runs/46347379017: cinco jobs concluídos com sucesso. Das 13 rotas, dez responderam (nove HTML e uma OpenAPI JSON) e três páginas www.gov.br foram inconclusivas por erro de transporte; não são fontes inexistentes. Os quatro endereços PDDEInfo apresentaram a versão 27.11.2026#ae7f3b. SIGEF webservice apresentou 23.09.2026#5c1d61. O navegador observou publicamente as rotas GET da tabela de repasses /plataforma-antonieta-de-barros-api/factual_table/fact/programs e /plataforma-antonieta-de-barros-api/directory/states, ambas HTTP 200, sem autenticação. A documentação OpenAPI CGU retornou JSON válido. Nenhuma resposta de catálogo prova cobertura de 2026.

| Produto | Registros físicos | Última atualização do artefato | Exercício reconhecido | Correspondências INEP |
| --- | ---: | --- | --- | ---: |
| 24 | 5.893.831 | 09/10/2026 | Não identificável | 163 |
| 59 | 138.795 | 05/02/2026 | 2025 | 163 |
| 66 | 338.709 | 29/01/2026 | 2025 | 163 |
| 70 | 260.926 | 10/02/2026 | 2025 | 163 |

O tamanho de cada download correspondeu ao metadado. Produto 24: inspeção do artefato de diagnóstico ID 15344851870 confirmou cabeçalho de 17 colunas, co_escola, cnpj_uex, ds_programa_fnde, sg_destinacao, vl_custeio, vl_capital, vl_total e dt_ini_vinculacao (data de vínculo, não exercício de repasse). Nenhuma coluna de exercício; 5.888.843 linhas com 17 campos e 4.988 com outra cardinalidade. Não inferir exercício pela data do arquivo ou vínculo. Não persistir nomes de dirigentes em diagnósticos.

Primeiro piloto UI Antonieta https://github.com/WilsonMPeixoto-2/pdde-repasse-conciliador/actions/runs/46347879641: o navegador recebeu 27 UFs e catálogo de programas paginado (items/page/pages/size/total). Seleção de RJ inconclusiva porque lista inicial só mostrava AC a PB. Ajustado piloto para filtrar antes de selecionar, sem ampliar permissões. Não se comprovou consulta de repasses nem granularidade financeira. 

CI https://github.com/WilsonMPeixoto-2/pdde-repasse-conciliador/actions/runs/46347879547: 581 testes aprovados, 6 skips preexistentes; tipos e build aprovados; npm audit zero. Chromium e dependências foram efetivamente instalados no runner isolado. O Firecrawl foi usado em pesquisa pública, mas não instalado como SDK de produção; Browser Use indisponível por créditos do serviço. Não contratar ferramentas externas nem instalar dependências redundantes sem ganho comprovado. Nenhuma credencial ou pagamento configurado.

Para CGU, priorizar documentos e favorecidos finais por documento (ação, CNPJ e documento) em vez de inferir PDDE somente pelo agregado por favorecido. Para descoberta continuada, avaliar catálogo REST do dados.gov.br e catálogo Conecta. Transferegov permanece secundário até demonstrar registro de repasse direto a UEx. Para SIGPC Ágil, site oficial explicita que UEx permanecem nos procedimentos atuais; acesso institucional não é API pública. Não substituir fonte bancária por ordem de pagamento federal.
