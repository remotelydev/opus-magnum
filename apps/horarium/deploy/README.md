# Horarium on the clinic server

Real patient data. The preview setup (`../preview`) is for demo data only and must never run here.

Needs a Linux server in the clinic LAN with Docker (compose plugin), `git`, `curl` and `openssl`.

## Install and update

```bash
git clone https://github.com/remotelydev/opus-magnum.git
```

```bash
opus-magnum/apps/horarium/deploy/install.sh
```

The first run creates `deploy/.env` with a random database password and a backup password. Keep a copy of `RESTIC_PASSWORD` off the server. Running `install.sh` again moves to the newest `main`, rebuilds and restarts; the database stays in the `horarium_db` volume. The app listens on port 8790 of the server: reception opens `http://<server address>:8790`.

## First admin and logins

```bash
cd opus-magnum/apps/horarium/deploy && docker compose exec -e CLINIC_PASSWORD='at-least-10-chars' app ./node_modules/.bin/tsx scripts/create-user.ts admin admin "Administrator"
```

## Import from Versum

Copy the export files into `deploy/import/` (it is mounted read-only at `/import`), then in this order:

```bash
docker compose exec app ./node_modules/.bin/tsx scripts/import-versum-patients.ts /import/versum-pacjenci-YYYY-MM-DD.ndjson
```

```bash
docker compose exec app ./node_modules/.bin/tsx scripts/import-versum-visits.ts /import
```

```bash
docker compose exec app sh -c './node_modules/.bin/tsx scripts/import-versum-extras.ts /import/versum-dodatki-*.ndjson /import/versum-zalaczniki-*.zip'
```

Each import is safe to repeat. Delete the files from `deploy/import/` afterwards: the data is in the database and the backups.

## Backups

Mount a QNAP share on the server, set `BACKUP_REPO` in `deploy/.env` to that folder, then:

```bash
deploy/backup.sh
```

```bash
deploy/backup.sh --check
```

`--check` restores the newest backup into a throwaway database and prints the patient and visit counts. Add the nightly cron line from the top of `backup.sh`.
