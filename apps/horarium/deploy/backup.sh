#!/bin/bash
# Nightly encrypted backup of the whole database (cards, visits, photos and files) to the QNAP with restic.
#   deploy/backup.sh           back up now, keep 14 daily, 8 weekly, 12 monthly
#   deploy/backup.sh --check   restore the newest backup into a throwaway database and count the rows
# Cron (as the user that runs Docker):  30 2 * * * /path/to/opus-magnum/apps/horarium/deploy/backup.sh >> /var/log/horarium-backup.log 2>&1
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$DIR"
set -a; source .env; set +a
[[ -n "${BACKUP_REPO:-}" && -d "$BACKUP_REPO" ]] || { echo "BACKUP_REPO in deploy/.env must be a mounted QNAP folder." >&2; exit 1; }

RESTIC=(docker run --rm -i -e RESTIC_PASSWORD -v "$BACKUP_REPO:/repo" restic/restic:0.17.3 -r /repo)
"${RESTIC[@]}" cat config >/dev/null 2>&1 || "${RESTIC[@]}" init

if [[ "${1:-}" == "--check" ]]; then
  name="horarium-restore-check-$$"
  docker run -d --rm --name "$name" -e POSTGRES_PASSWORD=check postgres:16 >/dev/null
  trap 'docker rm -f "$name" >/dev/null 2>&1 || true' EXIT
  until docker exec "$name" pg_isready -U postgres >/dev/null 2>&1; do sleep 1; done
  sleep 2
  "${RESTIC[@]}" dump latest /horarium.dump | docker exec -i "$name" pg_restore -U postgres -d postgres --no-owner
  docker exec "$name" psql -U postgres -d postgres -tAc \
    "SELECT 'patients ' || (SELECT count(*) FROM patients) || ', appointments ' || (SELECT count(*) FROM appointments)"
  echo "Restore check OK"
  exit 0
fi

docker compose exec -T db pg_dump -U horarium -Fc -Z0 horarium \
  | "${RESTIC[@]}" backup --stdin --stdin-filename horarium.dump --tag horarium --host horarium
"${RESTIC[@]}" forget --tag horarium --group-by tags --keep-daily 14 --keep-weekly 8 --keep-monthly 12 --prune
echo "Backup done $(date -Is)"
