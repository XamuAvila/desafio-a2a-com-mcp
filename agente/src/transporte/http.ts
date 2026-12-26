import type { IncomingMessage } from "node:http";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { AgentCard } from "@a2a-js/sdk";
import type { AgentExecutor } from "@a2a-js/sdk/server";
import {
  DefaultRequestHandler,
  InMemoryTaskStore,
  JsonRpcTransportHandler,
  ServerCallContext,
} from "@a2a-js/sdk/server";
import { criarCard } from "../protocolo/card.ts";

const LIMITE_DO_CORPO = 1024 * 1024;
// W3C Trace Context; o que nao casar e ignorado.
const TRACEPARENT = /^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/u;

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

export function escutar(
  executor: AgentExecutor,
  { porta, host }: { porta: number; host: string }
) {
  const servidor = createServer();
  servidor.listen(porta, host, () => {
    const { port } = servidor.address() as AddressInfo;
    const base = `http://${host}:${port}`;
    const card = criarCard(base);
    // Sem checagem do header A2A-Version: os clientes do desafio nao o mandam.
    const rpc = new JsonRpcTransportHandler(
      new DefaultRequestHandler(card, new InMemoryTaskStore(), executor)
    );

    const responder = async (req: IncomingMessage) => {
      if (req.method === "GET" && req.url === "/.well-known/agent-card.json") {
        return AgentCard.toJSON(card);
      }
      if (req.method !== "POST" || req.url !== "/a2a") {
        return;
      }
      const cabecalho = req.headers.traceparent;
      const traceparent =
        typeof cabecalho === "string" && TRACEPARENT.test(cabecalho)
          ? cabecalho
          : undefined;
      const contexto = new ServerCallContext({
        state: new Map([["traceparent", traceparent]]),
      });
      const resposta = await rpc.handle(await lerCorpo(req), contexto);
      if (Symbol.asyncIterator in resposta) {
        return {
          jsonrpc: "2.0",
          id: null,
          error: { code: -32_004, message: "Streaming nao suportado" },
        };
      }
      return resposta;
    };

    servidor.on("request", (req, res) => {
      responder(req)
        .then((corpo) => {
          if (corpo === undefined) {
            res.writeHead(404).end();
            return;
          }
          res
            .writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify(corpo));
        })
        .catch((erro: Error) => {
          registrar(`erro ${erro.message}`);
          res.writeHead(500).end();
        });
    });
    registrar(`agente A2A ouvindo em ${base}`);
  });
  return servidor;
}
