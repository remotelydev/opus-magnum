#!/bin/bash
# Install or update Horarium on the clinic server (Linux with Docker and the compose plugin).
#   git clone https://github.com/remotelydev/opus-magnum.git && opus-magnum/apps/horarium/deploy/install.sh
# Running it again updates to the newest main and restarts; the database volume is kept.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
REPO="$(cd "$DIR/../../.." && pwd)"
cd "$DIR"

docker compose version >/dev/null 2>&1 || { echo "Docker with the compose plugin is needed first." >&2; exit 1; }

if [[ "${1:-}" != "--no-pull" ]]; then
  # Two lines: in a "fetch && checkout" list a failed fetch would not stop the script.
  git -C "$REPO" fetch -q origin main
  git -C "$REPO" checkout -q --detach origin/main
fi

if [[ ! -f .env ]]; then
  umask 077
  {
    echo "POSTGRES_PASSWORD=$(openssl rand -hex 24)"
    echo "RESTIC_PASSWORD=$(openssl rand -hex 24)"
    echo "# Folder on the QNAP (mounted on this server) that holds the nightly backups."
    echo "BACKUP_REPO="
  } > .env
  echo "Created deploy/.env. Copy RESTIC_PASSWORD somewhere safe off this server: without it the backups cannot be read."
fi
# Settings added after the first install: appended once, existing values are never changed.
add_setting() { grep -q "^$1=" .env || { echo "$1=$2" >> .env; echo "Added $1 to deploy/.env"; }; }
add_setting HORARIUM_TOTP_KEY "$(openssl rand -hex 32)"
# The reception bot's key to Horarium, and the key its call transcripts are encrypted with.
add_setting BOT_API_KEY "$(openssl rand -hex 24)"
add_setting TRANSCRIPT_KEY "$(openssl rand -hex 32)"
# The clinic telephone's key to the bot (apps/reception-api/phone reads it from here).
add_setting PHONE_API_KEY "$(openssl rand -hex 24)"
mkdir -p import
set -a; source .env; set +a

COMPOSE=(docker compose -f docker-compose.yml)
if [[ -n "${HORARIUM_DOMAIN:-}" && -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  COMPOSE+=(-f docker-compose.https.yml)
  if [[ -n "${TUNNEL_TOKEN:-}" ]]; then
    COMPOSE+=(-f docker-compose.tunnel.yml)
  fi
elif [[ -n "${TUNNEL_TOKEN:-}" ]]; then
  echo "TUNNEL_TOKEN is set but HTTPS is not: run deploy/https.sh first. The tunnel stays off." >&2
fi
# Recepcja AI next to Horarium: RECEPTION=on in deploy/.env, plus ELEVENLABS_TOOL_SECRET,
# ELEVENLABS_WEBHOOK_SECRET and RECEPTION_TUNNEL_TOKEN (agent.dentaplus.pl).
if [[ "${RECEPTION:-}" == "on" ]]; then
  COMPOSE+=(-f docker-compose.reception.yml)
fi
"${COMPOSE[@]}" up -d --build --remove-orphans
for _ in $(seq 1 60); do
  curl -fs "http://127.0.0.1:${HORARIUM_PORT:-8790}/health" >/dev/null 2>&1 && break
  sleep 2
done
curl -fs "http://127.0.0.1:${HORARIUM_PORT:-8790}/health" >/dev/null || { "${COMPOSE[@]}" logs --tail 50 app; exit 1; }
echo "Horarium is up at http://$(hostname -I | awk '{print $1}'):${HORARIUM_PORT:-8790} ($(git -C "$REPO" rev-parse --short HEAD))"
if [[ -n "${HORARIUM_DOMAIN:-}" && -n "${CLOUDFLARE_API_TOKEN:-}" ]]; then
  for _ in $(seq 1 45); do
    curl -fs --resolve "$HORARIUM_DOMAIN:443:127.0.0.1" "https://$HORARIUM_DOMAIN/health" >/dev/null 2>&1 && break
    sleep 2
  done
  if curl -fs --resolve "$HORARIUM_DOMAIN:443:127.0.0.1" "https://$HORARIUM_DOMAIN/health" >/dev/null 2>&1; then
    echo "HTTPS is up at https://$HORARIUM_DOMAIN"
  else
    echo "HTTPS is not ready yet (certificate). Last Caddy lines:" >&2
    "${COMPOSE[@]}" logs --tail 20 caddy >&2
  fi
fi
if [[ " ${COMPOSE[*]} " == *" docker-compose.tunnel.yml "* ]]; then
  # Not a pipe: grep -q stops reading at the first match, and with pipefail that reads as "not found".
  for _ in $(seq 1 30); do
    grep -q "Registered tunnel connection" <("${COMPOSE[@]}" logs cloudflared 2>&1) && break
    sleep 2
  done
  if grep -q "Registered tunnel connection" <("${COMPOSE[@]}" logs cloudflared 2>&1); then
    echo "Tunnel is connected: Horarium answers at its public hostname from Cloudflare Zero Trust."
  else
    echo "The tunnel has not connected yet. Last lines:" >&2
    "${COMPOSE[@]}" logs --tail 20 cloudflared >&2
  fi
fi
if [[ " ${COMPOSE[*]} " == *" docker-compose.reception.yml "* ]]; then
  for _ in $(seq 1 30); do
    curl -fs "http://127.0.0.1:8788/health" >/dev/null 2>&1 && break
    sleep 2
  done
  if curl -fs "http://127.0.0.1:8788/health" >/dev/null 2>&1; then
    echo "Recepcja AI is up (reception-api on 127.0.0.1:8788)."
  else
    echo "Recepcja AI is not answering yet. Last lines:" >&2
    "${COMPOSE[@]}" logs --tail 30 reception >&2
  fi
fi
