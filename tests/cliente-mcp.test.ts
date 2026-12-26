import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { conectar } from "../agente/src/protocolo/mcp-cliente.ts";
import type { Processo } from "./apoio.ts";
import { gravarEntre, pedido, subirServidor } from "./apoio.ts";

const TRACE = "c".repeat(32);
const TRACEPARENT = `00-${TRACE}-${"d".repeat(16)}-01`;
const FILHO = new RegExp(`^00-${TRACE}-[0-9a-f]{16}-01$`, "u");

let servidor: Processo;
let proxy: Awaited<ReturnType<typeof gravarEntre>>;
before(async () => {
  servidor = await subirServidor();
  proxy = await gravarEntre(servidor.url);
});
after(async () => {
  proxy.parar();
  await servidor.parar();
});

test("descobre, le a politica e completa o MRTR respondendo a mao", async () => {
  const mcp = await conectar(proxy.url);
  assert.ok((await mcp.ferramentas(TRACEPARENT)).includes("reservar_sala"));
  assert.equal(await mcp.versaoDaPolitica(TRACEPARENT), "2026-11-01");

  const argumentos = pedido("sala-garagem", "14:00", "15:00");
  const pausa = await mcp.chamar("reservar_sala", argumentos, TRACEPARENT);
  assert.equal(pausa.resultType, "input_required");
  const [chave] = Object.keys(pausa.inputRequests ?? {});
  assert.ok(chave);

  const fim = await mcp.chamar("reservar_sala", argumentos, TRACEPARENT, {
    inputResponses: {
      [chave]: { action: "accept", content: { sala: "sala-fusca" } },
    },
    requestState: pausa.requestState,
  });
  assert.equal((fim.structuredContent as { sala: string }).sala, "sala-fusca");

  const daTask = proxy.gravados.filter(
    (g) => g.corpo.method !== "server/discover"
  );
  for (const { corpo, headers } of daTask) {
    const meta = corpo.params._meta;
    assert.equal(meta["io.modelcontextprotocol/protocolVersion"], "2026-07-28");
    assert.deepEqual(meta["io.modelcontextprotocol/clientCapabilities"], {
      elicitation: { form: {} },
    });
    assert.match(meta.traceparent, FILHO);
    assert.equal(headers["mcp-protocol-version"], "2026-07-28");
    assert.equal(headers["mcp-method"], corpo.method);
    const nome = corpo.params.name ?? corpo.params.uri;
    assert.equal(headers["mcp-name"], nome);
  }
  const [inicial, retry] = daTask.filter(
    (g) => g.corpo.method === "tools/call"
  );
  assert.notEqual(inicial?.corpo.id, retry?.corpo.id);
  assert.equal(retry?.corpo.params.requestState, pausa.requestState);
  assert.deepEqual(Object.keys(retry?.corpo.params.inputResponses), [chave]);
});
