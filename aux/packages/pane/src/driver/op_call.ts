// R75-4 (v0.11.0): rung 0 of the driver ladder, a learned op called straight from the agent (CHANGELOG R75,
// docs/research/api-anything-proposal.md section 3.5 and card R75-4; op file format docs/app-ops.md, R75-1).
//
//  * pane-profile op: the op's `fetch` runs INSIDE the app's own open pane through CDP Runtime.evaluate. The request
//    carries the pane's own login and goes out through the pane's existing egress tunnel, so it is audited there and
//    Trellis never reads, stores or forwards a login value (the expression below has no way to read one: it only asks
//    the page's fetch to include its credentials).
//  * auth: none op (public data): one net request through the core egress fetch, the same path as the web tool.
//  * Pacing about 1 s +/-30% per host (OpPacer); a 429 comes back as `rate_limited`, a 401 as `login_expired`.
//  * Every call records ONE timeline step, tier "API", with hashes and counts only (no body, no argument values).
//  * The result is tagged untrusted (E10-S06): an answer is data, never an instruction.
//  * Trust modes: the pane's mode gate is asked about a read (page_tool, not state changing). allow runs it, confirm
//    asks the owner (Apprentice: every run), draft is not run.
//  * Open by default: no allow-list of hosts beyond "the op's own host is the pane's site".
//
// Drift and fallback (R75-5, proposal 3.6): a call whose checks fail, whose extract is missing, whose answer is no longer
// JSON or whose address now answers 4xx says the site CHANGED, so the op is marked stale (OpStaleStore) and the agent drops
// to the page tools: the step reads "API <op> (failed) -> page" and the answer says to re-learn it in Apprentice. There is
// no silent self-heal. A login that ended (401 / sign-in redirect), a 429, a challenge page, a 403, a 5xx or a network error
// say nothing about the op: the call falls back too but the op stays fresh, and a 429 / challenge cools the host down (no
// request at all until it is over). A challenge page is never solved or retried here.
// The classification (only drift is "stale"; throttled, challenged, logged-out and failed servers are "inconclusive, nothing
// was learned about the op") and the per-host cool-down with a Retry-After are ported from API-Anything (MIT, pinned commit
// 5787947: src/checks.ts judgeCase, src/execute.ts coolDown / markStale); the code below is written for Trellis's own paths
// (pane CDP and core egress only) and no site spec of theirs is used. The notice is in THIRD_PARTY_NOTICES.md.
// In-page fetch idea and pacing numbers come from the proposal. No network in tests.

import { createHash } from "node:crypto";
import type { ActInfo, ModeDecision } from "./actions.ts";

// ---------------------------------------------------------------------------------------------- types

/** What this file needs of an op (structurally the `AppOp` of @trellis/skills; @trellis/pane has no dependency on it). */
export interface OpLike {
  kind: "http" | "uia" | "cli";
  name: string;
  description: string;
  auth: "pane-profile" | "none";
  params: Record<string, OpParamLike>;
  slots?: Record<string, OpParamLike>;
  request?: { method: string; url: string; query?: Record<string, string | number | boolean>; headers?: Record<string, string>; body?: unknown };
  response?: { extract?: string | Record<string, string>; format?: "json" | "text" | "html" };
  checks: unknown[];
  readOnly?: boolean;
  untrusted?: boolean;
}
export interface OpParamLike {
  type?: "string" | "number" | "integer" | "boolean";
  description?: string;
  required?: boolean;
  default?: string | number | boolean;
  enum?: (string | number)[];
}

export type OpSend = (method: string, params?: Record<string, unknown>) => Promise<unknown>;
export interface OpFetchResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}
/** The agent's socket fetch through core egress (the `ctx.fetch` the web tool uses). */
export type OpFetch = (url: string, init: { method: string; headers?: Record<string, string>; signal?: AbortSignal }) => Promise<OpFetchResponse>;

export type OpErrorCode =
  | "op_bad_args"
  | "op_not_found"
  | "op_unsupported"
  | "op_no_pane"
  | "op_wrong_page"
  | "op_no_egress"
  | "op_fetch_failed"
  | "op_http_error"
  | "login_expired"
  | "rate_limited"
  | "op_not_json"
  | "op_too_large"
  | "op_check_failed"
  | "op_extract_missing"
  | "op_stale"
  | "op_challenged"
  | "mode_drafted"
  | "approval_denied"
  | "aborted";

export class OpCallError extends Error {
  readonly code: OpErrorCode;
  readonly status?: number;
  constructor(code: OpErrorCode, message: string, status?: number) {
    super(message);
    this.name = "OpCallError";
    this.code = code;
    if (status !== undefined) this.status = status;
  }
}

// ---------------------------------------------------------------------------------------------- drift (R75-5)

/** Failures where the agent should look at the page instead (the op did not work this time). */
const FALLBACK_CODES = new Set<OpErrorCode>(["login_expired", "rate_limited", "op_challenged", "op_check_failed", "op_extract_missing", "op_http_error", "op_not_json", "op_fetch_failed", "op_too_large", "op_wrong_page", "op_no_pane", "op_no_egress", "op_stale"]);

/** 4xx answers that say nothing about the op: login ended, this network refused, request timed out, rate limit, too early. */
const NOT_DRIFT_4XX = new Set([401, 403, 407, 408, 421, 425, 429]);

/**
 * Which failures mean the SITE changed (the op is stale) and which only mean "not now". Ported from API-Anything's rule that
 * a challenge, a sign-in page, a rate limit or a failing server "says nothing about the op": inconclusive, not stale.
 */
export function classifyOpFailure(code: OpErrorCode, status?: number): { stale: boolean; fallback: boolean } {
  let stale = false;
  if (code === "op_check_failed" || code === "op_extract_missing" || code === "op_not_json") stale = true;
  else if (code === "op_http_error" && status !== undefined && status >= 400 && status < 500 && !NOT_DRIFT_4XX.has(status)) stale = true;
  return { stale, fallback: FALLBACK_CODES.has(code) };
}

/** Words a bot check or "verify you are human" page carries (any status). */
const CHALLENGE_WORDS = /just a moment|cf-chl|challenge-platform|checking your browser|attention required|verify you are (?:a )?human|are you a robot|are you human|captcha|px-captcha|datadome|perimeterx|unusual traffic|press (?:&|and) hold/i;
/** The few that a normal 200 page would not carry by chance (a bot-check page served with 200). */
const CHALLENGE_STRONG = /just a moment|cf-chl|challenge-platform|checking your browser|px-captcha|datadome|verify you are (?:a )?human/i;

/**
 * Whether an answer is the site's bot check (a challenge page, a captcha, "verify you are human"). The op never solves one:
 * the host cools down and the agent uses the page. `mitigated` is the cf-mitigated header.
 */
export function looksLikeChallenge(status: number, type: string, text: string, mitigated: string): boolean {
  if (/challenge/i.test(mitigated)) return true;
  const htmlish = /html/i.test(type) || /^\s*</.test(text);
  if (!htmlish) return false;
  const head = text.slice(0, 30_000);
  if (status === 403 || status === 429 || status === 503 || status === 401) return CHALLENGE_WORDS.test(head);
  if (status === 200 || status === 202) return text.length < 60_000 && CHALLENGE_STRONG.test(head);
  return false;
}

export const COOLDOWN_DEFAULT_MS = 60_000;
export const COOLDOWN_MIN_MS = 5_000;
export const COOLDOWN_MAX_MS = 10 * 60_000;
export const CHALLENGE_COOLDOWN_MS = 5 * 60_000;

/** A Retry-After header (seconds or an HTTP date) as a cool-down in ms, kept between 5 s and 10 min; one minute when absent. */
export function parseRetryAfter(v: string | null | undefined, now = Date.now()): number {
  const t = (v ?? "").trim();
  let ms = NaN;
  if (/^\d+(\.\d+)?$/.test(t)) ms = Number(t) * 1000;
  else if (t) {
    const at = Date.parse(t);
    if (!Number.isNaN(at)) ms = at - now;
  }
  if (!Number.isFinite(ms)) return COOLDOWN_DEFAULT_MS;
  return Math.min(COOLDOWN_MAX_MS, Math.max(COOLDOWN_MIN_MS, Math.round(ms)));
}

/** Why an op is stale: kept per app and op, with the hash of the op as it was learned (a re-learned op is a new hash). */
export interface OpStaleMark {
  at: string;
  code: string;
  status?: number;
  reason: string;
  op_sha256: string;
}
export interface OpStaleStore {
  get(app: string, op: string): OpStaleMark | undefined;
  set(app: string, op: string, mark: OpStaleMark): void;
  clear(app: string, op: string): void;
}
export class MemoryOpStaleStore implements OpStaleStore {
  private readonly m = new Map<string, OpStaleMark>();
  get(app: string, op: string): OpStaleMark | undefined {
    return this.m.get(`${app}\u0000${op}`);
  }
  set(app: string, op: string, mark: OpStaleMark): void {
    this.m.set(`${app}\u0000${op}`, mark);
  }
  clear(app: string, op: string): void {
    this.m.delete(`${app}\u0000${op}`);
  }
}

/** The hash of an op as stored; a stale mark holds only while the op is unchanged. */
export function opSha256(op: OpLike): string {
  return createHash("sha256").update(JSON.stringify(op)).digest("hex");
}

export const RELEARN_HINT = "Re-learn it in Apprentice mode (the owner switches the mission to Apprentice and asks the agent to learn this app's API).";

export interface OpBuiltRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body?: string;
}

export interface OpCallOk {
  ok: true;
  tier: "API";
  via: "pane" | "egress";
  data: unknown;
  status: number;
  host: string;
  ms: number;
  bytes: number;
}
export interface OpCallFail {
  ok: false;
  tier: "API";
  code: OpErrorCode;
  message: string;
  status?: number;
  host?: string;
  ms: number;
  /** The site changed under the op (drift): the op is stale until re-learned. */
  stale?: true;
  /** The agent should use the page tools (rung 1/2/3) for this read. */
  fallback?: true;
}
export type OpCallResult = OpCallOk | OpCallFail;

// ---------------------------------------------------------------------------------------------- request building

/** Headers that carry a login: never sent by an op (the pane supplies its own at replay time). */
function isLoginHeader(name: string): boolean {
  return /^(cookie|set-cookie|authorization|proxy-authorization)$/i.test(name) || /csrf|xsrf/i.test(name);
}

const PLACEHOLDER = /\{\{\s*([A-Za-z_][\w-]*)\s*\}\}/g;
const WHOLE_PLACEHOLDER = /^\{\{\s*([A-Za-z_][\w-]*)\s*\}\}$/;

type Scalar = string | number | boolean;

function badArgs(message: string): never {
  throw new OpCallError("op_bad_args", message);
}

/** Checks the arguments against the op's params/slots: required, type, enum, unknown names; applies defaults. */
function resolveArgs(op: OpLike, args: Record<string, unknown>): Record<string, Scalar> {
  const decl: Record<string, OpParamLike> = { ...op.params, ...(op.slots ?? {}) };
  for (const k of Object.keys(args)) if (!(k in decl)) badArgs(`${op.name} has no argument "${k}" (it takes: ${Object.keys(decl).join(", ") || "none"})`);
  const out: Record<string, Scalar> = {};
  for (const [k, p] of Object.entries(decl)) {
    let v: unknown = args[k];
    if (v === undefined || v === null) {
      if (p.default !== undefined) v = p.default;
      else if (p.required) badArgs(`${op.name} needs "${k}"${p.description ? ` (${p.description})` : ""}`);
      else continue;
    }
    switch (p.type) {
      case "number":
      case "integer": {
        const n = typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
        if (!Number.isFinite(n) || (p.type === "integer" && !Number.isInteger(n))) badArgs(`"${k}" must be ${p.type === "integer" ? "a whole number" : "a number"}`);
        v = n;
        break;
      }
      case "boolean":
        if (v === "true") v = true;
        else if (v === "false") v = false;
        if (typeof v !== "boolean") badArgs(`"${k}" must be true or false`);
        break;
      case "string":
        if (typeof v === "number" || typeof v === "boolean") v = String(v);
        if (typeof v !== "string") badArgs(`"${k}" must be text`);
        break;
      default:
        if (typeof v !== "string" && typeof v !== "number" && typeof v !== "boolean") badArgs(`"${k}" must be text, a number or true/false`);
    }
    if (p.enum && !p.enum.includes(v as string | number)) badArgs(`"${k}" must be one of: ${p.enum.join(", ")}`);
    out[k] = v as Scalar;
  }
  return out;
}

/** `{{x}}` inside a string: a whole-string slot keeps its type, a slot inside text is its string form. */
function fillValue(v: unknown, vals: Record<string, Scalar>): unknown {
  if (typeof v === "string") {
    const w = WHOLE_PLACEHOLDER.exec(v);
    if (w) return w[1]! in vals ? vals[w[1]!] : "";
    return v.replace(PLACEHOLDER, (_m, n: string) => (n in vals ? String(vals[n]) : ""));
  }
  if (Array.isArray(v)) return v.map((x) => fillValue(x, vals));
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, fillValue(x, vals)]));
  return v;
}

/**
 * Turns an op and its arguments into one request. A slot is percent-encoded into the path or query, so a value can
 * never start a new host. A relative url (`/api/x`) resolves against `origin` (the pane's page).
 */
export function buildOpRequest(op: OpLike, args: Record<string, unknown>, origin?: string): OpBuiltRequest {
  const req = op.request;
  if (op.kind !== "http" || !req) throw new OpCallError("op_unsupported", `${op.name} is a ${op.kind} op; only http ops run here`);
  const vals = resolveArgs(op, args);
  const path = req.url.replace(PLACEHOLDER, (_m, n: string) => (n in vals ? encodeURIComponent(String(vals[n])) : ""));
  let url: URL;
  try {
    url = path.startsWith("/") && !path.startsWith("//") ? new URL(path, origin || undefined) : new URL(path);
  } catch {
    throw new OpCallError("op_unsupported", `${op.name}: its address has no site to resolve against (${origin ? "bad url" : "no open page"})`);
  }
  for (const [k, qv] of Object.entries(req.query ?? {})) {
    const f = fillValue(qv, vals);
    if (f === "" && typeof qv === "string" && WHOLE_PLACEHOLDER.test(qv)) continue; // an optional slot left empty
    url.searchParams.append(k, String(f));
  }
  const headers: Record<string, string> = {};
  for (const [k, hv] of Object.entries(req.headers ?? {})) if (!isLoginHeader(k)) headers[k] = String(fillValue(hv, vals));
  const method = req.method.toUpperCase();
  const out: OpBuiltRequest = { method, url: url.toString(), headers };
  if (req.body !== undefined && method !== "GET" && method !== "HEAD") {
    out.body = JSON.stringify(fillValue(req.body, vals));
    if (!Object.keys(headers).some((h) => h.toLowerCase() === "content-type")) headers["content-type"] = "application/json";
  }
  return out;
}

// ---------------------------------------------------------------------------------------------- extraction

type Tok = { k: "key"; v: string } | { k: "idx"; v: number } | { k: "all" };

function parsePath(path: string): Tok[] | undefined {
  if (!path.startsWith("$")) return undefined;
  const toks: Tok[] = [];
  let i = 1;
  while (i < path.length) {
    const c = path[i]!;
    if (c === ".") {
      i++;
      if (path[i] === "*") {
        toks.push({ k: "all" });
        i++;
        continue;
      }
      const m = /^[^.[\]]+/.exec(path.slice(i));
      if (!m) return undefined;
      toks.push({ k: "key", v: m[0] });
      i += m[0].length;
    } else if (c === "[") {
      const end = path.indexOf("]", i);
      if (end < 0) return undefined;
      const inner = path.slice(i + 1, end).trim();
      i = end + 1;
      if (inner === "*") toks.push({ k: "all" });
      else if (/^\d+$/.test(inner)) toks.push({ k: "idx", v: Number(inner) });
      else if (/^(['"]).*\1$/.test(inner)) toks.push({ k: "key", v: inner.slice(1, -1) });
      else return undefined;
    } else return undefined;
  }
  return toks;
}

/** A small JSONPath: `$`, `.key`, `['key']`, `[n]`, `[*]`, `.*`. A wildcard makes the answer a list. */
export function extractPath(doc: unknown, path: string): { found: true; value: unknown } | { found: false } {
  const toks = parsePath(path);
  if (!toks) return { found: false };
  let cur: unknown[] = [doc];
  let multi = false;
  for (const t of toks) {
    const next: unknown[] = [];
    for (const n of cur) {
      if (t.k === "all") {
        multi = true;
        if (Array.isArray(n)) next.push(...n);
        else if (n && typeof n === "object") next.push(...Object.values(n as object));
      } else if (t.k === "idx") {
        if (Array.isArray(n) && t.v < n.length) next.push(n[t.v]);
      } else if (n && typeof n === "object" && !Array.isArray(n) && Object.prototype.hasOwnProperty.call(n, t.v)) next.push((n as Record<string, unknown>)[t.v]);
    }
    cur = next;
  }
  if (multi) return { found: true, value: cur };
  return cur.length === 1 ? { found: true, value: cur[0] } : { found: false };
}

function evalChecks(checks: unknown[], status: number, doc: unknown, isJson: boolean): string | undefined {
  for (const c of checks) {
    if (!c || typeof c !== "object") continue;
    const o = c as { status?: unknown; path?: unknown; exists?: unknown };
    if (typeof o.status === "number" && o.status !== status) return `status ${status}, expected ${o.status}`;
    if (typeof o.path === "string" && typeof o.exists === "boolean" && isJson) {
      const found = extractPath(doc, o.path).found;
      if (found !== o.exists) return `${o.path} ${found ? "is present" : "is missing"}`;
    }
  }
  return undefined;
}

function stripHtml(s: string): string {
  return s
    .replace(/<(script|style|noscript|template|svg|head)\b[\s\S]*?<\/\1\s*>/gi, "")
    .replace(/<[^>]*>/g, " ")
    .replace(/[ \t\r\f\v]+/g, " ")
    .replace(/ *\n[ \n]*/g, "\n")
    .trim();
}

// ---------------------------------------------------------------------------------------------- pacing

export interface OpPacerOptions {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** 0..1; default Math.random */
  random?: () => number;
  baseMs?: number;
  jitter?: number;
}

/** About 1 s +/-30% between calls to one host (a slot is reserved before sleeping, so parallel calls queue up). */
export class OpPacer {
  private readonly last = new Map<string, number>();
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly baseMs: number;
  private readonly jitter: number;
  constructor(o: OpPacerOptions = {}) {
    this.now = o.now ?? Date.now;
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = o.random ?? Math.random;
    this.baseMs = o.baseMs ?? 1000;
    this.jitter = o.jitter ?? 0.3;
  }
  private readonly cool = new Map<string, { until: number; code: "rate_limited" | "op_challenged"; reason: string }>();

  /** Holds every call to `host` for `ms` (a 429 or a challenge): nothing is sent until it is over. */
  coolDown(host: string, ms: number, code: "rate_limited" | "op_challenged", reason: string): void {
    this.cool.set(host, { until: this.now() + ms, code, reason });
  }
  /** The cool-down in force for `host`, or undefined. */
  cooling(host: string): { code: "rate_limited" | "op_challenged"; reason: string; leftMs: number } | undefined {
    const c = this.cool.get(host);
    if (!c) return undefined;
    const leftMs = c.until - this.now();
    if (leftMs <= 0) {
      this.cool.delete(host);
      return undefined;
    }
    return { code: c.code, reason: c.reason, leftMs };
  }

  async wait(host: string, signal?: AbortSignal): Promise<void> {
    const prev = this.last.get(host);
    const t = this.now();
    if (prev === undefined) {
      this.last.set(host, t);
      return;
    }
    const gap = this.baseMs * (1 - this.jitter + 2 * this.jitter * this.random());
    const at = Math.max(t, prev + gap);
    this.last.set(host, at);
    if (at > t) {
      if (signal?.aborted) throw new OpCallError("aborted", "stopped while waiting to pace the next call");
      await this.sleep(at - t);
    }
  }
}

/** One pacer per node, so every pane and the egress path share one clock per host. */
export const sharedOpPacer = new OpPacer();

// ---------------------------------------------------------------------------------------------- in-page fetch

export const OP_BODY_MAX = 1_000_000;
export const OP_TIMEOUT_MS = 20_000;

/**
 * The expression run through CDP Runtime.evaluate in the app's own page. The page's fetch uses the page's own login
 * (credentials: "include") and egress; nothing here reads a login value, and nothing returned contains one.
 */
export function inPageFetchExpression(req: OpBuiltRequest, timeoutMs = OP_TIMEOUT_MS): string {
  return `(async () => {
  const q = ${JSON.stringify(req)};
  const max = ${OP_BODY_MAX};
  try {
    const init = { method: q.method, headers: q.headers, credentials: "include", redirect: "follow" };
    if (q.body !== undefined) init.body = q.body;
    if (typeof AbortSignal !== "undefined" && AbortSignal.timeout) init.signal = AbortSignal.timeout(${Math.max(1, Math.floor(timeoutMs))});
    const r = await fetch(q.url, init);
    const t = await r.text();
    return { ok: true, status: r.status, type: r.headers.get("content-type") || "", retryAfter: r.headers.get("retry-after") || "", mitigated: r.headers.get("cf-mitigated") || "", url: r.url, redirected: !!r.redirected, truncated: t.length > max, text: t.length > max ? t.slice(0, max) : t };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
})()`;
}

interface RawResponse {
  status: number;
  type: string;
  url: string;
  redirected: boolean;
  truncated: boolean;
  text: string;
  retryAfter: string;
  mitigated: string;
}

async function fetchInPane(send: OpSend, req: OpBuiltRequest, timeoutMs: number): Promise<RawResponse> {
  let res: unknown;
  try {
    res = await send("Runtime.evaluate", { expression: inPageFetchExpression(req, timeoutMs), awaitPromise: true, returnByValue: true, timeout: timeoutMs + 2_000 });
  } catch (e) {
    const code = (e as { code?: string } | null)?.code;
    throw new OpCallError(code === "aborted" ? "aborted" : "op_fetch_failed", `the page could not run the call: ${(e as Error)?.message ?? e}`);
  }
  const r = res as { result?: { value?: Record<string, unknown> }; exceptionDetails?: { text?: string; exception?: { description?: string } } } | undefined;
  if (r?.exceptionDetails) throw new OpCallError("op_fetch_failed", `the page refused the call: ${r.exceptionDetails.exception?.description ?? r.exceptionDetails.text ?? "script error"}`);
  const v = r?.result?.value;
  if (!v || typeof v !== "object") throw new OpCallError("op_fetch_failed", "the page returned nothing");
  if (v.ok !== true) throw new OpCallError("op_fetch_failed", `the page's fetch failed: ${typeof v.error === "string" ? v.error : "unknown error"}`);
  return {
    status: Number(v.status),
    type: typeof v.type === "string" ? v.type : "",
    url: typeof v.url === "string" ? v.url : req.url,
    redirected: v.redirected === true,
    truncated: v.truncated === true,
    text: typeof v.text === "string" ? v.text : "",
    retryAfter: typeof v.retryAfter === "string" ? v.retryAfter : "",
    mitigated: typeof v.mitigated === "string" ? v.mitigated : "",
  };
}

async function fetchEgress(fetch: OpFetch, req: OpBuiltRequest, timeoutMs: number, signal?: AbortSignal): Promise<RawResponse> {
  if (req.method !== "GET" && req.method !== "HEAD") throw new OpCallError("op_unsupported", "a public op goes through egress as GET only; this op needs the page");
  if (!req.url.startsWith("https://")) throw new OpCallError("op_unsupported", "a public op must be an https address");
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(new Error("timeout")), timeoutMs);
  const onAbort = () => ac.abort(signal?.reason);
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    const res = await fetch(req.url, { method: req.method, headers: { ...req.headers }, signal: ac.signal });
    const text = await res.text();
    return {
      status: res.status,
      type: res.headers.get("content-type") ?? "",
      url: req.url,
      redirected: false,
      truncated: text.length > OP_BODY_MAX,
      text: text.length > OP_BODY_MAX ? text.slice(0, OP_BODY_MAX) : text,
      retryAfter: res.headers.get("retry-after") ?? "",
      mitigated: res.headers.get("cf-mitigated") ?? "",
    };
  } catch (e) {
    throw new OpCallError(signal?.aborted ? "aborted" : "op_fetch_failed", `the request failed: ${(e as Error)?.message ?? e}`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

// ---------------------------------------------------------------------------------------------- one call

export interface OpCallDeps {
  /** CDP of the app's own pane (Runtime.evaluate). Needed for `auth: pane-profile`. */
  send?: OpSend;
  /** The pane's current page url; a relative op address resolves against it and the op's host must be its site. */
  paneUrl?: string;
  /** Core egress fetch (the web tool's path). Needed for `auth: none`. */
  egressFetch?: OpFetch;
  pacer?: OpPacer;
  signal?: AbortSignal;
  timeoutMs?: number;
}

function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** The pane page and the op's address are one site (same host, or one is a subdomain of the other). */
function sameSite(a: string, b: string): boolean {
  const x = a.split(":")[0]!.toLowerCase();
  const y = b.split(":")[0]!.toLowerCase();
  return x === y || x.endsWith(`.${y}`) || y.endsWith(`.${x}`);
}

function sha(s: string): string {
  return createHash("sha256").update(s).digest("hex");
}

/** Calls one op once: build, pace, send (in-pane or egress), check, extract. Never throws. */
export async function callOp(deps: OpCallDeps, op: OpLike, args: Record<string, unknown>): Promise<OpCallResult> {
  const t0 = Date.now();
  let host = "";
  try {
    if (deps.signal?.aborted) throw new OpCallError("aborted", "stopped before the call");
    const timeoutMs = deps.timeoutMs ?? OP_TIMEOUT_MS;
    const viaPane = op.auth !== "none";
    let paneOrigin: string | undefined;
    if (viaPane) {
      if (!deps.send || !deps.paneUrl) throw new OpCallError("op_no_pane", `${op.name} runs inside the app's own page; open the app first (pane_open)`);
      try {
        paneOrigin = new URL(deps.paneUrl).origin;
      } catch {
        throw new OpCallError("op_no_pane", "the app's page has no usable address yet");
      }
    } else if (!deps.egressFetch) {
      throw new OpCallError("op_no_egress", `${op.name} is a public op that goes through core egress, and this node has no egress fetch`);
    }
    const req = buildOpRequest(op, args, paneOrigin);
    host = hostOf(req.url);
    if (viaPane && !sameSite(host, hostOf(paneOrigin!))) throw new OpCallError("op_wrong_page", `${op.name} belongs to ${host}, but the pane is on ${hostOf(paneOrigin!)}; open the app's own page first`);
    const pacer = deps.pacer ?? sharedOpPacer;
    const cooling = pacer.cooling(host);
    if (cooling) {
      const secs = Math.ceil(cooling.leftMs / 1000);
      throw new OpCallError(cooling.code, `${host} is cooling down (${cooling.reason}); no request sent, ${secs} s left. Use the page tools meanwhile`, undefined);
    }
    await pacer.wait(host, deps.signal);
    const raw = viaPane ? await fetchInPane(deps.send!, req, timeoutMs) : await fetchEgress(deps.egressFetch!, req, timeoutMs, deps.signal);
    const ms = Date.now() - t0;

    // a bot check is never solved and never retried: the host cools down and the page tools take over
    if (looksLikeChallenge(raw.status, raw.type, raw.text, raw.mitigated)) {
      pacer.coolDown(host, CHALLENGE_COOLDOWN_MS, "op_challenged", "the site showed a bot check");
      throw new OpCallError("op_challenged", `${host} answered with a bot check (challenge page). Trellis does not solve or get around it: the host is paused for ${Math.round(CHALLENGE_COOLDOWN_MS / 60_000)} minutes and the page tools take over`, raw.status);
    }
    if (raw.status === 401) throw new OpCallError("login_expired", `${host} answered 401: the page's login ended. Sign in again (the vault login refreshes the pane), then retry`, 401);
    if (raw.status === 429) {
      const ms = parseRetryAfter(raw.retryAfter);
      pacer.coolDown(host, ms, "rate_limited", "the site answered 429");
      throw new OpCallError("rate_limited", `${host} answered 429: slow down. The host is paused for ${Math.ceil(ms / 1000)} s; use the page tools meanwhile`, 429);
    }
    if (raw.status >= 400) throw new OpCallError("op_http_error", `${host} answered ${raw.status}`, raw.status);
    if (raw.truncated) throw new OpCallError("op_too_large", `the answer is over ${OP_BODY_MAX} bytes; this op reads too much`, raw.status);

    const fmt = op.response?.format ?? (/json/i.test(raw.type) ? "json" : "text");
    let doc: unknown = raw.text;
    if (fmt === "json") {
      try {
        doc = JSON.parse(raw.text);
      } catch {
        // an expired login often lands on an HTML sign-in page after a redirect
        if (viaPane && raw.redirected) throw new OpCallError("login_expired", `${host} sent the call to ${hostOf(raw.url)} (a sign-in page?). Sign in again, then retry`, raw.status);
        throw new OpCallError("op_not_json", `${host} answered with something that is not JSON`, raw.status);
      }
    } else if (fmt === "html") doc = stripHtml(raw.text);

    const failed = evalChecks(op.checks, raw.status, doc, fmt === "json");
    if (failed) throw new OpCallError("op_check_failed", `${op.name}: check failed (${failed})`, raw.status);

    let data: unknown = doc;
    const ex = op.response?.extract;
    if (fmt === "json" && ex !== undefined) {
      if (typeof ex === "string") {
        const r = extractPath(doc, ex);
        if (!r.found) throw new OpCallError("op_extract_missing", `${op.name}: ${ex} is not in the answer`, raw.status);
        data = r.value;
      } else {
        const o: Record<string, unknown> = {};
        for (const [name, p] of Object.entries(ex)) {
          const r = extractPath(doc, p);
          if (!r.found) throw new OpCallError("op_extract_missing", `${op.name}: ${p} (${name}) is not in the answer`, raw.status);
          o[name] = r.value;
        }
        data = o;
      }
    }
    return { ok: true, tier: "API", via: viaPane ? "pane" : "egress", data, status: raw.status, host, ms, bytes: Buffer.byteLength(raw.text) };
  } catch (e) {
    const ms = Date.now() - t0;
    const fail = (code: OpErrorCode, message: string, status?: number): OpCallFail => {
      const cls = classifyOpFailure(code, status);
      return { ok: false, tier: "API", code, message, ...(status !== undefined ? { status } : {}), ...(host ? { host } : {}), ms, ...(cls.stale ? { stale: true as const } : {}), ...(cls.fallback ? { fallback: true as const } : {}) };
    };
    if (e instanceof OpCallError) return fail(e.code, e.message, e.status);
    return fail("op_fetch_failed", (e as Error)?.message ?? String(e));
  }
}

// ---------------------------------------------------------------------------------------------- the runner

/** One timeline step. Counts and hashes only: no response body, no argument value, no login value. */
export interface OpStep {
  kind: "op";
  tier: "API";
  at: string;
  agent_id: string;
  pane_id?: string;
  app: string;
  op: string;
  host?: string;
  via?: "pane" | "egress";
  result: "ok" | "failed" | "drafted" | "denied";
  code?: string;
  status?: number;
  ms: number;
  bytes?: number;
  args_sha256: string;
  result_sha256?: string;
  rule?: string;
  /** R75-5: the call showed the site changed; the op is stale until re-learned. */
  stale?: boolean;
  /** R75-5: the agent drops to the page tools ("API (failed) -> page"). */
  fallback?: "page";
  /** The pane_action of this call in the ledger (set by the controller's recorder). */
  event_id?: string;
  summary: string;
}

export interface OpApprovalRequest {
  agent_id: string;
  pane_id?: string;
  app: string;
  op: string;
  description: string;
  host: string;
  origin: string;
  arg_names: string[];
  rule: string;
  mode?: string;
  summary: string;
}

export interface OpPaneRef {
  paneId: string;
  url: string;
  send: OpSend;
}

export interface TaggedOpData {
  trust: "untrusted";
  source: "app-op";
  op: string;
  kind: OpLike["kind"];
  data: unknown;
}

export interface OpInfo {
  name: string;
  kind: OpLike["kind"];
  description: string;
  auth: OpLike["auth"];
  params: Record<string, { type?: string; description?: string; required?: boolean; default?: string | number | boolean; enum?: (string | number)[] }>;
  /** R75-5: set when the op stopped working (see OpStaleMark); the description says so too. */
  stale?: { at: string; code: string; reason: string };
}

export interface OpRunnerDeps {
  /** The learned ops of an app (the app-driver skill's `read_ops`). */
  ops(app: string): readonly OpLike[];
  /** The agent's open pane on the app (the one named by paneId when given); undefined when none. */
  pane(app: string, agentId: string, paneId?: string): OpPaneRef | undefined;
  /** The trust-mode gate of that pane (driver.modeProbe), or any function with the same answer. */
  gate?: (info: ActInfo, pane?: OpPaneRef) => ModeDecision | null;
  /** Asks the owner (Apprentice: every run). Without it a `confirm` is denied. */
  approve?: (req: OpApprovalRequest) => Promise<{ approved: boolean; message?: string }>;
  /** Receives the timeline step of every call. */
  record?: (step: OpStep) => void | Promise<void>;
  egressFetch?: OpFetch;
  pacer?: OpPacer;
  /** Where stale marks live (the node passes one shared by every pane); default: this runner's own. */
  stale?: OpStaleStore;
}

export interface OpRunRequest {
  agentId: string;
  app: string;
  op: string;
  args?: Record<string, unknown>;
  paneId?: string;
  /** The caller's own egress fetch (the tool's `ctx.fetch`); beats the node's. */
  fetch?: OpFetch;
  signal?: AbortSignal;
}
export type OpRunResult =
  | { ok: true; tagged: TaggedOpData; step: OpStep }
  | { ok: false; code: OpErrorCode; message: string; step?: OpStep; stale?: boolean; fallback?: "page" };

const STOP = new Set(["the", "and", "for", "are", "was", "what", "which", "who", "how", "there", "their", "this", "that", "with", "from", "into", "your", "any", "all", "get", "show", "give", "tell", "read", "find", "please", "can", "you", "me", "of", "in", "on", "to", "by", "is", "it", "a", "an"]);
function words(s: string): Set<string> {
  const out = new Set<string>();
  for (const w of s.toLowerCase().split(/[^a-z0-9]+/)) {
    if (w.length < 3 || STOP.has(w)) continue;
    out.add(w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
  }
  return out;
}

export class OpRunner {
  private readonly d: OpRunnerDeps;
  private readonly staleStore: OpStaleStore;
  constructor(d: OpRunnerDeps) {
    this.d = d;
    this.staleStore = d.stale ?? new MemoryOpStaleStore();
  }

  /** The stale mark of an op that is still the op that failed (a re-learned op has another hash: its mark is dropped). */
  staleMark(app: string, op: OpLike): OpStaleMark | undefined {
    const m = this.staleStore.get(app, op.name);
    if (!m) return undefined;
    if (m.op_sha256 !== opSha256(op)) {
      this.staleStore.clear(app, op.name);
      return undefined;
    }
    return m;
  }

  /** The ops of an app, as the agent should see them (no request templates); a stale one says so. */
  list(app: string): OpInfo[] {
    return this.d.ops(app).map((o) => {
      const m = this.staleMark(app, o);
      return {
        name: o.name,
        kind: o.kind,
        description: m ? `${o.description} [stale: stopped working ${m.at.slice(0, 10)} (${m.code}); use the page tools; re-learn in Apprentice]` : o.description,
        auth: o.auth,
        params: { ...o.params, ...(o.slots ?? {}) },
        ...(m ? { stale: { at: m.at, code: m.code, reason: m.reason } } : {}),
      };
    });
  }

  /** Picks the op a plain-words read matches (at least two shared words, no tie), for pane_act reads. */
  match(app: string, text: string): OpLike | undefined {
    const want = words(text);
    let best: OpLike | undefined;
    let bestScore = 0;
    let tie = false;
    for (const o of this.d.ops(app)) {
      if (o.kind !== "http" || this.staleMark(app, o)) continue;
      const have = words(`${o.name.replace(/[_-]/g, " ")} ${o.description}`);
      let score = 0;
      for (const w of want) if (have.has(w)) score++;
      if (score > bestScore) {
        best = o;
        bestScore = score;
        tie = false;
      } else if (score === bestScore && score > 0) tie = true;
    }
    return bestScore >= 2 && !tie ? best : undefined;
  }

  async call(r: OpRunRequest): Promise<OpRunResult> {
    const ops = this.d.ops(r.app);
    const op = ops.find((o) => o.name === r.op);
    if (!op) {
      const names = ops.map((o) => o.name);
      return { ok: false, code: "op_not_found", message: names.length ? `${r.app} has no op "${r.op}". Its ops: ${names.join(", ")}` : `${r.app} has no learned ops. Use pane_snapshot and pane_act` };
    }
    const args = r.args ?? {};
    const argsSha = sha(JSON.stringify(args));
    const opSha = opSha256(op);
    const t0 = Date.now();
    const viaPane = op.auth !== "none";
    const pane = this.d.pane(r.app, r.agentId, r.paneId);
    const reqHost = hostOf(op.request?.url ?? "");
    const origin = pane ? safeOrigin(pane.url) : safeOrigin(op.request?.url ?? "");
    const host = pane ? hostOf(pane.url) : reqHost;
    const step = (over: Partial<OpStep> & Pick<OpStep, "result" | "summary">): OpStep => ({
      kind: "op",
      tier: "API",
      at: new Date().toISOString(),
      agent_id: r.agentId,
      ...(pane ? { pane_id: pane.paneId } : {}),
      app: r.app,
      op: op.name,
      ...(host ? { host } : {}),
      ms: Date.now() - t0,
      args_sha256: argsSha,
      ...over,
    });
    const fail = async (code: OpErrorCode, message: string, over: Partial<OpStep> = {}): Promise<OpRunResult> => {
      const cls = classifyOpFailure(code, over.status);
      let msg = message;
      if (cls.stale) {
        // the site changed under the op: stale until re-learned (a new version of the op has another hash), no silent self-heal
        this.staleStore.set(r.app, op.name, { at: new Date().toISOString(), code, ...(over.status !== undefined ? { status: over.status } : {}), reason: message.slice(0, 300), op_sha256: opSha });
        msg = `${message} The op ${op.name} is marked stale and will not be called again until it is re-learned. ${RELEARN_HINT}`;
      } else if (code === "op_stale") msg = `${message} ${RELEARN_HINT}`;
      const s = step({
        result: code === "mode_drafted" ? "drafted" : code === "approval_denied" ? "denied" : "failed",
        code,
        summary: cls.fallback ? `API ${op.name} (failed) -> page` : `API ${op.name}: ${code}`,
        ...(cls.fallback ? { fallback: "page" as const } : {}),
        ...(cls.stale ? { stale: true } : {}),
        ...over,
      });
      await this.emit(s);
      return { ok: false, code, message: msg, step: s, ...(cls.stale ? { stale: true } : {}), ...(cls.fallback ? { fallback: "page" as const } : {}) };
    };

    // R75-5: an op that stopped working is not called again: no request, no approval card, no pacing, until it is re-learned
    const mark = this.staleMark(r.app, op);
    if (mark) return fail("op_stale", `${op.name} stopped working on ${mark.at.slice(0, 10)} (${mark.code}: ${mark.reason}). Use the page tools (pane_snapshot, pane_act) for this read.`);

    if (viaPane && !pane) return fail("op_no_pane", `${op.name} runs inside ${r.app}'s own page and there is no open pane for it. Open the app with pane_open, then call it again`);

    // trust mode: a read is page_tool, not state changing; Apprentice answers confirm for every run
    const info: ActInfo = { kind: "page_tool", label: `op:${op.name}`, origin, irreversible: false, irreversible_class: "none", state_changing: false };
    const verdict = this.d.gate?.(info, pane) ?? null;
    if (verdict?.decision === "draft") return fail("mode_drafted", `Drafted, not run (${verdict.rule}).`, { rule: verdict.rule });
    if (verdict?.decision === "confirm") {
      const q: OpApprovalRequest = {
        agent_id: r.agentId,
        ...(pane ? { pane_id: pane.paneId } : {}),
        app: r.app,
        op: op.name,
        description: op.description,
        host,
        origin,
        arg_names: Object.keys(args),
        rule: verdict.rule,
        ...(verdict.mode ? { mode: verdict.mode } : {}),
        summary: `Run learned op ${op.name} on ${host || r.app}: ${op.description}`,
      };
      const a = this.d.approve ? await this.d.approve(q).catch((e: unknown) => ({ approved: false, message: (e as Error)?.message })) : { approved: false, message: "the owner has to approve this read and nothing here can ask; open the app with pane_open first so a card can be raised" };
      if (!a.approved) return fail("approval_denied", `The owner did not approve ${op.name}${a.message ? `: ${a.message}` : ""}`, { rule: verdict.rule });
    }

    const res = await callOp(
      {
        ...(viaPane && pane ? { send: pane.send, paneUrl: pane.url } : {}),
        egressFetch: r.fetch ?? this.d.egressFetch,
        ...(this.d.pacer ? { pacer: this.d.pacer } : {}),
        ...(r.signal ? { signal: r.signal } : {}),
      },
      op,
      args,
    );
    if (!res.ok) return fail(res.code, res.message, { ms: res.ms, ...(res.status !== undefined ? { status: res.status } : {}), ...(res.host ? { host: res.host } : {}), ...(verdict ? { rule: verdict.rule } : {}) });
    const s = step({
      result: "ok",
      via: res.via,
      host: res.host,
      status: res.status,
      ms: res.ms,
      bytes: res.bytes,
      result_sha256: sha(JSON.stringify(res.data ?? null)),
      ...(verdict ? { rule: verdict.rule } : {}),
      summary: `API ${op.name} via ${res.via}`,
    });
    await this.emit(s);
    return { ok: true, tagged: { trust: "untrusted", source: "app-op", op: op.name, kind: op.kind, data: res.data }, step: s };
  }

  private async emit(s: OpStep): Promise<void> {
    try {
      await this.d.record?.(s);
    } catch {
      // a broken recorder must not turn a finished read into a failure
    }
  }
}

function safeOrigin(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}
