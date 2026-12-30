import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentFirstMessage,
  agentPrompt,
  AVAILABILITY_TOOL,
  CANCEL_TOOL,
  DYNAMIC_VARIABLE_DEFAULTS,
  HOURS_TOOL,
  RECEPTION_VAR,
  TICKET_CATEGORY_VALUES,
  TICKET_TOOL,
  TRANSFER_TOOL,
  VISITS_TOOL,
} from "../src/agent.js";
import { findLocation, loadConfig } from "../src/config.js";
import { toVoiceLocation } from "../src/script.js";
import { loadLocalEnv } from "../src/env.js";
import { NAME_MAX_LENGTH, SLOT_MAX_LENGTH, VISIT_KINDS } from "../src/ticket.js";

loadLocalEnv();

const [publicUrlArg, siteArg = "turek"] = process.argv.slice(2);
const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
const toolSecret = process.env.ELEVENLABS_TOOL_SECRET?.trim();
const apiBase = process.env.ELEVENLABS_API_BASE?.trim() || "https://api.elevenlabs.io";
// Claude Haiku 4.5 since 13 Dec: about 0.5 s per answer and cheaper per minute than Gemini 3.5 Flash in the
// ElevenLabs panel (Gemini 2.5 Flash, the earlier default, was retired on 30 Nov 2026).
const llm = process.env.ELEVENLABS_LLM?.trim() || "claude-haiku-4-5";
// Aleksandra, a native Polish voice from the ElevenLabs library (must be added to the account's voices).
const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "NOWYzprzTwfZQqU76pBX";
// On since 29.12: the TG200 sends the calls through the clinic's Asterisk, which tells the bot whether reception
// can take a call (X-Recepcja, X-Pytanie), takes its SIP REFER (whatever the target) and rings reception.
// ELEVENLABS_TRANSFER=off only for an agent reached without that Asterisk.
const transfer = process.env.ELEVENLABS_TRANSFER?.trim() !== "off";

if (!publicUrlArg?.startsWith("https://") || !apiKey || !toolSecret) {
  console.error(
    "Usage: pnpm --filter reception-api agent:sync https://<tunnel host> [turek|poddebice]\n" +
      "Needs ELEVENLABS_API_KEY and ELEVENLABS_TOOL_SECRET in .env.",
  );
  process.exit(1);
}

const publicUrl = publicUrlArg.replace(/\/+$/, "");
const config = loadConfig();
const location = findLocation(config, siteArg);
if (!location) {
  console.error(`Unknown site "${siteArg}". Use: ${config.locations.map((l) => l.id).join(", ")}`);
  process.exit(1);
}

const statePath = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "data",
  `elevenlabs-${location.id}.json`,
);

interface AgentState {
  agentId?: string;
  hoursToolId?: string;
  availabilityToolId?: string;
  ticketToolId?: string;
  visitsToolId?: string;
  cancelToolId?: string;
}

async function loadState(): Promise<AgentState> {
  try {
    return JSON.parse(await readFile(statePath, "utf8")) as AgentState;
  } catch {
    return {};
  }
}

async function api(method: string, path: string, body: unknown): Promise<Record<string, unknown>> {
  const response = await fetch(`${apiBase}${path}`, {
    method,
    headers: { "xi-api-key": apiKey!, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  if (!response.ok) {
    throw new Error(`${method} ${path} → ${response.status}: ${text.slice(0, 500)}`);
  }
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const headers = { "x-agent-secret": toolSecret };

const hoursTool = {
  type: "webhook",
  name: HOURS_TOOL,
  description:
    "Sprawdza, czy gabinet jest teraz otwarty, kiedy będzie otwarty najbliżej (z uwzględnieniem świąt), oraz podaje godziny, adres i telefon.",
  response_timeout_secs: 10,
  api_schema: {
    url: `${publicUrl}/agent/hours/${location.id}`,
    method: "GET",
    request_headers: headers,
  },
};

const availabilityTool = {
  type: "webhook",
  name: AVAILABILITY_TOOL,
  description:
    "Podaje najbliższe wolne terminy u dentystów albo higienistek w tym gabinecie, prosto z kalendarza kliniki. Każdy termin ma label (dzień i godzina), staff (osoba), start i staffId. Lista staff podaje wszystkich lekarzy, u których można proponować terminy (staffId i imię). Lista specialists podaje lekarzy specjalistów i ich specjalizacje. Recepcja potwierdza termin.",
  response_timeout_secs: 10,
  // The caller heard 3-5 s of silence on turns with a tool call in the 9.12 tests; speak first.
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/availability/${location.id}`,
    method: "GET",
    request_headers: headers,
    query_params_schema: {
      properties: {
        kind: {
          type: "string",
          enum: [...VISIT_KINDS],
          description: "wizyta = zwykła wizyta u dentysty, higienizacja = higienistka (skaling, piaskowanie), specjalistyczna = konsultacja u specjalisty z listy specialists (np. implanty, ortodoncja), nigdy zabieg.",
        },
        part: {
          type: "string",
          enum: ["rano", "poludnie", "popoludnie"],
          description: "Pora dnia, jeśli pacjent ją podał.",
        },
        from: {
          type: "string",
          description: "Najwcześniejszy dzień w formacie RRRR-MM-DD, jeśli pacjent podał dzień.",
        },
        time: {
          type: "string",
          description: "Razem z from: najwcześniejsza godzina tego dnia w formacie GG:MM, jeśli pacjent podał godzinę (np. 13:00).",
        },
        doctor: {
          type: "string",
          description: "staffId lekarza z listy staff w poprzedniej odpowiedzi, jeśli pacjent chce konkretnego lekarza.",
        },
      },
    },
  },
};

const ticketTool = {
  type: "webhook",
  name: TICKET_TOOL,
  description:
    "Przekazuje zgłoszenie recepcji (lista w kalendarzu kliniki). Wybrany wolny termin zostaje wstępnie zarezerwowany do potwierdzenia przez recepcję. Użyj dopiero po zebraniu wszystkich danych i potwierdzeniu numeru telefonu.",
  response_timeout_secs: 20,
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/ticket/${location.id}`,
    method: "POST",
    request_headers: headers,
    request_body_schema: {
      type: "object",
      description: "Dane zgłoszenia. Bez powodu wizyty i bez objawów.",
      required: ["name", "phone", "category", "slot", "urgent"],
      properties: {
        name: { type: "string", description: `Imię i nazwisko pacjenta. Najwyżej ${NAME_MAX_LENGTH} znaków.` },
        phone: {
          type: "string",
          description: "Numer telefonu pacjenta, same cyfry, z +48 jeśli podany.",
        },
        category: {
          type: "string",
          enum: TICKET_CATEGORY_VALUES,
          description: "book = wizyta, callback = prośba o telefon, other = inna sprawa.",
        },
        slot: {
          type: "string",
          description: `Wybrany termin z lekarzem, np. 'wt 27.10 10:30, Anna Nowak', albo preferowany dzień i pora dnia. Najwyżej ${SLOT_MAX_LENGTH} znaków.`,
        },
        urgent: { type: "boolean", description: "Czy sprawa jest pilna." },
        returning: {
          type: "boolean",
          description: "Czy pacjent był już w gabinecie. Pomiń, jeśli nie wiadomo.",
        },
        start: {
          type: "string",
          description: "Pole start wybranego terminu z sprawdz_wolne_terminy, przepisane dokładnie. Pomiń, jeśli nie wybrano terminu.",
        },
        staffId: {
          type: "number",
          description: "Pole staffId wybranego terminu z sprawdz_wolne_terminy. Pomiń, jeśli nie wybrano terminu.",
        },
        kind: {
          type: "string",
          enum: [...VISIT_KINDS],
          description: "Rodzaj wizyty, ten sam co w zapytaniu o wolne terminy.",
        },
      },
    },
  },
};

// The caller's number comes from ElevenLabs (system__caller_id), not from the model, so a caller cannot ask
// about someone else's visits by saying another number.
const callerIdParam = { type: "string", dynamic_variable: "system__caller_id" };

const visitsTool = {
  type: "webhook",
  name: VISITS_TOOL,
  description:
    "Podaje przyszłe wizyty zapisane na numer, z którego dzwoni rozmówca, gdy nazwisko zgadza się z kartą pacjenta: label (dzień i godzina), staff, site, tentative i visitId. Tylko gdy rozmówca sam pyta o swoją wizytę.",
  response_timeout_secs: 10,
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/visits/${location.id}`,
    method: "GET",
    request_headers: headers,
    query_params_schema: {
      properties: {
        phone: callerIdParam,
        name: { type: "string", description: "Imię i nazwisko pacjenta, tak jak podał rozmówca." },
      },
      required: ["phone", "name"],
    },
  },
};

const cancelTool = {
  type: "webhook",
  name: CANCEL_TOOL,
  description:
    "Odwołuje jedną wizytę rozmówcy z listy sprawdz_wizyty_pacjenta. Tylko na wyraźną prośbę rozmówcy i po jego wyraźnym potwierdzeniu. Recepcja dostaje informację, że termin jest wolny, a na numer pacjenta idzie SMS z potwierdzeniem.",
  response_timeout_secs: 15,
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/visits/${location.id}/cancel`,
    method: "POST",
    request_headers: headers,
    request_body_schema: {
      type: "object",
      description: "Wizyta do odwołania.",
      required: ["visitId", "phone", "name"],
      properties: {
        visitId: { type: "number", description: "visitId wizyty z odpowiedzi sprawdz_wizyty_pacjenta, którą rozmówca chce odwołać." },
        phone: callerIdParam,
        name: { type: "string", description: "To samo imię i nazwisko, z którym sprawdzono wizyty." },
        callId: { type: "string", dynamic_variable: "system__conversation_id" },
      },
    },
  },
};

async function upsertTool(id: string | undefined, toolConfig: object): Promise<string> {
  if (id) {
    await api("PATCH", `/v1/convai/tools/${id}`, { tool_config: toolConfig });
    return id;
  }
  const created = await api("POST", "/v1/convai/tools", { tool_config: toolConfig });
  return created.id as string;
}

const state = await loadState();
state.hoursToolId = await upsertTool(state.hoursToolId, hoursTool);
state.ticketToolId = await upsertTool(state.ticketToolId, ticketTool);
state.availabilityToolId = await upsertTool(state.availabilityToolId, availabilityTool);
state.visitsToolId = await upsertTool(state.visitsToolId, visitsTool);
state.cancelToolId = await upsertTool(state.cancelToolId, cancelTool);

const agent = {
  // Live since 12 Dec: no "(test)" in the name (Bartosz renamed it in the panel; a sync must not put it back).
  name: location.name,
  conversation_config: {
    agent: {
      first_message: agentFirstMessage(toVoiceLocation(location), { transfer }),
      language: "pl",
      // Asterisk's X-Recepcja and X-Pytanie on every call; these only fill in for a test call in the panel.
      dynamic_variables: { dynamic_variable_placeholders: transfer ? DYNAMIC_VARIABLE_DEFAULTS : {} },
      prompt: {
        prompt: agentPrompt(config, toVoiceLocation(location), { transfer }),
        llm,
        // Gives the agent today's date (system__time_date in the prompt); without it that is UTC.
        timezone: config.timezone,
        tool_ids: [state.hoursToolId, state.availabilityToolId, state.ticketToolId, state.visitsToolId, state.cancelToolId],
        built_in_tools: {
          transfer_to_number: transfer
            ? {
                type: "system",
                name: TRANSFER_TOOL,
                description: `Przełącza rozmowę do recepcji. Tylko na prośbę rozmówcy i tylko gdy ${RECEPTION_VAR} = "tak".`,
                params: {
                  system_tool_type: "transfer_to_number",
                  transfers: [
                    {
                      transfer_destination: { type: "sip_uri", sip_uri: "sip:recepcja@sip.rtc.elevenlabs.io" },
                      condition: "Rozmówca prosi o rozmowę z człowiekiem albo z recepcją, a recepcja może teraz odebrać.",
                      transfer_type: "sip_refer",
                    },
                  ],
                  enable_client_message: true,
                },
              }
            : null,
        },
      },
    },
    // Phone line through the TG200 gateway (GSM, 8 kHz): wait longer before taking the turn, and do not
    // treat the caller's quieter voice as background speech (a short "tak" was dropped in the 9.12 test).
    // When the turn times out on silence, transcribe that audio again before asking "czy jest Pan tam?"
    // (two answers to yes/no questions came back empty in the 9.12 11:37 test).
    turn: { turn_eagerness: "patient", retranscribe_on_turn_timeout: true },
    vad: { background_voice_detection: false },
    tts: {
      // turbo: better Polish than flash, ~0.1-0.2 s slower.
      model_id: "eleven_turbo_v2_5",
      // The Polish voice says the names right; the dictionary was only needed with an English voice.
      pronunciation_dictionary_locators: [],
      voice_id: voiceId,
      // Aleksandra at 1.0 sounded rushed on the phone (9.12 test); ElevenLabs allows 0.7-1.2.
      speed: 0.9,
    },
  },
  platform_settings: {
    // ElevenLabs keeps nothing: the post-call webhook stores the transcript encrypted on our server
    // (src/transcripts.ts), and ElevenLabs deletes its copy, transcript included, at the next cleanup.
    // Checked 10.12: with retention_days 0 the webhook still delivers the full transcript.
    privacy: { record_voice: false, retention_days: 0, delete_transcript_and_pii: true, delete_audio: true },
  },
};

if (state.agentId) {
  await api("PATCH", `/v1/convai/agents/${state.agentId}`, agent);
} else {
  const created = await api("POST", "/v1/convai/agents/create", agent);
  state.agentId = created.agent_id as string;
}

await mkdir(dirname(statePath), { recursive: true });
await writeFile(statePath, JSON.stringify(state, null, 2));

console.log(`Agent ready: ${agent.name}`);
console.log(`Talk to it: https://elevenlabs.io/app/agents/agents/${state.agentId}`);
console.log(`Tools call: ${publicUrl}/agent/…`);
