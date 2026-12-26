import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Central } from "../dominio/central.ts";

/** structuredContent e o mesmo JSON em texto, para clientes antigos. */
const concluir = <T extends Record<string, unknown>>(dados: T) => ({
  content: [{ type: "text" as const, text: JSON.stringify(dados) }],
  structuredContent: dados,
});

const SALA = z.object({
  id: z.string(),
  nome: z.string(),
  capacidade: z.number().int(),
  recursos: z.array(z.string()),
});

/**
 * Cada request HTTP ganha um McpServer novo (nao ha sessao); o que sobrevive
 * entre requests e so a central.
 */
export function criarFabrica(central: Central) {
  return () => {
    const servidor = new McpServer({
      name: "central-de-salas",
      version: "1.0.0",
    });

    servidor.registerTool(
      "listar_salas",
      {
        description: "Lista todas as salas com capacidade e recursos.",
        inputSchema: z.object({}),
        outputSchema: z.object({ salas: z.array(SALA) }),
      },
      () => concluir({ salas: central.salas })
    );

    servidor.registerResource(
      "politica-de-uso",
      "politica://uso",
      { title: "Politica de uso das salas", mimeType: "text/markdown" },
      (uri) => ({
        contents: [
          {
            uri: uri.href,
            mimeType: "text/markdown",
            text: central.politica.texto,
          },
        ],
      })
    );

    return servidor;
  };
}
