// "Pomysły i uwagi": the staff's ideas and problem reports, for everyone to read. Anyone writes a post and adds
// screenshots or a short screen recording to it; an admin answers: in progress, done ("Wdrożone") or rejected
// ("Nie będziemy robić") with the reason. Posts say nothing about patients, so reading them is not logged.
import type { FastifyInstance, preHandlerAsyncHookHandler } from "fastify";
import { attachmentUpload } from "./app.js";
import { audit, type Db } from "./db.js";

export const FEEDBACK_KINDS = ["idea", "problem"] as const;
export const FEEDBACK_STATUSES = ["new", "in_progress", "done", "rejected"] as const;
export type FeedbackStatus = (typeof FEEDBACK_STATUSES)[number];
/** A screen recording of a minute or two from Snipping Tool or the Xbox Game Bar fits easily. */
export const MAX_FEEDBACK_FILE_MB = 100;
const MAX_FEEDBACK_FILE_BYTES = MAX_FEEDBACK_FILE_MB * 1024 * 1024;
export const MAX_FEEDBACK_FILES = 10;
export const MAX_FEEDBACK_TEXT = 5000;
/** Recordings the browser plays in the page: Windows records MP4, a Mac MOV, Chrome WebM. */
const VIDEO_TYPES = /^video\/(mp4|webm|quicktime)$/;
const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp)|video\/(mp4|webm|quicktime)|application\/pdf)$/;

/** Name, type and kind (photo, video or file) of a file added to a post. */
export function feedbackUpload(q: { name: string; type?: string }) {
  const base = attachmentUpload(q);
  return { name: base.name, contentType: base.contentType, kind: VIDEO_TYPES.test(base.contentType) ? ("video" as const) : base.kind };
}

/**
 * The bytes asked for in a Range header ("bytes=0-", "bytes=100-199", "bytes=-500"), for seeking in a video
 * (Safari plays none without it). Null: no usable range, send the whole file. "unsatisfiable": past the end.
 */
export function parseRange(header: string | undefined, size: number): { start: number; end: number } | null | "unsatisfiable" {
  const m = header?.match(/^bytes=(\d*)-(\d*)$/);
  if (!m || (m[1] === "" && m[2] === "")) return null;
  let start: number;
  let end: number;
  if (m[1] === "") {
    const suffix = Number(m[2]);
    if (suffix === 0) return "unsatisfiable";
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number(m[1]);
    if (start >= size) return "unsatisfiable";
    end = m[2] === "" ? size - 1 : Math.min(Number(m[2]), size - 1);
    if (end < start) return null;
  }
  if (size === 0) return "unsatisfiable";
  return { start, end };
}

const postProps = {
  kind: { type: "string", enum: [...FEEDBACK_KINDS] },
  body: { type: "string", minLength: 1, maxLength: MAX_FEEDBACK_TEXT },
} as const;
const idParams = { type: "object", properties: { id: { type: "integer" } } } as const;

export function registerFeedback(
  app: FastifyInstance,
  db: Db,
  guards: { all: preHandlerAsyncHookHandler; admin: preHandlerAsyncHookHandler },
) {
  // Every post, newest first, with its files (without their bytes) and the admin's answer.
  app.get("/api/feedback", { config: { access: "staff" }, preHandler: guards.all }, async () => {
    const [posts, files] = await Promise.all([
      db.query(
        `SELECT p.*, a.name AS author_name, b.name AS answered_by_name
           FROM feedback_posts p
           LEFT JOIN users a ON a.id = p.author_id
           LEFT JOIN users b ON b.id = p.answered_by
          ORDER BY p.created_at DESC, p.id DESC LIMIT 500`,
      ),
      db.query(
        "SELECT id, post_id, kind, name, content_type, size, added_at FROM feedback_attachments ORDER BY post_id, id",
      ),
    ]);
    const byPost = new Map<number, unknown[]>();
    for (const f of files.rows) {
      byPost.set(f.post_id, [
        ...(byPost.get(f.post_id) ?? []),
        { id: f.id, kind: f.kind, name: f.name, contentType: f.content_type, size: f.size },
      ]);
    }
    return posts.rows.map((p) => ({
      id: p.id,
      kind: p.kind,
      body: p.body,
      authorId: p.author_id ?? null,
      authorName: p.author_name ?? null,
      createdAt: (p.created_at as Date).toISOString(),
      status: p.status,
      answer: p.answer ?? null,
      answeredByName: p.answered_by_name ?? null,
      answeredAt: p.answered_at ? (p.answered_at as Date).toISOString() : null,
      attachments: byPost.get(p.id) ?? [],
    }));
  });

  // Posts nobody has answered yet (a number on the menu item for admins), and whether this login has opened
  // the page at all (a green "NEW" on the menu item until it has).
  app.get("/api/feedback/count", { config: { access: "staff" }, preHandler: guards.all }, async (req) => {
    const { rows } = await db.query<{ n: number; seen: boolean }>(
      `SELECT (SELECT count(*)::int FROM feedback_posts WHERE status = 'new') AS n,
              (SELECT feedback_seen_at IS NOT NULL FROM users WHERE id = $1) AS seen`,
      [req.user!.id],
    );
    return { new: rows[0].n, seen: rows[0].seen ?? true };
  });

  // The page was opened: the "NEW" goes away for this login, on every computer.
  app.post(
    "/api/feedback/seen",
    { config: { access: "staff", audited: "only hides the menu's NEW mark for this login" }, preHandler: guards.all },
    async (req) => {
      await db.query("UPDATE users SET feedback_seen_at = now() WHERE id = $1 AND feedback_seen_at IS NULL", [req.user!.id]);
      return { ok: true };
    },
  );

  app.post<{ Body: { kind?: (typeof FEEDBACK_KINDS)[number]; body: string } }>(
    "/api/feedback",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.all,
      schema: { body: { type: "object", required: ["body"], additionalProperties: false, properties: postProps } },
    },
    async (req, reply) => {
      const body = req.body.body.trim();
      if (!body) return reply.code(400).send({ error: "Opisz pomysł albo problem.", fields: { body: "Wpisz treść." } });
      const { rows } = await db.query<{ id: number }>(
        "INSERT INTO feedback_posts (kind, body, author_id) VALUES ($1, $2, $3) RETURNING id",
        [req.body.kind ?? "idea", body, req.user!.id],
      );
      await audit(db, req.user!.id, "feedback.create", "feedback", rows[0].id, { kind: req.body.kind ?? "idea" });
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  // A screenshot or recording for a post: the raw bytes as the body, name and type in the query (as on the
  // patient card). The author adds them, or an admin (a screenshot of the fix, say).
  app.post<{ Params: { id: number }; Querystring: { name: string; type?: string }; Body: Buffer }>(
    "/api/feedback/:id/attachments",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.all,
      bodyLimit: MAX_FEEDBACK_FILE_BYTES,
      schema: {
        params: idParams,
        querystring: {
          type: "object",
          required: ["name"],
          properties: { name: { type: "string", minLength: 1, maxLength: 255 }, type: { type: "string", maxLength: 255 } },
        },
      },
    },
    async (req, reply) => {
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) return reply.code(400).send({ error: "Plik jest pusty." });
      const post = await db.query<{ author_id: number | null; files: number }>(
        "SELECT author_id, (SELECT count(*)::int FROM feedback_attachments WHERE post_id = p.id) AS files FROM feedback_posts p WHERE id = $1",
        [req.params.id],
      );
      if (!post.rows[0]) return reply.code(404).send({ error: "Nie ma takiego wpisu." });
      if (post.rows[0].author_id !== req.user!.id && req.user!.role !== "admin") {
        return reply.code(403).send({ error: "Pliki dodaje autor wpisu." });
      }
      if (post.rows[0].files >= MAX_FEEDBACK_FILES) {
        return reply.code(400).send({ error: `Do jednego wpisu można dodać najwyżej ${MAX_FEEDBACK_FILES} plików.` });
      }
      const upload = feedbackUpload(req.query);
      const { rows } = await db.query<{ id: number }>(
        `INSERT INTO feedback_attachments (post_id, kind, name, content_type, size, data, added_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [req.params.id, upload.kind, upload.name, upload.contentType, req.body.length, req.body, req.user!.id],
      );
      await audit(db, req.user!.id, "feedback.attachment_add", "feedback", req.params.id, {
        attachmentId: rows[0].id,
        kind: upload.kind,
        size: req.body.length,
      });
      return reply.code(201).send({ id: rows[0].id });
    },
  );

  // A file of a post. Pictures, recordings and PDFs open in the page; a recording is sent in parts as the
  // player asks (Range), so it can be scrolled through and Safari plays it at all.
  app.get<{ Params: { id: number; attachmentId: number }; Querystring: { download?: string } }>(
    "/api/feedback/:id/attachments/:attachmentId",
    {
      config: { access: "staff" },
      preHandler: guards.all,
      schema: { params: { type: "object", properties: { id: { type: "integer" }, attachmentId: { type: "integer" } } } },
    },
    async (req, reply) => {
      const meta = await db.query<{ name: string; content_type: string; size: number }>(
        "SELECT name, content_type, size FROM feedback_attachments WHERE id = $1 AND post_id = $2",
        [req.params.attachmentId, req.params.id],
      );
      const file = meta.rows[0];
      if (!file) return reply.code(404).send({ error: "Nie ma takiego pliku." });
      const inline = req.query.download === undefined && INLINE_TYPES.test(file.content_type);
      reply
        .header("content-type", file.content_type)
        .header("x-content-type-options", "nosniff")
        .header("cache-control", "private, max-age=3600")
        .header("accept-ranges", "bytes")
        .header("content-disposition", `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(file.name)}`);
      const range = parseRange(req.headers.range, file.size);
      if (range === "unsatisfiable") return reply.code(416).header("content-range", `bytes */${file.size}`).send();
      const start = range?.start ?? 0;
      const length = range ? range.end - range.start + 1 : file.size;
      const { rows } = await db.query<{ part: Buffer }>(
        "SELECT substring(data FROM $2 FOR $3) AS part FROM feedback_attachments WHERE id = $1",
        [req.params.attachmentId, start + 1, length],
      );
      if (range) reply.code(206).header("content-range", `bytes ${range.start}-${range.end}/${file.size}`);
      return reply.send(rows[0].part);
    },
  );

  // The admin's answer. "Nie będziemy robić" needs a reason; "Nowe" takes the answer back.
  app.post<{ Params: { id: number }; Body: { status: FeedbackStatus; answer?: string | null } }>(
    "/api/feedback/:id/status",
    {
      config: { access: "staff", audited: true },
      preHandler: guards.admin,
      schema: {
        params: idParams,
        body: {
          type: "object",
          required: ["status"],
          additionalProperties: false,
          properties: {
            status: { type: "string", enum: [...FEEDBACK_STATUSES] },
            answer: { type: ["string", "null"], maxLength: MAX_FEEDBACK_TEXT },
          },
        },
      },
    },
    async (req, reply) => {
      const answer = req.body.answer?.trim() || null;
      if (req.body.status === "rejected" && !answer) {
        return reply
          .code(400)
          .send({ error: "Napisz, dlaczego tego nie zrobimy.", fields: { answer: "Podaj powód." } });
      }
      const reopened = req.body.status === "new";
      const { rowCount } = await db.query(
        `UPDATE feedback_posts SET status = $2, answer = $3, answered_by = $4, answered_at = $5 WHERE id = $1`,
        [req.params.id, req.body.status, reopened ? null : answer, reopened ? null : req.user!.id, reopened ? null : new Date()],
      );
      if (!rowCount) return reply.code(404).send({ error: "Nie ma takiego wpisu." });
      await audit(db, req.user!.id, "feedback.status", "feedback", req.params.id, { status: req.body.status });
      return { ok: true };
    },
  );

  // A post written by mistake: its author while nobody has answered it, or an admin at any time.
  app.delete<{ Params: { id: number } }>(
    "/api/feedback/:id",
    { config: { access: "staff", audited: true }, preHandler: guards.all, schema: { params: idParams } },
    async (req, reply) => {
      const { rows } = await db.query<{ author_id: number | null; status: FeedbackStatus }>(
        "SELECT author_id, status FROM feedback_posts WHERE id = $1",
        [req.params.id],
      );
      if (!rows[0]) return reply.code(404).send({ error: "Nie ma takiego wpisu." });
      const admin = req.user!.role === "admin";
      if (!admin && rows[0].author_id !== req.user!.id) {
        return reply.code(403).send({ error: "Wpis może usunąć tylko jego autor albo administrator." });
      }
      if (!admin && rows[0].status !== "new") {
        return reply.code(403).send({ error: "Na ten wpis jest już odpowiedź, więc zostaje na liście." });
      }
      await db.query("DELETE FROM feedback_posts WHERE id = $1", [req.params.id]);
      await audit(db, req.user!.id, "feedback.delete", "feedback", req.params.id);
      return { ok: true };
    },
  );
}
