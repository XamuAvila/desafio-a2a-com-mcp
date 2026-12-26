# A Ponte: um agente A2A com MCP por dentro

Dois processos em TypeScript que reservam as salas da Hill Valley Tech:

- `servidor-mcp/`: servidor MCP (revisão 2026-07-28) em Streamable HTTP, porta
  7301, `/mcp`, com as tools `listar_salas`, `consultar_disponibilidade` e
  `reservar_sala`, o resource `politica://uso` e o ciclo de MRTR na reserva.
- `agente/`: host MCP por dentro e servidor A2A v1.0 (JSON-RPC) por fora, porta
  7300, `/a2a` e `/.well-known/agent-card.json`. Sem LLM.

O enunciado está no
[repositório base](https://github.com/devfullcycle/desafio-a2a-com-mcp). A
estrutura de pastas e as verificações estão em [`docs/adrs/`](docs/adrs/).

## Como rodar

Requisitos: Node.js 20 ou superior e Python 3.10 ou superior (só o validador).

```bash
git clone https://github.com/XamuAvila/desafio-a2a-com-mcp.git
cd desafio-a2a-com-mcp
npm install
```

Terminal 1, o servidor MCP (o log vai para o stderr):

```bash
export REQUEST_STATE_SECRET=$(python3 -c "import secrets; print(secrets.token_hex(32))")
npm run servidor
```

Terminal 2, o agente:

```bash
npm run agente
```

Terminal 3, o validador (36 verificações, código de saída 0):

```bash
python3 validador/validar.py --agente http://localhost:7300 --mcp http://localhost:7301
```

Rode o validador sempre com os dois processos recém-iniciados: as reservas ficam
em memória e mudam o resultado da execução seguinte.

O `REQUEST_STATE_SECRET` precisa ter 32 bytes ou mais. Para uma pausa continuar
válida depois de reiniciar o servidor, suba-o de novo no mesmo terminal (ou com o
mesmo valor exportado).

| Variável | Processo | Padrão |
| --- | --- | --- |
| `REQUEST_STATE_SECRET` | servidor | obrigatória |
| `MCP_PORT`, `MCP_HOST` | servidor | `7301`, `127.0.0.1` |
| `AGENT_PORT`, `AGENT_HOST` | agente | `7300`, `127.0.0.1` |
| `MCP_URL` | agente | `http://127.0.0.1:7301/mcp` |

Os dois escutam só em `127.0.0.1`: não há autenticação (fora do escopo).

### Coleção Bruno e verificação completa

Com os dois processos recém-iniciados, o fluxo do avaliador como requisições:

```bash
npm run bruno
```

Lint, tipos, testes, validador e Bruno num comando só (Node 22.18 ou superior,
portas 7300 e 7301 livres):

```bash
npm run check
```

## Onde a ponte acontece

Em [`agente/src/protocolo/ponte.ts`](agente/src/protocolo/ponte.ts). Na ida, a
função `concluir` recebe o resultado do `tools/call`; quando o `resultType` é
`input_required` (comentário `A PONTE (ida)`), ela guarda a chave, as
alternativas, o pedido e o `requestState` no mapa `pausas`, indexado pelo id da
Task, e publica `TASK_STATE_INPUT_REQUIRED` com a linha `alternativas: ...`. Na
volta, a função `retomar` lê `escolha=...`, e a chamada `mcp.chamar` (comentário
`A PONTE (volta)`) repete o mesmo `tools/call` com os mesmos argumentos, um id
de JSON-RPC novo, `inputResponses` sob a chave recebida e o `requestState`
ecoado sem ser lido. O input cru só chega até ali porque o cliente MCP é criado
com `inputRequired: { autoFulfill: false }` e cada chamada usa
`allowInputRequired: true`
([`mcp-cliente.ts`](agente/src/protocolo/mcp-cliente.ts)). Do lado do servidor,
quem pergunta é a função `tentar` de
[`servidor.ts`](servidor-mcp/src/protocolo/servidor.ts).

## Decisões técnicas

### `requestState`

- Assinado com HMAC-SHA256 pelo `createRequestStateCodec` do SDK
  (`v1.<payload>.<mac>`), com a chave de `REQUEST_STATE_SECRET`. O gancho
  `requestState.verify` roda antes do handler: adulterado ou expirado vira
  `-32602`.
- Vale **10 minutos**.
- Carrega o pedido original e as alternativas oferecidas. O servidor não guarda
  nada entre as duas pernas, então o retry funciona depois de um restart. É
  assinado, não cifrado: o conteúdo não tem segredo.
- No retry valem os dados selados; os argumentos reenviados são ignorados.
- Uma sala escolhida fora das alternativas, ou ocupada entre a pergunta e a
  resposta, não é reservada: o servidor pergunta de novo.

### Estado das Tasks

- As Tasks ficam no `InMemoryTaskStore` do SDK A2A. O que a ponte precisa para
  retomar fica num mapa do processo do agente, **fora da Task**, então não há
  como vazar o `requestState` em `GetTask`, artifact ou mensagem. Reiniciar o
  agente descarta as Tasks.
- Escolha fora do enum (ou texto que não é `escolha=`) mantém a Task pausada sem
  chamar o servidor.
- Um primeiro pedido fora do formato fixo termina em `TASK_STATE_REJECTED`.

### Protocolos e SDKs

- A2A com o SDK oficial `@a2a-js/sdk` (`DefaultRequestHandler` e
  `JsonRpcTransportHandler`) sobre `node:http`. O adaptador Express do SDK não é
  usado porque trata a ausência do header `A2A-Version` como 0.3 e recusaria o
  validador e os exemplos de wire, que não o mandam.
- MCP com `createMcpHandler(..., { legacy: "reject" })`: só a revisão
  2026-07-28, um `McpServer` por request, sem sessão.
- Limitação do SDK: quando faltam **ao mesmo tempo** o header
  `MCP-Protocol-Version` e a versão no `_meta`, o `createMcpHandler` 2.6.0
  responde `-32022`, e não o `-32602` do enunciado:

  ```json
  {"jsonrpc":"2.0","error":{"code":-32022,"message":"Unsupported protocol version: the request did not name a protocol version","data":{"supported":["2026-07-28"]}},"id":1}
  ```

  Por isso a camada HTTP (`servidor-mcp/src/transporte/http.ts`) confere os dois
  campos obrigatórios do `_meta` antes de entregar o request ao SDK.
- Tool inexistente volta como `-32602`, comportamento do próprio SDK.
- `traceparent`: o trace-id é o do request que abriu a Task (ou o da
  continuação, se a abertura não trouxe), com um span-id novo a cada request MCP.
- O servidor valida o header `Origin` (só origens locais).

## Saída do validador

```text
SAIDA_DO_VALIDADOR
```
