import assert from "node:assert/strict";
import { test } from "node:test";
import type { FeedbackPost } from "./api.ts";
import { checkFeedbackFiles, pastedName, splitPosts } from "./feedback.ts";

test("a pasted screenshot is named after the time it was pasted", () => {
  const at = new Date(2026, 11, 3, 9, 5);
  assert.equal(pastedName("image/png", at), "zrzut-ekranu-2026-12-03-0905.png");
  assert.equal(pastedName("image/jpeg", at, 1), "zrzut-ekranu-2026-12-03-0905-2.jpg");
});

test("open posts are new and in progress; done and rejected are closed", () => {
  const post = (id: number, status: FeedbackPost["status"]) => ({ id, status }) as FeedbackPost;
  const { open, closed } = splitPosts([post(1, "new"), post(2, "done"), post(3, "in_progress"), post(4, "rejected")]);
  assert.deepEqual(open.map((p) => p.id), [1, 3]);
  assert.deepEqual(closed.map((p) => p.id), [2, 4]);
});

test("the form refuses empty files, files over 100 MB and more than ten per post", () => {
  const mb = 1024 * 1024;
  const { ok, errors } = checkFeedbackFiles(8, [
    { name: "a.png", size: 10 },
    { name: "pusty.png", size: 0 },
    { name: "film.mp4", size: 150 * mb },
    { name: "b.png", size: 10 },
    { name: "c.png", size: 10 },
  ]);
  assert.deepEqual(ok, [0, 3]);
  assert.equal(errors.length, 3);
  assert.match(errors[1]!, /film\.mp4: za duży \(150,0 MB, najwyżej 100 MB\)/);
  assert.match(errors[2]!, /c\.png: najwyżej 10 plików/);
});
