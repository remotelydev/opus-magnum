# Clinic telephone (Asterisk)

Runs on the clinic server next to Horarium and the bot, as its own compose project (`phone`), so it never restarts Horarium.

```
GSM (Play SIM) → TG200 (192.168.1.182) → Asterisk (this server) ─┬→ ElevenLabs bot (TCP, sip.rtc.elevenlabs.io)
                                                                 ├→ desk phone (Yealink, user "recepcja")
                                                                 └→ "oddzwonimy" + callback request in Horarium
```

What a caller gets (`asterisk/conf/extensions.conf`):

Switches in `phone/.env`: `PHONE_BOT=off` takes the bot out (the desk rings `PHONE_DESK_RING` + `PHONE_DESK_FALLBACK_RING` seconds in opening hours, then 4.), `PHONE_RECORD=off` stops the notice, recording and transcription of reception calls, `PHONE_AI_HOURS` (e.g. `08:00-19:59`, Warsaw time, `*` = always) limits both to those hours, and `PHONE_BOT_OPEN=off` (default) keeps the bot out while a site is open by Horarium's opening hours and closed dates and one of its desk phones is registered: the desk answers then, and Ola only takes calls when the clinic is closed. A site with no desk phone online keeps the bot. Change, then `install.sh`; `dialplan show globals` shows the values.

1. `PHONE_DESK_FIRST=on` only: in opening hours the desk phone rings `PHONE_DESK_RING` (15) seconds first.
2. The bot. Not recorded here: Ola tells callers the call is kept as text only, and ElevenLabs sends that text to reception-api.
3. The bot does not answer within `PHONE_BOT_TIMEOUT` (20) seconds, refuses the call, or hangs up within `PHONE_BOT_MIN_SECONDS` (4), which is what ElevenLabs does when the agent is unavailable (no credits): in opening hours the desk phone rings `PHONE_DESK_FALLBACK_RING` (25) seconds.
4. Nobody answered: "oddzwonimy" and a "Nieodebrane połączenie" callback request on Horarium's "Od bota" list with the caller's number (a hidden number only hears "prosimy zadzwonić później").

When a call goes to the desk phone (or a site's forward mobile), before the recording notice and so about 9.5 s before the phone rings, Asterisk tells reception-api (`/phone/call`), which passes it on to Horarium: reception sees the caller's number and card in the bottom right corner ("Kto dzwoni"), with "Dzwoni", "Rozmowa" and "Zakończona" as the call goes on.

Several SIMs (Turek, Poddębice): in the TG200 each SIM's Mobile to IP route sends a different hotline number (e.g. the clinic's own number). `PHONE_LINES` in `phone/.env` maps it to the site and the number imported in ElevenLabs for that site's agent, e.g. `PHONE_LINES=690649589=turek=+48690649589,690512141=poddebice=+48690512141` (comma-separated, no spaces) (matched on the last 9 digits). Opening hours, callback requests and transcripts then use that site. `PHONE_DESK_SITE` (Turek) has the desk phones `recepcja` and `recepcja2`; another site's desk phone registers as `recepcja-<site>` (e.g. `recepcja-poddebice`). A site with no registered desk phone rings a mobile through the TG200 in its opening hours instead: `PHONE_FORWARD=poddebice=794322874` (comma-separated `site=number`); outside them the bot answers. That call takes the TG200's other GSM port, so the other SIM is busy meanwhile, and the mobile shows that SIM's number, not the patient's; if the mobile's voicemail answers, the call ends there. With neither, the site's calls ring `PHONE_DESK_SITE`'s desk phones while that site is open (`PHONE_DESK_SHARE=on`, the default; e.g. Poddębice's callers reach Turek's reception), else bot → "oddzwonimy". A site's own phone (desk phone or `PHONE_FORWARD` mobile) rings only while someone is at that desk: Horarium's desk hours (Ustawienia → Godziny otwarcia → Godziny rejestracji; Poddębice: Mon–Tue 8–20, Wed 13–20:30, Thu–Fri 10–18) and the "Dziś nie ma rejestracji" switch on the "Od bota" page, read through `/phone/desk`. Outside them the call goes the shared way above. A site without desk hours, or with Horarium unreachable, rings in its opening hours as before. Changing the hours needs no restart. `conf/indications.conf` gives Asterisk Polish tones, so a caller transferred by the bot hears ringing.

A blind transfer from the bot (SIP REFER) rings the desk phone the same way, then falls back to 4. With every call to the bot Asterisk sends `X-Recepcja: tak|nie` and `X-Pytanie` (ElevenLabs: `{{sip_recepcja}}`, `{{sip_pytanie}}`): "tak" when the site is open and has a desk phone or `PHONE_FORWARD` mobile to ring. Then Ola's greeting ends "Mogę umówić Twoją wizytę albo połączyć z recepcją." and she transfers on request; with "nie" it ends "Do którego lekarza szukać terminu?" and she takes a callback request. For the bot to answer in opening hours at all, set `PHONE_BOT_OPEN=on`.

Calls with reception start with a notice (`zapis`), are recorded on tmpfs (memory only), transcribed by the `transcriber` container (Node, `src/phone-transcriber.ts`) through whisper.cpp's server in the `whisper` container (`large-v3-turbo`, Polish, Silero VAD, CPU) and the audio is deleted as soon as the text exists. reception-api encrypts the text and deletes it after 32 days like bot transcripts. "Nie zgadzam się" / "nie zapisuj" from the caller means nothing is kept. Opening hours and holidays come from reception-api (`GET /phone/route`).

Calls from the desk phones to patients (through the TG200) are recorded and transcribed the same way. The patient hears `zapis-wychodzace` when they answer; reception does not. Calls that never pass through this Asterisk (a Yealink registered elsewhere, a mobile phone) are not recorded.

The prompts (`asterisk/sounds/<prompt>-<site>.ulaw`, one set per site, each starting with 1 s of silence so the GSM line does not swallow the first words) are recorded in the bot's ElevenLabs voice by `pnpm --filter reception-api phone:prompts` (texts in `scripts/phone-prompts.ts`) and committed.

## Install and update

After `apps/horarium/deploy/install.sh` (it creates `PHONE_API_KEY` for the bot):

```bash
opus-magnum/apps/reception-api/phone/install.sh
```

The first run creates `phone/.env` and stops until `PHONE_ELEVENLABS_NUMBER` (the number imported in ElevenLabs, with `+48`) is filled in. Running it again rebuilds and restarts. The first start downloads the Whisper model (about 600 MB) into the `phone_whisper_models` volume.

Test the whole path without the TG200 (records 20 s of what a caller would hear and prints it):

```bash
opus-magnum/apps/reception-api/phone/test-call.sh
```

## Moving the line to Asterisk (TG200)

Nothing goes through Asterisk until the TG200 sends calls to it. In the TG200 web UI (`https://192.168.1.182`):

1. VoIP Settings → VoIP Trunk → Add: type SIP, name `asterisk`, hostname `<server LAN IP>`, port 5060, transport UDP, no registration, codecs PCMA/PCMU, DTMF RFC2833.
2. Route Settings → Mobile to IP: for the GSM port, change the destination from the ElevenLabs trunk to `asterisk`.
3. Route Settings → IP to Mobile: from `asterisk` to the GSM port (reception calling out).

Back: step 2 to the ElevenLabs trunk again. Leave that trunk in the TG200 for that. "Apply" in the TG200 restarts its services and SMS sending times out meanwhile: not around 08:00 and 18:00 (reminders).

## Desk phones (Yealink)

Two phones in Turek ring together. Account → Register: SIP server `<server LAN IP>`, port 5060, UDP, user and register name `recepcja` on the first phone and `recepcja2` on the second, password `PHONE_DESK_PASSWORD` from `phone/.env` on both. In Poddębice the user is `recepcja-poddebice` (same password); the phone must reach the server's port 5060 (UDP) and RTP ports, e.g. over the VPN between the sites. Calls out go through the TG200; dial `700` to hear what a caller gets.

## Useful

```bash
cd opus-magnum/apps/reception-api/phone && docker compose exec asterisk asterisk -rvvv
```

```bash
cd opus-magnum/apps/reception-api/phone && docker compose logs -f --tail 50
```
