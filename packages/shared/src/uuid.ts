/**
 * RFC 9562 UUIDv7 generator and validators (universal: Node 22+ & Browser Web Crypto).
 * Guarantees monotonic ordering within the same millisecond.
 */

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_V7_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const HEX_TABLE: string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, '0'),
);

let lastTimestampMs = 0;
let sequenceCounter = 0;

export function generateUuidV7(nowMs: number = Date.now()): string {
  let ts = Math.trunc(nowMs);
  if (ts < 0) {
    throw new RangeError('Timestamp for UUIDv7 must be non-negative');
  }

  const bytes = new Uint8Array(16);
  globalThis.crypto.getRandomValues(bytes);

  if (ts <= lastTimestampMs) {
    ts = lastTimestampMs;
    sequenceCounter = (sequenceCounter + 1) & 0x0fff;
    if (sequenceCounter === 0) {
      ts += 1;
      lastTimestampMs = ts;
    }
  } else {
    lastTimestampMs = ts;
    // Seed 12-bit sub-millisecond counter from random bytes
    sequenceCounter = (((bytes[6] ?? 0) & 0x0f) << 8) | (bytes[7] ?? 0);
  }

  // 48-bit big-endian Unix timestamp in milliseconds
  bytes[0] = Math.floor(ts / 0x10000000000) & 0xff;
  bytes[1] = Math.floor(ts / 0x100000000) & 0xff;
  bytes[2] = (ts >>> 24) & 0xff;
  bytes[3] = (ts >>> 16) & 0xff;
  bytes[4] = (ts >>> 8) & 0xff;
  bytes[5] = ts & 0xff;

  // Version 7 (0111) + 12-bit monotonic sequence
  bytes[6] = 0x70 | ((sequenceCounter >>> 8) & 0x0f);
  bytes[7] = sequenceCounter & 0xff;

  // Variant RFC 4122/9562 (10xx)
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;

  return (
    HEX_TABLE[bytes[0]!]! +
    HEX_TABLE[bytes[1]!]! +
    HEX_TABLE[bytes[2]!]! +
    HEX_TABLE[bytes[3]!]! +
    '-' +
    HEX_TABLE[bytes[4]!]! +
    HEX_TABLE[bytes[5]!]! +
    '-' +
    HEX_TABLE[bytes[6]!]! +
    HEX_TABLE[bytes[7]!]! +
    '-' +
    HEX_TABLE[bytes[8]!]! +
    HEX_TABLE[bytes[9]!]! +
    '-' +
    HEX_TABLE[bytes[10]!]! +
    HEX_TABLE[bytes[11]!]! +
    HEX_TABLE[bytes[12]!]! +
    HEX_TABLE[bytes[13]!]! +
    HEX_TABLE[bytes[14]!]! +
    HEX_TABLE[bytes[15]!]!
  );
}

export function isValidUuid(value: string): boolean {
  return UUID_REGEX.test(value);
}

export function isValidUuidV7(value: string): boolean {
  return UUID_V7_REGEX.test(value);
}

export function extractUuidV7TimestampMs(uuid: string): number {
  if (!isValidUuidV7(uuid)) {
    throw new RangeError(`Invalid UUIDv7: ${uuid}`);
  }
  const hex = uuid.replace(/-/g, '').slice(0, 12);
  return Number.parseInt(hex, 16);
}
