// The one failure fingerprint of Kheira, and the short content hashes of a skill run (card t_6470d3e5, v1.1.0 C12 / V6:
// docs/78-v110-design.md 5.1 and 5.4 point 1). Later warning grouping reuses failureFingerprint byte for byte; never add a
// second copy of it. Not exported from index.ts (this card does not own it): import "../../aux-sdk/src/fingerprint.ts".
//
// Ported from Hermes Agent v1.0 (MIT License, Copyright (c) Nous Research): agent/learning_graph.py memory_fingerprint
// (the content is the identity: sha256 of the stripped text, first 12 hex) -> hash12. The error text normalising and the
// skill hash strip are Kheira's (the strip is mission/src/learn/skillfile.ts repairedText, line ~180: the Test run,
// Steps version, Tool way and Direct way lines). Error text is masked with the one K2 module (./redact.ts) first, so a
// secret never reaches the normalised text or the hash input.

import { createHash } from "node:crypto";
import { redactSensitiveText } from "./redact.ts";

/** Hermes memory_fingerprint: 12 hex of sha256 over the trimmed text. */
export function hash12(text: string): string {
  return createHash("sha256").update(text.trim(), "utf8").digest("hex").slice(0, 12);
}

/** Normalised error text keeps at most this many characters. */
export const FP_TEXT_MAX = 200;

const URL_RE = /\b(?:[a-z][a-z0-9+.-]*:\/\/|www\.)[^\s"'`<>()]+/gi;
const QUOTED_RE = /"[^"\n]*"|'[^'\n]*'|`[^`\n]*`|“[^”\n]*”|‘[^’\n]*’/g;
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ISO_TIME_RE = /\b\d{4}-\d{2}-\d{2}(?:[t ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:z|[+-]\d{2}:?\d{2})?)?\b/gi;
const CLOCK_RE = /\b\d{1,2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:\s?[ap]m)?\b/gi;
// an id: a word of 6+ characters with a digit in it (hex ids, req_8f3a2b, ab12cd34), or 8+ hex characters
const ID_RE = /\b(?=[\w-]*\d)[\w-]{6,}\b|\b[0-9a-f]{8,}\b/gi;
const NUMBER_RE = /\d+(?:[.,]\d+)*/g;

/**
 * Error text as the fingerprint sees it: masked (K2), lowercase; urls, quoted values, ids, times and numbers -> "#";
 * runs of "#" joined, spaces collapsed; at most 200 characters. Two failures that differ only in such values are the same.
 */
export function normaliseErrorText(text: string): string {
  let t = redactSensitiveText(String(text ?? "")).toLowerCase();
  t = t.replace(URL_RE, "#").replace(QUOTED_RE, "#").replace(UUID_RE, "#").replace(ISO_TIME_RE, "#").replace(CLOCK_RE, "#");
  t = t.replace(ID_RE, "#").replace(NUMBER_RE, "#");
  t = t.replace(/#(?:[\s:.,/_-]*#)+/g, "#").replace(/\s+/g, " ").trim();
  return t.slice(0, FP_TEXT_MAX);
}

export interface FailureKey {
  skill: string;
  error_code?: string | null;
  /** failed_step.index; absent = the run failed outside a step. */
  step_index?: number | null;
  error_text?: string | null;
}

/**
 * Design 5.4 point 1: fp = 12 hex of sha256 over skill, error_code, failed_step.index and the normalised error text.
 * Identical failures share one fp, so the projection keeps one group row with a count instead of one row per run.
 */
export function failureFingerprint(k: FailureKey): string {
  const step = typeof k.step_index === "number" && Number.isFinite(k.step_index) ? String(k.step_index) : "";
  return hash12([k.skill, k.error_code ?? "", step, normaliseErrorText(k.error_text ?? "")].join("\u001f"));
}

/** Status lines of a learned skill file that a test, a repair or a tool way rewrite (skillfile.ts repairedText). */
const STATUS_LINE_RE = /^(?:Test run|Steps version|Tool way|Direct way): .*(?:\r?\n)*/gm;
/** The JSON block of a learned skill (skillfile.ts JSON_FENCE). */
const JSON_BLOCK_RE = /(```json trellis-learned\r?\n)([^\n]*)(\r?\n```)/g;

/**
 * Design 5.1 skill_hash: 12 hex over the skill text. A learned skill drops its status lines and the `test` field of its JSON
 * block first, so a new test result (skillfile.ts testPatches) does not change the hash; a step edit does. A text skill
 * (SKILL.md) is hashed as it is.
 */
export function skillHash(text: string, kind: "learned" | "text" = "learned"): string {
  if (kind === "text") return createHash("sha256").update(text, "utf8").digest("hex").slice(0, 12);
  let t = text.replace(/\r\n/g, "\n").replace(STATUS_LINE_RE, "");
  t = t.replace(JSON_BLOCK_RE, (m, open: string, json: string, close: string) => {
    try {
      const data = JSON.parse(json) as Record<string, unknown>;
      if (data === null || typeof data !== "object" || Array.isArray(data)) return m;
      const rest = { ...data };
      delete rest.test;
      return `${open}${JSON.stringify(rest)}${close}`;
    } catch {
      return m;
    }
  });
  return hash12(t);
}

/** Design 5.1 page_sig: 12 hex over the sorted role+name list of a page. */
export function pageSig(elements: readonly { role?: string; name?: string }[]): string {
  return hash12(
    elements
      .map((e) => `${e.role ?? ""}\u001f${e.name ?? ""}`)
      .sort()
      .join("\n"),
  );
}

/** Design 5.1 inputs_hash: 12 hex over sorted input names and values. The values themselves are never stored. */
export function inputsHash(inputs: Readonly<Record<string, unknown>>): string {
  return hash12(
    Object.keys(inputs)
      .sort()
      .map((k) => `${k}\u001f${typeof inputs[k] === "string" ? inputs[k] : JSON.stringify(inputs[k] ?? null)}`)
      .join("\n"),
  );
}
