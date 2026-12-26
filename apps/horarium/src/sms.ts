// Text messages through the clinic's Yeastar TG200 GSM gateway (SIM cards in the clinic), over its
// TCP API (port 5038, enabled in the gateway's web panel under the API settings). One connection per
// message: log in, send, wait for the gateway's delivery report, log off.
import net from "node:net";
import { renderSmsText, SMS_TEXT_DEFAULTS } from "./sms-texts.js";

export interface SmsResult {
  sent: boolean;
  /** Why it was not sent, in Polish, for reception. */
  reason?: string;
  /** Not sent, but the connection broke only after the gateway had the text, so it may have gone out. */
  handedOver?: true;
}

/** Which clinic a text is from, so it goes out of that clinic's own SIM card. */
export interface SmsFrom {
  siteId?: string | null;
  /** Asked when the text's turn comes, before it goes to the gateway: a reason not to send it after all. */
  beforeSend?: () => Promise<string | null>;
}

export type SendSms = (to: string, text: string, from?: SmsFrom) => Promise<SmsResult>;

export interface Tg200Config {
  host: string;
  port: number;
  username: string;
  secret: string;
  /** The gateway's GSM span the message goes out of (the SIM slot as the API counts it). */
  span: number;
  /** Each clinic's own span (its SIM card): Turek's texts from span 2, Poddębice's from span 3. Others use `span`. */
  siteSpans: Record<string, number>;
  /** Optional allowlist (E.164). When set, only these numbers get texts: for the demo preview. */
  onlyTo: string[] | null;
  /** The demo preview sets this: with no allowlist nothing is sent, so made-up patients never get texts. */
  requireAllowlist: boolean;
  timeoutMs: number;
}

/** The clinics' SIM cards as the gateway API counts spans (Turek 690 649 589 = span 2, Poddębice 690 512 141 = span 3: a Turek-tagged text on span 3 arrived from the Poddębice number, 11 Dec), unless TG200_SITE_SPANS says otherwise. */
export const DEFAULT_SITE_SPANS = "turek:2,poddebice:3";

/** "turek:2,poddebice:3" as { turek: 2, poddebice: 3 }; anything malformed is skipped. */
export function parseSiteSpans(text: string): Record<string, number> {
  const spans: Record<string, number> = {};
  for (const pair of text.split(",")) {
    const [site, span] = pair.split(":").map((x) => x?.trim());
    if (site && span && /^[1-9]\d?$/.test(span)) spans[site] = Number(span);
  }
  return spans;
}

/** The span a text goes out of: its clinic's card, else the default. */
export function spanFor(config: Pick<Tg200Config, "span" | "siteSpans">, from?: SmsFrom): number {
  return (from?.siteId && config.siteSpans[from.siteId]) || config.span;
}

/** Reads TG200_* from the environment; null when SMS is not configured. */
export function tg200FromEnv(env: NodeJS.ProcessEnv = process.env): Tg200Config | null {
  if (!env.TG200_HOST || !env.TG200_USERNAME || !env.TG200_SECRET) return null;
  const onlyTo = (env.TG200_ONLY_TO ?? "")
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean);
  return {
    host: env.TG200_HOST,
    username: env.TG200_USERNAME,
    secret: env.TG200_SECRET,
    port: Number(env.TG200_PORT || 5038),
    span: Number(env.TG200_SPAN || 2),
    siteSpans: parseSiteSpans(env.TG200_SITE_SPANS || DEFAULT_SITE_SPANS),
    onlyTo: onlyTo.length ? onlyTo : null,
    requireAllowlist: env.SMS_REQUIRE_ALLOWLIST === "1",
    // A long reminder is 3-4 SMS parts, and the gateway's one modem confirms it only once every part is out;
    // with reminders, replies and reception's texts queued, 20 s was too short (8:00 batch, 9 Dec).
    timeoutMs: Number(env.TG200_TIMEOUT_MS || 90_000),
  };
}

/** The text a patient gets after their visit is moved (the clinic's wording, or the default). */
export function movedVisitText(startsAt: Date, siteName: string, template = SMS_TEXT_DEFAULTS.moved, sitePhone = ""): string {
  return renderSmsText(template, { startsAt, site: siteName, phone: sitePhone });
}

/** The message as the gateway's "gsm send sms" command takes it: one line, quotes and backslashes escaped. */
export function smsCommand(span: number, to: string, text: string, id: string): string {
  const body = text.replace(/\r?\n/g, " ").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
  return `gsm send sms ${span} ${to} "${body}" ${id}`;
}

/** Splits the API's reply stream into "Key: value" blocks separated by a blank line. */
export function parseBlocks(buffer: string): { blocks: Record<string, string>[]; rest: string } {
  const parts = buffer.split("\r\n\r\n");
  const rest = parts.pop() ?? "";
  const blocks = parts.map((part) => {
    const block: Record<string, string> = {};
    for (const line of part.split("\r\n")) {
      const i = line.indexOf(":");
      if (i > 0) block[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return block;
  });
  return { blocks, rest };
}

/**
 * Sends through the gateway one text at a time: the next one starts only after the previous one is confirmed
 * (or timed out), so the 8:00 reminders, answers to patients and reception's texts never queue up on the
 * modem at once and each gets the whole wait for its own delivery report.
 */
/**
 * The reason kept when the gateway gave no delivery report in time. The text may still have gone out (the
 * gateway works through its queue), so a patient's answer to it still counts.
 */
export const GATEWAY_TIMEOUT = "bramka SMS nie odpowiedziała na czas";

export function createTg200Sender(config: Tg200Config): SendSms {
  const sendOne = createTg200SendOne(config);
  let queue: Promise<unknown> = Promise.resolve();
  return (to, text, from) => {
    const next = queue.then(async () => {
      const stop = await from?.beforeSend?.();
      return stop ? { sent: false, reason: stop } : sendOne(to, text, from);
    });
    queue = next.catch(() => undefined);
    return next;
  };
}

let lastId = 0;
/** A message id the gateway echoes in its delivery report, unique even for two texts in one millisecond. */
function nextSmsId(): string {
  lastId = Math.max(lastId + 1, Date.now() % 1_000_000_000);
  if (lastId >= 1_000_000_000) lastId = 1;
  return String(lastId);
}

function createTg200SendOne(config: Tg200Config): SendSms {
  return (to, text, from) =>
    new Promise((resolve) => {
      if (config.requireAllowlist && !config.onlyTo) {
        resolve({ sent: false, reason: "w podglądzie SMS-y idą tylko na numery z listy testowej, a lista jest pusta" });
        return;
      }
      if (config.onlyTo && !config.onlyTo.includes(to)) {
        resolve({ sent: false, reason: "ten numer nie jest na liście testowej (TG200_ONLY_TO)" });
        return;
      }
      const id = nextSmsId();
      const socket = net.connect({ host: config.host, port: config.port });
      let buffer = "";
      let stage: "login" | "send" | "report" = "login";
      let done = false;
      const finish = (result: SmsResult) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        socket.end("Action: Logoff\r\n\r\n");
        resolve(result);
      };
      const timer = setTimeout(() => finish({ sent: false, reason: GATEWAY_TIMEOUT }), config.timeoutMs);
      socket.setEncoding("utf8");
      socket.on("error", () => finish({ sent: false, reason: "brak połączenia z bramką SMS", ...(stage === "report" ? { handedOver: true } : {}) }));
      socket.on("connect", () => {
        socket.write(`Action: Login\r\nUsername: ${config.username}\r\nSecret: ${config.secret}\r\n\r\n`);
      });
      socket.on("data", (chunk: string) => {
        buffer += chunk;
        const { blocks, rest } = parseBlocks(buffer);
        buffer = rest;
        for (const b of blocks) {
          if (stage === "login" && b.Response) {
            if (b.Response !== "Success") return finish({ sent: false, reason: "bramka SMS odrzuciła logowanie" });
            stage = "send";
            socket.write(`Action: smscommand\r\ncommand: ${smsCommand(spanFor(config, from), to, text, id)}\r\n\r\n`);
            stage = "report";
          } else if (stage === "report" && (b.Event === "UpdateSMSSend" || b.Event === "UpdateSMS") && (b.ID === id || b.Id === id)) {
            // The TG200 names it UpdateSMSSend (older firmware: UpdateSMS). Status 1 is a successful send; anything else is a failure reported by the network.
            return finish(b.Status === "1" ? { sent: true } : { sent: false, reason: `bramka SMS zgłosiła błąd (status ${b.Status ?? "?"})` });
          } else if (stage === "report" && b.Response === "Error") {
            return finish({ sent: false, reason: `bramka SMS odrzuciła wiadomość${b.Message ? `: ${b.Message}` : ""}` });
          }
        }
      });
    });
}

/** A text a patient sent to the clinic's number. */
export interface IncomingSms {
  from: string;
  text: string;
}

export interface SmsListener {
  /** Whether the gateway connection for incoming texts is up, for the settings page. */
  connected(): boolean;
  stop(): void;
}

/**
 * The gateway sends Content URL-encoded (spaces as "+" on some firmware). A malformed escape is kept
 * as it came rather than losing the message.
 */
export function decodeContent(content: string): string {
  const spaced = content.replace(/\+/g, " ");
  try {
    return decodeURIComponent(spaced);
  } catch {
    return spaced;
  }
}

/**
 * Collects the parts of a long text (the gateway reports each part as its own ReceivedSMS event with
 * Index and Total) and returns the whole message once every part is in; single texts pass straight through.
 */
export function createSmsAssembler() {
  const pending = new Map<string, { parts: string[]; total: number; at: number }>();
  return (event: Record<string, string>, now = Date.now()): IncomingSms | null => {
    const from = event.Sender ?? "";
    const text = decodeContent(event.Content ?? "");
    const total = Number(event.Total || 1);
    const index = Number(event.Index || 1);
    if (!(total > 1)) return { from, text };
    for (const [key, entry] of pending) if (now - entry.at > 120_000) pending.delete(key);
    const key = `${from}|${event.Smsc ?? ""}|${total}`;
    const entry = pending.get(key) ?? { parts: [], total, at: now };
    entry.parts[index - 1] = text;
    pending.set(key, entry);
    if (entry.parts.filter((p) => p !== undefined).length < total) return null;
    pending.delete(key);
    return { from, text: entry.parts.join("") };
  };
}

/** How long the listener for incoming texts waits, in ms (tests pass shorter ones). */
export const LISTENER_TIMES = {
  /** The first wait before connecting again; it doubles up to one of the two limits below. */
  firstRetry: 5_000,
  /** Gateway unreachable, silent or the connection dropped: kept short, because texts that arrive meanwhile are lost to us. */
  maxRetry: 10_000,
  /** Login refused: wrong credentials do not mend themselves, so don't hammer the gateway or fill the log. */
  maxRefusedRetry: 300_000,
  /** To open the connection. A host that drops packets would otherwise hold it for minutes. */
  connect: 10_000,
  /** For the gateway's answer to the login, once connected: generous, a slow login must not be cut off. */
  login: 30_000,
};

/**
 * Keeps one connection to the gateway open to hear incoming texts (ReceivedSMS events), and reconnects
 * after a drop. Texts that arrive while it is down stay in the gateway's own inbox and are not replayed.
 */
export function createTg200Listener(
  config: Tg200Config,
  onSms: (sms: IncomingSms) => void,
  log: { info: (o: object, m: string) => void; warn: (o: object, m: string) => void },
  times = LISTENER_TIMES,
): SmsListener {
  let socket: net.Socket | null = null;
  let up = false;
  let stopped = false;
  let retry: NodeJS.Timeout | null = null;
  let delay = times.firstRetry;
  let refusedDelay = times.firstRetry;
  let silenceLogged = false;
  const assemble = createSmsAssembler();

  const connect = () => {
    if (stopped) return;
    let buffer = "";
    let refused = false;
    const s = net.connect({ host: config.host, port: config.port });
    socket = s;
    const giveUp = () => {
      // Once per outage: a gateway can stay silent for days.
      if (!silenceLogged) log.warn({}, "sms gateway does not answer, incoming texts are not heard; still trying");
      silenceLogged = true;
      s.destroy();
    };
    let deadline = setTimeout(giveUp, times.connect);
    s.setEncoding("utf8");
    s.setKeepAlive(true, 30_000);
    s.on("connect", () => {
      clearTimeout(deadline);
      deadline = setTimeout(giveUp, times.login);
      s.write(`Action: Login\r\nUsername: ${config.username}\r\nSecret: ${config.secret}\r\n\r\n`);
    });
    s.on("data", (chunk: string) => {
      buffer += chunk;
      const { blocks, rest } = parseBlocks(buffer);
      buffer = rest;
      for (const b of blocks) {
        if (!up && b.Response) {
          clearTimeout(deadline);
          if (b.Response !== "Success") {
            // The gateway's own words ("Authentication failed", "Permission denied"...) say what to fix in its panel.
            log.warn({ response: b.Response, message: b.Message ?? null }, "sms gateway refused the login for incoming texts");
            refused = true;
            s.destroy();
            return;
          }
          up = true;
          delay = refusedDelay = times.firstRetry;
          silenceLogged = false;
          log.info({}, "sms gateway: listening for incoming texts");
        } else if (b.Event === "ReceivedSMS") {
          const sms = assemble(b);
          if (sms) onSms(sms);
        }
      }
    });
    const reconnect = () => {
      clearTimeout(deadline);
      if (socket !== s) return;
      socket = null;
      if (up) log.warn({}, "sms gateway: connection for incoming texts dropped");
      up = false;
      if (stopped) return;
      retry = setTimeout(connect, refused ? refusedDelay : delay);
      retry.unref();
      if (refused) refusedDelay = Math.min(refusedDelay * 2, times.maxRefusedRetry);
      else delay = Math.min(delay * 2, times.maxRetry);
    };
    s.on("error", () => s.destroy());
    s.on("close", reconnect);
  };
  connect();

  return {
    connected: () => up,
    stop() {
      stopped = true;
      if (retry) clearTimeout(retry);
      socket?.end("Action: Logoff\r\n\r\n");
      socket?.destroy();
    },
  };
}
