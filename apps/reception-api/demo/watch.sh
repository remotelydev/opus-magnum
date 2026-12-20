#!/bin/bash
# Keeps the Recepcja AI demo up on the Mac. Run every 5 minutes by launchd (see install.sh):  watch.sh <repo dir>
# State in <repo dir>/.demo: src/ (own clone, on the main install.sh fetched), .env (keys), data/ (agent ids,
# demo.json), status.json, watch.log. Each run: rebuild if install.sh fetched a newer main, put the demo data
# back to the start once a night (after 03:00), and point the ElevenLabs demo agent at the tunnel's address
# whenever it changes.
set -u
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:/usr/bin:/bin:/usr/sbin:/sbin"

REPO_DIR="${1:?usage: watch.sh <repo dir>}"
STATE="$REPO_DIR/.demo"
PROJECT="recepcja-demo"
HORARIUM="http://127.0.0.1:8792"
API="http://127.0.0.1:8789"

log() { echo "$(date '+%F %T') $*"; }
notify() { osascript -e "display notification \"$1\" with title \"Recepcja AI demo\"" >/dev/null 2>&1 || true; }
envval() { grep -E "^$1=" "$STATE/.env" | tail -1 | cut -d= -f2- | tr -d '"'"'"' '; }
status() { # state url note
  printf '{"state":"%s","url":"%s","horarium":"%s","sha":"%s","agent":"%s","note":"%s","at":"%s"}\n' \
    "$1" "$2" "$HORARIUM" "$sha" "$(grep -oE '"agentId": *"[^"]+"' "$STATE/data/elevenlabs-demo.json" 2>/dev/null | cut -d'"' -f4)" \
    "$(printf '%s' "$3" | tr -d '"\\')" "$(date -u +%FT%TZ)" > "$STATE/status.json"
}

docker info >/dev/null 2>&1 || exit 0 # Docker Desktop not running yet

token=$(envval DEMO_TUNNEL_TOKEN)
profile=quick; [[ -n "$token" ]] && profile=named
dc() { DEMO_SRC="$STATE/src" DEMO_DATA="$STATE/data" COMPOSE_PROFILES="$profile" \
  docker compose -p "$PROJECT" -f "$STATE/docker-compose.yml" --env-file "$STATE/.env" "$@"; }
sha=$(git -C "$STATE/src" rev-parse HEAD)
mkdir -p "$STATE/data"

# The made-up clinic with the demo number in it; reception-api restarts when it changes.
phone=$(envval DEMO_PHONE)
sed "s/+48000000000/${phone:-+48000000000}/" "$STATE/src/apps/reception-api/config/demo.json" > "$STATE/data/demo.json.new"
config_changed=0
cmp -s "$STATE/data/demo.json.new" "$STATE/data/demo.json" || { mv "$STATE/data/demo.json.new" "$STATE/data/demo.json"; config_changed=1; }
rm -f "$STATE/data/demo.json.new"

# Once a night: what callers booked yesterday disappears, the made-up calendar starts again.
today=$(date +%F)
if [[ ! -f "$STATE/reset-date" ]]; then
  echo "$today" > "$STATE/reset-date"
elif [[ "$(date +%H)" -ge 3 && "$(cat "$STATE/reset-date")" != "$today" ]]; then
  log "nightly reset of the demo data"
  dc rm -sf horarium db >/dev/null 2>&1
  docker volume rm "${PROJECT}_demo-db" >/dev/null 2>&1
  echo "$today" > "$STATE/reset-date"
fi

if [[ "$sha" != "$(cat "$STATE/built-sha" 2>/dev/null)" ]]; then
  log "building ${sha:0:7}"
  status building "" "build ${sha:0:7}"
  echo "$sha" > "$STATE/built-sha" # a failed build is not retried until install.sh runs again
  rm -f "$STATE/synced" # the prompt may have changed with the code
  if ! dc up -d --build --remove-orphans; then
    log "build failed"; status failed "" "build failed, see .demo/watch.log"; notify "Build demo się nie udał, szczegóły w .demo/watch.log"; exit 0
  fi
  config_changed=0
else
  dc up -d --remove-orphans >/dev/null 2>&1
fi
if [[ "$config_changed" == 1 ]]; then
  log "config changed, restarting reception"; dc restart reception >/dev/null; rm -f "$STATE/synced"
fi
# The other tunnel kind, after DEMO_TUNNEL_TOKEN was added or removed.
other=tunnel-named; [[ "$profile" == named ]] && other=tunnel
docker rm -f "${PROJECT}-${other}-1" >/dev/null 2>&1

for _ in $(seq 1 90); do curl -sf "$API/health" >/dev/null && curl -sf "$HORARIUM/health" >/dev/null && break; sleep 2; done
if ! curl -sf "$API/health" >/dev/null || ! curl -sf "$HORARIUM/health" >/dev/null; then
  log "demo did not become healthy"; status failed "" "Horarium or reception-api not healthy"; exit 0
fi

tunnel_url() {
  if [[ "$profile" == named ]]; then envval DEMO_PUBLIC_URL | sed 's#/*$##'; return; fi
  dc logs tunnel 2>&1 | grep -oE 'https://[a-z0-9]+(-[a-z0-9]+)+\.trycloudflare\.com' | tail -1
}
url=""
for _ in $(seq 1 30); do url=$(tunnel_url); [[ -n "$url" ]] && curl -sf -m 10 "$url/health" >/dev/null && break; sleep 2; done
if [[ -z "$url" ]] || ! curl -sf -m 10 "$url/health" >/dev/null; then
  log "tunnel not reachable (${url:-no address}), restarting it"
  [[ "$profile" == quick ]] && dc restart tunnel >/dev/null 2>&1
  status failed "$url" "tunnel not reachable, retrying in 5 minutes"; exit 0
fi

if [[ -z "$(envval ELEVENLABS_API_KEY)" ]]; then
  status needs_key "$url" "put ELEVENLABS_API_KEY in .demo/.env"; exit 0
fi
if [[ "$url" != "$(cat "$STATE/synced" 2>/dev/null)" || ! -f "$STATE/data/elevenlabs-demo.json" ]]; then
  log "pointing the demo agent at $url"
  if dc exec -T reception node_modules/.bin/tsx scripts/elevenlabs-agent.ts "$url" turek; then
    echo "$url" > "$STATE/synced"
    notify "Demo gotowe"
  else
    log "agent sync failed"; status failed "$url" "agent sync failed, see .demo/watch.log"; exit 0
  fi
fi
status ok "$url" ""
