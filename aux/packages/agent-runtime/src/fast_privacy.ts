// R76 (v0.11.2) JEV fast decisions, step 5: the outbound privacy gate. Spec: docs/fast-decisions.md.
//
// A TypeScript port of is_sensitive() and redact() from hermes-jev (jevkit/privacy.py), MIT licence,
// Copyright (c) Steve Darlow. The patterns and the reasons in the comments below are his; the licence text is in
// the release notice file (card vnotice). Used together with ./redact.ts (redactSecrets): that one masks credential
// shapes, this one adds contact details, card numbers and long random tokens.
//
// Rule: every string that could go to JEV passes gateStrings() first. A sensitive string means NO call at all.
import { redactSecrets } from "./redact.ts";

const SECRET_WORDS =
  /(api[_ -]?key|access[_ -]?token|authorization\s*:|bearer\s+[a-z0-9._-]{8,}|password|passwd|client[_ -]?secret|session[_ -]?cookie|credit[_ -]?card|card[_ -]?number|\bcvv\b|\bssn\b|private[_ -]?key|BEGIN [A-Z ]*PRIVATE KEY)/i;
// An env-var name is how a secret usually appears in agent output: AWS_SECRET_ACCESS_KEY, STRIPE_SECRET,
// DB_PASSWORD, GITHUB_TOKEN. The revealing word sits in the middle of the name, not at its end.
const SECRET_ASSIGNMENT =
  /\b[A-Z][A-Z0-9]*(?:[_-][A-Z0-9]+)*[_-](?:SECRET|SECRET[_-]?\w*KEY|API[_-]?KEY|KEY|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|AUTH)\b\s*[:=]\s*\S*/i;
const SECRET_NAME = /\bsecret[_ -](?:access[_ -])?key\b|\bsecret[_ -]?key\b/i;
const TOKEN_SHAPES =
  /\b(sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{30,}|apikey_[A-Za-z0-9_]{20,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,})\b/;
const EMAIL = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
const PHONE = /(?<!\d)(?:\+?\d{1,3}[\s.-]?)?(?:\(\d{3}\)|\d{3})[\s.-]?\d{3}[\s.-]?\d{4}(?!\d)/g;
// A bank alert or an order receipt carries the card number with no trigger word near it. Luhn keeps this from
// eating order and reference numbers.
const CARD = /(?<![\d.-])(?:\d[ -]?){12,18}\d(?![\d.-])/g;
const INTL_PHONE = /(?<![\d+])\+\d{1,3}[\s.-]?(?:\d[\s.-]?){7,13}\d(?!\d)/g;
// A credential with no label: mixed case AND a digit separates it from a word, a hex digest or a slug.
const HIGH_ENTROPY = /(?<![A-Za-z0-9+/=_-])[A-Za-z0-9+/_-]{32,}={0,2}(?![A-Za-z0-9+/=_-])/g;
// A UPS tracking number's digit tail looks like a phone number; hold it aside so it is not destroyed.
const TRACKING = /\b1Z[0-9A-Z]{16}\b/gi;
const LONG_HEX = /\b[a-fA-F0-9]{32,}\b/g;

// Added for Trellis (not in the original): shapes a Trellis agent can meet that the original does not name.
/** user:password@host in a URL (git remotes, database URLs). */
const URL_CREDENTIALS = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@]+:[^\s/@]+@/i;
/** GitHub fine-grained token and AWS temporary key id. */
const EXTRA_TOKEN_SHAPES = /\b(github_pat_[A-Za-z0-9_]{20,}|ASIA[0-9A-Z]{16})\b/;
/** An embedded file or picture. Images are never sent. */
const DATA_URI = /\bdata:[a-z]+\/[a-z0-9.+-]+(?:;[a-z0-9=.-]+)*;base64,/i;

/** The check digit every payment card carries. An order number almost never passes it. */
export function luhn(digits: string): boolean {
  let total = 0;
  let alternate = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let v = digits.charCodeAt(i) - 48;
    if (alternate) {
      v *= 2;
      if (v > 9) v -= 9;
    }
    total += v;
    alternate = !alternate;
  }
  return total % 10 === 0;
}

function maskCard(m: string): string {
  const digits = m.replace(/\D/g, "");
  return digits.length >= 13 && digits.length <= 19 && luhn(digits) ? "[card]" : m;
}

function maskCredential(run: string): string {
  const mixed = /[A-Z]/.test(run) && /[a-z]/.test(run) && /\d/.test(run);
  return mixed ? "[secret]" : run;
}

/** Fold look-alike and invisible characters so a gate cannot be dodged with Unicode. */
export function normalize(text: string): string {
  return text.normalize("NFKC").replace(/[\p{Cf}\p{Cc}]/gu, (c) => (c === "\n" || c === "\t" ? c : ""));
}

function hasLuhnCard(probe: string): boolean {
  for (const m of probe.matchAll(CARD)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}

function hasMixedCredential(probe: string): boolean {
  for (const m of probe.matchAll(HIGH_ENTROPY)) if (maskCredential(m[0]) !== m[0]) return true;
  return false;
}

/** True means: do not send this at all. The caller takes its fallback path. */
export function isSensitive(text: string): boolean {
  const probe = normalize(text);
  return (
    SECRET_WORDS.test(probe) ||
    SECRET_NAME.test(probe) ||
    SECRET_ASSIGNMENT.test(probe) ||
    TOKEN_SHAPES.test(probe) ||
    EXTRA_TOKEN_SHAPES.test(probe) ||
    URL_CREDENTIALS.test(probe) ||
    DATA_URI.test(probe) ||
    hasLuhnCard(probe) ||
    hasMixedCredential(probe) ||
    redactSecrets(probe) !== probe
  );
}

/** Mask things that look like secrets or contact details. */
export function redact(text: string, limit = 4000): string {
  let out = normalize(text);
  const held: string[] = [];
  out = out.replace(TRACKING, (m) => {
    held.push(m);
    return `\u0000TRK${held.length - 1}\u0000`;
  });
  out = out.replace(new RegExp(TOKEN_SHAPES.source, "g"), "[secret]");
  // Keep the variable's NAME (it is often the useful signal) and mask only its value.
  out = out.replace(new RegExp(SECRET_ASSIGNMENT.source, "gi"), (m) => `${m.split(/[:=]/, 1)[0]!.trimEnd()}=[secret]`);
  out = out.replace(LONG_HEX, "[hex]");
  out = out.replace(HIGH_ENTROPY, maskCredential);
  out = out.replace(CARD, maskCard);
  out = out.replace(EMAIL, "[email]");
  out = out.replace(PHONE, "[phone]");
  out = out.replace(INTL_PHONE, "[phone]");
  held.forEach((v, i) => {
    out = out.replace(`\u0000TRK${i}\u0000`, () => v);
  });
  if (out.length > limit) {
    const half = Math.floor(limit / 2);
    out = `${out.slice(0, half)}\n[…]\n${out.slice(-half)}`;
  }
  return out;
}

export type GateResult = { ok: true; texts: string[] } | { ok: false };

/**
 * The gate every outbound string passes before a JEV call: any sensitive string stops the whole call, the rest
 * come back redacted (and credential shapes masked by redactSecrets), in the same order.
 */
export function gateStrings(texts: readonly string[]): GateResult {
  for (const t of texts) if (isSensitive(t)) return { ok: false };
  return { ok: true, texts: texts.map((t) => redact(redactSecrets(t))) };
}
