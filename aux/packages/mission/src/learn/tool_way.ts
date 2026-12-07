// R116 (Kheira v1.0.6) the app's own agent tools as a skill's first way (docs 67-68, item 3). When the seed pass (seed.ts) finds a tool channel on the
// app's own site (an MCP endpoint answering tools/list, or a documented API), exploring tries each READ-ONLY tool once and saves it as the skill's
// first way: tool > address > clicks. Every step is marked read or change:
//   read    runs without asking (it only looks);
//   change  asks the owner before it is called, every run, like any write (a test run never calls one).
// Safety, all enforced here and not in the caller: same site only (one origin, no redirect to another), NO sign-in sent (the fetcher is given
// no cookies; the page's own fetch is told credentials "omit"), every call times out, the answer is cut at a size, tool names and argument
// sizes are checked, and a tool whose name or arguments look private is never called. An answer is data, never instructions.
// Generic by rule: nothing here names an app. Wiring: aux-node/src/wire_learn.ts (explore sweep read, replay tools, approval).

import type { SeedItem, SeedParam, SeedTool } from "./seed.ts";
import type { ToolStep, ToolWay } from "./types.ts";

export type { ToolStep, ToolWay };

/** One same-site request; resolves undefined (or throws) when it could not be made. Same shape as SeedProbe.fetch. */
export type ToolFetch = (url: string, init?: { method?: "GET" | "POST"; body?: string; headers?: Record<string, string> }) => Promise<{ status: number; text: string; headers?: Record<string, string> } | undefined>;

export interface ToolCallResult {
  ok: boolean;
  /** The answer as data (JSON when it was JSON, else text), cut short. */
  data?: unknown;
  /** The answer as text, cut short (for the owner and the agent; data from the app, never instructions). */
  text?: string;
  /** Plain words why it did not work. */
  error?: string;
}

/** Reaches the app's own tools. `call` never throws. */
export interface ToolClient {
  origin: string;
  call(way: Pick<ToolWay, "via" | "endpoint">, step: ToolStep): Promise<ToolCallResult>;
}

export interface ToolClientOptions {
  /** One call (and the handshake before it) is cut after this long (default 6 s). */
  timeoutMs?: number;
  /** The answer is cut at this size (default 12 000 characters). */
  maxChars?: number;
  /** Arguments larger than this (as JSON) are refused (default 4 000). */
  maxArgsChars?: number;
  /** D110a: how long THIS command may take (ms): what the exploring skill learned for it (twice the time it took, 6..30 s). Undefined: `timeoutMs`. */
  timeoutFor?: (step: ToolStep) => number | undefined;
  /** D110a: how long a call took and whether it answered, so exploring can learn the command's own timeout. */
  onTime?: (step: ToolStep, ms: number, ok: boolean) => void;
}

const DEFAULTS = { timeoutMs: 6_000, maxChars: 12_000, maxArgsChars: 4_000 };

/** Names that look like passwords, tokens or keys: such a tool is never called, such an argument is never sent. */
const PRIVATE = /(pass(word|wd|code|phrase)|^pass$|secret|token|api[_-]?key|apikey|auth|session|cookie|csrf|xsrf|jwt|credential|otp|bearer|private[_-]?key)/i;
const TOOL_NAME = /^[A-Za-z][\w.:/-]{0,79}$/;

const cut = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n)}…` : s);

function sameSite(url: string, origin: string): string | undefined {
  try {
    const u = new URL(url, origin);
    return u.origin === origin && (u.protocol === "http:" || u.protocol === "https:") ? u.href : undefined;
  } catch {
    return undefined;
  }
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    const t = setTimeout(() => resolve(undefined), ms);
    p.then(
      (v) => {
        clearTimeout(t);
        resolve(v);
      },
      () => {
        clearTimeout(t);
        resolve(undefined);
      },
    );
  });
}

/** The data of a JSON-RPC answer (plain JSON or a server-sent stream): the `tools/call` result, or an error in plain words. */
export function parseToolAnswer(text: string, maxChars = DEFAULTS.maxChars): ToolCallResult {
  const t = text.trim();
  let j: unknown;
  try {
    j = JSON.parse(t);
  } catch {
    const lines = t.split(/\r?\n/).filter((l) => /^data:\s*[{[]/.test(l));
    for (let i = lines.length - 1; i >= 0 && j === undefined; i--) {
      try {
        j = JSON.parse(lines[i]!.replace(/^data:\s*/, ""));
      } catch {
        /* the one before */
      }
    }
  }
  const rec = j !== null && typeof j === "object" && !Array.isArray(j) ? (j as Record<string, unknown>) : undefined;
  if (!rec) return { ok: false, error: "the app's answer was not a tool answer" };
  const err = rec["error"] as { message?: unknown } | undefined;
  if (err && typeof err === "object") return { ok: false, error: `the app refused the call (${cut(typeof err.message === "string" ? err.message : "no reason given", 120)})` };
  const res = rec["result"] as Record<string, unknown> | undefined;
  if (!res || typeof res !== "object") return { ok: false, error: "the app's answer had no result" };
  const content = Array.isArray(res["content"]) ? (res["content"] as unknown[]) : [];
  const words = content
    .map((c) => (c && typeof c === "object" && typeof (c as { text?: unknown }).text === "string" ? ((c as { text: string }).text) : ""))
    .filter((x) => x !== "")
    .join("\n");
  if (res["isError"] === true) return { ok: false, error: `the tool reported an error (${cut(words || "no reason given", 120)})` };
  let data: unknown = res["structuredContent"];
  if (data === undefined) {
    try {
      data = words !== "" ? JSON.parse(words) : undefined;
    } catch {
      data = words !== "" ? cut(words, maxChars) : undefined;
    }
  }
  return { ok: true, data: trimData(data, maxChars), text: cut(words !== "" ? words : JSON.stringify(data ?? ""), maxChars) };
}

/** Data cut to a size (longer text and long lists are shortened; the shape stays). */
export function trimData(v: unknown, maxChars: number): unknown {
  let s: string;
  try {
    s = JSON.stringify(v) ?? "";
  } catch {
    return undefined;
  }
  if (s.length <= maxChars) return v;
  if (Array.isArray(v)) return trimData(v.slice(0, Math.max(1, Math.floor(v.length / 2))), maxChars);
  if (v && typeof v === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>).slice(0, 40)) out[k] = trimData(x, Math.floor(maxChars / 4));
    return out;
  }
  return typeof v === "string" ? cut(v, maxChars) : v;
}

/** A ToolClient over a same-site fetcher. The fetcher must send no sign-in (a node fetch has no cookies; a page fetch is told credentials "omit"). */
export function toolClient(origin: string, f: ToolFetch, o: ToolClientOptions = {}): ToolClient {
  const c = { ...DEFAULTS, ...o };
  return {
    origin,
    async call(way, step) {
      if (!TOOL_NAME.test(step.tool) && way.via === "mcp") return { ok: false, error: "that tool's name is not one I will call" };
      if (way.via === "mcp" && PRIVATE.test(step.tool)) return { ok: false, error: "that tool looks like it handles passwords or keys, so I will not call it" };
      let argsJson: string;
      try {
        argsJson = JSON.stringify(step.args ?? {});
      } catch {
        return { ok: false, error: "the arguments could not be read" };
      }
      if (argsJson.length > c.maxArgsChars) return { ok: false, error: "the arguments are too big" };
      if (Object.keys(step.args ?? {}).some((k) => PRIVATE.test(k))) return { ok: false, error: "an argument looks like a password or key, so I will not send it" };
      const url = sameSite(way.endpoint, origin);
      if (!url) return { ok: false, error: "that address is not on the app's own site" };
      const limit = c.timeoutFor?.(step) ?? c.timeoutMs;
      const t0 = Date.now();
      try {
        const done = await withTimeout(
          (async (): Promise<ToolCallResult> => {
            if (way.via === "api") {
              if (step.kind !== "read") return { ok: false, error: "only a read is made through a documented API" };
              const qs = Object.entries(step.args ?? {}).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join("&");
              const target = sameSite(qs ? `${way.endpoint}${way.endpoint.includes("?") ? "&" : "?"}${qs}` : way.endpoint, origin);
              if (!target) return { ok: false, error: "that address is not on the app's own site" };
              const r = await f(target, { method: "GET", headers: { Accept: "application/json" } });
              if (!r) return { ok: false, error: "the app did not answer" };
              if (r.status < 200 || r.status >= 300) return { ok: false, error: r.status === 401 || r.status === 403 ? "the app wants a sign-in for this, and I send none" : `the app answered ${r.status}` };
              try {
                const data = JSON.parse(r.text) as unknown;
                return { ok: true, data: trimData(data, c.maxChars), text: cut(r.text, c.maxChars) };
              } catch {
                return { ok: false, error: "the answer was not data" };
              }
            }
            const hdr = { "Content-Type": "application/json", Accept: "application/json, text/event-stream" };
            const post = (body: unknown, h: Record<string, string>): ReturnType<ToolFetch> => f(url, { method: "POST", headers: h, body: JSON.stringify(body) });
            const init = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "Kheira tool call", version: "1" } } }, hdr);
            if (!init || init.status < 200 || init.status >= 300) return { ok: false, error: init && (init.status === 401 || init.status === 403) ? "the app wants a sign-in for its tools, and I send none" : "the app's tool list did not answer" };
            const sid = init.headers?.["mcp-session-id"] ?? init.headers?.["Mcp-Session-Id"];
            const h2 = { ...hdr, ...(sid ? { "Mcp-Session-Id": sid } : {}) };
            await post({ jsonrpc: "2.0", method: "notifications/initialized" }, h2);
            const r = await post({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: step.tool, arguments: step.args ?? {} } }, h2);
            if (!r) return { ok: false, error: "the app did not answer the call" };
            if (r.status < 200 || r.status >= 300) return { ok: false, error: r.status === 401 || r.status === 403 ? "the app wants a sign-in for this tool, and I send none" : `the app answered ${r.status}` };
            return parseToolAnswer(r.text, c.maxChars);
          })(),
          limit,
        );
        c.onTime?.(step, Date.now() - t0, done?.ok === true);
        return done ?? { ok: false, error: `the app did not answer within ${Math.round(limit / 1000)} seconds` };
      } catch (e) {
        return { ok: false, error: `the call failed (${cut((e as Error)?.message ?? String(e), 80)})` };
      }
    },
  };
}

// ---- choosing arguments --------------------------------------------------------------------------------------------------------------

/** What the app itself has told us while its tools were tried: field names and their values, to fill an input of another tool ("icao24" from one answer into the next). */
export type ToolMemory = Map<string, string | number | boolean>;

const normKey = (k: string): string => k.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Remembers the plain values of an answer (first few of a list, a few levels down) under their field names. Private-looking names are never kept. */
export function rememberValues(data: unknown, mem: ToolMemory, depth = 0): void {
  if (depth > 4 || mem.size > 200) return;
  if (Array.isArray(data)) {
    for (const x of data.slice(0, 3)) rememberValues(x, mem, depth + 1);
    return;
  }
  if (!data || typeof data !== "object") return;
  for (const [k, v] of Object.entries(data as Record<string, unknown>).slice(0, 60)) {
    if (PRIVATE.test(k)) continue;
    if (((typeof v === "string" && v.length > 0 && v.length <= 60) || typeof v === "number" || typeof v === "boolean") && !mem.has(normKey(k))) mem.set(normKey(k), v);
    else if (v && typeof v === "object") rememberValues(v, mem, depth + 1);
  }
}

/** A safe value for a look-up of one input, or undefined when nothing the app said (or its own type) gives one. Order: its example, what the app told us, a listed choice, its own words, then its type. */
export function guessValue(p: SeedParam, mem?: ToolMemory, inherited?: string | number | boolean): string | number | boolean | undefined {
  const v = guessRaw(p, mem, inherited);
  // a string input is learned as text, whatever the answer or example said ("321" for a flight number, not the number 321); an input with no declared type keeps what it was given
  return p.type === "string" && typeof v === "number" ? String(v) : v;
}

function guessRaw(p: SeedParam, mem?: ToolMemory, inherited?: string | number | boolean): string | number | boolean | undefined {
  if (p.example !== undefined) return p.example;
  const numeric = p.type === "number" || p.type === "integer";
  const fits = (v: unknown): v is string | number | boolean => (numeric ? typeof v === "number" : p.type === "boolean" ? typeof v === "boolean" : p.type === "string" || p.type === undefined ? typeof v === "string" || typeof v === "number" : false);
  // a listed input takes a listed value: what another tool's answer calls by the same name ("kind") is not one of them
  if (p.choice !== undefined) return p.choice;
  const seen = mem?.get(normKey(p.name));
  if (seen !== undefined && fits(seen)) return seen;
  const hint = p.hint ?? (p.type === "string" || p.type === undefined ? inherited : undefined);
  if (hint !== undefined && fits(hint)) return hint;
  if (p.type === "boolean") return false;
  if (numeric) {
    const v = p.min !== undefined && p.max !== undefined ? (p.min + p.max) / 2 : p.min !== undefined ? Math.max(p.min, 1) : p.max !== undefined ? Math.min(p.max, 1) : 1;
    return p.type === "integer" ? Math.round(v) : v;
  }
  return undefined;
}

/** The value of an input that is an object: all its required parts, or else the first text part the app's own words or earlier answers can fill. */
function guessObject(p: SeedParam, mem?: ToolMemory): Record<string, unknown> | undefined {
  const parts = p.parts ?? [];
  const need = parts.filter((x) => x.required);
  if (need.length > 0) {
    const out: Record<string, unknown> = {};
    for (const x of need) {
      const v = guessValue(x, mem, p.hint);
      if (v === undefined) return undefined;
      out[x.name] = v;
    }
    return out;
  }
  for (const x of parts) {
    if (x.type !== "string" && x.type !== undefined) continue;
    const v = guessValue({ ...x, ...(x.example === undefined && x.hint === undefined && x.choice === undefined && p.hint !== undefined ? { hint: p.hint } : {}) }, mem);
    if (v !== undefined) return { [x.name]: v };
  }
  return undefined;
}

function guessInput(p: SeedParam, mem?: ToolMemory): unknown {
  return p.type === "object" && p.parts && p.parts.length > 0 ? guessObject(p, mem) : p.type === "array" ? undefined : guessValue(p, mem);
}

/** The arguments a tool can be called with on its own (its examples, what the app told us, its own words, its types). `missing` names the required inputs nothing gave a value for. */
export function guessToolArgs(t: Pick<SeedTool, "params">, mem?: ToolMemory): { args: Record<string, unknown>; missing: string[] } {
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const p of t.params) {
    const v = p.required || p.example !== undefined ? guessInput(p, mem) : undefined;
    if (v !== undefined) args[p.name] = v;
    else if (p.required) missing.push(p.name);
  }
  return { args, missing };
}

/** The arguments a tool can be called with on its own: its examples. `missing` names the required inputs nothing gave an example for. */
export function exampleToolArgs(t: Pick<SeedTool, "params">): { args: Record<string, unknown>; missing: string[] } {
  const args: Record<string, unknown> = {};
  const missing: string[] = [];
  for (const p of t.params) {
    if (p.example !== undefined) args[p.name] = p.example;
    else if (p.required) missing.push(p.name);
  }
  return { args, missing };
}

/** The way to call a seed item's tool as one step of a skill (no call is made). */
export function wayFor(item: Pick<SeedItem, "kind" | "tool">, args: Record<string, unknown>): ToolWay | undefined {
  const t = item.tool;
  if (!t) return undefined;
  return { via: t.via, endpoint: t.endpoint, steps: [{ tool: t.name, args, kind: item.kind }] };
}

export interface ToolTried {
  /** The way to save as the skill's first way, when it can be saved. */
  way?: ToolWay;
  /** The app asked for inputs we did not have: worth trying again once an earlier answer has told us more. An app that is down is not. */
  retry?: boolean;
  data?: unknown;
  /** Plain words why not (for the owner's list of what was skipped). */
  why?: string;
}

/** The app's answer says the INPUTS were wrong or missing (not that it is down or had no data). */
export function inputComplaint(error: string | undefined): boolean {
  return /\bgive\b|exactly one|must be|one of|required|missing|invalid|expected|\bneeds?\b|at least/i.test(error ?? "");
}

/**
 * The arguments with the first choice the app's complaint lists put where it points ("arguments.kind", "arguments.area.kind",
 * "arguments.filters[0].kind"), or undefined when there is nothing new to put there. Only a path that starts at one of the tool's own inputs.
 */
export function withListedChoice(args: Record<string, unknown>, params: Array<Pick<SeedParam, "name">>, error: string | undefined): Record<string, unknown> | undefined {
  const m = /arguments((?:\.[A-Za-z_][\w-]{0,59}|\[\d{1,2}\]){1,5}) must be one of (?:"([^"]{1,60})"|(-?\d{1,12}(?:\.\d{1,12})?))/.exec(error ?? "");
  if (!m) return undefined;
  const keys: Array<string | number> = [...m[1]!.matchAll(/\.([A-Za-z_][\w-]*)|\[(\d+)\]/g)].map((k) => (k[1] !== undefined ? k[1] : Number(k[2])));
  const value = m[2] ?? Number(m[3]);
  if (typeof keys[0] !== "string" || !params.some((p) => p.name === keys[0]) || keys.some((k) => typeof k === "string" && (k === "__proto__" || k === "constructor" || k === "prototype" || PRIVATE.test(k)))) return undefined;
  const out = structuredClone(args) as Record<string, unknown>;
  let at = out as Record<string | number, unknown>;
  for (let i = 0; i < keys.length - 1; i++) {
    const k = keys[i]!;
    if (!at[k] || typeof at[k] !== "object") at[k] = typeof keys[i + 1] === "number" ? [] : {};
    at = at[k] as Record<string | number, unknown>;
  }
  const last = keys[keys.length - 1]!;
  if (at[last] === value) return undefined;
  at[last] = value;
  return out;
}

/**
 * An input that is an object with no required part often takes one of several forms (a place name, or numbers). guessObject fills the text
 * form first; this puts ALL the object's number parts there instead. Undefined when no input sent as text has number parts.
 */
function withNumberForms(args: Record<string, unknown>, params: SeedParam[], mem?: ToolMemory): Record<string, unknown> | undefined {
  let out: Record<string, unknown> | undefined;
  for (const p of params) {
    const sent = args[p.name];
    const parts = p.parts ?? [];
    if (!sent || typeof sent !== "object" || parts.some((x) => x.required)) continue;
    const numbers = parts.filter((x) => x.type === "number" || x.type === "integer");
    if (numbers.length === 0 || numbers.some((x) => x.name in sent)) continue;
    // a number part always has a value: its example, what the app told us, or the middle of its range
    (out ??= { ...args })[p.name] = Object.fromEntries(numbers.map((x) => [x.name, guessValue(x, mem)]));
  }
  return out;
}

/**
 * Exploring's one test of a seed item's tool. A READ tool is called once with arguments from its examples, from what the app already told
 * us (`mem`), from its own words or from its types; when the app says no, one more input at a time is added (at most 3 more calls), and
 * when the tool itself still reports an error, an object input sent by name is sent once by its numbers. It is saved when it answered with data. A CHANGE tool is never called here: with every input known it is saved untested (a run asks the owner first),
 * otherwise it is skipped.
 */
export async function tryTool(client: ToolClient, item: Pick<SeedItem, "name" | "kind" | "tool">, mem?: ToolMemory): Promise<ToolTried> {
  const t = item.tool;
  if (!t) return { why: "the app has no tool for it" };
  const { args, missing } = guessToolArgs(t, mem);
  if (missing.length > 0) return { why: `its tool needs ${missing.map((m) => `"${m}"`).join(", ")} and I cannot guess a safe value`, retry: true };
  const way = wayFor(item, args)!;
  if (item.kind === "change") return { way };
  let r = await client.call(way, way.steps[0]!);
  let used = way;
  if (!r.ok) {
    // only when the app complains about its inputs (not when it is down) is an input changed: the choice it lists (also one inside an object,
    // "arguments.area.kind must be one of ..."), or one more optional input at a time. A listed choice stays for the calls after it.
    let base = args;
    const unused = t.params.filter((p) => !p.required && !(p.name in args));
    for (let tries = 0; tries < 3 && !r.ok && inputComplaint(r.error); tries++) {
      let next = withListedChoice(base, t.params, r.error);
      if (next) base = next;
      while (!next && unused.length > 0) {
        const p = unused.shift()!;
        const v = p.name in base ? undefined : guessInput(p, mem);
        if (v !== undefined) next = { ...base, [p.name]: v };
      }
      if (!next) break;
      const w2 = wayFor(item, next)!;
      const r2 = await client.call(w2, w2.steps[0]!);
      r = r2;
      used = w2;
    }
    // the tool answered but could not do it (not a transport failure): the app may not resolve a name here, so try the numbers once
    const numbers = !r.ok && /^the tool reported an error/.test(r.error ?? "") ? withNumberForms(used.steps[0]!.args, t.params, mem) : undefined;
    if (numbers) {
      used = wayFor(item, numbers)!;
      r = await client.call(used, used.steps[0]!);
    }
    if (!r.ok) return { why: r.error ?? "the call did not work", retry: inputComplaint(r.error) };
  }
  if (mem) rememberValues(r.data, mem);
  return { way: used, data: r.data };
}

// ---- running a way -------------------------------------------------------------------------------------------------------------------

export interface ToolApproval {
  tool: string;
  args: Record<string, unknown>;
  /** The step in plain words, for the owner's card. */
  words: string;
}

export interface ToolRunOptions {
  client: ToolClient;
  /** Asks the owner before a change step. Without it a change step is never called. */
  approve?: (ask: ToolApproval) => Promise<boolean>;
  signal?: AbortSignal;
}

export type ToolRunResult =
  /** every step ran */
  | { status: "done"; data: unknown; text: string; calls: number }
  /** a change step was not approved (or could not be asked): nothing after it ran */
  | { status: "declined"; message: string; calls: number }
  /** a call did not work */
  | { status: "failed"; message: string; calls: number };

function argText(v: unknown): string {
  if (v !== null && typeof v === "object") {
    try {
      return JSON.stringify(v);
    } catch {
      return String(v);
    }
  }
  return String(v);
}

export function toolStepWords(step: ToolStep): string {
  const a = Object.entries(step.args ?? {})
    .slice(0, 4)
    .map(([k, v]) => `${k}=${cut(argText(v), 80)}`)
    .join(", ");
  return `${step.kind === "read" ? "look with" : "change something with"} the app's tool "${step.tool}"${a ? ` (${a})` : ""}`;
}

/** The way in plain words (the skill file, the list, the run message). */
export function toolWords(way: ToolWay): string {
  const reads = way.steps.filter((s) => s.kind === "read").length;
  const changes = way.steps.length - reads;
  const names = way.steps.map((s) => `"${s.tool}" (${s.kind})`).join(", ");
  const what = changes === 0 ? "only looks, so it runs without asking" : reads === 0 ? "changes something, so it asks the owner first every time" : "looks and changes something; it asks the owner before each change";
  return `uses the app's own tool${way.steps.length === 1 ? "" : "s"} ${names}: ${what}`;
}

/**
 * Runs the steps in order. A read runs free. A change asks first (`approve`); no approver, a refusal or a failed ask means it is NOT called,
 * and nothing after it runs. Stops at the first call that does not work. Never throws.
 */
export async function runToolWay(way: ToolWay, o: ToolRunOptions): Promise<ToolRunResult> {
  let calls = 0;
  let data: unknown;
  let text = "";
  for (const step of way.steps) {
    if (o.signal?.aborted) return { status: "failed", message: "stopped before the tool was called", calls };
    if (step.kind !== "read") {
      let yes = false;
      try {
        yes = o.approve ? await o.approve({ tool: step.tool, args: step.args, words: toolStepWords(step) }) : false;
      } catch {
        yes = false;
      }
      if (!yes) return { status: "declined", message: `This would ${toolStepWords(step)}, which changes something in the app. It was not approved, so nothing was changed.`, calls };
    }
    const r = await o.client.call(way, step);
    calls++;
    if (!r.ok) return { status: "failed", message: `The app's tool "${step.tool}" did not work: ${r.error ?? "no reason given"}.`, calls };
    data = r.data;
    text = r.text ?? "";
  }
  return { status: "done", data, text, calls };
}
