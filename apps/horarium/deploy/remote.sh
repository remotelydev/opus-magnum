#!/bin/bash
# Updates Horarium on the clinic server from another computer and returns when the update is over:
#   apps/horarium/deploy/remote.sh user@server
# Runs install.sh there in the foreground, so there is nothing to poll: the exit code is install.sh's own.
# (A loop around `pgrep -f deploy/install.sh` over ssh matches its own shell and never ends.)
# A second update started while one is running is refused. The output is also kept on the server in
# ~/horarium-deploy.log. A dropped connection can stop the update: run it again, install.sh is repeatable.
set -euo pipefail
host="${1:?usage: remote.sh user@server}"
exec ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=15 "$host" 'bash -s' <<'REMOTE'
set -euo pipefail
exec 9>"$HOME/.horarium-deploy.lock"
flock -n 9 || { echo "Another update is running; see ~/horarium-deploy.log on the server." >&2; exit 75; }
"$HOME/opus-magnum/apps/horarium/deploy/install.sh" </dev/null 2>&1 | tee "$HOME/horarium-deploy.log"
REMOTE
