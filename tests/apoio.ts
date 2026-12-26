import type { ChildProcess } from "node:child_process";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

export const SEGREDO = "segredo-somente-de-teste-".padEnd(64, "0");
export const PROTOCOLO = "2026-07-28";

const OUVINDO = /ouvindo em (?<url>http:\/\/\S+)/u;

export interface Processo {
  log: () => string;
  parar: () => Promise<void>;
  url: string;
}

/** Sobe um dos dois processos numa porta livre e espera ele anunciar a URL. */
export function subir(
  pasta: "agente" | "servidor-mcp",
  env: Record<string, string>
): Promise<Processo> {
  const filho: ChildProcess = spawn(
    process.execPath,
    ["--import", "tsx", "src/main.ts"],
    {
      cwd: fileURLToPath(new URL(`../${pasta}/`, import.meta.url)),
      env: { ...process.env, ...env },
      stdio: ["ignore", "ignore", "pipe"],
    }
  );
  let log = "";
  const parar = async () => {
    if (filho.exitCode === null && filho.signalCode === null) {
      filho.kill();
      await once(filho, "exit");
    }
  };
  return new Promise((resolve, reject) => {
    const limite = setTimeout(() => {
      filho.kill();
      reject(new Error(`${pasta} nao subiu:\n${log}`));
    }, 20_000);
    filho.stderr?.on("data", (pedaco) => {
      log += pedaco;
      const url = OUVINDO.exec(log)?.groups?.url;
      if (url) {
        clearTimeout(limite);
        resolve({ url, log: () => log, parar });
      }
    });
    filho.on("exit", (codigo) => {
      clearTimeout(limite);
      reject(new Error(`${pasta} saiu com ${codigo}:\n${log}`));
    });
  });
}

export const subirServidor = (env: Record<string, string> = {}) =>
  subir("servidor-mcp", {
    MCP_PORT: "0",
    REQUEST_STATE_SECRET: SEGREDO,
    ...env,
  });

export const subirAgente = (mcpUrl: string) =>
  subir("agente", { AGENT_PORT: "0", MCP_URL: mcpUrl });

// biome-ignore lint/suspicious/noExplicitAny: os testes inspecionam JSON cru do wire
export type Json = any;

let proximoId = 0;

export interface OpcoesMcp {
  cabecalhos?: Record<string, string>;
  capacidades?: object;
  meta?: object;
}

/** Fala HTTP cru com o servidor MCP, como o validador. */
export async function mcp(
  url: string,
  metodo: string,
  params: Json = {},
  opcoes: OpcoesMcp = {}
) {
  const nome = params.name ?? params.uri;
  proximoId += 1;
  const resposta = await fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": PROTOCOLO,
      "mcp-method": metodo,
      ...(nome ? { "mcp-name": nome } : {}),
      ...opcoes.cabecalhos,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: proximoId,
      method: metodo,
      params: {
        ...params,
        _meta: opcoes.meta ?? {
          "io.modelcontextprotocol/protocolVersion": PROTOCOLO,
          "io.modelcontextprotocol/clientCapabilities": opcoes.capacidades ?? {
            elicitation: { form: {} },
          },
        },
      },
    }),
  });
  return { status: resposta.status, corpo: (await resposta.json()) as Json };
}

export const chamar = (
  url: string,
  nome: string,
  argumentos: object,
  extra: object = {},
  opcoes: OpcoesMcp = {}
) =>
  mcp(
    url,
    "tools/call",
    { name: nome, arguments: argumentos, ...extra },
    opcoes
  );

export const horario = (hora: string) => `2026-11-03T${hora}:00-03:00`;
export const pedido = (
  sala: string,
  inicio: string,
  fim: string,
  responsavel = "Marty"
) => ({ sala, inicio: horario(inicio), fim: horario(fim), responsavel });
