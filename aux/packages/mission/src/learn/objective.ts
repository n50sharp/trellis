// R115 (Kheira v1.0.6) objective-first exploring (docs 67-68, items 2 and 7). Exploring used to save "open panel X" skills and call a skill
// working when the panel opened. Now it works down the feature seed list (R114, seed.ts) and then the visible features, and for each one:
//   1. writes the objective in plain words (refusing vague names such as "Look around" and bare panel names),
//   2. tries to reach it, best way first: a read-only tool (when the session has one) > the address > clicks,
//   3. works out a DONE-CHECK from what changed (an address value, a label or text that appeared, a switch state, or data a read returned),
//      and keeps the skill only when there is one: a press that changes nothing the page can show is "tried, nothing to confirm",
//   4. saves ONE skill per objective, or updates the skill of the same objective (same app, same words or same check) instead of adding.
// The D96 test run (service.verify -> replay.ts) confirms the done-check on the page, so "working" means the objective was reached.
// Generic by rule: nothing here names an app. Wiring: aux-node/src/wire_learn.ts (explore sweep); the check lives in LearnGoal (types.ts).

import { classifyNotReached, looksSelectionDependent, sortCoverageMostUsefulFirst, type SeedCoverageItem } from "./coverage.ts";
import { isDriftingKey } from "./direct.ts";
import { skippedMessage, sweepMessage, type ExploreView, type Feature, type FeatureList, type SweepResult, type SweepSkip, type SweepSurface } from "./explore.ts";
import { featureSkillName } from "./explore.ts";
import { switchLabels } from "./goal.ts";
import type { SeedItem, SeedList } from "./seed.ts";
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

const stateOf = (r: { checked?: boolean | "mixed"; pressed?: boolean } | undefined): boolean | undefined => (r && typeof r.pressed === "boolean" ? r.pressed : r && typeof r.checked === "boolean" ? r.checked : undefined);

/** The first record of a read's answer: the answer itself, or its first list of objects. */
function firstRecord(data: unknown, depth = 0): Record<string, unknown> | undefined {
  if (Array.isArray(data)) {
    const x = data.find((e) => e && typeof e === "object" && !Array.isArray(e));
    return x as Record<string, unknown> | undefined;
  }
  if (data && typeof data === "object") {
    const rec = data as Record<string, unknown>;
    if (depth < 2) {
      for (const v of Object.values(rec)) if (Array.isArray(v) && v.length > 0) return firstRecord(v, depth + 1);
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
  const was = before.refs.find((r) => norm(r.name) === norm(f.name));
  const now = after.refs.find((r) => norm(r.name) === norm(f.name));
  const s0 = stateOf(was);
  const s1 = stateOf(now);
  if (s0 !== undefined && s1 !== undefined && s0 !== s1) return { kind: "switch", name: f.name.trim(), state: s1 ? "on" : "off" };
  const old = new Set(before.refs.map((r) => norm(r.name)));
  const fresh = after.refs.filter((r) => {
    const n = r.name.replace(/\s+/g, " ").trim();
    return n.length >= 2 && n.length <= 60 && !old.has(norm(n)) && norm(n) !== norm(f.name) && !(r as { sensitive?: boolean }).sensitive && !(item !== undefined && norm(n).includes(norm(item)));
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
}

export interface ObjectiveOptions {
  seed?: SeedList | undefined;
  features: FeatureList;
  surface: ObjectiveSurface;
  limitMs: number;
  now: () => number;
}

export interface ObjectiveResult extends SweepResult {
  /** Objectives whose saved skill was updated instead of a new one added. */
  updated: string[];
  /** R116: the objectives saved with the app's own tool as their first way (new or updated), each with how it runs, in plain words. */
  viaTool: Array<{ name: string; words: string }>;
}

const key1 = (s: string): string => s.replace(/\s+/g, " ").trim().toLowerCase();
const findOn = (view: ExploreView, f: Feature): boolean => view.refs.some((r) => key1(r.name) === key1(f.name) && (r.role === "link") === (f.role === "link"));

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
      coverage.push({ name: item.name, ...(skillName ? { skillName } : {}), kind: item.kind, status: "not_reached", notReached: nr, why: rawWhy });
    } else {
      coverage.push({ name: item.name, ...(skillName ? { skillName } : {}), kind: item.kind, status: "failed", why: rawWhy });
    }
  };
  let timeUp = false;
  const over = (): boolean => {
    if (o.now() - t0 >= o.limitMs) timeUp = true;
    return timeUp;
  };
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

  /** Tries to reach one objective by pressing a feature; saves it when the page shows a done-check. */
  const press = async (f: Feature, name: string, hintKey?: string): Promise<{ skip: string } | undefined> => {
    // every objective starts from a fresh load of the page its control was first seen on (an earlier press may have left a panel open, and the
    // test run starts fresh too); what led here is dropped so this skill's steps and start address begin on that page
    await s.act({ kind: "navigate", url: f.url }).catch(() => undefined);
    await s.drop?.().catch(() => undefined);
    const view = await s.look();
    if (!findOn(view, f)) return { skip: "I could not find it again on the page" };
    const before = view;
    const pressed = await s.act({ kind: "click", text: f.name });
    if (!pressed.ok) return { skip: pressed.summary?.trim() || "it could not be pressed" };
    const after = await s.look().catch(() => undefined);
    if (after) {
      o.features.add(after);
      if (s.onVocab && after.url !== before.url) {
        const entries = learnVocabFromChange(before.url, after.url, f.name || name);
        if (entries.length > 0) s.onVocab(entries);
      }
    }
    const isSwitch = f.role === "switch" || f.role === "checkbox";
    if (isSwitch) await s.act({ kind: "click", text: f.name }).catch(() => undefined); // put it back: the skill covers on and off
    const check = after ? deriveCheck(before, after, f, hintKey) : null;
    if (!isSwitch && !check) {
      await s.drop?.().catch(() => undefined);
      return { skip: "pressing it changed nothing I could confirm on the page" };
    }
    // a switch keeps its own end state (goal.ts); every other objective keeps the check the press showed
    return save(name, { objective: name, ...(isSwitch ? {} : { check: check! }) });
  };

  // 1. the seed list: one objective per candidate ability
  const pending = (): Feature[] => o.features.pending();
  const seedItems = o.seed?.items ?? [];
  for (const item of seedItems) {
    const obj = seedObjectiveName(item);
    if ("skip" in obj) {
      skipped.push({ name: item.name, why: obj.skip });
      coverage.push({ name: item.name, kind: item.kind, status: "not_reached", notReached: obj.skip, why: obj.skip });
      continue;
    }
    const name = obj.name;
    if (over()) {
      skipped.push({ name, why: "the time was up" });
      coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "time ran out", why: "the time was up" });
      continue;
    }
    const vague = vagueTitle(name);
    if (vague) {
      skipped.push({ name, why: vague });
      coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "failed", why: vague });
      continue;
    }
    let toolNote = "";
    let toolWhy = "";
    try {
      // R116: the app's own tool is the first way (tool > address > clicks). A read is tried once; a change is saved untested and asks at a run.
      if (item.tool && s.tool) {
        const t = await s.tool(item).catch(() => undefined);
        if (t?.why) toolWhy = t.why;
        if (t?.way) {
          const fields = t.data !== undefined ? dataFields(t.data) : [];
          if (item.kind === "read" && fields.length === 0) {
            // the tool answered nothing: the screen may still reach it
            toolNote = "I called its tool read-only and nothing came back, and ";
          } else {
          const way: ToolWay = fields.length > 0 ? { ...t.way, fields } : t.way;
          await s.drop?.().catch(() => undefined);
          const bad = await save(name, { objective: name, ...(item.kind === "read" ? { check: { kind: "data", op: name, fields } as DoneCheck } : {}), tool: way });
          if (bad) {
            skipped.push({ name, why: bad.skip });
            recordMiss(item, name, bad.skip);
          } else {
            viaTool.push({ name, words: toolWords(way) });
            coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "tool" });
          }
          continue;
          }
        }
        // no way through the tool: a change is never pressed around the owner's approval; a read may still be reached on the screen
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
      if (item.kind === "read" && has(item, "tool", "api") && s.read) {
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
            coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "read" });
          }
          continue;
        }
      }
      // then the screen: a visible control that names it
      const match = pending()
        .map((f) => ({ f, n: overlap(item, f) }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.n - x.n)[0]?.f;
      if (!match) {
        const toolNr = toolWhy ? classifyNotReached(toolWhy) : undefined;
        if (toolNr) {
          skipped.push({ name, why: toolWhy });
          coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: toolNr, why: toolWhy });
        } else if (item.kind === "change") {
          const why = "it would change something, so it needs your approval, and I found no safe control on the screen for it";
          skipped.push({ name, why });
          coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "refused by the guard", why });
        } else if (looksSelectionDependent(item)) {
          const why = "needs a selection: no control on the main screen, it may appear after selecting an item";
          skipped.push({ name, why });
          coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "not_reached", notReached: "needs a selection", why });
        } else {
          const why = `${toolNote}I found no control on the screen that reaches it${toolNote ? "" : ", and no way to ask the app for it directly"}`;
          skipped.push({ name, why });
          recordMiss(item, name, why);
        }
        continue;
      }
      o.features.markDone(match);
      const bad = await press(match, name, addressKeyOf(item));
      if (bad) {
        skipped.push({ name, why: bad.skip });
        recordMiss(item, name, bad.skip);
      } else {
        coverage.push({ name: item.name, skillName: name, kind: item.kind, status: "covered", via: "screen" });
      }
    } catch (e) {
      const why = (e as Error)?.message ?? String(e);
      skipped.push({ name, why });
      recordMiss(item, name, why);
    }
  }

  // 2. the visible features no seed item named
  for (;;) {
    const f = pending()[0];
    if (!f) break;
    if (over()) break;
    o.features.markDone(f);
    const name = featureSkillName(f);
    const vague = vagueTitle(name);
    if (vague) {
      skipped.push({ name: f.name, why: vague });
      continue;
    }
    try {
      const bad = await press(f, name);
      if (bad) skipped.push({ name: f.name, why: bad.skip });
    } catch (e) {
      skipped.push({ name: f.name, why: (e as Error)?.message ?? String(e) });
    }
  }
  for (const f of pending()) skipped.push({ name: f.name, why: "the time was up" });

  // 3. R119: past a selection: the buttons that only show on a selected item's card, reached by picking an item from the app's own lists
  const beforeCards = cardSavedStart();
  await exploreItemCards(o, { over, save, skipped, onTimeUp: (n) => skipped.push({ name: n, why: "the time was up" }) });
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

  const head = objectiveMessage(saved, updated);
  const tail = skipped.length === 0 ? "I went through every objective I found; nothing skipped." : `${skippedMessage(skipped, timeUp)} Ask me to explore again to cover them.`;
  const toolLine = viaTool.length === 0 ? "" : ` ${viaTool.length === 1 ? "One skill uses" : `${viaTool.length} skills use`} the app's own tools, not clicks: ${viaTool.map((v) => `${v.name} (${v.words.replace(/^uses the app's own tools? /, "")})`).join("; ")}.`;
  return { saved, updated, viaTool, skipped, timeUp, coverage: sortCoverageMostUsefulFirst(coverage, seedItems), message: `${head}${toolLine} ${tail}` };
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
async function exploreItemCards(o: ObjectiveOptions, c: ItemPassCtx): Promise<void> {
  const s = o.surface;
  const origin = ((): string => {
    try {
      return new URL(o.features.itemLists()[0]?.url ?? "").origin;
    } catch {
      return "";
    }
  })();
  const open = async (url: string, item: string): Promise<{ list: ExploreView; card: ExploreView } | { skip: string }> => {
    await s.act({ kind: "navigate", url }).catch(() => undefined);
    await s.drop?.().catch(() => undefined);
    const list = await s.look();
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
