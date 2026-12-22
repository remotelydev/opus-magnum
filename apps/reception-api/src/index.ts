import Fastify from "fastify";
import { findLocation, loadConfig } from "./config.js";
import { loadLocalEnv } from "./env.js";
import { toVoiceLocation } from "./script.js";
import { agentAvailabilityQuery, agentCancelBody, agentTicketBody, callerName, callerPhone, hoursAnswer, isValidToolSecret } from "./agent.js";
import {
  HorariumError,
  horariumCallCheck,
  horariumCallState,
  horariumCancelVisit,
  horariumCreateRequest,
  horariumFreeSlots,
  horariumVisits,
  resolveHorariumEnv,
} from "./horarium.js";
import { buildTicket, type BookingTicket } from "./ticket.js";
import { getCachedPricelist } from "./prismic.js";
import {
  createTranscriptStore,
  resolveTranscriptKey,
  schedulePurge,
  RETENTION_DAYS,
  safeCallId,
  type Consent,
  type HandlerKind,
  type TranscriptMessage,
  type TranscriptRecord,
} from "./transcripts.js";
import { isValidElevenLabsSignature, postCallTranscript, type PostCallEvent } from "./elevenlabs-webhook.js";
import { visitChangeAlert } from "./visit-change-alert.js";
import { callStateUpdate, checkPhoneAuth, missedCallTicket, phoneTranscript, siteState, type PhoneTranscriptBody } from "./phone.js";
loadLocalEnv();

const config = loadConfig();

const host = process.env.HOST ?? config.server.host;
const port = Number(process.env.PORT ?? config.server.port);

const store = createTranscriptStore({
  timeZone: config.timezone,
});

const app = Fastify({
  logger: true,
});

try {
  resolveTranscriptKey();
} catch (error) {
  app.log.warn(
    `${(error as Error).message}; transcripts will not be saved until TRANSCRIPT_KEY is fixed`,
  );
}

const horariumEnv = resolveHorariumEnv();
if (!horariumEnv.ok) {
  app.log.warn(
    { missing: horariumEnv.missing },
    "Horarium env missing; free times and requests from the agent will fail until it is set",
  );
}

interface DevTranscriptBody {
  callId?: string;
  consent?: Consent;
  transcribe?: boolean;
  startedAt?: string;
  endedAt?: string;
  handler?: HandlerKind;
  outcome?: string;
  messages?: TranscriptMessage[];
}

interface DevPurgeBody {
  dryRun?: boolean;
  seed?: boolean;
}

const FAKE_MESSAGES: TranscriptMessage[] = [
  {
    role: "agent",
    text: "DentaPlus+ Turek. Rozmowa jest zapisywana w formie tekstu przez 32 dni.",
  },
  { role: "caller", text: "Chciałem zapytać o godziny otwarcia." },
  {
    role: "agent",
    text: "Poniedziałek–piątek 08:00–20:00, sobota 10:00–15:00, niedziela nieczynne.",
  },
];

function parseIso(value: string | undefined, fallback: Date): Date {
  if (!value) {
    return fallback;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new Error("invalid_datetime");
  }
  return parsed;
}

function fakeRecord(body: DevTranscriptBody, clock: Date): TranscriptRecord {
  const endedAt = parseIso(body.endedAt, clock);
  const startedAt = parseIso(
    body.startedAt,
    new Date(endedAt.getTime() - 45_000),
  );
  const durationSeconds = Math.max(
    0,
    Math.round((endedAt.getTime() - startedAt.getTime()) / 1000),
  );
  return {
    callId: safeCallId(body.callId),
    startedAt: startedAt.toISOString(),
    endedAt: endedAt.toISOString(),
    durationSeconds,
    handler: body.handler === "human" ? "human" : "ai",
    transcriptOk: true,
    language: "pl",
    outcome: body.outcome ?? "dev_fake",
    messages: body.messages ?? FAKE_MESSAGES,
  };
}

app.get("/health", async () => {
  return { ok: true, service: "reception-api" };
});

async function loadPricelist() {
  return getCachedPricelist({
    api: config.prismic.api,
    cennikUid: config.prismic.cennikUid,
    lang: config.prismic.lang,
  });
}

app.get("/config", async (_request, reply) => {
  try {
    const pricelist = await loadPricelist();
    return { ...config, pricelist };
  } catch (error) {
    requestLog(error);
    return reply.code(200).send({
      ...config,
      pricelist: null,
      pricelistError: "prismic_unavailable",
    });
  }
});

app.get("/pricelist", async (_request, reply) => {
  try {
    return await loadPricelist();
  } catch (error) {
    requestLog(error);
    return reply.code(502).send({ error: "prismic_unavailable" });
  }
});

app.get<{ Params: { id: string } }>("/config/:id", async (request, reply) => {
  const location = findLocation(config, request.params.id);
  if (!location) {
    return reply.code(404).send({
      error: "unknown_location",
      id: request.params.id,
    });
  }
  try {
    const pricelist = await loadPricelist();
    return { ...location, pricelist };
  } catch (error) {
    requestLog(error);
    return reply.code(200).send({
      ...location,
      pricelist: null,
      pricelistError: "prismic_unavailable",
    });
  }
});

app.post<{ Body: DevTranscriptBody }>("/dev/transcripts", async (request, reply) => {
  const body = request.body ?? {};
  try {
    const result = await store.write({
      consent: body.consent,
      transcribe: body.transcribe,
      record: fakeRecord(body, new Date()),
    });
    if (!result.stored) {
      return { ok: true, stored: false, reason: result.reason };
    }
    return {
      ok: true,
      stored: true,
      path: `transcripts/${result.relativePath}`,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : "transcript_write_failed";
    if (message === "missing_transcript_key" || message.startsWith("TRANSCRIPT_KEY")) {
      return reply.code(500).send({ error: "missing_transcript_key" });
    }
    if (message === "invalid_datetime") {
      return reply.code(400).send({ error: "invalid_datetime" });
    }
    requestLog(error);
    return reply.code(500).send({ error: "transcript_write_failed" });
  }
});

app.post<{ Body: DevPurgeBody }>("/dev/purge-old", async (request) => {
  const body = request.body ?? {};
  const dryRun = body.dryRun !== false;
  const seed = body.seed ?? dryRun;
  if (seed) {
    await store.seedOldFolder(RETENTION_DAYS + 1);
  }
  const result = await store.purgeOld(dryRun);
  return { ok: true, ...result };
});

/** Sends a checked request to Horarium's "Od bota" list; a booking at a free time also holds it there. */
async function deliverTicket(ticket: BookingTicket): Promise<{ status: number; body: Record<string, unknown> }> {
  const env = resolveHorariumEnv();
  if (!env.ok) {
    return { status: 503, body: { error: "missing_horarium_env", missing: env.missing } };
  }
  try {
    const created = await horariumCreateRequest(env.config, ticket);
    return {
      status: 200,
      body: { ok: true, ticket: `#${created.number}`, tentative: created.tentative, slotTaken: created.slotTaken },
    };
  } catch (error) {
    requestLog(error);
    return { status: 502, body: { error: "horarium_failed" } };
  }
}

const agentToolSecret = process.env.ELEVENLABS_TOOL_SECRET?.trim();
if (!agentToolSecret) {
  app.log.warn("ELEVENLABS_TOOL_SECRET missing; /agent/* tool routes will refuse requests");
}

app.register(async (agentScope) => {
  agentScope.addHook("onRequest", async (request, reply) => {
    if (!agentToolSecret) {
      return reply.code(503).send({ error: "missing_tool_secret" });
    }
    if (!isValidToolSecret(request.headers["x-agent-secret"], agentToolSecret)) {
      return reply.code(401).send({ error: "invalid_tool_secret" });
    }
  });

  agentScope.get<{ Params: { site: string } }>("/agent/hours/:site", async (request, reply) => {
    const location = findLocation(config, request.params.site);
    if (!location) {
      return reply.code(404).send({ error: "unknown_location" });
    }
    return hoursAnswer(config, toVoiceLocation(location));
  });

  agentScope.get<{ Params: { site: string }; Querystring: Record<string, string | undefined> }>(
    "/agent/availability/:site",
    async (request, reply) => {
      const location = findLocation(config, request.params.site);
      if (!location) {
        return reply.code(404).send({ error: "unknown_location" });
      }
      const env = resolveHorariumEnv();
      if (!env.ok) {
        return reply.code(503).send({ error: "missing_horarium_env", missing: env.missing });
      }
      try {
        return await horariumFreeSlots(env.config, location.id, agentAvailabilityQuery(request.query));
      } catch (error) {
        requestLog(error);
        return reply.code(error instanceof HorariumError && error.status === 404 ? 404 : 502).send({ error: "horarium_failed" });
      }
    },
  );

  // The caller's own visits. The number is the caller id ElevenLabs fills in, never one the caller says.
  agentScope.get<{ Params: { site: string }; Querystring: Record<string, string | undefined> }>(
    "/agent/visits/:site",
    async (request, reply) => {
      if (!findLocation(config, request.params.site)) {
        return reply.code(404).send({ error: "unknown_location" });
      }
      const phone = callerPhone(request.query.phone);
      if (!phone) {
        return { visits: [], callerHidden: true };
      }
      const name = callerName(request.query.name);
      if (!name) {
        return reply.code(400).send({ error: "invalid_name" });
      }
      const env = resolveHorariumEnv();
      if (!env.ok) {
        return reply.code(503).send({ error: "missing_horarium_env", missing: env.missing });
      }
      try {
        return await horariumVisits(env.config, phone, name);
      } catch (error) {
        requestLog(error);
        return reply.code(502).send({ error: "horarium_failed" });
      }
    },
  );

  agentScope.post<{ Params: { site: string } }>("/agent/visits/:site/cancel", async (request, reply) => {
    if (!findLocation(config, request.params.site)) {
      return reply.code(404).send({ error: "unknown_location" });
    }
    let body: ReturnType<typeof agentCancelBody>;
    try {
      body = agentCancelBody(request.body);
    } catch (error) {
      return reply.code(400).send({ error: error instanceof Error ? error.message : "invalid_body" });
    }
    if (!body.phone) {
      return reply.code(403).send({ error: "caller_hidden" });
    }
    const env = resolveHorariumEnv();
    if (!env.ok) {
      return reply.code(503).send({ error: "missing_horarium_env", missing: env.missing });
    }
    try {
      return await horariumCancelVisit(env.config, body.visitId, body.phone, body.name, body.callId);
    } catch (error) {
      requestLog(error);
      if (error instanceof HorariumError && (error.status === 404 || error.status === 409)) {
        return reply.code(error.status).send({ error: error.status === 404 ? "not_callers_visit" : "visit_changed" });
      }
      return reply.code(502).send({ error: "horarium_failed" });
    }
  });

  agentScope.post<{ Params: { site: string } }>("/agent/ticket/:site", async (request, reply) => {
    let ticket: BookingTicket;
    try {
      ticket = buildTicket(config, agentTicketBody(request.params.site, request.body));
    } catch (error) {
      const message = error instanceof Error ? error.message : "ticket_failed";
      if (message === "unknown_location") {
        return reply.code(404).send({ error: message });
      }
      return reply.code(400).send({ error: message });
    }
    const delivery = await deliverTicket(ticket);
    return reply.code(delivery.status).send(delivery.body);
  });
});

await app.register(async (scope) => {
  scope.addContentTypeParser(
    "application/json",
    { parseAs: "buffer" },
    (_request, body, done) => done(null, body),
  );

  scope.post<{ Body: Buffer }>("/webhooks/elevenlabs", async (request, reply) => {
    const secret = process.env.ELEVENLABS_WEBHOOK_SECRET?.trim();
    if (!secret) {
      return reply.code(503).send({ error: "missing_webhook_secret" });
    }
    const signature = request.headers["elevenlabs-signature"];
    if (
      !Buffer.isBuffer(request.body) ||
      !isValidElevenLabsSignature(request.body, typeof signature === "string" ? signature : undefined, secret)
    ) {
      return reply.code(401).send({ error: "invalid_signature" });
    }
    let event: PostCallEvent;
    try {
      event = JSON.parse(request.body.toString("utf8")) as PostCallEvent;
    } catch {
      return reply.code(400).send({ error: "invalid_json" });
    }
    const result = postCallTranscript(event);
    void followUpVisitChange(event);
    if (result.kind === "ignored") {
      return { ok: true, stored: false, reason: result.reason };
    }
    try {
      const written = await store.write({ consent: result.consent, record: result.record });
      return written.stored
        ? { ok: true, stored: true }
        : { ok: true, stored: false, reason: written.reason };
    } catch (error) {
      requestLog(error);
      return reply.code(500).send({ error: "transcript_write_failed" });
    }
  });
});

// The clinic's Asterisk (phone/): opening state, a callback request when nobody answered, reception transcripts.
const phoneKey = process.env.PHONE_API_KEY?.trim();
let callStates: Promise<void> = Promise.resolve();
await app.register(async (phoneScope) => {
  phoneScope.addContentTypeParser(
    "application/x-www-form-urlencoded",
    { parseAs: "string" },
    (_request, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))),
  );
  phoneScope.addHook("onRequest", async (request, reply) => {
    const auth = checkPhoneAuth(request.headers, phoneKey);
    if (!auth.ok) {
      return reply.code(auth.status).send({ error: auth.error });
    }
  });

  phoneScope.get<{ Querystring: { site?: string } }>("/phone/route", async (request, reply) => {
    const state = siteState(config, request.query.site ?? "");
    if (!state) {
      return reply.code(400).type("text/plain").send("unknown_site");
    }
    return reply.type("text/plain").send(state);
  });

  phoneScope.post<{ Body: { site?: string; caller?: string; reason?: string } }>("/phone/missed", async (request, reply) => {
    let ticket: BookingTicket;
    try {
      ticket = missedCallTicket(config, request.body ?? {});
    } catch (error) {
      return reply.code(400).send({ error: (error as Error).message });
    }
    const delivery = await deliverTicket(ticket);
    return reply.code(delivery.status).send(delivery.body);
  });

  // "Kto dzwoni": passed on to Horarium in the order Asterisk sent them, without keeping Asterisk waiting.
  phoneScope.post<{ Body: { id?: string; site?: string; caller?: string; state?: string } }>("/phone/call", async (request, reply) => {
    let update: ReturnType<typeof callStateUpdate>;
    try {
      update = callStateUpdate(config, request.body ?? {});
    } catch (error) {
      return reply.code(400).send({ error: (error as Error).message });
    }
    const env = resolveHorariumEnv();
    if (!env.ok) {
      return reply.code(503).send({ error: "horarium_not_configured", missing: env.missing });
    }
    callStates = callStates
      .then(() => horariumCallState(env.config, update))
      .then(
        () => undefined,
        (error) => app.log.warn({ err: (error as Error).message, state: update.state }, "call state not passed to Horarium"),
      );
    return reply.code(202).send({ ok: true });
  });

  phoneScope.post<{ Body: PhoneTranscriptBody }>("/phone/transcripts", async (request, reply) => {
    let parsed: ReturnType<typeof phoneTranscript>;
    try {
      parsed = phoneTranscript(request.body ?? {});
    } catch (error) {
      return reply.code(400).send({ error: (error as Error).message });
    }
    try {
      const written = await store.write({ consent: parsed.consent, record: parsed.record });
      return written.stored ? { ok: true, stored: true } : { ok: true, stored: false, reason: written.reason };
    } catch (error) {
      requestLog(error);
      return reply.code(500).send({ error: "transcript_write_failed" });
    }
  });
});

/** A wish to cancel or move a visit that the call left undone: Horarium texts the patient or tells reception. */
async function followUpVisitChange(event: PostCallEvent): Promise<void> {
  let followUp: ReturnType<typeof visitChangeAlert>;
  try {
    followUp = visitChangeAlert(config, event);
  } catch (error) {
    requestLog(error);
    return;
  }
  if (!followUp) {
    return;
  }
  const env = resolveHorariumEnv();
  if (!env.ok) {
    app.log.warn({ missing: env.missing }, "visit change follow-up not sent: Horarium not configured");
    return;
  }
  try {
    const done = await horariumCallCheck(env.config, followUp);
    app.log.info({ action: done.action, ask: followUp.ask }, "visit change follow-up");
  } catch (error) {
    // 409: this call was followed up already (ElevenLabs sent the webhook again).
    if (!(error instanceof HorariumError && error.status === 409)) {
      requestLog(error);
    }
  }
}

function requestLog(error: unknown) {
  app.log.error(error);
}

const stopPurge = schedulePurge(
  store,
  (result) => {
    if (result.folders.length) {
      app.log.info({ folders: result.folders }, "purged transcripts older than retention");
    }
  },
  (error) => app.log.error(error, "transcript purge failed"),
);
app.addHook("onClose", async () => stopPurge());

await app.listen({ host, port });
