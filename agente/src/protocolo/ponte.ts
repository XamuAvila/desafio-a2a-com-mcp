import { randomUUID } from "node:crypto";
import type { Message, Part } from "@a2a-js/sdk";
import { Role, TaskState } from "@a2a-js/sdk";
import type {
  AgentExecutor,
  ExecutionEventBus,
  RequestContext,
} from "@a2a-js/sdk/server";
import { AgentEvent } from "@a2a-js/sdk/server";
import {
  FORMATO_DO_PEDIDO,
  lerEscolha,
  lerPedido,
  RECUSA,
} from "../dominio/mensagens.ts";
import type { ClienteMcp, ResultadoDeTool } from "./mcp-cliente.ts";

const FERRAMENTA = "reservar_sala";

/**
 * O que o agente guarda de uma Task pausada, so em memoria e nunca devolvido ao
 * cliente A2A. O requestState e opaco: entra e sai sem ser lido.
 */
interface Pausa {
  alternativas: string[];
  argumentos: Record<string, unknown>;
  chave: string;
  politica: string;
  requestState: string | undefined;
  traceparent: string | undefined;
}

/** A parte do request elicitation/create que interessa ao agente. */
interface Elicitacao {
  requestedSchema: {
    properties: { sala: { const?: string; enum?: string[] } };
  };
}

const linhaDeAlternativas = (alternativas: string[]) =>
  `alternativas: ${alternativas.join(", ")}`;

const parte = (value: string): Part => ({
  content: { $case: "text", value },
  metadata: undefined,
  filename: "",
  mediaType: "",
});

const textoDe = (partes: Part[] = []) =>
  partes
    .map((p) => (p.content?.$case === "text" ? p.content.value : ""))
    .join("");

/** Publica os eventos de uma Task no barramento do SDK A2A. */
function abrirTask(ctx: RequestContext, bus: ExecutionEventBus) {
  const { taskId, contextId } = ctx;

  const mensagem = (texto: string): Message => ({
    messageId: randomUUID(),
    taskId,
    contextId,
    role: Role.ROLE_AGENT,
    parts: [parte(texto)],
    metadata: undefined,
    extensions: [],
    referenceTaskIds: [],
  });

  const situacao = (state: TaskState, texto?: string) => ({
    state,
    message: texto === undefined ? undefined : mensagem(texto),
    timestamp: new Date().toISOString(),
  });

  return {
    id: taskId,

    estado(state: TaskState, texto?: string) {
      bus.publish(
        AgentEvent.statusUpdate({
          taskId,
          contextId,
          status: situacao(state, texto),
          metadata: undefined,
        })
      );
    },

    artifact(name: string, texto: string) {
      bus.publish(
        AgentEvent.artifactUpdate({
          taskId,
          contextId,
          artifact: {
            artifactId: randomUUID(),
            name,
            description: "",
            parts: [parte(texto)],
            metadata: undefined,
            extensions: [],
          },
          append: false,
          lastChunk: true,
          metadata: undefined,
        })
      );
    },

    nascer() {
      bus.publish(
        AgentEvent.task({
          id: taskId,
          contextId,
          status: situacao(TaskState.TASK_STATE_SUBMITTED),
          artifacts: [],
          history: [ctx.userMessage],
          metadata: undefined,
        })
      );
      this.estado(TaskState.TASK_STATE_WORKING);
    },

    /** O primeiro evento de um novo turno tambem precisa ser a Task. */
    retornar() {
      const atual = ctx.task;
      if (atual) {
        const status = situacao(TaskState.TASK_STATE_WORKING);
        bus.publish(AgentEvent.task({ ...atual, status }));
      }
    },
  };
}

type Task = ReturnType<typeof abrirTask>;

export function criarPonte(mcp: ClienteMcp): AgentExecutor {
  const pausas = new Map<string, Pausa>();

  /** Traduz o resultado da tool em estado da Task. */
  const concluir = (
    task: Task,
    resultado: ResultadoDeTool,
    contexto: Omit<Pausa, "alternativas" | "chave" | "requestState">
  ) => {
    // A PONTE (ida): o input_required do MCP vira TASK_STATE_INPUT_REQUIRED.
    if (resultado.resultType === "input_required") {
      const [pergunta] = Object.entries(resultado.inputRequests ?? {});
      if (!pergunta) {
        throw new Error("input_required sem inputRequests");
      }
      const [chave, { params }] = pergunta;
      const { sala } = (params as Elicitacao).requestedSchema.properties;
      // Com uma so alternativa, o schema pode vir como const.
      const alternativas = sala.enum ?? [String(sala.const)];
      pausas.set(task.id, {
        ...contexto,
        chave,
        alternativas,
        requestState: resultado.requestState,
      });
      task.estado(
        TaskState.TASK_STATE_INPUT_REQUIRED,
        linhaDeAlternativas(alternativas)
      );
      return;
    }
    if (resultado.isError) {
      const texto = (resultado.content ?? []).map((c) => c.text ?? "").join("");
      task.estado(TaskState.TASK_STATE_FAILED, texto);
      return;
    }
    const dados = resultado.structuredContent as Record<string, unknown>;
    if (!dados.reservado) {
      task.estado(
        TaskState.TASK_STATE_CANCELED,
        "Reserva recusada: nenhuma sala foi reservada."
      );
      return;
    }
    const { reserva, sala, inicio, fim, responsavel } = dados;
    const { politica } = contexto;
    task.artifact(
      "reserva",
      JSON.stringify({ reserva, sala, inicio, fim, responsavel, politica })
    );
    task.estado(
      TaskState.TASK_STATE_COMPLETED,
      `Reserva ${reserva} confirmada na ${sala}.`
    );
  };

  const reservar = async (
    task: Task,
    texto: string,
    traceparent: string | undefined
  ) => {
    const pedido = lerPedido(texto);
    if (!pedido) {
      task.estado(TaskState.TASK_STATE_REJECTED, FORMATO_DO_PEDIDO);
      return;
    }
    // Descoberta em runtime: o agente nao carrega a lista de tools no codigo.
    const ferramentas = await mcp.ferramentas(traceparent);
    if (!ferramentas.includes(FERRAMENTA)) {
      throw new Error(`O servidor MCP nao oferece ${FERRAMENTA}`);
    }
    const politica = await mcp.versaoDaPolitica(traceparent);
    const argumentos = { ...pedido };
    const resultado = await mcp.chamar(FERRAMENTA, argumentos, traceparent);
    concluir(task, resultado, { argumentos, politica, traceparent });
  };

  const retomar = async (
    task: Task,
    texto: string,
    traceparent: string | undefined
  ) => {
    const pausa = pausas.get(task.id);
    if (!pausa) {
      return;
    }
    const escolha = lerEscolha(texto);
    const recusou = escolha === RECUSA;
    if (!(recusou || pausa.alternativas.includes(escolha ?? ""))) {
      task.estado(
        TaskState.TASK_STATE_INPUT_REQUIRED,
        linhaDeAlternativas(pausa.alternativas)
      );
      return;
    }
    pausas.delete(task.id);
    const resposta = recusou
      ? { action: "decline" }
      : { action: "accept", content: { sala: escolha } };
    // O trace-id e o da Task: o do pedido que a abriu, se ele veio.
    const trace = pausa.traceparent ?? traceparent;
    // A PONTE (volta): mesmo tools/call, id novo, requestState ecoado.
    const resultado = await mcp.chamar(FERRAMENTA, pausa.argumentos, trace, {
      inputResponses: { [pausa.chave]: resposta },
      requestState: pausa.requestState,
    });
    concluir(task, resultado, { ...pausa, traceparent: trace });
  };

  return {
    async execute(ctx, bus) {
      const task = abrirTask(ctx, bus);
      const texto = textoDe(ctx.userMessage.parts);
      const traceparent = ctx.context.state.get("traceparent") as
        | string
        | undefined;
      // O SDK ja recusou antes daqui mensagem para Task terminal.
      const nova = !ctx.task;
      if (nova) {
        task.nascer();
      } else {
        task.retornar();
      }
      try {
        await (nova ? reservar : retomar)(task, texto, traceparent);
      } catch (erro) {
        pausas.delete(task.id);
        task.estado(TaskState.TASK_STATE_FAILED, (erro as Error).message);
      }
      bus.finished();
    },

    // CancelTask esta fora do escopo; a recusa do usuario e escolha=recusar.
    cancelTask: () => Promise.reject(new Error("CancelTask nao suportado")),
  };
}
