import assert from "node:assert/strict";
import net from "node:net";
import { mock, test } from "node:test";
import { createSmsAssembler, createTg200Listener, createTg200Sender, decodeContent, LISTENER_TIMES, movedVisitText, parseBlocks, parseSiteSpans, smsCommand, spanFor, tg200FromEnv, type Tg200Config } from "./sms.js";
import { quiet, until } from "./test-wait.js";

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

// A long reminder is several SMS parts on one modem, confirmed only once all are out; 20 s was too short.
test("the wait for the gateway's delivery report is at least a minute unless set otherwise", () => {
  const config = tg200FromEnv({ TG200_HOST: "h", TG200_USERNAME: "u", TG200_SECRET: "s" });
  assert.ok(config && config.timeoutMs >= 60_000, `waits only ${config?.timeoutMs} ms`);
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
  const silent = { info() {}, warn() {} };
  const config: Tg200Config = { host: "127.0.0.1", port, username: "api", secret: "pw", span: 2, siteSpans: {}, onlyTo: null, requireAllowlist: false, timeoutMs: 2000 };
  const listener = createTg200Listener(config, (sms) => got.push(`${sms.from} ${sms.text}`), silent, { ...LISTENER_TIMES, firstRetry: 50 });
  try {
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

/** A listener with short waits against a gateway whose behaviour per connection the test decides. */
async function listenTo(onLogin: (socket: net.Socket, n: number) => void, times: Partial<typeof LISTENER_TIMES> = {}) {
  const at: number[] = [];
  const open = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    const n = at.push(Date.now());
    open.add(socket);
    socket.on("close", () => open.delete(socket));
    socket.on("error", () => {});
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => {
      if (chunk.startsWith("Action: Login")) onLogin(socket, n);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const config = { host: "127.0.0.1", port: (server.address() as net.AddressInfo).port, username: "api", secret: "pw" } as Tg200Config;
  const got: string[] = [];
  const logged: string[] = [];
  const log = { info: (_: object, m: string) => logged.push(m), warn: (_: object, m: string) => logged.push(m) };
  const listener = createTg200Listener(config, (sms) => got.push(sms.text), log, {
    firstRetry: 20,
    maxRetry: 40,
    maxRefusedRetry: 5_000,
    connect: 100,
    login: 100,
    ...times,
  });
  const close = () => {
    listener.stop();
    for (const s of open) s.destroy();
    server.close();
  };
  return { at, open, got, logged, listener, close };
}

const ACCEPTED = "Response: Success\r\nMessage: Authentication accepted\r\n\r\n";

test("listener waits at most 10 s for a gateway that is gone, 5 min only after a refused login", () => {
  assert.equal(LISTENER_TIMES.maxRetry, 10_000);
  assert.equal(LISTENER_TIMES.maxRefusedRetry, 300_000);
});

test("listener keeps trying at the short wait while the connection breaks during login, then hears texts", async () => {
  const g = await listenTo((socket, n) => {
    if (n < 10) return void socket.end("Response: Suc");
    socket.write(ACCEPTED + "Event: ReceivedSMS\r\nSender: +48600100200\r\nContent: TAK\r\n\r\n");
  });
  try {
    // Doubling without the short limit would take over 10 s to get here.
    await until(() => g.got.length === 1);
    assert.equal(g.at.length, 10);
    assert.deepEqual(g.logged, ["sms gateway: listening for incoming texts"]);
  } finally {
    g.close();
  }
});

test("listener doubles its wait while the gateway refuses the login", async () => {
  const g = await listenTo((socket) => socket.write("Response: Error\r\nMessage: Authentication failed\r\n\r\n"));
  try {
    // 20, 40, 80, 160, 320 ms... : 6 logins in the first 620 ms, the 7th only at 1260 ms. At the short wait there would be over 20.
    await quiet(1_000);
    assert.ok(g.at.length >= 3 && g.at.length <= 6, `${g.at.length} logins`);
    assert.equal(g.logged.length, g.at.length);
  } finally {
    g.close();
  }
});

test("listener gives up on a gateway that accepts the connection but never answers, logs it once, and recovers", async () => {
  const g = await listenTo((socket, n) => {
    if (n >= 4) socket.write(ACCEPTED);
  });
  try {
    await until(() => g.listener.connected());
    assert.equal(g.at.length, 4);
    await until(() => g.open.size === 1);
    assert.deepEqual(g.logged, [
      "sms gateway does not answer, incoming texts are not heard; still trying",
      "sms gateway: listening for incoming texts",
    ]);
    // The login deadline must not close a connection that is up and quiet.
    await quiet(250);
    assert.equal(g.listener.connected(), true);
    assert.equal(g.at.length, 4);
  } finally {
    g.close();
  }
});

test("listener does not cut off a slow login", async () => {
  const g = await listenTo((socket) => setTimeout(() => socket.write(ACCEPTED), 300), { login: 2_000 });
  try {
    await until(() => g.listener.connected());
    assert.equal(g.at.length, 1);
  } finally {
    g.close();
  }
});

test("listener gives up on a host that never completes the connection, and tries again", async () => {
  const sockets: net.Socket[] = [];
  const connect = mock.method(net, "connect", () => {
    const socket = new net.Socket();
    sockets.push(socket);
    return socket;
  });
  const g = await listenTo(() => {}, { connect: 30 });
  try {
    await until(() => sockets.length >= 4);
    assert.ok(sockets.slice(0, -1).every((s) => s.destroyed));
    assert.equal(g.logged.length, 1);
  } finally {
    g.close();
    connect.mock.restore();
  }
});

test("a long text whose parts arrive on either side of a dropped connection still comes out whole", async () => {
  const part = (i: number, content: string) => `Event: ReceivedSMS\r\nSender: +48600100200\r\nIndex: ${i}\r\nTotal: 2\r\nContent: ${content}\r\n\r\n`;
  const g = await listenTo((socket, n) => {
    // The first connection breaks in the middle of the second part; that piece must not leak into the next one.
    if (n === 1) socket.end(ACCEPTED + part(1, "TAK%2C+") + "Event: ReceivedSMS\r\nSender: +486");
    else socket.write(ACCEPTED + part(2, "dzi%C4%99kuj%C4%99"));
  });
  try {
    await until(() => g.got.length === 1);
    assert.deepEqual(g.got, ["TAK, dziękuję"]);
  } finally {
    g.close();
  }
});

test("a stopped listener does not connect again, whether it was waiting, logging in or listening", async () => {
  for (const mode of ["waiting", "logging in", "listening"]) {
    const g = await listenTo((socket) => {
      if (mode === "waiting") socket.destroy();
      if (mode === "listening") socket.write(ACCEPTED);
    });
    try {
      await until(() => (mode === "listening" ? g.listener.connected() : g.at.length === 1));
      if (mode === "waiting") await until(() => g.open.size === 0);
      g.listener.stop();
      const before = g.at.length;
      await quiet(250);
      assert.equal(g.at.length, before, mode);
      assert.equal(g.open.size, 0, mode);
      assert.equal(g.listener.connected(), false, mode);
    } finally {
      g.close();
    }
  }
});

test("each clinic has its own span: Turek span 2, Poddębice span 3, unless set otherwise", () => {
  const base = { TG200_HOST: "gw", TG200_USERNAME: "api", TG200_SECRET: "pw" };
  const config = tg200FromEnv(base)!;
  assert.deepEqual(config.siteSpans, { turek: 2, poddebice: 3 });
  // docker compose passes an unset variable as an empty one.
  assert.deepEqual(tg200FromEnv({ ...base, TG200_SITE_SPANS: "" })!.siteSpans, { turek: 2, poddebice: 3 });
  assert.equal(spanFor(config, { siteId: "turek" }), 2);
  assert.equal(spanFor(config, { siteId: "poddebice" }), 3);
  assert.equal(spanFor({ ...config, span: 5 }, { siteId: null }), 5);
  assert.equal(spanFor({ ...config, span: 5 }, { siteId: "inny" }), 5);
  assert.deepEqual(tg200FromEnv({ ...base, TG200_SITE_SPANS: "turek:2, poddebice:1, zly:x" })!.siteSpans, { turek: 2, poddebice: 1 });
  assert.deepEqual(parseSiteSpans(""), {});
});
