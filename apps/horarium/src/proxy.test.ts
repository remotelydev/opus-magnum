import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { FastifyInstance } from "fastify";
import { buildApp } from "./app.js";
import type { Db } from "./db.js";
import { freshDb, TEST_DATABASE_URL } from "./test-db.js";

const CADDY = "172.30.90.10";

describe("behind the HTTPS proxy", { skip: TEST_DATABASE_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: Db;
  let app: FastifyInstance;

  const allowed = async (remoteAddress: string, forwardedFor?: string) => {
    const res = await app.inject({
      method: "GET",
      url: "/api/auth/register",
      remoteAddress,
      headers: forwardedFor ? { "x-forwarded-for": forwardedFor } : {},
    });
    return res.json().allowed as boolean;
  };

  before(async () => {
    db = await freshDb();
    app = buildApp(db, {
      twoFactor: { key: randomBytes(32), trustedNetworks: ["192.168.1.0/24", "198.51.100.20"], trustedExclude: ["192.168.1.1"] },
      trustProxy: CADDY,
    });
  });

  after(async () => {
    await app.close();
    await db.end();
  });

  test("the proxy passes on the clinic computer's own address", async () => {
    assert.equal(await allowed(CADDY, "192.168.1.50"), true);
    assert.equal(await allowed(CADDY, "10.0.0.6"), false, "the VPN stays the VPN behind the proxy");
  });

  test("through the tunnel: the internet is not the clinic, the other clinic's fixed IP is", async () => {
    assert.equal(await allowed(CADDY, "203.0.113.7"), false);
    assert.equal(await allowed(CADDY, "198.51.100.20"), true);
  });

  test("nobody else can pretend to be a clinic computer", async () => {
    assert.equal(await allowed("10.0.0.6", "192.168.1.50"), false);
    assert.equal(await allowed("172.30.90.11", "192.168.1.50"), false);
    assert.equal(await allowed("192.168.1.50"), true, "direct access on the old port still works");
  });
});
