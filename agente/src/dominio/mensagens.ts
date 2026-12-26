/** O formato fixo das duas mensagens do cliente. Nenhuma regra de sala aqui. */
const PEDIDO =
  /^reservar sala=(?<sala>\S+) inicio=(?<inicio>\S+) fim=(?<fim>\S+) responsavel=(?<responsavel>.+)$/u;
const ESCOLHA = /^escolha=(?<sala>\S+)$/u;

export const RECUSA = "recusar";
export const FORMATO_DO_PEDIDO =
  "Pedido invalido: use reservar sala=<id> inicio=<iso8601> fim=<iso8601> responsavel=<nome>";

export const lerPedido = (texto: string) => PEDIDO.exec(texto.trim())?.groups;

export const lerEscolha = (texto: string) =>
  ESCOLHA.exec(texto.trim())?.groups?.sala;
