# CI guardrails

What keeps past breakages from coming back, and how well it was measured (27.12.2026).

## The checks

| Check | Where | What it stops |
| --- | --- | --- |
| Lint (`pnpm lint`) | `eslint.config.mjs`, `tools/guardrails/eslint-rules.mjs` | unhandled promises, missing cases, hook mistakes, servers or database clients built around the safe wrappers, sign-in buttons that autofill leaves dead, sleeping instead of waiting in tests |
| Simplicity ratchet (`pnpm lint`) | `eslint.config.mjs`, `eslint-suppressions.json` | new casts, `any`, `!`, functions over complexity 10 or 80 lines, files over 400 lines. Old ones are listed; fix some, then `pnpm lint:prune`. Never re-run `--suppress-all` to get a red build through |
| Repository checks (`pnpm test:repo`) | `tools/guardrails/checks.ts` | shell script traps, Asterisk config traps, a preview that could text patients, edited or misnumbered migrations |
| Public routes | `apps/*/src/public-routes.test.ts` | a route reachable without a login that nobody listed |
| Migrations re-run | `apps/horarium/src/migrations-rerun.test.ts` | a migration that cannot run twice |
| Warnings fail tests | `tools/guardrails/fail-on-warning.mjs` | leak and deprecation warnings |
| `future` job | `.github/workflows/ci.yml`, `tools/guardrails/future-db/` | tests that expire on some date: clock 400 days ahead |
| `smoke` job (`pnpm smoke`) | `tools/guardrails/smoke/` | images that do not start, dead sign-in, page scroll, blank calendar tiles, calendar switches wrapping on a phone or header rows breaking on wider screens, errors in the server log |

`tools/guardrails/*.test.ts` feed each rule a bad example, so switching a rule off fails CI.

**One setting outside the repository:** in GitHub, `main` needs the jobs `lint`, `test`, `future` and `smoke` as
required status checks. Without that a red pull request can still be merged.

## Measurement

Each past breakage below was put back into the code (by reverting the fix, or by an equivalent edit where the code
has moved on) and CI's commands were run locally. The same edits were then run against `main` as it was before
this work (type check and tests only).

| | Before | Now |
| --- | --- | --- |
| Breakages CI can see | 24/51 (47%) | 49/51 (96%) |
| All breakages, including those outside CI's reach | 24/71 (34%) | 49/71 (69%) |

How to read this:

- **90% holds only for breakages that show up in code or a browser.** The other 20 depend on hardware, vendors,
  the clinic's network or a judgement about the product.
- 4 of the catches are tests written for that one bug (8005253, 16d575c, 08d2332, 310579e). They stop its return,
  not its relatives. Without them: 45/51 (88%).
- 24 were already caught by tests written along with their fixes. The new checks add 25.
- The edits were chosen by the author of the checks, and each is one way of making the mistake again. The rate for
  future, unseen bugs will be lower.
- Not run yet on GitHub's runners.

## Catalogue

| Area | Fix | Breakage | Caught by | Before |
| --- | --- | --- | --- | --- |
| db | a85aa0f | Migration 032 failed when run again | repo check: merged migrations are frozen; test: every migration re-runs | no |
| db | 68b7371 | Migration 006 failed when run again | same | no |
| db | 5b2d33b | Migration 007 failed when run again | same | no |
| time | aa75131 | Cash-register test would start failing in 2027 | `future` job | no |
| time | 61f826f | Reminder test with a fixed date expired with the calendar | `future` job | no |
| forms | b77e6e5 | 2FA and other sign-in forms: button stayed disabled after autofill | lint `guardrails/submit-not-disabled-by-fields` | no |
| forms | 1bb7b87 | Password manager filled the login, button stayed dead | same lint rule; `smoke` signs in this way | no |
| forms | (found now) | iPad pairing and staff login had the same defect (fixed here) | same lint rule | no |
| shell | eb28df8 | `install.sh` reported the tunnel down (`grep -q` in a pipe under `pipefail`) | repo check: shell scripts | no |
| shell | d6359df | Preview installer printed the password file | repo check: shell scripts | no |
| shell | aa75131 | A failed `git fetch` did not stop the install | repo check: shell scripts | no |
| phone | b435176 | A dialplan comment stopped Asterisk from loading it | repo check: Asterisk config | no |
| phone | 9470bca | Opening hours in the dialplan were read as UTC | repo check: Asterisk config | no |
| phone | b7cf93f | Verbose Asterisk log held secrets | repo check: Asterisk config | no |
| preview | 09effe8 | Preview could text real patients | repo check: preview settings | no |
| preview | 7882d12 | The route policy stopped the app from starting | app test (existing); `smoke` boots the image | yes |
| exposure | aa75131 | Unauthenticated `/dev` routes on the public tunnel | `public-routes.test.ts`: every open route is listed | no |
| logs | 6a37789 | Reception logged callers' numbers | lint: only `safeFastify`; `public-routes.test.ts` | no |
| logs | 6a0fdb6 | Query strings with patient data in the logs | app test (existing) | yes |
| logs | 6a0fdb6 | Opening a patient card was not audited | app test (existing) | yes |
| logs | 6a0fdb6 | No limit on failed logins | app test (existing) | yes |
| logs | 34f1938 | Patient search returned card details | app test (existing) | yes |
| browser | 5401bcb | Service started from another folder did not find its config | `smoke` starts it from the repository root | no |
| browser | 4b03405 | The whole page scrolled | `smoke`: 15 screens, desktop and phone | no |
| browser | 4784ab4 | Narrow calendar tiles were blank | `smoke`: every visit tile has text | no |
| warnings | 9b9f7c4 | Listener-leak warning under load | `fail-on-warning.mjs`; `smoke` reads the server log | no |
| spoken | bc3849c | The bot read "DentaPlus+" aloud with the plus | type check (existing) | yes |
| spoken | 8005253 | A full slot description was rejected as too long | new test | no |
| spoken | a5647db | The bot asked for dates in a past year | app test (existing) | yes |
| env | f24a791 | The last `.env` line did not win | app test (existing) | yes |
| env | 20852e8 | A blank variable counted as set | app test (existing) | yes |
| dates | e41f130 | Birth dates moved by a day | app test (existing) | yes |
| logic | a7908a4 | Closed visits missing from the history | app test (existing) | yes |
| browser | (this PR) | Higieny booked in the Turek week went to Poddębice, no clinic field in the form | `smoke`: Turek week of Higieny, Friday 10:00 books in Turek; unit tests H1–H6, L1–L3 | no |
| logic | aa75131 | "No tak" cancelled the visit | app test (existing) | yes |
| logic | aa75131 | Correcting a visit counted money twice | app test (existing) | yes |
| logic | e8973c1 | A free visit could not be closed | app test (existing) | yes |
| logic | 16d575c | Texts queued up on the gateway's one modem | app test (existing) | yes |
| logic | 16d575c | 20 s wait for the gateway was too short | new test | no |
| logic | 787bf33 | A hidden tab kept its stream | app test (existing) | yes |
| logic | 8ce0251 | A placeholder surname was not flagged | app test (existing) | yes |
| logic | 6347ccd | A late search answer replaced a newer one | app test (existing) | yes |
| logic | 2796227 | Slow reconnect to the SMS gateway | app test and type check (existing) | yes |
| logic | b696b05 | A patient's answer after a gateway timeout was ignored | app test (existing) | yes |
| logic | c57fcc2 | Admins saw who was calling | app test (existing) | yes |
| logic | 208874e | A repeated text was dropped silently | app test (existing) | yes |
| logic | 3cf77a2 | Reception's lists stayed old after a reconnect | app test (existing) | yes |
| logic | 919fd30 | Calendars stayed old after a reconnect | app test (existing) | yes |
| logic | 08d2332 | A stopping server waited for open streams | new assert | no |
| logic | 310579e | "Load now" could not be awaited | explicit return type | no |
| missed | b4981e5 | SMS preview lacked clinic name and phone | **not caught** | no |
| missed | aa75131 | Kiosk kept the previous patient's answers | **not caught** | no |

## Outside CI's reach

| Fix | Depends on |
| --- | --- |
| f5c6c78 | the SMS gateway's event names |
| 0db59ae | Versum page markup |
| 8d45a82 | Versum rate limit |
| 936cf6e | Versum rate limit |
| 36a973d | Versum attachment sizes |
| ac94f5e | which SIM sits in which gateway slot |
| e909207 | same |
| 617c110 | network address translation on site |
| 8e3e43b | package registry timeouts |
| 07b331c | a model retired by its vendor |
| b7cf93f | the voice vendor's hang-up behaviour |
| 641d3d7 | calls hanging in the telephone system |
| c5f8896 | SIP registrations |
| e87176d | backups grouped by a changing host name |
| 319f9ea | iPhone keyboard moving the sign-in button |
| b8f86f7 | month view scrolled out of sight |
| 8c663c6 | a button was missing |
| e4d493e | what a setting should mean |
| 8b48053 | the database's sort locale |
| b70096f | two timing-dependent tests |

## When something breaks anyway

Add the guard with the fix: a type or a lint rule if the mistake has a shape, a repository check for files no
compiler reads, otherwise a test. Then put the bug back once and see CI go red.
