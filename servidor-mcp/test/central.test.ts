import assert from "node:assert/strict";
import { test } from "node:test";
import { criarCentral } from "../src/dominio/central.ts";

const as = (hora: string) => `2026-11-03T${hora}:00-03:00`;
const das = (inicio: string, fim: string) => ({
  inicio: as(inicio),
  fim: as(fim),
});

const SEM_SALA = /^Sala inexistente: sala-delorean$/u;
const INVERTIDO = /^Intervalo invalido: fim deve ser posterior a inicio$/u;
const JANELA =
  /^Fora da janela de uso: a politica permite reservas entre 08:00 e 20:00$/u;
const DURACAO =
  /^Duracao acima do limite: a politica permite no maximo 2 horas$/u;

test("a versao da politica vem da primeira linha do arquivo", () => {
  assert.equal(criarCentral().politica.versao, "2026-11-01");
});

test("erros de regra com as mensagens exatas", () => {
  const central = criarCentral();
  const recusa = (sala: string, inicio: string, fim: string, erro: RegExp) =>
    assert.throws(() => central.validar(sala, das(inicio, fim)), {
      message: erro,
    });
  recusa("sala-delorean", "09:00", "10:00", SEM_SALA);
  recusa("sala-aquario", "10:00", "09:00", INVERTIDO);
  recusa("sala-aquario", "10:00", "10:00", INVERTIDO);
  recusa("sala-aquario", "07:00", "08:00", JANELA);
  recusa("sala-aquario", "07:59", "08:30", JANELA);
  recusa("sala-aquario", "19:30", "20:30", JANELA);
  recusa("sala-aquario", "09:00", "11:01", DURACAO);
});

test("limites da janela e da duracao sao aceitos, em qualquer fuso", () => {
  const central = criarCentral();
  central.validar("sala-aquario", das("08:00", "10:00"));
  central.validar("sala-aquario", das("18:00", "20:00"));
  central.validar("sala-aquario", {
    inicio: "2026-11-03T11:00:00Z",
    fim: "2026-11-03T12:00:00Z",
  });
});

test("reserva aparece nas consultas seguintes e intervalos encostados nao conflitam", () => {
  const central = criarCentral();
  const nova = central.reservar({
    sala: "sala-aquario",
    ...das("09:00", "10:00"),
    responsavel: "Doc",
  });
  assert.equal(nova.id, "res-0003");
  assert.deepEqual(
    central.conflitos("sala-aquario", das("09:30", "10:30")).map((r) => r.id),
    ["res-0003"]
  );
  assert.deepEqual(
    central.conflitos("sala-aquario", das("10:00", "11:00")),
    []
  );
});

test("alternativas: livres, capacidade igual ou maior, ate tres, por capacidade e id", () => {
  const central = criarCentral();
  assert.deepEqual(
    central.alternativas("sala-garagem", das("14:00", "15:00")),
    ["sala-fusca", "sala-mirante"]
  );
  assert.deepEqual(central.alternativas("sala-fusca", das("16:00", "17:00")), [
    "sala-garagem",
    "sala-mirante",
  ]);
  assert.deepEqual(
    central.alternativas("sala-aquario", das("09:00", "10:00")),
    ["sala-porao", "sala-fusca", "sala-garagem"]
  );
  assert.deepEqual(
    central.alternativas("sala-mirante", das("09:00", "10:00")),
    []
  );
});
