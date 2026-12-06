// R134 SRC-1: Shared types and redaction helper for reading an app's code folder safely.
// Design: docs/design/2026-12-06-r134-use-source-code.md (sections 3.1-3.3, card 5 of section 7).
import { secretText } from "../redact.ts";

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

/**
 * Redacts secret-looking strings from repo text using learn/redact.ts and
 * Hermes skills_guard.py credential patterns before anything is stored or shown.
 */
export function redactSourceText(text: string): string {
  if (!text) return text;
  let out = text.replace(PEM_BLOCK_RE, "[REDACTED]");
  out = out.replace(HARDCODED_ASSIGN_RE, "$1[REDACTED]$3");
  out = out.replace(AUTH_HEADER_RE, (m) => (secretText(m) ? "[REDACTED]" : m));
  out = out.replace(TOKEN_CANDIDATE_RE, (tok) => (secretText(tok) ? "[REDACTED]" : tok));
  return out;
}
