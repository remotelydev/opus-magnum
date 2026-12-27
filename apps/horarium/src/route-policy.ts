import { AsyncLocalStorage } from "node:async_hooks";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest, type FastifyServerOptions } from "fastify";

export type Access = "staff" | "device" | "credentials" | "public";
type WhyNotAudited = string;

declare module "fastify" {
  interface FastifyInstance {
    /** Every route with its access level, for the test that pins the ones reachable without a login. */
    routeAccess: string[];
  }
  interface FastifyContextConfig {
    access?: Access;
    audited?: true | WhyNotAudited;
  }
}

const GUARD_KIND = Symbol("guardKind");
type Guard = ((req: FastifyRequest, reply: FastifyReply) => Promise<unknown>) & { [GUARD_KIND]?: Access };

export function tagGuard<T extends Guard>(kind: "staff" | "device", guard: T): T {
  guard[GUARD_KIND] = kind;
  return guard;
}

const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const auditTrail = new AsyncLocalStorage<{ entries: number }>();

function guardKinds(preHandler: unknown): Access[] {
  const list = Array.isArray(preHandler) ? preHandler : preHandler ? [preHandler] : [];
  return list.flatMap((fn) => ((fn as Guard)[GUARD_KIND] ? [(fn as Guard)[GUARD_KIND]!] : []));
}

export function policedFastify(opts: FastifyServerOptions): FastifyInstance {
  const app = Fastify(opts);
  app.decorate("routeAccess", []);
  app.addHook("onRoute", (route) => {
    const methods = [route.method].flat();
    const name = `${methods.join("/")} ${route.url}`;
    const access = route.config?.access;
    if (!access) {
      throw new Error(`Route ${name} must declare config: { access: "staff" | "device" | "credentials" | "public" }.`);
    }
    const kinds = guardKinds(route.preHandler);
    if ((access === "staff" || access === "device") && !kinds.includes(access)) {
      throw new Error(`Route ${name} declares access "${access}" but has no ${access} guard in preHandler.`);
    }
    if ((access === "public" || access === "credentials") && kinds.length > 0) {
      throw new Error(`Route ${name} declares access "${access}" but has a guard; declare "${kinds[0]}" instead.`);
    }
    if (methods.some((m) => MUTATING.has(m)) && !route.config?.audited) {
      throw new Error(`Route ${name} changes data: declare config: { audited: true }, or audited: "<why not>".`);
    }
    for (const method of methods) if (method !== "HEAD") app.routeAccess.push(`${access} ${method} ${route.url}`);
  });

  app.addHook("onRequest", (_req, _reply, done) => auditTrail.run({ entries: 0 }, done));

  app.addHook("onSend", async (req, reply, payload) => {
    if (req.routeOptions.config.audited === true && reply.statusCode < 300 && !auditTrail.getStore()?.entries) {
      throw new Error(`${req.method} ${req.routeOptions.url} answered ${reply.statusCode} without writing an audit entry.`);
    }
    return payload;
  });

  return app;
}
