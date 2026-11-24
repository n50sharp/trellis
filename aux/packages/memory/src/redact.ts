// Fleet redaction pass (spec 011 design decision 4; docs/spec/03-architecture.md 6.6, PRD E13-S02).
// The agent-runtime patterns are copied here (not imported) plus private keys, URLs with credentials, long
// hex/base64 tokens (40+ chars) and any policy-listed patterns.

const PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{12,}=*/g,
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@[^\s]+/gi, // URL with credentials
  /\b[0-9a-fA-F]{40,}\b/g, // long hex
  /[A-Za-z0-9+/_-]{40,}={0,2}/g, // long base64 / base64url
];

const KV = /\b((?:api[_-]?key|apikey|secret|token|password|passwd|pwd|access[_-]?key|client[_-]?secret|auth)["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi;

export const REDACTED = "[REDACTED]";

export interface Redacted {
  text: string;
  redactions: number;
}

export function redactForFleet(text: string, extraPatterns: string[] = []): Redacted {
  let out = text;
  let n = 0;
  const hit = (): string => {
    n++;
    return REDACTED;
  };
  const extra = extraPatterns.map((p) => new RegExp(p, "g"));
  for (const re of [...PATTERNS, ...extra]) out = out.replace(re, hit);
  out = out.replace(KV, (m, k: string, v: string) => (v === REDACTED ? m : (n++, `${k}${REDACTED}`)));
  return { text: out, redactions: n };
}
