// Learned app ops: the file format and the save-time refusals (PRD E16-S20; design
// docs/research/api-anything-proposal.md section 3.4). An op is one JSON file, ops/<name>.json, inside an
// app-driver skill. Three kinds: `http` (a read request replayed in the app's own pane), `uia` (a Windows UI
// Automation read) and `cli` (a command template that always goes through the terminal tool).
//
// Several keys are borrowed from API-Anything's site spec (MIT, see THIRD_PARTY_NOTICES.md): name, description,
// params, request, slots, response, checks, readOnly, public, trigger, match, minTier, volatile, learnedLoggedIn.
// Trellis adds kind, auth, provenance, example and the uia / cli forms. Only the format is reused; none of its code.
//
// Every op is untrusted data. validateAppOp() is the one gate, used when an op is proposed (driver.ts
// proposeDriverChange) and again when a skill directory is loaded, so a hand-edited file gets the same checks:
//   E_OP_FORMAT     the shape is wrong
//   E_OP_WRITE      a write: a method other than GET/HEAD (a GraphQL query is a read), a mutation, a UI action, a shell.
//                   A uia op may drive a window with UI Automation patterns (invoke, select, expand, toggle, focus) and
//                   read; it may set a value only inside a scratch tab or window it opens itself (uia.scratch), never mouse or
//                   keyboard input, never a control named like Save, Delete or Send
//   E_OP_HOST       the request host is not the app's own https host
//   E_OP_SECRET     a live credential value (the 20 secret formats of E19-S04); the value is never echoed
//   E_OP_INJECTION  the op text trips the injection scan (scan.ts, E10-S06)
// Cookie, Authorization and CSRF headers are removed (the pane profile supplies them). Results of a call are always
// tagged untrusted (tagOpResult). Replay lives elsewhere; this file never touches the network.

import fs from "node:fs";
import path from "node:path";
import { isWindowsReservedName, windowsReservedNameMessage } from "@trellis/aux-sdk";
import { ToolError } from "@trellis/tools";
import { scanText } from "./scan.ts";

export type OpKind = "http" | "uia" | "cli";
export type OpAuth = "pane-profile" | "none";
export type OpErrorCode = "E_OP_FORMAT" | "E_OP_WRITE" | "E_OP_HOST" | "E_OP_SECRET" | "E_OP_INJECTION";

export const OPS_DIR = "ops";
/** An op file is at most this many bytes (a learned op is a small template, not a capture). */
export const OP_MAX_BYTES = 64 * 1024;
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const PARAM_NAME_RE = /^[A-Za-z_][\w-]{0,63}$/;
const PLACEHOLDER_RE = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;

export interface OpParam {
  type?: "string" | "number" | "integer" | "boolean";
  description?: string;
  required?: boolean;
  default?: string | number | boolean;
  enum?: (string | number)[];
  example?: string | number | boolean;
}

export interface OpRequest {
  method: "GET" | "HEAD" | "POST";
  /** https URL on the app's own host, or a path starting with `/` (the app's origin). `{{slot}}` marks an argument. */
  url: string;
  query?: Record<string, string | number | boolean>;
  headers?: Record<string, string>;
  /** Only for a GraphQL read over POST. */
  body?: unknown;
}

export interface OpResponse {
  extract?: string | Record<string, string>;
  format?: "json" | "text" | "html";
}

/** The UI Automation verbs a step may use: patterns only (never mouse or keyboard injection). */
export type UiaVerb = "invoke" | "toggle" | "select" | "expand" | "collapse" | "focus" | "setvalue" | "readname" | "readvalue" | "readtext" | "wait" | "close_created";

export interface OpUiaStep {
  verb: UiaVerb;
  /** AutomationId (tried first). */
  id?: string;
  /** Name of the control (tried second, with `type`). */
  name?: string;
  /** ControlType ("Button", "Document", "TabItem"...). */
  type?: string;
  /** ClassName (tried last). */
  cls?: string;
  /** setvalue: the text to put in; `{{slot}}` marks an argument. */
  value?: string;
  /** Repeat the step once per character of this argument; `{c}` in id or name is the character. */
  foreach_char?: string;
  /** Milliseconds to wait after the step (default: the op's settle_ms, else 350). */
  settle?: number;
  /** Key of a read verb's answer in the result. */
  as?: string;
  /** This step opens the scratch target (see OpUia.scratch). */
  creates?: boolean;
  /** Read verbs: the answer must contain this text, or the op is reported as not working. */
  expect?: string;
}

export interface OpUiaWindow {
  /** Window title contains this (case-insensitive). Never matched against the owner's document titles by default: prefer cls. */
  name?: string;
  cls?: string;
  /** Process name without .exe. */
  process?: string;
}

export interface OpUia {
  /** Older, read-only form. Element path from the window down; the last element is read. */
  path?: { controlType?: string; name?: string; automationId?: string; className?: string }[];
  read?: "Name" | "Value" | "Text";
  /** Form with steps: the window to work in, and the steps to run in it. */
  window?: OpUiaWindow;
  steps?: OpUiaStep[];
  /** Milliseconds between steps; XAML apps take an Invoke asynchronously, 350 is the proven default. */
  settle_ms?: number;
  /**
   * The kind of element the op's own `creates` step opens (a Notepad tab, a new window). setvalue and close_created only
   * ever touch that element, so an app that restores the owner's own documents is never written to.
   */
  scratch?: { controlType: string };
}

export interface OpCli {
  command: string;
  /** argv, never joined into a shell line; `{{slot}}` is one whole argument. */
  args: string[];
  timeout_ms?: number;
}

export interface AppOp {
  kind: OpKind;
  name: string;
  description: string;
  version?: string;
  /** Always true: an op never writes (changes stay on the screen path). */
  readOnly: true;
  auth: OpAuth;
  params: Record<string, OpParam>;
  slots?: Record<string, OpParam>;
  request?: OpRequest;
  uia?: OpUia;
  cli?: OpCli;
  response?: OpResponse;
  checks: unknown[];
  example?: unknown;
  provenance?: Record<string, string | number>;
  volatile?: boolean;
  learnedLoggedIn?: boolean;
  minTier?: number | string;
  trigger?: unknown;
  match?: unknown;
  /** Marks the result of this op as untrusted data (E10-S06). Always true. */
  untrusted: true;
}

export interface OpContext {
  /** True when `origin` (scheme://host[:port]) is one of the app's own origins. Build it with ownOriginCheck(). */
  isOwnOrigin(origin: string): boolean;
}

export type OpResult =
  | { ok: true; op: AppOp; /** header names removed (Cookie, Authorization, CSRF) */ stripped: string[]; /** unknown keys dropped */ ignored: string[] }
  | { ok: false; code: OpErrorCode; reason: string };

export interface OpProblem {
  /** `ops/<file>.json` */
  file: string;
  code: OpErrorCode;
  reason: string;
}

export interface TaggedOpResult {
  trust: "untrusted";
  source: "app-op";
  op: string;
  kind: OpKind;
  data: unknown;
}

/** The file path of op `name` inside a skill directory. */
export function opFilePath(name: string): string {
  return `${OPS_DIR}/${name}.json`;
}

/** Marks what an op returned as untrusted data: an answer is something to read, never an instruction. */
export function tagOpResult(op: Pick<AppOp, "name" | "kind">, data: unknown): TaggedOpResult {
  return { trust: "untrusted", source: "app-op", op: op.name, kind: op.kind, data };
}

/**
 * Stable JSON text of an op (two-space indent, trailing newline). Only writers call it, so the names Windows keeps are
 * refused here and not in validateAppOp, which also reads the ops already saved (docs/v1.5.0/ax13-linux-folders.md 5.10).
 */
export function serializeAppOp(op: AppOp): string {
  if (isWindowsReservedName(op.name)) throw new ToolError("E_BAD_REQUEST", windowsReservedNameMessage(op.name));
  return JSON.stringify(op, null, 2) + "\n";
}

class Refuse extends Error {
  code: OpErrorCode;
  constructor(code: OpErrorCode, reason: string) {
    super(reason);
    this.code = code;
  }
}

const fail = (code: OpErrorCode, reason: string): never => {
  throw new Refuse(code, reason);
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isScalar = (v: unknown): v is string | number | boolean => ["string", "number", "boolean"].includes(typeof v);

// --- secrets (E19-S04) -------------------------------------------------------------------------------------------

// The same formats as the fleet redaction (memory/src/redact.ts, 20-sample test), but here a hit refuses the op.
// Hex of 40+ characters is allowed right after a key that names a hash (a persisted-query sha256Hash is public).
const SECRET_FORMATS: [string, RegExp][] = [
  ["private key", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["sk- API key", /\bsk-(?:ant-|proj-|live-|test-)?[A-Za-z0-9_-]{8,}/],
  ["GitHub token", /\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{16,}/],
  ["Slack token", /\bxox[abprs]-[A-Za-z0-9-]{10,}/],
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["Google API key", /\bAIza[0-9A-Za-z_-]{30,}/],
  ["JWT", /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/],
  ["bearer token", /\b[Bb]earer\s+[A-Za-z0-9._~+/-]{12,}=*/],
  ["url with credentials", /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/i],
  ["long hex token", /(?<!hash["']?\s*[:=]\s*["']?)\b[0-9a-fA-F]{40,}\b/i],
  ["secret named value", /\b(?:api[_-]?key|apikey|secret|token|password|passwd|pwd|access[_-]?key|client[_-]?secret|auth)["']?\s*[:=]\s*["']?[^\s"',;]{4,}/i],
];

function looksLikeBase64Token(text: string): boolean {
  const m = text.match(/[A-Za-z0-9+_-]{40,}={0,2}/g);
  // a real token mixes upper case, lower case and digits; a long word or path segment does not
  return !!m && m.some((s) => /[A-Z]/.test(s) && /[a-z]/.test(s) && /[0-9]/.test(s));
}

/** Names the first secret format found in `text`, or null. `{{slot}}` placeholders are not values. */
function secretFormat(text: string): string | null {
  const t = text.replace(PLACEHOLDER_RE, "");
  for (const [label, re] of SECRET_FORMATS) if (re.test(t)) return label;
  return looksLikeBase64Token(t) ? "long base64 token" : null;
}

interface Leaf {
  path: string;
  text: string;
}

/** Every string, number and boolean in `v` with its path; `key=value` for an object member so a key can name a secret. */
function leaves(v: unknown, at: string, key: string | null, out: Leaf[]): Leaf[] {
  if (Array.isArray(v)) {
    v.forEach((x, i) => leaves(x, `${at}[${i}]`, null, out));
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) leaves(x, at ? `${at}.${k}` : k, k, out);
  } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    out.push({ path: at, text: key !== null ? `${key}=${String(v)}` : String(v) });
  }
  return out;
}

// --- shape helpers -------------------------------------------------------------------------------------------------

function optString(o: Record<string, unknown>, k: string, where: string, max = 2000): string | undefined {
  const v = o[k];
  if (v === undefined) return undefined;
  if (typeof v !== "string") return fail("E_OP_FORMAT", `${where}.${k} must be a string`);
  if (v.length > max) return fail("E_OP_FORMAT", `${where}.${k} is longer than ${max} characters`);
  return v;
}

function normParams(raw: unknown, where: string): Record<string, OpParam> {
  const out: Record<string, OpParam> = {};
  if (raw === undefined) return out;
  if (!isObj(raw)) return fail("E_OP_FORMAT", `${where} must be an object of name -> {type, description, ...}`);
  for (const [name, p] of Object.entries(raw)) {
    if (!PARAM_NAME_RE.test(name)) return fail("E_OP_FORMAT", `${where}: "${name}" is not a valid argument name`);
    if (!isObj(p)) return fail("E_OP_FORMAT", `${where}.${name} must be an object`);
    const o: OpParam = {};
    if (p["type"] !== undefined) {
      if (p["type"] !== "string" && p["type"] !== "number" && p["type"] !== "integer" && p["type"] !== "boolean")
        return fail("E_OP_FORMAT", `${where}.${name}.type must be string, number, integer or boolean`);
      o.type = p["type"];
    }
    const d = optString(p, "description", `${where}.${name}`);
    if (d !== undefined) o.description = d;
    if (p["required"] !== undefined) {
      if (typeof p["required"] !== "boolean") return fail("E_OP_FORMAT", `${where}.${name}.required must be true or false`);
      o.required = p["required"];
    }
    for (const k of ["default", "example"] as const) {
      if (p[k] === undefined) continue;
      if (!isScalar(p[k])) return fail("E_OP_FORMAT", `${where}.${name}.${k} must be a string, number or boolean`);
      o[k] = p[k] as string | number | boolean;
    }
    if (p["enum"] !== undefined) {
      if (!Array.isArray(p["enum"]) || p["enum"].length > 100 || !p["enum"].every((x) => typeof x === "string" || typeof x === "number"))
        return fail("E_OP_FORMAT", `${where}.${name}.enum must be a list of strings or numbers`);
      o.enum = p["enum"] as (string | number)[];
    }
    out[name] = o;
  }
  return out;
}

/** Every `{{name}}` in the strings of `v`. */
function placeholders(v: unknown, out: Set<string>): Set<string> {
  if (typeof v === "string") for (const m of v.matchAll(PLACEHOLDER_RE)) out.add(m[1]!);
  else if (Array.isArray(v)) v.forEach((x) => placeholders(x, out));
  else if (isObj(v)) for (const x of Object.values(v)) placeholders(x, out);
  return out;
}

// --- http ------------------------------------------------------------------------------------------------------------

const ALWAYS_STRIPPED = new Set(["cookie", "set-cookie", "authorization", "proxy-authorization"]);
const isStrippedHeader = (name: string): boolean => {
  const n = name.toLowerCase();
  return ALWAYS_STRIPPED.has(n) || /csrf|xsrf/.test(n);
};
/** Persisted-query operation names that look like a change (the query text is not in the file). */
const WRITE_OPERATION_NAME = /^(?:create|update|delete|remove|set|add|post|send|submit|save|edit|cancel|book|buy|pay|purchase|order|mutation|mutate)/i;

function graphqlText(body: unknown): { query?: string; operationName?: string; persisted: boolean } | null {
  let b: unknown = body;
  if (typeof body === "string") {
    try {
      b = JSON.parse(body);
    } catch {
      const q = body.match(/"query"\s*:\s*"((?:[^"\\]|\\.)*)"/);
      if (!q) return null;
      return { query: q[1]!, persisted: false };
    }
  }
  if (!isObj(b)) return null;
  const query = typeof b["query"] === "string" ? b["query"] : undefined;
  const operationName = typeof b["operationName"] === "string" ? b["operationName"] : undefined;
  const ext = b["extensions"];
  const persisted = isObj(ext) && isObj(ext["persistedQuery"]);
  if (query === undefined && !persisted) return null;
  return { query, operationName, persisted };
}

function checkHttpRequest(rawReq: unknown, ctx: OpContext): { req: OpRequest; stripped: string[] } {
  if (!isObj(rawReq)) return fail("E_OP_FORMAT", "an http op needs a `request` object (method, url)");
  const methodRaw = rawReq["method"];
  if (typeof methodRaw !== "string" || methodRaw.trim() === "") return fail("E_OP_FORMAT", "request.method is required");
  const method = methodRaw.trim().toUpperCase();
  const url = optString(rawReq, "url", "request", 4000);
  if (!url) return fail("E_OP_FORMAT", "request.url is required");

  // host first: it must be the app's own https host (E16-S20)
  const relative = url.startsWith("/") && !url.startsWith("//") && !url.includes("\\");
  if (!relative) {
    if (!/^https:\/\//i.test(url)) return fail("E_OP_HOST", "request.url must be an https URL on the app's own host, or a path starting with /");
    const authority = url.slice(8).split(/[/?#]/, 1)[0] ?? "";
    if (/[{}]/.test(authority)) return fail("E_OP_HOST", "request.url: the host cannot be a {{slot}}");
    if (authority.includes("@")) return fail("E_OP_HOST", "request.url: a user name or password in the address is not allowed");
    let origin: string;
    try {
      origin = new URL(url.replace(PLACEHOLDER_RE, "x")).origin;
    } catch {
      return fail("E_OP_FORMAT", "request.url is not a valid address");
    }
    if (!ctx.isOwnOrigin(origin)) return fail("E_OP_HOST", `request.url host ${new URL(origin).host} is not this app's own host`);
  }

  // then writes (E16-S20: reads only; a GraphQL query over POST is a read)
  const hasBody = rawReq["body"] !== undefined && rawReq["body"] !== null;
  if (method === "GET" || method === "HEAD") {
    if (hasBody) return fail("E_OP_WRITE", `${method} with a body is not a plain read`);
  } else if (method === "POST") {
    const g = graphqlText(rawReq["body"]);
    if (!g) return fail("E_OP_WRITE", "POST is kept only for a GraphQL query (a body with a `query`); other POSTs change things and stay on the screen path");
    if (g.query !== undefined && /\b(?:mutation|subscription)\b/.test(g.query))
      return fail("E_OP_WRITE", "this GraphQL operation is a mutation or subscription, not a query");
    if (g.persisted && g.query === undefined && (!g.operationName || WRITE_OPERATION_NAME.test(g.operationName)))
      return fail("E_OP_WRITE", "a persisted GraphQL call is kept only with a read-looking operationName");
  } else {
    return fail("E_OP_WRITE", `method ${method} is not a read (only GET, HEAD, and POST for a GraphQL query)`);
  }

  const req: OpRequest = { method: method as OpRequest["method"], url };
  if (rawReq["query"] !== undefined) {
    const q = rawReq["query"];
    if (!isObj(q) || !Object.values(q).every(isScalar)) return fail("E_OP_FORMAT", "request.query must be an object of strings, numbers or booleans");
    req.query = q as Record<string, string | number | boolean>;
  }
  const stripped: string[] = [];
  if (rawReq["headers"] !== undefined) {
    const h = rawReq["headers"];
    if (!isObj(h) || !Object.values(h).every((x) => typeof x === "string")) return fail("E_OP_FORMAT", "request.headers must be an object of strings");
    const kept: Record<string, string> = {};
    for (const [k, v] of Object.entries(h as Record<string, string>)) {
      if (isStrippedHeader(k)) stripped.push(k);
      else kept[k] = v;
    }
    req.headers = kept;
  }
  if (hasBody) req.body = rawReq["body"];
  return { req, stripped };
}

// --- uia and cli ----------------------------------------------------------------------------------------------------

const UIA_READS = new Set(["Name", "Value", "Text"]);
const UIA_ACTIONS = new Set(["Invoke", "Toggle", "SetValue", "SelectionItem", "ExpandCollapse", "Select", "Scroll", "ScrollItem", "Click", "Type"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish", "csh", "tcsh", "cmd", "cmd.exe", "powershell", "powershell.exe", "pwsh", "pwsh.exe", "wsl", "wsl.exe"]);

const UIA_VERBS = new Set<string>(["invoke", "toggle", "select", "expand", "collapse", "focus", "setvalue", "readname", "readvalue", "readtext", "wait", "close_created"]);
/** Raw input: it moves the owner's real cursor and needs the window in front, so a step never uses it. */
const UIA_RAW_INPUT = new Set(["click", "doubleclick", "rightclick", "type", "sendkeys", "keys", "key", "mouse", "press", "hotkey", "drag", "scroll"]);
/** A control whose name says it saves, sends, pays or deletes is a change to the owner's data, not a read. */
const UIA_WRITE_NAME = /^\s*(?:save|delete|remove|erase|send|submit|pay|buy|purchase|order|confirm|publish|post|overwrite|replace all|install|uninstall|format|empty|clear all|reply|forward)\b/i;
const UIA_WRITE_ID = /^(?:save|delete|remove|erase|send|submit|pay|buy|purchase|publish|post|overwrite|install|uninstall|format)(?:[A-Z_]|$)/;
export const UIA_MAX_STEPS = 60;
export const UIA_MAX_SETTLE_MS = 10_000;

function checkUiaStep(s: unknown, i: number, declared: Set<string>): OpUiaStep {
  const where = `uia.steps[${i}]`;
  if (!isObj(s)) return fail("E_OP_FORMAT", `${where} must be an object`);
  const verb = s["verb"];
  if (typeof verb !== "string") return fail("E_OP_FORMAT", `${where}.verb is required`);
  const v = verb.toLowerCase();
  if (UIA_RAW_INPUT.has(v)) return fail("E_OP_WRITE", `${where}: ${verb} is mouse or keyboard input; a step uses UI Automation patterns (invoke, select, setvalue, ...) so the owner's own cursor is never moved`);
  if (!UIA_VERBS.has(v)) return fail("E_OP_FORMAT", `${where}.verb "${verb}" is not one of ${[...UIA_VERBS].join(", ")}`);
  const step: OpUiaStep = { verb: v as UiaVerb };
  for (const k of ["id", "name", "type", "cls", "value", "as", "expect"] as const) {
    const x = optString(s, k, where, 500);
    if (x !== undefined) step[k] = x;
  }
  if (v !== "wait" && v !== "close_created" && step.id === undefined && step.name === undefined && step.type === undefined && step.cls === undefined)
    return fail("E_OP_FORMAT", `${where} needs id, name, type or cls: say which control`);
  if (v === "setvalue" && step.value === undefined) return fail("E_OP_FORMAT", `${where}: setvalue needs a value`);
  if (["invoke", "toggle", "select", "expand", "collapse"].includes(v)) {
    if (step.name !== undefined && UIA_WRITE_NAME.test(step.name)) return fail("E_OP_WRITE", `${where}: "${step.name}" saves or changes the owner's data; learned ops only read`);
    if (step.id !== undefined && UIA_WRITE_ID.test(step.id.replace(/^./, (c) => c.toLowerCase()))) return fail("E_OP_WRITE", `${where}: control id ${step.id} saves or changes the owner's data; learned ops only read`);
  }
  if (s["foreach_char"] !== undefined) {
    const f = s["foreach_char"];
    if (typeof f !== "string" || !declared.has(f)) return fail("E_OP_FORMAT", `${where}.foreach_char must name a declared argument`);
    step.foreach_char = f;
  }
  if (s["settle"] !== undefined) {
    const t = s["settle"];
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t > UIA_MAX_SETTLE_MS) return fail("E_OP_FORMAT", `${where}.settle must be an integer from 0 to ${UIA_MAX_SETTLE_MS} (milliseconds)`);
    step.settle = t;
  }
  if (s["creates"] !== undefined) {
    if (typeof s["creates"] !== "boolean") return fail("E_OP_FORMAT", `${where}.creates must be true or false`);
    if (s["creates"]) step.creates = true;
  }
  return step;
}

function checkUia(raw: unknown, declared: Set<string>): OpUia {
  if (!isObj(raw)) return fail("E_OP_FORMAT", "a uia op needs a `uia` object (window and steps, or path and read)");
  if (raw["steps"] !== undefined) return checkUiaSteps(raw, declared);
  const pattern = raw["pattern"];
  if (pattern !== undefined) {
    if (typeof pattern === "string" && UIA_ACTIONS.has(pattern))
      return fail("E_OP_WRITE", `uia pattern ${pattern} acts on a control; learned ops only read (changes stay on the screen path)`);
    if (typeof pattern !== "string" || !UIA_READS.has(pattern)) return fail("E_OP_FORMAT", "uia.pattern must be Name, Value or Text");
  }
  const read = raw["read"] ?? pattern;
  if (typeof read !== "string" || !UIA_READS.has(read)) return fail("E_OP_FORMAT", "uia.read must be Name, Value or Text");
  const p = raw["path"];
  if (!Array.isArray(p) || p.length === 0 || p.length > 32) return fail("E_OP_FORMAT", "uia.path must be a list of 1 to 32 control steps");
  const steps = p.map((s, i) => {
    if (!isObj(s)) return fail("E_OP_FORMAT", `uia.path[${i}] must be an object`);
    const step: NonNullable<OpUia["path"]>[number] = {};
    for (const k of ["controlType", "name", "automationId", "className"] as const) {
      const v = optString(s, k, `uia.path[${i}]`, 500);
      if (v !== undefined) step[k] = v;
    }
    if (Object.keys(step).length === 0) return fail("E_OP_FORMAT", `uia.path[${i}] needs controlType, name, automationId or className`);
    return step;
  });
  return { path: steps, read: read as NonNullable<OpUia["read"]> };
}

function checkUiaSteps(raw: Record<string, unknown>, declared: Set<string>): OpUia {
  const w = raw["window"];
  if (!isObj(w)) return fail("E_OP_FORMAT", "uia.window is required: say which window to work in (name, cls or process)");
  const window: OpUiaWindow = {};
  for (const k of ["name", "cls", "process"] as const) {
    const x = optString(w, k, "uia.window", 300);
    if (x !== undefined) window[k] = x;
  }
  if (Object.keys(window).length === 0) return fail("E_OP_FORMAT", "uia.window needs name, cls or process");
  const list = raw["steps"];
  if (!Array.isArray(list) || list.length === 0 || list.length > UIA_MAX_STEPS) return fail("E_OP_FORMAT", `uia.steps must be a list of 1 to ${UIA_MAX_STEPS} steps`);
  const steps = list.map((s, i) => checkUiaStep(s, i, declared));
  const out: OpUia = { window, steps };
  if (raw["settle_ms"] !== undefined) {
    const t = raw["settle_ms"];
    if (typeof t !== "number" || !Number.isInteger(t) || t < 0 || t > UIA_MAX_SETTLE_MS) return fail("E_OP_FORMAT", `uia.settle_ms must be an integer from 0 to ${UIA_MAX_SETTLE_MS}`);
    out.settle_ms = t;
  }
  if (raw["scratch"] !== undefined) {
    const sc = raw["scratch"];
    const ct = isObj(sc) ? optString(sc, "controlType", "uia.scratch", 100) : undefined;
    if (!ct) return fail("E_OP_FORMAT", "uia.scratch must be {controlType}");
    out.scratch = { controlType: ct };
  }
  const needsScratch = steps.some((s) => s.verb === "setvalue" || s.verb === "close_created");
  if (needsScratch && !out.scratch)
    return fail("E_OP_WRITE", "setvalue and close_created only touch a scratch element the op opens itself (a new tab or window): declare uia.scratch {controlType} and mark the opening step creates: true. Writing into the owner's own document is never saved");
  if (needsScratch && !steps.some((s) => s.creates)) return fail("E_OP_WRITE", "uia.scratch is declared but no step has creates: true");
  return out;
}

function checkCli(raw: unknown, ctx: OpContext): OpCli {
  if (!isObj(raw)) return fail("E_OP_FORMAT", "a cli op needs a `cli` object (command, args)");
  const command = optString(raw, "command", "cli", 500);
  if (!command || !/^[\w.+:/\\ -]+$/.test(command) || command.trim() !== command)
    return fail("E_OP_FORMAT", "cli.command must be one program name or path, with no shell characters");
  const base = command.split(/[/\\]/).pop()!.toLowerCase();
  if (SHELLS.has(base)) return fail("E_OP_WRITE", `${base} is a shell and can run anything; a read-only op names the program itself`);
  const args = raw["args"] ?? [];
  if (!Array.isArray(args) || args.length > 64 || !args.every((a) => typeof a === "string" && a.length <= 2000))
    return fail("E_OP_FORMAT", "cli.args must be a list of up to 64 strings");
  for (const a of args as string[]) {
    for (const m of a.matchAll(/\b[a-z][a-z0-9+.-]*:\/\/[^\s"'<>]+/gi)) {
      const u = m[0].replace(PLACEHOLDER_RE, "x");
      let origin = "";
      try {
        const parsed = new URL(u);
        origin = parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : "";
      } catch {
        origin = "";
      }
      if (!origin || !ctx.isOwnOrigin(origin)) return fail("E_OP_HOST", "a cli argument holds an address that is not the app's own https host");
    }
  }
  const out: OpCli = { command, args: args as string[] };
  if (raw["timeout_ms"] !== undefined) {
    const t = raw["timeout_ms"];
    if (typeof t !== "number" || !Number.isInteger(t) || t < 1 || t > 600_000) return fail("E_OP_FORMAT", "cli.timeout_ms must be an integer from 1 to 600000");
    out.timeout_ms = t;
  }
  return out;
}

// --- the gate ----------------------------------------------------------------------------------------------------------

const KNOWN_KEYS = new Set([
  "kind", "name", "description", "version", "readOnly", "auth", "public", "params", "slots", "request", "uia", "cli", "response", "checks",
  "example", "provenance", "volatile", "learnedLoggedIn", "minTier", "trigger", "match", "untrusted",
]);

function build(raw: unknown, ctx: OpContext): { op: AppOp; stripped: string[]; ignored: string[] } {
  if (!isObj(raw)) return fail("E_OP_FORMAT", "an op must be a JSON object");
  let size = 0;
  try {
    size = JSON.stringify(raw).length;
  } catch {
    return fail("E_OP_FORMAT", "an op must be plain JSON");
  }
  if (size > OP_MAX_BYTES) return fail("E_OP_FORMAT", `an op is at most ${OP_MAX_BYTES} bytes`);

  const kind = raw["kind"];
  if (kind !== "http" && kind !== "uia" && kind !== "cli") return fail("E_OP_FORMAT", "kind must be http, uia or cli");
  const name = raw["name"];
  if (typeof name !== "string" || !NAME_RE.test(name))
    return fail("E_OP_FORMAT", "name must be 1 to 64 characters: lower-case letters, digits, _ or - (it is the file name)");
  const description = optString(raw, "description", "op", 1000);
  if (!description || description.trim() === "") return fail("E_OP_FORMAT", "description is required (say in plain words what the op reads)");

  if (raw["readOnly"] === false) return fail("E_OP_WRITE", "readOnly is false: ops that change things are never saved (R75)");
  if (kind === "cli" && raw["readOnly"] !== true)
    return fail("E_OP_WRITE", "a cli op must say readOnly: true (the template cannot be checked, and the terminal asks every time)");

  let auth: OpAuth = "pane-profile";
  if (raw["auth"] !== undefined) {
    if (raw["auth"] !== "pane-profile" && raw["auth"] !== "none") return fail("E_OP_FORMAT", "auth must be pane-profile or none");
    auth = raw["auth"];
  } else if (raw["public"] === true) {
    auth = "none";
  }

  const params = normParams(raw["params"], "params");
  const slots = raw["slots"] !== undefined ? normParams(raw["slots"], "slots") : undefined;

  const op: AppOp = { kind, name, description, readOnly: true, auth, params, checks: [], untrusted: true };
  if (slots) op.slots = slots;
  const version = raw["version"];
  if (version !== undefined) {
    if (typeof version !== "string" && typeof version !== "number") return fail("E_OP_FORMAT", "version must be a string or number");
    op.version = String(version);
  }

  let stripped: string[] = [];
  if (kind === "http") {
    const r = checkHttpRequest(raw["request"], ctx);
    op.request = r.req;
    stripped = r.stripped;
  } else if (kind === "uia") {
    op.uia = checkUia(raw["uia"], new Set([...Object.keys(params), ...Object.keys(slots ?? {})]));
  } else {
    op.cli = checkCli(raw["cli"], ctx);
  }

  if (raw["response"] !== undefined) {
    const r = raw["response"];
    if (!isObj(r)) return fail("E_OP_FORMAT", "response must be an object (extract, format)");
    const resp: OpResponse = {};
    const ex = r["extract"];
    if (ex !== undefined) {
      if (typeof ex === "string") resp.extract = ex;
      else if (isObj(ex) && Object.values(ex).every((x) => typeof x === "string")) resp.extract = ex as Record<string, string>;
      else return fail("E_OP_FORMAT", "response.extract must be a path string or an object of name -> path");
    }
    if (r["format"] !== undefined) {
      if (r["format"] !== "json" && r["format"] !== "text" && r["format"] !== "html") return fail("E_OP_FORMAT", "response.format must be json, text or html");
      resp.format = r["format"];
    }
    op.response = resp;
  }
  if (raw["checks"] !== undefined) {
    if (!Array.isArray(raw["checks"]) || raw["checks"].length > 50) return fail("E_OP_FORMAT", "checks must be a list of up to 50 checks");
    op.checks = raw["checks"];
  }
  if (raw["example"] !== undefined) op.example = raw["example"];
  if (raw["provenance"] !== undefined) {
    const p = raw["provenance"];
    if (!isObj(p) || Object.keys(p).length > 8 || !Object.values(p).every((x) => typeof x === "string" || typeof x === "number"))
      return fail("E_OP_FORMAT", "provenance must be an object of up to 8 strings or numbers");
    op.provenance = p as Record<string, string | number>;
  }
  for (const k of ["volatile", "learnedLoggedIn"] as const) {
    if (raw[k] === undefined) continue;
    if (typeof raw[k] !== "boolean") return fail("E_OP_FORMAT", `${k} must be true or false`);
    op[k] = raw[k] as boolean;
  }
  if (raw["minTier"] !== undefined) {
    if (typeof raw["minTier"] !== "number" && typeof raw["minTier"] !== "string") return fail("E_OP_FORMAT", "minTier must be a number or string");
    op.minTier = raw["minTier"];
  }
  if (raw["trigger"] !== undefined) op.trigger = raw["trigger"];
  if (raw["match"] !== undefined) op.match = raw["match"];

  // every {{slot}} must be a declared argument
  const declared = new Set([...Object.keys(params), ...Object.keys(slots ?? {})]);
  const used = placeholders({ request: op.request, uia: op.uia, cli: op.cli }, new Set());
  for (const u of used) if (!declared.has(u)) return fail("E_OP_FORMAT", `{{${u}}} is used but not declared in params`);

  // secrets (E19-S04): everything but the structural enums, scanned after the format is known good
  const { kind: _k, auth: _a, untrusted: _u, ...content } = raw;
  void _k; void _a; void _u;
  for (const leaf of leaves(content, "", null, [])) {
    const f = secretFormat(leaf.text);
    if (f) return fail("E_OP_SECRET", `${leaf.path || "op"} holds what looks like a live credential (${f}); it is not saved`);
  }

  // injection (E10-S06): every string of the op, example included
  const all = leaves(content, "", null, []).map((l) => l.text).join("\n");
  const scan = scanText(all);
  if (!scan.ok) return fail("E_OP_INJECTION", `op text refused by the injection scan (${scan.rule}): ${scan.reason}`);

  const ignored = Object.keys(raw).filter((k) => !KNOWN_KEYS.has(k)).sort();
  return { op, stripped, ignored };
}

/**
 * Checks one op against every save-time rule and returns the cleaned op, or the first refusal. Never throws on bad
 * input and never echoes a secret value.
 */
export function validateAppOp(raw: unknown, ctx: OpContext): OpResult {
  try {
    const r = build(raw, ctx);
    return { ok: true, op: r.op, stripped: r.stripped, ignored: r.ignored };
  } catch (err) {
    if (err instanceof Refuse) return { ok: false, code: err.code, reason: err.message };
    throw err;
  }
}

/** validateAppOp over file text. */
export function parseAppOpFile(text: string, ctx: OpContext): OpResult {
  if (text.length > OP_MAX_BYTES * 2) return { ok: false, code: "E_OP_FORMAT", reason: `an op file is at most ${OP_MAX_BYTES} bytes` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (err) {
    return { ok: false, code: "E_OP_FORMAT", reason: `not valid JSON: ${(err as Error).message}` };
  }
  return validateAppOp(raw, ctx);
}

/**
 * Reads `<skillDir>/ops/*.json` and re-checks every file with the save-time rules (a hand-edited file gets no pass).
 * Good ops come back sorted by file name; a bad file is listed in `problems`, never thrown and never loaded.
 */
export function loadAppOps(skillDir: string, ctx: OpContext): { ops: AppOp[]; problems: OpProblem[] } {
  const ops: AppOp[] = [];
  const problems: OpProblem[] = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(path.join(skillDir, OPS_DIR), { withFileTypes: true });
  } catch {
    return { ops, problems };
  }
  const names = entries.filter((e) => e.isFile() && e.name.endsWith(".json")).map((e) => e.name).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const file of names) {
    const rel = `${OPS_DIR}/${file}`;
    let text: string;
    try {
      text = fs.readFileSync(path.join(skillDir, OPS_DIR, file), "utf8");
    } catch (err) {
      problems.push({ file: rel, code: "E_OP_FORMAT", reason: `cannot read: ${(err as Error).message}` });
      continue;
    }
    const r = parseAppOpFile(text, ctx);
    if (!r.ok) {
      problems.push({ file: rel, code: r.code, reason: r.reason });
    } else if (`${r.op.name}.json` !== file) {
      problems.push({ file: rel, code: "E_OP_FORMAT", reason: `the file is named ${file} but the op is named ${r.op.name}` });
    } else {
      ops.push(r.op);
    }
  }
  return { ops, problems };
}
