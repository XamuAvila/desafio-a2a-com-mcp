# Como mudar este repositório

## Regras que não podem quebrar

- `dados/`, `validador/` e `exemplos/` não mudam.
- Dois processos. `agente/` não importa `servidor-mcp/` nem lê `dados/`.
- Regra de sala só em `servidor-mcp/src/dominio/`. O agente traduz protocolo.
- O `requestState` é opaco para o agente: guardar e ecoar.
- Mensagens de erro e a linha `alternativas: ...` são exatas: o validador compara texto.
- Sem LLM. Sem sessão em nenhum dos dois protocolos.

## Conferir

```bash
npm run check
```

Precisa de Node 22.18 ou superior, Python 3.10 ou superior e das portas 7300 e
7301 livres. Os lints de arquitetura estão em `lint/grit/`.
