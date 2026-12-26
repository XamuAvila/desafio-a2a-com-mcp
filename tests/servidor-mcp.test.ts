import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRequestStateCodec } from "@modelcontextprotocol/server";
import type { Json, Processo } from "./apoio.ts";
import {
  chamar,
  mcp,
  PROTOCOLO,
  pedido,
  SEGREDO,
  subirServidor,
} from "./apoio.ts";

let servidor: Processo;
before(async () => {
  servidor = await subirServidor();
});
after(() => servidor.parar());

const texto = (resultado: Json): string =>
  resultado.content.map((c: Json) => c.text).join("");

const conflito = async (url: string, argumentos: object) => {
  const { corpo } = await chamar(url, "reservar_sala", argumentos);
  const { resultType, inputRequests, requestState } = corpo.result;
  assert.equal(resultType, "input_required");
  const [chave, extra] = Object.keys(inputRequests);
  assert.ok(chave);
  assert.equal(extra, undefined);
  return { chave, requestState, elicitacao: inputRequests[chave] };
};

const aceitar = (chave: string, sala: string) => ({
  [chave]: { action: "accept", content: { sala } },
});

test("tools/list traz as tres tools com inputSchema de objeto", async () => {
  const { corpo } = await mcp(servidor.url, "tools/list");
  const tools: Json[] = corpo.result.tools;
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "consultar_disponibilidade",
    "listar_salas",
    "reservar_sala",
  ]);
  for (const tool of tools) {
    assert.equal(tool.inputSchema.type, "object", tool.name);
    assert.equal(tool.outputSchema.type, "object", tool.name);
  }
});

test("listar_salas devolve structuredContent e o mesmo JSON em texto", async () => {
  const { corpo } = await chamar(servidor.url, "listar_salas", {});
  assert.equal(corpo.result.resultType, "complete");
  assert.equal(corpo.result.structuredContent.salas.length, 5);
  assert.deepEqual(
    JSON.parse(texto(corpo.result)),
    corpo.result.structuredContent
  );
});

test("consultar_disponibilidade mostra os conflitos", async () => {
  const { sala, inicio, fim } = pedido("sala-garagem", "14:00", "15:00");
  const { corpo } = await chamar(servidor.url, "consultar_disponibilidade", {
    sala,
    inicio,
    fim,
  });
  assert.equal(corpo.result.structuredContent.livre, false);
  assert.equal(corpo.result.structuredContent.conflitos[0].id, "res-0001");
});

test("erros de execucao voltam como isError com a mensagem exata", async () => {
  const casos = [
    [
      pedido("sala-delorean", "09:00", "10:00"),
      "Sala inexistente: sala-delorean",
    ],
    [
      pedido("sala-aquario", "07:00", "08:00"),
      "Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00",
    ],
    [
      pedido("sala-aquario", "09:00", "12:00"),
      "Duracao acima do limite: a politica permite no maximo 2 horas",
    ],
    [
      pedido("sala-aquario", "10:00", "09:00"),
      "Intervalo invalido: fim deve ser posterior a inicio",
    ],
  ] as const;
  for (const [argumentos, mensagem] of casos) {
    for (const tool of ["reservar_sala", "consultar_disponibilidade"]) {
      const { corpo } = await chamar(servidor.url, tool, argumentos);
      assert.equal(corpo.result.isError, true, mensagem);
      assert.equal(texto(corpo.result), mensagem);
    }
  }
});

test("tool inexistente, resource e resource inexistente", async () => {
  const voar = await chamar(servidor.url, "voar_delorean", {});
  assert.ok(
    voar.corpo.error?.code === -32_602 || voar.corpo.result?.isError === true
  );
  const uso = await mcp(servidor.url, "resources/read", {
    uri: "politica://uso",
  });
  const [conteudo] = uso.corpo.result.contents;
  assert.equal(conteudo.mimeType, "text/markdown");
  assert.ok(conteudo.text.startsWith("versao: 2026-11-01"));
  const nada = await mcp(servidor.url, "resources/read", {
    uri: "politica://inexistente",
  });
  assert.equal(nada.corpo.error.code, -32_602);
});

test("_meta incompleto recebe -32602 com HTTP 400, com ou sem o header de versao", async () => {
  const versao = { "io.modelcontextprotocol/protocolVersion": PROTOCOLO };
  const capacidades = { "io.modelcontextprotocol/clientCapabilities": {} };
  for (const meta of [versao, capacidades, {}]) {
    const semHeader: Record<string, string> = { "mcp-protocol-version": "" };
    for (const cabecalhos of [{}, semHeader]) {
      const { status, corpo } = await mcp(
        servidor.url,
        "tools/list",
        {},
        { meta, cabecalhos }
      );
      assert.equal(status, 400, JSON.stringify(meta));
      assert.equal(corpo.error.code, -32_602, JSON.stringify(corpo));
    }
  }
});

test("conflito pede a escolha: uma elicitation form, enum plano e requestState", async () => {
  const { elicitacao, requestState } = await conflito(
    servidor.url,
    pedido("sala-garagem", "14:00", "15:00")
  );
  assert.equal(elicitacao.method, "elicitation/create");
  assert.equal(elicitacao.params.mode, "form");
  assert.deepEqual(elicitacao.params.requestedSchema.properties.sala.enum, [
    "sala-fusca",
    "sala-mirante",
  ]);
  assert.equal(typeof requestState, "string");
});

test("sem elicitation em form mode o conflito recebe -32021 e HTTP 400", async () => {
  for (const capacidades of [{}, { elicitation: { url: {} } }]) {
    const { status, corpo } = await chamar(
      servidor.url,
      "reservar_sala",
      pedido("sala-garagem", "14:00", "15:00"),
      {},
      { capacidades }
    );
    assert.equal(status, 400);
    assert.equal(corpo.error.code, -32_021);
    assert.deepEqual(corpo.error.data.requiredCapabilities, {
      elicitation: { form: {} },
    });
  }
});

test("requestState adulterado ou expirado recebe -32602", async () => {
  const argumentos = pedido("sala-garagem", "14:00", "15:00");
  const { chave, requestState } = await conflito(servidor.url, argumentos);
  const expirado = await createRequestStateCodec({
    key: SEGREDO,
    ttlSeconds: -1,
  }).mint({ pedido: argumentos, alternativas: ["sala-fusca"] });
  const trocado = requestState.at(10) === "A" ? "B" : "A";
  const adulterado = `${requestState.slice(0, 10)}${trocado}${requestState.slice(11)}`;
  for (const estado of [adulterado, expirado, "v1.nada.nada"]) {
    const { corpo } = await chamar(servidor.url, "reservar_sala", argumentos, {
      inputResponses: aceitar(chave, "sala-fusca"),
      requestState: estado,
    });
    assert.equal(corpo.error.code, -32_602, estado);
  }
});

test("retry usa os valores selados, e nao os argumentos reenviados", async () => {
  const argumentos = pedido("sala-garagem", "14:00", "15:00");
  const { chave, requestState } = await conflito(servidor.url, argumentos);
  const { corpo } = await chamar(
    servidor.url,
    "reservar_sala",
    pedido("sala-mirante", "13:00", "14:00", "Biff"),
    { inputResponses: aceitar(chave, "sala-mirante"), requestState }
  );
  const dados = corpo.result.structuredContent;
  assert.equal(corpo.result.resultType, "complete");
  assert.deepEqual(
    [dados.reservado, dados.sala, dados.inicio, dados.responsavel],
    [true, "sala-mirante", argumentos.inicio, "Marty"]
  );
  assert.equal(dados.politica, "2026-11-01");
});

test("escolha fora das alternativas nao reserva: a pergunta volta", async () => {
  const argumentos = pedido("sala-garagem", "14:00", "15:00");
  const { chave, requestState } = await conflito(servidor.url, argumentos);
  const { corpo } = await chamar(servidor.url, "reservar_sala", argumentos, {
    inputResponses: aceitar(chave, "sala-aquario"),
    requestState,
  });
  assert.equal(corpo.result.resultType, "input_required");
});

test("decline e cancel concluem sem reservar e sem isError", async () => {
  const argumentos = pedido("sala-fusca", "16:00", "17:00", "Jennifer");
  const { chave, requestState } = await conflito(servidor.url, argumentos);
  for (const action of ["decline", "cancel"]) {
    const { corpo } = await chamar(servidor.url, "reservar_sala", argumentos, {
      inputResponses: { [chave]: { action } },
      requestState,
    });
    assert.equal(corpo.result.resultType, "complete");
    assert.ok(!corpo.result.isError);
    assert.equal(corpo.result.structuredContent.reservado, false);
    assert.ok(corpo.result.structuredContent.motivo);
  }
});

test("conflito sem alternativa devolve isError", async () => {
  const argumentos = pedido("sala-mirante", "11:00", "12:00");
  await chamar(servidor.url, "reservar_sala", argumentos);
  const { corpo } = await chamar(servidor.url, "reservar_sala", argumentos);
  assert.equal(corpo.result.isError, true);
  assert.equal(
    texto(corpo.result),
    "Sem alternativas disponiveis no intervalo"
  );
});

test("o retry conclui mesmo depois de o servidor reiniciar", async () => {
  const primeiro = await subirServidor();
  const argumentos = pedido("sala-garagem", "14:00", "15:00");
  const { chave, requestState } = await conflito(
    primeiro.url,
    argumentos
  ).finally(primeiro.parar);
  const segundo = await subirServidor();
  try {
    const { corpo } = await chamar(segundo.url, "reservar_sala", argumentos, {
      inputResponses: aceitar(chave, "sala-fusca"),
      requestState,
    });
    assert.equal(corpo.result.structuredContent.sala, "sala-fusca");
  } finally {
    await segundo.parar();
  }
});

test("stderr registra metodo, id e traceparent", async () => {
  const traceparent = `00-${"a".repeat(32)}-${"b".repeat(16)}-01`;
  await mcp(
    servidor.url,
    "tools/list",
    {},
    {
      meta: {
        "io.modelcontextprotocol/protocolVersion": PROTOCOLO,
        "io.modelcontextprotocol/clientCapabilities": {},
        traceparent,
      },
    }
  );
  assert.match(
    servidor.log(),
    new RegExp(`method=tools/list id=\\d+ traceparent=${traceparent}`, "u")
  );
});

test("nao sobe sem REQUEST_STATE_SECRET de 32 bytes", () => {
  for (const segredo of ["", "curto"]) {
    const { status, stderr } = spawnSync(
      process.execPath,
      ["--import", "tsx", "src/main.ts"],
      {
        cwd: fileURLToPath(new URL("../servidor-mcp/", import.meta.url)),
        env: { ...process.env, MCP_PORT: "0", REQUEST_STATE_SECRET: segredo },
        timeout: 20_000,
        encoding: "utf8",
      }
    );
    assert.equal(status, 1);
    assert.ok(stderr.includes("REQUEST_STATE_SECRET"));
  }
});
