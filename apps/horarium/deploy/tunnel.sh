#!/bin/bash
# Turn on access from outside the clinic (doctors' phones, the other clinic) through a Cloudflare Tunnel.
# Needs HTTPS first (deploy/https.sh). Asks for the tunnel token without showing it and keeps it only in
# deploy/.env; then restarts Caddy and starts the tunnel. Nothing is opened on the router.
#   bash ~/opus-magnum/apps/horarium/deploy/tunnel.sh        (turn on, or replace the token)
#   bash ~/opus-magnum/apps/horarium/deploy/tunnel.sh stop   (turn off)
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
[[ -f .env ]] || { echo "Run install.sh first." >&2; exit 1; }
grep -q '^CLOUDFLARE_API_TOKEN=.' .env || { echo "Turn on HTTPS first: bash $DIR/https.sh" >&2; exit 1; }

umask 077
if [[ "${1:-}" == "stop" ]]; then
  grep -v -e '^TUNNEL_TOKEN=' -e '^OPEN_SIGNUP=' .env > .env.new || true
  mv .env.new .env
  docker compose -f docker-compose.yml -f docker-compose.https.yml -f docker-compose.tunnel.yml rm -sf cloudflared >/dev/null 2>&1 || true
  echo "Tunnel token removed. Restarting without the tunnel..."
  exec bash "$DIR/install.sh" --no-pull
fi

echo "Cloudflare Zero Trust -> Networks -> Tunnels -> your tunnel -> the install command ends with the token (eyJ...)."
read -rsp "Tunnel token (not shown): " token; echo
token="${token##* }"
[[ "$token" == eyJ* ]] || { echo "That does not look like a tunnel token (it starts with eyJ). Nothing changed." >&2; exit 1; }

read -rp "May staff ask for an account from outside the clinic (an admin still approves)? [Y/n]: " open
[[ "${open:-y}" =~ ^[YyTt] ]] && open=on || open=off

grep -v -e '^TUNNEL_TOKEN=' -e '^OPEN_SIGNUP=' .env > .env.new || true
{ echo "TUNNEL_TOKEN=$token"; echo "OPEN_SIGNUP=$open"; } >> .env.new
mv .env.new .env
echo "Saved to deploy/.env. Restarting Caddy and starting the tunnel..."
exec bash "$DIR/install.sh" --no-pull
