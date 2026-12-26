import assert from "node:assert/strict";
import { test } from "node:test";
import { MAX_THUMBNAIL_BYTES as SERVER_LIMIT } from "../../../src/app.js";
import { makeThumbnail, MAX_THUMBNAIL_BYTES, needsThumbnail, storeThumbnail } from "./thumbnails.ts";

test("only big photos get a thumbnail; small ones, GIFs and other files do not", () => {
  assert.equal(needsThumbnail("image/jpeg", 4_700_000), true);
  assert.equal(needsThumbnail("image/png", MAX_THUMBNAIL_BYTES + 1), true);
  assert.equal(needsThumbnail("image/jpeg", MAX_THUMBNAIL_BYTES), false);
  assert.equal(needsThumbnail("image/gif", 4_700_000), false);
  assert.equal(needsThumbnail("application/pdf", 4_700_000), false);
});

test("the card and the server agree on the largest thumbnail", () => {
  assert.equal(MAX_THUMBNAIL_BYTES, SERVER_LIMIT);
});

const photo = new File([new Uint8Array(200_000)], "a.jpg", { type: "image/jpeg" });

test("a photo that cannot be drawn gives no thumbnail instead of an error", async () => {
  assert.equal(await makeThumbnail(photo), null); // no Image or canvas here
});

test("storing a thumbnail never fails the upload and never holds it up", async () => {
  const jpeg = Promise.resolve(new Blob(["x"]));
  const sent: number[] = [];
  await storeThumbnail(1, 7, jpeg, async (_patient, id) => (sent.push(id), { ok: true }));
  await storeThumbnail(1, 8, Promise.resolve(null), async (_patient, id) => (sent.push(id), { ok: true }));
  assert.deepEqual(sent, [7]);
  await storeThumbnail(1, 9, jpeg, async () => Promise.reject(new Error("413")));
  await storeThumbnail(1, 9, Promise.reject(new Error("broken")));
  await storeThumbnail(1, 9, jpeg, () => new Promise(() => {}), 20);
});
