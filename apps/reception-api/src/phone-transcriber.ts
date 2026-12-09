// Transcribes reception calls that Asterisk (phone/) recorded on tmpfs and deletes the audio.
//
// Asterisk (recording-done.sh) leaves per call in RECORDINGS_DIR/done:
//   <id>-in.wav   what the caller said
//   <id>-out.wav  what reception said
//   <id>.json     {"callId", "startedAt", "endedAt"} (epoch seconds), written last
// Each side goes to whisper.cpp's server (Polish, large-v3-turbo, CPU) on its own, the turns are merged by
// time and POSTed to reception-api /phone/transcripts, which encrypts them for 32 days. The audio is deleted
// as soon as the text exists (anything left over after an hour too); while reception-api cannot be reached
// the text waits in memory only.
//
//   tsx src/phone-transcriber.ts            watch the folder (the phone compose service)
//   tsx src/phone-transcriber.ts FILE.wav   print the text of one file (test calls)
import { readdir, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";

const RECORDINGS = process.env.RECORDINGS_DIR ?? "/recordings";
const DONE = join(RECORDINGS, "done");
const API = process.env.PHONE_API ?? "http://127.0.0.1:8788";
const WHISPER = process.env.WHISPER_URL ?? "http://127.0.0.1:8789";
const KEY = process.env.PHONE_API_KEY ?? "";
const MAX_AGE_MS = 60 * 60 * 1000;
const RETRY_MS = 60 * 1000;
// Words the clinic's callers use that Whisper tends to get wrong.
const PROMPT =
  "Gabinet stomatologiczny DentaPlus w Turku. Wizyta, higienizacja, skaling, piaskowanie, ząb, plomba, leczenie kanałowe, recepcja.";

export interface Segment {
  at: number;
  text: string;
}

export interface Turn {
  role: "caller" | "reception";
  text: string;
  at: number;
}

/** Segments from whisper-server's verbose_json (or plain json: one segment at 0). */
export function parseWhisper(body: unknown): Segment[] {
  const data = (body ?? {}) as { segments?: { start?: number; text?: string }[]; text?: string };
  const list = Array.isArray(data.segments)
    ? data.segments.map((s) => ({ at: Number(s.start) || 0, text: String(s.text ?? "") }))
    : [{ at: 0, text: String(data.text ?? "") }];
  return list.map((s) => ({ at: s.at, text: s.text.replace(/\s+/g, " ").trim() })).filter((s) => s.text && !isNoise(s.text));
}

// Whisper's usual output on silence or noise, not speech.
function isNoise(text: string): boolean {
  return /^\[.*\]$|^\(.*\)$/.test(text) || /^(dziękuję( za uwagę)?|napisy .*)\.?$/i.test(text);
}

export function mergeTurns(caller: Segment[], reception: Segment[]): Turn[] {
  return [
    ...caller.map((s) => ({ role: "caller" as const, text: s.text, at: Math.round(s.at * 100) / 100 })),
    ...reception.map((s) => ({ role: "reception" as const, text: s.text, at: Math.round(s.at * 100) / 100 })),
  ].sort((a, b) => a.at - b.at);
}

/** Seconds of audio in a PCM WAV, from its header (0 when it is not one). */
export function wavSeconds(wav: Buffer): number {
  if (wav.length < 44 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") {
    return 0;
  }
  let offset = 12;
  let byteRate = 0;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    if (id === "fmt ") {
      byteRate = wav.readUInt32LE(offset + 16);
    } else if (id === "data") {
      return byteRate ? Math.min(size, wav.length - offset - 8) / byteRate : 0;
    }
    offset += 8 + size + (size % 2);
  }
  return 0;
}

async function readIfExists(path: string): Promise<Buffer | null> {
  try {
    return await readFile(path);
  } catch {
    return null;
  }
}

export async function transcribe(wav: Buffer | null): Promise<Segment[]> {
  if (!wav || wavSeconds(wav) < 0.5) {
    return [];
  }
  const form = new FormData();
  form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
  form.append("response_format", "verbose_json");
  form.append("language", "pl");
  form.append("temperature", "0.0");
  form.append("prompt", PROMPT);
  const response = await fetch(`${WHISPER}/inference`, { method: "POST", body: form });
  if (!response.ok) {
    throw new Error(`whisper ${response.status}`);
  }
  return parseWhisper(await response.json());
}

const pending = new Map<string, { nextTry: number; body: Record<string, unknown> }>();

function filesOf(callId: string) {
  return {
    incoming: join(DONE, `${callId}-in.wav`),
    outgoing: join(DONE, `${callId}-out.wav`),
    meta: join(DONE, `${callId}.json`),
  };
}

async function remove(callId: string) {
  const files = filesOf(callId);
  await Promise.all(Object.values(files).map((path) => rm(path, { force: true })));
  pending.delete(callId);
}

async function deliver(callId: string, body: Record<string, unknown>) {
  let status = 503;
  try {
    const response = await fetch(`${API}/phone/transcripts`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-phone-key": KEY },
      body: JSON.stringify(body),
    });
    status = response.status;
  } catch {
    // reception-api down: retry below
  }
  if (status < 500) {
    if (status >= 400) {
      console.log(`${callId}: reception-api refused the transcript (${status})`);
    }
    await remove(callId);
  } else {
    console.log(`${callId}: reception-api answered ${status}, retry in a minute`);
    pending.set(callId, { nextTry: Date.now() + RETRY_MS, body });
  }
}

async function handle(callId: string) {
  const waiting = pending.get(callId);
  if (waiting) {
    if (Date.now() >= waiting.nextTry) {
      await deliver(callId, waiting.body);
    }
    return;
  }
  const files = filesOf(callId);
  const meta = JSON.parse(await readFile(files.meta, "utf8")) as { endedAt: number };
  const incoming = await readIfExists(files.incoming);
  const outgoing = await readIfExists(files.outgoing);
  const length = Math.max(incoming ? wavSeconds(incoming) : 0, outgoing ? wavSeconds(outgoing) : 0);
  if (length < 1) {
    await remove(callId); // nobody answered: nothing was recorded
    return;
  }
  const turns = mergeTurns(await transcribe(incoming), await transcribe(outgoing));
  // The audio goes as soon as the text exists.
  await Promise.all([rm(files.incoming, { force: true }), rm(files.outgoing, { force: true })]);
  const ended = Number(meta.endedAt) * 1000;
  await deliver(callId, {
    callId,
    startedAt: new Date(ended - length * 1000).toISOString(),
    endedAt: new Date(ended).toISOString(),
    messages: turns,
  });
}

async function sweep() {
  for (const name of await readdir(DONE)) {
    const path = join(DONE, name);
    const info = await stat(path).catch(() => null);
    if (info && Date.now() - info.mtimeMs > MAX_AGE_MS) {
      await rm(path, { force: true });
      pending.delete(name.replace(/(-in\.wav|-out\.wav|\.json)$/, ""));
      console.log(`${name}: older than an hour, deleted`);
    }
  }
}

async function watch() {
  if (!KEY) {
    throw new Error("PHONE_API_KEY is missing");
  }
  console.log(`Watching ${DONE}, whisper at ${WHISPER}`);
  for (;;) {
    try {
      const names = (await readdir(DONE)).filter((name) => name.endsWith(".json")).sort();
      for (const name of names) {
        const callId = name.slice(0, -".json".length);
        try {
          await handle(callId);
        } catch (error) {
          console.log(`${callId}: ${(error as Error).message}`);
        }
      }
      await sweep();
    } catch (error) {
      console.log(`${DONE}: ${(error as Error).message}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 3000));
  }
}

if (process.argv[1]?.endsWith("phone-transcriber.ts")) {
  const file = process.argv[2];
  if (file) {
    for (const segment of await transcribe(await readFile(file))) {
      console.log(segment.text);
    }
  } else {
    await watch();
  }
}
