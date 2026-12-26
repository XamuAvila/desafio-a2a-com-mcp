import { readFileSync } from "node:fs";

export interface Sala {
  capacidade: number;
  id: string;
  nome: string;
  recursos: string[];
}

export interface Reserva {
  fim: string;
  id: string;
  inicio: string;
  responsavel: string;
  sala: string;
}

const VERSAO = /^versao:\s*(?<versao>\S+)/u;

// A politica de uso vale no horario de Sao Paulo (-03:00, sem horario de verao).
const HORA = 3_600_000;
const DIA = 24 * HORA;
const ABRE = 8 * HORA;
const FECHA = 20 * HORA;
const DURACAO_MAXIMA = 2 * HORA;

export interface Intervalo {
  fim: string;
  inicio: string;
}

export interface Pedido extends Intervalo {
  responsavel: string;
  sala: string;
}

/** Recusa de negocio: a mensagem chega ao cliente como veio. */
export class ErroDeRegra extends Error {}

const local = (instante: string) => {
  const ms = Date.parse(instante) - 3 * HORA;
  const dia = Math.floor(ms / DIA);
  return { ms, dia, hora: ms - dia * DIA };
};

const ler = (arquivo: string) =>
  readFileSync(new URL(`../../../dados/${arquivo}`, import.meta.url), "utf8");

/** Estado em memoria, carregado de dados/ quando o processo sobe. */
export function criarCentral() {
  const salas: Sala[] = JSON.parse(ler("salas.json"));
  const reservas: Reserva[] = JSON.parse(ler("reservas.json"));
  const texto = ler("politica-de-uso.md");
  const versao = VERSAO.exec(texto)?.groups?.versao;
  if (!versao) {
    throw new Error("dados/politica-de-uso.md sem a linha versao:");
  }

  const validar = (sala: string, intervalo: Intervalo) => {
    if (!salas.some((s) => s.id === sala)) {
      throw new ErroDeRegra(`Sala inexistente: ${sala}`);
    }
    const inicio = local(intervalo.inicio);
    const fim = local(intervalo.fim);
    if (fim.ms <= inicio.ms) {
      throw new ErroDeRegra(
        "Intervalo invalido: fim deve ser posterior a inicio"
      );
    }
    if (inicio.dia !== fim.dia || inicio.hora < ABRE || fim.hora > FECHA) {
      throw new ErroDeRegra(
        "Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00"
      );
    }
    if (fim.ms - inicio.ms > DURACAO_MAXIMA) {
      throw new ErroDeRegra(
        "Duracao acima do limite: a politica permite no maximo 2 horas"
      );
    }
  };

  const conflitos = (sala: string, intervalo: Intervalo) => {
    const inicio = Date.parse(intervalo.inicio);
    const fim = Date.parse(intervalo.fim);
    return reservas.filter(
      (r) =>
        r.sala === sala &&
        Date.parse(r.inicio) < fim &&
        inicio < Date.parse(r.fim)
    );
  };

  const reservar = (pedido: Pedido): Reserva => {
    const { sala, inicio, fim, responsavel } = pedido;
    const numero = String(reservas.length + 1).padStart(4, "0");
    const reserva = {
      id: `res-${numero}`,
      sala,
      inicio,
      fim,
      responsavel,
    };
    reservas.push(reserva);
    return reserva;
  };

  /**
   * Salas livres no intervalo com capacidade igual ou maior que a da pedida:
   * no maximo tres, por capacidade crescente e, no empate, por id.
   */
  const alternativas = (sala: string, intervalo: Intervalo) => {
    const minima = salas.find((s) => s.id === sala)?.capacidade ?? 0;
    return salas
      .filter(
        (s) =>
          s.id !== sala &&
          s.capacidade >= minima &&
          conflitos(s.id, intervalo).length === 0
      )
      .sort((a, b) => a.capacidade - b.capacidade || (a.id < b.id ? -1 : 1))
      .slice(0, 3)
      .map((s) => s.id);
  };

  return {
    politica: { texto, versao },
    salas,
    validar,
    conflitos,
    alternativas,
    reservar,
  };
}

export type Central = ReturnType<typeof criarCentral>;
