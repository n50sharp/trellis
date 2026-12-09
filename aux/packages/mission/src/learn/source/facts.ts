// R134 SRC-1: Shared types and redaction helper for reading an app's code folder safely.
// Design: docs/design/2026-12-06-r134-use-source-code.md (sections 3.1-3.3, card 5 of section 7).
import { secretText } from "../../../../aux-sdk/src/redact.ts";

export type IntakeFileKind = "code" | "env_example" | "doc";
export type IntakeCapReason = "max_files" | "max_bytes" | "max_time";

export interface IntakeFile {
  relPath: string;
  bytes: number;
  kind: IntakeFileKind;
  content: string;
}

export interface IntakeStats {
  totalFiles: number;
  totalBytes: number;
  skippedDeny: number;
  skippedOther: number;
  ms: number;
}

export interface IntakeStoppedReason {
  cap: IntakeCapReason;
  message: string;
}

export interface IntakeResult {
  ok: boolean;
  root: string;
  files: IntakeFile[];
  envKeys: string[];
  stats: IntakeStats;
  stoppedReason?: IntakeStoppedReason;
  error?: string;
}

export interface ToolFact {
  name: string;
  title?: string;
  description?: string;
  kind: "read" | "change";
  /** The source SAYS it only reads (kind "query" or readOnlyHint true); without it "read" is only the extractor's default. */
  declaredRead?: boolean;
  inputSchema?: Record<string, unknown>;
  requires?: string[];
  sourceFile: string;
}

export interface LiveToolCheck {
  liveTools: string[];
  matched: string[];
  sourceOnly: string[];
  liveOnly: string[];
  unavailableReasons: Record<string, string[]>;
}

export interface AddressKeyFact {
  key: string;
  source: "hash" | "search" | "router";
  defaultValue?: string;
  enumValues?: string[];
  sourceFile: string;
}

export interface RouteFact {
  method: "GET";
  path: string;
  sourceFile: string;
}

export interface FetchFact {
  method: "GET";
  path: string;
  sourceFile: string;
}

export interface UiActionFact {
  name: string;
  description?: string;
  sourceFile: string;
}

export interface DocFact {
  heading: string;
  items: string[];
  sourceFile: string;
}

export interface SourceFacts {
  root: string;
  envKeys: string[];
  tools: ToolFact[];
  liveCheck?: LiveToolCheck;
  addressKeys: AddressKeyFact[];
  routes: RouteFact[];
  fetches: FetchFact[];
  uiActions: UiActionFact[];
  docs: DocFact[];
  stats: IntakeStats;
}

const PEM_BLOCK_RE = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g;
const AUTH_HEADER_RE = /\b(bearer|basic)\s+\S{12,}/gi;
const TOKEN_CANDIDATE_RE = /[A-Za-z0-9+/=._-]{16,}/g;
// Adapted from Hermes Agent tools/skills_guard.py (hardcoded_secret, lines 511-515):
// catches inline key/token/secret/password assignments while sparing SHOUTY_SNAKE env-var names.
const HARDCODED_ASSIGN_RE =
  /((?:api[_-]?key|token|secret|password)\s*[=:]\s*["'])(?![A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+["'])([A-Za-z0-9+/=_-]{20,})(["'])/gi;

// Known key formats (the prefixes of memory/src/redact.ts and skills/src/ops.ts SECRET_FORMATS), anchored so a word that merely
// contains "sk"/"pk"/"gho" ("skipWhitespaceTokens", "skyline_forecast_tool") is not one.
const KEY_FORMATS: readonly RegExp[] = [
  /(?<![A-Za-z0-9])(?:sk|pk|rk)[-_](?:ant|proj|live|test)[-_](?=[A-Za-z_-]*\d)[A-Za-z0-9_-]{8,}/,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{20,}/,
  /(?<![A-Za-z0-9])(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,})/,
  /(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}/,
  /(?<![A-Za-z0-9])AKIA[0-9A-Z]{16}(?![A-Za-z0-9])/,
  /(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{30,}/,
  /(?<![A-Za-z0-9])eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/,
  /^[0-9a-fA-F]{32,}$/,
];

/**
 * Digits and mixed case AND not made of words: an identifier ("getTop10FlightsByRegionV2", "/api/v1/getFlightsByRegion") reads as
 * words of 3 or more letters on average, a generated key as runs of 1 or 2.
 */
function looksRandom(tok: string): boolean {
  if (!/\d/.test(tok) || !/[a-z]/.test(tok) || !/[A-Z]/.test(tok)) return false;
  const runs = tok.match(/[A-Z]?[a-z]+|[A-Z]+(?![a-z])|\d+/g) ?? [];
  const chars = runs.reduce((n, r) => n + r.length, 0);
  return runs.length > 0 && chars / runs.length < 2.4;
}

/** A token to redact: a known key format, a card number, or a random-looking string. A name or identifier is never one. */
function secretToken(tok: string): boolean {
  if (KEY_FORMATS.some((re) => re.test(tok))) return true;
  if (/^[\d-]+$/.test(tok)) return secretText(tok); // card number
  return looksRandom(tok) && secretText(tok);
}

/**
 * Redacts secret-looking strings from repo text using aux-sdk/src/redact.ts (secretText) and
 * Hermes skills_guard.py credential patterns before anything is stored or shown.
 * A tool, command or other identifier is never redacted (SRC-2: it would lose the command's name).
 */
export function redactSourceText(text: string): string {
  if (!text) return text;
  let out = text.replace(PEM_BLOCK_RE, "[REDACTED]");
  out = out.replace(HARDCODED_ASSIGN_RE, "$1[REDACTED]$3");
  out = out.replace(AUTH_HEADER_RE, (m) => (secretText(m) ? "[REDACTED]" : m));
  out = out.replace(TOKEN_CANDIDATE_RE, (tok) => (secretToken(tok) ? "[REDACTED]" : tok));
  return out;
}
