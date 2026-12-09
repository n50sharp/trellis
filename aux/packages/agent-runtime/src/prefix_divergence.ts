// C7 (Kheira v1.1.0, M3, docs/78-v110-design.md section 1 M3 point 4 and section 2 C7):
// Where a provider request stopped extending the previous one: a closed name for the first piece that changed.
//
// Reused, not invented:
// - Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research) agent/prompt_cache_lifecycle/divergence.py
//   (`request_pieces`, `diverged_at`) -> `requestPieces`, `divergedAt`.
import { createHash } from "node:crypto";

const HEAD_KEYS: ReadonlyArray<readonly [string, string]> = [
  ["tools", "tools"],
  ["toolConfig", "tools"],
  ["system", "system"],
  ["instructions", "system"],
];

const BODY_KEYS: readonly string[] = ["messages", "input"];

const ITEM_KINDS: Record<string, string> = {
  system: "system",
  developer: "system",
  user: "user",
  assistant: "assistant",
  tool: "tool",
  toolResult: "tool",
  function_call: "assistant",
  reasoning: "assistant",
  function_call_output: "tool",
};

export type Piece = readonly [kind: string, digest: string];
export type Pieces = readonly Piece[];

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A cache breakpoint: an Anthropic `cache_control` marker or a Bedrock `cachePoint` block. */
function isMarker(key: string, value: unknown): boolean {
  return (
    isPlainObject(value) &&
    ((key === "cache_control" && value.type === "ephemeral") ||
      (key === "cachePoint" && "type" in value))
  );
}

/** The value as the provider renders it: no breakpoint markers, a lone text part read as its text, sorted keys. */
function rendered(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value
      .filter((v) => {
        if (!isPlainObject(v)) return true;
        const entries = Object.entries(v);
        return !(entries.length > 0 && entries.every(([k, x]) => isMarker(k, x)));
      })
      .map(rendered);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(value).sort()) {
      const v = value[k];
      if (v === undefined || isMarker(k, v)) continue;
      out[k] = rendered(v);
    }
    const content = out.content;
    if (Array.isArray(content) && content.length === 1) {
      const part = content[0];
      if (
        isPlainObject(part) &&
        Object.keys(part).length === 2 &&
        part.type === "text" &&
        typeof part.text === "string"
      ) {
        out.content = part.text;
      }
    }
    return out;
  }
  return value;
}

function digest(value: unknown): string {
  const raw = JSON.stringify(rendered(value)) ?? "null";
  return createHash("blake2b512").update(raw, "utf8").digest().subarray(0, 16).toString("hex");
}

function hasValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainObject(value)) return Object.keys(value).length > 0;
  return true;
}

function itemKind(item: unknown): string {
  if (!isPlainObject(item)) return "other";
  const kind = item.role ?? item.type;
  return typeof kind === "string" ? (ITEM_KINDS[kind] ?? "other") : "other";
}

/** The request in prefix order as `[kind, digest]`; pieces the request does not carry are left out. */
export function requestPieces(apiKwargs: Record<string, unknown>): Pieces {
  const pieces: Piece[] = [["model", digest(apiKwargs.model ?? apiKwargs.modelId ?? null)]];
  for (const [key, kind] of HEAD_KEYS) {
    if (hasValue(apiKwargs[key])) {
      pieces.push([kind, digest(apiKwargs[key])]);
    }
  }
  for (const key of BODY_KEYS) {
    const items = apiKwargs[key];
    if (Array.isArray(items)) {
      for (const item of items) {
        pieces.push([itemKind(item), digest(item)]);
      }
    }
  }
  return pieces;
}

/**
 * The kind of the first previous piece `current` lost: `"none"` while it extends `previous`,
 * `"truncated"` when it is shorter, `"unknown"` with nothing to compare against.
 */
export function divergedAt(previous: Pieces | null | undefined, current: Pieces): string {
  if (!previous || previous.length === 0) return "unknown";
  for (let i = 0; i < previous.length; i++) {
    if (i >= current.length) return "truncated";
    const before = previous[i]!;
    const after = current[i]!;
    if (after[0] !== before[0] || after[1] !== before[1]) {
      return before[0];
    }
  }
  return "none";
}
