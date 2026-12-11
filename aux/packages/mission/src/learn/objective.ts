// R115 (Kheira v1.0.6) objective-first exploring (docs 67-68, items 2 and 7) & v1.1.2 X3 (docs/e2e-effibit01/2026-12-11/explore-causes.md section 2, fix 2)
// & v1.1.2 X4 (same doc, fix 3: an item a saved WORKING skill covers is listed in `rechecks`, re-checked by its own test after the pass). Exploring used to save "open panel X" skills and call a skill
// working when the panel opened. Now it works down the feature seed list (R114, seed.ts) and then the visible features, and for each one:
//   1. writes the objective in plain words (refusing vague names such as "Look around" and bare panel names),
//   2. tries to reach it, best way first: a read-only tool (when the session has one) > the address > clicks,
//   3. works out a DONE-CHECK from what changed (an address value, a label or text that appeared, a switch state, or data a read returned),
//      and keeps the skill only when there is one: a press that changes nothing the page can show is "tried, nothing to confirm",
//   4. saves ONE skill per objective, or updates the skill of the same objective (same app, same words or same check) instead of adding.
// The D96 test run (service.verify -> replay.ts) confirms the done-check on the page, so "working" means the objective was reached.
// Generic by rule: nothing here names an app. Wiring: aux-node/src/wire_learn.ts (explore sweep); the check lives in LearnGoal (types.ts).

import { classifyNotReached, looksSelectionDependent, sortCoverageMostUsefulFirst, type SeedCoverageItem } from "./coverage.ts";
import { APP_WIDE_WORDS, appWideKind, isChrome, mayRaiseBox, planPutBack, stateOf, type AppWideKind } from "./appwide.ts";
import type { SiteStateKeeper } from "./site_state.ts";
import { isDriftingKey } from "./direct.ts";
import { FEATURE_ROLES, sameControl, skippedMessage, sweepMessage, type ExploreView, type Feature, type FeatureList, type SweepResult, type SweepSkip, type SweepSurface } from "./explore.ts";
import { featureSkillName } from "./explore.ts";
import { switchBase, switchLabels } from "./goal.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import { itemKey, type ExplorePlan, type ItemTrail, type Way } from "./explore_skill.ts";
import { toolWords } from "./tool_way.ts";
import { cardButtons, itemSkillName } from "./items.ts";
import { learnVocabFromChange } from "./vocab.ts";
import type { AddressVocabEntry, DoneCheck, ObjectiveGoal, SkillInput, ToolWay } from "./types.ts";

export type { DoneCheck, ObjectiveGoal };

const norm = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const ARTICLES = new Set(["the", "a", "an", "of", "this", "that", "my", "your", "its", "it", "in", "on", "to", "for", "and", "or"]);
const stem = (w: string): string => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w);
const wordsOf = (s: string): string[] =>
  s
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== "");
/** The words that carry meaning, one form each ("the orders" and "orders" are the same). */
const keyWords = (s: string): string[] => wordsOf(s).filter((w) => !ARTICLES.has(w)).map(stem);
export const objectiveKey = (s: string): string => keyWords(s).join(" ");

// ---- vague titles -----------------------------------------------------------------------------------------------------------------

const VAGUE = /^(look(ing)? around|explore( app)?|click( (button|link))?|use app|do something|something|misc( stuff)?|stuff|things?|test|try( it| something)?|check( it)?|open( page| app)?|navigate|go|nothing|untitled|unknown|new skill|skill|app|page|button|link)$/;
const PANEL_NOUN = new Set(["panel", "tab", "menu", "section", "page", "screen", "window", "dialog", "sidebar", "popup", "pane", "toolbar", "view"]);
const VERBS = new Set(["open", "show", "close", "hide", "turn", "switch", "toggle", "change", "set", "find", "search", "list", "get", "view", "go", "select", "choose", "use", "zoom", "filter", "sort", "follow", "track", "read", "look", "see", "display", "add", "pick", "move", "pan", "reset", "clear", "start", "stop", "enable", "disable", "browse", "check", "compare", "count", "fly", "jump", "load", "play", "pause", "expand", "collapse", "scroll", "page", "make", "run", "ask", "send", "copy", "share", "edit", "name", "rename", "adjust", "tune", "lock", "unlock", "center", "centre", "fit", "rotate", "tilt"]);

/** Why this name cannot be a skill title, in plain words, or null when it can. Vague names and bare panel names are refused (docs 68, item 7). */
export function vagueTitle(name: string): string | null {
  const t = norm(name);
  const w = wordsOf(t).filter((x) => !ARTICLES.has(x));
  if (w.length === 0) return "it has no name";
  if (VAGUE.test(t) || VAGUE.test(w.join(" "))) return `"${name.trim()}" is too vague to be an objective`;
  if (w.length < 2) return `"${name.trim()}" is too vague to be an objective: say what it does`;
  if (PANEL_NOUN.has(w[w.length - 1]!) && !VERBS.has(w[0]!)) return `"${name.trim()}" names a panel, not something to do: say what it does`;
  return null;
}

// ---- done-checks ------------------------------------------------------------------------------------------------------------------

/** What the page shows, as far as a check reads it (the pane's own look); `data` is what a read answered with, for a data check. */
export type CheckView = Pick<ExploreView, "url" | "refs"> & { title?: string };

// Parameter keys that drift on their own (camera position, time, scroll) are ignored via isDriftingKey in direct.ts.

function addrParams(url: string): Map<string, string> {
  const out = new Map<string, string>();
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return out;
  }
  const put = (q: string): void => {
    for (const part of q.split("&")) {
      if (part === "") continue;
      const i = part.indexOf("=");
      const dec = (x: string): string => {
        try {
          return decodeURIComponent(x);
        } catch {
          return x;
        }
      };
      const k = dec(i < 0 ? part : part.slice(0, i));
      if (/^[A-Za-z_][\w.-]{0,39}$/.test(k)) out.set(k, i < 0 ? "" : dec(part.slice(i + 1)));
    }
  };
  put(u.search.replace(/^\?/, ""));
  const h = u.hash.replace(/^#/, "");
  put(h.includes("?") ? h.slice(h.indexOf("?") + 1) : h.includes("=") ? h : "");
  return out;
}

/** The page path plus the hash route (not the parameters): where in the app the address points. */
function routeOf(url: string): string {
  try {
    const u = new URL(url);
    const h = u.hash.replace(/^#/, "");
    const route = h.startsWith("/") || h.startsWith("!") ? h.split("?")[0]! : "";
    return u.pathname + (route ? `#${route}` : "");
  } catch {
    return "";
  }
}

/** The first record of a read's answer: its first list of objects, else the answer itself. A list of plain words is passed over. */
function firstRecord(data: unknown, depth = 0): Record<string, unknown> | undefined {
  if (Array.isArray(data)) {
    const x = data.find((e) => e && typeof e === "object" && !Array.isArray(e));
    return x as Record<string, unknown> | undefined;
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (depth < 2) {
      for (const v of Object.values(rec)) {
        const first = Array.isArray(v) ? firstRecord(v, depth + 1) : undefined;
        if (first) return first;
      }
    }
    return Object.keys(rec).length > 0 ? rec : undefined;
  }
  return undefined;
}

/** The field names of a read's answer (names only, never values), at most 12. */
export function dataFields(data: unknown): string[] {
  const rec = firstRecord(data);
  return rec ? Object.keys(rec).filter((k) => !/pass|token|secret|auth|key/i.test(k)).slice(0, 12) : [];
}

/** The check in plain words, for the skill file and the closing message. */
export function checkWords(c: DoneCheck): string {
  switch (c.kind) {
    case "address":
      return c.key === "" ? `the page address points to ${c.value ?? "it"}` : c.value !== undefined ? `the page address has ${c.key}=${c.value}` : `the page address has ${c.key}`;
    case "text":
      return `"${c.text}" shows on the page`;
    case "switch":
      return `${c.name} shows as ${c.state}`;
    case "data":
      return `"${c.op}" answers with data that has ${c.fields.join(", ")}`;
  }
}

/** Does the page (or the data a read gave) show the done-check? `seen` says in plain words what was found when it is not. */
export function evaluateCheck(c: DoneCheck, view: CheckView, data?: unknown): { ok: boolean; seen: string } {
  switch (c.kind) {
    case "address": {
      if (c.key === "") {
        const want = c.value ?? "";
        const at = routeOf(view.url);
        let full = "";
        try {
          const u = new URL(view.url);
          full = u.pathname + u.hash;
        } catch {
          // an address that cannot be read shows nothing
        }
        return { ok: want !== "" && (at === want || at.includes(want) || full.includes(want)), seen: `the address is ${at || view.url}` };
      }
      const p = addrParams(view.url);
      const key = [...p.keys()].find((k) => k.toLowerCase() === c.key.toLowerCase());
      const ok = key !== undefined && (c.value === undefined || p.get(key) === c.value);
      return { ok, seen: key === undefined ? `the address has no ${c.key}` : `the address has ${c.key}=${p.get(key)}` };
    }
    case "text": {
      const want = norm(c.text);
      const ok = norm(view.title ?? "").includes(want) || view.refs.some((r) => norm(r.name).includes(want));
      return { ok, seen: ok ? c.text : `no "${c.text}" on the page` };
    }
    case "switch": {
      const want = c.state === "on";
      for (const r of view.refs) {
        if (norm(r.name) === norm(c.name)) {
          const s = stateOf(r);
          if (s !== undefined) return { ok: s === want, seen: `${c.name} is ${s ? "on" : "off"}` };
        }
        const l = switchLabels(r.name);
        if (l && norm(r.name.replace(/[\s:\-\u2013\u2014]+(on|off)$/i, "")) === norm(c.name)) return { ok: l.start === c.state, seen: `${c.name} is ${l.start}` };
      }
      return { ok: false, seen: `no ${c.name} switch on the page` };
    }
    case "data": {
      const rec = firstRecord(data);
      if (!rec) return { ok: false, seen: "no data came back" };
      const have = Object.keys(rec);
      const missing = c.fields.filter((f) => !have.includes(f));
      return { ok: missing.length === 0, seen: missing.length === 0 ? "data came back" : `the data had no ${missing.join(", ")}` };
    }
  }
}

/** The check a press shows: an address change (not a drifting key) > a switch that flipped > a label or text that appeared. null = nothing the page can confirm. */
export function deriveCheck(before: CheckView, after: CheckView, f: Pick<Feature, "name" | "role">, hintKey?: string, item?: string): DoneCheck | null {
  const a = addrParams(before.url);
  const b = addrParams(after.url);
  const changed = [...b.keys()].filter((k) => a.get(k) !== b.get(k) && !isDriftingKey(k));
  const pick = hintKey !== undefined ? changed.find((k) => k.toLowerCase() === hintKey.toLowerCase()) : undefined;
  const key = pick ?? changed[0];
  // R119: a value that is the picked item's own (its name or id) is not kept: the check must hold for any item
  if (key !== undefined) return item !== undefined && norm(b.get(key)!).includes(norm(item)) ? { kind: "address", key } : { kind: "address", key, value: b.get(key)! };
  const ra = routeOf(before.url);
  const rb = routeOf(after.url);
  if (ra !== rb && rb !== "") return { kind: "address", key: "", value: rb };
  // D108: a control whose name carries its state ("Layer: OFF" -> "Layer: ON") has changed when that state flips
  const base0 = switchBase(f.name);
  if (base0 !== null) {
    const start = switchLabels(f.name)!.start;
    const flipped = after.refs.find((r) => {
      const b = switchBase(r.name);
      return b !== null && norm(b) === norm(base0) && switchLabels(r.name)!.start !== start;
    });
    if (flipped) return { kind: "switch", name: base0, state: switchLabels(flipped.name)!.start };
  }
  const was = before.refs.find((r) => norm(r.name) === norm(f.name));
  const now = after.refs.find((r) => norm(r.name) === norm(f.name));
  const s0 = stateOf(was);
  const s1 = stateOf(now);
  if (s0 !== undefined && s1 !== undefined && s0 !== s1) return { kind: "switch", name: f.name.trim(), state: s1 ? "on" : "off" };
  const old = new Set(before.refs.map((r) => norm(r.name)));
  const fresh = after.refs.filter((r) => {
    const n = r.name.replace(/\s+/g, " ").trim();
    return n.length >= 2 && n.length <= 60 && !old.has(norm(n)) && norm(n) !== norm(f.name) && !sameControl(n, f.name) && !(r as { sensitive?: boolean }).sensitive && !(item !== undefined && norm(n).includes(norm(item)));
  });
  const best = fresh.find((r) => r.role === "heading") ?? fresh[0];
  return best ? { kind: "text", text: best.name.replace(/\s+/g, " ").trim() } : null;
}

const checkKey = (c: DoneCheck | undefined): string | undefined => {
  if (!c) return undefined;
  switch (c.kind) {
    case "address":
      return `address|${c.key.toLowerCase()}|${c.value ?? ""}`;
    case "text":
      return `text|${norm(c.text)}`;
    case "switch":
      return `switch|${norm(c.name)}|${c.state}`;
    case "data":
      return `data|${objectiveKey(c.op)}|${[...c.fields].sort().join(",")}`;
  }
};

/** Is this the same objective as a saved skill's (the caller has already limited it to the same app)? Same words, or the same done-check. */
export function sameObjective(a: { objective?: string; check?: DoneCheck }, b: { objective?: string; check?: DoneCheck }): boolean {
  if (a.objective && b.objective && objectiveKey(a.objective) === objectiveKey(b.objective) && objectiveKey(a.objective) !== "") return true;
  const ka = checkKey(a.check);
  return ka !== undefined && ka === checkKey(b.check);
}

// ---- objectives from the seed list ------------------------------------------------------------------------------------------------

const lower1 = (s: string): string => (s === "" ? s : s.charAt(0).toLowerCase() + s.slice(1));
const has = (i: SeedItem, ...src: string[]): boolean => i.evidence.some((e) => src.includes(e.source));
const addressKeyOf = (i: SeedItem): string | undefined => {
  const e = i.evidence.find((x) => x.source === "address");
  return e ? /^([^\s(]+)/.exec(e.text)?.[1] : undefined;
};

/** The objective of a seed item in plain words, or null when it is not an ability on its own (a remembered setting). */
export function seedObjectiveName(item: SeedItem): { name: string } | { skip: string } {
  if (item.evidence.every((e) => e.source === "storage")) return { skip: "it is a setting the page remembers, not an ability on its own" };
  const key = addressKeyOf(item);
  if (key !== undefined && item.evidence[0]?.source === "address") return { name: `Change the ${lower1(wordsOf(key).join(" "))} setting` };
  const n = item.name.replace(/\s+/g, " ").trim();
  if (wordsOf(n).filter((w) => !ARTICLES.has(w)).length === 1 && has(item, "route", "api")) return { name: `Show ${lower1(n)}` };
  return { name: n };
}

const GENERIC = new Set(["setting", "address", "remembered", "change", "show", "use", "get", "set", "list"]);

/** How many meaningful words the seed item and a visible feature share. */
function overlap(item: SeedItem, f: Feature): number {
  const key = addressKeyOf(item);
  const mine = new Set([...keyWords(key !== undefined && item.evidence[0]?.source === "address" ? key : item.name)].filter((w) => !GENERIC.has(w)));
  return keyWords(f.name).filter((w) => mine.has(w)).length;
}

// ---- the run -----------------------------------------------------------------------------------------------------------------------

/** D108j: what the owner is told when the saved settings could not be put back. */
export const SAVED_STATE_NOT_PUT_BACK: SweepSkip = { name: "the app's saved settings", why: "I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app" };

/** What an objective run needs of the app: the sweep's look / act, a save that takes the goal, and (optionally) a read-only tool call and a way to drop steps. */
export interface ObjectiveSurface extends Omit<SweepSurface, "save"> {
  /** Saves the steps recorded since the last skill under this name and goal. `updated` = it replaced the skill of the same objective instead of adding one. */
  save(name: string, goal?: ObjectiveGoal): Promise<string | { name: string; updated: boolean }>;
  /** Forgets the steps recorded since the last skill (a press that led nowhere must not leak into the next skill). */
  drop?(): Promise<void>;
  /**
   * R116: tries the app's own tool the seed item names. A READ tool is called once (read-only, same site, no sign-in); a CHANGE tool is never called,
   * it only comes back as a way to save (a run asks the owner first). `why` says in plain words why there is no way. Undefined: this session has no
   * way to reach the app's tools.
   */
  tool?(item: SeedItem): Promise<{ way?: ToolWay; data?: unknown; why?: string } | undefined>;
  /** A read-only call of the tool or API the seed item names; undefined when this session cannot make one. Never called for an item that changes data. */
  read?(item: SeedItem): Promise<{ data?: unknown } | undefined>;
  /** R118: receives address vocabulary entries learned when pressing a control changed the address. */
  onVocab?(entries: AddressVocabEntry[]): void;
  /** D108j: the site's saved state, copied before anything is pressed and put back when the pass ends. Absent: this session cannot reach it. */
  savedState?: SiteStateKeeper;
}

/** D108: a skill the app already has, and how its test run went. A feature or ability a WORKING skill covers is skipped. */
export interface KnownSkill {
  /** The spoken name of the skill. */
  name: string;
  /** Its objective in plain words (an exploring skill has one). */
  objective?: string;
  status: "working" | "not_working" | "untested";
  /** The names of the controls its steps press (the last press is what it is for). */
  controls?: string[];
}

export type ExploreTryWay = "tool" | "read" | "address" | "click";

export interface ExploreTry {
  item: string;
  way?: ExploreTryWay;
  outcome: ItemTrail["outcome"];
  presses: number;
  ms: number;
}

export interface ObjectiveOptions {
  seed?: SeedList | undefined;
  features: FeatureList;
  surface: ObjectiveSurface;
  limitMs: number;
  now: () => number;
  /** D108: the skills the app already has with their test status (the pass works first on what has no working skill). */
  known?: readonly KnownSkill[];
  /** D108: waits this long (ms); default a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** D108: the pause between the two looks that say the page is ready (default 1000 ms; 0 in tests). */
  readyGapMs?: number;
  /** D108: the longest wait for a page to be ready after a fresh load (default 15000 ms). */
  readyMaxMs?: number;
  /** D110a: what the app's exploring skill says to do with each item (order, ways left to try, items to leave alone). Absent: every item, every way. */
  plan?: ExplorePlan;
  /** X5: called once per exploring try (no page text, no typed value, no URL path or query). */
  onTry?: (t: ExploreTry) => void;
}

export interface ObjectiveResult extends SweepResult {
  /** Objectives whose saved skill was updated instead of a new one added. */
  updated: string[];
  /** R116: the objectives saved with the app's own tool as their first way (new or updated), each with how it runs, in plain words. */
  viaTool: Array<{ name: string; words: string }>;
  /** D108: what was left alone because a working skill already covers it (the feature, and the skill's name). */
  alreadyCovered: Array<{ name: string; skill: string }>;
  /** D108e: presses that change the whole app (language, layout, theme, units, panel size): tried once per kind, and whether each was put back. */
  appWide: Array<{ kind: AppWideKind; name: string; restored: boolean }>;
  /** D108e: the presses that could not be put back (the app may still be changed). Exploring stops at the first. */
  appChanged: string[];
  /** D108e: names the start view showed at the start that it does not show at the end. */
  startViewMissing: string[];
  /** D108g: how many features were really pressed (a press that was made, saved or not), and how many were still waiting when the time ran out. */
  tried: number;
  untried: number;
  /** D110a: per item what this run did (the way used, the outcome, presses spent): what the exploring journal records. */
  trail: ItemTrail[];
  /**
   * v1.1.2 X4: the items (with the exploring skill's plan) that a saved WORKING skill covers: nothing was pressed for them; the wiring runs each
   * skill's own saved test after the pass (mergeRechecks puts the results in the trail). They are also in alreadyCovered, as before.
   */
  rechecks: Array<{ name: string; kind: "ability" | "feature"; skill: string }>;
}

const key1 = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
/** D108e: why a press of a whole-app control was not kept as a skill: repeats the first of its kind, no way back known, the choice in use, tried and put back, or could not be put back. */
type AppWideSkip = { kind: AppWideKind; how: "repeat" | "noway" | "current" | "tried" | "failed" | "other"; first?: string };
const findOn = (view: ExploreView, f: Feature): boolean => view.refs.some((r) => sameControl(r.name, f.name) && (r.role === "link") === (f.role === "link"));
/** D108: the control as the page names it now (a switch that carries its state in its name may be in the other state than when it was first seen). */
const controlOn = (view: ExploreView, f: Feature): ExploreView["refs"][number] | undefined => view.refs.find((r) => sameControl(r.name, f.name) && (r.role === "link") === (f.role === "link"));
/** D108g: how many controls of one panel are tried before the next panel gets its turn. */
const PANEL_TURN = 6;
const realSleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** What a look shows of the controls Kheira can see, so two looks can be told apart (names, roles and states; never the picture). */
const lookSignature = (v: ExploreView): string =>
  v.refs
    .map((r) => `${r.role}|${key1(r.name)}|${stateOf(r) ?? ""}`)
    .sort()
    .join("\n");

/** Like lookSignature, with every number read as the same: a live count or clock in a button's name is not the page still opening. */
const calmSignature = (v: ExploreView): string => lookSignature(v).replace(/\d+/g, "#");

/**
 * D108g: the short wait after a press made inside a page that is already loaded: two looks `readyGapMs` apart (1 s) that show the same controls
 * (live numbers aside), at most 3 s. A fresh load still uses pageReady.
 */
function pageCalm(o: Pick<ObjectiveOptions, "surface" | "sleep" | "readyGapMs">): () => Promise<ExploreView> {
  const gap = Math.max(0, o.readyGapMs ?? 1000);
  const sleep = o.sleep ?? realSleep;
  return async () => {
    let prev = await o.surface.look();
    for (let i = 0; i < (gap > 0 ? Math.ceil(3_000 / gap) : 20); i++) {
      if (gap > 0) await sleep(gap);
      const cur = await o.surface.look();
      if (calmSignature(cur) === calmSignature(prev)) return cur;
      prev = cur;
    }
    return prev;
  };
}

/**
 * D108: looks at the page until it is ready: the controls Kheira can see (names, roles, states) are the same in two looks at least `readyGapMs`
 * apart (1 s), at most `readyMaxMs` (15 s) in all. A page that keeps changing (a live clock, a map that never settles) is waited on once for the
 * full time; later waits on it are short (3 s), so a busy page does not make every press cost 15 s. Gives the last look it took.
 */
export function pageReady(o: Pick<ObjectiveOptions, "surface" | "now" | "sleep" | "readyGapMs" | "readyMaxMs">): () => Promise<ExploreView> {
  const s = o.surface;
  const gap = Math.max(0, o.readyGapMs ?? 1000);
  const sleep = o.sleep ?? realSleep;
  let maxMs = o.readyMaxMs ?? 15_000;
  return async () => {
    const t0 = gap > 0 ? o.now() : 0; // with no pause (tests) the clock is not read, so a fake clock that counts its calls is not moved
    let prev = await s.look();
    let prevSig = lookSignature(prev);
    const looks = gap > 0 ? Math.ceil(maxMs / gap) : 20;
    for (let i = 0; i < looks; i++) {
      if (gap > 0) await sleep(gap);
      const cur = await s.look();
      const sig = lookSignature(cur);
      // a page that shows no control yet (a map still loading) is not ready, however long it stays blank
      if (sig === prevSig && cur.refs.some((r) => FEATURE_ROLES.has(r.role))) return cur;
      prev = cur;
      prevSig = sig;
      if (gap > 0 && o.now() - t0 >= maxMs) break;
    }
    maxMs = Math.min(maxMs, 3_000);
    return prev;
  };
}

/** Works down the seed list, then the visible features: one objective, one done-check, one skill each. Never throws: a failed objective is skipped with its reason. */
export async function exploreObjectives(o: ObjectiveOptions): Promise<ObjectiveResult> {
  const s = o.surface;
  const t0 = o.now();
  const saved: string[] = [];
  const updated: string[] = [];
  const viaTool: Array<{ name: string; words: string }> = [];
  const skipped: SweepSkip[] = [];
  const coverage: SeedCoverageItem[] = [];
  const cardSavedStart = (): number => saved.length + updated.length;
  const recordMiss = (item: SeedItem, skillName: string | undefined, rawWhy: string, forceNotReached?: string): void => {
    const nr = forceNotReached ?? classifyNotReached(rawWhy);
    if (nr) {
      pushCov({ name: item.name, ...(skillName ? { skillName } : {}), kind: item.kind, status: "not_reached", notReached: nr, why: rawWhy });
    } else {
      pushCov({ name: item.name, ...(skillName ? { skillName } : {}), kind: item.kind, status: "failed", why: rawWhy });
    }
  };
  // D110a: what the exploring skill's plan says; the way last tried and the presses spent on the item in hand
  const plan = o.plan;
  // R152: the journal's "covered" is checked against the skills saved NOW; a plan built without them gets the ones this pass was given
  if (plan && o.known && !plan.ctx.known) plan.ctx.known = new Map(o.known.map((k) => [itemKey(k.name), k.status]));
  const cur: { p0: number; way?: Way; earlier: Array<{ way: Way; why: string }>; available: Way[]; text?: string; control?: string } = { p0: 0, earlier: [], available: [] };
  const covOutcome = (c: SeedCoverageItem): ItemTrail["outcome"] =>
    c.status === "covered"
      ? "covered"
      : c.status === "failed"
        ? "failed"
        : c.skipped === "left_alone" || c.notReached === "refused by the guard" || c.why === "not a control: a page address setting"
          ? "left_alone"
          : "not_reached";
  const tryWay = (w: Way | undefined): ExploreTryWay | undefined =>
    w === "tool" || w === "read" || w === "address" || w === "click" ? w : undefined;
  const emitTry = (t: ExploreTry): void => {
    try {
      o.onTry?.(t);
    } catch {
      // best effort
    }
  };
  let itemT0 = o.onTry ? o.now() : 0;
  const pushCov = (c: SeedCoverageItem): void => {
    const presses = Math.max(0, tried - cur.p0);
    coverage.push({ ...c, ...(cur.way ? { way: cur.way } : {}), presses, ...(cur.earlier.length ? { earlier: [...cur.earlier] } : {}), available: [...cur.available], ...(cur.text !== undefined ? { text: cur.text } : {}), ...(cur.control ? { control: cur.control } : {}) });
    if (!c.skipped && o.onTry) {
      const way = tryWay(cur.way);
      emitTry({ item: c.name, ...(way ? { way } : {}), outcome: covOutcome(c), presses, ms: Math.max(0, o.now() - itemT0) });
    }
  };
  const featureTrail: ItemTrail[] = [];
  let timeUp = false;
  // D108e: a press that changed the whole app and could not be put back ends exploring (what comes next would look for names that are gone)
  let stopped = false;
  // D108g: presses really made (counted when the click is sent), so a score can say how many features were tried
  let tried = 0;
  const over = (): boolean => {
    if (stopped) return true;
    if (o.now() - t0 >= o.limitMs) timeUp = true;
    return timeUp;
  };
  // D108j: before the first press (a session that already took its copy keeps that one)
  await s.savedState?.keep();
  // D108e: the names the start view shows now, to be checked again at the end
  const startPage = o.features.pending().find((f) => (f.path ?? []).length === 0)?.url;
  const startNames = startPage === undefined ? [] : o.features.pending().filter((f) => (f.path ?? []).length === 0 && f.url === startPage);
  const appWide: Array<{ kind: AppWideKind; name: string; restored: boolean }> = [];
  const appChanged: string[] = [];
  const appWideFirst = new Map<AppWideKind, string>();
  const keep = (r: string | { name: string; updated: boolean }): void => {
    if (typeof r === "string") saved.push(r);
    else (r.updated ? updated : saved).push(r.name);
  };
  const save = async (name: string, goal: ObjectiveGoal): Promise<{ skip: string } | undefined> => {
    try {
      keep(await s.save(name, goal));
      return undefined;
    } catch (e) {
      const why = (e as Error)?.message?.trim() ?? "";
      await s.drop?.().catch(() => undefined);
      return { skip: /nothing (new )?(was )?recorded|nothing new/i.test(why) || why === "" ? "pressing it changed nothing I could record" : why };
    }
  };

  // D108: waiting for a page to be ready and replaying the presses that reveal a control (shared with the item-card pass)
  const ready = pageReady(o);
  const calm = pageCalm(o);
  const alreadyCovered: Array<{ name: string; skill: string }> = [];
  // v1.1.2 X4: what a working skill covers is re-checked after the pass (only with the exploring skill's plan: it records the re-checks)
  const rechecks: ObjectiveResult["rechecks"] = [];
  const working = (objective: string, f?: Feature, seedCovered?: string): string | undefined => {
    const k = (o.known ?? []).filter((x) => x.status === "working");
    const hit = k.find((x) => {
      if (objectiveKey(objective) !== "" && ((x.objective && objectiveKey(x.objective) === objectiveKey(objective)) || objectiveKey(x.name) === objectiveKey(objective))) return true;
      if (seedCovered && objectiveKey(x.name) === objectiveKey(seedCovered)) return true;
      // only a skill the exploring pass saved for one objective (it has one) is named by the control it presses last
      const last = x.controls?.[x.controls.length - 1];
      return f !== undefined && x.objective !== undefined && last !== undefined && sameControl(last, f.name);
    });
    return hit?.name;
  };

  // D108g: an app may write its state (layers, open panels, the view) into the address as it is used. A feature on the same document as the
  // start view is loaded, and its skill test-run, from the start view's own address; a "#/page" route is a page of its own and is kept.
  const documentOf = (u: string): string => u.split("#")[0]!.split("?")[0]!;
  const home = (url: string): string => (startPage !== undefined && documentOf(url) === documentOf(startPage) && !/#[/!]/.test(url) ? startPage : url);
  // D108g: no full reload before each press. After a press what it opened is closed again and the start view is checked (settle); the app is
  // loaded again only when that check fails. `atStartOn` is the page address the app is known to be back on its start view on.
  let atStartOn: string | undefined;
  const sameAddress = (a: string, b: string): boolean => a.split("#")[0] === b.split("#")[0];
  // The start view is what the LAST fresh load of the page showed, not what the very first look showed: a welcome popup that is gone for good
  // once closed would otherwise make every later check fail, and every press load the app again.
  const startViews = new Map<string, ExploreView>();
  const startControls = (url: string): ExploreView["refs"] => (startViews.get(url.split("#")[0]!)?.refs ?? []).filter((r) => FEATURE_ROLES.has(r.role) && !/\d{2,}/.test(r.name));
  /** The control is on the page in the state it had at the start (a switch that carries its state in its name included). */
  const showsAsAtStart = (view: ExploreView, was: ExploreView["refs"][number]): boolean => {
    const want = switchBase(was.name) !== null ? switchLabels(was.name)?.start : undefined;
    return view.refs.some((r) => sameControl(r.name, was.name) && r.role === was.role && stateOf(r) === stateOf(was) && (want === undefined || switchLabels(r.name)?.start === want));
  };
  /** Is this look the page's start view again: the start controls are there in their start state, and nothing a press opened is still on it? */
  const atStart = (view: ExploreView, url: string, opened: ReadonlySet<string>): boolean => {
    if (!sameAddress(view.url, url)) return false;
    const start = startControls(url);
    if (start.length === 0 || !start.every((x) => showsAsAtStart(view, x))) return false;
    if (view.refs.some((r) => opened.has(key1(r.name)))) return false;
    // what an earlier press revealed (it has a path) is not on the start view, unless a fresh load shows it too
    return !o.features.all().some((x) => (x.path ?? []).length > 0 && sameAddress(x.url, url) && !start.some((y) => sameControl(y.name, x.name)) && findOn(view, x));
  };
  /** The names a press made appear (its own control's new state and live numbers left out). */
  const openedBy = (before: ExploreView, now: ExploreView, own: string): string[] => {
    const old = new Set(before.refs.map((r) => key1(r.name)));
    return now.refs.filter((r) => !old.has(key1(r.name)) && !/\d{2,}/.test(r.name) && !sameControl(r.name, own)).map((r) => key1(r.name));
  };
  const CLOSER = /\b(?:close|collapse|hide|dismiss|minimi[sz]e|cancel|done|back)\b|^[x\u00d7\u2715\u2716]$/i;
  /**
   * D108g: after a press, puts the app back on its start view without loading it again: Escape, the app's own close or collapse button (one the
   * press itself brought up), the same toggle again (a switch, the control that opened it, the panel it was in). Each step is followed by a look at
   * the start view; the first that brings it back ends it. Leaves `atStartOn` unset when none does, so the next feature loads the app fresh.
   */
  /**
   * D108g: presses a name-state switch back to the state it had (`own` is its name before the press). A layer that is still starting shows
   * neither ON nor OFF ("Rail: ENABLING"): up to 8 more looks, then one press whatever it says.
   */
  const switchBack = async (own: string, first: ExploreView): Promise<ExploreView> => {
    const base = `${key1(switchBase(own)!)}:`;
    const was = switchLabels(own)!.start;
    const gap = Math.max(0, o.readyGapMs ?? 1000);
    let v = first;
    let presses = 0;
    for (let i = 0; i < 10 && presses < 2; i++) {
      const r = v.refs.find((x) => key1(x.name).startsWith(base));
      if (!r) break;
      const now = switchLabels(r.name)?.start;
      if (now === was) break;
      if (now !== undefined || i >= 8) {
        presses++;
        if ((await s.act({ kind: "click", text: r.name }).catch(() => ({ ok: false }))).ok !== true) break;
        v = await calm();
      } else {
        if (gap > 0) await (o.sleep ?? realSleep)(gap);
        v = await s.look();
      }
    }
    return v;
  };

  const settle = async (f: Feature, before: ExploreView, after: ExploreView | undefined, own: string): Promise<void> => {
    atStartOn = undefined;
    try {
      const opened = new Set(openedBy(before, after ?? before, own));
      let v = await calm();
      for (const n of openedBy(before, v, own)) opened.add(n);
      if (atStart(v, f.url, opened)) {
        atStartOn = f.url;
        return;
      }
      const attempt = async (act: () => Promise<boolean>): Promise<boolean> => {
        if (!(await act())) return false;
        v = await calm().catch(() => v);
        return atStart(v, f.url, opened);
      };
      const clickNamed = async (name: string): Promise<boolean> => (await s.act({ kind: "click", text: name }).catch(() => ({ ok: false }))).ok === true;
      const pressEscape = (): Promise<boolean> => attempt(async () => (await s.act({ kind: "key", key: "Escape" }).catch(() => ({ ok: false }))).ok === true);
      // a second Escape when the first one closed only the top thing (a dialog over an open panel)
      const escape = async (): Promise<boolean> => {
        const was = calmSignature(v);
        return (await pressEscape()) || (calmSignature(v) !== was && (await pressEscape()));
      };
      const closer = async (): Promise<boolean> => {
        const r = v.refs.find((x) => x.role === "button" && opened.has(key1(x.name)) && CLOSER.test(x.name));
        return r !== undefined && attempt(() => clickNamed(r.name));
      };
      // a plain button that brought up on/off switches is a panel's toggle (an app may remember the panel open, even after a load)
      const panelButton = [...opened].some((n) => switchBase(n) !== null);
      const toggle = async (): Promise<boolean> => {
        // a name-state switch was put back above: pressing it again would turn it on
        const names = [...(switchBase(own) !== null ? [] : [own]), ...[...(f.path ?? [])].reverse()];
        for (const n of names) {
          const r = v.refs.find((x) => sameControl(x.name, n));
              if (r !== undefined && (n !== own || switchBase(own) !== null || stateOf(r) !== undefined || panelButton) && (await attempt(() => clickNamed(r.name)))) return true;
        }
        return false;
      };
      // D108g: a layer left on stays on after a load too (the app remembers it) and slows every later look: switch it back before closing
      if (switchBase(own) !== null) v = await switchBack(own, v);
      if (switchBase(own) !== null && atStart(v, f.url, opened)) {
        atStartOn = f.url;
        return;
      }
      const order = f.role === "switch" || f.role === "checkbox" ? [toggle, escape, closer] : [escape, closer, toggle];
      for (const step of order) {
        if (await step()) {
          atStartOn = f.url;
          return;
        }
      }
    } catch {
      // a look that fails says nothing: the next feature loads the app fresh
    }
  };

  /**
   * Every objective starts on the start view of the page its control was first seen on, with the presses that revealed it replayed (D108). The
   * app is loaded fresh when it is not known to be back on that view (the first time, or after a press that could not be closed again). The
   * panel path is pressed only when the control is not on screen: pressing the opener of a panel that is already open would close it.
   */
  // D108g: how many controls in a row each panel path did not show after it was opened
  const misses = new Map<string, number>();
  const pathOf = (f: Feature): string => (f.path ?? []).join("\n");
  // D108g: panel paths that did not open on a freshly loaded app: the other controls behind them are not worth another load each
  const deadPaths = new Map<string, string>();
  const fresh = async (f: Feature): Promise<{ view: ExploreView } | { skip: string }> => {
    const path = f.path ?? [];
    const pathKey = `${f.url}\n${path.join("\n")}`;
    const dead = deadPaths.get(pathKey);
    if (dead !== undefined) return { skip: dead };
    const reach = async (reload: boolean): Promise<{ view: ExploreView } | { skip: string; retry: boolean }> => {
      // an earlier press may have left a panel open, and the test run starts fresh too; what led here is dropped so this skill's steps and
      // start address begin on that page
      o.features.loaded();
      let view: ExploreView | undefined;
      if (!reload && atStartOn !== undefined && sameAddress(atStartOn, f.url)) {
        view = await s.look().catch(() => undefined);
        if (view && !atStart(view, f.url, new Set())) view = undefined;
      }
      const reused = view !== undefined;
      let shut: ExploreView | undefined; // the start view before the panel path was pressed
      atStartOn = undefined;
      if (!view) {
        await s.act({ kind: "navigate", url: f.url }).catch(() => undefined);
        await s.drop?.().catch(() => undefined);
        view = await ready();
        startViews.set(f.url.split("#")[0]!, view);
      } else await s.drop?.().catch(() => undefined);
      if (!findOn(view, f)) {
        shut = view;
        for (const step of path) {
          if (!view.refs.some((r) => key1(r.name) === key1(step))) view = await calm();
          const opened = await s.act({ kind: "click", text: step });
          if (!opened.ok) {
            const skip = `I could not open ${step} again to reach it${opened.summary?.trim() ? ` (${opened.summary.trim()})` : ""}`;
            if (!reused) deadPaths.set(pathKey, skip);
            return { skip, retry: reused };
          }
          o.features.pressed(step, view.url);
          view = await calm();
        }
      }
      if (!findOn(view, f)) {
        if (path.length === 0 && atStart(view, f.url, new Set())) atStartOn = f.url; // nothing was pressed
        else if (shut) await settle(f, shut, view, ""); // close the panel again, so the next feature needs no load
        if (path.length > 0) misses.set(pathOf(f), (misses.get(pathOf(f)) ?? 0) + 1);
        // the panel opened and it is not in it: another load would open the same panel. With no path, one load unless the last one lacked it too.
        const shownAtLoad = findOn(startViews.get(f.url.split("#")[0]!) ?? { ...view, refs: [] }, f);
        return { skip: path.length > 0 ? `I could not find it again on the page after opening ${path.join(" and then ")}` : "I could not find it again on the page", retry: reused && path.length === 0 && shownAtLoad };
      }
      if (path.length > 0) misses.delete(pathOf(f));
      return { view };
    };
    let r = await reach(false);
    // the page was not what the start view check said: load it fresh once before giving up on the feature
    if ("skip" in r && r.retry) r = await reach(true);
    return "skip" in r ? { skip: r.skip } : { view: r.view };
  };

  /**
   * D108e: a control that changes how the whole app looks or reads is tried ONCE per kind, and put back at once: the choice the page shows as
   * in use is pressed again (or the switch is pressed a second time). A control that cannot be put back is not pressed. No skill is kept: a
   * test run of it would change the whole app again. What was tried is told in the closing message.
   */
  const pressAppWide = async (found: Feature, kind: AppWideKind): Promise<{ skip: string; app: AppWideSkip }> => {
    const f: Feature = { ...found, url: home(found.url) };
    const first = appWideFirst.get(kind);
    if (first !== undefined) return { skip: `it repeats ${first}`, app: { kind, how: "repeat", first } };
    const loaded = await fresh(f);
    if ("skip" in loaded) return { ...loaded, app: { kind, how: "other" } };
    const view = loaded.view;
    const at = controlOn(view, f);
    const target = at ?? { name: f.name, role: f.role };
    const plan = planPutBack(view.refs, target, kind);
    if (plan.how === "none") return { skip: plan.skip, app: { kind, how: plan.current ? "current" : "noway" } };
    appWideFirst.set(kind, f.name);
    tried++;
    const pressed = await s.act({ kind: "click", text: target.name });
    if (!pressed.ok) {
      await s.drop?.().catch(() => undefined);
      return { skip: pressed.summary?.trim() || "it could not be pressed", app: { kind, how: "other" } };
    }
    const after = await ready().catch(() => undefined);
    let restored = false;
    try {
      if (plan.how === "original") {
        const back = await s.act({ kind: "click", text: plan.control });
        if (back.ok) {
          const look = await ready();
          const orig = look.refs.find((r) => sameControl(r.name, plan.control));
          restored = orig !== undefined && stateOf(orig) === true;
        }
      } else {
        // a switch or toggle: press it again, by the name it shows now
        const now = after?.refs.find((r) => sameControl(r.name, target.name));
        const back = await s.act({ kind: "click", text: now?.name ?? target.name });
        if (back.ok) {
          const look = await ready();
          const r = look.refs.find((x) => sameControl(x.name, target.name));
          const cur = r ? (switchBase(r.name) !== null ? switchLabels(r.name)!.start : stateOf(r)) : undefined;
          restored = cur !== undefined && cur === plan.was;
        }
      }
    } catch {
      restored = false;
    }
    // what led here is dropped: the next skill starts clean; and the next look starts the feature list's paths over
    await s.drop?.().catch(() => undefined);
    o.features.loaded();
    appWide.push({ kind, name: f.name, restored });
    if (!restored) {
      appChanged.push(f.name);
      stopped = true;
      return { skip: `I pressed it and could not put it back, so the app may still look different`, app: { kind, how: "failed" } };
    }
    return { skip: "I pressed it once to see that it works and put it back; I did not keep a skill for it, because a test run of it would change the whole app again", app: { kind, how: "tried" } };
  };

  /** Tries to reach one objective by pressing a feature; saves it when the page shows a done-check. */
  const press = async (found: Feature, name: string, hintKey?: string): Promise<{ skip: string; app?: AppWideSkip } | undefined> => {
    const f: Feature = { ...found, url: home(found.url) };
    const kind = appWideKind(f);
    if (kind !== null) return pressAppWide(f, kind);
    const loaded = await fresh(f);
    if ("skip" in loaded) return loaded;
    const view = loaded.view;
    const before = view;
    // the control as the page names it now: a switch that carries its state in its name may start in the other state than when it was first seen
    const at = controlOn(view, f) ?? { name: f.name };
    const target: Feature = { ...f, name: at.name };
    tried++;
    let pressed = await s.act({ kind: "click", text: at.name });
    if (!pressed.ok) {
      // D108g: a popup may be covering the app. Escape closes it and does nothing when the skill is run without one; then one more try.
      if ((await s.act({ kind: "key", key: "Escape" }).catch(() => ({ ok: false }))).ok) {
        await calm().catch(() => undefined);
        pressed = await s.act({ kind: "click", text: at.name });
      }
    }
    if (!pressed.ok) {
      await settle(f, view, undefined, at.name);
      return { skip: pressed.summary?.trim() || "it could not be pressed" };
    }
    // D108g: what a layer switch inside a panel brings up belongs to the panel: replaying the switch would turn its layer on for nothing
    o.features.pressed(switchBase(at.name) !== null && (f.path ?? []).length > 0 ? f.path![f.path!.length - 1]! : at.name, view.url);
    let after = await s.look().catch(() => undefined);
    // D108g: a layer switch whose name carries its state (X: OFF) may flip a moment later, once its feed has loaded (Satellites, Military Flights,
    // Transit were saved as "changed nothing" for it): look again for up to 3 s before saying that nothing changed
    if (after && switchBase(at.name) !== null && !deriveCheck(before, after, target, hintKey)) {
      const gap = Math.max(0, o.readyGapMs ?? 1000);
      for (let i = 0; i < 3; i++) {
        if (gap > 0) await (o.sleep ?? realSleep)(gap);
        const again = await s.look().catch(() => undefined);
        if (!again) break;
        after = again;
        if (deriveCheck(before, after, target, hintKey)) break;
      }
    }
    if (after) {
      o.features.add(after);
      if (s.onVocab && after.url !== before.url) {
        const entries = learnVocabFromChange(before.url, after.url, f.name || name);
        if (entries.length > 0) s.onVocab(entries);
      }
    }
    // a role-switch whose name stays the same keeps its own end state (goal.ts) and is pressed back; a control that carries its state in its
    // name keeps the state it flipped to as its done-check and is not pressed back (the check would fail)
    const isSwitch = (f.role === "switch" || f.role === "checkbox") && switchBase(f.name) === null;
    const check = after ? deriveCheck(before, after, target, hintKey) : null;
    if (isSwitch) await s.act({ kind: "click", text: f.name }).catch(() => undefined); // put it back: the skill covers on and off
    if (!isSwitch && !check) {
      await s.drop?.().catch(() => undefined);
      await settle(f, view, after, at.name);
      return { skip: "pressing it changed nothing I could confirm on the page" };
    }
    const bad = await save(name, { objective: name, start: f.url, ...(isSwitch ? {} : { check: check! }) });
    await settle(f, view, after, at.name);
    return bad;
  };

  // 1. the seed list: one objective per candidate ability
  const pending = (): Feature[] => o.features.pending();
  const seedItems = o.seed?.items ?? [];
  // D108: the abilities with no working skill come first (the last coverage report says which failed or were not reached); one a working skill
  // already covers is listed as covered by it and left alone
  const lastCoverage = new Map((o.seed?.coverage ?? []).map((c) => [c.name, c]));
  const rank = (i: SeedItem): number => {
    const c = lastCoverage.get(i.name);
    return c === undefined ? 0 : c.status === "failed" ? 1 : c.status === "not_reached" ? 2 : 3;
  };
  // D108g: what the app does comes before app chrome (language, layout, help, attribution, sign-in, share links); then D108's order; then the list's own
  const chromeRank = (i: SeedItem): number => (isChrome({ name: i.name }) ? 1 : 0);
  const ordered = seedItems.map((item, idx) => ({ item, idx })).sort((a, b) => (plan?.priorityOf(a.item.name, "ability") ?? 2) - (plan?.priorityOf(b.item.name, "ability") ?? 2) || chromeRank(a.item) - chromeRank(b.item) || rank(a.item) - rank(b.item) || a.idx - b.idx).map((x) => x.item);
  /** D110a: an item reached through the app's own command or data needs no press: the control that names it is done too (the pass over the features would press it for nothing). */
  const doneControl = (item: SeedItem): void => {
    const ctl = pending().map((f) => ({ f, n: overlap(item, f) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n)[0]?.f;
    if (ctl) o.features.markDone(ctl);
  };
  /** D110a: the ways this seed item has here (the plan picks among them). */
  const waysOf = (i: SeedItem): Way[] => [...(i.tool && s.tool ? (["tool"] as Way[]) : []), ...(i.kind === "read" && has(i, "tool", "api") && s.read ? (["read"] as Way[]) : []), ...(addressKeyOf(i) ? (["address"] as Way[]) : []), "click"];
  for (const item of ordered) {
    if (o.onTry) itemT0 = o.now();
    cur.p0 = tried;
    delete cur.way;
    delete cur.control;
    cur.earlier = [];
    cur.available = waysOf(item);
    cur.text = item.evidence.map((e) => e.text).join("|").slice(0, 200);
    const obj = seedObjectiveName(item);
    if ("skip" in obj) {
      skipped.push({ name: item.name, why: obj.skip });
      pushCov({ name: item.name, kind: item.kind, status: "not_reached", notReached: obj.skip, why: obj.skip });
      continue;
    }
    const name = obj.name;
    const last = lastCoverage.get(item.name);
    const has1 = working(name, undefined, last?.status === "covered" ? last.skillName : undefined);
    // D110a: the exploring skill's journal: an item it says is done, given up or not to be touched is left alone (no press, no call)
    const dp = plan?.decide({ name: item.name, kind: "ability", ways: cur.available, ...(cur.text ? { text: cur.text } : {}) });
    if (dp?.action === "skip") {
      const was = plan!.journal.items[dp.key];
      const ctl = pending().map((f) => ({ f, n: overlap(item, f) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n)[0]?.f;
      if (ctl) o.features.markDone(ctl);
      const base = { name: item.name, kind: item.kind, skipped: dp.skip!, why: dp.skipWhy };
      if (dp.skip === "covered") {
        alreadyCovered.push({ name: item.name, skill: was?.skill ?? "an earlier run" });
        pushCov({ ...base, ...(was?.skill ? { skillName: was.skill } : {}), status: "covered", via: "screen" });
      } else if (dp.skip === "left_alone") pushCov({ ...base, status: "not_reached", notReached: dp.skipWhy === "not a control: a page address setting" ? dp.skipWhy : "refused by the guard" });
      else pushCov({ ...base, status: "failed" });
      continue;
    }
    // v1.1.2 X4: covered by a saved skill that works: nothing is pressed now; its own test runs again after the pass (a re-check is a try)
    if (dp?.action === "recheck" || (plan && has1)) {
      const skill = dp?.action === "recheck" && dp.recheck ? dp.recheck : (has1 ?? dp?.recheck ?? "");
      alreadyCovered.push({ name: item.name, skill });
      pushCov({ name: item.name, skillName: skill, kind: item.kind, status: "covered", via: last?.via ?? "screen", skipped: "covered" });
      rechecks.push({ name: item.name, kind: "ability", skill });
      const ctl = pending().map((f) => ({ f, n: overlap(item, f) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n)[0]?.f;
      if (ctl) o.features.markDone(ctl);
      continue;
    }
    const allow = new Set<Way>(dp?.ways ?? ["tool", "read", "address", "click", "agent"]);
    if (has1) {
      alreadyCovered.push({ name: item.name, skill: has1 });
      pushCov({ name: item.name, skillName: has1, kind: item.kind, status: "covered", via: last?.via ?? "screen", skipped: "covered" });
      // the control that names it is done too, so the later pass over the visible features does not press it again
      const ctl = pending().map((f) => ({ f, n: overlap(item, f) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n)[0]?.f;
      if (ctl) o.features.markDone(ctl);
      continue;
    }
    if (over()) {
      skipped.push({ name, why: "the time was up" });
      pushCov({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "time ran out", why: "the time was up" });
      continue;
    }
    const vague = vagueTitle(name);
    if (vague) {
      skipped.push({ name, why: vague });
      pushCov({ name: item.name, skillName: name, kind: item.kind, status: "failed", why: vague });
      continue;
    }
    let toolNote = "";
    let toolWhy = "";
    try {
      // R116: the app's own tool is the first way (tool > address > clicks). A read is tried once; a change is saved untested and asks at a run.
      if (item.tool && s.tool) {
        const t = allow.has("tool") ? await s.tool(item).catch(() => undefined) : undefined;
        if (allow.has("tool")) cur.way = "tool";
        if (t?.why) toolWhy = t.why;
        if (t?.way) {
          const fields = t.data !== undefined ? dataFields(t.data) : [];
          if (item.kind === "read" && fields.length === 0) {
            // the tool answered nothing: the screen may still reach it
            toolNote = "I called its tool read-only and nothing came back, and ";
            cur.earlier.push({ way: "tool", why: "I called its tool read-only and nothing came back" });
          } else {
          const way: ToolWay = fields.length > 0 ? { ...t.way, fields } : t.way;
          await s.drop?.().catch(() => undefined);
          const bad = await save(name, { objective: name, ...(item.kind === "read" ? { check: { kind: "data", op: name, fields } as DoneCheck } : {}), tool: way });
          if (bad) {
            skipped.push({ name, why: bad.skip });
            recordMiss(item, name, bad.skip);
          } else {
            viaTool.push({ name, words: toolWords(way) });
            if (plan) doneControl(item);
            pushCov({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "tool" });
          }
          continue;
          }
        }
        // no way through the tool: a change is never pressed around the owner's approval; a read may still be reached on the screen
        if (allow.has("tool") && !t?.way) cur.earlier.push({ way: "tool", why: toolWhy || "the app's tool gave no way" });
        if (item.kind === "change") {
          // the control that names it is marked done too, so the later pass over the visible features never presses it
          const ctl = pending().map((f) => ({ f, n: overlap(item, f) })).filter((x) => x.n > 0).sort((x, y) => y.n - x.n)[0]?.f;
          if (ctl) o.features.markDone(ctl);
          const why = t?.why ? `it would change something and ${t.why}` : "it would change something, so it needs your approval";
          skipped.push({ name, why });
          recordMiss(item, name, why, classifyNotReached(t?.why ?? "") ?? "refused by the guard");
          continue;
        }
      }
      // the direct way first: a read-only tool of the app (never for an ability that changes data)
      if (item.kind === "read" && has(item, "tool", "api") && s.read && allow.has("read")) {
        cur.way = "read";
        const r = await s.read(item).catch(() => undefined);
        const fields = r ? dataFields(r.data) : [];
        if (r && fields.length === 0) {
          const why = "I called it read-only and nothing came back";
          skipped.push({ name, why });
          recordMiss(item, name, why);
          continue;
        }
        if (r) {
          const bad = await save(name, { objective: name, check: { kind: "data", op: name, fields } });
          if (bad) {
            skipped.push({ name, why: bad.skip });
            recordMiss(item, name, bad.skip);
          } else {
            if (plan) doneControl(item);
            pushCov({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "read" });
          }
          continue;
        }
        cur.earlier.push({ way: "read", why: "it gave no data" });
      }
      // then the screen: a visible control that names it (D110a: by its address key, or by pressing, as far as the plan allows)
      const hint = allow.has("address") ? addressKeyOf(item) : undefined;
      if (!allow.has("click") && hint === undefined) {
        const why = toolWhy || "every way I have for it was already tried";
        skipped.push({ name, why });
        recordMiss(item, name, why);
        continue;
      }
      cur.way = hint !== undefined ? "address" : "click";
      // D108g: never chrome from here: the pass over the visible features presses it last
      const match = pending()
        .filter((f) => !isChrome(f) && !mayRaiseBox(f.name))
        .map((f) => ({ f, n: overlap(item, f) }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.n - x.n)[0]?.f;
      if (!match) {
        const toolNr = toolWhy ? classifyNotReached(toolWhy) : undefined;
        if (toolNr) {
          skipped.push({ name, why: toolWhy });
          pushCov({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: toolNr, why: toolWhy });
        } else if (item.kind === "change") {
          const why = "it would change something, so it needs your approval, and I found no safe control on the screen for it";
          skipped.push({ name, why });
          pushCov({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "refused by the guard", why });
        } else if (addressKeyOf(item) !== undefined && item.evidence[0]?.source === "address") {
          const why = "not a control: a page address setting";
          pushCov({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: why, why });
        } else if (looksSelectionDependent(item)) {
          const why = "needs a selection: no control on the main screen, it may appear after selecting an item";
          skipped.push({ name, why });
          pushCov({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "needs a selection", why });
        } else {
          const why = `${toolNote}I found no control on the screen that reaches it${toolNote ? "" : ", and no way to ask the app for it directly"}`;
          skipped.push({ name, why });
          recordMiss(item, name, why);
        }
        continue;
      }
      o.features.markDone(match);
      cur.control = switchBase(match.name) ?? match.name;
      const bad = await press(match, name, hint);
      if (bad) {
        skipped.push({ name, why: bad.skip });
        recordMiss(item, name, bad.skip, bad.app ? "refused by the guard" : undefined);
      } else {
        pushCov({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "screen" });
      }
    } catch (e) {
      const why = (e as Error)?.message ?? String(e);
      skipped.push({ name, why });
      recordMiss(item, name, why);
    }
  }

  const isLayerSwitch = (f: Feature): boolean => switchBase(f.name) !== null || f.role === "switch" || f.role === "checkbox";
  const seedPlace = (f: Feature): number => {
    const i = seedItems.findIndex((item) => overlap(item, f) > 0);
    return i < 0 ? seedItems.length : i;
  };

  /**
   * Entries of one series behind the same panel path: numbered ones ("3. Harbour View"), or ones that start with the same word ("Jump to
   * Alpha"). Two of a series show what it does; the third and later ones wait until the other controls have been tried.
   */
  const seriesRepeats = (): Set<Feature> => {
    const count = new Map<string, number>();
    const out = new Set<Feature>();
    for (const f of o.features.all()) {
      if (isLayerSwitch(f)) continue;
      const word = /^\s*\d+\s*[.)]/.test(f.name) ? "#" : key1(f.name).split(" ")[0]!;
      const k = `${(f.path ?? []).join("\n")}\n${word}`;
      const n = (count.get(k) ?? 0) + 1;
      count.set(k, n);
      if (n > 2) out.add(f);
    }
    return out;
  };

  /** Which turn each control of a panel is in: PANEL_TURN per turn, its switches first. What the start view shows is all in the first. */
  const turns = (): Map<Feature, number> => {
    const taken = new Map<string, number>();
    const out = new Map<Feature, number>();
    const all = o.features.all();
    for (const f of [...all.filter(isLayerSwitch), ...all.filter((x) => !isLayerSwitch(x))]) {
      const key = (f.path ?? []).join("\n");
      if (key === "") continue;
      const n = taken.get(key) ?? 0;
      taken.set(key, n + 1);
      out.set(f, Math.floor(n / PANEL_TURN));
    }
    return out;
  };

  // 2. the visible features no seed item named: first the ones with no working skill; a feature a working skill covers is left alone
  // D108e: choices that repeat the first of their kind, or that could not be put back and so were not pressed, are told once per kind
  const grouped = new Map<string, { kind: AppWideKind; how: "repeat" | "noway"; first?: string; names: string[] }>();
  for (;;) {
    // D108g: what the app does first, app chrome last; the third and later entry of a series waits until the other features are done. The
    // panels take turns (a few controls each), so a panel with thirty switches does not use up the time before the other panels get any.
    // What is two panels deep waits until every first panel is done. Within a turn: layers and switches, then what is nearest the start view,
    // then the order the app's seed list names them, then found order. A panel that did not show two of its controls in a row waits too.
    const repeats = seriesRepeats();
    const turn = turns();
    const fkey = (x: Feature): string => switchBase(x.name) ?? x.name;
    const f = pending()
      .map((x, found) => ({ x, found, pri: plan?.priorityOf(fkey(x), "feature") ?? 2, tier: mayRaiseBox(x.name) ? 3 : isChrome(x) ? 2 : repeats.has(x) || (misses.get(pathOf(x)) ?? 0) >= 2 ? 1 : 0, deep: (x.path ?? []).length > 1 ? 1 : 0, turn: turn.get(x) ?? 0, still: isLayerSwitch(x) ? 0 : 1, depth: (x.path ?? []).length, seed: seedPlace(x) }))
      .sort((a, b) => a.pri - b.pri || a.tier - b.tier || a.deep - b.deep || a.turn - b.turn || a.still - b.still || a.depth - b.depth || a.seed - b.seed || a.found - b.found)[0]?.x;
    if (!f) break;
    if (over()) break;
    o.features.markDone(f);
    const name = featureSkillName(f);
    const p0 = tried;
    const featT0 = o.onTry ? o.now() : 0;
    const ft = (outcome: ItemTrail["outcome"], extra: Partial<ItemTrail> = {}): void => {
      const presses = Math.max(0, tried - p0);
      featureTrail.push({ name: fkey(f), kind: "feature", outcome, presses, available: ["click"], text: f.name, ...extra });
      if (!extra.skipped && o.onTry) {
        const way = tryWay(extra.way);
        emitTry({ item: fkey(f), ...(way ? { way } : {}), outcome, presses, ms: Math.max(0, o.now() - featT0) });
      }
    };
    // D110a: the exploring skill's journal: a feature it says is done, given up or not to be touched is left alone
    const dp = plan?.decide({ name: fkey(f), kind: "feature", ways: ["click"], text: f.name });
    if (dp?.action === "skip") {
      const was = plan!.journal.items[dp.key];
      if (dp.skip === "covered") alreadyCovered.push({ name: f.name, skill: was?.skill ?? "an earlier run" });
      ft(dp.skip === "covered" ? "covered" : dp.skip === "left_alone" ? "left_alone" : "failed", { skipped: dp.skip!, ...(was?.skill ? { skill: was.skill } : {}), ...(dp.skipWhy ? { why: dp.skipWhy } : {}) });
      continue;
    }
    if (dp?.action === "recheck" && dp.recheck) {
      alreadyCovered.push({ name: f.name, skill: dp.recheck });
      ft("covered", { skipped: "covered", skill: dp.recheck });
      rechecks.push({ name: fkey(f), kind: "feature", skill: dp.recheck });
      continue;
    }
    const has2 = working(name, f);
    if (has2) {
      alreadyCovered.push({ name: f.name, skill: has2 });
      ft("covered", { skipped: "covered", skill: has2 });
      if (plan) rechecks.push({ name: fkey(f), kind: "feature", skill: has2 });
      continue;
    }
    const vague = vagueTitle(name);
    if (vague) {
      skipped.push({ name: f.name, why: vague });
      ft("left_alone", { why: vague });
      continue;
    }
    try {
      const bad = await press(f, name);
      if (bad?.app && (bad.app.how === "repeat" || bad.app.how === "noway")) {
        const k = `${bad.app.kind}|${bad.app.how}`;
        const g = grouped.get(k) ?? { kind: bad.app.kind, how: bad.app.how, ...(bad.app.first ? { first: bad.app.first } : {}), names: [] };
        g.names.push(f.name);
        grouped.set(k, g);
        ft("left_alone", { way: "click", why: bad.skip });
      } else if (bad) {
        skipped.push({ name: f.name, why: bad.skip });
        ft(bad.app ? "left_alone" : "failed", { way: "click", why: bad.skip });
      } else ft("covered", { way: "click", skill: name });
    } catch (e) {
      const why = (e as Error)?.message ?? String(e);
      skipped.push({ name: f.name, why });
      ft("failed", { way: "click", why });
    }
  }
  const untried = pending().length;
  for (const f of pending()) {
    skipped.push({ name: f.name, why: "the time was up" });
    const name = switchBase(f.name) ?? f.name;
    featureTrail.push({ name, kind: "feature", outcome: "not_reached", why: "the time was up", presses: 0, available: ["click"], text: f.name });
    emitTry({ item: name, outcome: "not_reached", presses: 0, ms: 0 });
  }
  for (const g of grouped.values()) {
    const list = `${g.names.slice(0, 3).join(", ")}${g.names.length > 3 ? ", ..." : ""}`;
    if (g.how === "repeat") skipped.push({ name: `the other ${APP_WIDE_WORDS[g.kind].many} (${list})`, why: `they repeat ${g.first ?? "the first"}, so I did not press each one` });
    else skipped.push({ name: `the ${APP_WIDE_WORDS[g.kind].many} (${list})`, why: "they change how the whole app looks or reads and I could not tell how to put it back, so I did not press them" });
  }

  // 3. R119: past a selection: the buttons that only show on a selected item's card, reached by picking an item from the app's own lists
  const beforeCards = cardSavedStart();
  await exploreItemCards(o, ready, { over, save, skipped, onTimeUp: (n) => skipped.push({ name: n, why: "the time was up" }) });
  const cardSaved = [...saved, ...updated].slice(beforeCards);
  if (cardSaved.length > 0) {
    for (const c of coverage) {
      if (c.status === "covered") continue;
      const seedItem = seedItems.find((si) => si.name === c.name);
      if (!seedItem) continue;
      const matchedCard = cardSaved.find((cs) => overlap(seedItem, { name: cs, role: "button", ref: "", url: "" }) > 0);
      if (matchedCard) {
        c.status = "covered";
        c.skillName = matchedCard;
        c.via = "screen";
        delete c.why;
        delete c.notReached;
      }
    }
  }

  // D108j: every saved setting the presses changed (open panels, switched layers) is put back before the start view is checked
  if (s.savedState && !(await s.savedState.putBack())) skipped.push({ ...SAVED_STATE_NOT_PUT_BACK });

  // D108e: the start view must still show the names it showed at the start (a press may have changed the app for good)
  const startViewMissing: string[] = [];
  if (startNames.length > 0 && startPage !== undefined) {
    try {
      o.features.loaded();
      await s.act({ kind: "navigate", url: startPage }).catch(() => undefined);
      await s.drop?.().catch(() => undefined);
      const v = await ready();
      for (const f of startNames) if (!/\d{2,}/.test(f.name) && !findOn(v, f)) startViewMissing.push(f.name);
    } catch {
      // a look that fails says nothing about the app
    }
  }

  if (startViewMissing.length > 0) skipped.push({ name: "the app's start view", why: `at the end it no longer shows ${startViewMissing.slice(0, 5).join(", ")}${startViewMissing.length > 5 ? ", ..." : ""}: something I pressed may have changed the app (for example its language or layout); please check it` });

  const head = objectiveMessage(saved, updated);
  const tail = skipped.length === 0 ? "I went through every objective I found; nothing skipped." : `${skippedMessage(skipped, timeUp)} Ask me to explore again to cover them.`;
  const toolLine = viaTool.length === 0 ? "" : ` ${viaTool.length === 1 ? "One skill uses" : `${viaTool.length} skills use`} the app's own tools, not clicks: ${viaTool.map((v) => `${v.name} (${v.words.replace(/^uses the app's own tools? /, "")})`).join("; ")}.`;
  const coveredLine = alreadyCovered.length === 0 ? "" : ` Already covered by a working skill, so I left ${alreadyCovered.length === 1 ? "it" : "them"} alone: ${alreadyCovered.slice(0, 8).map((a) => `${a.name} (by ${a.skill})`).join("; ")}${alreadyCovered.length > 8 ? `; and ${alreadyCovered.length - 8} more` : ""}.`;
  const appLine = appWide.length === 0 ? "" : ` I tried ${appWide.length === 1 ? "one choice" : `${appWide.length} choices`} that change how the whole app looks or reads, once per kind, and ${appWide.every((a) => a.restored) ? `put ${appWide.length === 1 ? "it" : "them"} back` : "put back what I could"}: ${appWide.map((a) => `${APP_WIDE_WORDS[a.kind].choice} (${a.name})`).join("; ")}. I kept no skill for ${appWide.length === 1 ? "it" : "them"}, because a test run would change the app again.`;
  const changedLine = appChanged.length === 0 ? "" : ` I could not put ${appChanged.join(", ")} back, so the app may still look or read differently: please check it. I stopped exploring there.`;
  // D110a: what this run did, per item, for the exploring journal (seed items from their coverage rows, features as they were pressed)
  const seedTrail: ItemTrail[] = coverage.map((c): ItemTrail => ({
    name: c.name,
    kind: "ability",
    ...(c.way ? { way: c.way } : {}),
    outcome: covOutcome(c),
    ...(c.skipped ? { skipped: c.skipped } : {}),
    ...(c.skillName && c.status === "covered" ? { skill: c.skillName } : {}),
    ...(c.why ? { why: c.why } : {}),
    presses: c.presses ?? 0,
    ...(c.available ? { available: c.available } : {}),
    ...(c.text !== undefined ? { text: c.text } : {}),
    ...(c.earlier ? { earlier: c.earlier } : {}),
    ...(c.control ? { control: c.control } : {}),
  }));
  return { saved, updated, viaTool, alreadyCovered, rechecks, appWide, appChanged, startViewMissing, tried, untried, trail: [...seedTrail, ...featureTrail], skipped, timeUp, coverage: sortCoverageMostUsefulFirst(coverage, seedItems), message: `${head}${toolLine}${coveredLine}${appLine}${changedLine} ${tail}` };
}

const MAX_LISTS = 4;
const MAX_TRIES = 3;
const MAX_CARD_BUTTONS = 12;

interface ItemPassCtx {
  over: () => boolean;
  save: (name: string, goal: ObjectiveGoal) => Promise<{ skip: string } | undefined>;
  skipped: SweepSkip[];
  onTimeUp: (name: string) => void;
}

/**
 * R119 (docs 68, item 6): for each list of items the app showed (search results, "items in view"): pick an item by its name, look at the
 * card it opens, and explore the card's new buttons the way a plain feature is explored (press, find what the page shows, save one skill).
 * The skill starts on the list's page, picks the item by name and presses the button, and has an [item] blank: a run picks the item it is
 * given. A card shows the same buttons for every item, so one item's card is enough: the next item is tried only when a card shows nothing new.
 */
async function exploreItemCards(o: ObjectiveOptions, ready: () => Promise<ExploreView>, c: ItemPassCtx): Promise<void> {
  const s = o.surface;
  const origin = ((): string => {
    try {
      return new URL(o.features.itemLists()[0]?.url ?? "").origin;
    } catch {
      return "";
    }
  })();
  const open = async (url: string, item: string): Promise<{ list: ExploreView; card: ExploreView } | { skip: string }> => {
    o.features.loaded();
    await s.act({ kind: "navigate", url }).catch(() => undefined);
    await s.drop?.().catch(() => undefined);
    const list = await ready(); // D108: the page is ready (its controls stopped changing) before the item is looked for
    if (!list.refs.some((r) => key1(r.name) === key1(item))) return { skip: `I could not find ${item} on the page again` };
    const picked = await s.act({ kind: "click", text: item });
    if (!picked.ok) return { skip: picked.summary?.trim() || `${item} could not be opened` };
    return { list, card: await s.look() };
  };
  for (const list of o.features.itemLists().slice(0, MAX_LISTS)) {
    if (c.over()) {
      c.onTimeUp(`the items under "${list.heading}"`);
      continue;
    }
    let found: { item: string; card: ExploreView; buttons: ReturnType<typeof cardButtons> } | undefined;
    let why = "no item could be opened";
    for (const item of list.items.slice(0, MAX_TRIES)) {
      try {
        const r = await open(list.url, item);
        if ("skip" in r) {
          why = r.skip;
          continue;
        }
        const buttons = cardButtons(r.list, r.card, item, origin);
        if (buttons.length > 0) {
          found = { item, card: r.card, buttons };
          break;
        }
        why = `opening ${item} showed no new buttons`;
      } catch (e) {
        why = (e as Error)?.message ?? String(e);
      }
    }
    if (!found) {
      c.skipped.push({ name: `the items under "${list.heading}"`, why });
      continue;
    }
    const input: SkillInput = { name: "item", example: found.item, source: "item" };
    for (const b of found.buttons.slice(0, MAX_CARD_BUTTONS)) {
      if (c.over()) {
        c.onTimeUp(b.name);
        continue;
      }
      const name = itemSkillName(b.name);
      const vague = vagueTitle(name);
      if (vague) {
        c.skipped.push({ name: b.name, why: vague });
        continue;
      }
      try {
        const r = await open(list.url, found.item);
        if ("skip" in r) {
          c.skipped.push({ name: b.name, why: r.skip });
          continue;
        }
        const pressed = await s.act({ kind: "click", text: b.name });
        if (!pressed.ok) {
          c.skipped.push({ name: b.name, why: pressed.summary?.trim() || "it could not be pressed" });
          continue;
        }
        const after = await s.look().catch(() => undefined);
        const check = after ? deriveCheck(r.card, after, { name: b.name, role: b.role }, undefined, found.item) : null;
        if (!check) {
          await s.drop?.().catch(() => undefined);
          c.skipped.push({ name: b.name, why: "pressing it changed nothing I could confirm on the page" });
          continue;
        }
        const bad = await c.save(name, { objective: name, check, inputs: [input] });
        if (bad) c.skipped.push({ name: b.name, why: bad.skip });
      } catch (e) {
        c.skipped.push({ name: b.name, why: (e as Error)?.message ?? String(e) });
      }
    }
  }
}

function objectiveMessage(saved: readonly string[], updated: readonly string[]): string {
  if (updated.length === 0) return sweepMessage(saved, [], false).replace(/ I went through every clickable feature I found; nothing skipped\.$/, "");
  const upd = `I updated ${updated.length === 1 ? "one skill I already had" : `${updated.length} skills I already had`} (same objective, so no copy): ${updated.join(", ")}.`;
  return saved.length === 0 ? upd : `${sweepMessage(saved, [], false).replace(/ I went through every clickable feature I found; nothing skipped\.$/, "")} ${upd}`;
}
