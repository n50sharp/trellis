// D95 + R118 (docs/68-skill-building-method-improvements.md item 5): the app's direct way.
// When a control step changed the page address in 1 to 3 stable parameters (ignoring drifting keys like
// camera position or time) and the page then showed the goal's end state, the skill keeps that address change.
// A run applies it first (same pane, same address, only those parameters changed) and falls back to the clicks.
// Only address changes count here: recorded data calls are never part of it (they may write).

import type { DirectParam, DirectWay } from "./types.ts";

export type { DirectParam, DirectWay };

export const DIRECT_MAX_KEYS = 3;

const DRIFT_KEY = /^(lat|lng|lon|long|latitude|longitude|alt|altitude|elev|elevation|zoom|x|y|z|t|ts|time|timestamp|center|centre|pos|position|camera|cam|heading|pitch|bearing|rotation|viewport|bbox|bounds|scroll|offset|_|cb|nonce|rand|random|seed|cache)$/i;
const SECRET_KEY = /token|secret|passw|auth|session|signature|apikey|api_key|[_-]key$|^key$|^sig$|^t$|^ts$|^_$|nonce|csrf/i;

/** True for address keys that drift on their own (camera position, time, scroll, cache-busters). */
export function isDriftingKey(key: string): boolean {
  return DRIFT_KEY.test(key);
}

/** True for a key that carries a secret or a value that changes by itself (timestamp, long random id). */
export function isSecretOrUnstable(key: string, value: string | null): boolean {
  if (SECRET_KEY.test(key)) return true;
  if (value === null) return false;
  return /\d{10,}/.test(value) || value.length > 64 || /[0-9a-f]{24,}/i.test(value);
}

const keyOf = (it: string): string => {
  const i = it.indexOf("=");
  return i < 0 ? it : it.slice(0, i);
};
const valOf = (it: string): string => {
  const i = it.indexOf("=");
  return i < 0 ? "" : it.slice(i + 1);
};
const split = (s: string): string[] => (s === "" ? [] : s.split("&").filter((x) => x !== ""));

interface Hash {
  prefix: string;
  items: string[];
  /** false: the hash is a plain anchor or route without parameters */
  params: boolean;
  empty: boolean;
}

function parseHash(h: string): Hash {
  if (h === "" || h === "#") return { prefix: "#", items: [], params: true, empty: true };
  const body = h.slice(1);
  const qi = body.indexOf("?");
  if (qi >= 0) return { prefix: `#${body.slice(0, qi + 1)}`, items: split(body.slice(qi + 1)), params: true, empty: false };
  if (body.includes("=")) return { prefix: "#", items: split(body), params: true, empty: false };
  return { prefix: h, items: [], params: false, empty: false };
}

/** Keys whose items differ between two lists; null when a changed key shows up twice (not a single stable parameter). */
function changed(a: string[], b: string[]): string[] | null {
  const keys = [...new Set([...a, ...b].map(keyOf))];
  const out: string[] = [];
  for (const k of keys) {
    const x = a.filter((i) => keyOf(i) === k);
    const y = b.filter((i) => keyOf(i) === k);
    if (x.length === y.length && x.every((v, n) => v === y[n])) continue;
    if (x.length > 1 || y.length > 1) return null;
    out.push(k);
  }
  return out;
}

/** Returns all parameter changes in a DirectWay (1 to 3). */
export function directParams(way: DirectWay): DirectParam[] {
  const first: DirectParam = { in: way.in, key: way.key, value: way.value, ...(way.prefix !== undefined ? { prefix: way.prefix } : {}) };
  return way.also?.length ? [first, ...way.also] : [first];
}

/** Packs 1..3 DirectParams into a DirectWay (keeps 1-key shape free of `also`). */
export function packDirectWay(params: readonly DirectParam[]): DirectWay | undefined {
  if (params.length === 0 || params.length > DIRECT_MAX_KEYS) return undefined;
  const [first, ...rest] = params;
  const clean = (p: DirectParam): DirectParam => ({
    in: p.in,
    key: p.key,
    value: p.value,
    ...(p.prefix !== undefined ? { prefix: p.prefix } : {}),
  });
  return rest.length > 0 ? { ...clean(first!), also: rest.map(clean) } : clean(first!);
}

/** Combines multiple DirectWays (e.g. toggling two controls in one skill) up to DIRECT_MAX_KEYS total keys. */
export function mergeDirectWays(ways: readonly DirectWay[]): DirectWay | undefined {
  const byKey = new Map<string, DirectParam>();
  for (const w of ways) {
    for (const p of directParams(w)) {
      byKey.set(`${p.in}\0${p.key}`, p);
    }
  }
  return packDirectWay([...byKey.values()]);
}

/** What the page address changed by between two looks: 1 to 3 non-drifting, stable query or hash parameters, or null. */
export function directChange(before: string, after: string): DirectWay | null {
  let u: URL;
  let v: URL;
  try {
    u = new URL(before);
    v = new URL(after);
  } catch {
    return null;
  }
  if (u.origin !== v.origin || u.pathname !== v.pathname) return null;
  const ha = parseHash(u.hash);
  const hb = parseHash(v.hash);
  if ((!ha.params || !hb.params) && u.hash !== v.hash) return null;
  if (ha.params && hb.params && !ha.empty && !hb.empty && ha.prefix !== hb.prefix) return null;
  const qa = split(u.search.slice(1));
  const qb = split(v.search.slice(1));
  const cq = changed(qa, qb);
  const ch = ha.params && hb.params ? changed(ha.items, hb.items) : [];
  if (!cq || !ch) return null;

  const nq = cq.filter((k) => !isDriftingKey(k));
  const nh = ch.filter((k) => !isDriftingKey(k));
  const total = nq.length + nh.length;
  if (total === 0 || total > DIRECT_MAX_KEYS) return null;

  const params: DirectParam[] = [];
  for (const k of nq) {
    const it = qb.find((i) => keyOf(i) === k);
    const value = it === undefined ? null : valOf(it);
    if (isSecretOrUnstable(k, value)) return null;
    params.push({ in: "query", key: k, value });
  }
  const hashPrefix = hb.empty ? ha.prefix : hb.prefix;
  for (const k of nh) {
    const it = hb.items.find((i) => keyOf(i) === k);
    const value = it === undefined ? null : valOf(it);
    if (isSecretOrUnstable(k, value)) return null;
    params.push({ in: "hash", key: k, value, prefix: hashPrefix });
  }
  return packDirectWay(params) ?? null;
}

function rebuild(items: string[], way: DirectParam): string[] {
  const out = items.slice();
  const idx = out.findIndex((i) => keyOf(i) === way.key);
  if (way.value === null) {
    if (idx >= 0) out.splice(idx, 1);
    return out;
  }
  const item = way.value === "" ? way.key : `${way.key}=${way.value}`;
  if (idx >= 0) out[idx] = item;
  else out.push(item);
  return out;
}

function applyOne(current: string, way: DirectParam): string | null {
  let u: URL;
  try {
    u = new URL(current);
  } catch {
    return null;
  }
  if (way.in === "query") {
    const items = rebuild(split(u.search.slice(1)), way);
    u.search = items.length ? `?${items.join("&")}` : "";
    return u.toString();
  }
  const h = parseHash(u.hash);
  let prefix: string;
  if (h.empty) prefix = way.prefix ?? "#";
  else if (h.params) prefix = h.prefix;
  else if ((way.prefix ?? "#").includes("?")) prefix = `${u.hash}?`;
  else return null;
  const items = rebuild(h.params ? h.items : [], way);
  if (items.length === 0 && !h.params) return null;
  u.hash = items.length ? `${prefix}${items.join("&")}` : prefix.endsWith("?") || prefix === "#" ? "" : prefix;
  return u.toString();
}

/** The current address with only the direct way's parameters changed (everything else kept); null when it cannot be applied. */
export function applyDirect(current: string, way: DirectWay): string | null {
  let url: string | null = current;
  for (const p of directParams(way)) {
    url = applyOne(url, p);
    if (url === null) return null;
  }
  return url;
}

function paramWords(p: DirectParam): string {
  const where = p.in === "query" ? "the address's query" : "the address's hash";
  return p.value === null ? `remove "${p.key}" from ${where}` : `set "${p.key}" to "${p.value}" in ${where}`;
}

/** The direct way in plain words (for the skill file and the run message). */
export function directWords(way: DirectWay): string {
  const params = directParams(way);
  if (params.length === 1) return paramWords(params[0]!);
  return params.map(paramWords).join(" and ");
}
