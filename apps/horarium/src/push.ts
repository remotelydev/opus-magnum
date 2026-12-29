// Notifications on staff phones: Horarium added to the home screen (a PWA) and "Włącz powiadomienia" in the menu.
// Standard Web Push, so no app store and no Apple developer account: iPhones from iOS 16.4 (only once added to the
// home screen), Android and desktop browsers.
//
// What is sent now: a doctor hears of a visit the phone bot proposed in their calendar ("do potwierdzenia").
// A notification goes through Apple's or Google's servers and shows on a locked screen, so it never names the
// patient or the treatment: the day, the time and the clinic. A tap opens that visit in the calendar, behind the
// login as always. The request also stays on "Od bota", so nothing is lost when a phone misses one.
import type { FastifyBaseLogger, FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { audit, type Db } from "./db.js";
import { slotLabel } from "./bot.js";
import { CLINIC_TZ } from "./settings.js";

export interface PushTarget {
  endpoint: string;
  keys: { p256dh: string; auth: string };
}

export interface PushMessage {
  title: string;
  body: string;
  /** The address a tap opens, inside Horarium. */
  url: string;
  /** A newer notification with the same tag replaces the older one on the phone. */
  tag: string;
}

export interface Vapid {
  subject: string;
  publicKey: string;
  privateKey: string;
}

/** Hands one encrypted message to the device's push service; answers its HTTP status, or throws with `statusCode`. */
export type PushSend = (target: PushTarget, payload: string, vapid: Vapid) => Promise<{ statusCode: number }>;

/** How long a push service keeps trying a phone that is off: a proposal a day old is on "Od bota" anyway. */
const TTL_SECONDS = 24 * 60 * 60;

export const sendWebPush: PushSend = (target, payload, vapid) =>
  sendNotification(target, payload, {
    vapidDetails: vapid,
    TTL: TTL_SECONDS,
    urgency: "high",
    timeout: 10_000,
  });

/**
 * Push services a browser may give as an endpoint. Horarium posts to the endpoint, so anything else (an address in
 * the clinic's network, say) is refused rather than called.
 */
const PUSH_HOSTS = [
  /^fcm\.googleapis\.com$/,
  /^android\.googleapis\.com$/,
  /^(web\.push|[a-z0-9-]+\.push)\.apple\.com$/,
  /^updates\.push\.services\.mozilla\.com$/,
  /^push\.services\.mozilla\.com$/,
  /^[a-z0-9-]+\.notify\.windows\.com$/,
];

export function pushEndpointAllowed(endpoint: string): boolean {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    return false;
  }
  return url.protocol === "https:" && !url.port && !url.username && PUSH_HOSTS.some((h) => h.test(url.hostname));
}

/** "iPhone", "Android", "Mac"... from the browser's user agent, for the person's own list of devices. */
export function deviceName(userAgent: string | undefined): string {
  const ua = userAgent ?? "";
  if (/iPhone/.test(ua)) return "iPhone";
  if (/iPad/.test(ua)) return "iPad";
  if (/Android/.test(ua)) return "Android";
  if (/Macintosh/.test(ua)) return "Mac";
  if (/Windows/.test(ua)) return "Windows";
  return "Przeglądarka";
}

const dayFmt = new Intl.DateTimeFormat("en-CA", { timeZone: CLINIC_TZ, year: "numeric", month: "2-digit", day: "2-digit" });

/** The doctor's notification for a visit the bot proposed: when and where, never who. */
export function proposalMessage(v: { id: number; start: number; siteId: string; siteName: string }): PushMessage {
  const params = new URLSearchParams({ data: dayFmt.format(new Date(v.start)), placowka: v.siteId, wizyta: String(v.id) });
  return {
    title: "Nowa wizyta do potwierdzenia",
    body: `${slotLabel(v.start)} · ${v.siteName}. Zaproponował ją bot.`,
    url: `/terminarz?${params}`,
    tag: `visit-${v.id}`,
  };
}

export interface PushOptions {
  send?: PushSend;
  /** VAPID "subject": how a push service reaches whoever runs the server (PUSH_SUBJECT). */
  subject?: string;
  log?: Pick<FastifyBaseLogger, "error" | "info">;
}

export interface SendResult {
  sent: number;
  failed: number;
  /** Devices whose browser dropped the subscription (the push service says 404 or 410): removed. */
  removed: number;
}

export class Push {
  private readonly send: PushSend;
  private readonly subject: string;
  private readonly log: PushOptions["log"];
  private keys: Promise<{ publicKey: string; privateKey: string }> | null = null;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly db: Db,
    opts: PushOptions = {},
  ) {
    this.send = opts.send ?? sendWebPush;
    this.subject = opts.subject || "https://horarium.dentaplus.pl";
    this.log = opts.log;
  }

  /** The server's key pair, made once and kept in the database (two servers starting at once keep the first). */
  publicKey(): Promise<string> {
    return this.vapidKeys().then((k) => k.publicKey);
  }

  private vapidKeys() {
    this.keys ??= (async () => {
      const made = generateVAPIDKeys();
      await this.db.query("INSERT INTO push_keys (public_key, private_key) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING", [
        made.publicKey,
        made.privateKey,
      ]);
      const row = (await this.db.query<{ public_key: string; private_key: string }>("SELECT public_key, private_key FROM push_keys")).rows[0];
      return { publicKey: row.public_key, privateKey: row.private_key };
    })().catch((error: unknown) => {
      this.keys = null;
      throw error;
    });
    return this.keys;
  }

  /** Sends to every device of these logins (active ones only). */
  async toUsers(userIds: number[], message: PushMessage): Promise<SendResult> {
    const result: SendResult = { sent: 0, failed: 0, removed: 0 };
    if (!userIds.length) return result;
    const { rows } = await this.db.query<{ id: number; endpoint: string; p256dh: string; auth: string }>(
      `SELECT s.id, s.endpoint, s.p256dh, s.auth FROM push_subscriptions s JOIN users u ON u.id = s.user_id
        WHERE s.user_id = ANY($1) AND u.active`,
      [userIds],
    );
    if (!rows.length) return result;
    const vapid = { subject: this.subject, ...(await this.vapidKeys()) };
    const payload = JSON.stringify(message);
    await Promise.all(
      rows.map(async (s) => {
        try {
          await this.send({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, vapid);
          await this.db.query("UPDATE push_subscriptions SET last_sent_at = now() WHERE id = $1", [s.id]);
          result.sent++;
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) {
            await this.db.query("DELETE FROM push_subscriptions WHERE id = $1", [s.id]);
            result.removed++;
          } else {
            result.failed++;
            this.log?.error({ status, err: status ? undefined : error }, "push: not delivered to the push service");
          }
        }
      }),
    );
    return result;
  }

  /** The visit's doctor (every login tied to that person) hears of a visit the bot proposed. */
  async visitProposed(appointmentId: number): Promise<SendResult> {
    const { rows } = await this.db.query<{ id: number; starts_at: Date; site_id: string; site_name: string; staff_id: number }>(
      `SELECT a.id, a.starts_at, a.site_id, s.name AS site_name, a.staff_id
         FROM appointments a JOIN sites s ON s.id = a.site_id
        WHERE a.id = $1 AND a.status = 'tentative'`,
      [appointmentId],
    );
    const visit = rows[0];
    if (!visit) return { sent: 0, failed: 0, removed: 0 };
    const users = await this.db.query<{ id: number }>("SELECT id FROM users WHERE staff_id = $1 AND active", [visit.staff_id]);
    return this.toUsers(
      users.rows.map((u) => u.id),
      proposalMessage({ id: visit.id, start: visit.starts_at.getTime(), siteId: visit.site_id, siteName: visit.site_name }),
    );
  }

  /** Sends without holding up the caller (the bot is on the phone); a failure only reaches the log. */
  later(work: () => Promise<SendResult>): void {
    const job = work()
      .then((r) => {
        if (r.sent || r.failed || r.removed) this.log?.info(r, "push");
      })
      .catch((err: unknown) => this.log?.error({ err }, "push failed"))
      .finally(() => this.pending.delete(job));
    this.pending.add(job);
  }

  /** Waits for notifications still on their way (shutdown, tests). */
  async close(): Promise<void> {
    await Promise.all([...this.pending]);
  }
}

export function registerPush(app: FastifyInstance, db: Db, push: Push, guards: { all: preHandlerAsyncHookHandler }) {
  // The menu's "Powiadomienia": the server's public key for the browser, and this person's devices.
  app.get("/api/push", { config: { access: "staff" }, preHandler: guards.all }, async (req) => {
    const user = req.user!;
    const { rows } = await db.query<{ id: number; device: string | null; created_at: Date; last_sent_at: Date | null; endpoint: string }>(
      "SELECT id, device, created_at, last_sent_at, endpoint FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at",
      [user.id],
    );
    return {
      publicKey: await push.publicKey(),
      // Only a person in the calendar gets proposals; others can still switch on and try a test.
      inCalendar: user.staffId !== null,
      devices: rows.map((r) => ({ id: r.id, device: r.device, createdAt: r.created_at, lastSentAt: r.last_sent_at, endpoint: r.endpoint })),
    };
  });

  app.post<{ Body: { endpoint: string; keys: { p256dh: string; auth: string } } }>(
    "/api/push/subscriptions",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.all,
      schema: {
        body: {
          type: "object",
          required: ["endpoint", "keys"],
          properties: {
            endpoint: { type: "string", minLength: 10, maxLength: 1000 },
            keys: {
              type: "object",
              required: ["p256dh", "auth"],
              properties: {
                p256dh: { type: "string", minLength: 20, maxLength: 200, pattern: "^[A-Za-z0-9_-]+=*$" },
                auth: { type: "string", minLength: 10, maxLength: 100, pattern: "^[A-Za-z0-9_-]+=*$" },
              },
            },
          },
        },
      },
    },
    async (req, reply) => {
      const user = req.user!;
      if (!pushEndpointAllowed(req.body.endpoint)) return reply.code(400).send({ error: "Nieznana usługa powiadomień." });
      const device = deviceName(req.headers["user-agent"]);
      // One device, one owner: a phone passed to a colleague who logs in there now notifies them, not the first one.
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, device) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (endpoint) DO UPDATE SET user_id = $1, p256dh = $3, auth = $4, device = $5
         RETURNING id`,
        [user.id, req.body.endpoint, req.body.keys.p256dh, req.body.keys.auth, device],
      );
      await audit(db, user.id, "push.subscribe", "push_subscription", rows[0].id, { device });
      return { ok: true, id: rows[0].id };
    },
  );

  app.post<{ Body: { endpoint: string } }>(
    "/api/push/unsubscribe",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.all,
      schema: { body: { type: "object", required: ["endpoint"], properties: { endpoint: { type: "string", maxLength: 1000 } } } },
    },
    async (req) => {
      const user = req.user!;
      const { rows } = await db.query<{ id: number }>("DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2 RETURNING id", [
        user.id,
        req.body.endpoint,
      ]);
      await audit(db, user.id, "push.unsubscribe", "user", user.id, { removed: rows.length });
      return { ok: true, removed: rows.length };
    },
  );

  // "Wyślij próbne": to this person's own devices, so they can see it works before a real one comes.
  app.post(
    "/api/push/test",
    { config: { access: "staff", audited: "sends a test notification to the person's own devices, changes no data" }, preHandler: guards.all },
    async (req) => {
      const user = req.user!;
      return push.toUsers([user.id], {
        title: "Powiadomienia działają",
        body: "Tak zobaczysz wizytę zaproponowaną przez bota. Dotknij, aby otworzyć Horarium.",
        url: "/terminarz",
        tag: "test",
      });
    },
  );
}
