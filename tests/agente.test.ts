import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Json, Processo } from "./apoio.ts";
import { gravarEntre, horario, subirAgente, subirServidor } from "./apoio.ts";

const TRACE = "e".repeat(32);
const TRACEPARENT = `00-${TRACE}-${"f".repeat(16)}-01`;

let servidor: Processo;
let proxy: Awaited<ReturnType<typeof gravarEntre>>;
let agente: Processo;
/** Tudo que o agente devolveu, para procurar vazamento de requestState. */
const respostas: string[] = [];

// Empilhado a cada subida: o que nao subiu nao impede derrubar o resto.
const derrubar: (() => unknown)[] = [];
before(async () => {
  servidor = await subirServidor();
  derrubar.push(servidor.parar);
  proxy = await gravarEntre(servidor.url);
  derrubar.push(proxy.parar);
  agente = await subirAgente(proxy.url);
  derrubar.push(agente.parar);
});
after(async () => {
  for (const parar of derrubar.reverse()) {
    await parar();
  }
});

async function rpc(method: string, params: Json, url = agente.url) {
  const resposta = await fetch(`${url}/a2a`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      traceparent: TRACEPARENT,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const corpo = await resposta.text();
  respostas.push(corpo);
  return JSON.parse(corpo) as Json;
}

let mensagens = 0;
const enviar = (text: string, taskId?: string, url?: string) => {
  mensagens += 1;
  const message = {
    messageId: `msg-${mensagens}`,
    role: "ROLE_USER",
    parts: [{ text }],
    ...(taskId ? { taskId } : {}),
  };
  return rpc("SendMessage", { message }, url);
};

const reservar = (sala: string, inicio: string, fim: string, url?: string) =>
  enviar(
    `reservar sala=${sala} inicio=${horario(inicio)} fim=${horario(fim)} responsavel=Marty McFly`,
    undefined,
    url
  );

const tarefa = (resposta: Json): Json => {
  assert.ok(resposta.result?.task, JSON.stringify(resposta));
  return resposta.result.task;
};
const estado = (resposta: Json) => tarefa(resposta).status.state;
const fala = (resposta: Json): string =>
  tarefa(resposta)
    .status.message.parts.map((p: Json) => p.text)
    .join("");
const reserva = (resposta: Json) =>
  JSON.parse(tarefa(resposta).artifacts[0].parts[0].text);

test("agent card v1.0 no well-known", async () => {
  const resposta = await fetch(`${agente.url}/.well-known/agent-card.json`);
  assert.equal(resposta.status, 200);
  const card = (await resposta.json()) as Json;
  assert.equal(card.name, "Central de Salas");
  assert.deepEqual(card.supportedInterfaces, [
    {
      url: `${agente.url}/a2a`,
      protocolBinding: "JSONRPC",
      protocolVersion: "1.0",
    },
  ]);
  assert.equal(card.capabilities.streaming, false);
  assert.equal(card.capabilities.pushNotifications, false);
  assert.equal(card.skills[0].id, "reservar-sala");
});

test("sala livre: Task COMPLETED com o artifact reserva e a politica", async () => {
  const resposta = await reservar("sala-porao", "09:00", "10:00");
  assert.equal(estado(resposta), "TASK_STATE_COMPLETED");
  const task = tarefa(resposta);
  assert.equal(task.artifacts[0].name, "reserva");
  assert.deepEqual(reserva(resposta), {
    reserva: "res-0003",
    sala: "sala-porao",
    inicio: horario("09:00"),
    fim: horario("10:00"),
    responsavel: "Marty McFly",
    politica: "2026-11-01",
  });
  const lida = await rpc("GetTask", { id: task.id });
  assert.equal(lida.result.id, task.id);
  assert.equal(lida.result.contextId, task.contextId);
  assert.equal(lida.result.status.state, "TASK_STATE_COMPLETED");
  assert.equal(lida.result.artifacts[0].name, "reserva");
});

test("erro da tool: Task FAILED com a mensagem exata no historico", async () => {
  const resposta = await reservar("sala-inexistente", "09:00", "10:00");
  assert.equal(estado(resposta), "TASK_STATE_FAILED");
  const esperado = "Sala inexistente: sala-inexistente";
  assert.equal(fala(resposta), esperado);
  assert.equal(tarefa(resposta).history.at(-1).parts[0].text, esperado);
});

test("pedido fora do formato nao chega ao servidor MCP", async () => {
  const antes = proxy.gravados.length;
  const resposta = await enviar("quero uma sala amanha");
  assert.equal(estado(resposta), "TASK_STATE_REJECTED");
  assert.equal(proxy.gravados.length, antes);
});

test("sala ocupada: pausa, escolha invalida, escolha e Task terminal", async () => {
  const pausa = await reservar("sala-garagem", "14:00", "15:00");
  assert.equal(estado(pausa), "TASK_STATE_INPUT_REQUIRED");
  assert.equal(fala(pausa), "alternativas: sala-fusca, sala-mirante");
  const { id } = tarefa(pausa);

  for (const invalida of ["escolha=sala-aquario", "sim, por favor"]) {
    const repetida = await enviar(invalida, id);
    assert.equal(estado(repetida), "TASK_STATE_INPUT_REQUIRED");
    assert.equal(fala(repetida), "alternativas: sala-fusca, sala-mirante");
  }

  const fim = await enviar("escolha=sala-mirante", id);
  assert.equal(estado(fim), "TASK_STATE_COMPLETED");
  assert.equal(reserva(fim).sala, "sala-mirante");
  const lida = await rpc("GetTask", { id });
  assert.equal(lida.result.status.state, "TASK_STATE_COMPLETED");

  const depois = await enviar("escolha=sala-fusca", id);
  assert.ok(depois.error, JSON.stringify(depois));
});

test("recusa: Task CANCELED", async () => {
  const pausa = await reservar("sala-garagem", "14:30", "15:30");
  const fim = await enviar("escolha=recusar", tarefa(pausa).id);
  assert.equal(estado(fim), "TASK_STATE_CANCELED");
  assert.equal(tarefa(fim).artifacts?.length ?? 0, 0);
});

test("duas Tasks pausadas concluem cada uma com o seu requestState", async () => {
  const a = await reservar("sala-fusca", "16:00", "17:00");
  const b = await reservar("sala-garagem", "14:00", "15:00");
  assert.equal(estado(a), "TASK_STATE_INPUT_REQUIRED");
  assert.equal(estado(b), "TASK_STATE_INPUT_REQUIRED");
  const fimB = await enviar("escolha=sala-fusca", tarefa(b).id);
  const fimA = await enviar("escolha=sala-mirante", tarefa(a).id);
  assert.equal(reserva(fimA).inicio, horario("16:00"));
  assert.equal(reserva(fimB).inicio, horario("14:00"));
  assert.notEqual(reserva(fimA).reserva, reserva(fimB).reserva);
});

test("o mesmo pedido produz a mesma pausa", async () => {
  const um = await reservar("sala-porao", "09:00", "10:00");
  const dois = await reservar("sala-porao", "09:00", "10:00");
  assert.equal(fala(um), fala(dois));
  assert.ok(fala(um).startsWith("alternativas: "));
});

test("a pausa sobrevive ao restart do servidor MCP", async () => {
  const primeiro = await subirServidor();
  const outro = await subirAgente(primeiro.url);
  try {
    const pausa = await reservar("sala-garagem", "14:00", "15:00", outro.url);
    await primeiro.parar();
    const segundo = await subirServidor({
      MCP_PORT: new URL(primeiro.url).port,
    });
    try {
      const fim = await enviar(
        "escolha=sala-fusca",
        tarefa(pausa).id,
        outro.url
      );
      assert.equal(estado(fim), "TASK_STATE_COMPLETED");
    } finally {
      await segundo.parar();
    }
  } finally {
    await outro.parar();
    await primeiro.parar();
  }
});

test("requestState, ids, traceparent e tools/list no que foi ao servidor", () => {
  const chamadas = proxy.gravados.map((g) => g.corpo);
  const metodos = chamadas.map((c) => c.method);
  assert.ok(metodos.indexOf("tools/list") < metodos.indexOf("tools/call"));
  const daTask = chamadas.filter((c) => c.method !== "server/discover");
  for (const { params } of daTask) {
    assert.ok(params._meta.traceparent.startsWith(`00-${TRACE}-`));
  }
  const retries = chamadas.filter((c) => c.params.requestState);
  assert.ok(retries.length >= 4);
  const ids = chamadas.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  for (const { params } of retries) {
    for (const resposta of respostas) {
      assert.ok(!resposta.includes(params.requestState.slice(0, 40)));
    }
  }
});
