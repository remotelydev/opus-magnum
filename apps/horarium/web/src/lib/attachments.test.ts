import assert from "node:assert/strict";
import { test } from "node:test";
import { filesLabel, formatSize, rejectedFiles } from "./attachments.ts";

test("the card refuses files that are too big or empty before sending", () => {
  assert.deepEqual(
    rejectedFiles([
      { name: "ok.pdf", size: 1000 },
      { name: "duzy.mp4", size: 21 * 1024 * 1024 },
      { name: "pusty.txt", size: 0 },
    ]),
    ["duzy.mp4: za duży (21,0 MB, najwyżej 20 MB)", "pusty.txt: pusty plik"],
  );
});

test("sizes read in kB and MB", () => {
  assert.equal(formatSize(512), "512 B");
  assert.equal(formatSize(2048), "2 kB");
  assert.equal(formatSize(20 * 1024 * 1024), "20,0 MB");
});

test("counts files in Polish", () => {
  assert.deepEqual([1, 3, 5, 12, 22, 25].map(filesLabel), ["1 plik", "3 pliki", "5 plików", "12 plików", "22 pliki", "25 plików"]);
});
