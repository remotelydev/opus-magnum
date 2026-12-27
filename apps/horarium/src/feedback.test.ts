import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { feedbackUpload, MAX_FEEDBACK_FILES, parseRange, VIDEO_SLICE_BYTES } from "./feedback.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";
import { quiet } from "./test-wait.js";

describe("feedback files", () => {
  test("recordings from Windows, a Mac and Chrome play in the page; screenshots show as pictures", () => {
    assert.equal(feedbackUpload({ name: "Nagranie ekranu 2026-12-13.mp4", type: "video/mp4" }).kind, "video");
    assert.equal(feedbackUpload({ name: "a.mov", type: "video/quicktime" }).kind, "video");
    assert.equal(feedbackUpload({ name: "a.webm", type: "video/webm" }).kind, "video");
    assert.equal(feedbackUpload({ name: "zrzut.png", type: "image/png" }).kind, "photo");
    assert.equal(feedbackUpload({ name: "a.avi", type: "video/x-msvideo" }).kind, "file");
    assert.equal(feedbackUpload({ name: "C:\\Users\\recepcja\\Videos\\x.mp4", type: "video/mp4" }).name, "x.mp4");
  });

  test("range requests: start, end, suffix, open-ended, past the end", () => {
    assert.deepEqual(parseRange("bytes=0-", 100), { start: 0, end: 99 });
    assert.deepEqual(parseRange("bytes=0-1", 100), { start: 0, end: 1 });
    assert.deepEqual(parseRange("bytes=90-200", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=-10", 100), { start: 90, end: 99 });
    assert.deepEqual(parseRange("bytes=-500", 100), { start: 0, end: 99 });
    assert.equal(parseRange("bytes=100-", 100), "unsatisfiable");
    assert.equal(parseRange(undefined, 100), null);
    assert.equal(parseRange("bytes=5-1", 100), null);
    assert.equal(parseRange("bytes=0-1,5-6", 100), null);
  });
});

describe("Pomysły i uwagi", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    for (const [login, role] of [["recepcja", "reception"], ["lekarz", "doctor"], ["admin", "admin"]] as const) {
      await createUser(db, { login, name: login, role, password: "correct-horse-battery" });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  const call = (who: string, method: "GET" | "POST" | "DELETE", url: string, payload?: object) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${tokens[who]}` }, payload });
  const upload = (who: string, postId: number, body: Buffer, name: string, type: string) =>
    app.inject({
      method: "POST",
      url: `/api/feedback/${postId}/attachments?name=${encodeURIComponent(name)}&type=${encodeURIComponent(type)}`,
      headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/octet-stream" },
      payload: body,
    });
  const list = async (who = "lekarz") => (await call(who, "GET", "/api/feedback")).json();

  test("anyone writes a post with a screenshot and a recording bigger than a card file; everyone reads it", async () => {
    const res = await call("recepcja", "POST", "/api/feedback", { kind: "problem", body: "  Kalendarz nie przewija się na tablecie.  " });
    assert.equal(res.statusCode, 201, res.body);
    const { id } = res.json();

    const png = Buffer.from("89504e470d0a1a0a", "hex");
    assert.equal((await upload("recepcja", id, png, "zrzut-ekranu.png", "image/png")).statusCode, 201);
    // 30 MB: over the patient card's 20 MB, under the posts' 100 MB.
    const video = Buffer.alloc(30 * 1024 * 1024, 7);
    const up = await upload("recepcja", id, video, "Nagranie ekranu.mp4", "video/mp4");
    assert.equal(up.statusCode, 201, up.body);

    // Someone else cannot add files to it.
    assert.equal((await upload("lekarz", id, png, "x.png", "image/png")).statusCode, 403);

    const [post] = await list();
    assert.equal(post.body, "Kalendarz nie przewija się na tablecie.");
    assert.equal(post.kind, "problem");
    assert.equal(post.status, "new");
    assert.equal(post.authorName, "recepcja");
    assert.deepEqual(
      post.attachments.map((a: { kind: string; name: string; size: number }) => [a.kind, a.name, a.size]),
      [
        ["photo", "zrzut-ekranu.png", png.length],
        ["video", "Nagranie ekranu.mp4", video.length],
      ],
    );

    // The recording is sent in parts as the player asks for them.
    const videoId = post.attachments[1].id;
    const part = await app.inject({
      method: "GET",
      url: `/api/feedback/${id}/attachments/${videoId}`,
      headers: { authorization: `Bearer ${tokens.lekarz}`, range: "bytes=0-1" },
    });
    assert.equal(part.statusCode, 206);
    assert.equal(part.headers["content-range"], `bytes 0-1/${video.length}`);
    assert.equal(part.rawPayload.length, 2);
    assert.equal(part.headers["content-type"], "video/mp4");
    assert.match(String(part.headers["content-disposition"]), /^inline/);
    const whole = await call("lekarz", "GET", `/api/feedback/${id}/attachments/${post.attachments[0].id}`);
    assert.equal(whole.statusCode, 200);
    assert.deepEqual(whole.rawPayload, png);
    const past = await app.inject({
      method: "GET",
      url: `/api/feedback/${id}/attachments/${videoId}`,
      headers: { authorization: `Bearer ${tokens.lekarz}`, range: `bytes=${video.length}-` },
    });
    assert.equal(past.statusCode, 416);
  });

  test("a recording is read in slices, yet every answer covers exactly the range asked for", async (t) => {
    const { id } = (await call("recepcja", "POST", "/api/feedback", { body: "Nagranie w częściach" })).json();
    const bytes = randomBytes(20 * VIDEO_SLICE_BYTES + 1000);
    const size = bytes.length;
    const video = (await upload("recepcja", id, bytes, "a.mp4", "video/mp4")).json().id;
    const pdf = (await upload("recepcja", id, bytes, "a.pdf", "application/pdf")).json().id;
    const url = (file: number) => `/api/feedback/${id}/attachments/${file}`;
    const headers = { authorization: `Bearer ${tokens.lekarz}` };
    const get = (path: string, range?: string, method: "GET" | "HEAD" = "GET") =>
      app.inject({ method, url: path, headers: { ...headers, ...(range && { range }) } });
    const real = db.query.bind(db) as (...args: unknown[]) => unknown;
    const query = t.mock.method(db, "query");
    // The lengths read from the file's bytes since the last call.
    const reads = () => {
      const lengths = query.mock.calls
        .filter((c) => String(c.arguments[0]).includes("substring(data"))
        .map((c) => (c.arguments as unknown as [string, number[]])[1][2]);
      query.mock.resetCalls();
      return lengths;
    };

    for (const [range, start, end] of [
      ["bytes=0-", 0, size - 1],
      ["bytes=0-1", 0, 1],
      [`bytes=0-${size - 1}`, 0, size - 1],
      [`bytes=${VIDEO_SLICE_BYTES - 1}-${2 * VIDEO_SLICE_BYTES}`, VIDEO_SLICE_BYTES - 1, 2 * VIDEO_SLICE_BYTES],
      [`bytes=${size - 7}-`, size - 7, size - 1],
      ["bytes=-500", size - 500, size - 1],
      [`bytes=-${size * 2}`, 0, size - 1],
    ] as const) {
      const res = await get(url(video), range);
      assert.equal(res.statusCode, 206, range);
      assert.equal(res.headers["content-range"], `bytes ${start}-${end}/${size}`);
      assert.equal(res.headers["content-length"], String(end - start + 1));
      assert.ok(res.rawPayload.equals(bytes.subarray(start, end + 1)), range);
      assert.ok(reads().every((n) => n <= VIDEO_SLICE_BYTES));
    }
    for (const path of [url(video), `${url(video)}?download=1`]) {
      const whole = await get(path);
      assert.equal(whole.statusCode, 200);
      assert.equal(whole.headers["content-length"], String(size));
      assert.ok(whole.rawPayload.equals(bytes));
      assert.equal(reads().length, 21);
    }
    // Other files go out as before: in one piece.
    assert.ok((await get(url(pdf), "bytes=0-")).rawPayload.equals(bytes));
    assert.deepEqual(reads(), [size]);

    // The database fails before anything was sent: an ordinary error, not a broken recording.
    let good = 0;
    query.mock.mockImplementation(((sql: string, params: unknown[]) =>
      sql.includes("substring(data") && good-- <= 0 ? Promise.reject(new Error("db gone")) : real(sql, params)) as never);
    const failed = await get(url(video), "bytes=0-");
    assert.equal(failed.statusCode, 500);
    assert.equal(failed.headers["content-length"], String(failed.rawPayload.length));

    // It fails halfway: the connection breaks, so nobody takes the beginning for the whole file.
    const base = await app.listen({ port: 0, host: "127.0.0.1" });
    good = 2;
    await assert.rejects(async () => (await fetch(base + url(video), { headers })).arrayBuffer());

    // A player that leaves after the first bytes stops the reading.
    good = Infinity;
    reads();
    const leave = new AbortController();
    const res = await fetch(base + url(video), { headers, signal: leave.signal });
    await res.body!.getReader().read();
    leave.abort();
    await quiet(200);
    assert.ok(reads().length < 21);

    const head = await get(url(video), undefined, "HEAD");
    assert.equal(head.statusCode, 200);
    assert.equal(head.headers["content-length"], String(size));
    assert.equal(head.rawPayload.length, 0);
    assert.equal((await call("admin", "DELETE", `/api/feedback/${id}`)).statusCode, 200);
  });

  test("the admin answers: rejecting needs a reason; only the admin answers; the count shows unanswered posts", async () => {
    const { id } = (await call("lekarz", "POST", "/api/feedback", { body: "Ciemny motyw na wydruku" })).json();
    assert.equal((await call("admin", "GET", "/api/feedback/count")).json().new, 2);

    assert.equal((await call("recepcja", "POST", `/api/feedback/${id}/status`, { status: "done" })).statusCode, 403);
    const noReason = await call("admin", "POST", `/api/feedback/${id}/status`, { status: "rejected", answer: "  " });
    assert.equal(noReason.statusCode, 400);
    assert.equal(noReason.json().fields.answer, "Podaj powód.");

    assert.equal(
      (await call("admin", "POST", `/api/feedback/${id}/status`, { status: "rejected", answer: "Wydruk zawsze jest jasny, żeby oszczędzać toner." })).statusCode,
      200,
    );
    const post = (await list()).find((p: { id: number }) => p.id === id);
    assert.equal(post.status, "rejected");
    assert.equal(post.answer, "Wydruk zawsze jest jasny, żeby oszczędzać toner.");
    assert.equal(post.answeredByName, "admin");
    assert.equal((await call("admin", "GET", "/api/feedback/count")).json().new, 1);

    // The author cannot delete it once answered; the admin can.
    assert.equal((await call("lekarz", "DELETE", `/api/feedback/${id}`)).statusCode, 403);

    // Back to "Nowe": the answer goes away.
    await call("admin", "POST", `/api/feedback/${id}/status`, { status: "new" });
    const reopened = (await list()).find((p: { id: number }) => p.id === id);
    assert.equal(reopened.answer, null);
    assert.equal((await call("recepcja", "DELETE", `/api/feedback/${id}`)).statusCode, 403);
    assert.equal((await call("lekarz", "DELETE", `/api/feedback/${id}`)).statusCode, 200);
    assert.equal((await list()).some((p: { id: number }) => p.id === id), false);
  });

  test("the menu's NEW shows until the login opens the page, per login", async () => {
    assert.equal((await call("lekarz", "GET", "/api/feedback/count")).json().seen, false);
    assert.equal((await call("lekarz", "POST", "/api/feedback/seen")).statusCode, 200);
    assert.equal((await call("lekarz", "GET", "/api/feedback/count")).json().seen, true);
    assert.equal((await call("recepcja", "GET", "/api/feedback/count")).json().seen, false);
  });

  test("an empty post and an eleventh file are refused", async () => {
    assert.equal((await call("recepcja", "POST", "/api/feedback", { body: "   " })).statusCode, 400);
    const { id } = (await call("recepcja", "POST", "/api/feedback", { body: "Dużo zrzutów" })).json();
    for (let i = 0; i < MAX_FEEDBACK_FILES; i++) {
      assert.equal((await upload("recepcja", id, Buffer.from([i + 1]), `z${i}.png`, "image/png")).statusCode, 201);
    }
    assert.equal((await upload("recepcja", id, Buffer.from([1]), "z.png", "image/png")).statusCode, 400);
  });

  test("comments: the admin asks, the author answers; new replies count for those taking part until they open the page", async () => {
    const { id } = (await call("recepcja", "POST", "/api/feedback", { body: "Numer telefonu przy umawianiu" })).json();
    for (const who of ["recepcja", "lekarz", "admin"]) await call(who, "POST", "/api/feedback/seen");
    const count = async (who: string) => (await call(who, "GET", "/api/feedback/count")).json().replies;

    assert.equal((await call("admin", "POST", `/api/feedback/${id}/comments`, { body: "   " })).statusCode, 400);
    assert.equal((await call("admin", "POST", "/api/feedback/999999/comments", { body: "?" })).statusCode, 404);
    const ask = await call("admin", "POST", `/api/feedback/${id}/comments`, { body: "  W którym oknie: nowa wizyta czy przesunięcie?  " });
    assert.equal(ask.statusCode, 201, ask.body);

    // The author has a reply waiting; someone who never touched the post does not; the admin wrote it himself.
    assert.equal(await count("recepcja"), 1);
    assert.equal(await count("lekarz"), 0);
    assert.equal(await count("admin"), 0);
    const seenByAuthor = (await list("recepcja")).find((p: { id: number }) => p.id === id);
    assert.deepEqual(
      seenByAuthor.comments.map((c: { body: string; authorName: string; authorIsAdmin: boolean; unread: boolean }) => [
        c.body,
        c.authorName,
        c.authorIsAdmin,
        c.unread,
      ]),
      [["W którym oknie: nowa wizyta czy przesunięcie?", "admin", true, true]],
    );
    await call("recepcja", "POST", "/api/feedback/seen");
    assert.equal(await count("recepcja"), 0);
    assert.equal((await list("recepcja")).find((p: { id: number }) => p.id === id).comments[0].unread, false);

    // The answer is new for the admin, who follows every post; the doctor joins in and then follows it too.
    const answer = (await call("recepcja", "POST", `/api/feedback/${id}/comments`, { body: "Nowa wizyta." })).json();
    assert.equal(await count("admin"), 1);
    await call("lekarz", "POST", `/api/feedback/${id}/comments`, { body: "U mnie też by się przydało." });
    assert.equal(await count("admin"), 2);
    assert.equal(await count("recepcja"), 1);
    await call("admin", "POST", `/api/feedback/${id}/comments`, { body: "Dzięki, zrobię." });
    // Everything the others wrote since he last opened the page, the question before he joined included.
    assert.equal(await count("lekarz"), 3);

    // Only its author or an admin deletes a comment; deleting the post takes its comments along.
    assert.equal((await call("lekarz", "DELETE", `/api/feedback/${id}/comments/${answer.id}`)).statusCode, 403);
    assert.equal((await call("recepcja", "DELETE", `/api/feedback/${id}/comments/${answer.id}`)).statusCode, 200);
    assert.equal((await list()).find((p: { id: number }) => p.id === id).comments.length, 3);
    assert.equal((await call("admin", "DELETE", `/api/feedback/${id}`)).statusCode, 200);
    assert.equal((await db.query("SELECT 1 FROM feedback_comments")).rowCount, 0);
  });
});
