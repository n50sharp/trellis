// Local RFC 9562 UUIDv7 generator using node:crypto (keeps @trellis/fleet minion free of runtime deps; copy of @trellis/scheduler).

import crypto from "node:crypto";

const HEX_TABLE: readonly string[] = Array.from({ length: 256 }, (_, i) =>
  i.toString(16).padStart(2, "0"),
);

export class UuidV7Generator {
  #lastMs = 0;
  #seq = 0;

  next(nowMs = Date.now()): string {
    const rand = crypto.randomBytes(10);

    if (nowMs > this.#lastMs) {
      this.#lastMs = nowMs;
      this.#seq = ((rand[0]! << 8) | rand[1]!) & 0x07ff;
    } else {
      this.#seq = (this.#seq + 1) & 0x0fff;
      if (this.#seq === 0) {
        this.#lastMs += 1;
      }
    }

    const ts = BigInt(this.#lastMs);
    const b0 = Number((ts >> 40n) & 0xffn);
    const b1 = Number((ts >> 32n) & 0xffn);
    const b2 = Number((ts >> 24n) & 0xffn);
    const b3 = Number((ts >> 16n) & 0xffn);
    const b4 = Number((ts >> 8n) & 0xffn);
    const b5 = Number(ts & 0xffn);

    const b6 = 0x70 | ((this.#seq >> 8) & 0x0f);
    const b7 = this.#seq & 0xff;

    const b8 = 0x80 | (rand[2]! & 0x3f);
    const b9 = rand[3]!;
    const b10 = rand[4]!;
    const b11 = rand[5]!;
    const b12 = rand[6]!;
    const b13 = rand[7]!;
    const b14 = rand[8]!;
    const b15 = rand[9]!;

    return (
      HEX_TABLE[b0]! +
      HEX_TABLE[b1]! +
      HEX_TABLE[b2]! +
      HEX_TABLE[b3]! +
      "-" +
      HEX_TABLE[b4]! +
      HEX_TABLE[b5]! +
      "-" +
      HEX_TABLE[b6]! +
      HEX_TABLE[b7]! +
      "-" +
      HEX_TABLE[b8]! +
      HEX_TABLE[b9]! +
      "-" +
      HEX_TABLE[b10]! +
      HEX_TABLE[b11]! +
      HEX_TABLE[b12]! +
      HEX_TABLE[b13]! +
      HEX_TABLE[b14]! +
      HEX_TABLE[b15]!
    );
  }
}

const defaultGenerator = new UuidV7Generator();

export function generateUuidV7(nowMs = Date.now()): string {
  return defaultGenerator.next(nowMs);
}
