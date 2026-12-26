import { criarCentral } from "./dominio/central.ts";
import { criarFabrica } from "./protocolo/servidor.ts";
import { escutar, registrar } from "./transporte/http.ts";

const segredo = process.env.REQUEST_STATE_SECRET ?? "";
if (Buffer.byteLength(segredo) < 32) {
  registrar(
    "defina REQUEST_STATE_SECRET com pelo menos 32 bytes aleatorios (veja o README)"
  );
  process.exit(1);
}

escutar(criarFabrica(criarCentral(), segredo), {
  porta: Number(process.env.MCP_PORT ?? 7301),
  host: process.env.MCP_HOST ?? "127.0.0.1",
});
