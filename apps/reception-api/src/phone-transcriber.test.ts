import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mergeTurns, parseWhisper, wavSeconds } from "./phone-transcriber.js";

function wav(seconds: number, rate = 8000): Buffer {
  const data = Buffer.alloc(Math.round(seconds * rate * 2));
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + data.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(rate, 24);
  header.writeUInt32LE(rate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36, "ascii");
  header.writeUInt32LE(data.length, 40);
  return Buffer.concat([header, data]);
}

describe("phone transcriber", () => {
  it("reads the length of a WAV", () => {
    assert.equal(wavSeconds(wav(2.5)), 2.5);
    assert.equal(wavSeconds(Buffer.from("not a wav")), 0);
  });

  it("takes whisper segments and drops the usual noise", () => {
    const segments = parseWhisper({
      segments: [
        { start: 0.4, text: " Dzień dobry,  chciałbym się umówić. " },
        { start: 3, text: "[MUZYKA]" },
        { start: 5, text: "Dziękuję za uwagę." },
      ],
    });
    assert.deepEqual(segments, [{ at: 0.4, text: "Dzień dobry, chciałbym się umówić." }]);
    assert.deepEqual(parseWhisper({ text: "Tak." }), [{ at: 0, text: "Tak." }]);
  });

  it("merges both sides in time order", () => {
    const turns = mergeTurns([{ at: 2.1, text: "Chciałbym przełożyć wizytę." }], [{ at: 0.5, text: "DentaPlus, słucham." }]);
    assert.deepEqual(turns.map((t) => t.role), ["reception", "caller"]);
  });
});
