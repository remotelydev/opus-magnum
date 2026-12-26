# Test audit, 2026-12-26

564 tests in 87 files. The expectation was that about half could be deleted. **The audit found no test worth deleting.**
The time was not spent in useless tests but in two files waiting on production timers.

## Baseline (main at 9f52f68)

| Measure | Before |
|---|---|
| `pnpm turbo run test`, 10 local runs | median 66.9 s, 10/10 green |
| CI wall time, last 40 green runs | median 131.5 s (118–141) |
| CI runs in 30 days | 405, of which 6 failed |
| Failed without a real fault in the code | 5 of 6 (1.2 % of all runs) |
| Slowest files | `patient-texts.test.ts` 58.6 s, `visit-changes.test.ts` 36.7 s, together 70 % of the time of all Horarium files run one by one |

## The six CI failures

| Test | Cause | State |
|---|---|---|
| CallerCorner: a long refusal is asked about less and less | real bug, fixed in the code | good test |
| two-factor: a code works once | flaky: the 30 s clock could tick between two lines | fixed here |
| useCalendarData: a kept day shows from the first drawing | flaky: fixed 20 ms pause | fixed here |
| patient archive: sort order | depended on the database's locale | fixed earlier |
| SMS reminders (twice) | dates written into the test expired | fixed earlier |

## Good tests: they caught a mistake

Marked with a `Good test:` comment in the code. Sources: the CI failures above and 168 local agent transcripts of the
last 30 days. A failure counts when the code was changed to satisfy the test, not the test.

| Test | What it caught |
|---|---|
| `CallerCorner.test.ts`: a long refusal is asked about less and less | retry bug, in CI |
| `app.test.ts`: patient history … admin only | a broken access rule |
| `app.test.ts`: boots with the built reception UI | a change that stopped the app from booting |
| `app.test.ts`: one slot booked by many at once | a deadlock already on main |
| `kept-days.test.ts`: frequent changes stop it until it is calm | a bug before merge |
| `statistics.test.ts`: returning clients, first visit by time | a wrong query before merge |

The list is a lower bound: agents often cut test output short, and a failure that never reached a log is not counted.
A test missing here is not thereby suspect.

## Keep, trim, delete

Eight small-model reviewers read the test files with their sources (criteria: cannot fail, repeats the types, tests
the framework, checks that a removed feature is gone, duplicate). Verdict: 0 delete, 5 trim. Checked by hand:

* accepted: `columns.test.ts` compared a value with itself (replaced by a real assertion); `agent.test.ts` checked
  that an old sentence was gone from the prompt (removed);
* rejected: a doubled `check(t)` in `time.test.ts` (tests the cache hit), a loop against `toLocaleDateString` (guards
  the time zone of the cached formatter), a PNG check on the demo data (the preview shows those photos).

## Weak spots noticed, not changed

* `accounts.test.ts` "only admins see and change accounts" checks a request without a login, not a non-admin's 403.
* `useCalendarData.test.ts` has `shown.every(...)` assertions that also pass when nothing was drawn (one fixed here).

## What made it faster

* Tests pass short values for the gateway waits (`smsWait`) and the merge window (`visitMergeMs`). Production defaults
  are unchanged; one shutdown test still runs with the real limits, because Docker kills the server after 10 s.
* CI runs lint and tests as two jobs side by side.
