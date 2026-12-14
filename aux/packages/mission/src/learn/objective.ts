// Objective-first exploring (docs 67-68, items 2 and 7; docs/e2e-effibit01/2026-12-11/explore-causes.md section 2: an item a saved WORKING skill covers is listed in `rechecks`, re-checked by its own test after the pass). Exploring used to save "open panel X" skills and call a skill
// working when the panel opened. Now it works down the feature seed list (seed.ts) and then the visible features, and for each one:
//   1. writes the objective in plain words (refusing vague names such as "Look around" and bare panel names),
//   2. tries to reach it, best way first: a read-only tool (when the session has one) > the address > clicks,
//   3. works out a DONE-CHECK from what changed (an address value, a label or text that appeared, a switch state, or data a read returned),
//      and keeps the skill only when there is one: a press that changes nothing the page can show is "tried, nothing to confirm",
//   4. saves ONE skill per objective, or updates the skill of the same objective (same app, same words or same check) instead of adding.
// The test run (service.verify -> replay.ts) confirms the done-check on the page, so "working" means the objective was reached.
// Generic by rule: nothing here names an app. Wiring: aux-node/src/wire_learn.ts (explore sweep); the check lives in LearnGoal (types.ts).
// This file has the run's interface and result; the passes are objective_items.ts and objective_features.ts, the page side objective_nav.ts.

import { sortCoverageMostUsefulFirst } from "./coverage.ts";
import { APP_WIDE_WORDS, type AppWideKind } from "./appwide.ts";
import type { SiteStateKeeper } from "./site_state.ts";
import { skippedMessage, sweepMessage, type Feature, type FeatureList, type SweepResult, type SweepSkip, type SweepSurface } from "./explore.ts";
import type { SeedItem, SeedList } from "./seed.ts";
import { itemKey, type ExplorePlan, type ItemTrail } from "./explore_skill.ts";
import { covOutcome, itemCardPass, objectiveKey, seedPass } from "./objective_items.ts";
import { featurePass } from "./objective_features.ts";
import { controlOn, newRun, norm, type ExploreRun } from "./objective_nav.ts";
import type { AddressVocabEntry, DoneCheck, ObjectiveGoal, ToolWay } from "./types.ts";

export type { DoneCheck, ObjectiveGoal };
export { checkWords, dataFields, deriveCheck, evaluateCheck, pageReady, type CheckView } from "./objective_nav.ts";
export { objectiveKey, seedObjectiveName, vagueTitle } from "./objective_items.ts";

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

/** What the owner is told when the saved settings could not be put back. */
export const SAVED_STATE_NOT_PUT_BACK: SweepSkip = { name: "the app's saved settings", why: "I could not put them back exactly as they were before exploring, so panels or layers may be as I left them; please check the app" };

/** What an objective run needs of the app: the sweep's look / act, a save that takes the goal, and (optionally) a read-only tool call and a way to drop steps. */
export interface ObjectiveSurface extends Omit<SweepSurface, "save"> {
  /** Saves the steps recorded since the last skill under this name and goal. `updated` = it replaced the skill of the same objective instead of adding one; `kept` = an existing clean working skill stayed untouched. */
  save(name: string, goal?: ObjectiveGoal): Promise<string | { name: string; updated: boolean; kept?: boolean; summary?: string }>;
  /** Forgets the steps recorded since the last skill (a press that led nowhere must not leak into the next skill). */
  drop?(): Promise<void>;
  /**
   * Tries the app's own tool the seed item names. A READ tool is called once (read-only, same site, no sign-in); a CHANGE tool is never called,
   * it only comes back as a way to save (a run asks the owner first). `why` says in plain words why there is no way. Undefined: this session has no
   * way to reach the app's tools.
   */
  tool?(item: SeedItem): Promise<{ way?: ToolWay; data?: unknown; why?: string } | undefined>;
  /** A read-only call of the tool or API the seed item names; undefined when this session cannot make one. Never called for an item that changes data. */
  read?(item: SeedItem): Promise<{ data?: unknown } | undefined>;
  /** Receives address vocabulary entries learned when pressing a control changed the address. */
  onVocab?(entries: AddressVocabEntry[]): void;
  /** The site's saved state, copied before anything is pressed and put back when the pass ends. Absent: this session cannot reach it. */
  savedState?: SiteStateKeeper;
}

/** A skill the app already has, and how its test run went. A feature or ability a WORKING skill covers is skipped. */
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
  /** The skills the app already has with their test status (the pass works first on what has no working skill). */
  known?: readonly KnownSkill[];
  /** Waits this long (ms); default a real timer. */
  sleep?: (ms: number) => Promise<void>;
  /** The pause between the two looks that say the page is ready (default 1000 ms; 0 in tests). */
  readyGapMs?: number;
  /** The longest wait for a page to be ready after a fresh load (default 15000 ms). */
  readyMaxMs?: number;
  /** What the app's exploring skill says to do with each item (order, ways left to try, items to leave alone). Absent: every item, every way. */
  plan?: ExplorePlan;
  /** Called once per exploring try (no page text, no typed value, no URL path or query). */
  onTry?: (t: ExploreTry) => void;
}

export interface ObjectiveResult extends SweepResult {
  /** Objectives whose saved skill was updated instead of a new one added. */
  updated: string[];
  /** Existing clean working skills kept untouched because the new candidate did not test better. */
  kept?: string[];
  /** Plain-word duel summaries explaining why each kept working skill stayed untouched. */
  keptSummary?: string[];
  /** The objectives saved with the app's own tool as their first way (new or updated), each with how it runs, in plain words. */
  viaTool: Array<{ name: string; words: string }>;
  /** What was left alone because a working skill already covers it (the feature, and the skill's name). */
  alreadyCovered: Array<{ name: string; skill: string }>;
  /** Presses that change the whole app (language, layout, theme, units, panel size): tried once per kind, and whether each was put back. */
  appWide: Array<{ kind: AppWideKind; name: string; restored: boolean }>;
  /** The presses that could not be put back (the app may still be changed). Exploring stops at the first. */
  appChanged: string[];
  /** Names the start view showed at the start that it does not show at the end. */
  startViewMissing: string[];
  /** How many features were really pressed (a press that was made, saved or not), and how many were still waiting when the time ran out. */
  tried: number;
  untried: number;
  /** Per item what this run did (the way used, the outcome, presses spent): what the exploring journal records. */
  trail: ItemTrail[];
  /**
   * The items (with the exploring skill's plan) that a saved WORKING skill covers: nothing was pressed for them; the wiring runs each
   * skill's own saved test after the pass (mergeRechecks puts the results in the trail). They are also in alreadyCovered, as before.
   */
  rechecks: Array<{ name: string; kind: "ability" | "feature"; skill: string }>;
}

/** Works down the seed list, then the visible features, then the item cards: one objective, one done-check, one skill each. Never throws: a failed objective is skipped with its reason. */
export async function exploreObjectives(o: ObjectiveOptions): Promise<ObjectiveResult> {
  const s = o.surface;
  const run = newRun(o);
  // The journal's "covered" is checked against the skills saved NOW; a plan built without them gets the ones this pass was given
  if (o.plan && o.known && !o.plan.ctx.known) o.plan.ctx.known = new Map(o.known.map((k) => [itemKey(k.name), k.status]));
  // Before the first press (a session that already took its copy keeps that one)
  await s.savedState?.keep();
  // The names the start view shows now, to be checked again at the end
  const startNames = o.features.pending().filter((f) => (f.path ?? []).length === 0 && f.url === run.startPage);
  const seedItems = o.seed?.items ?? [];
  await seedPass(run, seedItems);
  await featurePass(run, seedItems);
  await itemCardPass(run, seedItems);

  // Every saved setting the presses changed (open panels, switched layers) is put back before the start view is checked
  if (s.savedState && !(await s.savedState.putBack())) run.skipped.push({ ...SAVED_STATE_NOT_PUT_BACK });
  return finish(run, seedItems, await missingAtStart(run, startNames));
}

/** The start view must still show the names it showed at the start (a press may have changed the app for good). */
async function missingAtStart(run: ExploreRun, startNames: readonly Feature[]): Promise<string[]> {
  const s = run.o.surface;
  const missing: string[] = [];
  if (startNames.length === 0) return missing;
  try {
    run.o.features.loaded();
    await s.act({ kind: "navigate", url: run.startPage! }).catch(() => undefined);
    await s.drop?.().catch(() => undefined);
    const v = await run.ready();
    for (const f of startNames) if (!/\d{2,}/.test(f.name) && !controlOn(v, f)) missing.push(f.name);
  } catch {
    // a look that fails says nothing about the app
  }
  if (missing.length > 0) run.skipped.push({ name: "the app's start view", why: `at the end it no longer shows ${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}: something I pressed may have changed the app (for example its language or layout); please check it` });
  return missing;
}

/** The result of a run, with the closing message. */
function finish(run: ExploreRun, seedItems: readonly SeedItem[], startViewMissing: string[]): ObjectiveResult {
  const { saved, updated, kept, keptSummary, keptTrail, viaTool, alreadyCovered, rechecks, appWide, appChanged, tried, untried, skipped, timeUp, coverage } = run;
  const head = objectiveMessage(saved, updated, kept, keptSummary);
  const tail = skipped.length === 0 ? "I went through every objective I found; nothing skipped." : `${skippedMessage(skipped, timeUp)} Ask me to explore again to cover them.`;
  const toolLine = viaTool.length === 0 ? "" : ` ${viaTool.length === 1 ? "One skill uses" : `${viaTool.length} skills use`} the app's own tools, not clicks: ${viaTool.map((v) => `${v.name} (${v.words.replace(/^uses the app's own tools? /, "")})`).join("; ")}.`;
  const coveredLine = alreadyCovered.length === 0 ? "" : ` Already covered by a working skill, so I left ${alreadyCovered.length === 1 ? "it" : "them"} alone: ${alreadyCovered.slice(0, 8).map((a) => `${a.name} (by ${a.skill})`).join("; ")}${alreadyCovered.length > 8 ? `; and ${alreadyCovered.length - 8} more` : ""}.`;
  const appLine = appWide.length === 0 ? "" : ` I tried ${appWide.length === 1 ? "one choice" : `${appWide.length} choices`} that change how the whole app looks or reads, once per kind, and ${appWide.every((a) => a.restored) ? `put ${appWide.length === 1 ? "it" : "them"} back` : "put back what I could"}: ${appWide.map((a) => `${APP_WIDE_WORDS[a.kind].choice} (${a.name})`).join("; ")}. I kept no skill for ${appWide.length === 1 ? "it" : "them"}, because a test run would change the app again.`;
  const changedLine = appChanged.length === 0 ? "" : ` I could not put ${appChanged.join(", ")} back, so the app may still look or read differently: please check it. I stopped exploring there.`;
  // What this run did, per item, for the exploring journal (seed items from their coverage rows, features as they were pressed)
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
  const rawTrail: ItemTrail[] = [...seedTrail, ...run.featureTrail];
  const trail =
    keptTrail.size === 0
      ? rawTrail
      : rawTrail.map((t) => (t.outcome === "covered" && !t.skipped && t.skill && keptTrail.has(t.skill) ? { ...t, kept: true } : t));
  return {
    saved,
    updated,
    ...(kept.length > 0 ? { kept } : {}),
    ...(keptSummary.length > 0 ? { keptSummary } : {}),
    viaTool,
    alreadyCovered,
    rechecks,
    appWide,
    appChanged,
    startViewMissing,
    tried,
    untried,
    trail,
    skipped,
    timeUp,
    coverage: sortCoverageMostUsefulFirst(coverage, seedItems),
    message: `${head}${toolLine}${coveredLine}${appLine}${changedLine} ${tail}`,
  };
}

/** Plain-word summary line when existing clean working skills won the duel and stayed untouched. */
export function keptMessage(kept: readonly string[], keptSummary: readonly string[] = []): string {
  if (keptSummary.length === kept.length && keptSummary.length > 0) return keptSummary.join(" ");
  if (keptSummary.length > 0) return `${keptSummary.join(" ")} Kept ${kept.length} working ${kept.length === 1 ? "skill" : "skills"} as-is: ${kept.join(", ")}.`;
  return `Kept ${kept.length === 1 ? "one working skill" : `${kept.length} working skills`} as-is: ${kept.join(", ")}.`;
}

function objectiveMessage(saved: readonly string[], updated: readonly string[], kept: readonly string[], keptSummary: readonly string[]): string {
  const parts: string[] = [];
  if (saved.length > 0 || (updated.length === 0 && kept.length === 0)) {
    parts.push(sweepMessage(saved, [], false).replace(/ I went through every clickable feature I found; nothing skipped\.$/, ""));
  }
  if (updated.length > 0) {
    parts.push(`I updated ${updated.length === 1 ? "one skill I already had" : `${updated.length} skills I already had`} (same objective, so no copy): ${updated.join(", ")}.`);
  }
  if (kept.length > 0) {
    parts.push(keptMessage(kept, keptSummary));
  }
  return parts.join(" ");
}
