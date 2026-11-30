import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import type { Db } from "./db.js";
import { createTg200Sender, tg200FromEnv } from "./sms.js";
import { twoFactorFromEnv } from "./two-factor.js";

export function createServer(db: Db, env: NodeJS.ProcessEnv, webDist: string): FastifyInstance {
  const tg200 = tg200FromEnv(env);
  const twoFactor = twoFactorFromEnv(env);
  const app = buildApp(db, {
    logger: true,
    webRoot: existsSync(webDist) ? webDist : undefined,
    sendSms: tg200 ? createTg200Sender(tg200) : undefined,
    publicOrigins: (env.PUBLIC_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
    twoFactor,
    trustProxy: env.TRUST_PROXY?.trim() || undefined,
  });
  if (!twoFactor.key) app.log.error("HORARIUM_TOTP_KEY missing or not 64 hex characters: nobody can finish logging in");
  app.log.info({ trustedNetworks: twoFactor.trustedNetworks, trustedExclude: twoFactor.trustedExclude }, "two-factor");
  app.log.info(tg200 ? { sms: tg200.host, span: tg200.span, testList: tg200.onlyTo?.length ?? 0 } : { sms: "off" }, "sms gateway");
  return app;
}
