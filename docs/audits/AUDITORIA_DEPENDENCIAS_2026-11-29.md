# Manutenção de dependências — 29/11/2026

## Escopo

Manutenção do repositório canônico, sem alteração de regras financeiras, escopo das 163 UEs, credenciais, banco operacional ou gate de publicação.

## Evidência anterior à integração

- Base de produção antes da manutenção: 31 vulnerabilidades npm (9 altas, 22 moderadas), observadas no PR #46.
- PR #65: upload-artifact v7; PR #46: checkout v7; setup-node v7 já utilizado.
- PR #84: atualização agrupada inicialmente reprovada por acessibilidade. Remoção do aria-label redundante do cabeçalho permite nome acessível derivado dos textos visíveis responsivos.
- Resolução npm isolada: run 46317499988, job combinado 141517650452, commit de manifestos validados `c279bc4b16ed087a282e24206f9ea2322a44bcc3`.
- npm ci, npm audit (0 vulnerabilidades), 577 testes aprovados e 6 ignorados preexistentes, typecheck, build, smoke desktop/mobile e 4 testes Playwright aprovados nesse candidato.
- Majors avaliadas isoladamente: DuckDB, Motion, p-queue e unpdf. Candidato combinado também aprovado.
- Remoção de Crawlee após pesquisa de referências executáveis: o coletor já usa Playwright diretamente, sem importar Crawlee. Não remove o fallback de navegador.
- Override restrito `inngest.zod=4.6.7` corrige GHSA-mrhx-c7xc-m3w5; validação da ponte opt-in e criação de função Inngest v4 passaram. A integração com serviço Inngest real permanece opt-in, não foi ativada nem homologada nesta manutenção. O override extrapola o intervalo interno declarado pelo SDK e precisa ser revisto quando houver correção upstream compatível. Não usar downgrade forçado.
- Avisos de dependências legadas/peer do npm podem permanecer mesmo sem advisories; não confundir auditoria zero com garantia absoluta.

## Proteções

CI executa npm audit --audit-level=high. Alteração de package.json/package-lock.json dispara Full 163 em PR e main. Preservar gates e semântica financeira.

## Compatibilidade PDDEInfo

A ausência da coluna Saldo em uma tabela de contas causava falha do canário nas runs 46232123949 e 46232132329. PR #88 reproduz o erro em teste e corrige apenas a leitura da coluna opcional: conta e agência continuam disponíveis, saldo ausente permanece vazio/desconhecido, nunca zero. O gate de cobertura integral não foi removido.

## Publicação

Esta evidência é pré-integração. A conclusão exige CI, smoke, Full 163 aprovados no candidato final e verificação da publicação Vercel. Não confundir testes do candidato temporário com deploy de produção.
