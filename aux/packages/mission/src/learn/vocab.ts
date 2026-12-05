// R118 (Kheira v1.0.6, docs/68-skill-building-method-improvements.md item 5): address vocabulary.
// Learns which address keys an app uses and what each value means (toggle one control, diff, name the value;
// allow 2-3 keys to change together; ignore keys that drift like camera position or time). Stores the vocabulary
// with the app so a plan can set a value never shown in exploring (e.g. a layer letter seen in the seed list).

import fs from "node:fs";
import path from "node:path";
import { applyDirect, DIRECT_MAX_KEYS, isDriftingKey, isSecretOrUnstable, packDirectWay } from "./direct.ts";
import type { SeedList } from "./seed.ts";
import type { AddressVocabEntry, AppAddressVocab, DirectParam } from "./types.ts";

const OFF_VALUE = /^(0|false|off|no)$/i;
const DELIMS = /[,|+]/;

export interface VocabStore {
  save(vocab: AppAddressVocab): void;
  load(origin: string): AppAddressVocab | undefined;
  merge(origin: string, app: string, entries: readonly AddressVocabEntry[]): AppAddressVocab;
  all(): AppAddressVocab[];
}

export interface AddressDiff {
  in: "query" | "hash";
  key: string;
  before: string | null;
  after: string | null;
  prefix?: string;
}

const keyOf = (it: string): string => {
  const i = it.indexOf("=");
  return i < 0 ? it : it.slice(0, i);
};
const valOf = (it: string): string => {
  const i = it.indexOf("=");
  return i < 0 ? "" : it.slice(i + 1);
};
const splitItems = (s: string): string[] => (s === "" ? [] : s.split("&").filter((x) => x !== ""));

function parseHash(h: string): { prefix: string; items: string[]; params: boolean; empty: boolean } {
  if (h === "" || h === "#") return { prefix: "#", items: [], params: true, empty: true };
  const body = h.slice(1);
  const qi = body.indexOf("?");
  if (qi >= 0) return { prefix: `#${body.slice(0, qi + 1)}`, items: splitItems(body.slice(qi + 1)), params: true, empty: false };
  if (body.includes("=")) return { prefix: "#", items: splitItems(body), params: true, empty: false };
  return { prefix: h, items: [], params: false, empty: false };
}

function listDiff(
  a: string[],
  b: string[],
  place: "query" | "hash",
  prefix?: string,
): AddressDiff[] | null {
  const keys = [...new Set([...a, ...b].map(keyOf))];
  const out: AddressDiff[] = [];
  for (const k of keys) {
    const x = a.filter((i) => keyOf(i) === k);
    const y = b.filter((i) => keyOf(i) === k);
    if (x.length === y.length && x.every((v, n) => v === y[n])) continue;
    if (x.length > 1 || y.length > 1) return null;
    if (isDriftingKey(k)) continue;
    const bv = x.length === 0 ? null : valOf(x[0]!);
    const av = y.length === 0 ? null : valOf(y[0]!);
    if (isSecretOrUnstable(k, bv) || isSecretOrUnstable(k, av)) return null;
    out.push({ in: place, key: k, before: bv, after: av, ...(prefix !== undefined ? { prefix } : {}) });
  }
  return out;
}

/** Strips switch suffixes (": ON", ": OFF", "(on)", "(off)") to get the plain-English control meaning. */
export function cleanControlMeaning(label: string): { meaning: string; state?: "on" | "off" } {
  const trimmed = label.replace(/\s+/g, " ").trim();
  const m = /^(.*?)(?:\s*[:\-\u2013\u2014]\s*|\s*\(\s*|\s+)(on|off)\)?$/i.exec(trimmed);
  if (m && m[1]!.trim() !== "") {
    return { meaning: m[1]!.trim(), state: m[2]!.toLowerCase() as "on" | "off" };
  }
  return { meaning: trimmed };
}

/** Diffs two URLs (same origin + path), ignoring drifting keys and allowing up to DIRECT_MAX_KEYS changes. */
export function diffAddressChanges(beforeUrl: string, afterUrl: string): AddressDiff[] {
  let u: URL;
  let v: URL;
  try {
    u = new URL(beforeUrl);
    v = new URL(afterUrl);
  } catch {
    return [];
  }
  if (u.origin !== v.origin || u.pathname !== v.pathname) return [];
  const ha = parseHash(u.hash);
  const hb = parseHash(v.hash);
  if ((!ha.params || !hb.params) && u.hash !== v.hash) return [];
  if (ha.params && hb.params && !ha.empty && !hb.empty && ha.prefix !== hb.prefix) return [];

  const dq = listDiff(splitItems(u.search.slice(1)), splitItems(v.search.slice(1)), "query");
  const dh = ha.params && hb.params ? listDiff(ha.items, hb.items, "hash", hb.empty ? ha.prefix : hb.prefix) : [];
  if (!dq || !dh) return [];
  const all = [...dq, ...dh];
  return all.length > 0 && all.length <= DIRECT_MAX_KEYS ? all : [];
}

/** Extracts newly added delimited tokens when a key holds a list (e.g. "f" -> "f,e" yields ["e"]). */
export function extractAddedTokens(before: string | null, after: string): string[] {
  if (!before || !DELIMS.test(after)) return [after];
  const m = DELIMS.exec(after);
  if (!m) return [after];
  const delim = m[0];
  const prev = new Set(before.split(delim).map((s) => s.trim()).filter(Boolean));
  const next = after.split(delim).map((s) => s.trim()).filter(Boolean);
  const added = next.filter((t) => !prev.has(t));
  return added.length > 0 ? added : [after];
}

/** Learns address vocabulary entries by diffing before/after URLs after toggling or clicking a control. */
export function learnVocabFromChange(beforeUrl: string, afterUrl: string, label: string): AddressVocabEntry[] {
  const diffs = diffAddressChanges(beforeUrl, afterUrl);
  if (diffs.length === 0) return [];
  const { meaning, state } = cleanControlMeaning(label);
  if (!meaning) return [];

  const entries: AddressVocabEntry[] = [];
  for (const d of diffs) {
    if (d.after === null || d.after === "") continue;
    const tokens = extractAddedTokens(d.before, d.after);
    const values: Record<string, string> = {};
    for (const tok of tokens) {
      if (isSecretOrUnstable(d.key, tok)) continue;
      values[tok] = state === "off" && OFF_VALUE.test(tok) ? `${meaning} (off)` : meaning;
    }
    if (Object.keys(values).length > 0) {
      entries.push({ in: d.in, key: d.key, ...(d.prefix !== undefined ? { prefix: d.prefix } : {}), values });
    }
  }
  return entries;
}

/** Extracts address vocabulary entries from a feature seed list (e.g. "l=e (Earthquakes)" seen in app files). */
export function learnVocabFromSeed(seed: SeedList): AddressVocabEntry[] {
  const out: AddressVocabEntry[] = [];
  for (const item of seed.items) {
    for (const ev of item.evidence) {
      if (ev.source !== "address") continue;
      const m = /\b([A-Za-z_][\w.-]{0,39})=([A-Za-z0-9_.,-]{1,40})\b/.exec(ev.text);
      if (!m) continue;
      const key = m[1]!;
      const value = m[2]!;
      if (isDriftingKey(key) || isSecretOrUnstable(key, value)) continue;
      const place: "query" | "hash" = /\bhash\b|#/i.test(ev.text) ? "hash" : "query";
      out.push({ in: place, key, ...(place === "hash" ? { prefix: "#" } : {}), values: { [value]: item.name } });
    }
  }
  return out;
}

/** Merges incoming vocabulary entries into existing ones by (in, key), preserving known value meanings. */
export function mergeVocabEntries(
  existing: readonly AddressVocabEntry[],
  incoming: readonly AddressVocabEntry[],
): AddressVocabEntry[] {
  const map = new Map<string, AddressVocabEntry>();
  for (const e of existing) {
    map.set(`${e.in}\0${e.key}`, { ...e, values: { ...e.values } });
  }
  for (const e of incoming) {
    const k = `${e.in}\0${e.key}`;
    const cur = map.get(k);
    if (!cur) {
      map.set(k, { ...e, values: { ...e.values } });
      continue;
    }
    if (!cur.prefix && e.prefix) cur.prefix = e.prefix;
    if (!cur.meaning && e.meaning) cur.meaning = e.meaning;
    for (const [val, desc] of Object.entries(e.values)) {
      if (!cur.values[val] || cur.values[val]!.endsWith("(off)")) cur.values[val] = desc;
    }
  }
  return [...map.values()];
}

/** Resolves a desired value (raw value OR plain-English meaning) against a vocabulary entry. */
function resolveEntryValue(entry: AddressVocabEntry, want: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(entry.values, want)) return want;
  const low = want.trim().toLowerCase();
  for (const [raw, meaning] of Object.entries(entry.values)) {
    if (meaning.trim().toLowerCase() === low) return raw;
  }
  return undefined;
}

/** Applies 1 to 3 key/value settings from an app's vocabulary to `currentUrl` (values may be raw or plain-English meanings). */
export function applyVocab(
  currentUrl: string,
  vocab: AppAddressVocab,
  want: Record<string, string>,
): string | null {
  const params: DirectParam[] = [];
  for (const [k, v] of Object.entries(want)) {
    const entry = vocab.keys.find((e) => e.key === k);
    if (!entry) continue;
    const raw = resolveEntryValue(entry, v) ?? v;
    if (isSecretOrUnstable(entry.key, raw)) return null;
    params.push({
      in: entry.in,
      key: entry.key,
      value: raw,
      ...(entry.prefix !== undefined ? { prefix: entry.prefix } : {}),
    });
  }
  const way = packDirectWay(params);
  return way ? applyDirect(currentUrl, way) : null;
}

/** Formats an app's address vocabulary in plain words for the owner, agent, or planner. */
export function vocabText(vocab: AppAddressVocab): string {
  if (vocab.keys.length === 0) return `No address settings have been learned for ${vocab.app || vocab.origin} yet.`;
  const lines = vocab.keys.map((e) => {
    const vals = Object.entries(e.values)
      .map(([v, m]) => `${v} = ${m}`)
      .join(", ");
    return `- ${e.key} (in ${e.in}): ${vals || "(no values yet)"}`;
  });
  return `Address vocabulary for ${vocab.app || vocab.origin} (${vocab.origin}):\n${lines.join("\n")}`;
}

/**
 * Picks the stored vocabulary matching the owner's ask (by app name or host). An empty ask gets the newest; an ask that names
 * no stored app gets undefined (R118 review: never answer with a different app's keys).
 */
export function pickVocab(vocabs: readonly AppAddressVocab[], ask: string): AppAddressVocab | undefined {
  const a = ask.toLowerCase();
  const named = vocabs.find((v) => {
    try {
      const host = new URL(v.origin).hostname.toLowerCase();
      return a.includes(host) || (v.app !== "" && a.includes(v.app.toLowerCase()));
    } catch {
      return false;
    }
  });
  return named ?? (a.trim() === "" ? vocabs[0] : undefined);
}

/** One 0600 file per app origin in `dir`. A damaged or missing file reads as undefined. */
export function vocabFileStore(dir: string): VocabStore {
  const file = (origin: string): string =>
    path.join(dir, `${origin.toLowerCase().replace(/[^a-z0-9.-]+/g, "_").slice(0, 100)}.json`);
  const save = (vocab: AppAddressVocab): void => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const f = file(vocab.origin);
    const tmp = `${f}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(vocab, null, 1), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, f);
  };
  const load = (origin: string): AppAddressVocab | undefined => {
    try {
      const j = JSON.parse(fs.readFileSync(file(origin), "utf8")) as AppAddressVocab;
      return j && j.v === 1 && typeof j.origin === "string" && Array.isArray(j.keys) ? j : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    save,
    load,
    merge(origin, app, entries) {
      const cur = load(origin);
      const next: AppAddressVocab = {
        v: 1,
        origin,
        app: app || cur?.app || origin,
        updated_at: new Date().toISOString(),
        keys: mergeVocabEntries(cur?.keys ?? [], entries),
      };
      if (entries.length > 0 || !cur) save(next);
      return next;
    },
    all() {
      try {
        return fs
          .readdirSync(dir)
          .filter((n) => n.endsWith(".json"))
          .flatMap((n) => {
            try {
              const j = JSON.parse(fs.readFileSync(path.join(dir, n), "utf8")) as AppAddressVocab;
              return j && j.v === 1 && typeof j.origin === "string" && Array.isArray(j.keys) ? [j] : [];
            } catch {
              return [];
            }
          })
          .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      } catch {
        return [];
      }
    },
  };
}
