// Tells the open calendars that visits or working hours changed, so they fetch them again at once. The signal
// comes from Postgres (migration 044) and says nothing else: what changed is read through the usual guarded
// routes. When it fails in any way, the calendars still refresh every 30 s.
// The same goes for reception's requests: missed calls, the phone bot's requests, patients' texts (migration 045).
import type { FastifyBaseLogger } from "fastify";
import pg from "pg";
import type { Db } from "./db.js";

/** Many changes in a row (an import, a year's schedule, patients answering reminders) go out at most this often. */
export const MERGE_MS = 1000;
const RETRY_FIRST_MS = 1000;
const RETRY_LAST_MS = 30_000;

export class VisitChanges {
  private listeners = new Set<() => void>();
  private merging: ReturnType<typeof setTimeout> | undefined;
  private again = false;

  constructor(private mergeMs = MERGE_MS) {}

  /** The first change goes out at once, those within the next mergeMs together at its end. */
  changed() {
    if (this.merging) {
      this.again = true;
      return;
    }
    this.merging = setTimeout(() => {
      this.merging = undefined;
      if (!this.again) return;
      this.again = false;
      this.changed();
    }, this.mergeMs);
    this.merging.unref();
    for (const listener of this.listeners) listener();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
}

/**
 * Listens on a connection of its own (not one of the pool's, which requests need) and opens it again when it
 * drops. Returns the way to stop.
 */
export function listenForVisitChanges(db: Db, visits: VisitChanges, requests: VisitChanges, log: FastifyBaseLogger): () => void {
  let client: pg.Client;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let failures = 0;
  let missed = false;
  const connect = async () => {
    const own = new pg.Client({ ...db.options, keepAlive: true, connectionTimeoutMillis: 10_000, application_name: "horarium-visit-changes" });
    client = own;
    let lost = false;
    const again = (err?: Error) => {
      if (lost || stopped) return;
      lost = true;
      missed = true;
      const delay = Math.min(RETRY_LAST_MS, RETRY_FIRST_MS * 2 ** failures++);
      log.warn({ err, delay }, "visit changes: connection lost, screens refresh every 20-30 s until it is back");
      own.end().catch(() => {});
      retry = setTimeout(() => void connect(), delay);
    };
    own.on("error", again);
    own.on("end", () => again());
    own.on("notification", ({ payload }) => (payload === "requests" ? requests : visits).changed());
    try {
      await own.connect();
      await own.query("LISTEN visits_changed");
      failures = 0;
      // Something may have changed while nobody listened.
      if (missed) {
        visits.changed();
        requests.changed();
      }
      missed = false;
    } catch (error) {
      again(error as Error);
    }
  };
  void connect();
  return () => {
    stopped = true;
    clearTimeout(retry);
    client.end().catch(() => {});
  };
}
