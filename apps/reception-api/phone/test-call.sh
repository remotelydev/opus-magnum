#!/bin/bash
# A test call through the whole path without the TG200: Asterisk calls the bot (or, if it does not answer,
# whatever a caller would get), records 20 s of what the caller hears and prints the text.
set -euo pipefail
cd "$(dirname "$0")"
seconds=20
docker compose exec -T asterisk rm -f /recordings/test/last.wav
docker compose exec -T asterisk asterisk -rx "channel originate Local/s@inbound extension s@test-listen" >/dev/null
sleep $((seconds + 5))
docker compose exec -T asterisk sh -c 'ls -l /recordings/test/last.wav' || { echo "Nothing recorded." >&2; exit 1; }
echo "--- What the caller heard:"
docker compose exec -T transcriber node_modules/.bin/tsx src/phone-transcriber.ts /recordings/test/last.wav
docker compose exec -T asterisk rm -f /recordings/test/last.wav
docker compose logs --since 2m asterisk | grep -E "WARNING|NOTICE.*Callback|Bot did not answer" | tail -5 || true
