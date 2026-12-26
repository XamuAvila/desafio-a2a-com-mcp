import { McpServer } from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Central, Pedido } from "../dominio/central.ts";
import { ErroDeRegra } from "../dominio/central.ts";

/** structuredContent e o mesmo JSON em texto, para clientes antigos. */
const concluir = <T extends Record<string, unknown>>(dados: T) => ({
  content: [{ type: "text" as const, text: JSON.stringify(dados) }],
  structuredContent: dados,
});

// Mesmas chaves no caminho que reserva e no que recusa; o que nao se aplica e null.
const TEXTO = z.string().nullable();
const RESERVA = z.object({
  reserva: TEXTO,
  reservado: z.boolean(),
  sala: TEXTO,
  inicio: TEXTO,
  fim: TEXTO,
  responsavel: TEXTO,
  politica: TEXTO,
  motivo: TEXTO,
});

const SALA = z.object({
  id: z.string(),
  nome: z.string(),
  capacidade: z.number().int(),
  recursos: z.array(z.string()),
});

// Data e hora com fuso obrigatorio: sem ele o resultado dependeria do servidor.
const INSTANTE = z.iso.datetime({ offset: true });
const INTERVALO = { sala: z.string().min(1), inicio: INSTANTE, fim: INSTANTE };

/**
 * Cada request HTTP ganha um McpServer novo (nao ha sessao); o que sobrevive
 * entre requests e so a central.
 */
export function criarFabrica(central: Central) {
  const reservar = (pedido: Pedido) => {
    const { id, ...dados } = central.reservar(pedido);
    return concluir({
      reserva: id,
      reservado: true,
      ...dados,
      politica: central.politica.versao,
      motivo: null,
    });
  };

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

    servidor.registerTool(
      "consultar_disponibilidade",
      {
        description:
          "Diz se uma sala esta livre no intervalo, e quais reservas conflitam.",
        inputSchema: z.object(INTERVALO),
        outputSchema: z.object({
          sala: z.string(),
          livre: z.boolean(),
          conflitos: z.array(
            z.object({
              id: z.string(),
              inicio: z.string(),
              fim: z.string(),
              responsavel: z.string(),
            })
          ),
        }),
      },
      ({ sala, inicio, fim }) => {
        central.validar(sala, { inicio, fim });
        const conflitos = central
          .conflitos(sala, { inicio, fim })
          .map(({ sala: _, ...reserva }) => reserva);
        return concluir({ sala, livre: conflitos.length === 0, conflitos });
      }
    );

    servidor.registerTool(
      "reservar_sala",
      {
        description: "Reserva uma sala em um intervalo.",
        inputSchema: z.object({ ...INTERVALO, responsavel: z.string().min(1) }),
        outputSchema: RESERVA,
      },
      (pedido) => {
        central.validar(pedido.sala, pedido);
        if (central.conflitos(pedido.sala, pedido).length > 0) {
          throw new ErroDeRegra("Sem alternativas disponiveis no intervalo");
        }
        return reservar(pedido);
      }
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
