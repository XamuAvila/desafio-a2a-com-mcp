# ADR-001: estrutura de pastas

Status: aceito

## Contexto

O starter entrega `servidor-mcp/` e `agente/` vazios. São dois processos, e a
entrega é sobre protocolo: o que precisa ficar visível é onde termina o
transporte, onde começa o protocolo e onde fica a regra.

## Decisão

Um workspace npm por processo, cada um com o próprio `package.json`, e a mesma
divisão em três camadas dentro de `src/`:

```
servidor-mcp/src/
  main.ts          configuração (env) e montagem
  transporte/      node:http: log em stderr, envelope obrigatório, Streamable HTTP
  protocolo/       McpServer: tools, resource, MRTR e requestState
  dominio/         salas, reservas e política (sem SDK, sem HTTP)

agente/src/
  main.ts          configuração (env) e montagem
  transporte/      node:http: Agent Card e endpoint JSON-RPC do A2A
  protocolo/       cliente MCP, Agent Card e a ponte (Task <-> input_required)
  dominio/         o formato fixo das mensagens (pedido e escolha)
```

`dominio/` não importa protocolo nem transporte. `agente/` não importa nada de
`servidor-mcp/` nem lê `dados/`: a única ligação entre os dois é HTTP. As duas
regras são verificadas por plugins GritQL em `lint/grit/`.

Testes de unidade ficam em `servidor-mcp/test/`; os de ponta a ponta, que sobem
os dois processos e falam HTTP, em `tests/`.

## Consequências

- Não existe pacote compartilhado. Os dois lados combinam apenas o wire, como
  fariam se fossem de times diferentes.
- Não há camada de repositório nem de serviço: as reservas são um array em
  memória, o suficiente para o escopo do desafio.
