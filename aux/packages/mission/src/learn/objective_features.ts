// Objective-first exploring (docs 67-68, items 2 and 7), the pass over the visible features no seed item named: which one is next, and
// one objective, one done-check, one skill each. How a control is reached, pressed and put back is in objective_nav.ts.

import { APP_WIDE_WORDS, isChrome, mayRaiseBox, type AppWideKind } from "./appwide.ts";
import { featureSkillName, type Feature } from "./explore.ts";
import { switchBase } from "./goal.ts";
import type { SeedItem } from "./seed.ts";
import type { ItemTrail } from "./explore_skill.ts";
import { emitTry, norm, over, pathOf, press, type ExploreRun } from "./objective_nav.ts";
import { overlap, vagueTitle, working } from "./objective_items.ts";

/** How many controls of one panel are tried before the next panel gets its turn. */
const PANEL_TURN = 6;

/** What the journal calls a feature (a switch without the state it shows). */
const featureKey = (f: Feature): string => switchBase(f.name) ?? f.name;
const isLayerSwitch = (f: Feature): boolean => switchBase(f.name) !== null || f.role === "switch" || f.role === "checkbox";

/**
 * Entries of one series behind the same panel path: numbered ones ("3. Harbour View"), or ones that start with the same word ("Jump to
 * Alpha"). Two of a series show what it does; the third and later ones wait until the other controls have been tried.
 */
function seriesRepeats(all: readonly Feature[]): Set<Feature> {
  const count = new Map<string, number>();
  const out = new Set<Feature>();
  for (const f of all) {
    if (isLayerSwitch(f)) continue;
    const word = /^\s*\d+\s*[.)]/.test(f.name) ? "#" : norm(f.name).split(" ")[0]!;
    const k = `${pathOf(f)}\n${word}`;
    const n = (count.get(k) ?? 0) + 1;
    count.set(k, n);
    if (n > 2) out.add(f);
  }
  return out;
}

/** Which turn each control of a panel is in: PANEL_TURN per turn, its switches first. What the start view shows is all in the first. */
function turns(all: readonly Feature[]): Map<Feature, number> {
  const taken = new Map<string, number>();
  const out = new Map<Feature, number>();
  for (const f of [...all.filter(isLayerSwitch), ...all.filter((x) => !isLayerSwitch(x))]) {
    const key = pathOf(f);
    if (key === "") continue;
    const n = taken.get(key) ?? 0;
    taken.set(key, n + 1);
    out.set(f, Math.floor(n / PANEL_TURN));
  }
  return out;
}

/**
 * What the app does first, app chrome last; the third and later entry of a series waits until the other features are done. The
 * panels take turns (a few controls each), so a panel with thirty switches does not use up the time before the other panels get any.
 * What is two panels deep waits until every first panel is done. Within a turn: layers and switches, then what is nearest the start view,
 * then the order the app's seed list names them, then found order. A panel that did not show two of its controls in a row waits too.
 */
function nextFeature(run: ExploreRun, seedItems: readonly SeedItem[]): Feature | undefined {
  const { features, plan } = run.o;
  const all = features.all();
  const repeats = seriesRepeats(all);
  const turn = turns(all);
  const seedPlace = (f: Feature): number => {
    const i = seedItems.findIndex((item) => overlap(item, f.name) > 0);
    return i < 0 ? seedItems.length : i;
  };
  return features
    .pending()
    .map((x) => ({ x, pri: plan?.priorityOf(featureKey(x), "feature") ?? 2, tier: mayRaiseBox(x.name) ? 3 : isChrome(x) ? 2 : repeats.has(x) || (run.misses.get(pathOf(x)) ?? 0) >= 2 ? 1 : 0, deep: (x.path ?? []).length > 1 ? 1 : 0, turn: turn.get(x) ?? 0, still: isLayerSwitch(x) ? 0 : 1, depth: (x.path ?? []).length, seed: seedPlace(x) }))
    // the sort is stable: what ties stays in found order
    .sort((a, b) => a.pri - b.pri || a.tier - b.tier || a.deep - b.deep || a.turn - b.turn || a.still - b.still || a.depth - b.depth || a.seed - b.seed)[0]?.x;
}

/** Choices that repeat the first of their kind, or that could not be put back and so were not pressed: told once per kind. */
type Grouped = Map<string, { kind: AppWideKind; how: "repeat" | "noway"; first?: string; names: string[] }>;

async function tryFeature(run: ExploreRun, f: Feature, grouped: Grouped): Promise<void> {
  const { o } = run;
  const plan = o.plan;
  const name = featureSkillName(f);
  const p0 = run.tried;
  const t0 = o.onTry ? o.now() : 0;
  const ft = (outcome: ItemTrail["outcome"], extra: Partial<ItemTrail> = {}): void => {
    const presses = Math.max(0, run.tried - p0);
    run.featureTrail.push({ name: featureKey(f), kind: "feature", outcome, presses, available: ["click"], text: f.name, ...extra });
    if (!extra.skipped && o.onTry) emitTry(o, { item: featureKey(f), way: extra.way, outcome, presses, ms: Math.max(0, o.now() - t0) });
  };
  // The exploring skill's journal: a feature it says is done, given up or not to be touched is left alone
  const dp = plan?.decide({ name: featureKey(f), kind: "feature", ways: ["click"], text: f.name });
  if (dp?.action === "skip") {
    const was = plan!.journal.items[dp.key];
    if (dp.skip === "covered") run.alreadyCovered.push({ name: f.name, skill: was?.skill ?? "an earlier run" });
    ft(dp.skip === "covered" ? "covered" : dp.skip === "left_alone" ? "left_alone" : "failed", { skipped: dp.skip!, ...(was?.skill ? { skill: was.skill } : {}), ...(dp.skipWhy ? { why: dp.skipWhy } : {}) });
    return;
  }
  const skill = (dp?.action === "recheck" && dp.recheck) || working(o, name, f);
  if (skill) {
    run.alreadyCovered.push({ name: f.name, skill });
    ft("covered", { skipped: "covered", skill });
    if (plan) run.rechecks.push({ name: featureKey(f), kind: "feature", skill });
    return;
  }
  const vague = vagueTitle(name);
  if (vague) {
    run.skipped.push({ name: f.name, why: vague });
    ft("left_alone", { why: vague });
    return;
  }
  try {
    const bad = await press(run, f, name);
    if (bad?.app && (bad.app.how === "repeat" || bad.app.how === "noway")) {
      const k = `${bad.app.kind}|${bad.app.how}`;
      const g = grouped.get(k) ?? { kind: bad.app.kind, how: bad.app.how, ...(bad.app.first ? { first: bad.app.first } : {}), names: [] };
      g.names.push(f.name);
      grouped.set(k, g);
      ft("left_alone", { way: "click", why: bad.skip });
    } else if (bad) {
      run.skipped.push({ name: f.name, why: bad.skip });
      ft(bad.app ? "left_alone" : "failed", { way: "click", why: bad.skip });
    } else ft("covered", { way: "click", skill: name });
  } catch (e) {
    const why = (e as Error)?.message ?? String(e);
    run.skipped.push({ name: f.name, why });
    ft("failed", { way: "click", why });
  }
}

/** The visible features no seed item named: first the ones with no working skill; a feature a working skill covers is left alone. */
export async function featurePass(run: ExploreRun, seedItems: readonly SeedItem[]): Promise<void> {
  const { features } = run.o;
  const grouped: Grouped = new Map();
  for (;;) {
    const f = nextFeature(run, seedItems);
    if (!f || over(run)) break;
    features.markDone(f);
    await tryFeature(run, f, grouped);
  }
  run.untried = features.pending().length;
  for (const f of features.pending()) {
    run.skipped.push({ name: f.name, why: "the time was up" });
    run.featureTrail.push({ name: featureKey(f), kind: "feature", outcome: "not_reached", why: "the time was up", presses: 0, available: ["click"], text: f.name });
    emitTry(run.o, { item: featureKey(f), outcome: "not_reached", presses: 0, ms: 0 });
  }
  for (const g of grouped.values()) {
    const list = `${g.names.slice(0, 3).join(", ")}${g.names.length > 3 ? ", ..." : ""}`;
    if (g.how === "repeat") run.skipped.push({ name: `the other ${APP_WIDE_WORDS[g.kind].many} (${list})`, why: `they repeat ${g.first ?? "the first"}, so I did not press each one` });
    else run.skipped.push({ name: `the ${APP_WIDE_WORDS[g.kind].many} (${list})`, why: "they change how the whole app looks or reads and I could not tell how to put it back, so I did not press them" });
  }
}
