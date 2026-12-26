// "Kto dzwoni": the clinic's Asterisk tells Horarium (through reception-api) when a patient's call goes to
// reception (before the recording notice, so some 9 s before the phone rings), is answered there and ends.
// Reception's browsers get it at once over one long-lived request (server-sent events) and show the caller's
// number and card in the bottom right corner. Poddębice needs it most: their calls ring on a mobile that shows
// Turek's number.
//
// Nothing is stored: the calls live in memory for a few minutes. Only the number, the clinic and the times;
// the card is looked up by the browser with the user's own session.
//
// The same stream tells reception's browsers that visits changed (src/visit-changes.ts), so a tab holds one
// request, not two. No other role may open it: a doctor must get nothing about callers, not even the stream.
// The other roles hold /api/visits/stream instead, which says nothing about calls.
// Both also say "requests changed" to the roles that may read the requests: a doctor hears of visits only.
import type { FastifyInstance, FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from "fastify";
import { sameSecret } from "./bot.js";
import type { Db } from "./db.js";
import { listenForVisitChanges, VisitChanges } from "./visit-changes.js";

export const CALL_STATES = ["ringing", "answered", "unanswered", "ended"] as const;
export type CallState = (typeof CALL_STATES)[number];

export interface LiveCall {
  /** Asterisk's id of the caller's channel: the same through the bot, a transfer and the desk. */
  id: string;
  site: string;
  /** The caller's number as the GSM network gave it; null when withheld. */
  caller: string | null;
  state: CallState;
  /** When the call went to reception (ISO); with the recording notice the phone itself rings some 9 s later. */
  ringingAt: string;
  answeredAt: string | null;
  endedAt: string | null;
}

/** How long a finished call is still sent to browsers, so a tab that comes back sees what it missed. */
export const KEEP_ENDED_MS = 3 * 60_000;
/** A call nobody closed (lost "ended" message): dropped after this. */
const KEEP_OPEN_MS = 2 * 60 * 60_000;
/** A comment line now and then keeps proxies (Cloudflare drops idle requests after 100 s) from closing the stream. */
const HEARTBEAT_MS = 25_000;
/** Each stream ends after this and the browser opens a new one, so a session that ended stops getting calls. */
const STREAM_MAX_MS = 5 * 60_000;

export class LiveCalls {
  private calls = new Map<string, LiveCall>();
  private listeners = new Set<(calls: LiveCall[]) => void>();

  constructor(private now: () => number = Date.now) {}

  /**
   * One state change from the phone system. "ended" for a call reception never rang (the bot took it) is ignored.
   * Returns whether anything changed.
   */
  update(input: { id: string; site: string; caller: string | null; state: CallState }): boolean {
    const at = new Date(this.now()).toISOString();
    const known = this.calls.get(input.id);
    if (!known && input.state !== "ringing") return false;
    let call: LiveCall;
    if (!known || input.state === "ringing") {
      // A second ring of the same call (the bot passed it on to reception) starts afresh.
      call = { id: input.id, site: input.site, caller: input.caller, state: "ringing", ringingAt: at, answeredAt: null, endedAt: null };
    } else {
      if (known.state === "ended" || known.state === input.state) return false;
      call = { ...known, state: input.state };
      if (input.state === "answered") call.answeredAt = at;
      else call.endedAt = at;
    }
    this.calls.set(call.id, call);
    this.prune();
    this.emit();
    return true;
  }

  list(): LiveCall[] {
    this.prune();
    return [...this.calls.values()].sort((a, b) => a.ringingAt.localeCompare(b.ringingAt));
  }

  subscribe(listener: (calls: LiveCall[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private prune() {
    const now = this.now();
    for (const [id, c] of this.calls) {
      const age = c.endedAt ? now - Date.parse(c.endedAt) > KEEP_ENDED_MS : now - Date.parse(c.ringingAt) > KEEP_OPEN_MS;
      if (age) this.calls.delete(id);
    }
  }

  private emit() {
    const calls = this.list();
    for (const listener of this.listeners) listener(calls);
  }
}

export interface LiveCallOptions {
  /** The shared key of the clinic's reception-api (BOT_API_KEY); null: the phone system is refused. */
  key: string | null;
  /** Who sees the calls: reception only. */
  desk: preHandlerAsyncHookHandler;
  /** Everyone signed in: who may hear that visits changed. */
  staff: preHandlerAsyncHookHandler;
  /** Whether this login may read the bot's requests and patients' texts, so its stream says when they changed. */
  seesRequests: (req: FastifyRequest) => boolean;
  /** false: no "visits changed" or "requests changed" signals, the screens only refresh every 20-30 s. */
  liveCalendar?: boolean;
  /** Instead of MERGE_MS; only tests shorten it. */
  mergeMs?: number;
  /** The Mac preview only: a button that plays a made-up call, as there is no phone system there. */
  demo?: boolean;
}

export function registerLiveCalls(app: FastifyInstance, db: Db, calls: LiveCalls, opts: LiveCallOptions) {
  const visits = new VisitChanges(opts.mergeMs);
  const requests = new VisitChanges(opts.mergeMs);
  let stopListening: (() => void) | undefined;
  app.addHook("onListen", async () => {
    if (opts.liveCalendar !== false) stopListening = listenForVisitChanges(db, visits, requests, app.log);
  });
  app.addHook("onClose", async () => stopListening?.());

  // Open streams never go idle: the server ends them itself when it stops, or a restart would wait for them.
  const open = new Set<() => void>();
  app.addHook("preClose", async () => {
    for (const end of open) end();
  });

  app.post<{ Body: { id: string; site: string; caller?: string | null; state: CallState } }>(
    "/api/bot/calls",
    {
      config: { access: "credentials", audited: "the call's state is kept in memory for a few minutes; nothing is stored" },
      schema: {
        body: {
          type: "object",
          required: ["id", "site", "state"],
          properties: {
            id: { type: "string", minLength: 1, maxLength: 64 },
            site: { type: "string", minLength: 1, maxLength: 40 },
            caller: { type: ["string", "null"], maxLength: 40 },
            state: { enum: CALL_STATES },
          },
        },
      },
    },
    async (req, reply) => {
      if (!opts.key) return reply.code(503).send({ error: "BOT_API_KEY is not set on this server." });
      if (!sameSecret(req.headers["x-bot-key"], opts.key)) return reply.code(401).send({ error: "invalid bot key" });
      const caller = req.body.caller?.replace(/[^+\d]/g, "") || null;
      return { ok: true, changed: calls.update({ id: req.body.id, site: req.body.site, caller, state: req.body.state }) };
    },
  );

  /** Starts an event stream; `subscribe` writes its events and returns what ends them. */
  const stream = (req: FastifyRequest, reply: FastifyReply, subscribe: (res: FastifyReply["raw"]) => (() => void)[]) => {
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      // nginx and similar proxies: pass each event on at once.
      "x-accel-buffering": "no",
      // Kept open after the stream's end, the connection can hold up a stopping server for seconds.
      connection: "close",
    });
    res.write("retry: 2000\n\n");
    const unsubscribe = subscribe(res);
    const heartbeat = setInterval(() => res.write(": ping\n\n"), HEARTBEAT_MS);
    const done = () => {
      clearInterval(heartbeat);
      clearTimeout(limit);
      for (const stop of unsubscribe) stop();
      open.delete(end);
    };
    const end = () => {
      done();
      res.end();
    };
    const limit = setTimeout(end, STREAM_MAX_MS);
    open.add(end);
    req.raw.on("close", done);
  };
  /** What both streams say: that visits changed and, to a login that may read them, that requests did. */
  const tellChanges = (req: FastifyRequest, res: FastifyReply["raw"]) => {
    const stops = [visits.subscribe(() => res.write("event: visits\ndata: changed\n\n"))];
    if (opts.seesRequests(req)) stops.push(requests.subscribe(() => res.write("event: requests\ndata: changed\n\n")));
    return stops;
  };

  // Reception's stream: every change of a call sends the whole (short) list; "visits" and "requests" only say they changed.
  app.get("/api/calls/stream", { config: { access: "staff" }, preHandler: opts.desk }, async (req, reply) => {
    stream(req, reply, (res) => {
      const send = (list: LiveCall[]) => res.write(`data: ${JSON.stringify({ calls: list, demo: Boolean(opts.demo) })}\n\n`);
      send(calls.list());
      return [calls.subscribe(send), ...tellChanges(req, res)];
    });
  });

  // The other roles' stream: "visits changed", "requests changed" but for doctors, and nothing else.
  app.get("/api/visits/stream", { config: { access: "staff" }, preHandler: opts.staff }, async (req, reply) => {
    stream(req, reply, (res) => tellChanges(req, res));
  });

  if (!opts.demo) return;
  // The preview's "Pokaż przykładowe połączenie": a demo patient (or an unknown number) rings, is answered, hangs up.
  app.post<{ Body: { site: string; known?: boolean } }>(
    "/api/calls/demo",
    {
      config: { access: "staff", audited: "a made-up call on the demo preview; nothing is stored" },
      preHandler: opts.desk,
      schema: {
        body: {
          type: "object",
          required: ["site"],
          properties: { site: { type: "string", maxLength: 40 }, known: { type: "boolean" } },
        },
      },
    },
    async (req) => {
      let caller = `+4850${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;
      if (req.body.known !== false) {
        const { rows } = await db.query<{ phone: string }>(
          "SELECT phone FROM patients WHERE phone IS NOT NULL AND archived_at IS NULL ORDER BY random() LIMIT 1",
        );
        if (rows[0]) caller = rows[0].phone;
      }
      const id = `demo-${Date.now()}`;
      const site = req.body.site;
      calls.update({ id, site, caller, state: "ringing" });
      setTimeout(() => calls.update({ id, site, caller, state: "answered" }), 8_000).unref();
      setTimeout(() => calls.update({ id, site, caller, state: "ended" }), 30_000).unref();
      return { ok: true };
    },
  );
}
