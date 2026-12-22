#!/bin/sh
# Preview start: migrate, fill an empty database with made-up demo data, then serve.
# The demo seed refuses to touch a database that already has patients, so this never adds demo rows to real data.
set -e
# Demo data only, so a fixed key for the authenticator-app secrets is fine here. The clinic server never
# runs this script: deploy/install.sh generates its own key.
export HORARIUM_TOTP_KEY="${HORARIUM_TOTP_KEY:-0000000000000000000000000000000000000000000000000000000000000001}"
# No phone system here: "Pokaż przykładowe połączenie" plays a made-up call in the "Kto dzwoni" corner.
export PHONE_DEMO="${PHONE_DEMO:-on}"
TSX=./node_modules/.bin/tsx
$TSX scripts/migrate.ts
$TSX scripts/seed-demo.ts || echo "demo seed skipped (database already has data)"
exec $TSX src/index.ts
