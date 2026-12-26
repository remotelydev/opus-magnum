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

`install.sh` also adds `HORARIUM_TOTP_KEY` (encrypts the authenticator-app secrets) to `deploy/.env` when it is missing. Keep a copy of the key next to `RESTIC_PASSWORD`: it is not in the database backups, and without it everyone has to set up the app again.

Calendars show a change made elsewhere at once, and reception's lists a missed call, a bot's request or a patient's text. To go back to a refresh every 20-30 s only, put `LIVE_CALENDAR=off` in `deploy/.env` and run `deploy/install.sh --no-pull` (restarts the installed version).

From another computer with ssh access, one command does the update and returns when it is over (no polling; the exit code tells whether it worked):

```bash
apps/horarium/deploy/remote.sh user@server
```

## Texts in the background (off by default)

Moving a visit with "Powiadom pacjenta SMS-em", a text of reception's own wording, a plan reminder and a cancellation through the bot wait until the SMS gateway confirms the text. With `SMS_BACKGROUND=on` they wait about a second and the text goes on in the background. It was tested with a fake gateway only, so try it with one text first, at a quiet moment.

1. Prepare a patient card that has a staff member's phone number, with a visit in the future.
2. Before switching on, move that visit with a text and note how long the answer takes, to compare.
3. Add this line to `deploy/.env` on the server:

```
SMS_BACKGROUND=on
```

4. Restart with it. `--no-pull` keeps the installed version; without it the newest `main` is installed too. The app is away for a few seconds.

```bash
opus-magnum/apps/horarium/deploy/install.sh --no-pull
```

5. Check that it is on: this prints `"background":true`.

```bash
cd opus-magnum/apps/horarium/deploy && docker compose logs app | grep "sms gateway" | tail -1 | grep -o '"background":[a-z]*'
```

6. Move the visit to another time, with the text. Look at:
   - the answer: within about a second, "Wysłano SMS do pacjenta" or "SMS do pacjenta ... jest wysyłany";
   - the phone: exactly one text, with the new time;
   - after the text arrives, reload: the visit's history says "Wysłano pacjentowi SMS z nowym terminem", and "Łączność" on the card shows it as sent;
   - "Przypomnienia SMS": nothing about this text under "Do obsłużenia".

If two texts arrive, or a text that arrived is listed as not sent, or one that did not arrive is shown as sent, go back.

To go back, remove the line (or write `SMS_BACKGROUND=off`) and run `install.sh --no-pull` again. Texts still open at that moment are not sent again; each is under "Do obsłużenia": "SMS nie wyszedł" (it never reached the gateway: text or call the patient) or "Nie wiadomo, czy SMS wyszedł" (ask the patient first). Then tick them off.

## Recepcja AI (the reception bot) on the same server

`install.sh` adds `BOT_API_KEY` (the bot's key to Horarium) and `TRANSCRIPT_KEY` (encrypts call transcripts) to `deploy/.env`. Keep a copy of `TRANSCRIPT_KEY` next to `RESTIC_PASSWORD`. To run the bot next to Horarium, add these lines to `deploy/.env` and run `install.sh` again:

```
RECEPTION=on
ELEVENLABS_TOOL_SECRET=
ELEVENLABS_WEBHOOK_SECRET=
RECEPTION_TUNNEL_TOKEN=
```

The two ElevenLabs values are the ones the agent was set up with (`apps/reception-api/.env` on the Mac). `RECEPTION_TUNNEL_TOKEN` is the token of the `reception-api` tunnel in Cloudflare Zero Trust; its public hostname `agent.dentaplus.pl` must point at `http://reception:8788` (not `127.0.0.1`). Stop the tunnel on the Mac first, or both answer. The bot talks to Horarium inside the compose network and keeps its transcripts in the `horarium_reception_data` volume (deleted after 32 days, not in the backups).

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

First the name points at the server's clinic address (clinic and VPN only); the next section moves it to the Cloudflare Tunnel.

1. Cloudflare → dentaplus.pl → DNS: `A horarium 192.168.1.185`, proxy off (grey cloud). Add `CAA horarium 0 issue "letsencrypt.org"` too: the apex CAA allows only Netlify's Let's Encrypt account.
2. Cloudflare → My Profile → API Tokens → Create token → "Edit zone DNS", zone `dentaplus.pl` only.
3. On the server: `bash ~/opus-magnum/apps/horarium/deploy/https.sh`. It asks for the token without showing it, keeps it only in `deploy/.env` and restarts with Caddy (`docker-compose.https.yml`), which gets the certificate through Cloudflare DNS. Nothing is opened on the router.
4. Caddy passes the real computer's address on (`TRUST_PROXY`) for the login lockouts. Keep the plain-HTTP port 8790 open for the registration iPads and as the fallback when the internet is down (next section).

## One address for everyone: horarium.dentaplus.pl through a Cloudflare Tunnel

Both clinics and the doctors' phones open https://horarium.dentaplus.pl, which goes through a Cloudflare Tunnel: the server connects out to Cloudflare, so nothing is opened on the router and the server is not reachable directly from the internet. Cloudflare serves the certificate.

Everyone logs in the same way everywhere: password and the 6-digit code from the app, a session lasts 12 hours, no computer is remembered. Staff ask for their own account from anywhere ("Nie masz konta? Załóż je"); it stays off until an admin approves it on "Konta". While 20 requests wait, new ones are refused. Through the tunnel, pairing a registration iPad (`/rejestracja`, password only) and the reception bot's `/api/public/staff` and `/api/public/opening-hours` are refused: those use the server's clinic address, e.g. `http://192.168.1.185:8790/rejestracja` (keep port 8790 open, i.e. no `HORARIUM_BIND=127.0.0.1`).

The clinic now reaches Horarium through its internet line. If the line is down, open `http://192.168.1.185:8790` in the clinic.

1. HTTPS is on (section above).
2. Cloudflare → Zero Trust → Networks → Tunnels → Create a tunnel → Cloudflared, name it `horarium`. Copy the token from the install command shown (the long text starting with `eyJ`); do not run that command.
3. On the server (restarts Caddy, a few seconds without HTTPS):

```bash
bash ~/opus-magnum/apps/horarium/deploy/tunnel.sh
```

4. Cloudflare → dentaplus.pl → SSL/TLS → Edge Certificates: the Universal certificate covering `*.dentaplus.pl` must be Active.
5. Cloudflare → dentaplus.pl → DNS: delete `A horarium 192.168.1.185` (keep the CAA record: the server's own certificate still renews through it).
6. In the tunnel: Public hostname → `horarium` . `dentaplus.pl`, service `HTTP`, URL `caddy:8080`. Cloudflare adds the DNS record itself.
7. Recommended: Security → WAF → Custom rules → block when Hostname equals `horarium.dentaplus.pl` and Country does not equal Poland (a doctor abroad then has no access until the rule is paused).

Back to clinic-only: delete the public hostname, add `A horarium 192.168.1.185` (grey cloud) again, then `tunnel.sh stop`.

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

A repeated visit import rewrites only visits whose Versum record changed. Add `--force` after a change to the import's mapping (its code, the price list's names, the staff names).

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
