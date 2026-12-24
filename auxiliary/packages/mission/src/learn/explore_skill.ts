// See docs/e2e-effibit01/2026-12-11/explore-causes.md section 2, fix 2. Exploring is a skill that improves itself after every run and continues where it stopped.
// a covered item whose saved skill works is
// RE-CHECKED (action "recheck": its own saved test is run again, after the not-yet-tried items) instead of skipped; each re-check is a try in the
// journal (way "recheck") and the closing line counts the tries (triesLine).
// One `explore-<app>` skill per app, in the same skills folder and the same SKILL.md format as every other skill:
//   SKILL.md               the app's exploring METHOD in plain steps (which ways to reach a feature and in what order, what to skip, how long a
//                          command may take), plus the same method as JSON (the fence below) so the next run reads it back exactly;
//   references/journal.json   per item (ability from the app's own files, or feature seen on screen): last outcome, the ways tried and when,
//                          run count;
//   references/method-ledger.json   one entry per patch of the method (before / after), so the last patch can be taken back in one step.
// Exploring READS it first (planRun / ExplorePlan.decide): not-reached items first, then failed items by a way not yet tried, then new ones;
// covered items are left alone unless their skill's test now fails; a failed item is not tried the same way again unless the app changed (build id
// or the item's text) or 7 days passed; an item that failed every way twice is "gave up" until the owner says "explore again from scratch".
// After every run a review (reviewMethod) patches the method: ways that helped go up, ways that wasted presses go down or are dropped, new skip rules
// are added, tool timeouts are learned.
//
// Taken from Hermes Agent (MIT), translated to TypeScript:
//   agent/background_review.py   the post-run review that decides what to save or patch (a trivial run is not reviewed: reviewReason in
//                                agent-runtime/src/review.ts; the digest here is the run's trail, the writes go through skill_manage patch);
//   tools/skill_manager_tool.py  skill_manage create / patch / write_file with validation (the store port is the same SkillStore);
//   tools/skill_usage.py         the .usage.json sidecar: use and patch counts, agent-created (skills/src/usage.ts recordPatch);
//   tools/skill_ledger.py        rollback_entry: the before-state is checked to exist first, and a safety entry of the CURRENT state is appended
//                                before anything changes (rollbackExplore);
//   agent/curator.py             the run report: what changed is told in plain words (the closing line).
// Nothing here names an app. Origin-relative like skill sharing: the files hold plain names and no absolute address (the origin is in the
// frontmatter only), so a copy on another machine reads the same.

import { createHash } from "node:crypto";
import { normaliseErrorText } from "../../../aux-sdk/src/fingerprint.ts";
import { exploreReviewReason } from "../../../agent-runtime/src/review.ts";
import { slug } from "./skillfile.ts";
import type { SeedList } from "./seed.ts";

export const EXPLORE_PREFIX = "explore-";
export const JOURNAL_FILE = "references/journal.json";
export const LEDGER_FILE = "references/method-ledger.json";
export const METHOD_FENCE = "```json trellis-explore-method";
/** A failed item is tried the same way again only after this long (or when the app changed). */
export const REOPEN_AFTER_MS = 7 * 86_400_000;
/** An item that failed every way it has this many times is given up. */
export const GAVE_UP_AFTER = 2;
const ATTEMPTS_KEPT = 10;
const LEDGER_KEPT = 20;
const SKIPS_KEPT = 40;
/** A command's own timeout: twice the time it took while exploring, at least the 6 s default, at most 30 s. */
export const TIMEOUT_MIN_MS = 6_000;
export const TIMEOUT_MAX_MS = 30_000;

/** "recheck" = the saved skill's own test run again (journal only: never a way of the method, never in DEFAULT_WAYS). */
export type Way = "tool" | "read" | "address" | "click" | "agent" | "recheck";
export const DEFAULT_WAYS: readonly Way[] = ["tool", "read", "address", "click", "agent"];
export type Outcome = "covered" | "failed" | "not_reached" | "left_alone";

const WAY_WORDS: Record<Way, string> = {
  tool: "the app's own command",
  read: "a read of the app's data",
  address: "the app's address keys",
  click: "pressing the control",
  agent: "the agent looking around itself",
  recheck: "a re-check of its saved skill",
};
export const wayWords = (w: Way): string => WAY_WORDS[w];

// ---- the journal ------------------------------------------------------------------------------------------------------------------

export interface Attempt {
  way: Way;
  outcome: Outcome;
  why?: string;
  at: string;
  run: number;
  /** The app's build id at the time (appBuild): a changed one re-opens the attempt. */
  build?: string;
  /** The item's text at the time: a changed one re-opens the attempt. */
  text?: string;
  presses?: number;
  /** It was saved as a skill but the skill's own test run failed: this attempt does not stop the same way being tried again. */
  test_failed?: boolean;
  /** How many identical failed attempts (same way, same why after normalising) this one stands for (absent = 1). */
  n?: number;
}

/** The why of a failed attempt as foldAttempt compares it (aux-sdk normaliseErrorText: numbers, ids, quoted values -> #). */
export const sameWhy = (why: string | undefined): string => normaliseErrorText(why ?? "");

/**
 * Adds an attempt; an identical failed attempt already kept (same way, same
 * why after normalising) is folded into it: its count n goes up and it takes the newest time, run, build and text (so the
 * "app changed" and "7 days" checks read the newest try) and moves to the end. ATTEMPTS_KEPT then holds 10 different failures.
 */
export function foldAttempt(ways: Attempt[], a: Attempt): void {
  if (a.outcome === "failed" && !a.test_failed) {
    const i = ways.findIndex((x) => x.outcome === "failed" && !x.test_failed && x.way === a.way && sameWhy(x.why) === sameWhy(a.why));
    if (i >= 0) {
      const [old] = ways.splice(i, 1);
      ways.push({ ...a, n: (old!.n ?? 1) + (a.n ?? 1) });
      return;
    }
  }
  ways.push(a);
}

/** Failed attempts of a way, counting folded ones (n). */
export const failedTimes = (ways: readonly Attempt[], w: Way): number => ways.filter((a) => a.way === w && a.outcome === "failed").reduce((k, a) => k + (a.n ?? 1), 0);

export interface JournalItem {
  name: string;
  kind: "ability" | "feature";
  last: Outcome;
  skill?: string;
  why?: string;
  runs: number;
  first_run: number;
  last_run: number;
  ways: Attempt[];
  /** The ways the last attempt had available (the "every way" of gave up). */
  avail?: Way[];
  gave_up?: boolean;
  /** Saved as a skill but never test-run (time was up): not confirmed. */
  untested?: boolean;
  text?: string;
}

export interface Journal {
  v: 1;
  app: string;
  runs: number;
  updated_at: string;
  build?: string;
  cleared_at?: string;
  items: Record<string, JournalItem>;
}

export const emptyJournal = (app: string, nowIso: string): Journal => ({ v: 1, app, runs: 0, updated_at: nowIso, items: {} });

/** The same item under every spelling: lower case, no punctuation, a trailing plural s dropped per word. */
export function itemKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w))
    .join(" ");
}

/** The journal key of an item: abilities and features of the same name are two items (a feature named "Traffic" is not the ability "Traffic"). */
export const journalKey = (kind: "ability" | "feature", name: string): string => `${kind === "feature" ? "f" : "a"}:${itemKey(name)}`;

export function parseJournal(text: string | undefined, app: string, nowIso: string): Journal {
  if (!text) return emptyJournal(app, nowIso);
  try {
    const v = JSON.parse(text) as Partial<Journal>;
    if (v && v.v === 1 && v.items && typeof v.items === "object") return { ...emptyJournal(app, nowIso), ...v, items: v.items } as Journal;
  } catch {
    // a journal that cannot be read starts again (the method is kept)
  }
  return emptyJournal(app, nowIso);
}

/** A build id of the app: a hash of the abilities its own files name (a changed list is a changed app). Undefined when nothing was read. */
export function appBuild(seed: Pick<SeedList, "items"> | undefined): string | undefined {
  if (!seed || seed.items.length === 0) return undefined;
  const names = seed.items.map((i) => `${i.name}|${i.kind}|${i.tool?.name ?? ""}`).sort();
  return createHash("sha256").update(names.join("\n")).digest("hex").slice(0, 12);
}

// ---- the method -------------------------------------------------------------------------------------------------------------------

export interface WayStat {
  way: Way;
  helped: number;
  wasted: number;
  score: number;
}
export interface SkipRule {
  /** A regular expression (case does not matter) the item's name must match. */
  match: string;
  why: string;
  since_run: number;
}
export interface Method {
  v: 1;
  /** How many runs have patched it. */
  runs: number;
  ways: WayStat[];
  dropped: Way[];
  skips: SkipRule[];
  /** Per command: the longest it may take (ms), learned from how long it took while exploring. */
  timeouts: Record<string, number>;
}

export const defaultMethod = (): Method => ({ v: 1, runs: 0, ways: DEFAULT_WAYS.map((way) => ({ way, helped: 0, wasted: 0, score: 0 })), dropped: [], skips: [], timeouts: {} });

const round1 = (n: number): number => Math.round(n * 10) / 10;
export const scoreOf = (s: Pick<WayStat, "helped" | "wasted">): number => round1(s.helped * 2 - s.wasted * 0.5);

/** The ways in the method's order, restricted to the ones this item has. */
export function waysFor(m: Method, available: readonly Way[]): Way[] {
  const order = m.ways.map((w) => w.way);
  return [...order.filter((w) => available.includes(w)), ...available.filter((w) => !order.includes(w) && !m.dropped.includes(w))];
}

// ---- the plan ---------------------------------------------------------------------------------------------------------------------

export interface PlanCtx {
  /** The app's build id now (appBuild). */
  build?: string;
  now: number;
  /** Test status of the saved skills by item key of their name (a covered item whose skill now fails is re-opened). */
  known?: ReadonlyMap<string, "working" | "not_working" | "untested">;
}

export interface ItemAsk {
  name: string;
  kind: "ability" | "feature";
  /** The ways this item has in this app (a tool, a read, an address key, a control to press). */
  ways: readonly Way[];
  text?: string;
}

export interface ItemPlan {
  key: string;
  name: string;
  /** "recheck" = covered by a saved WORKING skill: nothing is pressed now, the skill's own test is run again after the pass. */
  action: "try" | "skip" | "recheck";
  /** 0 = not reached last time, 1 = failed (another way), 2 = new (and re-checks, which come after everything else). */
  priority: 0 | 1 | 2;
  /** Ways to use now, in order. */
  ways: Way[];
  skip?: "covered" | "gave_up" | "left_alone" | "same_way";
  skipWhy?: string;
  /** The saved skill to re-check (action "recheck"). */
  recheck?: string;
  /** Had an earlier attempt (any run). */
  again: boolean;
  /** Is tried by a way no earlier attempt used. */
  newWay: boolean;
  reopened?: string;
}

function stale(a: Attempt, ctx: PlanCtx, text: string | undefined): boolean {
  if (ctx.build && a.build && ctx.build !== a.build) return true;
  if (text !== undefined && a.text !== undefined && text !== a.text) return true;
  const at = Date.parse(a.at);
  return Number.isFinite(at) && ctx.now - at >= REOPEN_AFTER_MS;
}

/** Latest recorded attempt per way (e.ways is oldest -> newest). */
function latestByWay(ways: readonly Attempt[]): Map<Way, Attempt> {
  const out = new Map<Way, Attempt>();
  for (const a of ways) out.set(a.way, a);
  return out;
}

/** Per-way reopen state: a way is blocked only while its own latest attempt is not test_failed and not stale. */
function planWays(e: JournalItem, usable: readonly Way[], ctx: PlanCtx, text: string | undefined) {
  const latest = latestByWay(e.ways);
  const blocked = new Set<Way>();
  for (const [w, a] of latest) {
    if (!a.test_failed && !stale(a, ctx, text)) blocked.add(w);
  }
  const remaining = usable.filter((w) => !blocked.has(w));
  const reopenedWay = remaining.some((w) => {
    const a = latest.get(w);
    return a !== undefined && !a.test_failed && stale(a, ctx, text);
  });
  const anyLatestStale = [...latest.values()].some((a) => stale(a, ctx, text));
  return { latest, remaining, reopenedWay, anyLatestStale };
}

export class ExplorePlan {
  readonly journal: Journal;
  readonly method: Method;
  readonly ctx: PlanCtx;
  private readonly seen = new Map<string, ItemPlan>();

  constructor(journal: Journal, method: Method, ctx: PlanCtx) {
    this.journal = journal;
    this.method = method;
    this.ctx = ctx;
  }

  /** What to do with one item. Remembered: asking again for the same item gives the same answer. */
  decide(ask: ItemAsk): ItemPlan {
    const key = journalKey(ask.kind, ask.name);
    const hit = this.seen.get(key);
    if (hit) return hit;
    const p = this.#decide(ask, key);
    this.seen.set(key, p);
    return p;
  }

  /** Every decision made so far. */
  decisions(): ItemPlan[] {
    return [...this.seen.values()];
  }

  /** How many items were left alone, by reason. */
  skipCounts(): Record<"covered" | "gave_up" | "left_alone" | "same_way", number> {
    const out = { covered: 0, gave_up: 0, left_alone: 0, same_way: 0 };
    for (const p of this.seen.values()) if (p.skip) out[p.skip]++;
    return out;
  }

  /** The priority of an item before it is decided on (for sorting): 0 not reached, 1 failed, 2 new or covered. */
  priorityOf(name: string, kind: "ability" | "feature"): 0 | 1 | 2 {
    const e = this.journal.items[journalKey(kind, name)];
    if (!e) return 2;
    return e.last === "not_reached" ? 0 : e.last === "failed" ? 1 : 2;
  }

  #decide(ask: ItemAsk, key: string): ItemPlan {
    const usable = waysFor(this.method, ask.ways);
    const base = { key, name: ask.name, ways: usable, again: false, newWay: false } as const;
    const e = this.journal.items[key];
    const rule = this.method.skips.find((r) => safeTest(r.match, ask.name));
    if (rule && !(e && e.last === "covered")) return { ...base, action: "skip", priority: 2, skip: "left_alone", skipWhy: rule.why };
    if (!e) return { ...base, action: "try", priority: 2 };
    const again = e.ways.length > 0 || e.last !== "covered";
    switch (e.last) {
      case "covered": {
        const known = this.ctx.known;
        // "covered" is the journal's memory of an earlier run; it counts only while a saved, WORKING skill still covers the item (checked now,
        // not remembered). Skills deleted since (delete all, or removed by another machine's sync) leave the item to be explored again. An entry
        // that never named its skill cannot be confirmed here: it is tried, and the pass finds the working skill by its objective if one exists.
        const status = e.skill ? coveringStatus(known, e.skill) : undefined;
        if (known && !e.skill) return { ...base, action: "try", priority: 1, again: true, newWay: false, reopened: "no saved skill is known to cover it" };
        if (known && status === undefined) return { ...base, action: "try", priority: 1, again: true, newWay: false, reopened: "its skill is no longer saved" };
        if (known && status === "untested") return { ...base, action: "try", priority: 1, again: true, newWay: false, reopened: "its skill has not been test-run yet" };
        if (status === "not_working") return { ...base, action: "try", priority: 1, again: true, newWay: false, reopened: "its skill's test run failed" };
        // A saved skill that works is re-checked (its own test, run after the pass), not skipped: a second run shows real tries
        if (status === "working") return { ...base, action: "recheck", priority: 2, recheck: e.skill!, again: true };
        return { ...base, action: "skip", priority: 2, skip: "covered", skipWhy: e.skill ? `already covered by ${e.skill}` : "already covered", again: true };
      }
      case "left_alone": {
        // left_alone holds until the latest left_alone attempt is stale, and re-opens only ways whose own latest attempt is stale
        const { latest, remaining } = planWays(e, usable, this.ctx, ask.text);
        const leftAttempt = [...e.ways].reverse().find((a) => a.outcome === "left_alone") ?? e.ways[e.ways.length - 1];
        const leftStale = leftAttempt !== undefined && stale(leftAttempt, this.ctx, ask.text);
        if (leftStale && remaining.length > 0) return { ...base, action: "try", priority: 1, ways: remaining, again: true, newWay: remaining.some((w) => !latest.has(w)), reopened: "the app changed" };
        return { ...base, action: "skip", priority: 2, skip: "left_alone", skipWhy: e.why ?? "left alone", again: true };
      }
      case "not_reached":
        return { ...base, action: "try", priority: 0, again };
      case "failed": {
        // A way is re-opened only when ITS LATEST attempt is stale (older app build or 7 days), not when any attempt ever was
        const { latest, remaining, reopenedWay, anyLatestStale } = planWays(e, usable, this.ctx, ask.text);
        if (e.gave_up && !anyLatestStale) return { ...base, action: "skip", priority: 1, skip: "gave_up", skipWhy: `failed every way twice (${e.why ?? "no reason kept"})`, again: true };
        if (remaining.length > 0) return { ...base, action: "try", priority: 1, ways: remaining, again: true, newWay: remaining.some((w) => !latest.has(w)), ...(reopenedWay ? { reopened: "the app changed or it was long ago" } : {}) };
        if (e.gave_up) return { ...base, action: "skip", priority: 1, skip: "gave_up", skipWhy: `failed every way twice (${e.why ?? "no reason kept"})`, again: true };
        return { ...base, action: "skip", priority: 1, skip: "same_way", skipWhy: "every way I have was already tried", again: true };
      }
    }
  }
}

/** The test status of the saved skill a journal entry names (undefined: no such skill is saved now). The app's name before a colon is not part of it. */
function coveringStatus(known: PlanCtx["known"], skill: string): "working" | "not_working" | "untested" | undefined {
  return skillByName(known, skill);
}

/** A saved skill found by the name a journal entry gives it (map keyed by itemKey of the skill's name; an "App: " prefix is ignored). */
export function skillByName<T>(m: ReadonlyMap<string, T> | undefined, skill: string): T | undefined {
  return m?.get(itemKey(skill)) ?? m?.get(itemKey(skill.replace(/^[^:]*:\s*/, "")));
}

function safeTest(re: string, text: string): boolean {
  try {
    return new RegExp(re, "i").test(text);
  } catch {
    return false;
  }
}

// ---- what a run did ---------------------------------------------------------------------------------------------------------------

export interface ItemTrail {
  name: string;
  kind: "ability" | "feature";
  /** The way that was used (undefined: nothing was pressed or called, e.g. the time was up or the plan skipped it). */
  way?: Way;
  outcome: Outcome;
  /** The plan left it alone (nothing was pressed). */
  skipped?: ItemPlan["skip"];
  skill?: string;
  why?: string;
  presses: number;
  /** The ways this item had in this run. */
  available?: Way[];
  text?: string;
  /** Ways tried first that did not work (each is an attempt of its own). */
  earlier?: Array<{ way: Way; why: string }>;
  /** The on-screen feature this ability was pressed through: it is covered too, so it is not pressed again as a feature. */
  control?: string;
  /**
   * A re-check that was due but did not run (the item stays covered, nothing is written to its journal entry): "not_reached" = the
   * time was up (or the skill could not be found or run), "unsafe" = its test would change the app's data, so it is never re-run.
   */
  recheck?: "not_reached" | "unsafe";
  /** Existing clean working skill was kept as-is when a new run did not test better. */
  kept?: boolean;
}

/** The journal after a run: an attempt added per item that was tried, last outcomes updated, gave-up worked out. */
export function recordRun(j: Journal, trail: readonly ItemTrail[], ctx: { nowIso: string; build?: string }): Journal {
  const run = j.runs + 1;
  const items: Record<string, JournalItem> = {};
  for (const [k, v] of Object.entries(j.items)) items[k] = { ...v, ways: [...v.ways] };
  for (const t of trail) {
    const key = journalKey(t.kind, t.name);
    const cur = items[key] ?? { name: t.name, kind: t.kind, last: t.outcome, runs: 0, first_run: run, last_run: run, ways: [] };
    cur.runs++;
    cur.last_run = run;
    cur.kind = t.kind;
    if (t.text !== undefined) cur.text = t.text;
    if (t.skipped) {
      items[key] = cur;
      continue;
    }
    cur.last = t.outcome;
    if (t.available) cur.avail = [...t.available];
    if (t.skill) cur.skill = t.skill;
    else if (t.outcome !== "covered") delete cur.skill;
    if (t.why) cur.why = t.why;
    else delete cur.why;
    if (t.way === "recheck") {
      recordRecheck(cur, t, { at: ctx.nowIso, run, ...(ctx.build ? { build: ctx.build } : {}) });
      items[key] = cur;
      continue;
    }
    for (const e of t.earlier ?? []) foldAttempt(cur.ways, { way: e.way, outcome: "failed", why: e.why, at: ctx.nowIso, run, ...(ctx.build ? { build: ctx.build } : {}), ...(t.text !== undefined ? { text: t.text } : {}), presses: 0 });
    if (t.way) {
      foldAttempt(cur.ways, { way: t.way, outcome: t.outcome, ...(t.why ? { why: t.why } : {}), at: ctx.nowIso, run, ...(ctx.build ? { build: ctx.build } : {}), ...(t.text !== undefined ? { text: t.text } : {}), presses: t.presses });
      if (cur.ways.length > ATTEMPTS_KEPT) cur.ways.splice(0, cur.ways.length - ATTEMPTS_KEPT);
    }
    if (t.outcome === "covered") {
      cur.gave_up = false;
      cur.untested = false;
      if (t.control && t.kind === "ability") {
        const ck = journalKey("feature", t.control);
        const f = items[ck];
        items[ck] = { name: t.control, kind: "feature", last: "covered", ...(t.skill ? { skill: t.skill } : {}), runs: (f?.runs ?? 0) + 1, first_run: f?.first_run ?? run, last_run: run, ways: f?.ways ?? [], gave_up: false };
      }
    } else if (t.outcome === "failed") {
      cur.gave_up = giveUp(cur);
    } else if (t.outcome === "left_alone") {
      cur.gave_up = false;
    }
    items[key] = cur;
  }
  return { ...j, runs: run, updated_at: ctx.nowIso, ...(ctx.build ? { build: ctx.build } : {}), items };
}

/**
 * One re-check in the journal (way "recheck"). Passed: the item stays covered and only the newest passed re-check is kept (a re-check
 * every run must not push the ways that found the item out of ATTEMPTS_KEPT). Failed: the item is failed again with the test's reason, the
 * re-check attempt and the attempts that had covered it are marked test_failed, so the same ways may be tried again (as applyTests does).
 */
function recordRecheck(cur: JournalItem, t: ItemTrail, stamp: { at: string; run: number; build?: string }): void {
  if (t.skill) cur.skill = t.skill;
  if (t.outcome === "covered") {
    cur.ways = cur.ways.filter((a) => !(a.way === "recheck" && a.outcome === "covered"));
    cur.ways.push({ way: "recheck", outcome: "covered", ...stamp, presses: 0 });
    cur.last = "covered";
    delete cur.why;
    cur.gave_up = false;
    cur.untested = false;
  } else {
    const why = t.why?.trim() || "its test run did not reach its goal";
    cur.ways = cur.ways.map((a) => (a.outcome === "covered" && a.way !== "recheck" ? { ...a, test_failed: true } : a));
    cur.ways.push({ way: "recheck", outcome: "failed", why, ...stamp, presses: 0, test_failed: true });
    cur.last = "failed";
    cur.why = why;
    cur.untested = false;
    cur.gave_up = giveUp(cur);
  }
  if (cur.ways.length > ATTEMPTS_KEPT) cur.ways.splice(0, cur.ways.length - ATTEMPTS_KEPT);
}

/** How one due re-check went: works / failed (its test ran), not_reached (time up, or it could not be found or run), unsafe (never run). */
export interface RecheckRun {
  name: string;
  kind: "ability" | "feature";
  skill: string;
  result: "works" | "failed" | "not_reached" | "unsafe";
  /** failed: the test's reason; not_reached / unsafe: why it was not run (plain words). */
  why?: string;
}

/**
 * The run's trail with the re-checks in it. The pass left a re-checked item as skipped "covered" (nothing pressed); a re-check that
 * ran replaces that entry with a try of way "recheck" (covered = still works, failed = not working); one that did not run keeps it skipped and is
 * marked (recheck: not_reached / unsafe) so the closing line can count it while its journal entry stays as it was.
 */
export function mergeRechecks(trail: readonly ItemTrail[], runs: readonly RecheckRun[]): ItemTrail[] {
  const out = [...trail];
  for (const r of runs) {
    const key = journalKey(r.kind, r.name);
    const i = out.findIndex((t) => t.skipped === "covered" && journalKey(t.kind, t.name) === key);
    const was = i >= 0 ? out[i] : undefined;
    let next: ItemTrail;
    if (r.result === "works" || r.result === "failed") {
      next = { name: r.name, kind: r.kind, way: "recheck", outcome: r.result === "works" ? "covered" : "failed", skill: r.skill, presses: 0, ...(r.result === "failed" && r.why ? { why: r.why } : {}), ...(was?.text !== undefined ? { text: was.text } : {}) };
    } else {
      next = { ...(was ?? { name: r.name, kind: r.kind, outcome: "covered" as const, presses: 0 }), skipped: "covered", skill: r.skill, recheck: r.result, ...(r.why ? { why: r.why } : {}) };
    }
    if (i >= 0) out[i] = next;
    else out.push(next);
  }
  return out;
}

/** Every way the item had failed at least GAVE_UP_AFTER times (an item with no way at all is not given up: it is waiting for one). */
function giveUp(i: JournalItem): boolean {
  const avail = i.avail ?? [];
  if (avail.length === 0) return false;
  return avail.every((w) => failedTimes(i.ways, w) >= GAVE_UP_AFTER);
}

export interface TestRunLike {
  title: string;
  status: "working" | "not_working" | "untested";
  words: string;
}

/** The test runs of the skills this run saved: a covered item whose skill failed its test is a failure again (not blocking the same way). */
export function applyTests(j: Journal, tests: readonly TestRunLike[]): Journal {
  if (tests.length === 0) return j;
  const items: Record<string, JournalItem> = {};
  for (const [k, v] of Object.entries(j.items)) items[k] = v;
  for (const [k, e] of Object.entries(items)) {
    if (e.last !== "covered" || !e.skill) continue;
    const want = itemKey(e.skill);
    const t = tests.find((x) => itemKey(x.title) === want || itemKey(x.title.replace(/^[^:]*:\s*/, "")) === want);
    if (!t) continue;
    if (t.status === "working") items[k] = { ...e, untested: false };
    else if (t.status === "untested") items[k] = { ...e, untested: true };
    else {
      const why = t.words.replace(/^not working yet:?\s*/i, "").trim() || "its test run did not reach its goal";
      const ways = e.ways.map((a, i) => (i === e.ways.length - 1 ? { ...a, outcome: "failed" as Outcome, why, test_failed: true } : a));
      const next: JournalItem = { ...e, last: "failed", why, ways, untested: false };
      next.gave_up = giveUp(next);
      items[k] = next;
    }
  }
  return { ...j, items };
}

// ---- the review (Hermes background_review: after a run, decide what to patch) ---------------------------------------------------

export interface ReviewInput {
  trail: readonly ItemTrail[];
  /** The journal AFTER the run was recorded. */
  journal: Journal;
  /** How long each command took while exploring, in ms (the longest seen). */
  observed?: Record<string, number>;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How many presses the run spent for nothing, and how many ways paid off: the numbers the review works from. */
export function runStats(trail: readonly ItemTrail[]): { tried: number; covered: number; failed: number; wasted: number } {
  let tried = 0;
  let covered = 0;
  let failed = 0;
  let wasted = 0;
  for (const t of trail) {
    if (t.skipped || !t.way) continue;
    tried++;
    if (t.outcome === "covered") covered++;
    else {
      failed++;
      wasted += t.presses;
    }
  }
  return { tried, covered, failed, wasted };
}

/**
 * The patched method and what changed, in plain words. Ways that got a skill saved go up, ways that spent presses and got nothing go down (and
 * are dropped when they never helped); an item the app would not let be explored becomes a skip rule; a command that answered slowly gets a longer
 * timeout. Pure: the caller writes it (patchMethod) and keeps the old one in the ledger.
 */
export function reviewMethod(m: Method, r: ReviewInput): { method: Method; changes: string[] } {
  const next: Method = { ...m, runs: m.runs + 1, ways: m.ways.map((w) => ({ ...w })), dropped: [...m.dropped], skips: m.skips.map((s) => ({ ...s })), timeouts: { ...m.timeouts } };
  const changes: string[] = [];
  const order = (): Way[] => next.ways.map((w) => w.way);
  const before = order();
  // 1. ways: counts, scores, order, drops
  for (const t of r.trail) {
    if (t.skipped || !t.way) continue;
    const s = next.ways.find((w) => w.way === t.way);
    if (!s) continue;
    if (t.outcome === "covered") s.helped++;
    else s.wasted += t.presses;
    s.score = scoreOf(s);
  }
  next.ways = next.ways
    .map((w, i) => ({ w, i }))
    // a way is moved only when it is clearly better or worse: scores less than 1 apart keep the older order
    .sort((a, b) => (Math.abs(b.w.score - a.w.score) >= 1 ? b.w.score - a.w.score : a.i - b.i))
    .map((x) => x.w);
  const after = order();
  for (const w of after) {
    const i0 = before.indexOf(w);
    const i1 = after.indexOf(w);
    const s = next.ways.find((x) => x.way === w)!;
    if (i1 < i0) changes.push(`${wayWords(w)} now goes earlier (helped ${s.helped}, wasted ${s.wasted} presses)`);
    else if (i1 > i0 && s.wasted > 0) changes.push(`${wayWords(w)} now goes later (helped ${s.helped}, wasted ${s.wasted} presses)`);
  }
  for (const s of [...next.ways]) {
    if (next.ways.length > 1 && s.helped === 0 && s.wasted >= 6 && s.score <= -3 && s.way !== "click") {
      next.ways = next.ways.filter((x) => x.way !== s.way);
      next.dropped.push(s.way);
      changes.push(`I stopped using ${wayWords(s.way)}: it wasted ${s.wasted} presses and never helped`);
    }
  }
  if (changes.length === 0 && JSON.stringify(next.ways) !== JSON.stringify(m.ways)) changes.push("I noted which ways helped and which wasted presses");
  // 2. skip rules: what the app would not let be explored, or failed every way
  const covered = new Set(Object.values(r.journal.items).filter((i) => i.last === "covered").map((i) => itemKey(i.name)));
  next.skips = next.skips.filter((s) => {
    const back = [...covered].some((k) => safeTest(s.match, k));
    if (back) changes.push(`I stopped skipping "${s.match.replace(/^\^|\$$/g, "")}": it worked this time`);
    return !back;
  });
  const have = (name: string): boolean => next.skips.some((s) => safeTest(s.match, name));
  for (const i of Object.values(r.journal.items)) {
    if (i.last_run !== r.journal.runs) continue;
    const refused = i.last === "left_alone";
    if (!(i.gave_up || refused) || i.kind !== "feature" || have(i.name)) continue;
    const why = i.why?.trim() || (refused ? "the app does not allow it" : "nothing I tried worked");
    next.skips.push({ match: `^${escapeRe(i.name)}$`, why: why.slice(0, 120), since_run: next.runs });
    changes.push(`I will skip "${i.name}" from now on: ${why.slice(0, 80)}`);
  }
  // 3. three skipped names that start with the same word are one rule
  const byWord = new Map<string, SkipRule[]>();
  for (const s of next.skips) {
    const exact = /^\^(.*)\$$/.exec(s.match);
    const word = exact ? /^([A-Za-z]{3,})\b/.exec(exact[1]!.replace(/\\/g, ""))?.[1]?.toLowerCase() : undefined;
    if (word) byWord.set(word, [...(byWord.get(word) ?? []), s]);
  }
  for (const [word, rules] of byWord) {
    if (rules.length < 3) continue;
    next.skips = next.skips.filter((s) => !rules.includes(s));
    next.skips.push({ match: `^${escapeRe(word)}\\b`, why: rules[0]!.why, since_run: next.runs });
    changes.push(`I will skip everything that starts with "${word}" (${rules.length} of them were not worth pressing)`);
  }
  if (next.skips.length > SKIPS_KEPT) next.skips = next.skips.slice(next.skips.length - SKIPS_KEPT);
  // 4. timeouts: twice the time the command took while exploring (at least 6 s, at most 30 s); a longer one is kept
  for (const [cmd, ms] of Object.entries(r.observed ?? {})) {
    const want = learnTimeout(ms);
    const had = next.timeouts[cmd];
    if (had !== undefined && had >= want) continue;
    next.timeouts[cmd] = want;
    if (want > TIMEOUT_MIN_MS || had !== undefined) changes.push(`"${cmd}" may now take ${Math.round(want / 1000)} s (it answered in ${(ms / 1000).toFixed(1)} s while exploring${had ? `, was ${Math.round(had / 1000)} s` : ""})`);
  }
  return { method: next, changes };
}

/** Twice the time it took, never below the 6 s a call has, never above 30 s. */
export function learnTimeout(tookMs: number): number {
  return Math.min(TIMEOUT_MAX_MS, Math.max(TIMEOUT_MIN_MS, Math.round((tookMs * 2) / 1000) * 1000));
}

// ---- the skill file ---------------------------------------------------------------------------------------------------------------

export function exploreSkillId(app: { name: string; origin: string }): string {
  const host = (() => {
    try {
      return new URL(app.origin).hostname;
    } catch {
      return app.origin;
    }
  })();
  const key = slug(app.name) || slug(host) || "app";
  return `${EXPLORE_PREFIX}${key}`.slice(0, 64).replace(/-+$/, "");
}

const q = (s: string): string => JSON.stringify(s);

export function methodBody(app: { name: string }, m: Method): string {
  const ways = m.ways.map((w, i) => `${i + 1}. ${wayWords(w.way)}${w.helped + w.wasted > 0 ? ` (helped ${w.helped}, wasted ${w.wasted} presses)` : ""}`);
  const skips = m.skips.length ? m.skips.map((s) => `- ${s.match.replace(/^\^|\$$/g, "").replace(/\\b$/, " ...").replace(/\\/g, "")}: ${s.why}`) : ["- nothing yet"];
  const times = Object.entries(m.timeouts);
  return [
    `# Exploring ${app.name}`,
    "",
    `How I explore ${app.name}. Read this first, follow it, and it is patched after every run (${m.runs} so far).`,
    "",
    "## Ways to reach a feature, in this order",
    ...ways,
    "",
    "## Skip these",
    ...skips,
    "",
    "## Waits and timeouts that worked",
    ...(times.length ? times.map(([c, ms]) => `- ${c}: up to ${Math.round(ms / 1000)} s`) : ["- the default 6 s a call has"]),
    "",
    "## What I did last time",
    "See references/journal.json: per feature the last outcome, the ways tried and when. Start with what was not reached, then what failed by a way not yet tried, then what is new. Do not repeat a way that failed unless the app changed or 7 days passed.",
    "",
    METHOD_FENCE,
    JSON.stringify(m, null, 1),
    "```",
    "",
  ].join("\n");
}

export function exploreSkillText(app: { name: string; origin: string }, id: string, m: Method, version = "1.0.0"): string {
  return [
    "---",
    `name: ${id}`,
    `description: ${q(`How to explore ${app.name}: the ways that work here, what to skip, how long its commands take. Patched after every exploring run.`)}`,
    `version: ${version}`,
    "explore_method: true",
    `app_name: ${q(app.name)}`,
    "app_origins:",
    `  - ${q(app.origin)}`,
    "app_kind: web",
    "---",
    "",
    methodBody(app, m),
  ].join("\n");
}

/** The method inside a SKILL.md text; the default one when it cannot be read. */
export function parseMethod(text: string | undefined): Method {
  if (!text) return defaultMethod();
  const at = text.indexOf(METHOD_FENCE);
  if (at < 0) return defaultMethod();
  const from = text.indexOf("\n", at) + 1;
  const to = text.indexOf("\n```", from);
  if (from <= 0 || to < 0) return defaultMethod();
  try {
    const m = JSON.parse(text.slice(from, to)) as Partial<Method>;
    if (m && m.v === 1 && Array.isArray(m.ways)) return { ...defaultMethod(), ...m, ways: m.ways as WayStat[], skips: m.skips ?? [], dropped: m.dropped ?? [], timeouts: m.timeouts ?? {} };
  } catch {
    // fall through
  }
  return defaultMethod();
}

/** What follows the frontmatter of a SKILL.md text (the part a patch replaces). */
export function bodyOf(text: string): string {
  const m = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(text);
  return m ? text.slice(m[0].length) : text;
}

// ---- the store (the skills store behind a small port; wire_learn.ts gives the real one) -------------------------------------------

export interface ExploreSkillPort {
  /** One file of a skill ("SKILL.md" by default); undefined when the skill or file is not there. */
  read(id: string, file?: string): Promise<string | undefined>;
  create(id: string, text: string): Promise<void>;
  patch(id: string, oldText: string, newText: string): Promise<void>;
  writeFile(id: string, relPath: string, content: string): Promise<void>;
  /** Counts a use (the usage sidecar); best effort. */
  used?(id: string): Promise<void>;
  /** Counts a patch (the usage sidecar); best effort. */
  patched?(id: string): Promise<void>;
}

export interface LedgerEntry {
  id: string;
  at: string;
  run: number;
  op: "patch" | "rollback" | "safety";
  summary: string;
  before: Method;
  after: Method;
  /** Set when a rollback took this entry back. */
  rolled_back?: boolean;
}

export interface LoadedExplore {
  id: string;
  exists: boolean;
  method: Method;
  journal: Journal;
  ledger: LedgerEntry[];
  skillText?: string;
  /** SKILL.md body: the method in plain steps (what the agent is told). */
  body?: string;
}

export async function loadExplore(port: ExploreSkillPort, app: { name: string; origin: string }, nowIso: string): Promise<LoadedExplore> {
  const id = exploreSkillId(app);
  const skillText = await port.read(id).catch(() => undefined);
  if (skillText === undefined) return { id, exists: false, method: defaultMethod(), journal: emptyJournal(app.name, nowIso), ledger: [] };
  const [journalText, ledgerText] = await Promise.all([port.read(id, JOURNAL_FILE).catch(() => undefined), port.read(id, LEDGER_FILE).catch(() => undefined)]);
  let ledger: LedgerEntry[] = [];
  try {
    const l = JSON.parse(ledgerText ?? "[]") as unknown;
    if (Array.isArray(l)) ledger = l as LedgerEntry[];
  } catch {
    ledger = [];
  }
  await port.used?.(id).catch(() => undefined);
  return { id, exists: true, method: parseMethod(skillText), journal: parseJournal(journalText, app.name, nowIso), ledger, skillText, body: bodyOf(skillText) };
}

async function writeMethod(port: ExploreSkillPort, app: { name: string; origin: string }, cur: LoadedExplore, next: Method): Promise<void> {
  if (!cur.exists || cur.skillText === undefined) {
    await port.create(cur.id, exploreSkillText(app, cur.id, next));
    return;
  }
  const oldBody = bodyOf(cur.skillText);
  await port.patch(cur.id, oldBody, methodBody(app, next));
  await port.patched?.(cur.id).catch(() => undefined);
}

/** What the agent is told before exploring: the method in plain steps, and what was left from last time (never the JSON, never an address). */
export function methodPromptText(l: LoadedExplore): string | undefined {
  if (!l.exists || !l.body) return undefined;
  const steps = l.body.split(METHOD_FENCE)[0]!.trim();
  const names = (last: Outcome): string[] =>
    Object.values(l.journal.items)
      .filter((i) => i.last === last && !i.gave_up)
      .map((i) => i.name)
      .slice(0, 8);
  const left = (label: string, list: string[]): string[] => (list.length ? [`${label}: ${list.join(", ")}`] : []);
  const gaveUp = Object.values(l.journal.items).filter((i) => i.gave_up).map((i) => i.name).slice(0, 8);
  const lines = [...left("Not reached last time", names("not_reached")), ...left("Failed last time (try another way)", names("failed")), ...left("Given up (do not retry)", gaveUp)];
  return [steps.slice(0, 2500), ...(lines.length ? ["", "What was left from the last run:", ...lines.map((x) => `- ${x}`)] : [])].join("\n");
}

export interface SavedRun {
  journal: Journal;
  method: Method;
  changes: string[];
  /** The skill's version after the run (its method patch counts). */
  version: number;
  first: boolean;
}

/**
 * After a run: the run is recorded in the journal, the tests are applied, the method is reviewed and PATCHED (the skill's version goes up), the old
 * method goes into the ledger. A run that tried nothing is trivial: the journal is still written, the method is left alone.
 */
export async function saveRun(
  port: ExploreSkillPort,
  app: { name: string; origin: string },
  cur: LoadedExplore,
  run: { trail: readonly ItemTrail[]; tests?: readonly TestRunLike[]; build?: string; nowIso: string; observed?: Record<string, number> },
): Promise<SavedRun> {
  let journal = recordRun(cur.journal, run.trail, { nowIso: run.nowIso, ...(run.build ? { build: run.build } : {}) });
  journal = applyTests(journal, run.tests ?? []);
  const st = runStats(run.trail);
  // the same gate as a turn's review (agent-runtime review.ts): a run that tried nothing is not reviewed
  const trivial = exploreReviewReason({ ...st, ...(run.observed ? { timed: Object.keys(run.observed).length } : {}) }) === null;
  const first = !cur.exists;
  let method = cur.method;
  let changes: string[] = [];
  if (!trivial || first) {
    const r = reviewMethod(cur.method, { trail: run.trail, journal, ...(run.observed ? { observed: run.observed } : {}) });
    method = r.method;
    changes = r.changes;
  }
  const changed = JSON.stringify(method) !== JSON.stringify(cur.method);
  if (first || changed) await writeMethod(port, app, cur, method);
  await port.writeFile(cur.id, JOURNAL_FILE, JSON.stringify(journal, null, 1));
  if (changed && !first) {
    const entry: LedgerEntry = { id: `m${method.runs}`, at: run.nowIso, run: method.runs, op: "patch", summary: changes.join("; ") || "counts updated", before: cur.method, after: method };
    const ledger = [...cur.ledger, entry].slice(-LEDGER_KEPT);
    await port.writeFile(cur.id, LEDGER_FILE, JSON.stringify(ledger, null, 1));
  }
  return { journal, method, changes, version: method.runs + 1, first };
}

/**
 * One step back: the method as it was before the last patch (Hermes skill_ledger rollback_entry): the before-state must be there first, a safety
 * entry of the CURRENT method is appended before anything changes, and the entry is marked rolled back. The journal is not touched.
 */
export async function rollbackExplore(port: ExploreSkillPort, app: { name: string; origin: string }, nowIso: string): Promise<{ ok: boolean; message: string; method?: Method }> {
  const cur = await loadExplore(port, app, nowIso);
  if (!cur.exists) return { ok: false, message: `I have no exploring method for ${app.name} yet.` };
  const last = [...cur.ledger].reverse().find((e) => e.op === "patch" && !e.rolled_back);
  if (!last || !last.before || !Array.isArray(last.before.ways)) return { ok: false, message: "There is no earlier version of the exploring method to go back to." };
  const safety: LedgerEntry = { id: `s${cur.ledger.length + 1}`, at: nowIso, run: cur.method.runs, op: "safety", summary: `kept before going back from ${last.id}`, before: cur.method, after: cur.method };
  const marked = cur.ledger.map((e) => (e === last ? { ...e, rolled_back: true } : e));
  await port.writeFile(cur.id, LEDGER_FILE, JSON.stringify([...marked, safety].slice(-LEDGER_KEPT), null, 1));
  await writeMethod(port, app, cur, last.before);
  return { ok: true, message: `I put the exploring method of ${app.name} back to how it was before run ${last.run}.`, method: last.before };
}

/** "Explore again from scratch": the journal is cleared (and the skip rules it produced); the ways that proved themselves are kept. */
export async function startFresh(port: ExploreSkillPort, app: { name: string; origin: string }, nowIso: string): Promise<boolean> {
  const cur = await loadExplore(port, app, nowIso);
  if (!cur.exists) return false;
  const j: Journal = { ...emptyJournal(app.name, nowIso), cleared_at: nowIso };
  await port.writeFile(cur.id, JOURNAL_FILE, JSON.stringify(j, null, 1));
  if (cur.method.skips.length > 0) await writeMethod(port, app, cur, { ...cur.method, skips: [] });
  return true;
}

/**
 * After "delete all learned skills" the journal's covered items point at skills that are gone. They are dropped (the item is new again, so
 * the next run explores it); what failed, was not reached or was left alone stays, and so does the method (its ways, skip rules, timeouts).
 * Returns how many covered items were forgotten.
 */
export async function forgetCovered(port: ExploreSkillPort, app: { name: string; origin: string }, nowIso: string): Promise<number> {
  const cur = await loadExplore(port, app, nowIso);
  if (!cur.exists) return 0;
  const items: Record<string, JournalItem> = {};
  let n = 0;
  for (const [k, v] of Object.entries(cur.journal.items)) {
    if (v.last === "covered") n++;
    else items[k] = v;
  }
  if (n > 0) await port.writeFile(cur.id, JOURNAL_FILE, JSON.stringify({ ...cur.journal, updated_at: nowIso, items }, null, 1));
  return n;
}

// ---- the owner's words ------------------------------------------------------------------------------------------------------------

/** The tries of one run, for the closing line (triesLine). */
export interface TriesCount {
  /** Items that were really tried (a way was used: a tool call, a read, an address key, a press, or a re-check of a saved skill). */
  tries: number;
  /** Tries on items that were not re-checks (not yet tried, failed before, not reached before, or new). */
  newItems: number;
  /** Re-checks of saved skills that ran, and how many of them still work. */
  rechecks: number;
  stillWork: number;
  /** Tries that failed (re-checks included). */
  failed: number;
  /** Items (and due re-checks) the run did not reach. */
  notReached: number;
  /** Due re-checks that were not run because their test would change the app's data. */
  unsafe: number;
}

/** The tries of a run's trail (after mergeRechecks). */
export function triesOf(trail: readonly ItemTrail[]): TriesCount {
  const c: TriesCount = { tries: 0, newItems: 0, rechecks: 0, stillWork: 0, failed: 0, notReached: 0, unsafe: 0 };
  for (const t of trail) {
    if (t.recheck === "not_reached") c.notReached++;
    else if (t.recheck === "unsafe") c.unsafe++;
    if (t.skipped) continue;
    if (!t.way) {
      if (t.outcome === "not_reached") c.notReached++;
      continue;
    }
    c.tries++;
    if (t.way === "recheck") {
      c.rechecks++;
      if (t.outcome === "covered") c.stillWork++;
    } else c.newItems++;
    if (t.outcome === "failed") c.failed++;
  }
  return c;
}

/** "I made N tries: X new items, Y re-checks of saved skills (Z still work), W failed; T not reached." (+ the re-checks not re-run). */
export function triesLine(c: TriesCount, unsafeSkills: readonly string[] = []): string {
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
  const names = [...new Set(unsafeSkills)];
  const named = names.length > 0 ? ` (${names.slice(0, 5).join(", ")}${names.length > 5 ? ", ..." : ""})` : "";
  const unsafe = c.unsafe > 0 ? ` I did not re-run ${n(c.unsafe, "saved skill", "saved skills")}${named}: ${c.unsafe === 1 ? "its test" : "their tests"} would change the app's data.` : "";
  return `I made ${n(c.tries, "try", "tries")}: ${n(c.newItems, "new item", "new items")}, ${n(c.rechecks, "re-check of saved skills", "re-checks of saved skills")} (${c.stillWork} still work), ${c.failed} failed; ${c.notReached} not reached.${unsafe}`;
}

/** What the closing message counts (the plan and the trail of this run). */
export interface Continued {
  firstTime: boolean;
  newSkills: number;
  newWay: number;
  alreadyKnown: number;
  left: number;
  changes: string[];
  version: number;
  /** The run's tries (re-checks of saved skills included). */
  tries?: TriesCount;
  /** Existing clean working skills kept as-is when a new run did not test better. */
  kept?: number;
}

export function continuedFrom(plan: ExplorePlan | undefined, trail: readonly ItemTrail[], saved: SavedRun): Continued {
  const first = saved.first || !plan || Object.keys(plan.journal.items).length === 0;
  const prior = plan?.journal.items ?? {};
  const was = (t: { name: string; kind: "ability" | "feature" }): JournalItem | undefined => prior[journalKey(t.kind, t.name)];
  const decided = new Map((plan?.decisions() ?? []).map((d) => [d.key, d]));
  let newSkills = 0;
  let newWay = 0;
  let known = 0;
  let kept = 0;
  for (const t of trail) {
    if (t.skipped) {
      // A re-check that was due but not reached is counted as not reached, not as already known
      if (t.recheck !== "not_reached") known++;
      continue;
    }
    if (t.kept) kept++;
    // A re-check that still works (or an existing working skill kept as-is) is not a new skill
    if (t.outcome === "covered" && t.way !== "recheck" && !t.kept && was(t)?.last !== "covered") newSkills++;
    const e = was(t);
    // tried by a way none of its earlier attempts used
    if (t.way && e && e.ways.length > 0 && decided.get(journalKey(t.kind, t.name))?.newWay && !e.ways.some((a) => a.way === t.way)) newWay++;
  }
  const left = Object.values(saved.journal.items).filter((i) => (i.last === "failed" || i.last === "not_reached") && !i.gave_up).length;
  return { firstTime: first, newSkills, newWay, alreadyKnown: known, left, changes: saved.changes, version: saved.version, tries: triesOf(trail), ...(kept > 0 ? { kept } : {}) };
}

/** The line the owner reads at the end of a run. */
export function continuedLine(c: Continued, app: string): string {
  const what = c.changes.length ? `the exploring method was updated (${c.changes.slice(0, 3).join("; ")}${c.changes.length > 3 ? `; and ${c.changes.length - 3} more` : ""})` : "the exploring method stayed the same";
  const n = (k: number, one: string, many: string): string => `${k} ${k === 1 ? one : many}`;
  const keptNote = c.kept && c.kept > 0 ? `; ${n(c.kept, "working skill", "working skills")} kept as-is` : "";
  if (c.firstTime) return `This was my first time exploring ${app}, so there was nothing to continue from. I wrote down what I tried; ${what}${keptNote}.`;
  return `Continued from last time: ${n(c.newSkills, "new skill", "new skills")}, ${c.newWay} tried a new way, ${c.alreadyKnown} skipped as already known, ${c.left} still left; ${what}${keptNote}.`;
}
