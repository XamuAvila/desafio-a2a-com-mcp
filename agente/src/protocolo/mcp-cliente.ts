import { randomBytes } from "node:crypto";
import {
  Client,
  StreamableHTTPClientTransport,
} from "@modelcontextprotocol/client";

const POLITICA = "politica://uso";
const VERSAO = /^versao:\s*(?<versao>\S+)/u;

/** O que o agente le de um tools/call, completo ou input_required. */
export interface ResultadoDeTool {
  content?: { text?: string; type: string }[];
  inputRequests?: Record<string, { method: string; params?: unknown }>;
  isError?: boolean;
  requestState?: string;
  resultType?: string;
  structuredContent?: unknown;
}

export interface Continuacao {
  inputResponses: Record<string, unknown>;
  requestState: string | undefined;
}

/** Mesmo trace-id do cliente A2A, com um span novo a cada request MCP. */
function meta(traceparent: string | undefined) {
  if (!traceparent) {
    return {};
  }
  const [versao, traceId, , flags] = traceparent.split("-");
  const span = randomBytes(8).toString("hex");
  return { _meta: { traceparent: `${versao}-${traceId}-${span}-${flags}` } };
}

export async function conectar(url: string) {
  const cliente = new Client(
    { name: "agente-central-de-salas", version: "1.0.0" },
    {
      capabilities: { elicitation: { form: {} } },
      versionNegotiation: { mode: { pin: "2026-07-28" } },
      // Sem auto-resposta: o input_required cru vira pausa da Task.
      inputRequired: { autoFulfill: false },
    }
  );
  await cliente.connect(new StreamableHTTPClientTransport(new URL(url)));

  return {
    async ferramentas(traceparent?: string) {
      const { tools } = await cliente.listTools(meta(traceparent), {
        cacheMode: "refresh",
      });
      return tools.map((t) => t.name);
    },

    async versaoDaPolitica(traceparent?: string) {
      const { contents } = await cliente.readResource(
        { uri: POLITICA, ...meta(traceparent) },
        { cacheMode: "refresh" }
      );
      const [primeiro] = contents;
      const texto = primeiro && "text" in primeiro ? primeiro.text : "";
      const versao = VERSAO.exec(texto)?.groups?.versao;
      if (!versao) {
        throw new Error(`${POLITICA} sem a linha versao:`);
      }
      return versao;
    },

    async chamar(
      nome: string,
      argumentos: Record<string, unknown>,
      traceparent?: string,
      continuacao?: Continuacao
    ): Promise<ResultadoDeTool> {
      // Cada chamada e um request novo, com id de JSON-RPC proprio.
      const params = {
        name: nome,
        arguments: argumentos,
        ...meta(traceparent),
        ...continuacao,
      };
      return (await cliente.callTool(params, {
        allowInputRequired: true,
      })) as ResultadoDeTool;
    },
  };
}

export type ClienteMcp = Awaited<ReturnType<typeof conectar>>;
