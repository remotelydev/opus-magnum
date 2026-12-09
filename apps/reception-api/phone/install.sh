#!/bin/bash
# Install or update the clinic telephone (Asterisk + transcriber) on the server where Horarium runs.
#   opus-magnum/apps/reception-api/phone/install.sh
# Needs Horarium's deploy/install.sh to have run (it creates PHONE_API_KEY). Changes nothing on the TG200.
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
HORARIUM_ENV="$DIR/../../horarium/deploy/.env"

key="$(grep -s '^PHONE_API_KEY=' "$HORARIUM_ENV" | cut -d= -f2- || true)"
[[ -n "$key" ]] || { echo "PHONE_API_KEY missing in $HORARIUM_ENV: run apps/horarium/deploy/install.sh first." >&2; exit 1; }

if [[ ! -f .env ]]; then
  umask 077
  ip="$(curl -fs --max-time 5 https://api.ipify.org || true)"
  {
    echo "# The clinic's public IP (ElevenLabs allows calls from it). Check after an ISP change."
    echo "PHONE_PUBLIC_IP=$ip"
    echo "PHONE_TG200_IP=192.168.1.182"
    echo "PHONE_LAN=192.168.1.0/24"
    echo "# The number imported in ElevenLabs (Phone numbers), exactly, with +48."
    echo "PHONE_ELEVENLABS_NUMBER="
    echo "PHONE_SITE=turek"
    echo "# on: in opening hours the desk phone rings PHONE_DESK_RING seconds before the bot."
    echo "PHONE_DESK_FIRST=off"
    echo "PHONE_DESK_RING=15"
    echo "PHONE_DESK_FALLBACK_RING=25"
    echo "PHONE_BOT_TIMEOUT=20"
    echo "# Desk phone (Yealink) SIP login: user recepcja, server = this server's LAN address."
    echo "PHONE_DESK_PASSWORD=$(openssl rand -hex 12)"
    echo "PHONE_API_KEY=$key"
  } > .env
  echo "Created phone/.env"
fi
# Keep the key in step with Horarium's deploy/.env.
sed -i "s|^PHONE_API_KEY=.*|PHONE_API_KEY=$key|" .env
set -a; source .env; set +a
missing=()
for name in PHONE_PUBLIC_IP PHONE_TG200_IP PHONE_ELEVENLABS_NUMBER PHONE_DESK_PASSWORD; do
  [[ -n "${!name:-}" ]] || missing+=("$name")
done
if (( ${#missing[@]} )); then
  echo "Fill in phone/.env first: ${missing[*]}" >&2
  exit 1
fi

docker compose build
docker compose run --rm --no-deps -T transcriber python -I /app/prompts.py /sounds
docker compose up -d --remove-orphans
for _ in $(seq 1 30); do
  docker compose exec -T asterisk asterisk -rx "core show uptime" >/dev/null 2>&1 && break
  sleep 2
done
docker compose exec -T asterisk asterisk -rx "pjsip show endpoints" | grep -E "Endpoint:|Contact:" || true
echo "Telephone is up on $(hostname -I | awk '{print $1}'):5060. The TG200 still sends calls wherever it did before."
