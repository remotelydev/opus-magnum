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
    echo "# One entry per SIM, comma-separated, no spaces: called number (TG200 route hotline) = site = number imported in ElevenLabs for that site's agent."
    echo "# Empty: every call goes to PHONE_SITE and PHONE_ELEVENLABS_NUMBER."
    echo "PHONE_LINES="
    echo "# Site whose desk phones (recepcja, recepcja2) ring. Other sites: recepcja-<site>, else PHONE_FORWARD."
    echo "# site=number, comma-separated: in that site's opening hours its calls ring this mobile through the TG200 instead of the bot."
    echo "PHONE_FORWARD="
    echo "PHONE_DESK_SITE=turek"
    echo "# on: a site with no reception of its own (no recepcja-<site>, no PHONE_FORWARD) rings PHONE_DESK_SITE's desk phones while that site is open."
    echo "PHONE_DESK_SHARE=on"
    echo "# on: in opening hours the desk phone rings PHONE_DESK_RING seconds before the bot."
    echo "PHONE_DESK_FIRST=off"
    echo "PHONE_DESK_RING=15"
    echo "PHONE_DESK_FALLBACK_RING=25"
    echo "PHONE_BOT_TIMEOUT=20"
    echo "# A bot call shorter than this counts as not answered (ElevenLabs answers and hangs up when out of credits)."
    echo "PHONE_BOT_MIN_SECONDS=4"
    echo "# Switches: bot and recording on/off, and the hours they work in (e.g. 08:00-19:59, * = always)."
    echo "PHONE_BOT=on"
    echo "PHONE_RECORD=on"
    echo "PHONE_AI_HOURS=*"
    echo "# off: while the clinic is open (Horarium hours and closed dates) the desk answers, not the bot."
    echo "PHONE_BOT_OPEN=off"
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

ls asterisk/sounds/*.ulaw >/dev/null 2>&1 || echo "No prompts in asterisk/sounds yet (pnpm --filter reception-api phone:prompts): callers would hear silence instead of them." >&2
docker compose build
docker compose pull whisper
docker compose up -d --remove-orphans
for _ in $(seq 1 30); do
  docker compose exec -T asterisk asterisk -rx "core show uptime" >/dev/null 2>&1 && break
  sleep 2
done
docker compose exec -T asterisk asterisk -rx "pjsip show endpoints" | grep -E "Endpoint:|Contact:" || true
for _ in $(seq 1 90); do curl -fs -o /dev/null http://127.0.0.1:8789/ && break; sleep 5; done
curl -fs -o /dev/null http://127.0.0.1:8789/ && echo "Whisper is up." || echo "Whisper is not up yet (first start downloads about 600 MB): docker compose logs whisper" >&2
echo "Telephone is up on $(hostname -I | awk '{print $1}'):5060. The TG200 still sends calls wherever it did before."
