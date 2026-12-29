import { existsSync } from "node:fs";
import type { FastifyInstance } from "fastify";
import { buildApp, type AppOptions } from "./app.js";
import { botKeyFromEnv } from "./bot.js";
import type { Db } from "./db.js";
import { recordInterruptedTexts } from "./patient-texts.js";
import { handleIncomingSms, startReminderLoop } from "./reminders.js";
import { createTg200Listener, createTg200Sender, tg200FromEnv, type SmsListener } from "./sms.js";
import { twoFactorFromEnv } from "./two-factor.js";

export function createServer(db: Db, env: NodeJS.ProcessEnv, webDist: string, timing: Pick<AppOptions, "smsWait"> = {}): FastifyInstance {
  const tg200 = tg200FromEnv(env);
  const twoFactor = twoFactorFromEnv(env);
  const sendSms = tg200 ? createTg200Sender(tg200) : undefined;
  const smsBackground = env.SMS_BACKGROUND === "on";
  let listener: SmsListener | null = null;
  const app = buildApp(db, {
    logger: true,
    webRoot: existsSync(webDist) ? webDist : undefined,
    sendSms,
    smsBackground,
    ...timing,
    smsGateway: () => ({ sending: Boolean(sendSms), receiving: listener?.connected() ?? false }),
    publicOrigins: (env.PUBLIC_ORIGINS ?? "").split(",").map((o) => o.trim()).filter(Boolean),
    twoFactor,
    trustProxy: env.TRUST_PROXY?.trim() || undefined,
    botKey: botKeyFromEnv(env),
    callDemo: env.PHONE_DEMO === "on",
    // How Apple's and Google's push services can reach whoever runs this server (a https: or mailto: address).
    push: { subject: env.PUSH_SUBJECT?.trim() || undefined },
    liveCalendar: env.LIVE_CALENDAR !== "off",
  });
  if (!twoFactor.key) app.log.error("HORARIUM_TOTP_KEY missing or not 64 hex characters: nobody can finish logging in");
  app.log.info({ trustedNetworks: twoFactor.trustedNetworks, trustedExclude: twoFactor.trustedExclude }, "two-factor");
  app.log.info(tg200 ? { sms: tg200.host, span: tg200.span, siteSpans: tg200.siteSpans, testList: tg200.onlyTo?.length ?? 0, background: smsBackground } : { sms: "off" }, "sms gateway");

  // Not in a second copy on the same database (SMS_REMINDERS=off): the first one's texts are still on their way.
  // Such a copy's own cut-off texts reach reception's list after STUCK_MINUTES.
  app.addHook("onReady", async () => {
    if (env.SMS_REMINDERS === "off") return;
    try {
      const interrupted = await recordInterruptedTexts(db);
      if (interrupted) app.log.warn({ interrupted }, "sms: texts cut off by a restart");
    } catch (err) {
      app.log.error({ err }, "sms: texts cut off by a restart not recorded");
    }
  });

  // Visit reminders and patients' TAK/NIE answers need the gateway; SMS_REMINDERS=off stops both
  // (e.g. a second copy of the app pointed at the same database).
  if (tg200 && sendSms && env.SMS_REMINDERS !== "off") {
    const log = app.log;
    listener = createTg200Listener(
      tg200,
      (sms) => {
        handleIncomingSms(db, sendSms, sms)
          .then((outcome) => log.info({ outcome }, "sms answer"))
          .catch((err) => log.error({ err }, "sms answer failed"));
      },
      log,
    );
    const loop = startReminderLoop(db, sendSms, log);
    app.addHook("onClose", async () => {
      loop.stop();
      listener?.stop();
    });
  }
  return app;
}
