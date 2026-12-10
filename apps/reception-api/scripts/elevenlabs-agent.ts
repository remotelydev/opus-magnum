import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  agentFirstMessage,
  agentPrompt,
  AVAILABILITY_TOOL,
  CANCEL_TOOL,
  HOURS_TOOL,
  TICKET_CATEGORY_VALUES,
  TICKET_TOOL,
  TRANSFER_TOOL,
  VISITS_TOOL,
} from "../src/agent.js";
import { findLocation, loadConfig } from "../src/config.js";
import { toVoiceLocation } from "../src/script.js";
import { loadLocalEnv } from "../src/env.js";
import { NAME_MAX_LENGTH, SLOT_MAX_LENGTH } from "../src/ticket.js";

loadLocalEnv();

const [publicUrlArg, siteArg = "turek"] = process.argv.slice(2);
const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
const toolSecret = process.env.ELEVENLABS_TOOL_SECRET?.trim();
const apiBase = process.env.ELEVENLABS_API_BASE?.trim() || "https://api.elevenlabs.io";
const llm = process.env.ELEVENLABS_LLM?.trim() || "gemini-2.5-flash";
// Aleksandra, a native Polish voice from the ElevenLabs library (must be added to the account's voices).
const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "NOWYzprzTwfZQqU76pBX";
// Turn on only once TG200 sends the calls through the clinic's Asterisk: it takes the bot's SIP REFER
// (whatever the target) and rings reception in opening hours. A REFER straight to TG200 would drop the call.
const transfer = process.env.ELEVENLABS_TRANSFER?.trim() === "on";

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
  pronunciationDictionaryId?: string;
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
    "Podaje najbliższe wolne terminy u dentystów albo higienistek w tym gabinecie, prosto z kalendarza kliniki. Każdy termin ma label (dzień i godzina), staff (osoba), start i staffId. Lista staff podaje wszystkich lekarzy, u których można proponować terminy (staffId i imię). Recepcja potwierdza termin.",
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
          enum: ["wizyta", "higienizacja"],
          description: "wizyta = dentysta, higienizacja = higienistka (skaling, piaskowanie).",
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
          enum: ["wizyta", "higienizacja"],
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
    "Podaje nadchodzące wizyty zapisane na numer, z którego dzwoni rozmówca: label (dzień i godzina), staff, site, patient (imię, gdy kilka osób ma ten numer), tentative i visitId. Tylko gdy rozmówca sam pyta o swoją wizytę.",
  response_timeout_secs: 10,
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/visits/${location.id}`,
    method: "GET",
    request_headers: headers,
    query_params_schema: {
      properties: { phone: callerIdParam },
      required: ["phone"],
    },
  },
};

const cancelTool = {
  type: "webhook",
  name: CANCEL_TOOL,
  description:
    "Odwołuje jedną wizytę rozmówcy z listy sprawdz_wizyty_pacjenta. Tylko na wyraźną prośbę rozmówcy i po jego wyraźnym potwierdzeniu. Recepcja dostaje informację, że termin jest wolny.",
  response_timeout_secs: 15,
  pre_tool_speech: "force",
  api_schema: {
    url: `${publicUrl}/agent/visits/${location.id}/cancel`,
    method: "POST",
    request_headers: headers,
    request_body_schema: {
      type: "object",
      description: "Wizyta do odwołania.",
      required: ["visitId", "phone"],
      properties: {
        visitId: { type: "number", description: "visitId wizyty z odpowiedzi sprawdz_wizyty_pacjenta, którą rozmówca chce odwołać." },
        phone: callerIdParam,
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

// How the voice says the doctors' and staff names. word_boundaries is off so the Polish forms
// ("Trumpusa", "Matusiakiem") keep their ending after the alias.
const pronunciationRules = [
  { string_to_replace: "Trumpus", type: "alias", alias: "Trum-pus", word_boundaries: false },
  { string_to_replace: "Trzos", type: "alias", alias: "Tszos", word_boundaries: false },
  { string_to_replace: "Matusiak", type: "alias", alias: "Matuśak", word_boundaries: false },
];

async function upsertPronunciation(id: string | undefined): Promise<{ id: string; versionId: string }> {
  if (id) {
    const set = await api("POST", `/v1/pronunciation-dictionaries/${id}/set-rules`, { rules: pronunciationRules });
    return { id, versionId: set.version_id as string };
  }
  const created = await api("POST", "/v1/pronunciation-dictionaries/add-from-rules", {
    name: `${location!.name} nazwiska`,
    rules: pronunciationRules,
  });
  return { id: created.id as string, versionId: created.version_id as string };
}

const pronunciation = await upsertPronunciation(state.pronunciationDictionaryId);
state.pronunciationDictionaryId = pronunciation.id;

const agent = {
  name: `${location.name} (test)`,
  conversation_config: {
    agent: {
      first_message: agentFirstMessage(toVoiceLocation(location)),
      language: "pl",
      prompt: {
        prompt: agentPrompt(config, toVoiceLocation(location), { transfer }),
        llm,
        tool_ids: [state.hoursToolId, state.availabilityToolId, state.ticketToolId, state.visitsToolId, state.cancelToolId],
        built_in_tools: {
          transfer_to_number: transfer
            ? {
                type: "system",
                name: TRANSFER_TOOL,
                description: "Przełącza rozmowę do recepcji. Tylko na prośbę rozmówcy i tylko gdy gabinet jest otwarty.",
                params: {
                  system_tool_type: "transfer_to_number",
                  transfers: [
                    {
                      transfer_destination: { type: "sip_uri", sip_uri: "sip:recepcja@sip.rtc.elevenlabs.io" },
                      condition: "Rozmówca prosi o rozmowę z człowiekiem albo z recepcją, a gabinet jest teraz otwarty.",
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
      pronunciation_dictionary_locators: [
        { pronunciation_dictionary_id: pronunciation.id, version_id: pronunciation.versionId },
      ],
      voice_id: voiceId,
      // Aleksandra at 1.0 sounded rushed on the phone (9.12 test); ElevenLabs allows 0.7-1.2.
      speed: 0.9,
    },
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
