#!/usr/bin/env bash
# Confere a entrega com processos recem-iniciados: starter intacto, dependencias,
# validador (36 verificacoes) e colecao Bruno. Usa as portas 7300 e 7301.
set -euo pipefail
cd "$(dirname "$0")/.."

starter=$(git rev-list --max-parents=0 HEAD)
if ! git diff --quiet "$starter" -- dados validador exemplos; then
  echo "dados/, validador/ ou exemplos/ foram alterados" >&2
  exit 1
fi

# Lista fechada: nenhum SDK de LLM entra no caminho de execucao.
node -e '
const previstas = ["@a2a-js/sdk", "@modelcontextprotocol/client", "@modelcontextprotocol/node",
  "@modelcontextprotocol/server", "tsx", "zod"];
for (const pasta of ["servidor-mcp", "agente"]) {
  const deps = Object.keys(require(`./${pasta}/package.json`).dependencies);
  const extras = deps.filter((d) => !previstas.includes(d));
  if (extras.length) {
    console.error(`${pasta}: dependencia fora da lista: ${extras}`);
    process.exit(1);
  }
}'

REQUEST_STATE_SECRET=$(python3 -c "import secrets; print(secrets.token_hex(32))")
export REQUEST_STATE_SECRET
logs=$(mktemp -d)
pids=()

derrubar() {
  if [ ${#pids[@]} -gt 0 ]; then
    kill "${pids[@]}" 2>/dev/null || true
    wait "${pids[@]}" 2>/dev/null || true
  fi
  pids=()
}
trap derrubar EXIT

subir() {
  local pasta
  for pasta in servidor-mcp agente; do
    (cd "$pasta" && exec node --import tsx src/main.ts) 2>"$logs/$pasta.log" &
    pids+=($!)
    for _ in $(seq 100); do
      grep -q "ouvindo em" "$logs/$pasta.log" && break
      sleep 0.2
    done
    if ! grep -q "ouvindo em" "$logs/$pasta.log"; then
      cat "$logs/$pasta.log" >&2
      exit 1
    fi
  done
}

subir
python3 validador/validar.py --agente http://localhost:7300 --mcp http://localhost:7301
derrubar

subir
npm run --silent bruno
