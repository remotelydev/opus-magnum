#!/bin/bash
# Turn on https://<domain> for Horarium on the clinic server. Asks for the Cloudflare API token
# (Zone → DNS → Edit, only the dentaplus.pl zone) without showing it, keeps it only in deploy/.env.
#   bash ~/opus-magnum/apps/horarium/deploy/https.sh
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
[[ -f .env ]] || { echo "Run install.sh first." >&2; exit 1; }

read -rp "Domain [horarium.dentaplus.pl]: " domain
domain="${domain:-horarium.dentaplus.pl}"
read -rsp "Cloudflare API token (not shown): " token; echo
[[ -n "$token" ]] || { echo "No token given, nothing changed." >&2; exit 1; }

umask 077
grep -v -e '^HORARIUM_DOMAIN=' -e '^CLOUDFLARE_API_TOKEN=' .env > .env.new || true
{ echo "HORARIUM_DOMAIN=$domain"; echo "CLOUDFLARE_API_TOKEN=$token"; } >> .env.new
mv .env.new .env
echo "Saved to deploy/.env. Starting Horarium with HTTPS..."
exec bash "$DIR/install.sh" --no-pull
