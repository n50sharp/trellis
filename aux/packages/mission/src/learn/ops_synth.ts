// Learn API, step 2 (R75-3, docs/research/api-anything-proposal.md section 3.3 steps 5 and 6): turn the calls a Learn API
// session captured into CANDIDATE OPS. Pure and offline: calls in, candidate op files out. It never touches the network
// (the one check replay is ops_verify.ts) and never keeps a write.
//
//   1. Group: calls to the same endpoint are one op. Same method + host + path + GraphQL operation name; paths that differ
//      only in id-like segments (/flights/UA123, /flights/DL88) are one endpoint with a path slot.
//   2. Find the slots (the arguments): a request part (path segment, query parameter, JSON body field) is a slot when
//      (a) its value differs between the repeated calls (repeat-diff), or
//      (b) its value is something the owner typed during "Watch me" (R72 steps). Cache busters and timestamps are dropped.
//   3. Name it in plain words: "Get flight status (flight number)", "Search flights (search text)".
//   4. Write the op in the ops/<op>.json format (skills/src/ops.ts) and run it through validateAppOp, so a candidate that
//      would be refused on save (foreign host, secret, injection text) is listed as refused here, not offered.
//   5. Writes (POST / PUT / PATCH / DELETE that is not a GraphQL query) are never ops: they are listed as "seen, not saved".
//
// The idea of finding an argument by looking for its value inside the request (path, query, body) comes from API-Anything's
// learnOperation (src/learn.ts, MIT, commit 5787947; see THIRD_PARTY_NOTICES.md). The code here is written for Trellis's
// own capture shape; it runs on the pane's captured calls and has no browser, cookie import or registry of its own.
//
// Response path syntax used in `response.extract` and `checks` is R75-4's (pane/src/driver/op_call.ts extractPath): a small
// JSONPath, `$.data.items[*].name`. Checks are {status: 200} and {path: "$.data.items", exists: true}.

import { createHash } from "node:crypto";
import { validateAppOp, ownOriginCheck, serializeAppOp, type AppOp } from "../../../skills/src/driver.ts";
import type { LearnedApp } from "./types.ts";

/** One captured call as the synthesis reads it (pane/src/driver/netcapture.ts CapturedCall, structurally). */
export interface SynthCall {
  n: number;
  /** Epoch ms when the request went out. */
  t: number;
  method: string;
  url: string;
  host: string;
  path: string;
  write: boolean;
  status: number;
  graphql?: { operation?: string; query_kind?: string };
  request: { body?: string };
  response: { body: string; truncated?: boolean };
  step?: { index: number; kind: string; at: number } | null;
}

/** One Watch-me step: `text` is what the owner typed (never a secret), `words` the step in plain words. */
export interface SynthStep {
  index: number;
  kind: string;
  at: number;
  text?: string;
  words?: string;
}

export interface SynthInput {
  app: LearnedApp;
  session_id: string;
  calls: SynthCall[];
  steps?: SynthStep[];
  /** Blob reference of the raw capture (provenance only). */
  capture_ref?: string;
  /** R117: approved public outside feed origins (e.g. https://feed.example.test) permitted alongside the app's own origin. */
  approvedOrigins?: string[];
}

export interface SlotInfo {
  name: string;
  /** Plain words: "flight number", "search text". */
  label: string;
  example: string | number | boolean;
  /** Where the slot was found: a value the owner typed, or a value that changed between repeated calls. */
  found: "typed" | "repeat";
}

export interface OpCandidate {
  /** Stable within the review: the op file name. */
  id: string;
  /** The plain name the owner sees and can rename. */
  title: string;
  slots: SlotInfo[];
  /** How many captured calls it was made from. */
  calls: number;
  /** The raw op file (passes validateAppOp for this app). */
  op: Record<string, unknown>;
  /** The Watch-me step the first call followed, when there was one. */
  step?: number;
  /** R117: plain name of the control (e.g. layer switch) that turned this read on. */
  control?: string;
}

export interface SeenWrite {
  /** "POST /api/orders" (id-like parts shown as {id}). */
  label: string;
  method: string;
  host: string;
  count: number;
}

export interface RefusedCandidate {
  title: string;
  /** Plain reason, never the secret itself. */
  reason: string;
}

export interface SynthResult {
  candidates: OpCandidate[];
  seen_not_saved: SeenWrite[];
  refused: RefusedCandidate[];
}

const sha = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** A path segment that is a value (an id, a code, a number), not a word of the address. */
export function isValueSegment(seg: string): boolean {
  let s = seg;
  try {
    s = decodeURIComponent(seg);
  } catch {
    // keep as is
  }
  if (/\d/.test(s)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(s)) return true;
  if (s.length >= 20) return true;
  return /%[0-9a-f]{2}/i.test(seg) || /\s/.test(s);
}

/** Query / body names that are only cache busters or clocks. */
const VOLATILE_NAME = /^(_|_t|t|ts|time|timestamp|nonce|cb|cache|cachebust|cachebuster|rand|random|r|_dc|requestid|request_id|reqid|trace|traceid|sessionid)$/i;
const SEARCH_NAMES = /^(q|query|s|search|term|terms|keyword|keywords|text|searchterm|search_term|searchtext|search_text)$/i;

function volatileValue(name: string, value: string, callTime: number): boolean {
  if (VOLATILE_NAME.test(name)) return true;
  if (/^\d{13}$/.test(value)) return Math.abs(Number(value) - callTime) < 3_600_000;
  if (/^\d{10}$/.test(value)) return Math.abs(Number(value) * 1000 - callTime) < 3_600_000;
  return false;
}

/** "flightNumber" / "flight_number" / "flight-number" -> "flight number". */
export function humanize(s: string): string {
  return s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_\-.]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function slugOf(s: string): string {
  return (
    s
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 56)
      .replace(/-+$/g, "") || "op"
  );
}

const decode = (s: string): string => {
  try {
    return decodeURIComponent(s.replace(/\+/g, " "));
  } catch {
    return s;
  }
};
const norm = (s: string): string => decode(s).trim().toLowerCase().replace(/\s+/g, " ");

/* ------------------------------------------------------------------------------------------------- request parts */

/** One value-bearing place in a request. */
interface Part {
  /** "path:2" | "query:q" | "body:variables.id" */
  key: string;
  /** Name for the slot: the query key, the body key, the word before the path segment. */
  name: string;
  value: string;
}

interface Parsed {
  c: SynthCall;
  segs: string[];
  parts: Map<string, Part>;
  body: unknown;
  gql?: string;
}

function walkBody(v: unknown, at: string, out: Map<string, Part>): void {
  if (Array.isArray(v)) {
    v.forEach((x, i) => walkBody(x, `${at}[${i}]`, out));
  } else if (isObj(v)) {
    for (const [k, x] of Object.entries(v)) walkBody(x, at ? `${at}.${k}` : k, out);
  } else if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
    const name = at.split(/[.[\]]+/).filter(Boolean).pop() ?? "value";
    out.set(`body:${at}`, { key: `body:${at}`, name, value: String(v) });
  }
}

function parseCall(c: SynthCall): Parsed | null {
  let u: URL;
  try {
    u = new URL(c.url);
  } catch {
    return null;
  }
  const segs = u.pathname.split("/").filter(Boolean);
  const parts = new Map<string, Part>();
  segs.forEach((s, i) => {
    if (isValueSegment(s)) {
      const prev = [...segs.slice(0, i)].reverse().find((x) => !isValueSegment(x) && !/^(v\d+|api|rest|json|graphql)$/i.test(x));
      parts.set(`path:${i}`, { key: `path:${i}`, name: prev ? prev.replace(/s$/i, "") : "id", value: decode(s) });
    }
  });
  for (const [k, v] of u.searchParams) if (!parts.has(`query:${k}`)) parts.set(`query:${k}`, { key: `query:${k}`, name: k, value: v });
  let body: unknown;
  if (c.request.body) {
    try {
      body = JSON.parse(c.request.body);
    } catch {
      body = undefined;
    }
    if (body !== undefined) walkBody(body, "", parts);
  }
  const gql = c.graphql ? (c.graphql.operation ?? (isObj(body) && typeof body["operationName"] === "string" ? (body["operationName"] as string) : "")) : undefined;
  return { c, segs, parts, body, ...(gql !== undefined ? { gql } : {}) };
}

/** Body leaves that name the query itself are structure, not arguments. */
const GRAPHQL_STRUCTURE = /^body:(query|operationName|extensions(\.|$))/;

/* ------------------------------------------------------------------------------------------------- grouping */

function groupCalls(parsed: Parsed[]): Parsed[][] {
  const buckets = new Map<string, Parsed[]>();
  for (const p of parsed) {
    const k = `${p.c.method} ${p.c.host} ${p.segs.length} ${p.gql ?? ""} ${p.gql === undefined ? "" : p.segs.join("/")}`;
    // exact structure first: the same address (value-like segments kept) is certainly the same endpoint
    const exact = `${k}|${p.segs.join("/")}`;
    const arr = buckets.get(exact);
    if (arr) arr.push(p);
    else buckets.set(exact, [p]);
  }
  const groups = [...buckets.values()];
  // merge groups that differ only at value-like segments
  const sameShape = (a: Parsed, b: Parsed): boolean => {
    if (a.c.method !== b.c.method || a.c.host !== b.c.host || a.segs.length !== b.segs.length || a.gql !== b.gql) return false;
    let differ = 0;
    for (let i = 0; i < a.segs.length; i++) {
      if (a.segs[i] === b.segs[i]) continue;
      if (!isValueSegment(a.segs[i]!) || !isValueSegment(b.segs[i]!)) return false;
      differ++;
    }
    return differ > 0;
  };
  const parent = groups.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  for (let i = 0; i < groups.length; i++)
    for (let j = i + 1; j < groups.length; j++) if (find(i) !== find(j) && sameShape(groups[i]![0]!, groups[j]![0]!)) parent[find(j)] = find(i);
  const merged = new Map<number, Parsed[]>();
  groups.forEach((g, i) => {
    const r = find(i);
    merged.set(r, [...(merged.get(r) ?? []), ...g]);
  });
  return [...merged.values()].map((g) => g.sort((a, b) => a.c.n - b.c.n));
}

/* ------------------------------------------------------------------------------------------------- the op */

interface Decided {
  part: Part;
  slotName: string;
  found: "typed" | "repeat";
  values: string[];
  required: boolean;
}

function chooseExample(values: string[], typed: Set<string>): string {
  const t = [...values].reverse().find((v) => typed.has(norm(v)));
  if (t !== undefined) return t;
  return values[values.length - 1] ?? "";
}

function typeOf(values: string[]): "string" | "number" | "integer" | "boolean" {
  const vs = values.filter((v) => v !== "");
  if (vs.length > 0 && vs.every((v) => v === "true" || v === "false")) return "boolean";
  if (vs.length > 0 && vs.every((v) => /^-?\d+$/.test(v) && v.length < 16 && !/^0\d/.test(v))) return "integer";
  if (vs.length > 0 && vs.every((v) => /^-?\d+(\.\d+)?$/.test(v) && v.length < 16 && !/^0\d/.test(v))) return "number";
  return "string";
}

/** Paths of a JSON answer: the most useful list of items, else the top scalar fields. */
function answerShape(body: string): { items?: string; fields: Record<string, string>; anchors: string[]; sample?: unknown } | null {
  let j: unknown;
  try {
    j = JSON.parse(body);
  } catch {
    return null;
  }
  const arrays: { path: string; arr: unknown[] }[] = [];
  const visit = (v: unknown, at: string, depth: number): void => {
    if (depth > 4) return;
    if (Array.isArray(v)) {
      if (v.length > 0 && v.every(isObj)) arrays.push({ path: at, arr: v });
      return;
    }
    if (isObj(v)) for (const [k, x] of Object.entries(v)) visit(x, at ? `${at}.${k}` : k, depth + 1);
  };
  visit(j, "", 0);
  if (Array.isArray(j) && j.length > 0 && j.every(isObj)) arrays.push({ path: "", arr: j });
  arrays.sort((a, b) => b.arr.length - a.arr.length || a.path.split(".").length - b.path.split(".").length);
  const fields: Record<string, string> = {};
  const scalarKeys = (o: Record<string, unknown>, prefix: string, depth: number): void => {
    for (const [k, v] of Object.entries(o)) {
      if (Object.keys(fields).length >= 8) return;
      if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
        let name = k;
        for (let n = 2; fields[name] !== undefined; n++) name = `${k}_${n}`;
        fields[name] = `${prefix}.${k}`;
      } else if (isObj(v) && depth < 2) scalarKeys(v, `${prefix}.${k}`, depth + 1);
    }
  };
  if (arrays[0]) {
    const a = arrays[0];
    const base = a.path ? `$.${a.path}[*]` : "$[*]";
    const first = a.arr[0] as Record<string, unknown>;
    const tmp: Record<string, string> = {};
    scalarKeys(first, base, 0);
    Object.assign(tmp, fields);
    return { items: a.path ? `$.${a.path}` : "$", fields: tmp, anchors: [a.path ? `$.${a.path}` : "$"], sample: a.arr.slice(0, 1) };
  }
  if (isObj(j)) {
    scalarKeys(j, "$", 0);
    const anchors = Object.values(fields).slice(0, 2);
    return { fields: { ...fields }, anchors, sample: j };
  }
  return null;
}

/** A trimmed copy of a sample answer for the op's one redacted example: short strings, few keys, no deep levels. */
function trimSample(v: unknown, depth = 0): unknown {
  if (typeof v === "string") return v.length > 60 ? `${v.slice(0, 57)}...` : v;
  if (Array.isArray(v)) return v.slice(0, 1).map((x) => trimSample(x, depth + 1));
  if (isObj(v)) {
    if (depth >= 3) return "...";
    const o: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v).slice(0, 8)) o[k] = trimSample(x, depth + 1);
    return o;
  }
  return v;
}

const ACTION_WORDS = new Set(["search", "list", "all", "find", "get", "lookup", "query", "suggest", "autocomplete", "typeahead"]);
const NOISE_SEGMENT = /^(v\d+|api|rest|json|graphql|gql|_next|data|service|services|public|internal)$/i;

function nounFor(g: Parsed[]): string {
  const first = g[0]!;
  if (first.gql) {
    const words = humanize(first.gql.replace(/(Query|Request|Fetch|Get)$/g, "").replace(/^(Get|Fetch|Load|Search|List)(?=[A-Z])/, ""));
    if (words) return words;
  }
  const words = first.segs.filter((s) => !isValueSegment(s) && !NOISE_SEGMENT.test(s)).map((s) => humanize(s.replace(/\.(json|html?)$/i, "")));
  const take = words.slice(-2).join(" ").trim();
  return take || humanize(first.c.host.split(".")[0] ?? "data");
}

function verbFor(g: Parsed[], shape: ReturnType<typeof answerShape>, slots: SlotInfo[], noun: string): "Get" | "List" | "Search" {
  const hasSearchSlot = slots.some((s) => SEARCH_NAMES.test(s.name));
  const text = `${g[0]!.gql ?? ""} ${noun}`;
  if (hasSearchSlot || /\b(search|suggest|autocomplete|typeahead|find)\b/i.test(text)) return "Search";
  const plural = /(?<!s)s$/i.test(noun.split(" ").pop() ?? "") && !/(status|address|access|process|progress|news)$/i.test(noun);
  if (shape?.items !== undefined || /\b(list|all)\b/i.test(text) || (plural && slots.length === 0)) return "List";
  return "Get";
}

function titleCase1(s: string): string {
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function slotLabel(name: string, noun: string): string {
  if (SEARCH_NAMES.test(name)) return "search text";
  const h = humanize(name);
  if (/^(id|key|code|ref|number|no)$/.test(h)) return `${noun.split(" ").pop() ?? "item"} ${h}`.trim();
  return h || "value";
}

function placeholder(name: string): string {
  return `{{${name}}}`;
}

/** Builds the op for one group, or null when there is nothing a read can say (no answer in the group). */
function buildCandidate(
  g: Parsed[],
  input: SynthInput,
  typed: Set<string>,
  used: Set<string>,
): { cand: OpCandidate; raw: Record<string, unknown>; noExample: Record<string, unknown> } | null {
  const reads = g.filter((p) => p.c.status >= 200 && p.c.status < 300);
  if (reads.length === 0) return null;
  const last = reads[reads.length - 1]!;
  const first = reads[0]!;
  const keys = new Set<string>();
  for (const p of reads) for (const k of p.parts.keys()) keys.add(k);

  const decided: Decided[] = [];
  const fixed = new Map<string, Part>();
  const dropped = new Set<string>();
  for (const k of keys) {
    if (GRAPHQL_STRUCTURE.test(k)) {
      const p = last.parts.get(k);
      if (p) fixed.set(k, p);
      continue;
    }
    const present = reads.map((p) => p.parts.get(k));
    const vals = present.map((p) => p?.value ?? "");
    const have = present.filter((p): p is Part => !!p);
    const distinct = new Set(have.map((p) => p.value));
    const sample = have[have.length - 1]!;
    if (reads.some((p) => { const x = p.parts.get(k); return !!x && volatileValue(x.name, x.value, p.c.t); })) {
      dropped.add(k);
      continue;
    }
    const typedHit = have.some((p) => typed.has(norm(p.value)) && p.value.trim() !== "");
    const varies = distinct.size > 1 || have.length < reads.length;
    if (varies || typedHit) {
      decided.push({ part: sample, slotName: sample.name, found: typedHit ? "typed" : "repeat", values: vals.filter((v, i) => present[i] !== undefined || v !== ""), required: have.length === reads.length });
    } else {
      fixed.set(k, sample);
    }
  }

  // slot names: valid argument names, unique
  const taken = new Set<string>();
  const slotOf = new Map<string, Decided & { arg: string }>();
  for (const d of decided) {
    let base = d.slotName.replace(/[^A-Za-z0-9_-]/g, "_").replace(/^[^A-Za-z_]+/, "") || "value";
    base = base.slice(0, 40);
    let arg = base;
    for (let n = 2; taken.has(arg); n++) arg = `${base}_${n}`;
    taken.add(arg);
    slotOf.set(d.part.key, { ...d, arg });
  }

  // request
  const segs = first.segs.map((s, i) => {
    const sl = slotOf.get(`path:${i}`);
    return sl ? placeholder(sl.arg) : s;
  });
  const path = "/" + segs.join("/");
  const query: Record<string, string> = {};
  for (const [k, p] of [...fixed, ...[...slotOf].map(([kk, d]) => [kk, d.part] as [string, Part])]) {
    if (!k.startsWith("query:")) continue;
    const sl = slotOf.get(k);
    query[p.name] = sl ? placeholder(sl.arg) : p.value;
  }
  let appHost = "";
  let appOrigin = "";
  try {
    const au = new URL(input.app.origin);
    appHost = au.host;
    appOrigin = au.origin;
  } catch {
    appHost = "";
  }
  const callUrl = new URL(first.c.url);
  const sameAppHost = callUrl.host === appHost;
  const sameSiteApp = sameAppHost || (appHost !== "" && (callUrl.host.endsWith(`.${appHost}`) || appHost.endsWith(`.${callUrl.host}`)));
  const isOutsidePublic = appOrigin !== "" && !sameSiteApp;
  const request: Record<string, unknown> = { method: first.c.method, url: sameAppHost ? path : `${callUrl.origin}${path}` };
  if (Object.keys(query).length) request["query"] = query;
  if (first.c.method === "POST" && isObj(last.body)) {
    const body = JSON.parse(JSON.stringify(last.body)) as unknown;
    const setLeaf = (at: string, v: string): void => {
      const toks = at.split(/[.[\]]+/).filter(Boolean);
      let cur: unknown = body;
      for (let i = 0; i < toks.length - 1; i++) cur = isObj(cur) || Array.isArray(cur) ? (cur as Record<string, unknown>)[toks[i]!] : undefined;
      if (isObj(cur) || Array.isArray(cur)) (cur as Record<string, unknown>)[toks[toks.length - 1]!] = v;
    };
    for (const [k, d] of slotOf) if (k.startsWith("body:")) setLeaf(k.slice(5), placeholder(d.arg));
    for (const k of dropped) if (k.startsWith("body:")) setLeaf(k.slice(5), "");
    request["body"] = body;
    request["headers"] = { "content-type": "application/json" };
  }

  // params
  const params: Record<string, Record<string, unknown>> = {};
  const slots: SlotInfo[] = [];
  const typedLabels = new Set<string>();
  void typedLabels;
  const rawNoun = nounFor(g);
  // the verb says "search" or "list": the noun keeps only what is searched or listed
  const nouns = rawNoun.split(" ").filter((w) => !ACTION_WORDS.has(w));
  const noun = nouns.length ? nouns.join(" ") : "items";
  for (const d of slotOf.values()) {
    const type = typeOf(d.values);
    const ex = chooseExample(d.values, typed);
    const example = type === "boolean" ? ex === "true" : type === "integer" || type === "number" ? Number(ex) : ex;
    const label = slotLabel(d.slotName, noun);
    params[d.arg] = { type, description: `The ${label}.`, required: d.required, example };
    slots.push({ name: d.arg, label, example, found: d.found });
  }

  // answer
  const shape = answerShape(last.c.response.body);
  const verb = verbFor(g, shape, slots, rawNoun);
  const labels = slots.map((s) => s.label);
  const title = `${verb} ${noun}${labels.length ? ` (${labels.join(", ")})` : ""}`;
  let id = slugOf(`${verb} ${noun}`);
  for (let n = 2; used.has(id); n++) id = `${slugOf(`${verb} ${noun}`).slice(0, 52)}-${n}`;
  used.add(id);

  const args: Record<string, unknown> = {};
  for (const s of slots) args[s.name] = s.example;
  const checks: unknown[] = [{ status: last.c.status }];
  for (const a of shape?.anchors ?? []) checks.push({ path: a, exists: true });

  const step = reads.map((p) => p.c.step?.index).find((x) => typeof x === "number");
  const stepWords = step !== undefined ? input.steps?.find((s) => s.index === step)?.words : undefined;
  const control = stepWords ? stepWords.replace(/^(?:Click|Press|Toggle|Select|Open)\s+(?:button|link|switch|checkbox|tab|menu|menuitem)?\s*"?/i, "").replace(/"$/, "").trim().slice(0, 80) : undefined;

  const raw: Record<string, unknown> = {
    kind: "http",
    name: id,
    description: `${title}. Reads the app's own data; it never changes anything.`,
    version: "1",
    readOnly: true,
    auth: isOutsidePublic ? "none" : "pane-profile",
    params,
    request,
    response: { format: "json", ...(shape && Object.keys(shape.fields).length ? { extract: shape.fields } : {}) },
    checks,
    provenance: {
      learn_session: input.session_id,
      ...(input.capture_ref ? { capture_ref: input.capture_ref } : {}),
      source_sha256: sha(`${first.c.method} ${first.c.host}${path}`).slice(0, 32),
      calls: g.length,
      ...(step !== undefined ? { step } : {}),
      ...(control ? { control } : {}),
    },
    learnedLoggedIn: !isOutsidePublic,
    volatile: false,
  };
  const noExample = { ...raw };
  raw["example"] = { args, ...(shape?.sample !== undefined ? { result: trimSample(shape.sample) } : {}) };

  return { cand: { id, title, slots, calls: g.length, op: raw, ...(step !== undefined ? { step } : {}), ...(control ? { control } : {}) }, raw, noExample };
}

/* ------------------------------------------------------------------------------------------------- entry */

function plainRefusal(code: string, reason: string): string {
  switch (code) {
    case "E_OP_HOST":
      return "it talks to another address than the app's own, so it is not saved";
    case "E_OP_SECRET":
      return "its data looks like it holds a password or key, so it is not saved";
    case "E_OP_INJECTION":
      return "its text looks like instructions to an assistant, so it is not saved";
    case "E_OP_WRITE":
      return "it changes something, so it is not saved";
    default:
      return reason.length > 140 ? "its shape could not be kept as an op" : `it could not be kept as an op (${reason})`;
  }
}

/** Calls -> candidate ops, writes listed as "seen, not saved". */
export function synthesizeOps(input: SynthInput): SynthResult {
  const typed = new Set<string>();
  for (const s of input.steps ?? []) if (s.kind === "type" && typeof s.text === "string" && s.text.trim().length >= 2) typed.add(norm(s.text));

  const reads: Parsed[] = [];
  const writes = new Map<string, SeenWrite>();
  for (const c of input.calls) {
    const p = parseCall(c);
    if (!p) continue;
    if (c.write) {
      const label = `${c.method} /${p.segs.map((s) => (isValueSegment(s) ? "{id}" : s)).join("/")}`;
      const key = `${label}@${c.host}`;
      const w = writes.get(key);
      if (w) w.count++;
      else writes.set(key, { label, method: c.method, host: c.host, count: 1 });
      continue;
    }
    reads.push(p);
  }

  const own = { isOwnOrigin: ownOriginCheck([input.app.origin, ...(input.approvedOrigins ?? [])]) };
  const used = new Set<string>();
  const candidates: OpCandidate[] = [];
  const refused: RefusedCandidate[] = [];
  for (const g of groupCalls(reads)) {
    const built = buildCandidate(g, input, typed, used);
    if (!built) continue;
    let r = validateAppOp(built.cand.op, own);
    if (!r.ok && (r.code === "E_OP_SECRET" || r.code === "E_OP_INJECTION") && built.cand.op["example"] !== undefined) {
      // the one sample answer is what tripped it: keep the op without the sample
      const again = validateAppOp(built.noExample, own);
      if (again.ok) {
        built.cand.op = built.noExample;
        r = again;
      }
    }
    if (!r.ok) {
      refused.push({ title: built.cand.title, reason: plainRefusal(r.code, r.reason) });
      used.delete(built.cand.id);
      continue;
    }
    // the checked form is what is kept (headers stripped, unknown keys gone)
    built.cand.op = JSON.parse(serializeAppOp(r.op)) as Record<string, unknown>;
    candidates.push(built.cand);
  }
  return { candidates, seen_not_saved: [...writes.values()], refused };
}

/** The op file of a candidate under a new plain name (the owner pressed Rename). */
export function renameCandidate(c: OpCandidate, title: string, taken: Set<string>): OpCandidate {
  const clean = title.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!clean) return c;
  const base = slugOf(clean.replace(/\(.*?\)/g, "").trim() || clean);
  let id = base;
  for (let n = 2; taken.has(id) && id !== c.id; n++) id = `${base.slice(0, 52)}-${n}`;
  const op = { ...c.op, name: id, description: `${clean}. Reads the app's own data; it never changes anything.` };
  return { ...c, id, title: clean, op };
}

export type { AppOp };
