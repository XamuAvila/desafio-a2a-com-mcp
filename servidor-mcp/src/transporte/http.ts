import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import {
  localhostOriginValidation,
  toNodeHandler,
} from "@modelcontextprotocol/node";
import type { McpServerFactory } from "@modelcontextprotocol/server";
import {
  CLIENT_CAPABILITIES_META_KEY,
  createMcpHandler,
  PROTOCOL_VERSION_META_KEY,
  TRACEPARENT_META_KEY,
} from "@modelcontextprotocol/server";

const LIMITE_DO_CORPO = 1024 * 1024;

export const registrar = (linha: string) => process.stderr.write(`${linha}\n`);

async function lerCorpo(req: IncomingMessage) {
  const pedacos: Buffer[] = [];
  let tamanho = 0;
  for await (const pedaco of req) {
    tamanho += pedaco.length;
    if (tamanho > LIMITE_DO_CORPO) {
      throw new Error("corpo grande demais");
    }
    pedacos.push(pedaco);
  }
  return Buffer.concat(pedacos).toString("utf8");
}

const responderErro = (
  res: ServerResponse,
  id: unknown,
  code: number,
  message: string
) =>
  res.writeHead(400, { "content-type": "application/json" }).end(
    JSON.stringify({
      jsonrpc: "2.0",
      id: id ?? null,
      error: { code, message },
    })
  );

export function escutar(
  fabrica: McpServerFactory,
  { porta, host }: { porta: number; host: string }
) {
  // legacy "reject": so a revisao 2026-07-28, sem handshake nem sessao.
  const handler = toNodeHandler(
    createMcpHandler(fabrica, {
      legacy: "reject",
      onerror: (erro) => registrar(`erro ${erro.message}`),
    })
  );
  const origemPermitida = localhostOriginValidation();

  const atender = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.url !== "/mcp") {
      res.writeHead(404).end();
      return;
    }
    if (!origemPermitida(req, res)) {
      return;
    }
    if (req.method !== "POST") {
      await handler(req, res);
      return;
    }

    let corpo: {
      id?: unknown;
      method?: string;
      params?: {
        name?: string;
        requestState?: unknown;
        _meta?: Record<string, unknown>;
      };
    };
    try {
      corpo = JSON.parse(await lerCorpo(req));
    } catch {
      responderErro(res, null, -32_700, "Parse error");
      return;
    }
    const meta = corpo?.params?._meta;
    const traceparent = meta?.[TRACEPARENT_META_KEY];
    const nome = corpo?.params?.name;
    registrar(
      [
        `mcp method=${corpo?.method} id=${corpo?.id}`,
        nome ? `name=${nome}` : "",
        // Marca a segunda perna do MRTR; o valor nunca vai para o log.
        corpo?.params?.requestState === undefined ? "" : "retry=mrtr",
        traceparent ? `traceparent=${traceparent}` : "",
      ]
        .filter(Boolean)
        .join(" ")
    );

    // O SDK responde -32022 quando faltam o header e a versao no _meta juntos;
    // o enunciado pede -32602 para qualquer request sem os campos obrigatorios.
    const ehRequest = corpo?.method !== undefined && corpo.id !== undefined;
    const faltando = [
      PROTOCOL_VERSION_META_KEY,
      CLIENT_CAPABILITIES_META_KEY,
    ].filter((chave) => meta?.[chave] === undefined);
    if (ehRequest && faltando.length > 0) {
      responderErro(
        res,
        corpo.id,
        -32_602,
        `Invalid params: _meta sem ${faltando.join(", ")}`
      );
      return;
    }
    await handler(req, res, corpo);
  };

  const servidor = createServer((req, res) => {
    atender(req, res).catch((erro: Error) => {
      registrar(`erro ${erro.message}`);
      if (!res.headersSent) {
        res.writeHead(500).end();
      }
    });
  });
  servidor.listen(porta, host, () => {
    const { port } = servidor.address() as AddressInfo;
    registrar(`servidor MCP ouvindo em http://${host}:${port}/mcp`);
  });
  return servidor;
}
