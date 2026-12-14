// Records the prompts the clinic's Asterisk plays (phone/asterisk/sounds/*.ulaw) in the bot's voice.
//   pnpm --filter reception-api phone:prompts
// Needs ELEVENLABS_API_KEY in .env (optional ELEVENLABS_VOICE_ID, ELEVENLABS_API_BASE). Commit the files.
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadLocalEnv } from "../src/env.js";

loadLocalEnv();

// One set per site, named <prompt>-<site>.ulaw; the dialplan picks the caller's site. Keep retention periods out
// of the texts: the details are on the RODO page.
export const SITES: Record<string, string> = { turek: "Turek", poddebice: "Poddębice" };

export function prompts(place: string): Record<string, string> {
  const notice = `Tu DentaPlus ${place}. Rozmowa będzie zapisywana, szczegóły na dentaplus kropka pl ukośnik rodo.`;
  return {
    zapis: `${notice} Łączę z recepcją.`,
    "zapis-wychodzace": notice,
    oddzwonimy: `Tu DentaPlus ${place}. W tej chwili nie możemy odebrać. Mamy Pana lub Pani numer i oddzwonimy najszybciej, jak to możliwe. Do usłyszenia.`,
    "zadzwon-pozniej": `Tu DentaPlus ${place}. W tej chwili nie możemy odebrać, a numer jest zastrzeżony, więc nie oddzwonimy. Prosimy zadzwonić ponownie później. Do usłyszenia.`,
  };
}

// A GSM call's audio path opens a moment after it is answered: without a lead-in the first words are lost.
const LEAD_IN = Buffer.alloc(8000, 0xff); // 1 s of u-law silence

const apiKey = process.env.ELEVENLABS_API_KEY?.trim();
const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim() || "NOWYzprzTwfZQqU76pBX";
const base = process.env.ELEVENLABS_API_BASE?.trim() || "https://api.elevenlabs.io";
const out = join(dirname(fileURLToPath(import.meta.url)), "..", "phone", "asterisk", "sounds");

if (!apiKey) {
  console.error("Needs ELEVENLABS_API_KEY in apps/reception-api/.env.");
  process.exit(1);
}
await mkdir(out, { recursive: true });
for (const [site, place] of Object.entries(SITES)) {
  for (const [prompt, text] of Object.entries(prompts(place))) {
    const name = `${prompt}-${site}`;
    // ulaw_8000 is what the GSM line carries; Asterisk plays .ulaw files without converting.
    const response = await fetch(`${base}/v1/text-to-speech/${voiceId}?output_format=ulaw_8000`, {
      method: "POST",
      headers: { "xi-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({ text, model_id: "eleven_multilingual_v2", language_code: "pl" }),
    });
    if (!response.ok) {
      console.error(`${name}: ElevenLabs answered ${response.status} ${await response.text()}`);
      process.exit(1);
    }
    const audio = Buffer.concat([LEAD_IN, Buffer.from(await response.arrayBuffer())]);
    await writeFile(join(out, `${name}.ulaw`), audio);
    console.log(`${name}.ulaw ${(audio.length / 8000).toFixed(1)} s`);
  }
}
