import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { base32Decode, base32Encode, decryptSecret, encryptSecret, inTrustedNetwork, matchTotp, totpCode } from "./totp.js";

test("TOTP matches the RFC 6238 test vector", () => {
  const secret = base32Encode(Buffer.from("12345678901234567890"));
  // T = 59 s → step 1, expected 94287082 (8 digits) → last 6 digits 287082.
  assert.equal(totpCode(secret, 1), "287082");
  assert.equal(base32Decode(secret).toString(), "12345678901234567890");
});

test("a code is accepted one step either side and never at or before the last used step", () => {
  const secret = base32Encode(randomBytes(20));
  const nowMs = 1_800_000_000_000;
  const step = Math.floor(nowMs / 30_000);
  assert.equal(matchTotp(secret, totpCode(secret, step - 1), { nowMs }), step - 1);
  assert.equal(matchTotp(secret, totpCode(secret, step + 1), { nowMs }), step + 1);
  assert.equal(matchTotp(secret, totpCode(secret, step - 2), { nowMs }), null);
  assert.equal(matchTotp(secret, totpCode(secret, step), { nowMs, lastStep: step }), null);
  assert.equal(matchTotp(secret, "12 34", { nowMs }), null);
});

test("secrets are encrypted and tamper-evident", () => {
  const key = randomBytes(32);
  const stored = encryptSecret(key, "JBSWY3DPEHPK3PXP");
  assert.equal(decryptSecret(key, stored), "JBSWY3DPEHPK3PXP");
  assert.throws(() => decryptSecret(randomBytes(32), stored));
});

test("only clinic addresses can be trusted, minus the excluded ones", () => {
  assert.equal(inTrustedNetwork("192.168.1.50", ["192.168.1.0/24"]), true);
  assert.equal(inTrustedNetwork("::ffff:192.168.1.50", ["192.168.1.0/24"]), true);
  assert.equal(inTrustedNetwork("192.168.1.1", ["192.168.1.0/24"], ["192.168.1.1"]), false);
  assert.equal(inTrustedNetwork("10.0.0.6", ["192.168.1.0/24"]), false);
  assert.equal(inTrustedNetwork("192.168.1.50", []), false);
});
