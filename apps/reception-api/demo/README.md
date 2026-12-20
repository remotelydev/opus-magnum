# Recepcja AI demo (Mac mini)

A phone number anyone can call to talk to Ola at a made-up clinic, "Klinika Uśmiech" (`config/demo.json`). Ola offers free times from a demo Horarium with made-up data, and a time the caller picks shows up there as a dashed visit "do potwierdzenia" on the "Od bota" list, so a presentation shows the whole path: phone, bot, reception's calendar.

Nothing here touches the clinic: its own database, its own ElevenLabs agent (`Klinika Uśmiech (demo)`), its own keys, no SMS gateway. It is separate from the Horarium preview on 8791 and stays on the `main` it was installed from, so a pull request never changes what callers hear.

```
caller → Twilio number → ElevenLabs demo agent → Cloudflare tunnel → reception-api (127.0.0.1:8789) → demo Horarium (127.0.0.1:8792)
```

## Install (once, and again to update to the newest main)

Docker Desktop must be running.

```bash
apps/reception-api/demo/install.sh
```

Then put the ElevenLabs API key (ElevenLabs → Developers → API keys) in `.demo/.env` as `ELEVENLABS_API_KEY=`. Within 5 minutes the watcher creates the demo agent and a notification says "Demo gotowe". `.demo/status.json` shows the state, the tunnel address and the agent id.

- Demo Horarium: http://127.0.0.1:8792, logins `recepcja` and `admin`, password `CLINIC_PASSWORD` in `.demo/.env`.
- Every night after 03:00 the demo data goes back to the start (bookings from callers disappear).
- Each call ends after `DEMO_MAX_SECONDS` (300) seconds.
- The demo answers only while the Mac is on and Docker Desktop is running.

## The phone number (Twilio)

1. Twilio console → Phone Numbers → Buy a number → Poland, Voice. A local (geographic) number needs an address in its area code and an ID with your PESEL (or the company's KRS/REGON/NIP); a mobile number accepts any address. Twilio asks for these in a Regulatory Bundle.
2. ElevenLabs → Agents → Phone Numbers → Import number → From Twilio: the number, the Twilio Account SID and Auth Token (Twilio console, Account info).
3. Assign the agent `Klinika Uśmiech (demo)` to that number.
4. Put the number in `.demo/.env` as `DEMO_PHONE=` (with `+48`): Ola says it when a caller asks for the clinic's phone.

## Stable address (optional)

The quick tunnel gets a new `trycloudflare.com` address after every restart; the watcher then updates the agent by itself (calls fail for up to 5 minutes meanwhile). For a fixed hostname, create a Cloudflare tunnel with the Service URL `http://reception:8788` and put its token and `https://` hostname in `.demo/.env` as `DEMO_TUNNEL_TOKEN=` and `DEMO_PUBLIC_URL=`.

## Other

Put the demo data back to the start now:

```bash
apps/reception-api/demo/install.sh --reset
```

Stop the demo and remove its watcher:

```bash
apps/reception-api/demo/install.sh --uninstall
```

Log:

```bash
tail -50 .demo/watch.log
```
