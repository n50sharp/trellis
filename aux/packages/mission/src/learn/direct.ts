// D95: the app's direct way. When a switch step changed the page address in one stable spot (one query or hash parameter
// appeared, changed or went away) and the page then showed the goal's end state, the skill keeps that address change.
// A run applies it first (same pane, same address, only that parameter changed) and falls back to the clicks. Only
// address changes count here: recorded data calls are never part of it (they may write).

import type { DirectWay } from "./types.ts";

export type { DirectWay };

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

/** A value that changes by itself (a time, a random id) or a key that carries a secret is not a stable switch. */
function unstable(key: string, value: string | null): boolean {
  if (/token|secret|passw|auth|session|signature|apikey|api_key|[_-]key$|^key$|^sig$|^t$|^ts$|^_$|nonce|csrf/i.test(key)) return true;
  if (value === null) return false;
  return /\d{10,}/.test(value) || value.length > 64 || /[0-9a-f]{24,}/i.test(value);
}

/** What the page address changed by between two looks: exactly one query or hash parameter, or null. */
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
  if (!cq || !ch || cq.length + ch.length !== 1) return null;
  if (cq.length === 1) {
    const it = qb.find((i) => keyOf(i) === cq[0]);
    const value = it === undefined ? null : valOf(it);
    return unstable(cq[0]!, value) ? null : { in: "query", key: cq[0]!, value };
  }
  const it = hb.items.find((i) => keyOf(i) === ch[0]);
  const value = it === undefined ? null : valOf(it);
  return unstable(ch[0]!, value) ? null : { in: "hash", key: ch[0]!, value, prefix: hb.empty ? ha.prefix : hb.prefix };
}

function rebuild(items: string[], way: DirectWay): string[] {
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

/** The current address with only the direct way's parameter changed (everything else kept); null when it cannot be applied. */
export function applyDirect(current: string, way: DirectWay): string | null {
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

/** The direct way in plain words (for the skill file and the run message). */
export function directWords(way: DirectWay): string {
  const where = way.in === "query" ? "the address's query" : "the address's hash";
  return way.value === null ? `remove "${way.key}" from ${where}` : `set "${way.key}" to "${way.value}" in ${where}`;
}
