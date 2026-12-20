#!/bin/bash
# One-time setup on the Mac: the Recepcja AI demo (bot with its own number, made-up clinic, demo Horarium).
#   apps/reception-api/demo/install.sh             install, or update to the newest main, and start
#   apps/reception-api/demo/install.sh --reset     put the demo data back to the start now
#   apps/reception-api/demo/install.sh --uninstall stop the demo and remove its watcher
# Needs Docker Desktop. Separate from the Horarium preview (8791): the demo stays on the main it was installed
# from until you run this again, so a pull request never changes what callers hear.
set -euo pipefail
REPO_DIR="$(cd "$(dirname "$0")/../../.." && pwd)"
STATE="$REPO_DIR/.demo"
LABEL="dev.opus-magnum.recepcja-demo"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
export PATH="/usr/local/bin:/opt/homebrew/bin:/Applications/Docker.app/Contents/Resources/bin:$HOME/.docker/bin:$PATH"
dc() { DEMO_SRC="$STATE/src" DEMO_DATA="$STATE/data" docker compose -p recepcja-demo -f "$STATE/docker-compose.yml" --env-file "$STATE/.env" --profile quick --profile named "$@"; }

if [[ "${1:-}" == "--uninstall" ]]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  [[ -f "$STATE/docker-compose.yml" ]] && dc down 2>/dev/null || true
  echo "Demo stopped and watcher removed. Keys and the agent id stay in $STATE (delete the folder to drop them)."
  exit 0
fi

if [[ "${1:-}" == "--reset" ]]; then
  dc rm -sf horarium db >/dev/null
  docker volume rm recepcja-demo_demo-db >/dev/null
  date +%F > "$STATE/reset-date"
  bash "$STATE/watch.sh" "$REPO_DIR"
  echo "Demo data is back to the start."
  exit 0
fi

docker info >/dev/null 2>&1 || { echo "Start Docker Desktop first." >&2; exit 1; }
mkdir -p "$STATE/data"
if [[ -d "$STATE/src/.git" ]]; then
  git -C "$STATE/src" fetch -q origin main && git -C "$STATE/src" checkout -q --force --detach FETCH_HEAD
else
  git clone -q https://github.com/remotelydev/opus-magnum.git "$STATE/src"
fi

if [[ ! -f "$STATE/.env" ]]; then
  rnd() { openssl rand -hex "$1"; }
  cat > "$STATE/.env" <<ENV
# Recepcja AI demo. Fill in ELEVENLABS_API_KEY (ElevenLabs → Developers → API keys) and, once you have it,
# DEMO_PHONE (the demo number with +48, the bot says it when asked). The rest is generated; keep it here.
ELEVENLABS_API_KEY=
DEMO_PHONE=
CLINIC_PASSWORD=$(rnd 8)
BOT_API_KEY=$(rnd 24)
ELEVENLABS_TOOL_SECRET=$(rnd 24)
# Longest call in seconds (anyone can ring a public number).
DEMO_MAX_SECONDS=300
# Optional stable address: a named Cloudflare tunnel's token and its https://hostname.
DEMO_TUNNEL_TOKEN=
DEMO_PUBLIC_URL=
ENV
  chmod 600 "$STATE/.env"
fi

cp "$REPO_DIR/apps/reception-api/demo/watch.sh" "$REPO_DIR/apps/reception-api/demo/docker-compose.yml" "$STATE/"
rm -f "$STATE/built-sha" # build the fresh main now

launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
mkdir -p "$(dirname "$PLIST")"
cat > "$PLIST" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key>
  <array><string>/bin/bash</string><string>$STATE/watch.sh</string><string>$REPO_DIR</string></array>
  <key>StartInterval</key><integer>300</integer>
  <key>RunAtLoad</key><true/>
  <key>StandardOutPath</key><string>$STATE/watch.log</string>
  <key>StandardErrorPath</key><string>$STATE/watch.log</string>
</dict>
</plist>
PLIST
launchctl bootstrap "gui/$(id -u)" "$PLIST"

echo "Installed. The first build takes a few minutes; a notification appears when the demo is ready."
echo "Demo Horarium: http://127.0.0.1:8792 (logins recepcja / admin, password CLINIC_PASSWORD in .demo/.env)"
grep -q '^ELEVENLABS_API_KEY=.' "$STATE/.env" || echo "Next: put your ElevenLabs API key in $STATE/.env (ELEVENLABS_API_KEY=)."
