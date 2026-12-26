# ADR-002: verificações determinísticas

Status: aceito

## Contexto

Quase toda regra do enunciado é conferível por máquina. Cada uma ganha a
ferramenta mais barata capaz de reprovar a entrega.

## Decisão

| Regra do enunciado                                                                             | Verificação                                           |
| ---------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| Tipos corretos, ESM, Node 20+                                                                  | `tsc` (`npm run typecheck`)                           |
| Estilo e erros comuns                                                                          | Biome com o preset `ultracite`                        |
| Agente não importa o servidor nem lê `dados/`                                                  | GritQL `agente-nao-importa-servidor`                  |
| `requestState` opaco para o agente                                                             | GritQL `agente-nao-decodifica-estado`                 |
| Log do servidor em stderr, nunca `console.log`                                                 | GritQL `servidor-sem-console`                         |
| Domínio sem protocolo (ADR-001)                                                                | GritQL `dominio-sem-protocolo`                        |
| Arquivos, exports e dependências sem uso                                                       | `knip`                                                |
| Regras de sala, política, alternativas e mensagens exatas                                      | `node:test` em `servidor-mcp/test/`                   |
| Fluxo do avaliador (ids, `traceparent`, restart, pausa e retomada)                             | `node:test` em `tests/`                               |
| 36 verificações de conformidade                                                                | `validador/validar.py`, com processos recém-iniciados |
| Cenários de API legíveis por pessoas                                                           | coleção Bruno em `bruno/`                             |
| `dados/`, `validador/`, `exemplos/` intactos; dependências só as previstas (nenhum SDK de LLM) | `scripts/verificar.sh`                                |

Tudo roda com um comando: `npm run check`.

Ruff, import-linter e ESLint não se aplicam (não há código Python nosso nem
ESLint no starter). Evals de LLM não se aplicam: o agente é determinístico.

## Consequências

`npm run check` exige Node 22.18+ (ferramentas de desenvolvimento) e Python 3.10+.
Rodar a aplicação exige só Node 20+.
