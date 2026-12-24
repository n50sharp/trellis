// Monotonic sortable ULID-like checkpoint IDs: cp_<26-char Crockford Base32>.

import { randomBytes } from "node:crypto";

const CROCKFORD = "0123456789abcdefghjkmnpqrstvwxyz";
const CHECKPOINT_ID_RE = /^cp_[0-9a-zA-Z]{10,64}$/;

let lastTime = -1;
const lastRand = new Uint8Array(10);

function encodeTime(ms: number): string {
  let t = Math.max(0, Math.floor(ms));
  let out = "";
  for (let i = 0; i < 10; i++) {
    out = CROCKFORD[t % 32]! + out;
    t = Math.floor(t / 32);
  }
  return out;
}

function encodeRandom80(bytes: Uint8Array): string {
  // Encode 10 bytes (80 bits) as 16 base32 chars (5 bits each).
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (let i = 0; i < 10; i++) {
    buffer = (buffer << 8) | bytes[i]!;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD[(buffer >>> bits) & 0x1f]!;
    }
  }
  return out;
}

function increment80(bytes: Uint8Array): boolean {
  for (let i = bytes.length - 1; i >= 0; i--) {
    if (bytes[i]! < 255) {
      bytes[i] = bytes[i]! + 1;
      return true;
    }
    bytes[i] = 0;
  }
  return false;
}

export function generateCheckpointId(nowMs: number = Date.now()): string {
  let ms = Math.max(0, Math.floor(nowMs));
  if (ms <= lastTime) {
    ms = lastTime;
    if (!increment80(lastRand)) {
      ms += 1;
      lastTime = ms;
      lastRand.set(randomBytes(10));
    }
  } else {
    lastTime = ms;
    lastRand.set(randomBytes(10));
  }
  return `cp_${encodeTime(ms)}${encodeRandom80(lastRand)}`;
}

export function isValidCheckpointId(id: string): boolean {
  return typeof id === "string" && CHECKPOINT_ID_RE.test(id);
}
