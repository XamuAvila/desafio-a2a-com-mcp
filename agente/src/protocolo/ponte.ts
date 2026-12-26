import { randomUUID } from "node:crypto";
import type { Message, Part } from "@a2a-js/sdk";
import { Role, TaskState } from "@a2a-js/sdk";
import type {
  AgentExecutor,
  ExecutionEventBus,
  RequestContext,
} from "@a2a-js/sdk/server";
import { AgentEvent } from "@a2a-js/sdk/server";
import { FORMATO_DO_PEDIDO, lerPedido } from "../dominio/mensagens.ts";
import type { ClienteMcp, ResultadoDeTool } from "./mcp-cliente.ts";

const FERRAMENTA = "reservar_sala";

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
  };
}

type Task = ReturnType<typeof abrirTask>;

export function criarPonte(mcp: ClienteMcp): AgentExecutor {
  const concluir = (
    task: Task,
    resultado: ResultadoDeTool,
    politica: string
  ) => {
    const texto = (resultado.content ?? []).map((c) => c.text ?? "").join("");
    if (resultado.isError || resultado.resultType === "input_required") {
      task.estado(TaskState.TASK_STATE_FAILED, texto);
      return;
    }
    const dados = resultado.structuredContent as Record<string, unknown>;
    const { reserva, sala, inicio, fim, responsavel } = dados;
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
    const resultado = await mcp.chamar(FERRAMENTA, { ...pedido }, traceparent);
    concluir(task, resultado, politica);
  };

  return {
    async execute(ctx, bus) {
      const task = abrirTask(ctx, bus);
      const texto = textoDe(ctx.userMessage.parts);
      const traceparent = ctx.context.state.get("traceparent") as
        | string
        | undefined;
      task.nascer();
      try {
        await reservar(task, texto, traceparent);
      } catch (erro) {
        task.estado(TaskState.TASK_STATE_FAILED, (erro as Error).message);
      }
      bus.finished();
    },

    // CancelTask esta fora do escopo; a recusa do usuario e escolha=recusar.
    cancelTask: () => Promise.reject(new Error("CancelTask nao suportado")),
  };
}
