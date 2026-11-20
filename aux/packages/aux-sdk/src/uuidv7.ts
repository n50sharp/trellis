// Small local RFC 9562 UUIDv7 generator using node:crypto.
// Specification references:
// - docs/spec/05-design.md section 1 (Conventions: UUIDv7 for event/request ids)
// - docs/spec/05-design.md section 2.2 & 5.2 (idempotent request_id per call)

import crypto from "node:crypto";

const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

/**
 * Stateful monotonic RFC 9562 UUIDv7 generator.
 * Uses a 48-bit Unix millisecond timestamp, a 12-bit sub-millisecond monotonic counter
 * seeded with 11 random bits on each new millisecond, and 62 bits of random data.
 */
export class UuidV7Generator {
  private lastMs = 0;
  private seq = 0;

  next(nowMs = Date.now()): string {
    const rand = crypto.randomBytes(10);

    if (nowMs > this.lastMs) {
      this.lastMs = nowMs;
      // Seed 12-bit monotonic counter with an 11-bit random value so there is room to increment.
      this.seq = ((rand[0] << 8) | rand[1]) & 0x07ff;
    } else {
      this.seq = (this.seq + 1) & 0x0fff;
      if (this.seq === 0) {
        // Counter wrapped within the same millisecond; advance logical millisecond.
        this.lastMs += 1;
      }
    }

    const ts = BigInt(this.lastMs);
    const b0 = Number((ts >> 40n) & 0xffn);
    const b1 = Number((ts >> 32n) & 0xffn);
    const b2 = Number((ts >> 24n) & 0xffn);
    const b3 = Number((ts >> 16n) & 0xffn);
    const b4 = Number((ts >> 8n) & 0xffn);
    const b5 = Number(ts & 0xffn);

    // Version 7 (0111) + high 4 bits of 12-bit counter.
    const b6 = 0x70 | ((this.seq >> 8) & 0x0f);
    const b7 = this.seq & 0xff;

    // Variant 10xx + 62 bits of random data.
    const b8 = 0x80 | (rand[2] & 0x3f);
    const b9 = rand[3];
    const b10 = rand[4];
    const b11 = rand[5];
    const b12 = rand[6];
    const b13 = rand[7];
    const b14 = rand[8];
    const b15 = rand[9];

    return (
      HEX_TABLE[b0] +
      HEX_TABLE[b1] +
      HEX_TABLE[b2] +
      HEX_TABLE[b3] +
      "-" +
      HEX_TABLE[b4] +
      HEX_TABLE[b5] +
      "-" +
      HEX_TABLE[b6] +
      HEX_TABLE[b7] +
      "-" +
      HEX_TABLE[b8] +
      HEX_TABLE[b9] +
      "-" +
      HEX_TABLE[b10] +
      HEX_TABLE[b11] +
      HEX_TABLE[b12] +
      HEX_TABLE[b13] +
      HEX_TABLE[b14] +
      HEX_TABLE[b15]
    );
  }
}

const defaultGenerator = new UuidV7Generator();

export function generateUuidV7(): string {
  return defaultGenerator.next();
}
