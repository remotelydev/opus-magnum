import Fastify, { type FastifyServerOptions } from "fastify";
import { LOG_SERIALIZERS } from "./request-log.js";

declare module "fastify" {
  interface FastifyInstance {
    /** Every route registered, as "METHOD /url", for the test that asks each one without credentials. */
    routeList: string[];
  }
}

/** The only way to build the server: query strings (caller's name and number) never reach the log. */
export function safeFastify(logger: Exclude<FastifyServerOptions["logger"], boolean | undefined> = {}) {
  const app = Fastify({ logger: { ...logger, serializers: LOG_SERIALIZERS } });
  app.decorate("routeList", []);
  app.addHook("onRoute", (route) => {
    for (const method of [route.method].flat()) if (method !== "HEAD") app.routeList.push(`${method} ${route.url}`);
  });
  return app;
}
