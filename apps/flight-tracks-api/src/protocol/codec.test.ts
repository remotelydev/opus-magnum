import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeTrackPayload } from "./decode.js";
import { encodeTrackPayload } from "./encode.js";
import {
  TRK1_FLIGHT_BYTES,
  TRK1_HEADER_BYTES,
  TRK1_MAGIC,
  type EncodedFlight,
  type TrackPayload,
} from "./types.js";

const COLUMNS = ["time", "lon", "lat", "alt"] as const;

/** The format written one number at a time, straight from PROTOCOL.md. */
function referenceEncode(p: TrackPayload): Buffer {
  const n = p.time.length;
  const buf = Buffer.alloc(TRK1_HEADER_BYTES + p.flights.length * TRK1_FLIGHT_BYTES + n * 16);
  buf.writeUInt32LE(TRK1_MAGIC, 0);
  buf.writeUInt16LE(1, 4);
  buf.writeUInt16LE(1, 6);
  buf.writeDoubleLE(p.windowOrigin, 8);
  buf.writeUInt32LE(p.flights.length, 16);
  buf.writeUInt32LE(n, 20);
  let o = TRK1_HEADER_BYTES;
  for (const f of p.flights) {
    buf.writeUInt32LE(f.id, o);
    buf.writeUInt32LE(f.sampleOffset, o + 4);
    buf.writeUInt32LE(f.sampleCount, o + 8);
    buf.writeFloatLE(f.tStart, o + 12);
    buf.writeFloatLE(f.tEnd, o + 16);
    o += TRK1_FLIGHT_BYTES;
  }
  for (const name of COLUMNS) {
    for (const v of p[name]) {
      buf.writeFloatLE(v, o);
      o += 4;
    }
  }
  return buf;
}

function referenceColumn(buf: Buffer, flightCount: number, n: number, index: number): Float32Array {
  const start = TRK1_HEADER_BYTES + flightCount * TRK1_FLIGHT_BYTES + index * n * 4;
  return Float32Array.from({ length: n }, (_, i) => buf.readFloatLE(start + i * 4));
}

function bytes(column: Float32Array): Buffer {
  return Buffer.from(column.buffer, column.byteOffset, column.byteLength);
}

function payload(flightCount: number, perFlight: number): TrackPayload {
  const n = flightCount * perFlight;
  const flights: EncodedFlight[] = Array.from({ length: flightCount }, (_, i) => ({
    id: i + 1,
    sampleOffset: i * perFlight,
    sampleCount: perFlight,
    tStart: i * 0.5,
    tEnd: i * 0.5 + perFlight,
  }));
  const column = (scale: number, from: number) =>
    Float32Array.from({ length: n }, (_, i) => from + ((i * 7919) % 10007) * scale);
  return {
    windowOrigin: 1_766_700_000.25,
    flights,
    time: column(0.37, -3600),
    lon: column(0.0359, -180),
    lat: column(0.0179, -90),
    alt: column(1.21, 0),
  };
}

/** Both directions against the reference, by bytes (so NaN and -0 count too). */
function check(p: TrackPayload): void {
  const expected = referenceEncode(p);
  assert.ok(encodeTrackPayload(p).equals(expected), "encoded bytes differ");

  const decoded = decodeTrackPayload(expected);
  assert.equal(decoded.windowOrigin, p.windowOrigin);
  assert.deepEqual(decoded.flights, p.flights);
  COLUMNS.forEach((name, index) => {
    const reference = referenceColumn(expected, p.flights.length, p.time.length, index);
    assert.equal(decoded[name].length, p.time.length);
    assert.ok(bytes(decoded[name]).equals(bytes(reference)), `${name} differs`);
  });
}

const fromBits = (bits: number[]) => new Float32Array(Uint32Array.from(bits).buffer);

test("empty, one sample, many flights", () => {
  check(payload(0, 0));
  check(payload(3, 0));
  check(payload(1, 1));
  check(payload(3000, 12));
});

test("more than 20 MB", () => {
  const p = payload(3000, 450);
  assert.ok(encodeTrackPayload(p).byteLength > 20_000_000);
  check(p);
});

test("Infinity, -0, subnormals and quiet NaN payloads", () => {
  const special = fromBits([
    0x7f800000, 0xff800000, 0x80000000, 0x00000000, 0x00000001, 0x807fffff, 0x7f7fffff,
    0x7fc00000, 0x7fc12345, 0xffc54321,
  ]);
  check({
    windowOrigin: 0,
    flights: [],
    time: special,
    lon: special.slice().reverse(),
    lat: special,
    alt: special.slice().reverse(),
  });
});

test("signalling NaN keeps its exact bits", () => {
  // Reading it as a number, as the reference does, may set the quiet bit.
  const nan = fromBits([0x7f800001, 0xffa00001]);
  const p = { windowOrigin: 0, flights: [], time: nan, lon: nan, lat: nan, alt: nan };
  const decoded = decodeTrackPayload(encodeTrackPayload(p));
  for (const name of COLUMNS) assert.ok(bytes(decoded[name]).equals(bytes(nan)));
});

test("a message at any offset, with trailing bytes", () => {
  const p = payload(2, 5);
  const message = referenceEncode(p);
  for (let offset = 0; offset < 8; offset++) {
    const backing = Buffer.alloc(message.length + 16, 0xaa);
    message.copy(backing, offset);
    const decoded = decodeTrackPayload(backing.subarray(offset));
    assert.deepEqual(decoded, p);
  }
});

test("columns that are part of a larger array", () => {
  const large = Float32Array.from({ length: 40 }, (_, i) => i + 0.1);
  check({
    windowOrigin: 1,
    flights: [],
    time: large.subarray(3, 10),
    lon: large.subarray(10, 17),
    lat: large.subarray(0, 7),
    alt: large.subarray(33, 40),
  });
});

test("neither side shares memory with its input", () => {
  const p = payload(2, 5);
  const message = encodeTrackPayload(p);
  const decoded = decodeTrackPayload(message);
  message.fill(0xff);
  assert.deepEqual(decoded, p);
  for (const name of COLUMNS) {
    assert.equal(decoded[name].byteOffset, 0);
    assert.equal(decoded[name].buffer.byteLength, p.time.length * 4);
  }

  const second = encodeTrackPayload(p);
  const before = Buffer.from(second);
  for (const name of COLUMNS) p[name].fill(0);
  assert.ok(second.equals(before));
});

test("errors keep their messages", () => {
  const p = payload(2, 5);
  const message = referenceEncode(p);
  const need = message.length;
  const changed = (change: (b: Buffer) => void) => {
    const copy = Buffer.from(message);
    change(copy);
    return () => decodeTrackPayload(copy);
  };

  assert.throws(() => decodeTrackPayload(message.subarray(0, 31)), {
    message: "buffer too short for TRK1 header",
  });
  for (const got of [TRK1_HEADER_BYTES, need - 1]) {
    assert.throws(() => decodeTrackPayload(message.subarray(0, got)), {
      message: `truncated payload: need ${need}, got ${got}`,
    });
  }
  assert.throws(changed((b) => b.writeUInt32LE(0xdeadbeef, 0)), { message: "bad magic 0xdeadbeef" });
  assert.throws(changed((b) => b.writeUInt16LE(2, 4)), { message: "unsupported version 2" });
  assert.throws(changed((b) => b.writeUInt16LE(0, 6)), { message: "columnar flag required" });
  for (const name of ["lon", "lat", "alt"] as const) {
    assert.throws(() => encodeTrackPayload({ ...p, [name]: new Float32Array(9) }), {
      message: "SoA column length mismatch",
    });
  }
});
