import Fastify from "fastify";

/** The only way to build the server: query strings never reach the log. */
export function safeFastify() {
  return Fastify({
    logger: {
      serializers: {
        req: (req: { method: string; url: string }) => ({ method: req.method, url: req.url.split("?")[0] }),
      },
    },
  });
}
