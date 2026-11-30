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

`install.sh` also adds `HORARIUM_TOTP_KEY` (encrypts the authenticator-app secrets), `TRUSTED_NETWORKS=192.168.1.0/24` and `TRUSTED_EXCLUDE=192.168.1.1` (the router, through which VPN clients may arrive) to `deploy/.env` when they are missing. Keep a copy of the key next to `RESTIC_PASSWORD`: it is not in the database backups, and without it everyone has to set up the app again.

## First admin and logins

The login is the person's e-mail. The password is a temporary one: at the first login, after setting up the second factor in the browser, the person chooses their own password, and nothing else opens until they do (`--keep-password` skips that).

```bash
cd opus-magnum/apps/horarium/deploy && docker compose exec -e CLINIC_PASSWORD='at-least-10-chars' app ./node_modules/.bin/tsx scripts/create-user.ts anna@example.com admin "Anna Kowalska"
```

Lost phone and no backup codes: another admin resets it in the app, or on the server:

```bash
docker compose exec app ./node_modules/.bin/tsx scripts/reset-2fa.ts anna@example.com
```

## HTTPS at horarium.dentaplus.pl

The name only resolves to the server's clinic address, so it works in the clinic and over the VPN, never from the internet.

1. Cloudflare → dentaplus.pl → DNS: `A horarium 192.168.1.185`, proxy off (grey cloud). Add `CAA horarium 0 issue "letsencrypt.org"` too: the apex CAA allows only Netlify's Let's Encrypt account.
2. Cloudflare → My Profile → API Tokens → Create token → "Edit zone DNS", zone `dentaplus.pl` only.
3. On the server: `bash ~/opus-magnum/apps/horarium/deploy/https.sh`. It asks for the token without showing it, keeps it only in `deploy/.env` and restarts with Caddy (`docker-compose.https.yml`), which gets the certificate through Cloudflare DNS. Nothing is opened on the router.
4. Caddy passes the real computer's address on (`TRUST_PROXY`), so trusted clinic computers and sign-ups keep working. Once everyone uses the new address, `HORARIUM_BIND=127.0.0.1` in `deploy/.env` and `install.sh --no-pull` close the old plain-HTTP port 8790.

## Import from Versum

First the price list from dentaplus.pl (99 services with a first-guess length each; adds only what is missing, never overwrites edits made on "Usługi"):

```bash
docker compose exec app ./node_modules/.bin/tsx scripts/import-pricelist.ts
```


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
