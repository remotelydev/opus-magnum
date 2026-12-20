# reception-api

Recepcja AI: the clinic's AI receptionist backend. An ElevenLabs voice agent answers the phone and calls this server's tools: opening hours, free times from Horarium, and a request for reception. Requests land on Horarium's "Od bota" list; a time the caller agreed to waits in Horarium's calendar as a dashed visit "do potwierdzenia" until reception confirms it (the patient then gets an SMS from Horarium). On the clinic server it runs next to Horarium (`apps/horarium/deploy/README.md`, "Recepcja AI").

A demo with its own phone number, a made-up clinic and a demo Horarium runs on the Mac: `demo/README.md`.

The clinic telephone (Asterisk between the TG200, the bot and the desk phone, with a fallback to reception when the bot does not answer and local transcripts of reception calls) is in `phone/` (`phone/README.md`).

```bash
pnpm install
```

```bash
export TRANSCRIPT_KEY=$(openssl rand -hex 32)
```

Keep the key on the machine only (`.env` is gitignored). Copy `apps/reception-api/.env.example`.

```bash
pnpm --filter reception-api dev
```

- Health: http://127.0.0.1:8788/health
- Both clinics + pricelist: http://127.0.0.1:8788/config
- Turek: http://127.0.0.1:8788/config/turek
- Poddębice: http://127.0.0.1:8788/config/poddebice
- Pricelist only: http://127.0.0.1:8788/pricelist

One shared cennik in Prismic for both sites (not split by city). Hours/phones stay in `config/default.json` (contact page is more accurate than Prismic `godziny`).

Polish public holidays (Easter-based ones included, and 24 December from 2025) count as closed. For a one-off closure, add `"closedDates": ["2026-12-31"]` to that location in `config/default.json`.

Override bind with `HOST` and `PORT`, or `CONFIG_PATH` for another JSON file. `TRANSCRIPTS_DIR` moves the folder (default: `apps/reception-api/transcripts`, gitignored).

## Public URL

The API stays on `127.0.0.1:8788`. Cloudflare Tunnel puts HTTPS in front so ElevenLabs can call the agent tools and the post-call webhook.

Install `cloudflared` once on the Mac mini:

```bash
brew install cloudflared
```

Keep the API running in one terminal (`pnpm --filter reception-api dev` above). In a second terminal, start a **quick tunnel** (no Cloudflare account; URL changes every restart):

```bash
pnpm --filter reception-api tunnel
```

Copy the `https://….trycloudflare.com` host from the `cloudflared` log. From a phone or any machine off localhost:

```bash
curl https://YOUR-TUNNEL-HOST/health
```

Expect `{"ok":true,"service":"reception-api"}`.

### Named tunnel (stable hostname)

Use this when you want the same URL across restarts (needed before webhook vendors). Requires a Cloudflare account and a domain added to Cloudflare.

1. Open [Zero Trust Tunnels](https://one.dash.cloudflare.com/) → **Networks** → **Tunnels** → **Create a tunnel**.
2. Connector: **Cloudflared**. Name: `reception-api`.
3. Copy the tunnel token (dashboard shows `cloudflared tunnel run --token …`). Put **only the token** in `apps/reception-api/.env` as `TUNNEL_TOKEN=` — never commit `.env`.
4. **Published application** route: subdomain + your Cloudflare domain (e.g. `reception.example.com`). Service URL: `http://127.0.0.1:8788`.

Copy the env example if you do not have `.env` yet:

```bash
cp apps/reception-api/.env.example apps/reception-api/.env
```

Then paste the token into `TUNNEL_TOKEN=` in that file. The same tunnel command picks up the token and runs the named tunnel:

```bash
pnpm --filter reception-api tunnel
```

Check (use your published hostname):

```bash
curl https://reception.example.com/health
```

`cloudflared` itself reads `TUNNEL_TOKEN`. `CLOUDFLARE_TUNNEL_TOKEN` is an optional alias if `TUNNEL_TOKEN` is empty. Quick tunnels ignore both. Override the quick-tunnel origin with `TUNNEL_ORIGIN` if you changed `PORT`.

Do not run `brew services start cloudflared` — that fights this script.

## Horarium

The agent's free times and requests go to Horarium (`/api/bot/*`). In `.env`:

- `HORARIUM_URL=` — e.g. `http://127.0.0.1:8790` on the Mac, `http://app:8790` on the clinic server (set by the compose file)
- `BOT_API_KEY=` — the same value as Horarium's `BOT_API_KEY`

Horarium offers only people ticked "Bot proponuje terminy" on its "Pracownicy" page.

## Transcripts

Encrypted JSON only (AES-256-GCM). No audio files. Layout under this app:

`transcripts/YYYY-MM-DD/<call-id>.json.enc`

Folders older than 32 days are deleted automatically: once at startup and then every 6 hours. Opt-out (`consent: "no"` or `transcribe: false`) skips the write.

```bash
curl -s -X POST http://127.0.0.1:8788/dev/transcripts \
  -H 'content-type: application/json' \
  -d '{"callId":"fake-1","consent":"yes"}'
```

```bash
curl -s -X POST http://127.0.0.1:8788/dev/transcripts \
  -H 'content-type: application/json' \
  -d '{"callId":"nope","consent":"no"}'
```

```bash
curl -s -X POST http://127.0.0.1:8788/dev/purge-old \
  -H 'content-type: application/json' \
  -d '{"dryRun":true,"seed":true}'
```

## Tests

```bash
pnpm --filter reception-api test
```

Script fixtures: `src/script.test.ts`. Transcript store / purge / opt-out: `src/transcripts.test.ts`. Agent tools and the request checks: `src/agent.test.ts`. Horarium client: `src/horarium.test.ts`.

## ElevenLabs test agent

A voice agent in ElevenLabs that uses the clinic file and the script rules. It has three tools that call this server through the tunnel: `sprawdz_godziny` (`GET /agent/hours/:site`, open now and next opening, holidays included), `sprawdz_wolne_terminy` (`GET /agent/availability/:site`, free times from Horarium) and `wyslij_zgloszenie` (`POST /agent/ticket/:site`, the request for reception, with the picked time's `start` and `staffId` when there is one). All check the `x-agent-secret` header against `ELEVENLABS_TOOL_SECRET`.

1. Set `ELEVENLABS_API_KEY` and `ELEVENLABS_TOOL_SECRET` in `.env`.
2. Run `dev` and the tunnel, and copy the tunnel's https URL.
3. Create or update the agent (Turek by default, or add `poddebice`):

```bash
pnpm --filter reception-api agent:sync https://<tunnel host>
```

The script prints the agent's page; use its test call button to talk to it. A booking ends on Horarium's "Od bota" list. It keeps the agent and tool ids in `data/elevenlabs-<site>.json`, so running it again updates the same agent. Run it again whenever the prompt changes or the quick tunnel URL changes.

The prompt is built in `src/agent.ts`. Test callers only: real patient calls wait for the EU residency and zero retention answer (plan step 13).

## Bot call transcripts (ElevenLabs post-call webhook)

`POST /webhooks/elevenlabs` takes ElevenLabs' `post_call_transcription` event, checks the `ElevenLabs-Signature` header (`t=…,v0=…`, HMAC-SHA256 of `t.body` with `ELEVENLABS_WEBHOOK_SECRET`, 30 min tolerance), and writes the transcript into the encrypted store above (`transcripts/YYYY-MM-DD/<conversation_id>.json.enc`, 32-day purge). Only caller and agent lines are kept; tool calls are dropped. A caller who says "nie zgadzam się" or "nie zapisuj" is not stored. The opening notice says the call is kept as text for 32 days (no recording) and names the data controller (`dataController` of the site in `config/default.json`, else "klinika DentaPlus"). `post_call_audio` and `call_initiation_failure` are answered 200 and ignored.

When the caller spoke of cancelling or moving a visit ("odwołać", "przełożyć", "nie przyjdę", "zmienić termin"…) and the call ended without a cancellation or a request from the agent (the caller hung up before saying "tak", the line dropped, the tool failed), the webhook asks Horarium to follow it up (`POST /api/bot/call-check`, `src/visit-change-alert.ts`, Horarium's `src/call-checks.ts`). For a cancel and exactly one upcoming visit on the caller's number, the patient gets an SMS asking whether that visit is still on: TAK keeps (confirms) it, NIE cancels it and tells reception the time is free. An unclear answer, or no answer 2 hours after the SMS or 2 hours before the visit (whichever is first, at least 15 minutes after the SMS), becomes an urgent callback request on "Od bota"; no answer never cancels a visit. Several visits, none, a wish to move, a visit "bez SMS" or a failed SMS go to "Od bota" at once. Hidden numbers get nothing.

Setup in ElevenLabs: ElevenAgents → Settings → Post-call webhook, URL `https://<tunnel host>/webhooks/elevenlabs`, transcript on, **audio off**. Copy the secret into `.env` as `ELEVENLABS_WEBHOOK_SECRET`.
