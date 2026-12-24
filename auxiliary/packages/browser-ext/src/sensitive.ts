// Sensitive-field classification and secret-text redaction.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)
// (browser-control-safety.mjs, browser-control-refs.mjs, redaction.mjs).

export interface TargetMetadata {
  role?: string;
  name?: string;
  label?: string;
  inputType?: string;
  type?: string;
  autocomplete?: string;
  placeholder?: string;
  tagName?: string;
  sensitive?: boolean;
}

export const SENSITIVE_AUTOCOMPLETE_RE = /\b(?:cc-[a-z-]+|one-time-code|current-password|new-password)\b/i;

export const PAYMENT_FIELD_RE =
  /\b(?:credit.?card|card.?number|cvv|cvc|expiry|expiration|payment|billing|bank|banking|crypto|wallet|checkout)\b/i;

export const CREDENTIAL_FIELD_RE =
  /\b(?:password|passwd|passcode|api.?(?:key|token)|access.?token|auth.?token|session.?token|private.?key|seed.?phrase|recovery.?phrase|secret)\b/i;

export const MFA_FIELD_RE =
  /\b(?:one.?time|otp|mfa|2fa|two.?factor|verification.?code|security.?code)\b/i;

export const SECRET_TEXT_RE =
  /(?:\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|password|secret)\s*[:=]\s*\S+|\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs])[-_][A-Za-z0-9_-]{12,}|\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/i;

const SENSITIVE_KEY_SUFFIXES = [
  "password",
  "passwd",
  "passphrase",
  "pwd",
  "secret",
  "token",
  "apikey",
  "accesskey",
  "secretkey",
  "privatekey",
  "signingkey",
  "encryptionkey",
  "authkey",
  "masterkey",
  "credential",
  "credentials",
];

const TOKEN_VALUE_PATTERNS: RegExp[] = [
  /\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs])[-_][A-Za-z0-9_-]{12,}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
];

const REDACT_ASSIGNMENT_RE =
  /\b([A-Za-z][A-Za-z0-9_%+.-]{1,79})(["'`]?)(\s*)([:=])(\s*)(?:(["'`])((?:(?!\6)[^\r\n]){1,500})\6|([^\s'"`;&,]+))/gi;

export function compactText(value: unknown, limit = 300): string {
  return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, limit);
}

export function targetDescriptor(target: TargetMetadata = {}): string {
  return [
    target.role,
    target.name,
    target.label,
    target.inputType,
    target.type,
    target.autocomplete,
    target.placeholder,
  ]
    .map((v) => compactText(v))
    .filter(Boolean)
    .join(" ");
}

export type SensitiveFieldKind = "credential" | "payment" | "mfa" | "sensitive" | null;

export function detectSensitiveField(target: TargetMetadata = {}): SensitiveFieldKind {
  if (target.sensitive === true) return "sensitive";
  const inputType = compactText(target.inputType || target.type, 40).toLowerCase();
  if (inputType === "password") return "credential";
  const ac = compactText(target.autocomplete, 120).toLowerCase();
  if (/\bcc-[a-z-]+\b/i.test(ac)) return "payment";
  if (/\bone-time-code\b/i.test(ac)) return "mfa";
  if (/\b(?:current-password|new-password)\b/i.test(ac)) return "credential";
  const descriptor = targetDescriptor(target);
  if (PAYMENT_FIELD_RE.test(descriptor) || /\bcc-[a-z-]+\b/i.test(descriptor)) return "payment";
  if (MFA_FIELD_RE.test(descriptor) || /\bone-time-code\b/i.test(descriptor)) return "mfa";
  if (CREDENTIAL_FIELD_RE.test(descriptor) || SENSITIVE_AUTOCOMPLETE_RE.test(descriptor)) return "credential";
  return null;
}

export function isSensitiveTarget(target: TargetMetadata = {}): boolean {
  return detectSensitiveField(target) !== null;
}

function isSensitiveKeyName(rawKey: string): boolean {
  const norm = rawKey.toLowerCase().replace(/[^a-z0-9]/g, "");
  return SENSITIVE_KEY_SUFFIXES.some((suffix) => norm === suffix || norm.endsWith(suffix));
}

export function redactSensitiveText(text: string): string {
  let out = String(text ?? "");
  for (const pat of TOKEN_VALUE_PATTERNS) {
    out = out.replace(pat, "[REDACTED]");
  }
  out = out.replace(REDACT_ASSIGNMENT_RE, (full, key, q1, s1, sep, s2, q2, vQuoted, vBare) => {
    const k = String(key).toLowerCase();
    if (
      isSensitiveKeyName(key) ||
      k.includes("password") ||
      k.includes("passwd") ||
      k.includes("secret") ||
      k.includes("token") ||
      k.includes("apikey") ||
      k.includes("api_key")
    ) {
      const val = vQuoted ?? vBare ?? "";
      if (!val || val === "[REDACTED]") return full;
      return `${key}${q1}${s1}${sep}${s2}${q2 ?? ""}[REDACTED]${q2 ?? ""}`;
    }
    return full;
  });
  return out;
}
