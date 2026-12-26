import { setTimeout as esperar } from "node:timers/promises";
import type { ClienteMcp } from "./protocolo/mcp-cliente.ts";
import { conectar } from "./protocolo/mcp-cliente.ts";
import { criarPonte } from "./protocolo/ponte.ts";
import { escutar, registrar } from "./transporte/http.ts";

const mcpUrl = process.env.MCP_URL ?? "http://127.0.0.1:7301/mcp";

// A ordem de subida dos dois processos nao importa.
async function esperarServidor(avisar = true): Promise<ClienteMcp> {
  try {
    return await conectar(mcpUrl);
  } catch (erro) {
    if (avisar) {
      registrar(
        `aguardando o servidor MCP em ${mcpUrl}: ${(erro as Error).message}`
      );
    }
    await esperar(1000);
    return esperarServidor(false);
  }
}

escutar(criarPonte(await esperarServidor()), {
  porta: Number(process.env.AGENT_PORT ?? 7300),
  host: process.env.AGENT_HOST ?? "127.0.0.1",
});
