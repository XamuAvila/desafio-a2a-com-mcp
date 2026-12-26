import type { ServerContext } from "@modelcontextprotocol/server";
import {
  createRequestStateCodec,
  inputRequired,
  McpServer,
} from "@modelcontextprotocol/server";
import * as z from "zod";
import type { Central, Pedido } from "../dominio/central.ts";
import { ErroDeRegra } from "../dominio/central.ts";

// Dentro dos 5 a 30 minutos pedidos pelo enunciado.
const VALIDADE_SEGUNDOS = 600;
// O cliente devolve a resposta sob a mesma chave.
const CHAVE = "escolha_de_sala";

/** Tudo que o retry precisa: o servidor nao guarda nada entre as duas pernas. */
interface Selado {
  alternativas: string[];
  pedido: Pedido;
}

// inputResponses e entrada do cliente.
const RESPOSTA = z.object({
  action: z.enum(["accept", "decline", "cancel"]),
  content: z.object({ sala: z.string().optional() }).optional(),
});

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
export function criarFabrica(central: Central, segredo: string) {
  const codec = createRequestStateCodec<Selado>({
    key: segredo,
    ttlSeconds: VALIDADE_SEGUNDOS,
  });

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

  const recusar = (action: "decline" | "cancel") =>
    concluir({
      reserva: null,
      reservado: false,
      sala: null,
      inicio: null,
      fim: null,
      responsavel: null,
      politica: null,
      motivo: action === "decline" ? "recusado" : "cancelado",
    });

  /** Reserva se der; senao pergunta (MRTR) ou recusa por falta de alternativa. */
  const tentar = async (pedido: Pedido, ctx: ServerContext) => {
    central.validar(pedido.sala, pedido);
    if (central.conflitos(pedido.sala, pedido).length === 0) {
      return reservar(pedido);
    }
    const alternativas = central.alternativas(pedido.sala, pedido);
    if (alternativas.length === 0) {
      throw new ErroDeRegra("Sem alternativas disponiveis no intervalo");
    }
    // O SDK responde -32021 se o request nao declarou elicitation em form mode.
    return inputRequired({
      inputRequests: {
        [CHAVE]: inputRequired.elicit({
          message:
            "A sala pedida esta ocupada nesse intervalo. Escolha uma alternativa.",
          requestedSchema: {
            type: "object",
            properties: { sala: { type: "string", enum: alternativas } },
            required: ["sala"],
          },
        }),
      },
      requestState: await codec.mint({ pedido, alternativas }, ctx),
    });
  };

  return () => {
    const servidor = new McpServer(
      { name: "central-de-salas", version: "1.0.0" },
      // Falhou a verificacao: -32602 antes de o handler rodar.
      { requestState: { verify: codec.verify } }
    );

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
        description:
          "Reserva uma sala. Se o intervalo estiver ocupado, pergunta qual alternativa usar.",
        inputSchema: z.object({ ...INTERVALO, responsavel: z.string().min(1) }),
        outputSchema: RESERVA,
      },
      (argumentos, ctx) => {
        // Presente so no retry, e ja verificado (assinatura e validade). O
        // pedido vem dele: os argumentos reenviados pelo cliente sao ignorados.
        const selado = ctx.mcpReq.requestState<Selado>();
        if (!selado) {
          return tentar(argumentos, ctx);
        }
        const { pedido, alternativas } = selado;
        const resposta = RESPOSTA.safeParse(
          ctx.mcpReq.inputResponses?.[CHAVE]
        ).data;
        if (resposta?.action === "decline" || resposta?.action === "cancel") {
          return recusar(resposta.action);
        }
        const sala = resposta?.content?.sala;
        if (
          sala &&
          alternativas.includes(sala) &&
          central.conflitos(sala, pedido).length === 0
        ) {
          return reservar({ ...pedido, sala });
        }
        // Sem resposta, fora das alternativas ou tomada no meio tempo.
        return tentar(pedido, ctx);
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
