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

const VERSAO = /^versao:\s*(\S+)/;

const ler = (arquivo: string) =>
  readFileSync(new URL(`../../../dados/${arquivo}`, import.meta.url), "utf8");

/** Estado em memoria, carregado de dados/ quando o processo sobe. */
export function criarCentral() {
  const salas: Sala[] = JSON.parse(ler("salas.json"));
  const reservas: Reserva[] = JSON.parse(ler("reservas.json"));
  const texto = ler("politica-de-uso.md");
  const versao = VERSAO.exec(texto)?.[1];
  if (!versao) {
    throw new Error("dados/politica-de-uso.md sem a linha versao:");
  }

  return { politica: { texto, versao }, salas, reservas };
}

export type Central = ReturnType<typeof criarCentral>;
