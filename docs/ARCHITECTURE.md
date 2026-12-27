# Arquitetura atual e direção de evolução

**Estado corrente:** 11/09/2026  
**Resumo factual:** [`ESTADO_ATUAL_2026-09-11.md`](ESTADO_ATUAL_2026-09-11.md)

## 1. Princípio arquitetural

O sistema separa três coisas que não podem ser confundidas:

1. **fato observado por uma fonte**;
2. **conclusão derivada por regra determinística**;
3. **apresentação humana no site/Excel**.

IA, agentes e navegador automatizado podem auxiliar coleta/diagnóstico, mas não decidem a conclusão financeira final.

```text
fontes públicas/autorizadas
        ↓
evidência bruta / observações
        ↓
normalização por fonte
        ↓
conciliação determinística
        ├── auditoria/evidência técnica
        ↓
read model humano
        ├── Excel gerencial
        └── site React/Vite
```

## 2. Fontes materializadas

```text
Lista-mestre · 163 UEs · exercício 2026
        │
        ├── PDDEInfo principal por INEP
        │     ├── UEx/CNPJ/cadastro
        │     ├── contas/ocorrências
        │     ├── repasses/ações/parcelas
        │     └── custeio/capital/ajustes
        │
        ├── Relatórios públicos PDDEInfo/FNDE
        │     ├── atendimento/ordem/alunos
        │     ├── cadastro/mandato
        │     ├── abertura de conta (suplementar)
        │     ├── suspensão/motivos
        │     ├── prestação/contabilidade
        │     └── saldos/aplicações mensais
        │
        └── SIGEF
              ├── conta/liberação quando aplicável
              └── extrato/movimentações/crédito compatível
```

Quando HTTP direto não basta para uma fonte pública, existe fallback de navegador controlado. O workflow integral instala Chromium explicitamente.

### 2.1. Leitura inerte do HTML das fontes (25/12/2026)

A camada `backend/adapters/html-query.ts` usa parse5 e seu adaptador htmlparser2 para manter a árvore HTML5, css-select para seleção e domhandler/domutils para navegação e texto. As versões compatíveis estão fixadas no manifesto e no lockfile. Ela é estritamente de leitura: não executa scripts, busca recursos externos ou altera documentos.

Os seletores e transformações financeiras dos sete adaptadores PDDEInfo/SIGEF permanecem os mesmos. A mudança elimina Cheerio/cheerio-select da cadeia vulnerável (css-what anterior a 8.1.0 e domutils até 4.0.2), sem downgrade ou overrides de interfaces incompatíveis. O contrato de leitura conserva HTML corrigido pelo parser, entidades, ordem, espaços, duplicidades, ausência e zero. O identificador técnico do parser PDDEInfo muda para 0.4.1 para distinguir a implementação nas novas evidências; valores, regras e estruturas financeiras não mudam.

Em 25/12/2026, o HTML oficial passou a apresentar o programa em `.govbr-program-name` no botão do cabeçalho. O parser 0.4.2 lê essa identificação explícita (sem inferir pelo banco ou conta), conserva o seletor anterior e recusa identificação ambígua. A moldura ISO-8859-1 com card dinâmico UTF-8 é tratada apenas quando o marcador literal de identificação e a decodificação estrita de todo o card confirmam a mistura; bytes originais permanecem preservados. O XLSX/HTML de Atendimento recebe o novo cabeçalho **Data de Liberação** descritivamente, sem equivaler à Data da Ordem de Pagamento: a normalização continua bloqueada quando a fonte não comprova esta última. Apenas os dois novos rótulos comprovados de Qualidade (Educação Conectada 2026 - P1 e Escola e Comunidade 2026 - P1) recebem o código de parcela explícito P1; o rótulo anterior continua com parcela desconhecida. Não se equipara P1 à parcela numérica 1 do SIGEF, nem se amplia a regra de conciliação ou gate de promoção. Três páginas individuais e uma exportação municipal foram reproduzidas localmente; a evidência bruta foi preservada fora do repositório.

Referências upstream: [Cheerio releases](https://github.com/cheeriojs/cheerio/releases), [css-select 7.0.0](https://github.com/fb55/css-select/releases/tag/v7.0.0), [css-what advisory](https://github.com/advisories/GHSA-4x64-245j-54h4) e [domutils advisory](https://github.com/advisories/GHSA-42h4-gpjh-8xhf). Nenhuma evidência histórica é reprocessada ou substituída por esta manutenção.

## 3. Orquestração financeira

`backend/application/run-financial-intelligence-monitoring.ts` coordena a inteligência financeira e distingue falhas bloqueantes de falhas suplementares.

- falha em dado nuclear pode tornar a execução `PARTIAL`;
- falha em fonte suplementar permanece como cobertura/erro, sem inventar ausência e sem apagar evidência nuclear;
- resultado `PARTIAL` nunca substitui retrato válido.

## 4. Cadeia integral de snapshot

### 4.1. Gate Full 163

Workflow: `.github/workflows/sigef-full-163-validation.yml`.

Propriedades:

- Node 24 + `npm ci`;
- Chromium para fallbacks públicos;
- coleta `all` para 163 unidades;
- timeout superior de 120 minutos;
- exige `session.status === COMPLETE`;
- exige `schoolCount === 163`;
- preserva artefato/evidências;
- continua disponível em PR, push relevante e `workflow_dispatch`;
- possui schedule diário às 10:05 UTC (07:05 BRT), ativo por padrão; `PDDE_FULL_163_SCHEDULE_ENABLED=false` funciona como kill-switch explícito.

O timeout não é meta de velocidade. Qualidade e cobertura continuam prevalecendo sobre duração.

### 4.2. Publisher do snapshot

Workflow: `.github/workflows/publish-validated-snapshot.yml`.

Só processa Full 163 `success` cuja `head_branch` seja `main`.

O publisher:

1. encontra `sigef-full-163-2026` da mesma run;
2. baixa o artefato;
3. exige `COMPLETE` + 163;
4. exige portfólio com 163 escolas;
5. exige 163 prontuários distintos por INEP;
6. registra `workflowRunId`, `artifactId` e `artifactName`;
7. impede run antiga de substituir run mais nova;
8. serializa, comprime gzip e codifica base64;
9. divide em partes estáticas;
10. reidrata/valida antes do push;
11. cria commit automático em `main`;
12. deixa a integração Git/Vercel publicar a nova versão.

## 5. Handoff orientado a evento para PDDE Online

Depois de um snapshot novo ser efetivamente publicado em `main`, o publisher tenta um `repository_dispatch` para:

`WilsonMPeixoto-2/pddeonlinesme-rj`

Evento:

`financial-snapshot-published-v1`

Payload:

- `sourceRepository`;
- `workflowRunId`;
- `artifactId`;
- `artifactName`;
- `publishedAt`.

O segredo `PDDE_ONLINE_DISPATCH_TOKEN` serve somente para autenticar esse handoff GitHub→GitHub.

### Fronteira de confiança

O conciliador **não** recebe:

- `PDDE_SUPABASE_URL`;
- `PDDE_SUPABASE_SERVICE_ROLE_KEY`.

Ele também não chama a RPC do PDDE Online. A responsabilidade do motor termina ao publicar evidência/snapshot e notificar o destino.

O PDDE Online então:

1. confronta o payload do evento com o manifesto público;
2. reidrata o snapshot;
3. transforma o contrato;
4. avalia maturidade;
5. usa suas próprias credenciais para publicar no Supabase.

## 6. Falha do handoff e fallback

O snapshot é o produto primário deste repositório. Portanto, falha de notificação externa não deve invalidar um snapshot já aprovado e publicado.

Se `PDDE_ONLINE_DISPATCH_TOKEN` estiver ausente ou o endpoint de dispatch falhar:

- a etapa de handoff registra erro e falha explicitamente;
- snapshot permanece publicado;
- o PDDE Online possui schedule de reconciliação/fallback às 13:30 UTC (10:30 BRT), protegido por kill-switch próprio.

Essa separação evita acoplamento frágil entre disponibilidade dos dois repositórios.

## 7. Kill-switches

### Motor

`PDDE_FULL_163_SCHEDULE_ENABLED=true`

Controla somente a coleta Full 163 agendada.

### PDDE Online

`PDDE_FINANCIAL_SYNC_ENABLED=true`

Controla ingestão automática por evento/fallback no destino.

A separação permite homologar cada metade sem dar ao motor poder de escrita direta no banco operacional.

## 8. Prova recente do circuito do motor

Referência validada antes desta evolução:

- Full 163 run `34355577593`;
- artefato `10107480089`;
- snapshot publicado em `2026-09-09T13:50:50.872Z`;
- cobertura 163/163;
- duração integral observada de aproximadamente 44 minutos.

Esses IDs são checkpoint, não constantes. O manifesto real prevalece quando houver execução posterior.

## 9. Fronteiras de responsabilidade internas

### `backend/core/`

Contratos e invariantes: dinheiro em centavos, exercício, identidade, evidência e regras determinísticas.

### `backend/adapters/`

Acesso às fontes. Cada adaptador preserva semântica/cobertura próprias.

### `backend/application/`

Orquestra coleta, monitoramento, conciliação, snapshots e projeções.

### `shared/human-financial-contract.ts`

Fronteira comum entre backend e frontend para a projeção humana.

### `backend/report/`

Excel humano/gerencial e saídas técnicas.

### `src/product/`

Experiência humana. Organiza a informação; não redefine regra financeira.

### `public/data/`

Snapshot público promovido após gate integral validado.

## 10. Regras que a arquitetura não pode violar

1. exercício operacional corrente = 2026;
2. ausência não vira zero;
3. zero exige evidência publicada;
4. dado histórico não completa dado corrente;
5. pagamento informado não equivale a crédito bancário;
6. ordem/liberação e crédito observado são fatos distintos;
7. saldo é posição datada;
8. conta corrente zero não significa recurso total zero quando há aplicações;
9. aplicação/resgate não é rendimento nem posição atual automática;
10. cobertura incompleta permanece inconclusiva;
11. fontes preservam independência;
12. conciliação usa a chave mais forte disponível;
13. resultado parcial não substitui retrato válido;
14. coleta nova só vira snapshot oficial após `COMPLETE 163/163`;
15. duração longa não autoriza cortar investigação/retries;
16. interface humana não expõe ruído técnico como conteúdo comum;
17. credencial de banco do PDDE Online nunca cruza para o motor.

## 11. Gates de engenharia

Conforme o fluxo:

- Vitest;
- TypeScript/typecheck;
- build Vite;
- MSW;
- Playwright;
- Axe;
- smoke desktop/mobile;
- Full 163 com fontes reais;
- reidratação do snapshot publicado.

CI local verde não substitui prova de fontes reais quando a mudança afeta coleta/publicação.

## 12. Próxima fronteira

Depois da ativação/homologação do handoff ponta a ponta, as evoluções devem priorizar:

1. histórico durável de coletas/proveniência;
2. novas dimensões apenas com cobertura/semântica próprias;
3. reforço da orquestração longa sem reduzir profundidade;
4. fontes adicionais somente após piloto/credencial;
5. manter a fronteira clara entre motor de evidência e sistema operacional consumidor.

Antes de qualquer alteração, ler `AGENTS.md` e `docs/LEIA_PRIMEIRO.md`.
A amostra real CI 51859192142 (25/12/2026) comprovou 16 correspondências únicas de Qualidade para Educação Conectada e Escola e Comunidade: P1 nominal no PDDEInfo e parcela 1 no SIGEF, com ação, CNPJ, exercício, programa, valor, conta, ordem e data compatíveis. A equivalência fica restrita à recuperação SIGEF dessas duas ações com conta prévia conhecida; os códigos originais ficam preservados. Não se admite parcela ausente, P2 ou outra ação, nem se permite reutilizar uma ordem em repasses concorrentes. O replay offline dos 20 HTMLs SIGEF (hashes e parsing idênticos) recuperou 36/36 ordens, sem alterar escola, conta, valores ou dataOrdem do bruto PDDEInfo. A data SIGEF permite aplicar a regra de crédito existente aos extratos capturados; não equivale Data de Liberação do Atendimento à data da ordem, e nenhum gate de promoção é relaxado.
### Coleta pública: deadline cooperativo por relatório
A execução CI Full163 51859192127 demonstrou a falha do timeout externo da fila: rejeição aos 35 s, slots reutilizados apesar de tarefas ainda em execução e trabalho residual depois da falha global. O p-queue permanece na mesma versão. Cada relatório escolar ou competência de saldo agora tem deadline próprio de 35 s a partir da admissão, sinal cooperativo até HTTP/browser e retenção da vaga até encerramento/cleanup. Mantêm-se 3 tarefas reais simultâneas e 6 inícios por 5 s, agora contabilizados por relatório (antes por grupo de até cinco). Falhas individuais não impedem materializar as evidências vizinhas e permanecem registradas por fonte/INEP/CNPJ/competência; abort global impede novos trabalhos, aguarda os ativos e propaga o motivo. Não alteramos gates de cobertura/promoção. A coleta Full163 preserva também monitoring.json base no artefato já existente (mesmos campos do workflow live, mesma retenção), de modo que falhas posteriores não ocultem as lacunas da primeira fase.
### 26/12/2026 — monitoramento incremental financeiro
O sentinela compara fatos explícitos de todos os programas, nos dois sentidos, e registra diagnóstico e fingerprint estável. Mudança de valor/composição/data ou desaparecimento de linha aciona revisão por Full163, sem edição direta do snapshot. A consulta recusa carteira incompleta, identidades divergentes e duplicidade ambígua; o workflow preserva o diagnóstico e evita repetir a mesma mudança após Full bem-sucedido. O Full diário e seu gate COMPLETE 163/163 permanecem inalterados.
A classificação de cadastro em `shared/registration-attention.ts` é reutilizada na geração, planilha, leitura atual e UI. A projeção derivada do snapshot já publicado preserva o arquivo e as evidências financeiras originais.
O workflow semanal Official Source Catalog preserva disponibilidade e metadados de fontes oficiais, incluindo destinações 2027 segregadas. Hash da resposta de metadados não é hash do dataset; `dataCoverage` e `dataSha256` são nulos até uma coleta real de dados. Fontes restritas não são consultadas pela sonda.

O catálogo de sondas usa IDs canônicos e valida referências, duplicidade, estado de integração, produto e exercício. As observações reportam estado de fonte e produto separadamente do resultado HTTP, com hash de resposta e cobertura financeira nula. O produto `PDDEINFO_DISCOVERY_2027` fica em PILOT_REQUIRED; a sonda de XLSX verifica estrutura, escopo/exercício e número de linhas, não materializa fatos. A regra operacional e publisher de 2026 permanecem inalterados.

### Verificação documental CGU (26/12/2026)
`CGU Public Documentary Verification` usa somente as parcelas pagas, data/ordem SIGEF e identidade UEx do snapshot 2026 já publicado, validando manifesto e soma. Agrupa por dia e cruza os dois CSVs da CGU com limites de tamanho, domínio oficial e SHA-256 do ZIP; nenhuma credencial ou leitura de banco. O relatório é sidecar `public/data/pdde-2026-cgu-verification.json` com origem run/artifact/publishedAt/digest exatos, verificação por escola/parcela, lote e estado de cobertura. Reutiliza apenas dias integralmente confirmados e idênticos, retenta os pendentes e revalida tudo aos sábados. O job publica exclusivamente o sidecar se main não avançou; a validação do frontend recusa proveniência, digest ou fatos divergentes e não afeta o snapshot ou o modo ao vivo. Nada entra na regra de crédito/saldo, Excel/PDDE Online ou publicação financeira canônica nesta etapa. O artefato do diagnóstico é preservado também no workflow.
