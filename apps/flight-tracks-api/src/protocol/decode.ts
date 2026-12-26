import {
  TRK1_FLAG_COLUMNAR,
  TRK1_FLIGHT_BYTES,
  TRK1_HEADER_BYTES,
  TRK1_MAGIC,
  TRK1_VERSION,
  type EncodedFlight,
  type TrackPayload,
} from "./types.js";

export function decodeTrackPayload(buf: Buffer): TrackPayload {
  if (buf.byteLength < TRK1_HEADER_BYTES) {
    throw new Error("buffer too short for TRK1 header");
  }

  let o = 0;
  const magic = buf.readUInt32LE(o); o += 4;
  if (magic !== TRK1_MAGIC) throw new Error(`bad magic 0x${magic.toString(16)}`);

  const version = buf.readUInt16LE(o); o += 2;
  if (version !== TRK1_VERSION) throw new Error(`unsupported version ${version}`);

  const flags = buf.readUInt16LE(o); o += 2;
  if ((flags & TRK1_FLAG_COLUMNAR) === 0) throw new Error("columnar flag required");

  const windowOrigin = buf.readDoubleLE(o); o += 8;
  const flightCount = buf.readUInt32LE(o); o += 4;
  const sampleCount = buf.readUInt32LE(o); o += 4;
  o += 8;

  const need =
    TRK1_HEADER_BYTES + flightCount * TRK1_FLIGHT_BYTES + sampleCount * 16;
  if (buf.byteLength < need) {
    throw new Error(`truncated payload: need ${need}, got ${buf.byteLength}`);
  }

  const flights: EncodedFlight[] = [];
  for (let i = 0; i < flightCount; i++) {
    const id = buf.readUInt32LE(o); o += 4;
    const sampleOffset = buf.readUInt32LE(o); o += 4;
    const sampleCountF = buf.readUInt32LE(o); o += 4;
    const tStart = buf.readFloatLE(o); o += 4;
    const tEnd = buf.readFloatLE(o); o += 4;
    o += 4;
    flights.push({ id, sampleOffset, sampleCount: sampleCountF, tStart, tEnd });
  }

  // Copied, not viewed: `buf` may sit at any alignment and may be reused by its owner.
  // The bytes go over as they are, so this needs a little-endian machine, like the format.
  const readColumn = () => {
    const column = new Float32Array(sampleCount);
    o += buf.copy(new Uint8Array(column.buffer), 0, o, o + sampleCount * 4);
    return column;
  };
  const time = readColumn();
  const lon = readColumn();
  const lat = readColumn();
  const alt = readColumn();

  return { windowOrigin, flights, time, lon, lat, alt };
}
