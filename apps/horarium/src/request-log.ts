import { type FastifyReply, type FastifyRequest, LogController } from "fastify";

/**
 * One line per request, written when it is over, instead of Fastify's "incoming request" + "request completed".
 * A request whose connection closes before the response ended (the client gave up, a timeout, an event stream the
 * browser closed) still gets its line.
 */
export class OneLinePerRequest extends LogController {
  private open = new WeakMap<FastifyReply, { method: string; url: string; ip: string }>();

  override incomingRequest(request: FastifyRequest, reply: FastifyReply) {
    // Read now: a closed socket no longer says who was on it.
    this.open.set(reply, { method: request.method, url: request.url, ip: request.ip });
    reply.raw.once("close", () => {
      const req = this.open.get(reply);
      if (!req) return;
      this.open.delete(reply);
      // Without headers on the wire there is no status to report.
      const res = reply.raw.headersSent ? reply : undefined;
      reply.log.info({ req, res, responseTime: reply.elapsedTime }, "request closed early");
    });
  }

  override requestCompleted(error: Error | null | undefined, _request: FastifyRequest, reply: FastifyReply) {
    const req = this.open.get(reply);
    if (!req) return;
    this.open.delete(reply);
    const line = { req, res: reply, responseTime: reply.elapsedTime };
    if (error) reply.log.error({ ...line, err: error }, "request errored");
    else reply.log.info(line, "request");
  }

  // The completion line already says 404; Fastify's own line would repeat it with the query string.
  override routeNotFound() {}
}
