# Horarium

*Horarium*: the medieval monastic timetable of the hours of the day.

Practice management for the DentaPlus+ clinic (Turek and Poddębice): logins and roles, staff and sites, opening hours, work schedules, services, patients, working hours and appointments, with a change log, plus the reception UI (day view per site, week view of one person in both clinics with "Zmień termin" to pick a visit's new day and time there, booking (a cancelled or no-show visit sits in a narrow strip on the right and leaves its time free to book; a click in the empty strip beside a visit books a double visit at that time), drag to move, visit details, patient search with the full card and editing, and photos and files on the card: any staff login adds them, up to 20 MB each, stored in the database so the backup holds them; the person who added a file, or an admin, can delete it, files from Versum stay). SMS visit reminders with TAK/NIE answers. Anyone who books visits (reception, doctors, hygienists, admins) can also put a note in a doctor's column without a patient ("Notatka" in the booking dialog): it sends no SMS and does not block the slot. Treatment plans ("Plan leczenia" tab on the patient card): doctors and hygienists write a plan in stages, tie procedures to teeth, tick them off (optionally at a given visit) and add planned breaks such as osseointegration; the "Plany leczenia" page lists patients who stopped coming in the middle of a plan (no visit booked for longer than 30 to 180 days, planned breaks not counted), where reception records each contact with a day to call again and sends a reminder text. Each visit shows when and by whom it was booked and its history (moves with the old and new term, doctor, clinic, status), including Versum's own version history for imported visits. The patient card (and the visit panel beside the calendar, whose width is changed by dragging its left edge) keeps an always-visible medical panel that any staff login fills in: allergies in red, anticoagulants, other medicines, general diseases, other history and the dates of the last CBCT and OPG; staff can also give a patient a discreet mark (a small grey ◆ by the name, the reason only on hover). A visit can be closed without anything from the price list (e.g. a free check-up).

- `src/`: API (Fastify + PostgreSQL).
- `web/`: reception UI (React + Vite). Built to `web/dist` and served by the same process, so the clinic runs one service.
- Visual components and design tokens come from `packages/dentaplus-ui`.

Runs on the clinic's mini-PC next to `reception-api`. Patient data stays in the local PostgreSQL database and never goes into this repository.

## Run locally

Needs PostgreSQL 16 (with `btree_gist`, included in the standard package). The quickest way is Docker:

```bash
docker compose -f apps/horarium/docker-compose.dev.yml up -d
```

```bash
pnpm install
```

```bash
export DATABASE_URL=postgres://horarium:horarium@127.0.0.1:54329/horarium
```

```bash
pnpm --filter horarium migrate
```

Create the first admin login (password from the environment, at least 10 characters):

```bash
CLINIC_PASSWORD='change-me-please' pnpm --filter horarium user:create admin admin "Administrator"
```

Use the person's e-mail as the login (any address they already have; Horarium sends no mail). Every login needs a second factor: at the first login the person scans a QR code with an authenticator app (Google or Microsoft Authenticator) and, for admins only, gets ten one-time backup codes (reception and doctors who lose their phone ask an admin to reset their second factor); later logins ask for the 6-digit code. On the clinic server no computer is remembered: the code is asked at every login, and a session lasts 12 hours (`TRUSTED_NETWORKS` would allow 30 days on chosen networks, but the server does not pass it on). The secrets are encrypted with `HORARIUM_TOTP_KEY` (64 hex characters, `openssl rand -hex 32`); without it nobody gets past the password. Reception, doctors and hygienists ask for their own account ("Nie masz konta? Załóż je" on the login screen; on the clinic server from anywhere, `OPEN_SIGNUP=on`, otherwise only in `TRUSTED_NETWORKS`); it stays off until an admin approves it on "Konta", where admins also tie doctors to their staff card, block accounts and reset someone else's second factor. Admin accounts are only made on the server, with a temporary password that the person replaces with their own right after the first login. their own, or with no other admin, on the server:

```bash
pnpm --filter horarium user:reset-2fa anna@example.com
```

Roles: `admin`, `reception`, `doctor` (tie the login to the person's staff card so their statistics show), `hygienist` (no statistics). As the clinic asked, every role books, edits and deletes visits, adds a patient while booking, texts a patient, closes any visit with services, amount and payment method, writes the visit's description and adds files to the card. A deleted visit goes to "Kosz" (in the menu, last 90 days), where anyone brings it back as it was; if its time has been booked meanwhile, it comes back as a double visit. Notes in the calendar, the work schedule and patient details stay with reception and admins. A login can also get features of its own: `--features=hidden_reports` shows the reports the clinic does not use yet: client origins (with the origin editable on the patient card) and commissions (with a rate per person). Tips and stock are left out for now.

```bash
pnpm --filter horarium build
```

```bash
pnpm --filter horarium dev
```

Open http://127.0.0.1:8790. For UI work with hot reload, run `dev` and `dev:web` side by side and open http://127.0.0.1:5174 (it proxies `/api`).

Demo data at the clinic's real scale (made-up: 26 935 patients, 24 staff, 35 services, about 45 visits a day; only on an empty database or one the seed filled earlier with a smaller set; logins `recepcja`, `admin`, `bartosz` (admin with `hidden_reports`), `lekarz` and `higienistka`, password `demo-demo-demo` unless `CLINIC_PASSWORD` is set):

```bash
pnpm --filter horarium seed:demo
```

- Health: http://127.0.0.1:8790/health
- Log in: `POST /api/auth/login` with `{"login","password"}`. The response has a token (send as `Authorization: Bearer …`) and sets an HttpOnly `session` cookie for the browser UI.

Patient registration on the clinic iPads (`/rejestracja`, no staff login on the tablet): see [docs/registration-ipad.md](docs/registration-ipad.md).

## Clinic server

Install, first admin and nightly backups to the QNAP: [deploy/README.md](deploy/README.md).

## Preview (demo data only)

The Mac keeps a local preview at http://127.0.0.1:8791 that follows the most recently updated open pull request by itself (or `main` when none is open). A launchd job runs `preview/watch.sh` every 2 minutes: it asks GitHub for the newest open PR, and when its commit changed, checks it out in its own clone (`.preview/src`, never your working copy), rebuilds the Docker image and shows a macOS notification when it is ready. The preview has its own database with made-up demo data (`preview/start.sh` seeds it) and never touches the clinic database: real patient data stays on the clinic server.

One-time setup (Docker Desktop must be running). It generates the password for the demo logins `recepcja` and `admin` and keeps it in `.preview/.env` (`CLINIC_PASSWORD`); it is never printed:

```bash
apps/horarium/preview/install.sh
```

State and logs: `.preview/status.json` (what is shown and whether it built), `.preview/watch.log`. Remove with `install.sh --uninstall`.

To show the app to others, share it publicly only while needed (a `https://….trycloudflare.com` address; off by default and after a restart):

```bash
apps/horarium/preview/share.sh
```

```bash
apps/horarium/preview/share.sh stop
```

## Addresses (frontend routing)

Every screen has its own address (TanStack Router, `web/src/router.tsx`; parsing and links in
`web/src/lib/routes.ts`), so a refresh, the back button, a second tab and a link sent to a colleague open the
same screen:

| Address | Screen |
| --- | --- |
| `/terminarz?data=2026-12-09&placowka=turek&widok=dzien&wizyta=345` | Calendar: day, clinic, day/week (`osoba=12` for whose week), open visit |
| `/pacjenci`, `/pacjenci/nowy`, `/pacjenci/123`, `/pacjenci/123/plan` | Patient list, new patient, card, its treatment plan tab |
| `/plany`, `/od-bota`, `/rejestracje`, `/sms`, `/kosz` | The other sections of the menu |
| `/statystyki`, `/statystyki/kasa`, … | Reports, one address per tab |
| `/ustawienia/grafik/12`, `/ustawienia/pracownicy`, `/ustawienia/godziny`, `/ustawienia/uslugi`, `/ustawienia/konta` | Settings (admins) |
| `/logowanie?powrot=…`, `/wylogowano` | Login (back to `powrot` afterwards), the page after "Wyloguj" |
| `/rejestracja` | The patient form on the clinic iPad (outside the router) |

Parts of the calendar's address left out take the choice remembered in the browser. Any other address shows
"Nie ma takiej strony" (404); a section the login may not open shows "Brak dostępu". A call answered 401 while
working (the 12 hours ran out) sends the app to the login page and back to the same screen afterwards.

## Statistics

"Statystyki", as in Versum: financial report (visits, time, money, payment methods, per person), staff activity, service popularity, returning clients, work time and the cash register of each clinic, each for Turek, Poddębice or both and any date range, with a CSV download that opens in Excel. Admins see everything; a doctor sees only their own rows and no cash register; reception and hygienists do not see statistics. Logins with `hidden_reports` also get "Pochodzenie klientów" (patients with a done visit per origin, money and average) and "Prowizje" (each person's current rate times what was paid for their visits).

Money comes from closing a visit: anyone (reception, hygienists, doctors, admins) picks the services done from the price list (the suggested price, the lower end of a range, can be changed by clicking it) and cash, card or bank transfer, or cash and card split. Resting the mouse on a closed visit in the calendar shows the amount and how it was paid. Dental care is VAT-exempt, so there is one amount. The Versum history only has amounts, so it counts as "Usługa spoza cennika".

## Patients from Versum

History: the move ended on 26.12.2026 and the `import-versum-*` scripts now only print a warning and stop.

Two steps, so patient data never passes through the cloud or this repository:

1. **Export** in a browser where someone is logged in to the Versum panel: `scripts/versum/extract-patients.js` runs in that tab, reads every patient card (all fields of the edit form plus "Data dodania" and "Ostatnia modyfikacja"), keeps them in the browser's IndexedDB (an interrupted run continues where it stopped) and saves one `versum-pacjenci-YYYY-MM-DD.ndjson` file to Downloads. Read-only: it only opens pages.
2. **Import** on the clinic machine, in one transaction, safe to repeat (it updates the cards from the earlier run, so do the final run before reception edits cards in Horarium):

```bash
pnpm --filter horarium import:versum-patients /path/to/versum-pacjenci-2026-11-22.ndjson
```

Each patient is linked in `import_refs` (`versum`, `patient`, Versum customer id), which the visit-history import uses. Versum's "Opis" goes to `description`; health checkboxes, allergies and other diseases to `medical_flags`; the whole source record is kept in `import_data`. The demo data includes a dozen made-up cards imported this way.

The **dental diagram, gallery photos and attached files** come the same way, after the cards: `scripts/versum/extract-extras.js` checks the three tabs of every card and saves `versum-dodatki-YYYY-MM-DD.ndjson` (only cards that have something), then `scripts/versum/extract-assets.js` downloads the photos and files into `versum-zalaczniki-YYYY-MM-DD-N.zip` parts of at most 200 MB (each with a `manifest.json`). On the clinic machine, after the patient import:

```bash
pnpm --filter horarium import:versum-extras /path/to/versum-dodatki-2026-11-26.ndjson /path/to/versum-zalaczniki-2026-11-26-*.zip
```

They show on the patient card under "Zdjęcia i pliki" and "Diagram uzębienia z Versum" (read-only). The files are stored in the database.

## Tests

Tests need an empty database they can wipe:

```bash
TEST_DATABASE_URL=postgres://horarium:horarium@127.0.0.1:5432/horarium_test pnpm --filter horarium test
```

Without `TEST_DATABASE_URL` the API tests are skipped. CI runs them against a Postgres service.

## API (phase 1)

| Method | Path | Who |
|---|---|---|
| POST | `/api/auth/login`, `/api/auth/logout` | anyone |
| POST | `/api/auth/2fa/setup`, `/api/auth/2fa/enable`, `/api/auth/2fa/verify` (second factor after the password) | 10-minute session from the password |
| POST | `/api/users/:id/2fa/reset` (someone else's) | admin |
| GET / POST | `/api/auth/register` (whether this computer may ask; ask for an account) | clinic network only |
| GET / PATCH / DELETE | `/api/users`, `/api/users/:id` (approve, role, staff card, block; delete only an unapproved request) | admin |
| GET | `/api/me`, `/api/sites`, `/api/staff`, `/api/services` | any login |
| POST / PATCH | `/api/staff`, `/api/staff/:id` (name, title, phone, e-mail, sites, active, column order) | admin |
| POST | `/api/services` | admin |
| GET | `/api/opening-hours` (week and holidays of each site) | any login |
| PUT | `/api/opening-hours/:site` (the week), PUT / DELETE `/api/opening-hours/:site/exceptions/:date` (holiday or changed day) | admin |
| GET / PUT | `/api/staff/:id/pattern` (weekly work pattern) | read: any login, write: admin, reception |
| POST | `/api/staff/:id/schedule/generate` `{from, to}` (lay the pattern over the dates) | admin, reception |
| GET | `/api/staff/:id/schedules?from=&to=` (one person's working hours and absences) | any login |
| GET | `/api/public/services`, `/api/public/opening-hours`, `/api/public/staff` (`?from=YYYY-MM-DD&days=N`, up to 62) | anyone, read-only |
| GET | `/api/patients?q=` (name prefix or phone; no notes or medical flags), `/api/patients/:id` (full card with visits) | any login |
| GET | `/api/patients/:id/history` (change log of the patient and their visits) | admin |
| POST / PATCH | `/api/patients`, `/api/patients/:id` | admin, reception |
| GET | `/api/kiosk/state`, POST `/api/kiosk/submissions` (registration form on a paired iPad, device cookie only) | paired tablet |
| POST | `/api/kiosk/pair`, `/api/kiosk/unpair` (staff login and password typed on the tablet) | admin, reception |
| GET / DELETE | `/api/intake?status=`, `/api/intake/:id`; POST `/api/intake/:id/accept` `{patientId?}` (new card or attach) | admin, reception |
| GET / DELETE | `/api/kiosk-devices`, `/api/kiosk-devices/:id` (paired tablets, revoke) | admin, reception |
| GET | `/api/schedules?site=&from=&to=` (`site=all`: both clinics) | any login |
| POST / DELETE | `/api/schedules`, `/api/schedules/:id` | admin, reception |
| GET | `/api/appointments?site=&from=&to=[&staffId=]` (max 42 days; `site=all`: both clinics) | any login |
| GET | `/api/bot/free-slots?site=[&kind=wizyta\|higienizacja&part=rano\|poludnie\|popoludnie&from=&staffId=&minutes=&limit=]`, POST `/api/bot/requests`, GET `/api/bot/visits?phone=`, POST `/api/bot/visits/:id/cancel` `{phone}` (only a visit on that number) | the reception bot (`x-bot-key` = `BOT_API_KEY`), clinic server only |
| GET | `/api/bot-requests`, `/api/bot-requests/count`; POST `/api/bot-requests/:id/handle` `{outcome: called\|dismissed\|open}` | admin, reception, hygienists |
| POST / PATCH | `/api/appointments`, `/api/appointments/:id` | admin, reception |

Rules built in:
- One staff member cannot have two live appointments at the same time (database constraint, answers 409 with `code: "overlap"`). Cancelled and no-show visits free the slot.
- "Podwójna wizyta": reception can book two visits at once with one person on purpose (two chairs, an assistant), as Versum allowed. "+ Druga wizyta w tym czasie" in the visit panel, "Zapisz jako podwójną wizytę" after a 409 in the booking form, or "Przenieś jako podwójną wizytę" when a move lands on another visit (`allowOverlap: true` on `POST`/`PATCH /api/appointments`, stored as `overlap_allowed`). The tiles stand side by side. A third visit beside the pair still asks.
- "Pacjent pierwszorazowy": a visit whose patient has no earlier visit that took place (closed or "Obecny"), the imported Versum history included, gets an amber "NOWY" on its tile and a line in the visit panel (`firstVisit` on each appointment).
- A thin red line marks the current time across the day view and the week holding today (solid on today, faint on the other days), with the time in the hours column; it moves every 30 s.
- A visit without an end time takes the service duration. A move keeps the visit length.
- Booking outside the working hours, at the wrong site or during an absence is allowed but returns `warnings`, as reception sometimes needs it.
- "Wszystkie" in the calendar's site switcher shows both clinics on one day view, told apart by colour: each clinic's working hours are lightly tinted and each visit has the clinic's colour on its left stripe (Turek blue, Poddębice orange, also on the switcher's buttons). Booking there asks for the clinic, filled in from where the doctor works that day.
- A person works at one clinic a day: a weekly pattern with Turek and Poddębice on one weekday, or hours added by hand at the other clinic on a day already worked, are refused. Calendars that are chairs (Higienizacja) are not checked.
- "Umów wizytę" in the patient card books at the clinic picked in the calendar, or asks for it when "Wszystkie" is on.
- Dropping a visit somewhere new, or changing its time in the visit panel, asks first ("Przenieść wizytę?"), with an optional, unticked "Powiadom pacjenta SMS-em". Ticked, the patient gets a text through the clinic's Yeastar TG200 gateway (TCP API, port 5038), whatever their SMS consent: it is about their visit. The wording is a first proposal (`movedVisitText` in `src/sms.ts`), to be agreed before go-live. Configure with `TG200_HOST`, `TG200_USERNAME`, `TG200_SECRET`, optionally `TG200_PORT` (5038), `TG200_SPAN` (the GSM span for texts not tied to a clinic, 2), `TG200_SITE_SPANS` (each clinic's own SIM card, default `turek:2,poddebice:3`, checked by a test text on 11 Dec: a visit's texts and the answers to a patient's reply go out of that visit's clinic) and `TG200_ONLY_TO` (comma-separated E.164 test numbers; when set, only these get texts). Without them the answer says SMS is off. The change log records whether a text went, never its content. The request waits until the gateway confirms the text, as do reception's own wording, plan reminders and a visit cancelled through the bot. With `SMS_BACKGROUND=on` (off by default; how to switch it on and back: `deploy/README.md`) each of them waits about a second, and a text that takes longer is sent in the background ("jest wysyłany", `src/patient-texts.ts`). If it then fails, or a restart cuts it off, it is on "Do obsłużenia" under "Przypomnienia SMS" until ticked off; it is never sent again by itself. A waiting text whose visit was moved again or cancelled does not go out.
- SMS visit reminders ("Przypomnienia SMS", for reception and admins). The day before a booked visit, from 08:00 (setting), the patient gets a text through the same TG200 gateway; a visit booked after that (also for the same day) gets it right away, only between the sending hours (08:00 to 20:00 by default, the reminder and no-answer hours must fall inside them), once per visit and start time (a moved visit gets a new one); a failed send is retried twice, 15 minutes apart. Answers come back over a second, permanent connection to the gateway (ReceivedSMS events): TAK confirms the visit, NIE cancels it, each with a short reply text. The parser is strict: "nie wiem, czy zdążę" is not a NIE. Anything unclear, a NIE from a number with several visits, and texts from numbers with no pending reminder go to reception's list. With no answer by 18:00 the day before the visit (setting) the clinic chooses ("Brak odpowiedzi"): cancel it with a text (default, as the clinic's Versum reminders promised), or keep the visit and put it on reception's call list. Cancelling happens only during sending hours, at least 2 h before the visit, and only when the reminder went out at least an hour before the no-answer hour; otherwise the visit is kept and reaches reception's list 2 h before it. The calendar marks each visit (✓ confirmed, ✉ waiting, ✉? no answer, ? unclear, ✕ cancelled, ✉! not sent). Off until an admin switches it on; a test mode ("Tylko na te numery") sends reminders only to the listed numbers and leaves every other visit untouched until the list is cleared; the reminder defaults to the clinic's Versum wording plus "W razie pytań zadzwoń: {telefon} ({placówka})." (each clinic's own number, `sites.phone`: Turek 690649589, Poddębice 690512141), and the replies to a first proposal (`src/sms-texts.ts`). Admins change the wording of all seven texts (reminder, moved visit, after TAK, after NIE, no-reply cancellation, unclear answer, several visits) under "Treści SMS-ów" on the same page, with placeholders `{data}`, `{godzina}`, `{placówka}`, `{telefon}` (reminder and moved visit) and, in the reminder, `{brak_potwierdzenia}` (the "Brak potwierdzenia oznacza rezygnację z wizyty" line, only under the cancel policy), a preview and an SMS length count; changed texts are kept in `sms_texts`, an empty field or the default goes back to the default. The gateway command takes one line, so the paragraphs reach the phone as spaces. Needs the TG200 settings above; `SMS_REMINDERS=off` stops the loop and the listener (e.g. a second copy on the same database). Texts that reach the gateway while Horarium is down stay in the gateway's inbox and are not replayed. Every text sent (or tried) is kept in `sms_outbox` with its kind, visit and patient; "Łączność (SMS-y)" on the patient card (reception and admins) shows them with the patient's answers, and the "Przypomnienia SMS" page lists everyone's from the last 30 days (`GET /api/sms-log[?patient=]`). Reception and admins can also send a text of their own wording from "Łączność" on the patient card (`POST /api/patients/:id/sms`); it is kept there with who sent it, and the change log records only that a text was sent. A thank-you after TAK goes to reception without an automatic "nie rozpoznaliśmy" reply. A text that reads only "SMS0" (the network's silent reachability check, which a phone never shows but the gateway passes on) is dropped: no reply, not on reception's list.
- "Notatka o pacjencie" (`patients.description`, Versum's "Opis"): any text about the patient ("nie umawiać do dr X", "dojeżdża autobusem"), edited on the card and shown in a highlighted box on the card, in the visit panel and in "Nowa wizyta" once the patient is picked; the calendar marks their visits with ✎ (the note is the tooltip). "Inne uwagi" (`patients.notes`) keeps the registration form's answers.
- "Brak przypomnienia" on the card (`patients.no_reminders`): that patient gets no SMS visit reminders (and so is never cancelled for "brak odpowiedzi"). Off for everyone by default; migration 018 and the Versum import switch it on for cards with Versum's "Wysyłaj przypomnienia SMS" unticked, and a re-import never switches it off. The text after a move is still reception's choice per move. `sms_consent` is only the recorded consent and does not stop reminders.
- "Nie wysyłaj SMS o tej wizycie" (`appointments.no_sms`, as in Versum): one visit gets no SMS reminder, e.g. when the patient confirmed by phone. Ticked in "Nowa wizyta" or at any time later in the visit panel; logged in the visit's history and shown as a struck-out ✉ on the calendar block. When the reminder already went out, the visit is no longer cancelled for "brak odpowiedzi" (a TAK still confirms it). The text after a move stays reception's choice per move.
- "Opis leczenia": the doctor's description of a visit (`appointments.treatment_notes`), written by doctors and admins in the visit panel (`PUT /api/appointments/:id/treatment`), shown with each visit in the patient card and among earlier visits in the visit panel. The change log records only that it changed.
- The visit panel links to the patient's card, and every visit in the card (and in "Inne wizyty pacjenta") opens that visit in the calendar.
- Every write goes to `audit_log`, and so does every opening of a patient card (`patient.view`). Patient edits log only the field names, not medical content. Admins see a patient's log under "Historia zmian" in the visit panel.
- Logins: after 5 failed attempts for one login from one address (or 20 from one address) within 15 minutes, further attempts get 429 until the window passes. Failed attempts are logged as `auth.failed`.
- Request logs keep only the path, never the query string, so patient searches do not end up in log files.
- Phone numbers are stored as E.164 (`+48…`), so the bot can match callers.
- Working hours come from a weekly pattern per person ("Grafik pracy"). Laying it over a date range replaces the work blocks in that range, keeps absences and skips days the site is closed (holidays in "Godziny otwarcia").
- For the reception bot: `/api/public/opening-hours` gives each site's regular week, whether it is open now, and the effective hours day by day with holidays applied; `/api/public/staff` gives active staff (name, title, sites, no contact data) with their working hours day by day, absence days left out. Publish only `/api/public/services` through a tunnel; the bot reads the other two inside the clinic network.
- "Od bota" (Recepcja AI, `apps/reception-api`, for reception, hygienists and admins): every call the reception bot took, urgent ones first, with a red number in the menu while some are unhandled. The bot offers free times only of people ticked "Bot proponuje terminy" on "Pracownicy" (nobody until an admin ticks them): their working hours at that clinic minus visits and absences, from 2 h after the call, 30 min for a visit and 60 min for hygiene (a chair column such as "Higienizacja" without hours that day works the clinic's opening hours). A time the caller agreed to goes into the calendar as a dashed visit with a "bot" mark and the status "Do potwierdzenia" (`tentative`): it holds the slot, gets no SMS reminder and counts in no statistics. In its panel reception confirms it ("Potwierdź wizytę", with the patient's card found by the caller's number, picked, or created from what the caller said; "Wyślij pacjentowi SMS z potwierdzeniem" is ticked, text "Potwierdzenie wizyty od bota" under "Treści SMS-ów") or cancels it ("Odwołana"). Confirming clears the request from the list; callbacks and other matters are closed with "Załatwione", and "Odrzuć" also cancels a visit still waiting for confirmation. The bot's routes need `BOT_API_KEY` and are refused through the tunnel.
