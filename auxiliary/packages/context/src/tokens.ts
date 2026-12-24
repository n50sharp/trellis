// Token estimate, canonical JSON and hashing helpers (docs/spec/05-design.md 6.1; E08-S02 prefix hash).
import { createHash } from "node:crypto";
import type { Message, TokenCounter } from "./types.ts";

/** Default estimate: 4 characters per token, rounded up. Replaceable through the compiler options. */
export const estimateTokens: TokenCounter = (text) => Math.ceil(text.length / 4);

/** JSON with object keys sorted at every level, so map iteration order never reaches the bytes. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortValue(value));
}

function sortValue(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortValue);
  if (v !== null && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(v as Record<string, unknown>).sort()) {
      const x = (v as Record<string, unknown>)[k];
      if (x !== undefined) out[k] = sortValue(x);
    }
    return out;
  }
  return v;
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/** Plain text of a Pi message (text blocks, tool call names and arguments). */
export function messageText(m: Message): string {
  const c = (m as { content: unknown }).content;
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  const parts: string[] = [];
  for (const b of c as Array<Record<string, unknown>>) {
    if (b.type === "text") parts.push(String(b.text ?? ""));
    else if (b.type === "thinking") parts.push(String(b.thinking ?? ""));
    else if (b.type === "toolCall") parts.push(`${String(b.name)} ${canonicalJson(b.arguments ?? {})}`);
  }
  return parts.join("\n");
}

export function messageTokens(m: Message, count: TokenCounter): number {
  return count(messageText(m));
}

/** Longest prefix of `text` with at most `tokens` tokens (binary search, works with any counter). */
export function headByTokens(text: string, tokens: number, count: TokenCounter): string {
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (count(text.slice(0, mid)) <= tokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(0, lo);
}

/** Longest suffix of `text` with at most `tokens` tokens. */
export function tailByTokens(text: string, tokens: number, count: TokenCounter): string {
  let lo = 0;
  let hi = text.length;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (count(text.slice(text.length - mid)) <= tokens) lo = mid;
    else hi = mid - 1;
  }
  return text.slice(text.length - lo);
}
