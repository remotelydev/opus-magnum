import assert from "node:assert/strict";
import net from "node:net";
import { test } from "node:test";
import { createSmsAssembler, createTg200Listener, createTg200Sender, decodeContent, movedVisitText, parseBlocks, parseSiteSpans, smsCommand, spanFor, tg200FromEnv, type Tg200Config } from "./sms.js";

test("the moved-visit text names the new day, time and clinic in clinic time", () => {
  assert.equal(
    movedVisitText(new Date("2026-11-20T09:00:00Z"), "Turek", undefined, "690649589"),
    "DentaPlus+: Państwa wizyta została przeniesiona na 20.11.2026 godz. 10:00, Turek. W razie pytań zadzwoń: 690649589.",
  );
});

test("smsCommand keeps the message on one line and escapes quotes", () => {
  assert.equal(
    smsCommand(2, "+48600100200", 'Wizyta "jutro"\no 10:00', "7"),
    'gsm send sms 2 +48600100200 "Wizyta \\"jutro\\" o 10:00" 7',
  );
});

test("parseBlocks reads Key: value blocks and keeps an unfinished one for later", () => {
  const { blocks, rest } = parseBlocks("Response: Success\r\nMessage: ok\r\n\r\nEvent: Upd");
  assert.deepEqual(blocks, [{ Response: "Success", Message: "ok" }]);
  assert.equal(rest, "Event: Upd");
});

test("no TG200_* in the environment: SMS is off", () => {
  assert.equal(tg200FromEnv({}), null);
  assert.deepEqual(tg200FromEnv({ TG200_HOST: "h", TG200_USERNAME: "u", TG200_SECRET: "s", TG200_ONLY_TO: "+48600100200" })?.onlyTo, [
    "+48600100200",
  ]);
});

/** A stand-in gateway: accepts the login, answers the send with a delivery report. */
async function fakeGateway(status: string) {
  const seen: string[] = [];
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      seen.push(chunk);
      if (chunk.startsWith("Action: Login")) socket.write("Response: Success\r\nMessage: Authentication accepted\r\n\r\n");
      const id = chunk.match(/gsm send sms \d+ \S+ ".*" (\d+)/)?.[1];
      if (id) {
        socket.write("Response: Follows\r\nPrivilege: Command\r\n--END COMMAND--\r\n\r\n");
        socket.write(`Event: UpdateSMSSend\r\nPrivilege: all,smscommand\r\nID: ${id}\r\nSmsc: +48000\r\nStatus: ${status}\r\n--END SMS EVENT--\r\n\r\n`);
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const config: Tg200Config = {
    host: "127.0.0.1",
    port,
    username: "api",
    secret: "pw",
    span: 2,
    siteSpans: { turek: 1 },
    onlyTo: null,
    requireAllowlist: false,
    timeoutMs: 2000,
  };
  return { server, seen, config };
}

test("sender logs in, sends and reads the delivery report", async () => {
  const { server, seen, config } = await fakeGateway("1");
  try {
    assert.deepEqual(await createTg200Sender(config)("+48600100200", "Test"), { sent: true });
    assert.match(seen.join(""), /Username: api\r\nSecret: pw/);
    assert.match(seen.join(""), /command: gsm send sms 2 \+48600100200 "Test" \d+/);
    // A clinic's text goes out of its own SIM card.
    assert.deepEqual(await createTg200Sender(config)("+48600100200", "Turek", { siteId: "turek" }), { sent: true });
    assert.match(seen.join(""), /command: gsm send sms 1 \+48600100200 "Turek" \d+/);
  } finally {
    server.close();
  }
});

test("sender sends one text at a time: the next starts after the previous delivery report", async () => {
  // Texts the modem is busy with at once (from the command until its delivery report).
  let busy = 0;
  let most = 0;
  const server = net.createServer((socket) => {
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (chunk.startsWith("Action: Login")) socket.write("Response: Success\r\nMessage: Authentication accepted\r\n\r\n");
      const id = chunk.match(/gsm send sms \d+ \S+ ".*" (\d+)/)?.[1];
      // The modem takes a while per text.
      if (id) {
        busy++;
        most = Math.max(most, busy);
        setTimeout(() => {
          busy--;
          socket.write(`Event: UpdateSMSSend\r\nID: ${id}\r\nStatus: 1\r\n\r\n`);
        }, 30);
      }
      if (chunk.includes("Action: Logoff")) socket.end();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const send = createTg200Sender({ host: "127.0.0.1", port, username: "api", secret: "pw", span: 2, siteSpans: {}, onlyTo: null, requireAllowlist: false, timeoutMs: 2000 });
  try {
    const results = await Promise.all(["+48600100201", "+48600100202", "+48600100203"].map((to) => send(to, "Przypomnienie")));
    assert.deepEqual(results, [{ sent: true }, { sent: true }, { sent: true }]);
    assert.equal(most, 1);
  } finally {
    server.close();
  }
});

test("sender reports a failed delivery, and refuses numbers off the test list", async () => {
  const { server, config } = await fakeGateway("0");
  try {
    assert.equal((await createTg200Sender(config)("+48600100200", "Test")).sent, false);
    const limited = await createTg200Sender({ ...config, onlyTo: ["+48111222333"] })("+48600100200", "Test");
    assert.equal(limited.sent, false);
    assert.match(limited.reason!, /liście testowej/);
    const preview = await createTg200Sender({ ...config, requireAllowlist: true })("+48600100200", "Test");
    assert.equal(preview.sent, false);
  } finally {
    server.close();
  }
});

test("incoming text content is URL-decoded, and a broken escape is kept as it came", () => {
  assert.equal(decodeContent("Tak%2C+dzi%C4%99kuj%C4%99"), "Tak, dziękuję");
  assert.equal(decodeContent("100%"), "100%");
});

test("a long text in parts comes out whole once every part is in", () => {
  const assemble = createSmsAssembler();
  assert.deepEqual(assemble({ Sender: "+48600100200", Content: "TAK" }), { from: "+48600100200", text: "TAK" });
  assert.equal(assemble({ Sender: "+48600100200", Content: "Dzie%C5%84+dobry%2C+", Index: "1", Total: "2" }), null);
  assert.deepEqual(assemble({ Sender: "+48600100200", Content: "potwierdzam", Index: "2", Total: "2" }), {
    from: "+48600100200",
    text: "Dzień dobry, potwierdzam",
  });
});

test("listener logs in, hands over incoming texts, and reconnects after a drop", async () => {
  let logins = 0;
  const sockets: net.Socket[] = [];
  const server = net.createServer((socket) => {
    sockets.push(socket);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (!chunk.startsWith("Action: Login")) return;
      logins++;
      socket.write("Response: Success\r\nMessage: Authentication accepted\r\n\r\n");
      socket.write(
        `Event: ReceivedSMS\r\nPrivilege: all,smscommand\r\nID: 1\r\nGsmSpan: 2\r\nSender: +48600100200\r\nRecvtime: 2026-12-01 10:00:00\r\nIndex: 1\r\nTotal: 1\r\nSmsc: +48790998250\r\nContent: TAK+${logins}\r\n--END SMS EVENT--\r\n\r\n`,
      );
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  const got: string[] = [];
  const quiet = { info() {}, warn() {} };
  const config: Tg200Config = { host: "127.0.0.1", port, username: "api", secret: "pw", span: 2, siteSpans: {}, onlyTo: null, requireAllowlist: false, timeoutMs: 2000 };
  const listener = createTg200Listener(config, (sms) => got.push(`${sms.from} ${sms.text}`), quiet, 50);
  try {
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
      assert.ok(ok());
    };
    await until(() => got.length === 1);
    assert.equal(got[0], "+48600100200 TAK 1");
    assert.equal(listener.connected(), true);
    sockets[0].destroy();
    await until(() => got.length === 2);
    assert.equal(got[1], "+48600100200 TAK 2");
  } finally {
    listener.stop();
    server.close();
  }
});

test("each clinic has its own span: Turek Tel1 (span 3), Poddębice Tel2 (span 2), unless set otherwise", () => {
  const base = { TG200_HOST: "gw", TG200_USERNAME: "api", TG200_SECRET: "pw" };
  const config = tg200FromEnv(base)!;
  assert.deepEqual(config.siteSpans, { turek: 3, poddebice: 2 });
  // docker compose passes an unset variable as an empty one.
  assert.deepEqual(tg200FromEnv({ ...base, TG200_SITE_SPANS: "" })!.siteSpans, { turek: 3, poddebice: 2 });
  assert.equal(spanFor(config, { siteId: "turek" }), 3);
  assert.equal(spanFor(config, { siteId: "poddebice" }), 2);
  assert.equal(spanFor({ ...config, span: 5 }, { siteId: null }), 5);
  assert.equal(spanFor({ ...config, span: 5 }, { siteId: "inny" }), 5);
  assert.deepEqual(tg200FromEnv({ ...base, TG200_SITE_SPANS: "turek:2, poddebice:1, zly:x" })!.siteSpans, { turek: 2, poddebice: 1 });
  assert.deepEqual(parseSiteSpans(""), {});
});
