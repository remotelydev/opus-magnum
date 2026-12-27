#!/usr/bin/env bash
# Builds the images that are deployed, starts them and checks them. Used by CI; runs locally too, next to
# the preview (its own compose project and ports).
#   tools/guardrails/smoke/run.sh
set -euo pipefail
cd "$(dirname "$0")/../../.."

export HORARIUM_SRC="$PWD" CLINIC_PASSWORD="smoke-smoke-smoke" PREVIEW_PORT="${PREVIEW_PORT:-8799}"
COMPOSE=(docker compose -p guardrails-smoke -f apps/horarium/preview/docker-compose.yml)
FLIGHT=""
cleanup() {
  status=$?
  if [ "$status" != 0 ]; then "${COMPOSE[@]}" logs --tail 50 app || true; fi
  "${COMPOSE[@]}" down -v >/dev/null 2>&1 || true
  docker stop guardrails-reception >/dev/null 2>&1 || true
  if [ -n "$FLIGHT" ]; then kill "$FLIGHT" 2>/dev/null || true; fi
}
trap cleanup EXIT

answers() {
  for _ in $(seq 120); do
    if curl -fsS "$1" >/dev/null 2>&1; then return 0; fi
    sleep 1
  done
  echo "no answer from $1" >&2
  return 1
}

"${COMPOSE[@]}" up -d --build
answers "http://127.0.0.1:$PREVIEW_PORT/health"
E2E_URL="http://127.0.0.1:$PREVIEW_PORT" E2E_PASSWORD="$CLINIC_PASSWORD" pnpm exec tsx tools/guardrails/smoke/browser.ts

# The server's own log after all that: errors, or warnings Node prints about the process.
if grep -qE '"level":(50|60)|Warning:' <("${COMPOSE[@]}" logs app); then
  grep -E '"level":(50|60)|Warning:' <("${COMPOSE[@]}" logs app) | head -20 >&2
  echo "the server logged errors or warnings" >&2
  exit 1
fi

docker build -q -f apps/reception-api/Dockerfile -t guardrails-reception-api .
docker run -d --rm --name guardrails-reception -p 127.0.0.1:8798:8788 guardrails-reception-api >/dev/null
answers http://127.0.0.1:8798/health

# Started from the repository root, not its own folder: config must not be read relative to the caller (5401bcb).
apps/flight-tracks-api/node_modules/.bin/tsx apps/flight-tracks-api/src/index.ts >/dev/null &
FLIGHT=$!
answers "http://127.0.0.1:$(node -p 'require("./apps/flight-tracks-api/config/default.json").server.port')/health"
