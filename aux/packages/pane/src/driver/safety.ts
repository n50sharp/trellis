// Action safety classifier (SAFE/APPROVAL/BLOCKED), URL guard, and JCS action digest.
// Implements specs/008-app-control-slice/spec.md design decision 8, scenario 7,
// policy/schema.cedarschema (`app.act` irreversible classes), and core/internal/egress/testdata/urlguard.json.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT) (browser-control-safety.mjs, redaction.mjs).

import { createHash } from "node:crypto";
import {
  isCopyShortcut,
  isEditingKey,
  isNavigationKey,
  isPasteShortcut,
  isSpaceActivation,
  isSubmissionKey,
  resolveKeyPress,
} from "./keys.ts";
import {
  SECRET_TEXT_RE,
  type TargetMetadata,
  compactText,
  detectSensitiveField,
  targetDescriptor,
} from "./sensitive.ts";

export const ACTION_RISK = {
  SAFE: "SAFE",
  APPROVAL: "APPROVAL",
  BLOCKED: "BLOCKED",
} as const;

export type ActionRisk = (typeof ACTION_RISK)[keyof typeof ACTION_RISK];

export const IRREVERSIBLE_CLASSES = [
  "pay",
  "delete",
  "send",
  "accept_terms",
  "submit_unknown_form",
] as const;

export type IrreversibleClass = (typeof IRREVERSIBLE_CLASSES)[number];
export type AppActClass = "none" | IrreversibleClass;

export type ActionKind =
  | "click"
  | "type"
  | "key"
  | "scroll"
  | "navigate"
  | "select"
  | "page_tool"
  | "wait"
  | "screenshot";

export interface SafetyClassification {
  readonly risk: ActionRisk;
  readonly irreversibleClass: AppActClass;
  readonly reason: string;
  readonly errorCode?: "action_blocked" | "url_blocked" | "unsupported_action";
  readonly message?: string;
}

export interface ClassifyActionInput {
  kind: string;
  target?: TargetMetadata;
  focused?: TargetMetadata;
  text?: string;
  value?: string;
  url?: string;
  currentUrl?: string;
  key?: string;
  modifiers?: string[];
  hasUnsavedContent?: boolean;
  /** `type` with submit:true presses Enter afterwards; classified like key:Enter on the target. */
  submit?: boolean;
  /** Raw tier: the action targets viewport coordinates, not a ref; the target is only a best-effort probe. */
  coordinate?: boolean;
}

// Irreversible class patterns (spec 008 design decision 8 & policy/schema.cedarschema).
const PAY_RE =
  /\b(?:pay|buy|purchase|checkout|place.?order|complete.?order|confirm.?order|confirm.?payment|subscribe|donate|transfer|add.?funds|send.?money)\b/i;
const DELETE_RE =
  /\b(?:delete|remove|destroy|erase|purge|revoke|drop|terminate|uninstall|wipe|close.?account|cancel.?subscription|cancel.?order|discard)\b/i;
const ACCEPT_TERMS_RE =
  /\b(?:accept.?terms|i.?agree|agree.?(?:and|to)|accept.?(?:policy|agreement|eula|conditions)|terms.?of.?service|consent)\b/i;
const SEND_RE =
  /\b(?:send|post|publish|reply|invite|share|broadcast|dispatch|merge|deploy|approve)\b/i;
// A plain Save and an upload, class send (no class of their own in policy/schema.cedarschema). "Saved items" is neither.
const SAVE_UPLOAD_RE = /\b(?:save|upload|import|attach.?(?:a.?)?files?)\b/i;
const SUBMIT_FORM_RE = /\b(?:submit|confirm|apply|reset)\b/i;
const BENIGN_SEARCH_RE = /\b(?:search|find|filter|lookup|query)\b/i;

// --- URL Guard (cloud metadata in all IP spellings + secrets in URL) ---

const RESTRICTED_SCHEMES = new Set([
  "about:",
  "blob:",
  "chrome:",
  "chrome-extension:",
  "data:",
  "devtools:",
  "edge:",
  "brave:",
  "opera:",
  "view-source:",
  "javascript:",
  "file:",
]);

const METADATA_HOSTS = new Set(["metadata.google.internal", "metadata.goog", "instance-data", "100.100.100.200"]);

const CREDENTIAL_URL_PARAM_NAMES = new Set([
  "apikey",
  "xapikey",
  "accesstoken",
  "authtoken",
  "refreshtoken",
  "sessiontoken",
  "idtoken",
  "csrftoken",
  "bearertoken",
  "token",
  "clientsecret",
  "password",
  "passwd",
  "secret",
  "privatekey",
  "awssecretaccesskey",
  "secretaccesskey",
  "awsaccesskeyid",
  "xamzcredential",
  "xamzsignature",
  "xamzsecuritytoken",
  "xgoogcredential",
  "xgoogsignature",
  "googleaccessid",
  "credential",
  "signature",
  "sig",
  "pwd",
  "passphrase",
  "sessionid",
  "sessid",
  "phpsessid",
  "jsessionid",
  "apisecret",
  "accesskey",
  "secretkey",
]);

const PATH_SECRET_PATTERNS = [
  /\/(?:file\/)?bot\d{8,12}:[A-Za-z0-9_-]{30,}(?:\/|$)/,
  /\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}(?:\/|$)/,
  /\/api(?:\/v\d+)?\/webhooks\/\d{17,20}\/[A-Za-z0-9_-]{60,}(?:\/|$)/,
  /\b(?:sk|pk|ghp|gho|ghu|ghs|glpat|xox[baprs])[-_][A-Za-z0-9_-]{12,}/i,
];

function decodeLayers(value: string): string[] {
  const layers = [value];
  for (let i = 0; i < 3; i += 1) {
    const cur = layers[layers.length - 1]!.replace(/\+/g, " ");
    let next: string;
    try {
      next = decodeURIComponent(cur);
    } catch {
      next = cur.replace(/%([0-9a-fA-F]{2})/g, (_m, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
    }
    if (next === cur) break;
    layers.push(next);
  }
  return layers;
}

function hasSecretInUrl(parsed: URL): boolean {
  if (parsed.username || parsed.password) return true;
  const segments = [parsed.pathname, parsed.search, parsed.hash].filter(Boolean);
  for (const seg of segments) {
    for (const layer of decodeLayers(seg)) {
      if (SECRET_TEXT_RE.test(layer)) return true;
      if (PATH_SECRET_PATTERNS.some((re) => re.test(layer))) return true;
      const re = /(?:^|[?&#;\s])([^=?#&;\s]+)\s*=([^&#;\s]*)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(layer)) !== null) {
        const keyNorm = (m[1] ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
        if (CREDENTIAL_URL_PARAM_NAMES.has(keyNorm) && (m[2] ?? "").length > 0) return true;
      }
    }
  }
  return false;
}

function parseNumericPart(part: string): number | null {
  if (!part) return null;
  if (/^0x[0-9a-f]+$/i.test(part)) return Number.parseInt(part.slice(2), 16);
  if (/^0[0-7]+$/.test(part)) return Number.parseInt(part.slice(1), 8);
  if (/^[0-9]+$/.test(part)) return Number.parseInt(part, 10);
  return null;
}

/**
 * Parses an IPv4 host (including decimal, hex, octal, and short forms) into a 32-bit unsigned int.
 * Returns `null` if not numeric IPv4; returns `"invalid"` if numeric-tailed but malformed (e.g. >4 parts or out of range).
 */
function parseIpv4Int(host: string): number | "invalid" | null {
  if (!host || host.startsWith("[")) return null;
  const parts = host.split(".");
  const last = parts[parts.length - 1] ?? "";
  // A last label that parses as numeric makes the host an IPv4 address per WHATWG URL.
  if (parseNumericPart(last) === null) return null;
  if (parts.length > 4) return "invalid";
  const nums: number[] = [];
  for (const p of parts) {
    const n = parseNumericPart(p);
    if (n === null || !Number.isFinite(n) || n < 0) return "invalid";
    nums.push(n);
  }
  for (let i = 0; i < nums.length - 1; i += 1) {
    if (nums[i]! > 255) return "invalid";
  }
  const maxLast = 2 ** (8 * (5 - nums.length)) - 1;
  if (nums[nums.length - 1]! > maxLast) return "invalid";
  let acc = 0;
  for (let i = 0; i < nums.length - 1; i += 1) {
    acc = (acc * 256 + nums[i]!) >>> 0;
  }
  const shift = 8 * (5 - nums.length);
  acc = (acc * 2 ** shift + nums[nums.length - 1]!) >>> 0;
  return acc;
}

function parseIpv6Bytes(rawHost: string): Uint8Array | null {
  const host = rawHost.startsWith("[") && rawHost.endsWith("]") ? rawHost.slice(1, -1) : rawHost;
  if (!host.includes(":")) return null;
  const zoneIdx = host.indexOf("%");
  const clean = zoneIdx === -1 ? host : host.slice(0, zoneIdx);

  const halves = clean.split("::");
  if (halves.length > 2) return null;

  const parseGroups = (seg: string): number[] | null => {
    if (!seg) return [];
    const items = seg.split(":");
    const out: number[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i]!;
      if (item.includes(".")) {
        if (i !== items.length - 1) return null;
        const v4 = parseIpv4Int(item);
        if (typeof v4 !== "number") return null;
        out.push((v4 >>> 16) & 0xffff, v4 & 0xffff);
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(item)) return null;
        out.push(Number.parseInt(item, 16));
      }
    }
    return out;
  };

  const left = parseGroups(halves[0] ?? "");
  if (!left) return null;
  const right = halves.length === 2 ? parseGroups(halves[1] ?? "") : [];
  if (!right) return null;

  const total = left.length + right.length;
  if (halves.length === 1 && total !== 8) return null;
  if (halves.length === 2 && total >= 8) return null;

  const groups = [...left, ...new Array<number>(8 - total).fill(0), ...right];
  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    bytes[i * 2] = (groups[i]! >>> 8) & 0xff;
    bytes[i * 2 + 1] = groups[i]! & 0xff;
  }
  return bytes;
}

function isLinkLocalIpv4(n: number): boolean {
  // 169.254.0.0/16
  return ((n >>> 16) & 0xffff) === 0xa9fe;
}

function isMetadataIpv4(n: number): boolean {
  // 169.254.0.0/16 or 100.100.100.200
  return isLinkLocalIpv4(n) || n === 0x646464c8;
}

function isMetadataIpv6(bytes: Uint8Array): boolean {
  // fd00:ec2::/32 (AWS IPv6 metadata)
  if (bytes[0] === 0xfd && bytes[1] === 0x00 && bytes[2] === 0x0e && bytes[3] === 0xc2) return true;
  // ::ffff:a.b.c.d (IPv4-mapped)
  const isMapped =
    bytes.slice(0, 10).every((b) => b === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
  // ::a.b.c.d (IPv4-compatible)
  const isCompat = bytes.slice(0, 12).every((b) => b === 0);
  // 64:ff9b::/96 (NAT64)
  const isNat64 =
    bytes[0] === 0x00 &&
    bytes[1] === 0x64 &&
    bytes[2] === 0xff &&
    bytes[3] === 0x9b &&
    bytes.slice(4, 12).every((b) => b === 0);

  if (isMapped || isCompat || isNat64) {
    const v4 = ((bytes[12]! << 24) | (bytes[13]! << 16) | (bytes[14]! << 8) | bytes[15]!) >>> 0;
    return isMetadataIpv4(v4);
  }
  return false;
}

function preprocessWhatwgUrl(raw: string): string {
  // Drop ASCII tab, CR, LF; NFKC-fold full-width digits/dots; normalize backslashes in authority.
  let s = raw.replace(/[\t\r\n]/g, "").trim().normalize("NFKC");
  s = s.replace(/^(https?:)\\+/i, "$1//");
  s = s.replace(/^(https?:)(?!\/\/)/i, "$1//");
  // Convert backslashes before path/query/hash
  const schemeMatch = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#]*)(.*)$/i.exec(s);
  if (schemeMatch) {
    const authority = schemeMatch[2]!.split("\\")[0] ?? "";
    const rest = schemeMatch[3]!.replace(/\\/g, "/");
    return `${schemeMatch[1]}${authority}${rest}`;
  }
  return s;
}

export type UrlValidationResult =
  | { ok: true; url: string; origin: string }
  | { ok: false; error: "url_blocked"; reason: string };

/**
 * Validates a navigation URL against restricted schemes, cloud metadata addresses in all IP spellings,
 * unreadable numeric hosts, and credential/secret-bearing URLs.
 */
export function validatePaneUrl(rawValue = ""): UrlValidationResult {
  const raw = String(rawValue ?? "").replace(/[\t\r\n]/g, "").trim();
  if (!raw) return { ok: false, error: "url_blocked", reason: "empty_url" };

  const normalized = preprocessWhatwgUrl(raw);
  let parsed: URL;
  try {
    parsed = new URL(normalized);
  } catch {
    return { ok: false, error: "url_blocked", reason: "invalid_url" };
  }

  if (RESTRICTED_SCHEMES.has(parsed.protocol) || !["http:", "https:"].includes(parsed.protocol)) {
    return { ok: false, error: "url_blocked", reason: "restricted_scheme" };
  }
  if (hasSecretInUrl(parsed)) {
    return { ok: false, error: "url_blocked", reason: "secret_in_url" };
  }

  let host = parsed.hostname.toLowerCase();
  try {
    host = decodeURIComponent(host).toLowerCase();
  } catch {
    return { ok: false, error: "url_blocked", reason: "invalid_host" };
  }
  host = host.normalize("NFKC").replace(/\.$/, "");

  if (!host) return { ok: false, error: "url_blocked", reason: "invalid_host" };
  if (METADATA_HOSTS.has(host)) {
    return { ok: false, error: "url_blocked", reason: "metadata_host" };
  }

  if (host.startsWith("[") || host.includes(":")) {
    const v6 = parseIpv6Bytes(host);
    if (!v6) return { ok: false, error: "url_blocked", reason: "invalid_host" };
    if (isMetadataIpv6(v6)) return { ok: false, error: "url_blocked", reason: "metadata_address" };
  } else {
    const v4 = parseIpv4Int(host);
    if (v4 === "invalid") return { ok: false, error: "url_blocked", reason: "invalid_host" };
    if (typeof v4 === "number" && isMetadataIpv4(v4)) {
      return { ok: false, error: "url_blocked", reason: "metadata_address" };
    }
  }

  return { ok: true, url: parsed.href, origin: parsed.origin };
}

function classifyTargetIrreversible(target: TargetMetadata = {}): IrreversibleClass | null {
  const textParts = [target.name, target.label, target.buttonText, target.placeholder]
    .map((v) => compactText(v))
    .filter(Boolean)
    .join(" ");
  const fullDescriptor = [textParts, compactText(target.formAction)].filter(Boolean).join(" ");

  if (PAY_RE.test(fullDescriptor)) return "pay";
  if (DELETE_RE.test(fullDescriptor)) return "delete";
  if (ACCEPT_TERMS_RE.test(fullDescriptor)) return "accept_terms";
  if (SEND_RE.test(fullDescriptor) || SAVE_UPLOAD_RE.test(fullDescriptor)) return "send";

  const inputType = compactText(target.inputType || target.type).toLowerCase();
  if (inputType === "file") return "send";

  const isSubmitControl =
    inputType === "submit" ||
    Boolean(compactText(target.formAction)) ||
    SUBMIT_FORM_RE.test(textParts);

  if (isSubmitControl && !BENIGN_SEARCH_RE.test(textParts)) {
    return "submit_unknown_form";
  }
  return null;
}

/**
 * True when the act is one the owner is always asked about, whatever the trust-mode gate answers: a Delete, Buy, Pay,
 * Send, Accept-terms, Save, Upload or form submit by its target's words, or Enter that submits a non-search field.
 * Every other APPROVAL reason (coordinate-click, unknown-focus, ...) is a doubt ask, which the gate may wave through (R73).
 */
export function isSensitiveAct(c: SafetyClassification): boolean {
  return c.risk === ACTION_RISK.APPROVAL && (c.reason.startsWith("irreversible-") || c.reason === "submission-key");
}

function isKnownTarget(t: TargetMetadata | undefined): t is TargetMetadata {
  return Boolean(t && (t.role || t.name || t.inputType || t.autocomplete || t.sensitive));
}

/**
 * Classifies a pane action as SAFE, APPROVAL (with irreversible class), or BLOCKED.
 */
export function classifyAction(input: ClassifyActionInput): SafetyClassification {
  const kind = compactText(input.kind, 40).toLowerCase();
  const target = input.target ?? {};

  if (kind === "navigate") {
    const res = validatePaneUrl(input.url ?? "");
    if (!res.ok) {
      return {
        risk: ACTION_RISK.BLOCKED,
        irreversibleClass: "none",
        reason: res.reason,
        errorCode: "url_blocked",
        message: `Navigation blocked (${res.reason}).`,
      };
    }
    if (input.hasUnsavedContent && input.currentUrl) {
      const cur = validatePaneUrl(input.currentUrl);
      if (cur.ok && cur.origin !== res.origin) {
        return {
          risk: ACTION_RISK.APPROVAL,
          irreversibleClass: "submit_unknown_form",
          reason: "cross-origin-unsaved-content",
        };
      }
    }
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "safe-navigate" };
  }

  if (kind === "type") {
    const sensitive = detectSensitiveField(target);
    if (sensitive) {
      return {
        risk: ACTION_RISK.BLOCKED,
        irreversibleClass: "none",
        reason: `sensitive-${sensitive}-field`,
        errorCode: "action_blocked",
        message: `Agent typing into ${sensitive} field is blocked.`,
      };
    }
    if (SECRET_TEXT_RE.test(String(input.text ?? ""))) {
      return {
        risk: ACTION_RISK.BLOCKED,
        irreversibleClass: "none",
        reason: "secret-text",
        errorCode: "action_blocked",
        message: "Agent typing raw credentials or secret tokens is blocked.",
      };
    }
    if (input.submit) {
      // type+submit presses Enter on the target: same gate as {kind:"key", key:"Enter"}. Before the unknown-target
      // doubt below, which the mode gate may wave through.
      const enter = classifyAction({ kind: "key", key: "Enter", focused: input.target, target: input.target });
      if (enter.risk !== ACTION_RISK.SAFE) return enter;
    }
    if (input.coordinate && !isKnownTarget(target)) {
      // Raw tier with nothing probed at the point: the sensitive-field rule could not run.
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: "submit_unknown_form", reason: "coordinate-type-unknown-target" };
    }
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: input.submit ? "safe-type-submit" : "safe-type" };
  }

  if (kind === "select") {
    const sensitive = detectSensitiveField(target);
    if (sensitive) {
      return {
        risk: ACTION_RISK.BLOCKED,
        irreversibleClass: "none",
        reason: `sensitive-${sensitive}-field`,
        errorCode: "action_blocked",
        message: `Agent selecting on ${sensitive} field is blocked.`,
      };
    }
    const irreversible = classifyTargetIrreversible(target);
    if (irreversible) {
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: irreversible, reason: `irreversible-${irreversible}` };
    }
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "safe-select" };
  }

  if (kind === "key") {
    let resolved;
    try {
      resolved = resolveKeyPress({ key: input.key, modifiers: input.modifiers });
    } catch (err) {
      return {
        risk: ACTION_RISK.BLOCKED,
        irreversibleClass: "none",
        reason: "invalid-key",
        errorCode: "action_blocked",
        message: err instanceof Error ? err.message : "Invalid key press.",
      };
    }

    const focus = input.focused ?? input.target;
    const focusKnown = isKnownTarget(focus);
    if (focusKnown && focus && (isEditingKey(resolved) || isPasteShortcut(resolved))) {
      const sensitive = detectSensitiveField(focus);
      if (sensitive) {
        return {
          risk: ACTION_RISK.BLOCKED,
          irreversibleClass: "none",
          reason: `sensitive-${sensitive}-field`,
          errorCode: "action_blocked",
          message: `Key input into ${sensitive} field is blocked.`,
        };
      }
    }

    // Focus unknown: the sensitive-field rule above could not run, so typing/deleting keys and Space
    // (which may press the focused control) need approval (reference browser-control-safety.mjs:250).
    if (!focusKnown && (isEditingKey(resolved) || isSpaceActivation(resolved))) {
      return {
        risk: ACTION_RISK.APPROVAL,
        irreversibleClass: "submit_unknown_form",
        reason: isSpaceActivation(resolved) ? "activation-key" : "unknown-focus",
      };
    }

    if (isSubmissionKey(resolved)) {
      const role = compactText(focus?.role).toLowerCase();
      const inputType = compactText(focus?.inputType || focus?.type).toLowerCase();
      const desc = targetDescriptor(focus);
      if (role === "searchbox" || inputType === "search" || (BENIGN_SEARCH_RE.test(desc) && !PAY_RE.test(desc) && !DELETE_RE.test(desc))) {
        return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "search-submit" };
      }
      const inferred = (focus && classifyTargetIrreversible(focus)) || "submit_unknown_form";
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: inferred, reason: "submission-key" };
    }

    if (isPasteShortcut(resolved)) {
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: "send", reason: "clipboard-paste" };
    }

    // Before framed-focus: Space on a Delete inside a frame is still a Delete.
    if (isSpaceActivation(resolved) && focus) {
      const cls = classifyTargetIrreversible(focus);
      if (cls) return { risk: ACTION_RISK.APPROVAL, irreversibleClass: cls, reason: `irreversible-${cls}` };
    }

    if (focus?.inFrame === true && !isNavigationKey(resolved)) {
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: "submit_unknown_form", reason: "framed-focus" };
    }

    if (isCopyShortcut(resolved)) {
      return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "clipboard-copy" };
    }
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "safe-key" };
  }

  if (kind === "click") {
    const sensitive = detectSensitiveField(target);
    if (sensitive && compactText(target.role).toLowerCase() === "textbox") {
      return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "focus-field" };
    }
    const irreversible = classifyTargetIrreversible(target);
    if (irreversible) {
      return {
        risk: ACTION_RISK.APPROVAL,
        irreversibleClass: irreversible,
        reason: `irreversible-${irreversible}`,
      };
    }
    // Raw tier: a coordinate probe cannot see button text reliably, so every coordinate click asks first
    // (reference browser-control-safety.mjs:202).
    if (input.coordinate) {
      return { risk: ACTION_RISK.APPROVAL, irreversibleClass: "submit_unknown_form", reason: "coordinate-click" };
    }
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: "safe-click" };
  }

  if (kind === "scroll" || kind === "wait" || kind === "screenshot") {
    return { risk: ACTION_RISK.SAFE, irreversibleClass: "none", reason: `safe-${kind}` };
  }

  return {
    risk: ACTION_RISK.BLOCKED,
    irreversibleClass: "none",
    reason: "unsupported-action",
    errorCode: "unsupported_action",
    message: `Unsupported action kind: ${kind}`,
  };
}

// --- RFC 8785 JCS Canonical JSON & Action Digest (spec 008 design decision 8) ---

function sortJcsValue(v: unknown): unknown {
  if (v === null || typeof v === "boolean" || typeof v === "string") return v;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new RangeError("JCS cannot encode non-finite numbers.");
    return Object.is(v, -0) ? 0 : v;
  }
  if (Array.isArray(v)) return v.map(sortJcsValue);
  if (typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(rec).sort()) {
      const val = rec[k];
      if (val !== undefined) out[k] = sortJcsValue(val);
    }
    return out;
  }
  throw new TypeError(`Unsupported JCS value type: ${typeof v}`);
}

export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortJcsValue(value));
}

export function sha256Prefixed(data: string | Uint8Array): string {
  return `sha256:${createHash("sha256").update(data).digest("hex")}`;
}

export interface ActionDigestInput {
  pane_id: string;
  document_generation: number;
  ref: string;
  kind: ActionKind | string;
  text?: string;
  text_sha256?: string;
  origin: string;
}

/**
 * Computes the spec 008 Design Decision 8 approval digest:
 *   digest = sha256(JCS{pane_id, document_generation, ref, kind, text_sha256?, origin})
 * Returns `"sha256:<lowercase-hex>"`.
 */
export function actionDigest(input: ActionDigestInput): string {
  const payload: Record<string, unknown> = {
    pane_id: input.pane_id,
    document_generation: input.document_generation,
    ref: input.ref,
    kind: input.kind,
    origin: input.origin,
  };
  if (input.text_sha256 !== undefined) {
    payload.text_sha256 = input.text_sha256;
  } else if (input.text !== undefined) {
    payload.text_sha256 = sha256Prefixed(input.text);
  }
  return sha256Prefixed(canonicalJson(payload));
}
