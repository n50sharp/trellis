// The one secret-masking module of Kheira (card t_aa1a14ce, v1.1.0 K2: docs/78-v110-design.md, docs/83-combined-chiefengineer.md
// section 4, docs/80-hermes-v10-reuse-for-kheira.md section 4 K2). Every redaction in aux/ imports from here; the old copies
// (agent-runtime/src/redact.ts, memory/src/redact.ts, mission/src/learn/redact.ts) are one-line re-exports.
//
// Rules are the UNION of the three old copies (a trust boundary: no rule lost) plus shapes ported from Hermes Agent v1.0
// (MIT License, Copyright (c) Nous Research): agent/redact.py (redact_sensitive_text, redact_credential_shapes, the
// _PREFIX_PATTERNS vendor list, _CLI_SECRET_FLAG_RE, _CLI_LOGIN_P_RE, _NUMERIC_FIELD_RE, _JSON_ANY_KEY_FIELD_RE, _TELEGRAM_RE,
// _URL_BARE_TOKEN_RE, is_secret_field_name, mask_secret) and agent/redaction/exact_stream.py (ExactValueStreamScrubber:
// a value split across two chunks is held back until it is whole). Ported rules only, not the 2,000-line file: Discord,
// Zhipu, Hermes-home, phone and approval-display specifics are left out; Kheira does not meet them.
//
// Marker: "[REDACTED]" everywhere (the old copies' marker; callers and stored records already carry it). maskSecret is the
// Hermes head...tail form, for display only.

export const REDACTED = "[REDACTED]";

export interface Redacted {
  text: string;
  redactions: number;
}

export interface RedactOptions {
  /** Exact secret values (vault values) masked wherever they appear, before any shape rule. Values under 4 chars are ignored. */
  values?: readonly string[];
  /** The fleet pass (memory/src/redact.ts): also mask any 40+ char hex or base64 run. Off by default: it eats git ids and paths. */
  longTokens?: boolean;
  /** Extra policy regex sources, each applied with the "g" flag (memory policy-listed patterns). */
  extraPatterns?: readonly string[];
}

// ---------- shapes ----------

// Old copies, verbatim (agent-runtime + memory + skills/ops.ts share these).
const OLD_SHAPES: readonly RegExp[] = [
  /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}/g, // OpenAI / Anthropic style keys
  /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/g, // GitHub tokens
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g, // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  /\bAIza[0-9A-Za-z_-]{30,}/g, // Google API key
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g, // JWT
  /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{12,}=*/g, // bearer header value
];

// Hermes agent/redact.py _PREFIX_PATTERNS, the vendors Kheira meets (model providers, code hosts, chat bots, package registries).
const PREFIX_SOURCES: readonly string[] = [
  String.raw`sk-[A-Za-z0-9_-](?:\.?[A-Za-z0-9_-]){9,}`, // generic sk- (OpenAI, Anthropic, OpenRouter, DeepSeek, Langfuse sk-lf-)
  String.raw`gh[pousr]_[A-Za-z0-9]{10,}`, // GitHub tokens
  String.raw`github_pat_[A-Za-z0-9_]{10,}`, // GitHub fine-grained PAT
  String.raw`xapp-\d+-[A-Za-z0-9-]{10,}`, // Slack app-level token
  String.raw`xox[baprs]-[A-Za-z0-9-]{10,}`, // Slack bot/user tokens
  String.raw`AIza[A-Za-z0-9_-]{30,}`, // Google API key
  String.raw`GOCSPX-[A-Za-z0-9_-]{8,}`, // Google OAuth client secret
  String.raw`ya29\.(?:[a-z]\.)?[A-Za-z0-9_-]{20,}`, // Google OAuth access token
  String.raw`AQ\.[A-Za-z0-9_-]{40,}`, // Gemini authorization key
  String.raw`1//0[A-Za-z0-9_-]{20,}`, // Google OAuth refresh token
  String.raw`AKIA[A-Z0-9]{16}`, // AWS access key id
  String.raw`sk_live_[A-Za-z0-9]{10,}`, // Stripe
  String.raw`sk_test_[A-Za-z0-9]{10,}`,
  String.raw`rk_live_[A-Za-z0-9]{10,}`,
  // SendGrid: SG. + key id (22) + . + secret; a bare key id masks unless it reads as a snake_case/UPPER_SNAKE name or a call.
  String.raw`SG\.(?:[A-Za-z0-9_-]{22,}\.[A-Za-z0-9_-]{10,}|(?![a-z0-9_]{22,}(?![A-Za-z0-9_-]))(?![A-Z0-9_]{22,}(?![A-Za-z0-9_-]))[A-Za-z0-9_-]{22,}(?!\())`,
  String.raw`hf_[A-Za-z0-9]{10,}`, // HuggingFace
  String.raw`r8_[A-Za-z0-9]{10,}`, // Replicate
  String.raw`npm_[A-Za-z0-9]{10,}`, // npm
  String.raw`pypi-[A-Za-z0-9_-]{10,}`, // PyPI
  String.raw`glpat-[A-Za-z0-9_\-]{10,}`, // GitLab PAT
  String.raw`gsk_[A-Za-z0-9]{10,}`, // Groq
  String.raw`xai-[A-Za-z0-9]{30,}`, // xAI
  String.raw`pplx-[A-Za-z0-9]{10,}`, // Perplexity
  String.raw`tvly-(?:[A-Za-z0-9]{1,8}-){0,3}[A-Za-z0-9]{10,}`, // Tavily
  String.raw`fw_[A-Za-z0-9]{30,}`, // Fireworks
  String.raw`ntn_[A-Za-z0-9]{10,}`, // Notion
];
const PREFIX_RE = new RegExp(`(?<![A-Za-z0-9_-])(?:${PREFIX_SOURCES.join("|")})`, "g");

const PRIVATE_KEY_RE = /-----BEGIN[A-Z ]*PRIVATE KEY-----[\s\S]*?-----END[A-Z ]*PRIVATE KEY-----/g;
const PRIVATE_KEY_BEGIN_RE = /-----BEGIN[A-Z ]*PRIVATE KEY-----/g;
const PRIVATE_KEY_END_RE = /-----END[A-Z ]*PRIVATE KEY-----/;

// memory/src/redact.ts: a URL with user:password is masked whole (host and path too: fleet text leaves the machine).
// Covers connection strings (postgres://, mysql://, mongodb+srv://, redis://, amqp://).
const URL_CREDENTIALS_RE = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@[^\s]+/gi;
// Hermes _URL_BARE_TOKEN_RE: https://TOKEN@host (git remote set-url with a token, no user: part), 8+ chars.
const URL_BARE_TOKEN_RE = /((?:https?|wss?|git|ssh|ftp|ftps|sftp):\/\/)([^\s:@/"]{8,})@/gi;
// Hermes _TELEGRAM_RE: bot tokens <bot id>:<secret>; the id is kept, the secret masked.
const TELEGRAM_RE = /(?<![A-Za-z0-9_])(bot)?(\d{8,}):([-A-Za-z0-9_]{30,})/g;

// Hermes _CLI_SECRET_FLAG_RE / _CLI_LOGIN_P_RE: --password=..., --token value, --api-key "x y", docker login -p x.
// The flag name stays; only the value is masked. The separator does not cross a line.
const CLI_FLAG_NAMES =
  String.raw`(?:password|passwd|passphrase|pass|token|api[-_]?key|apikey|client[-_]?secret|access[-_]?key|account[-_]?key` +
  String.raw`|auth[-_]?token|session[-_]?token|secret|bearer|credential)s?`;
const CLI_VALUE = String.raw`"(?:\\[\s\S]|[^"\\]){1,512}"|'(?:'\\''|[^']){1,512}'|(?!-)[^\s"']\S*`;
const CLI_FLAG_RE = new RegExp(
  String.raw`((?:(?<![\w-])--|(?<![\w\-)}\]])-)${CLI_FLAG_NAMES})(=|[ \t]*=[ \t]*|[ \t]+)(${CLI_VALUE})`,
  "gi",
);
const CLI_LOGIN_P_RE = new RegExp(String.raw`(\b(?:docker|podman|nerdctl)\s+login\b[^\n;|&]*?\s-p\b[ \t]*)(${CLI_VALUE})`, "gi");

// Hermes _JSON_KEY_NAMES (+ _KEY_QUALIFIED_NAME) for the numeric field rule.
const KEY_QUALIFIED_NAME = String.raw`[\w.\-]*(?:secret|private|signing|encryption|encrypt|master|hmac|symmetric|access)[_.\-]?(?:key|Key|KEY)`;
const JSON_KEY_NAMES_FULL_RE = new RegExp(
  String.raw`^(?:api_?[Kk]ey|token|secret|password|pgpassword|mysql_pwd|sshpass|access_token|refresh_token|auth_token|bearer` +
    String.raw`|secret_value|raw_secret|secret_input|key_material|client[_.\-]?key[_.\-]?data|${KEY_QUALIFIED_NAME})$`,
  "i",
);
const JSON_VALUE_SUFFIX_RE = /[_.\-]?(?:value|Value|VALUE)$/;
// Hermes _NUMERIC_FIELD_RE: "db_password": 98765432 (a bare number under a credential key), raw or JSON-escaped.
const NUMERIC_FIELD_RE = /(?<!\\)(\\*)(["'])([A-Za-z0-9_.\-]{1,128})(\\*)\2(\s*:\s*)-?\d[\d.eE+\-]*(?![\w.])/g;
// Hermes _JSON_ANY_KEY_FIELD_RE: "DB_PASSWORD": "x", "sessionToken": "x" (affixed names the old key=value rule misses).
const JSON_STRING_FIELD_RE = /("([A-Za-z0-9_.\-]{1,128})")(\s*:\s*)"((?:[^"\\\n]|\\.)+)"/g;
// Hermes _ENV_ASSIGN_RE (key policy = is_secret_field_name): OPENAI_API_KEY=..., db_password="two words".
const ENV_ASSIGN_RE = /(?<![A-Za-z0-9_.-])([A-Za-z_][A-Za-z0-9_]{0,100})([ \t]*=(?!=)[ \t]*)("[^"\n]+"|'[^'\n]+'|[^\s'"&;]+)/g;
// Hermes _CONFIG_PLACEHOLDER_VALUE_RE + markers: a sample or switch, never the credential.
const PLACEHOLDER_RE =
  /^(?:<[a-z]+(?:[ _-][a-z]+)+>|<(?:key|token|secret|password|value)>|true|false|yes|no|null|none|default|\*{3}|\[REDACTED\])$/i;

// memory/src/redact.ts KV (the wider of the two old copies: 4+ chars, agent-runtime had 6+).
const KV_RE = /\b((?:api[_-]?key|apikey|secret|token|password|passwd|pwd|access[_-]?key|client[_-]?secret|auth)["']?\s*[:=]\s*["']?)([^\s"',;]{4,})/gi;

// memory/src/redact.ts fleet-only long runs.
const LONG_HEX_RE = /\b[0-9a-fA-F]{40,}\b/g;
const LONG_BASE64_RE = /[A-Za-z0-9+/_-]{40,}={0,2}/g;

// ---------- field names (Hermes is_secret_field_name) ----------

const SECRET_KEYS = new Set([
  "access_token", "refresh_token", "id_token", "auth_token", "token", "api_key", "apikey", "client_secret", "secret", "password",
  "passwd", "private_key", "credential", "credentials", "authorization", "bearer", "secret_value", "raw_secret", "secret_input",
  "key_material",
]);
const ENV_SUFFIXES = ["_API_KEY", "_TOKEN", "_SECRET", "_PASSWORD", "_PASSWD", "_CREDENTIAL", "_CREDENTIALS"];
const CREDENTIAL_SUFFIXES = ["apikey", "api_key", "token", "secret", "password", "passwd", "credential", "credentials"];
const KEY_QUALIFIERS = new Set(["secret", "private", "signing", "encryption", "encrypt", "master", "hmac", "symmetric", "access"]);

function keyWords(key: string): string[] {
  return key.replace(/(?<=[a-z0-9])(?=[A-Z])/g, "_").toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
}

/**
 * True when a mapping field named `key` holds a credential: exact names (token, api_key, password...), UPPER_SNAKE env names
 * ending _TOKEN/_SECRET/..., any name ending in a credential word (sessionToken, UserPassword), or a qualified ...key
 * (aws_secret_access_key, privateKey). token_count, max_tokens, password_policy, public_key and a bare key are not.
 */
export function isSecretFieldName(key: unknown): boolean {
  if (typeof key !== "string" || key === "") return false;
  const folded = key.toLowerCase();
  if (SECRET_KEYS.has(folded)) return true;
  if (/[A-Z]/.test(key) && key === key.toUpperCase() && ENV_SUFFIXES.some((s) => key.endsWith(s))) return true;
  if (CREDENTIAL_SUFFIXES.some((s) => folded.endsWith(s))) return true;
  const words = keyWords(key);
  return words.length >= 2 && words[words.length - 1] === "key" && words.slice(0, -1).some((w) => KEY_QUALIFIERS.has(w));
}

function numericSecretKey(key: string): boolean {
  return JSON_KEY_NAMES_FULL_RE.test(key) || isSecretFieldName(key.replace(JSON_VALUE_SUFFIX_RE, ""));
}

function isPlaceholder(value: string): boolean {
  const v = value.replace(/^["']|["']$/g, "");
  return v === "" || v.startsWith("$") || PLACEHOLDER_RE.test(v);
}

// ---------- display mask (Hermes mask_secret) ----------

const DISPLAY_CONTROL_RE = /[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2060-\u2064]/g;

/** A secret for display: "sk-p...7890"; shorter than `floor` -> placeholder; empty -> `empty`. */
export function maskSecret(
  value: string,
  opts: { head?: number; tail?: number; floor?: number; placeholder?: string; empty?: string } = {},
): string {
  const { head = 4, tail = 4, floor = 12, placeholder = "***", empty = "" } = opts;
  const v = value ? value.replace(DISPLAY_CONTROL_RE, "") : value;
  if (!v) return empty;
  return v.length < floor ? placeholder : `${v.slice(0, head)}...${v.slice(-tail)}`;
}

// ---------- text passes ----------

function exactValues(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) return [];
  return [...new Set(values.filter((v) => typeof v === "string" && v.length >= 4))].sort((a, b) => b.length - a.length);
}

function maskValues(text: string, values: readonly string[], count: { n: number }): string {
  let out = text;
  for (const v of values) {
    if (!out.includes(v)) continue;
    const parts = out.split(v);
    count.n += parts.length - 1;
    out = parts.join(REDACTED);
  }
  return out;
}

/** Exact-substring scrub of the given secret values (Hermes redact_exact_values), longest first. */
export function redactExactValues(text: string, values: readonly string[]): string {
  if (!text) return text;
  return maskValues(text, exactValues(values), { n: 0 });
}

function shapes(text: string, opts: RedactOptions, count: { n: number }): string {
  const hit = (): string => {
    count.n++;
    return REDACTED;
  };
  let out = text.replace(PRIVATE_KEY_RE, hit);
  out = out.replace(URL_CREDENTIALS_RE, hit);
  out = out.replace(URL_BARE_TOKEN_RE, (_m, scheme: string) => (count.n++, `${scheme}${REDACTED}@`));
  out = out.replace(TELEGRAM_RE, (_m, bot: string | undefined, id: string) => (count.n++, `${bot ?? ""}${id}:${REDACTED}`));
  out = out.replace(PREFIX_RE, hit);
  for (const re of OLD_SHAPES) out = out.replace(re, hit);
  out = out.replace(CLI_FLAG_RE, (m, flag: string, sep: string, value: string) =>
    isPlaceholder(value) ? m : (count.n++, `${flag}${sep}${REDACTED}`),
  );
  out = out.replace(CLI_LOGIN_P_RE, (m, lead: string, value: string) => (isPlaceholder(value) ? m : (count.n++, `${lead}${REDACTED}`)));
  out = out.replace(NUMERIC_FIELD_RE, (m, open: string, q: string, key: string, esc: string, sep: string) =>
    esc.length > open.length || !numericSecretKey(key) ? m : (count.n++, `${open}${q}${key}${esc}${q}${sep}${esc}${q}${REDACTED}${esc}${q}`),
  );
  out = out.replace(JSON_STRING_FIELD_RE, (m, k: string, key: string, sep: string, value: string) =>
    !(isSecretFieldName(key) || JSON_KEY_NAMES_FULL_RE.test(key)) || isPlaceholder(value) ? m : (count.n++, `${k}${sep}"${REDACTED}"`),
  );
  out = out.replace(ENV_ASSIGN_RE, (m, key: string, sep: string, value: string) => {
    if (!isSecretFieldName(key) || isPlaceholder(value)) return m;
    count.n++;
    const q = value[0] === '"' || value[0] === "'" ? value[0] : "";
    return `${key}${sep}${q}${REDACTED}${q}`;
  });
  if (opts.longTokens) {
    out = out.replace(LONG_HEX_RE, hit);
    out = out.replace(LONG_BASE64_RE, hit);
  }
  for (const p of opts.extraPatterns ?? []) out = out.replace(new RegExp(p, "g"), hit);
  out = out.replace(KV_RE, (m, k: string, v: string) => (v === REDACTED ? m : (count.n++, `${k}${REDACTED}`)));
  return out;
}

/** Every rule (exact values first, then shapes) with the number of masks made. */
export function redactCounted(text: string, opts: RedactOptions = {}): Redacted {
  if (!text) return { text, redactions: 0 };
  const count = { n: 0 };
  const out = shapes(maskValues(text, exactValues(opts.values), count), opts, count);
  return { text: out, redactions: count.n };
}

/** Hermes redact_sensitive_text: exact vault values, then every credential shape. */
export function redactSensitiveText(text: string, opts: RedactOptions = {}): string {
  return redactCounted(text, opts).text;
}

/** Hermes redact_credential_shapes: the shape passes alone, no exact values. */
export function redactCredentialShapes(text: string, opts: Omit<RedactOptions, "values"> = {}): string {
  return text ? shapes(text, opts, { n: 0 }) : text;
}

/** agent-runtime name (compaction, handover, fallback reasons, fast_privacy gate). */
export function redactSecrets(text: string): string {
  return redactSensitiveText(text);
}

/** memory name (fleet memory leaving the machine): every rule plus 40+ char hex/base64 runs and the policy patterns. */
export function redactForFleet(text: string, extraPatterns: string[] = []): Redacted {
  return redactCounted(text, { longTokens: true, extraPatterns });
}

// ---------- detection (mission/src/learn/redact.ts, verbatim; R72: a recording never stores a secret) ----------

const SECRET_WORDS = /\b(pass(word|code|phrase)?|pwd|secret|token|api[\s_-]?key|private[\s_-]?key|otp|2fa|mfa|one[\s_-]?time|verification code|security code|cvv|cvc|card number|credit card|pin)\b/i;

/** True when a field's role or name says it takes a secret. */
export function secretField(f: { role?: string; name?: string; sensitive?: boolean }): boolean {
  if (f.sensitive === true) return true;
  return SECRET_WORDS.test(`${f.name ?? ""}`);
}

function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** True when the text itself looks like a credential: a bearer / JWT / vendor key, a long random string, a card number. */
export function secretText(text: string): boolean {
  const t = text.trim();
  if (t === "") return false;
  if (/^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*$/.test(t)) return true; // JWT
  if (/\b(sk|pk|rk|ghp|gho|ghs|xox[abprs]|AKIA|AIza)[-_A-Za-z0-9]{12,}/.test(t)) return true; // vendor keys
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(t)) return true;
  if (/^(bearer|basic)\s+\S{12,}$/i.test(t)) return true;
  const digits = t.replace(/[\s-]/g, "");
  if (/^\d{13,19}$/.test(digits) && luhn(digits)) return true; // card number
  // one long unbroken string with letters and digits mixed (a generated key), not a sentence or a plain word
  if (!/\s/.test(t) && t.length >= 24 && /[A-Za-z]/.test(t) && /\d/.test(t) && /^[A-Za-z0-9+/=_-]+$/.test(t)) return true;
  return false;
}

// ---------- stream form (Hermes agent/redaction/exact_stream.py ExactValueStreamScrubber) ----------

/** Longest end of `tail` (shorter than `value`) that is a prefix of `value` (KMP). */
function suffixPrefix(tail: string, value: string): number {
  const fail = new Array<number>(value.length).fill(0);
  for (let i = 1, m = 0; i < value.length; i++) {
    while (m && value[i] !== value[m]) m = fail[m - 1]!;
    if (value[i] === value[m]) m++;
    fail[i] = m;
  }
  let matched = 0;
  for (const ch of tail) {
    while (matched && value[matched] !== ch) matched = fail[matched - 1]!;
    if (value[matched] === ch) matched++;
    if (matched === value.length) matched = fail[matched - 1]!; // a whole value is not a partial one
  }
  return matched;
}

/**
 * Start of the span the longest-first value mask would replace that straddles `cut`, else `cut` (Hermes _masked_span_start):
 * the cut moves back once, so a value is never released in two halves.
 */
function maskedSpanStart(text: string, values: readonly string[], cut: number): number {
  const spans: [number, number][] = [];
  for (const v of values) {
    let at = text.indexOf(v);
    while (at !== -1 && at < cut) {
      const end = at + v.length;
      if (spans.some(([s, e]) => s < end && e > at)) {
        at = text.indexOf(v, at + 1);
        continue;
      }
      if (cut < end) return at;
      spans.push([at, end]);
      at = text.indexOf(v, end);
    }
  }
  return cut;
}

export interface StreamOptions {
  /** Exact secret values to mask even when split across chunks. */
  values?: readonly string[];
  /** Also apply the shape rules (default true): the partial last line, and an open private key block, are held back. */
  shapes?: boolean;
  /** Most chars held back for shapes before a long line is released at its last space (default 8192). */
  maxHold?: number;
}

/**
 * Feed output chunks in order; every secret leaves masked, even one split across two chunks. Exact values: the stream's end
 * is held while it could still be the start of a value. Shapes: the partial last line is held (a key, flag or header sits on
 * one line), and from an unterminated private key BEGIN line. A complete line is released at once.
 */
export class SecretStreamScrubber {
  private carry = "";
  private readonly values: string[];
  private readonly shapes: boolean;
  private readonly maxHold: number;

  constructor(opts: StreamOptions = {}) {
    this.values = exactValues(opts.values);
    this.shapes = opts.shapes ?? true;
    this.maxHold = opts.maxHold ?? 8192;
  }

  /** The masked part of the stream so far that no later chunk can still change. */
  feed(chunk: string): string {
    const raw = this.carry + chunk;
    let cut = raw.length;
    if (this.shapes) cut = Math.min(cut, this.shapeCut(raw));
    for (const v of this.values) {
      const held = suffixPrefix(raw.slice(Math.max(0, raw.length - v.length + 1)), v);
      cut = Math.min(cut, raw.length - held);
    }
    cut = maskedSpanStart(raw, this.values, cut);
    this.carry = raw.slice(cut);
    return this.mask(raw.slice(0, cut));
  }

  /** Everything still held back, masked: the stream has ended. */
  flush(): string {
    const rest = this.carry;
    this.carry = "";
    return rest ? this.mask(rest) : "";
  }

  /** The text still held back, without releasing it. */
  heldBack(): string {
    return this.carry;
  }

  private mask(text: string): string {
    if (!text) return text;
    return this.shapes ? redactSensitiveText(text, { values: this.values }) : maskValues(text, this.values, { n: 0 });
  }

  private shapeCut(raw: string): number {
    let cut = raw.lastIndexOf("\n") + 1;
    if (raw.length - cut > this.maxHold) {
      const sp = Math.max(raw.lastIndexOf(" "), raw.lastIndexOf("\t"));
      cut = sp >= cut ? sp + 1 : raw.length - Math.min(256, raw.length - cut);
    }
    // an open private key block: hold from its BEGIN line until the END line arrives (bounded by maxHold * 8)
    let begin = -1;
    for (const m of raw.slice(0, cut).matchAll(PRIVATE_KEY_BEGIN_RE)) begin = m.index ?? -1;
    if (begin !== -1 && !PRIVATE_KEY_END_RE.test(raw.slice(begin)) && raw.length - begin <= this.maxHold * 8) cut = begin;
    return cut;
  }
}
