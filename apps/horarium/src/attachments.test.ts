import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { attachmentUpload, buildApp, MAX_ATTACHMENT_MB, MAX_THUMBNAIL_BYTES } from "./app.js";
import { createUser } from "./auth.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

describe("attachmentUpload", () => {
  test("keeps the base name, a sane type, and tells photos from files", () => {
    assert.deepEqual(attachmentUpload({ name: "C:\\skany\\RTG 1.jpg", type: "image/JPEG", description: "  pantomogram " }), {
      name: "RTG 1.jpg",
      contentType: "image/jpeg",
      kind: "photo",
      description: "pantomogram",
    });
    const pdf = attachmentUpload({ name: "zgoda.pdf", type: "application/pdf" });
    assert.equal(pdf.kind, "file");
    assert.equal(pdf.description, null);
    // SVG can carry scripts: a file, never shown as a photo.
    assert.equal(attachmentUpload({ name: "a.svg", type: "image/svg+xml" }).kind, "file");
    assert.equal(attachmentUpload({ name: "x", type: "text/html; charset=utf-8" }).contentType, "application/octet-stream");
    assert.equal(attachmentUpload({ name: "../\u0007" }).name, "plik");
  });
});

describe("files added to the patient card", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;
  const tokens: Record<string, string> = {};
  let patientId: number;

  before(async () => {
    db = await freshDb();
    app = buildApp(db, { twoFactor: false });
    for (const [login, role] of [["recepcja", "reception"], ["recepcja2", "reception"], ["admin", "admin"], ["lekarz", "doctor"]] as const) {
      await createUser(db, { login, name: login, role, password: "correct-horse-battery" });
      tokens[login] = (
        await app.inject({ method: "POST", url: "/api/auth/login", payload: { login, password: "correct-horse-battery" } })
      ).json().token;
    }
    patientId = (await db.query("INSERT INTO patients (first_name, last_name) VALUES ('Ewa', 'Próbna') RETURNING id")).rows[0].id;
  });
  after(async () => {
    await app.close();
    await db.end();
  });

  const upload = (who: string, body: Buffer, query: string, id = patientId) =>
    app.inject({
      method: "POST",
      url: `/api/patients/${id}/attachments?${query}`,
      headers: { authorization: `Bearer ${tokens[who]}`, "content-type": "application/octet-stream" },
      payload: body,
    });
  const card = async (who = "recepcja") =>
    (await app.inject({ method: "GET", url: `/api/patients/${patientId}`, headers: { authorization: `Bearer ${tokens[who]}` } })).json();
  const remove = (who: string, attachmentId: number) =>
    app.inject({
      method: "DELETE",
      url: `/api/patients/${patientId}/attachments/${attachmentId}`,
      headers: { authorization: `Bearer ${tokens[who]}` },
    });

  test("reception adds a scan up to 20 MB; it shows on the card with who added it and opens as it was", async () => {
    const pdf = Buffer.concat([Buffer.from("%PDF-1.4\n"), Buffer.alloc(MAX_ATTACHMENT_MB * 1024 * 1024 - 9, 1)]);
    const res = await upload("recepcja", pdf, `name=${encodeURIComponent("zgoda na leczenie.pdf")}&type=application%2Fpdf&description=podpisana`);
    assert.equal(res.statusCode, 201, res.body);
    const { id } = res.json();

    const [file] = (await card()).attachments;
    assert.equal(file.id, id);
    assert.equal(file.kind, "file");
    assert.equal(file.name, "zgoda na leczenie.pdf");
    assert.equal(file.size, pdf.length);
    assert.equal(file.description, "podpisana");
    assert.equal(file.addedByName, "recepcja");

    const opened = await app.inject({
      method: "GET",
      url: `/api/patients/${patientId}/attachments/${id}`,
      headers: { authorization: `Bearer ${tokens.admin}` },
    });
    assert.equal(opened.headers["content-type"], "application/pdf");
    assert.match(String(opened.headers["content-disposition"]), /^inline;/);
    assert.ok(opened.rawPayload.equals(pdf));

    const logged = await db.query("SELECT changes FROM audit_log WHERE action = 'patient.attachment_add'");
    assert.deepEqual(logged.rows[0].changes, { attachmentId: id, kind: "file", size: pdf.length });
  });

  test("a doctor adds a photo; it lands among the photos", async () => {
    const res = await upload("lekarz", Buffer.from("89504e470d0a1a0a", "hex"), "name=usmiech.png&type=image%2Fpng");
    assert.equal(res.statusCode, 201, res.body);
    assert.equal((await card()).attachments.find((a: { id: number }) => a.id === res.json().id).kind, "photo");
  });

  test("refuses files over 20 MB, empty files, unknown patients and strangers", async () => {
    const big = await upload("recepcja", Buffer.alloc(MAX_ATTACHMENT_MB * 1024 * 1024 + 1), "name=film.mp4");
    assert.equal(big.statusCode, 413);
    assert.equal(big.json().error, "Plik jest za duży (najwyżej 20 MB).");
    assert.equal((await upload("recepcja", Buffer.alloc(0), "name=pusty.txt")).statusCode, 400);
    assert.equal((await upload("recepcja", Buffer.from("x"), "")).statusCode, 400);
    assert.equal((await upload("recepcja", Buffer.from("x"), "name=a.txt", patientId + 100)).statusCode, 404);
    const anonymous = await app.inject({
      method: "POST",
      url: `/api/patients/${patientId}/attachments?name=a.txt`,
      headers: { "content-type": "application/octet-stream" },
      payload: Buffer.from("x"),
    });
    assert.equal(anonymous.statusCode, 401);
  });

  test("the person who added a file or an admin deletes it; imported files stay", async () => {
    const mine = (await upload("recepcja", Buffer.from("a"), "name=pomylka.txt")).json().id;
    assert.equal((await remove("recepcja2", mine)).statusCode, 403);
    assert.equal((await remove("recepcja", mine)).statusCode, 200);
    assert.equal((await card()).attachments.some((a: { id: number }) => a.id === mine), false);

    const other = (await upload("recepcja2", Buffer.from("b"), "name=b.txt")).json().id;
    assert.equal((await remove("admin", other)).statusCode, 200);

    const imported = (
      await db.query(
        "INSERT INTO patient_attachments (patient_id, kind, name, size, data) VALUES ($1, 'file', 'z-versum.txt', 1, 'x') RETURNING id",
        [patientId],
      )
    ).rows[0].id;
    assert.equal((await remove("admin", imported)).statusCode, 403);
    assert.equal((await remove("admin", 999999)).statusCode, 404);
    const deleted = await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'patient.attachment_delete'");
    assert.equal(deleted.rows[0].n, 2);
  });

  test("a photo's thumbnail is kept beside it: checked, stored once, logged like the photo, gone with it", async () => {
    const photo = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(300_000, 7)]);
    const jpeg = (fill: number, size = 2000) => Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(size - 4, fill)]);
    const id = (await upload("recepcja", photo, `name=${encodeURIComponent("uśmiech.png")}&type=image%2Fpng`)).json().id;
    const headers = { authorization: `Bearer ${tokens.recepcja}` };
    const get = (query = "", of = patientId) =>
      app.inject({ method: "GET", url: `/api/patients/${of}/attachments/${id}${query}`, headers });
    const put = (body: Buffer, attachmentId = id, of = patientId, who: Record<string, string> = headers) =>
      app.inject({
        method: "PUT",
        url: `/api/patients/${of}/attachments/${attachmentId}/thumbnail`,
        headers: { ...who, "content-type": "application/octet-stream" },
        payload: body,
      });
    const onCard = async () => (await card()).attachments.find((a: { id: number }) => a.id === id);
    const views = async () =>
      (await db.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'patient.attachment_view' AND changes = $1", [{ attachmentId: id }])).rows[0].n;

    assert.equal((await onCard()).hasThumbnail, false);
    assert.ok((await get("?thumbnail")).rawPayload.equals(photo), "without a thumbnail: the original");

    assert.equal((await put(jpeg(1), id, patientId, {})).statusCode, 401);
    assert.equal((await put(photo.subarray(0, 2000))).statusCode, 400);
    assert.equal((await put(Buffer.alloc(0))).statusCode, 400);
    assert.equal((await put(jpeg(1, MAX_THUMBNAIL_BYTES + 1))).statusCode, 413);
    assert.equal((await put(jpeg(1), id, patientId + 1)).statusCode, 404);
    const file = (await upload("recepcja", Buffer.from("x"), "name=a.txt")).json().id;
    assert.equal((await put(jpeg(1), file)).statusCode, 404);
    assert.equal((await put(jpeg(1), id, patientId, { authorization: `Bearer ${tokens.admin}` })).statusCode, 404, "someone else's photo");
    const versum = await db.query(
      "INSERT INTO patient_attachments (patient_id, kind, name, size, data) VALUES ($1, 'photo', 'z-versum.jpg', 1, 'x') RETURNING id",
      [patientId],
    );
    assert.equal((await put(jpeg(1), versum.rows[0].id)).statusCode, 404, "a photo from Versum");
    assert.equal((await onCard()).hasThumbnail, false);

    assert.equal((await put(jpeg(1))).statusCode, 200);
    assert.equal((await put(jpeg(2))).statusCode, 404, "the first one stays");
    const stored = await db.query("SELECT u.login, entity, entity_id, changes FROM audit_log l JOIN users u ON u.id = user_id WHERE action = 'patient.attachment_thumbnail'");
    assert.deepEqual(stored.rows, [{ login: "recepcja", entity: "patient_attachment", entity_id: String(id), changes: { patientId } }]);
    const history = await app.inject({ method: "GET", url: `/api/patients/${patientId}/history`, headers: { authorization: `Bearer ${tokens.admin}` } });
    const actions = history.json().map((e: { action: string }) => e.action);
    assert.ok(actions.includes("patient.attachment_add") && !actions.includes("patient.attachment_thumbnail"));
    const listed = await onCard();
    assert.equal(listed.hasThumbnail, true);
    assert.equal(listed.size, photo.length);

    const viewed = await views();
    const small = await get("?thumbnail");
    assert.ok(small.rawPayload.equals(jpeg(1)));
    assert.equal(small.headers["content-type"], "image/jpeg");
    assert.equal(small.headers["cache-control"], "private, no-store");
    assert.equal(small.headers["x-content-type-options"], "nosniff");
    assert.equal(await views(), viewed + 1);
    for (const query of ["", "?download", "?download&thumbnail"]) {
      const original = await get(query);
      assert.ok(original.rawPayload.equals(photo), `original for "${query}"`);
      assert.equal(original.headers["content-type"], "image/png");
    }
    assert.equal((await get("?thumbnail", patientId + 1)).statusCode, 404);
    assert.equal((await app.inject({ method: "GET", url: `/api/patients/${patientId}/attachments/${id}?thumbnail` })).statusCode, 401);

    assert.equal((await remove("recepcja", id)).statusCode, 200);
    assert.equal((await get("?thumbnail")).statusCode, 404);
  });
});
