// Objective-first exploring (docs 67-68, items 2 and 7), the two passes over items: the feature seed list (seed.ts), one objective per
// candidate ability, best way first (a read-only tool > the address > clicks); and, past a selection, the buttons on an item's card.
// How a control is reached, pressed and put back is in objective_nav.ts.

import { classifyNotReached, looksSelectionDependent, type SeedCoverageItem } from "./coverage.ts";
import { isChrome, mayRaiseBox } from "./appwide.ts";
import { sameControl, type ExploreView, type Feature } from "./explore.ts";
import { switchBase } from "./goal.ts";
import type { SeedItem } from "./seed.ts";
import type { ItemTrail, Way } from "./explore_skill.ts";
import { toolWords } from "./tool_way.ts";
import { cardButtons, itemSkillName } from "./items.ts";
import { dataFields, deriveCheck, emitTry, norm, over, press, save, type ExploreRun } from "./objective_nav.ts";
import type { DoneCheck, SkillInput, ToolWay } from "./types.ts";
import type { ObjectiveOptions } from "./objective.ts";

// ---- the words of an objective ----------------------------------------------------------------------------------------------------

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

/** How many meaningful words the seed item and a control's name share. */
export function overlap(item: SeedItem, name: string): number {
  const key = addressKeyOf(item);
  const mine = new Set(keyWords(key !== undefined && item.evidence[0]?.source === "address" ? key : item.name).filter((w) => !GENERIC.has(w)));
  return keyWords(name).filter((w) => mine.has(w)).length;
}

/** The control among these that shares the most words with the seed item. */
const namedBy = (item: SeedItem, features: readonly Feature[]): Feature | undefined =>
  features
    .map((f) => ({ f, n: overlap(item, f.name) }))
    .filter((x) => x.n > 0)
    .sort((x, y) => y.n - x.n)[0]?.f;

/** An item reached through the app's own command or data, or left alone, needs no press: the control that names it is done too (the pass over the features would press it). */
function doneControl(run: ExploreRun, item: SeedItem): void {
  const ctl = namedBy(item, run.o.features.pending());
  if (ctl) run.o.features.markDone(ctl);
}

/** The saved WORKING skill that covers this objective (or the control `f`), if any. */
export function working(o: ObjectiveOptions, objective: string, f?: Feature, seedCovered?: string): string | undefined {
  const hit = (o.known ?? []).find((x) => {
    if (x.status !== "working") return false;
    if (objectiveKey(objective) !== "" && ((x.objective && objectiveKey(x.objective) === objectiveKey(objective)) || objectiveKey(x.name) === objectiveKey(objective))) return true;
    if (seedCovered && objectiveKey(x.name) === objectiveKey(seedCovered)) return true;
    // only a skill the exploring pass saved for one objective (it has one) is named by the control it presses last
    const last = x.controls?.[x.controls.length - 1];
    return f !== undefined && x.objective !== undefined && last !== undefined && sameControl(last, f.name);
  });
  return hit?.name;
}

// ---- the seed pass ----------------------------------------------------------------------------------------------------------------

/** The seed item in hand: the way last tried and the presses spent on it. */
interface ItemRun {
  run: ExploreRun;
  item: SeedItem;
  p0: number;
  t0: number;
  way?: Way;
  earlier: Array<{ way: Way; why: string }>;
  available: Way[];
  text: string;
  control?: string;
}

/** What the journal calls this coverage row. */
export const covOutcome = (c: SeedCoverageItem): ItemTrail["outcome"] =>
  c.status === "covered"
    ? "covered"
    : c.status === "failed"
      ? "failed"
      : c.skipped === "left_alone" || c.notReached === "refused by the guard" || c.why === "not a control: a page address setting"
        ? "left_alone"
        : "not_reached";

/** The item's one coverage row. */
function cover(x: ItemRun, row: Omit<SeedCoverageItem, "name" | "kind">): void {
  const { run, item } = x;
  const presses = Math.max(0, run.tried - x.p0);
  const c: SeedCoverageItem = { name: item.name, kind: item.kind, ...row, ...(x.way ? { way: x.way } : {}), presses, ...(x.earlier.length ? { earlier: x.earlier } : {}), available: x.available, text: x.text, ...(x.control ? { control: x.control } : {}) };
  run.coverage.push(c);
  if (!c.skipped && run.o.onTry) emitTry(run.o, { item: c.name, way: x.way, outcome: covOutcome(c), presses, ms: Math.max(0, run.o.now() - x.t0) });
}

/** A try that did not work: told to the owner, and counted as failed or (when the reason says so) not reached. */
function miss(x: ItemRun, name: string, why: string, forceNotReached?: string): void {
  x.run.skipped.push({ name, why });
  const nr = forceNotReached ?? classifyNotReached(why);
  cover(x, nr ? { skillName: name, status: "not_reached", notReached: nr, why } : { skillName: name, status: "failed", why });
}

/** One objective per candidate ability of the seed list. */
export async function seedPass(run: ExploreRun, items: readonly SeedItem[]): Promise<void> {
  const plan = run.o.plan;
  // The abilities with no working skill come first (the last coverage report says which failed or were not reached); one a working skill
  // already covers is listed as covered by it and left alone
  const lastCoverage = new Map((run.o.seed?.coverage ?? []).map((c) => [c.name, c]));
  const rank = (i: SeedItem): number => {
    const c = lastCoverage.get(i.name);
    return c === undefined ? 0 : c.status === "failed" ? 1 : c.status === "not_reached" ? 2 : 3;
  };
  // What the app does comes before app chrome (language, layout, help, attribution, sign-in, share links); then the order; then the list's own
  const chromeRank = (i: SeedItem): number => (isChrome({ name: i.name }) ? 1 : 0);
  const priority = (i: SeedItem): number => plan?.priorityOf(i.name, "ability") ?? 2;
  // the sort is stable: within a rank the list's own order stays
  const ordered = [...items].sort((a, b) => priority(a) - priority(b) || chromeRank(a) - chromeRank(b) || rank(a) - rank(b));
  for (const item of ordered) await seedItem(run, item, lastCoverage.get(item.name));
}

async function seedItem(run: ExploreRun, item: SeedItem, last: SeedCoverageItem | undefined): Promise<void> {
  const { o } = run;
  const s = o.surface;
  const plan = o.plan;
  const available: Way[] = [...(item.tool && s.tool ? (["tool"] as Way[]) : []), ...(item.kind === "read" && has(item, "tool", "api") && s.read ? (["read"] as Way[]) : []), ...(addressKeyOf(item) ? (["address"] as Way[]) : []), "click"];
  const x: ItemRun = { run, item, p0: run.tried, t0: o.onTry ? o.now() : 0, earlier: [], available, text: item.evidence.map((e) => e.text).join("|").slice(0, 200) };
  const obj = seedObjectiveName(item);
  if ("skip" in obj) {
    run.skipped.push({ name: item.name, why: obj.skip });
    cover(x, { status: "not_reached", notReached: obj.skip, why: obj.skip });
    return;
  }
  const name = obj.name;
  const saved = working(o, name, undefined, last?.status === "covered" ? last.skillName : undefined);
  // The exploring skill's journal: an item it says is done, given up or not to be touched is left alone (no press, no call)
  const dp = plan?.decide({ name: item.name, kind: "ability", ways: available, ...(x.text ? { text: x.text } : {}) });
  if (dp?.action === "skip") {
    const was = plan!.journal.items[dp.key];
    doneControl(run, item);
    const base = { skipped: dp.skip!, why: dp.skipWhy };
    if (dp.skip === "covered") {
      run.alreadyCovered.push({ name: item.name, skill: was?.skill ?? "an earlier run" });
      cover(x, { ...base, ...(was?.skill ? { skillName: was.skill } : {}), status: "covered", via: "screen" });
    } else if (dp.skip === "left_alone") cover(x, { ...base, status: "not_reached", notReached: dp.skipWhy === "not a control: a page address setting" ? dp.skipWhy : "refused by the guard" });
    else cover(x, { ...base, status: "failed" });
    return;
  }
  // Covered by a saved skill that works: nothing is pressed now; with a plan its own test runs again after the pass (a re-check is a try)
  const skill = (dp?.action === "recheck" && dp.recheck) || saved;
  if (skill) {
    run.alreadyCovered.push({ name: item.name, skill });
    cover(x, { skillName: skill, status: "covered", via: last?.via ?? "screen", skipped: "covered" });
    if (plan) run.rechecks.push({ name: item.name, kind: "ability", skill });
    doneControl(run, item);
    return;
  }
  if (over(run)) {
    run.skipped.push({ name, why: "the time was up" });
    cover(x, { skillName: name, status: "not_reached", notReached: "time ran out", why: "the time was up" });
    return;
  }
  const vague = vagueTitle(name);
  if (vague) {
    run.skipped.push({ name, why: vague });
    cover(x, { skillName: name, status: "failed", why: vague });
    return;
  }
  try {
    await reachItem(x, name, new Set<Way>(dp?.ways ?? ["tool", "read", "address", "click", "agent"]));
  } catch (e) {
    miss(x, name, (e as Error)?.message ?? String(e));
  }
}

/** Tries the ways the plan allows, best first; every path ends in one coverage row. */
async function reachItem(x: ItemRun, name: string, allow: ReadonlySet<Way>): Promise<void> {
  const { run, item } = x;
  const s = run.o.surface;
  const plan = run.o.plan;
  /** Saves a way that needs no press; false when the save failed (already told). */
  const keep = async (way: "tool" | "read", check: DoneCheck | undefined, tool?: ToolWay): Promise<boolean> => {
    const bad = await save(run, name, { objective: name, ...(check ? { check } : {}), ...(tool ? { tool } : {}) });
    if (bad) {
      miss(x, name, bad.skip);
      return false;
    }
    if (plan) doneControl(run, item);
    cover(x, { skillName: name, status: "covered", via: way });
    return true;
  };
  let toolNote = "";
  let toolWhy = "";
  // The app's own tool is the first way (tool > address > clicks). A read is tried once; a change is saved untested and asks at a run.
  if (item.tool && s.tool) {
    const t = allow.has("tool") ? await s.tool(item).catch(() => undefined) : undefined;
    if (allow.has("tool")) x.way = "tool";
    if (t?.why) toolWhy = t.why;
    if (t?.way) {
      const fields = t.data !== undefined ? dataFields(t.data) : [];
      if (item.kind === "read" && fields.length === 0) {
        // the tool answered nothing: the screen may still reach it
        toolNote = "I called its tool read-only and nothing came back, and ";
        x.earlier.push({ way: "tool", why: "I called its tool read-only and nothing came back" });
      } else {
        const way: ToolWay = fields.length > 0 ? { ...t.way, fields } : t.way;
        await s.drop?.().catch(() => undefined);
        if (await keep("tool", item.kind === "read" ? { kind: "data", op: name, fields } : undefined, way)) run.viaTool.push({ name, words: toolWords(way) });
        return;
      }
    }
    // no way through the tool: a change is never pressed around the owner's approval; a read may still be reached on the screen
    if (allow.has("tool") && !t?.way) x.earlier.push({ way: "tool", why: toolWhy || "the app's tool gave no way" });
    if (item.kind === "change") {
      // the control that names it is marked done too, so the later pass over the visible features never presses it
      doneControl(run, item);
      miss(x, name, t?.why ? `it would change something and ${t.why}` : "it would change something, so it needs your approval", classifyNotReached(t?.why ?? "") ?? "refused by the guard");
      return;
    }
  }
  // the direct way first: a read-only tool of the app (never for an ability that changes data)
  if (item.kind === "read" && has(item, "tool", "api") && s.read && allow.has("read")) {
    x.way = "read";
    const r = await s.read(item).catch(() => undefined);
    if (r) {
      const fields = dataFields(r.data);
      if (fields.length === 0) miss(x, name, "I called it read-only and nothing came back");
      else await keep("read", { kind: "data", op: name, fields });
      return;
    }
    x.earlier.push({ way: "read", why: "it gave no data" });
  }
  // Then the screen: a visible control that names it (by its address key, or by pressing, as far as the plan allows)
  const hint = allow.has("address") ? addressKeyOf(item) : undefined;
  if (!allow.has("click") && hint === undefined) {
    miss(x, name, toolWhy || "every way I have for it was already tried");
    return;
  }
  x.way = hint !== undefined ? "address" : "click";
  // Never chrome from here: the pass over the visible features presses it last
  const match = namedBy(
    item,
    run.o.features.pending().filter((f) => !isChrome(f) && !mayRaiseBox(f.name)),
  );
  if (!match) {
    noControl(x, name, toolWhy, toolNote);
    return;
  }
  run.o.features.markDone(match);
  x.control = switchBase(match.name) ?? match.name;
  const bad = await press(run, match, name, hint);
  if (bad) miss(x, name, bad.skip, bad.app ? "refused by the guard" : undefined);
  else cover(x, { skillName: name, status: "covered", via: "screen" });
}

/** No visible control names the item: say why it was not reached. */
function noControl(x: ItemRun, name: string, toolWhy: string, toolNote: string): void {
  const { item } = x;
  const notReached = (notReachedWhy: string, why: string): void => {
    x.run.skipped.push({ name, why });
    cover(x, { skillName: name, status: "not_reached", notReached: notReachedWhy, why });
  };
  const toolNr = toolWhy ? classifyNotReached(toolWhy) : undefined;
  if (toolNr) notReached(toolNr, toolWhy);
  else if (item.kind === "change") notReached("refused by the guard", "it would change something, so it needs your approval, and I found no safe control on the screen for it");
  else if (addressKeyOf(item) !== undefined && item.evidence[0]?.source === "address") {
    // an address setting is not told to the owner: there is nothing to do about it
    const why = "not a control: a page address setting";
    cover(x, { skillName: name, status: "not_reached", notReached: why, why });
  } else if (looksSelectionDependent(item)) notReached("needs a selection", "needs a selection: no control on the main screen, it may appear after selecting an item");
  else miss(x, name, `${toolNote}I found no control on the screen that reaches it${toolNote ? "" : ", and no way to ask the app for it directly"}`);
}

// ---- past a selection: item cards -------------------------------------------------------------------------------------------------

const MAX_LISTS = 4;
const MAX_TRIES = 3;
const MAX_CARD_BUTTONS = 12;

/**
 * For each list of items the app showed (search results, "items in view"): pick an item by its name, look at the
 * card it opens, and explore the card's new buttons the way a plain feature is explored (press, find what the page shows, save one skill).
 * The skill starts on the list's page, picks the item by name and presses the button, and has an [item] blank: a run picks the item it is
 * given. A card shows the same buttons for every item, so one item's card is enough: the next item is tried only when a card shows nothing new.
 * A seed item one of these skills names is then covered.
 */
export async function itemCardPass(run: ExploreRun, seedItems: readonly SeedItem[]): Promise<void> {
  const s = run.o.surface;
  const before = run.saved.length + run.updated.length;
  const timeUp = (name: string): void => void run.skipped.push({ name, why: "the time was up" });
  const origin = ((): string => {
    try {
      return new URL(run.o.features.itemLists()[0]?.url ?? "").origin;
    } catch {
      return "";
    }
  })();
  const open = async (url: string, item: string): Promise<{ list: ExploreView; card: ExploreView } | { skip: string }> => {
    run.o.features.loaded();
    await s.act({ kind: "navigate", url }).catch(() => undefined);
    await s.drop?.().catch(() => undefined);
    const list = await run.ready(); // D108: the page is ready (its controls stopped changing) before the item is looked for
    if (!list.refs.some((r) => norm(r.name) === norm(item))) return { skip: `I could not find ${item} on the page again` };
    const picked = await s.act({ kind: "click", text: item });
    if (!picked.ok) return { skip: picked.summary?.trim() || `${item} could not be opened` };
    return { list, card: await s.look() };
  };
  for (const list of run.o.features.itemLists().slice(0, MAX_LISTS)) {
    if (over(run)) {
      timeUp(`the items under "${list.heading}"`);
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
      run.skipped.push({ name: `the items under "${list.heading}"`, why });
      continue;
    }
    const input: SkillInput = { name: "item", example: found.item, source: "item" };
    for (const b of found.buttons.slice(0, MAX_CARD_BUTTONS)) {
      if (over(run)) {
        timeUp(b.name);
        continue;
      }
      const name = itemSkillName(b.name);
      const vague = vagueTitle(name);
      if (vague) {
        run.skipped.push({ name: b.name, why: vague });
        continue;
      }
      try {
        const r = await open(list.url, found.item);
        if ("skip" in r) {
          run.skipped.push({ name: b.name, why: r.skip });
          continue;
        }
        const pressed = await s.act({ kind: "click", text: b.name });
        if (!pressed.ok) {
          run.skipped.push({ name: b.name, why: pressed.summary?.trim() || "it could not be pressed" });
          continue;
        }
        const after = await s.look().catch(() => undefined);
        const check = after ? deriveCheck(r.card, after, { name: b.name, role: b.role }, undefined, found.item) : null;
        if (!check) {
          await s.drop?.().catch(() => undefined);
          run.skipped.push({ name: b.name, why: "pressing it changed nothing I could confirm on the page" });
          continue;
        }
        const bad = await save(run, name, { objective: name, check, inputs: [input] });
        if (bad) run.skipped.push({ name: b.name, why: bad.skip });
      } catch (e) {
        run.skipped.push({ name: b.name, why: (e as Error)?.message ?? String(e) });
      }
    }
  }
  const cardSaved = [...run.saved, ...run.updated].slice(before);
  for (const c of run.coverage) {
    if (c.status === "covered") continue;
    const seedItem = seedItems.find((si) => si.name === c.name);
    const matched = seedItem && cardSaved.find((name) => overlap(seedItem, name) > 0);
    if (!matched) continue;
    c.status = "covered";
    c.skillName = matched;
    c.via = "screen";
    delete c.why;
    delete c.notReached;
  }
}
