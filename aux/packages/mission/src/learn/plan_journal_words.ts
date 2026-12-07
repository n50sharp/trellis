// R158 (Kheira v1.0.13, CHANGELOG R158): the planner journal's plain helpers, shared by the planner (plan/turn.ts), the step check on the
// machine that runs a step (runner/run.ts) and the journal itself (plan_journal.ts). Nothing here reads a file or names an app.
//   - a step's way (command + inputs / skill / agent on the page), its key and its plain words;
//   - when two steps are about the same goal (sameGoal);
//   - which page lines are about a step (pageLinesFor), which done-when words the page did not show (missingWords);
//   - learnedShown: the page shows a step done the way the app showed it before (R153: "Live Flights: FALLBACK" with a live count is on,
//     whatever the count is now; a position readout within 0.1 degree is the same place);
//   - lessonText: one lesson in the owner's words.
// Goal words are kept the way explore_skill.ts itemKey keeps an item's name (lower case, a trailing plural s dropped); it is not imported
// from there so the runner does not load the skill-file chain.

import { commandOf } from "../plan/command_step.ts";
import { learnedShowsOf, wordsOf, type LearnedShows } from "../runner/steps.ts";

export { learnedShowsOf };
export type { LearnedShows };

export type PlanWay = { kind: "command" | "skill"; name: string; inputs: Record<string, string> } | { kind: "agent" };

export interface WayLesson {
  id: string;
  kind: "way";
  goal: string;
  way: PlanWay;
  worked: number;
  failed: number;
  fails_in_row: number;
  why?: string;
  /** R171: how many of `worked` were confirmed with the app's own check of a place step (R168 on); absent before R171. */
  checked?: number;
  updated_at: string;
}

export interface WordsLesson {
  id: string;
  kind: "words";
  goal: string;
  /** The done-when that was refused. */
  want: string;
  /** Its words the app did not show. */
  missing: string[];
  /** What the page showed about the step instead (a few lines). */
  shown: string[];
  refused: number;
  /** Strong enough to send a plan back that words a done-when this way again. */
  sure: boolean;
  /** The owner (Skip, "This was done") or the runner (went on with doubt) took `shown` as the step done. */
  accepted?: "skip" | "doubt" | "owner";
  updated_at: string;
}

export interface NoteLesson {
  id: string;
  kind: "note";
  text: string;
  seen: number;
  updated_at: string;
}

/** R171: what the owner said about the app (a plan change, an Agent Chat instruction): the planner's top lesson for it. */
export interface OwnerLesson {
  id: string;
  kind: "owner";
  text: string;
  from: "change" | "chat";
  updated_at: string;
}

export type PlanLesson = WayLesson | WordsLesson | NoteLesson | OwnerLesson;

/** The lessons of one app as the planner reads them (PlanContext.planner_lessons). */
export interface AppLessons {
  app: string;
  app_name?: string;
  lessons: PlanLesson[];
}

export const clip = (s: string, n: number): string => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// ---- ways and goals -----------------------------------------------------------------------------------------------------------------

/** The way a planned step names (its way_hint, or the command the runner carries). */
export function wayOfStep(step: { way_hint?: unknown; command?: { name: string; inputs: Record<string, string> } }): PlanWay {
  const command = step.command ?? commandOf(step.way_hint);
  if (command) return { kind: "command", name: command.name, inputs: { ...command.inputs } };
  const h = step.way_hint;
  if (h && typeof h === "object" && typeof (h as { skill?: unknown }).skill === "string") {
    const o = h as { skill: string; inputs?: Record<string, unknown> };
    const inputs: Record<string, string> = {};
    for (const [k, v] of Object.entries(o.inputs ?? {})) if (typeof v === "string" || typeof v === "number") inputs[k] = String(v);
    return { kind: "skill", name: o.skill, inputs };
  }
  return { kind: "agent" };
}

export const wayKey = (w: PlanWay): string => (w.kind === "agent" ? "agent" : `${w.kind}:${w.name.toLowerCase()}`);

const inputsText = (inputs: Record<string, string>): string =>
  Object.entries(inputs)
    .filter(([, v]) => v !== "")
    .slice(0, 6)
    .map(([k, v]) => `${k}="${clip(v, 40)}"`)
    .join(", ");

/** A way in plain words. */
export function wayText(w: PlanWay): string {
  if (w.kind === "agent") return "the agent working on the page";
  const inputs = inputsText(w.inputs);
  return `the ${w.kind === "command" ? "app command" : "skill"} "${w.name}"${inputs ? ` with ${inputs}` : ""}`;
}

/** The way_hint a plan writes for a way ("command:<name>" for an app command). */
export function wayHintOf(w: PlanWay): string {
  if (w.kind === "agent") return '"agent"';
  return JSON.stringify({ skill: w.kind === "command" ? `command:${w.name}` : w.name, inputs: w.inputs });
}

const GOAL_STOP = new Set(
  "the a an and or of to in on at is are it its this that with for from by as into onto via app apps step steps so then than when while be been now there their page".split(" "),
);

/** The content words of a goal: lower case, no punctuation, a trailing plural s dropped (as explore_skill.ts itemKey). */
export function goalWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !GOAL_STOP.has(w))
    .map((w) => (w.length > 3 && w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w));
  return [...new Set(words)];
}

/** Two steps are about the same goal: they share at least two content words and half of the shorter one's (one word: that word). */
export function sameGoal(a: string, b: string): boolean {
  const x = goalWords(a);
  const y = new Set(goalWords(b));
  if (x.length === 0 || y.size === 0) return false;
  const hits = x.filter((w) => y.has(w)).length;
  const small = Math.min(x.length, y.size);
  return small === 1 ? hits === 1 : hits >= 2 && hits * 2 >= small;
}

// ---- what the page showed ----------------------------------------------------------------------------------------------------------

const POSITION = /\b\d{1,3}(?:\.\d+)?\s*°?\s*[NS]\b[\s,]*\d{1,3}(?:\.\d+)?\s*°?\s*[EW]\b|-?\d{1,3}\.\d{2,}\s*[,;/ ]\s*-?\d{1,3}\.\d{2,}/;
const PLACE_WORDS = /\b(map|view|place|position|location|airport|city|fly|flies|in view|cent(?:er|re)d?|readout)\b/i;
const PAGE_LINES = 5;
const LINE_CHARS = 140;

/**
 * The page lines about a step (its names and words, and a position line for a place step), at most five; titles and addresses left out.
 * A line with a number next to one of the done-when's words is kept too: "76 aircraft" is the count a layer step's state rests on (R153).
 */
export function pageLinesFor(spec: { instruction: string; done_when: string }, page: readonly string[]): string[] {
  const { exact, names, plain } = wordsOf(`${spec.done_when}. ${spec.instruction}`);
  const strong = [...names, ...exact.filter((w) => w !== "ON" && w !== "OFF")].map((w) => w.toLowerCase());
  // one stem per word ("layer" and "layers" are one word), so a heading that repeats it does not score twice
  const weak = [...new Set(plain.filter((w) => w.length >= 5).map((w) => (w.endsWith("s") && !w.endsWith("ss") ? w.slice(0, -1) : w)))];
  const place = PLACE_WORDS.test(spec.done_when);
  const scored = page
    .filter((l) => !/^\s*(page|address)\b/i.test(l) && l.trim() !== "")
    .map((l, i) => {
      const low = l.toLowerCase();
      const words = weak.filter((w) => low.includes(w)).length;
      const score = strong.filter((w) => low.includes(w)).length * 2 + words + (words > 0 && /\d/.test(l) ? 1 : 0) + (place && POSITION.test(l) ? 3 : 0);
      return { l: clip(l, LINE_CHARS), score, i };
    })
    .filter((x) => x.score >= 2);
  scored.sort((a, b) => b.score - a.score || a.i - b.i);
  return [...new Set(scored.map((x) => x.l))].slice(0, PAGE_LINES);
}

/** The done-when's names, quoted phrases and ON/OFF states the page does not show. */
export function missingWords(doneWhen: string, page: readonly string[]): string[] {
  const { exact, names } = wordsOf(doneWhen);
  const lines = page.join("\n");
  const low = lines.toLowerCase();
  const shown = (w: string): boolean => {
    if (w === "ON" || w === "OFF") return new RegExp(`\\b${w}\\b`).test(lines) || new RegExp(`\\[${w.toLowerCase()}\\]`, "i").test(lines);
    return low.includes(w.toLowerCase());
  };
  return [...new Set([...exact, ...names].filter((w) => !shown(w)))].slice(0, 6);
}

/** True when the text asks for the word as the page would have to show it (ON/OFF as a capital state word, other words in any case). */
export function asksFor(text: string, word: string): boolean {
  if (word === "ON" || word === "OFF") return new RegExp(`\\b${word}\\b`).test(text);
  const w = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![a-z0-9])${w}(?![a-z0-9])`, "i").test(text);
}

type Token = { word: string } | { num: number; coord: boolean };
const TOKEN_STOP = new Set("the a an and or of to in at is it its by as for with from".split(" "));

function tokensOf(line: string): Token[] {
  const out: Token[] = [];
  for (const m of line.matchAll(/(-?\d+(?:\.\d+)?)(\s*°?\s*[NSEW]\b)?|([A-Za-z]{2,})/g)) {
    if (m[3]) {
      const w = m[3].toLowerCase();
      if (!TOKEN_STOP.has(w)) out.push({ word: w });
      continue;
    }
    const raw = m[1]!;
    const frac = raw.split(".")[1]?.length ?? 0;
    out.push({ num: Number(raw), coord: Boolean(m[2]) || frac >= 2 });
  }
  return out;
}

/**
 * One learned line matches a page line: every word of it is there, every position is within 0.1 of one there, and any other number
 * (a count that changes: 76 then 69 aircraft) only needs some number there.
 */
export function lineMatches(learned: string, line: string): boolean {
  const want = tokensOf(learned);
  if (!want.some((t) => "word" in t)) return false;
  const have = tokensOf(line);
  const words = new Set(have.flatMap((t) => ("word" in t ? [t.word] : [])));
  const nums = have.flatMap((t) => ("num" in t ? [t] : []));
  return want.every((t) => ("word" in t ? words.has(t.word) : t.coord ? nums.some((n) => Math.abs(n.num - t.num) <= 0.1 + 1e-9) : nums.length > 0));
}

/** R158 / R153: the page shows the step done the way the app showed it before (a learned state): the matching page lines, else undefined. */
export function learnedShown(learned: readonly LearnedShows[] | undefined, page: readonly string[]): string | undefined {
  const body = page.filter((l) => !/^\s*page\b/i.test(l));
  for (const l of learned ?? []) {
    const shows = l.shows.filter((s) => tokensOf(s).some((t) => "word" in t)).slice(0, 3);
    if (shows.length === 0) continue;
    const hits = shows.map((s) => body.find((line) => lineMatches(s, line)));
    if (hits.every(Boolean)) return clip(hits.join("; "), 160);
  }
  return undefined;
}

// ---- lessons in words ---------------------------------------------------------------------------------------------------------------

/** R171: a place, search or show goal (where a skill's own run once said "done" from an open suggestion list, before R168). */
export const PLACE_GOAL = /\b(?:in view|into view|zoom\w*|go to|fly|flies|search\w*|locat\w*|place|cent(?:er|re)d?|on the map|show\w*)\b/i;

/**
 * R171: the times a way worked that the planner may build on. A skill on a place step was "confirmed (skill)" from its own run before R168
 * (an open suggestion list counted, the map never moved): only the tries confirmed since the strict check count (`checked`).
 */
export function trustedWorked(l: WayLesson): number {
  if (l.way.kind !== "skill" || !PLACE_GOAL.test(l.goal)) return l.worked;
  return Math.min(l.worked, l.checked ?? 0);
}

/** One lesson in plain words (what the owner reads and the planner is told). */
export function lessonText(l: PlanLesson): string {
  if (l.kind === "note") return l.text;
  if (l.kind === "owner") return `${l.from === "change" ? "the owner changed a plan" : "the owner said"}: "${clip(l.text, 400)}"`;
  if (l.kind === "way") {
    if (l.worked > 0 && trustedWorked(l) === 0) {
      return `${wayText(l.way)} was marked done for "${clip(l.goal, 90)}" ${l.worked} time${l.worked === 1 ? "" : "s"} by its own run, before the app's place check was strict: not proof that it works, do not give it as way_hint${l.failed ? ` (failed ${l.failed})` : ""}`;
    }
    if (l.worked > 0) return `for "${clip(l.goal, 90)}" use ${wayText(l.way)}: it worked ${l.worked} time${l.worked === 1 ? "" : "s"}${l.failed ? `, failed ${l.failed}` : ""}`;
    return `${wayText(l.way)} failed for "${clip(l.goal, 90)}" (${l.failed} time${l.failed === 1 ? "" : "s"})${l.why ? `: ${clip(l.why, 120)}` : ""}`;
  }
  const missing = l.missing.map((w) => `"${w}"`).join(", ");
  const shown = l.shown.slice(0, 2).join("; ");
  if (l.accepted) return `the app shows "${clip(l.goal, 80)}" done as: ${shown || "(nothing read)"}; it does not show ${missing}, so never ask for that in done_when`;
  return `the app did not show ${missing} for "${clip(l.goal, 80)}" (refused ${l.refused} time${l.refused === 1 ? "" : "s"}); it showed: ${shown || "(nothing read)"}`;
}

/** Two app keys name the same app: equal, or the same web origin. */
export function sameOrigin(a: string, b: string): boolean {
  if (a === b) return true;
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
}
