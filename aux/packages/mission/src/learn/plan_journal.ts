// R158 (Kheira v1.0.13, CHANGELOG R158, Cheng 7 Dec: "The planner need to have skill to learn and improve on how he craft what work and
// what does not as well"): the planner learns from every mission step what worked and what failed, per app, and reads it for the next plan.
//
// One planner skill per app on the machine that plans (the overlord): <stateDir>/planner/plan-<app>/SKILL.md (the lessons in plain words)
// and references/journal.json (the step journal and the lessons, read back exactly). It is kept OUT of the skills folder on purpose:
// deleting all learned skills (learn/delete_all.ts), sharing and the curator never touch it; only the owner's own Delete on a lesson, or
// "delete all planner lessons" (PlanJournalStore.clear), removes lessons.
//
// What is recorded (recordTry): after every once step ends (confirmed, confirmed with doubt, refused and paused, skipped by the owner,
// stopped by the owner, blocked because nobody answered the paused question),
// the step words, the way planned (the app's command with its inputs, a skill, or the agent on the page), the done-when, the outcome and
// the page lines about the step. Lessons (plan_journal_words.ts):
//   way    "for <goal> use <way>: it worked N times" / "<way> failed for <goal>: <why>"; a way that worked and then fails twice in a row
//          is dropped (DROP_AFTER).
//   words  the done-when asked for words the app did not show (missing) while it showed <shown>. Once sure (refused twice, the agent said
//          it did the step or that the app never shows it, the owner took the page as done by Skip or "This was done", or the step went
//          on with doubt) a plan that words a done-when that way again is sent back. Once accepted, <shown> is the app's own way of showing
//          that step done: the step check accepts it (learnedShown, sent in the task body as steps_meta done_shows).
//   note   "clear the app's first-run screen first" (the agent said such an overlay was in the way).
// R158b: a step the owner stopped is an entry only (neither worked nor failed: the owner ended it, the way was not judged); a blocked end
// (the paused question timed out) is the refusal, counted once (the refused try that asked the question already counted it). An owner Retry is
// balanced like a Skip: when the same step then ends confirmed in the same run, the refusal that asked the question is taken back from the
// way that did it (the retry pattern is the lesson), so the lesson reads "worked 1", not "worked 1, failed 1".
//
// Taken from Kheira's own explore journal (learn/explore_skill.ts, D110a): one skill per app with references/journal.json, an item's
// key the same under every spelling, GAVE_UP_AFTER = 2 as the "failed twice" rule, and the SKILL.md frontmatter flag that keeps it off
// the learned-skill list. Taken from Hermes Agent (MIT, Nous Research):
//   agent/background_review.py _LESSON_LAYER_BLOCK / _DO_NOT_CAPTURE_BLOCK: "the same lesson learned twice is ONE rule" (a lesson is
//     keyed, a repeat raises its count); no negative claim from one transient failure (a words lesson only sends a plan back once sure);
//     "if retrying worked, the lesson is the retry pattern" (a refused way the owner then accepted is not counted as failed); an
//     unresolved failure is never written up as a way to use (only confirmed ways become "use" lessons);
//   agent/learning_mutations.py delete_node: the owner deletes one lesson by an id that is a fingerprint of what it is about, so a list
//     that shifted under the owner still deletes the lesson they clicked.
// pi: nothing fits (its packages hold provider and agent-loop code, no journal or lesson store).

import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  clip,
  goalWords,
  lessonText,
  missingWords,
  PLACE_GOAL,
  sameGoal,
  sameOrigin,
  trustedWorked,
  wayKey,
  wayOfStep,
  wayText,
  type LearnedShows,
  type NoteLesson,
  type OwnerLesson,
  type PlanLesson,
  type PlanWay,
  type WayLesson,
  type WordsLesson,
} from "./plan_journal_words.ts";

export const PLAN_PREFIX = "plan-";
export const PLAN_JOURNAL_FILE = "references/journal.json";
/** A way that worked is dropped when it then fails this many times in a row. */
export const DROP_AFTER = 2;
/** The words the "delete every planner lesson" call needs. */
export const CLEAR_PLANNER_CONFIRM = "delete all planner lessons";
const ENTRIES_KEPT = 80;
const SEEN_KEPT = 600;
const LESSONS_KEPT = 40;
const DROPPED_KEPT = 20;
const PAGE_KEPT = 5;

export type TryOutcome = "confirmed" | "doubt" | "refused" | "skipped" | "stopped" | "blocked";

/** What one ended step tells the planner. The runner sends it as `step_try` on the step's chat line (task.progress). */
export interface StepTry {
  mission_id: string;
  task_id: string;
  /** The task run, so a step retried in a later run is a new try. */
  run_id?: string;
  step: number;
  /** The how-many-th end of this step in this run (a step refused twice is two tries). */
  seq?: number;
  /** The app's origin (or desktop app id): the journal key. */
  app: string;
  app_name?: string;
  instruction: string;
  goal: string;
  done_when: string;
  way: PlanWay;
  /** The way that ended the step (or the last one tried). */
  used: "skill" | "direct" | "agent" | "none";
  tried: string[];
  outcome: TryOutcome;
  evidence: string;
  /** The page lines about the step when it ended (pageLinesFor). */
  page?: string[];
  /** The agent's own answer, clipped. */
  said?: string;
  /** R158b: the way keys whose failure of this refused try a later confirmed end of the same step (an owner Retry) took back. */
  taken_back?: string[];
  at: string;
}

export interface PlanJournal {
  v: 1;
  app: string;
  app_name?: string;
  updated_at: string;
  entries: StepTry[];
  lessons: PlanLesson[];
  /** Keys of the tries already recorded (a try can reach the overlord on more than one path). */
  seen: string[];
  /** Lessons dropped because their way kept failing (shown to the owner). */
  dropped: Array<{ id: string; text: string; at: string }>;
}

export const emptyPlanJournal = (app: string, nowIso: string): PlanJournal => ({ v: 1, app, updated_at: nowIso, entries: [], lessons: [], seen: [], dropped: [] });

/** Hermes learning_mutations.py: an id that is a fingerprint of what the lesson is about. */
const idOf = (...parts: string[]): string => createHash("sha256").update(parts.join("\u0000")).digest("hex").slice(0, 12);
const goalId = (goal: string): string => goalWords(goal).sort().join(" ");

export function parsePlanJournal(text: string | undefined, app: string, nowIso: string): PlanJournal {
  if (!text) return emptyPlanJournal(app, nowIso);
  try {
    const v = JSON.parse(text) as Partial<PlanJournal>;
    if (v && v.v === 1 && Array.isArray(v.lessons)) {
      const j = { ...emptyPlanJournal(app, nowIso), ...v, app: typeof v.app === "string" && v.app ? v.app : app } as PlanJournal;
      // C15: a journal written before keeps its copies until it is read again
      if (Array.isArray(j.dropped)) j.dropped = keepOnePerLesson(j.dropped);
      return j;
    }
  } catch {
    // a journal that cannot be read starts again
  }
  return emptyPlanJournal(app, nowIso);
}

/** The key that makes a try count once, whichever path brought it. */
export const tryKey = (t: Pick<StepTry, "mission_id" | "task_id" | "run_id" | "step" | "outcome" | "seq">): string =>
  `${t.mission_id}/${t.task_id}/${t.run_id ?? ""}/${t.step}/${t.outcome}/${t.seq ?? 1}`;

const STEP_DONE_YES = /step done\s*:[\s*_]*yes\b/i;
const SAYS_NOT_SHOWN = /\b(?:never|does ?n[o']t|do ?n[o']t|won'?t|will not|cannot|can'?t)\s+(?:\w+\s+){0,3}(?:prints?|shows?|writes?|spells?|names?|displays?)\b/i;
const OVERLAY = /\b(welcome|first[- ]?(?:launch|run|start)|choose your mode|onboarding)\b[^.]{0,60}?\b(overlay|modal|flow|prompt|dialog|screen|popup|pop-up)\b/i;

function wayLesson(j: PlanJournal, goal: string, way: PlanWay, at: string): WayLesson {
  const key = wayKey(way);
  let l = j.lessons.find((x): x is WayLesson => x.kind === "way" && wayKey(x.way) === key && sameGoal(x.goal, goal));
  if (!l) {
    l = { id: idOf("way", goalId(goal), key), kind: "way", goal: clip(goal, 200), way, worked: 0, failed: 0, fails_in_row: 0, updated_at: at };
    j.lessons.push(l);
  }
  if (way.kind !== "agent") l.way = way; // the newest inputs that were used
  return l;
}

const missKey = (missing: string[]): string => missing.map((w) => w.toLowerCase()).sort().join("|");

function wordsLesson(j: PlanJournal, t: StepTry, missing: string[], shown: string[]): WordsLesson {
  const goal = t.goal || t.instruction;
  const key = missKey(missing);
  let l = j.lessons.find((x): x is WordsLesson => x.kind === "words" && missKey(x.missing) === key && sameGoal(x.goal, goal));
  if (!l) {
    l = { id: idOf("words", goalId(goal), key), kind: "words", goal: clip(goal, 200), want: clip(t.done_when, 200), missing, shown, refused: 0, sure: false, updated_at: t.at };
    j.lessons.push(l);
  }
  if (shown.length > 0) l.shown = shown;
  l.updated_at = t.at;
  return l;
}

function drop(j: PlanJournal, l: PlanLesson, at: string, why: string): void {
  j.lessons = j.lessons.filter((x) => x !== l);
  j.dropped = keepOnePerLesson([{ id: l.id, text: `${lessonText(l)} (dropped: ${why})`, at }, ...j.dropped]).slice(0, DROPPED_KEPT);
}

/**
 * v1.1.0 C15 (docs/78-v110-design.md 5.4 point 5): the dropped list keeps one entry per lesson id, the newest (the list is
 * newest first), so a way that is learned and dropped again does not fill the list with copies.
 */
export function keepOnePerLesson<T extends { id: string }>(dropped: readonly T[]): T[] {
  const seen = new Set<string>();
  return dropped.filter((d) => (seen.has(d.id) ? false : (seen.add(d.id), true)));
}

function wayFailed(j: PlanJournal, goal: string, way: PlanWay, why: string, at: string): string[] {
  const l = wayLesson(j, goal, way, at);
  l.failed++;
  l.fails_in_row++;
  l.why = clip(why, 160);
  l.updated_at = at;
  if (l.worked > 0 && l.fails_in_row >= DROP_AFTER) {
    drop(j, l, at, `it failed ${l.fails_in_row} times in a row after it was learned`);
    return [`dropped ${wayText(l.way)} for "${clip(l.goal, 80)}": it failed twice in a row`];
  }
  return [`${wayText(way)} failed for "${clip(goal, 80)}"`];
}


/** The failures one refused try counted: the planned way, and the agent when it was tried after a planned app way (see recordTry). */
const failedWays = (e: Pick<StepTry, "way" | "tried">): PlanWay[] => [e.way, ...(e.way.kind !== "agent" && e.tried.includes("agent") ? [{ kind: "agent" } as PlanWay] : [])];

/** Takes one failure back from a way lesson (the owner went on, or a Retry then did it); a lesson left with nothing counted is removed. */
function takeBack(j: PlanJournal, goal: string, way: PlanWay): void {
  const l = j.lessons.find((x): x is WayLesson => x.kind === "way" && wayKey(x.way) === wayKey(way) && sameGoal(x.goal, goal));
  if (!l || l.failed <= 0) return;
  l.failed--;
  l.fails_in_row = Math.max(0, l.fails_in_row - 1);
  if (l.failed === 0) delete l.why;
  if (l.worked === 0 && l.failed === 0) j.lessons = j.lessons.filter((x) => x !== l);
}

/** The same step of the same run (an owner Retry runs it again in the run). */
const sameStepRun = (a: StepTry, b: StepTry): boolean => a.mission_id === b.mission_id && a.task_id === b.task_id && (a.run_id ?? "") === (b.run_id ?? "") && a.step === b.step;

/**
 * R158b: the step just ended confirmed (or with doubt) by `did` after the owner's Retry: the refused tries of this step in this run counted
 * `did` as failed, which it was not (the retry worked). Takes those failures back, once each. A failure of another way stays: it did fail.
 */
function balanceRetry(j: PlanJournal, t: StepTry, did: PlanWay, goal: string): void {
  for (const e of j.entries) {
    if (e.outcome !== "refused" || !sameStepRun(e, t)) continue;
    const key = wayKey(did);
    for (const w of failedWays(e)) {
      if (wayKey(w) !== key || (e.taken_back ?? []).includes(key)) continue;
      takeBack(j, goal, w);
      e.taken_back = [...(e.taken_back ?? []), key];
    }
  }
}

/**
 * Records one ended step in the app's journal and updates its lessons. Returns what was learned in plain words (empty for a try seen
 * before: the same try may arrive on the chat line and with the task's end, and counts once).
 */
export function recordTry(j: PlanJournal, t: StepTry): string[] {
  const key = tryKey(t);
  if (j.seen.includes(key)) return [];
  j.seen = [...j.seen, key].slice(-SEEN_KEPT);
  j.entries = [...j.entries, { ...t, page: (t.page ?? []).slice(0, PAGE_KEPT), ...(t.said ? { said: clip(t.said, 400) } : {}) }].slice(-ENTRIES_KEPT);
  j.updated_at = t.at;
  if (t.app_name) j.app_name = t.app_name;
  const goal = t.goal || t.instruction;
  const learned: string[] = [];
  const page = t.page ?? [];
  if ((t.outcome === "confirmed" || t.outcome === "doubt") && t.used !== "none") {
    // the way that did it worked; a planned app way the runner went past failed first (the retry pattern is the lesson)
    const did: PlanWay = t.used === "agent" ? { kind: "agent" } : t.way;
    balanceRetry(j, t, did, goal);
    if (did.kind !== "agent" || t.way.kind === "agent" || t.tried.length > 1) {
      const l = wayLesson(j, goal, did, t.at);
      l.worked++;
      // R171: a place step a skill confirmed now passed the app's own place check (R168): this one is trusted (trustedWorked)
      if (did.kind === "skill" && PLACE_GOAL.test(goal)) l.checked = (l.checked ?? 0) + 1;
      l.fails_in_row = 0;
      l.updated_at = t.at;
      learned.push(`${wayText(did)} worked for "${clip(goal, 80)}"`);
    }
    if (t.used === "agent" && t.way.kind !== "agent" && t.tried.some((w) => w !== "agent")) learned.push(...wayFailed(j, goal, t.way, `the agent had to do it instead (${t.evidence})`, t.at));
  }
  // a blocked end (nobody answered the paused question) is the refusal when no refused try of this step in this run was heard (the runner
  // sends one with the question, so then it was counted there); a stopped end is neither: the owner ended the step, no way was judged
  const refusal = t.outcome === "refused" || (t.outcome === "blocked" && !j.entries.some((e) => e.outcome === "refused" && sameStepRun(e, t)));
  if (refusal) {
    learned.push(...wayFailed(j, goal, t.way, t.evidence, t.at));
    if (t.way.kind !== "agent" && t.tried.includes("agent")) wayFailed(j, goal, { kind: "agent" }, t.evidence, t.at);
  }
  if ((refusal || t.outcome === "skipped" || t.outcome === "doubt") && page.length > 0) {
    const missing = missingWords(t.done_when, page);
    if (missing.length > 0) {
      const l = wordsLesson(j, t, missing, page);
      if (refusal) l.refused++;
      if (t.outcome === "skipped" && l.accepted !== "owner") l.accepted = "skip";
      if (t.outcome === "doubt" && !l.accepted) l.accepted = "doubt";
      const said = t.said ?? "";
      l.sure = l.sure || l.refused >= 2 || Boolean(l.accepted) || STEP_DONE_YES.test(said) || SAYS_NOT_SHOWN.test(said);
      learned.push(lessonText(l));
    }
  }
  if (t.outcome === "skipped") {
    // the owner went on: the refusal before it was the check's words, not the way, so it is not held against the way
    const before = [...j.entries].reverse().find((e) => e.outcome === "refused" && e.mission_id === t.mission_id && e.task_id === t.task_id && e.step === t.step);
    if (before) takeBack(j, goal, before.way);
  }
  const overlay = OVERLAY.exec(t.said ?? "");
  if (overlay) {
    const id = idOf("note", overlay[1]!.toLowerCase());
    let n = j.lessons.find((x): x is NoteLesson => x.kind === "note" && x.id === id);
    if (!n) {
      n = { id, kind: "note", text: `clear the app's first-run screen ("${clip(overlay[0], 60)}") first: it was in the way of "${clip(goal, 80)}"`, seen: 0, updated_at: t.at };
      j.lessons.push(n);
      learned.push(n.text);
    }
    n.seen++;
    n.updated_at = t.at;
  }
  if (j.lessons.length > LESSONS_KEPT) {
    // the least used go first; a lesson the owner accepted is kept
    // R171: what the owner said is never pushed out by learned lessons
    const rank = (l: PlanLesson): number => (l.kind === "owner" ? 1e6 : l.kind === "words" ? (l.accepted ? 1000 : l.refused) : l.kind === "way" ? l.worked * 2 + l.failed : l.seen);
    j.lessons = [...j.lessons].sort((a, b) => rank(b) - rank(a) || b.updated_at.localeCompare(a.updated_at)).slice(0, LESSONS_KEPT);
  }
  return learned;
}

/** R171: at most this many owner lessons per app (the newest). */
const OWNER_KEPT = 12;

/**
 * R171: keeps what the owner said about the app (their plan changes and Agent Chat instructions for a mission of it) as owner lessons, each
 * once (the same words are one lesson, keyed like every lesson by a fingerprint). Returns how many were new.
 */
export function rememberOwnerSaid(j: PlanJournal, said: ReadonlyArray<{ text: string; from: "change" | "chat" }>, at: string): number {
  let added = 0;
  for (const s of said) {
    const text = clip(s.text ?? "", 400);
    if (!text) continue;
    const id = idOf("owner", text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim());
    if (j.lessons.some((l) => l.id === id)) continue;
    const lesson: OwnerLesson = { id, kind: "owner", text, from: s.from === "change" ? "change" : "chat", updated_at: at };
    j.lessons.push(lesson);
    added++;
  }
  const owner = j.lessons.filter((l): l is OwnerLesson => l.kind === "owner");
  if (owner.length > OWNER_KEPT) {
    const old = new Set(owner.slice(0, owner.length - OWNER_KEPT));
    j.lessons = j.lessons.filter((l) => !old.has(l as OwnerLesson));
  }
  if (added > 0) j.updated_at = at;
  return added;
}

/** The owner says a refused step's page was the step done ("This was done"): its words lesson becomes the app's way of showing it. */
export function acceptLesson(j: PlanJournal, id: string): boolean {
  const l = j.lessons.find((x): x is WordsLesson => x.kind === "words" && x.id === id);
  if (!l) return false;
  l.accepted = "owner";
  l.sure = true;
  return true;
}

export function deleteLesson(j: PlanJournal, id: string): boolean {
  const before = j.lessons.length + j.dropped.length;
  j.lessons = j.lessons.filter((l) => l.id !== id);
  j.dropped = j.dropped.filter((d) => d.id !== id);
  return j.lessons.length + j.dropped.length < before;
}

/**
 * The lessons a plan reads, best first: what the owner said (R171), ways that worked, the app's sure words, notes, the rest. R171: a way
 * whose "worked" is not trusted (a place step a skill confirmed before the strict check) goes with the rest.
 */
export function rankedLessons(j: Pick<PlanJournal, "lessons">): PlanLesson[] {
  const order = (l: PlanLesson): number =>
    l.kind === "owner" ? -1 : l.kind === "way" && trustedWorked(l) > 0 ? 0 : l.kind === "words" ? (l.sure ? 1 : 3) : l.kind === "note" ? 2 : 4;
  return [...j.lessons].sort((a, b) => order(a) - order(b) || b.updated_at.localeCompare(a.updated_at));
}

/** The learned ways the app shows a step like this one done (accepted words lessons of the same goal or done-when). */
export function learnedShowsFor(j: Pick<PlanJournal, "lessons">, step: { instruction: string; goal?: string; done_when?: string }): LearnedShows[] {
  const goal = step.goal || step.instruction;
  return j.lessons
    .filter((l): l is WordsLesson => l.kind === "words" && Boolean(l.accepted) && l.shown.length > 0 && (sameGoal(l.goal, goal) || sameGoal(l.want, step.done_when ?? "")))
    .slice(0, 3)
    .map((l) => ({ want: l.want, shows: l.shown.slice(0, 3) }));
}

const folderName = (app: string): string =>
  `${PLAN_PREFIX}${
    app
      .toLowerCase()
      .replace(/^[a-z]+:\/\//, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "app"
  }`;

/** SKILL.md of the planner skill: the lessons in plain words. planner_lessons: true keeps it off every learned-skill list. */
export function plannerSkillMd(j: PlanJournal): string {
  const name = j.app_name || j.app;
  const lines = rankedLessons(j).map((l) => `- ${lessonText(l)}`);
  return [
    "---",
    `name: ${folderName(j.app)}`,
    `description: ${JSON.stringify(`What the planner learned from earlier missions in ${name}: which ways worked, which failed, and how the app shows a step done.`)}`,
    "planner_lessons: true",
    `app: ${JSON.stringify(j.app)}`,
    `updated_at: ${j.updated_at}`,
    "---",
    "",
    `# Planning missions in ${name}`,
    "",
    ...(lines.length ? lines : ["- (nothing learned yet)"]),
    "",
  ].join("\n");
}

// ---- the store (one folder per app on the planning machine) -----------------------------------------------------------------------

export interface PlannerAppLessons {
  app: string;
  app_name?: string;
  lessons: Array<PlanLesson & { text: string }>;
  dropped: Array<{ id: string; text: string; at: string }>;
}

export class PlanJournalStore {
  readonly #dir: string;
  readonly #now: () => Date;

  constructor(dir: string, now: () => Date = () => new Date()) {
    this.#dir = dir;
    this.#now = now;
  }

  get dir(): string {
    return this.#dir;
  }

  read(app: string): PlanJournal {
    let text: string | undefined;
    try {
      text = fs.readFileSync(path.join(this.#dir, folderName(app), PLAN_JOURNAL_FILE), "utf8");
    } catch {
      text = undefined;
    }
    return parsePlanJournal(text, app, this.#now().toISOString());
  }

  write(j: PlanJournal): void {
    const folder = path.join(this.#dir, folderName(j.app));
    fs.mkdirSync(path.join(folder, "references"), { recursive: true });
    const file = path.join(folder, PLAN_JOURNAL_FILE);
    atomicWriteJsonSync(file, j, { space: 1 });
    fs.writeFileSync(path.join(folder, "SKILL.md"), plannerSkillMd(j));
  }

  /** Records one ended step; returns what was learned (empty when the try was seen before). */
  record(t: StepTry): string[] {
    if (!t.app) return [];
    const j = this.#find(t.app)[0] ?? this.read(t.app);
    if (j.seen.includes(tryKey(t))) return [];
    const learned = recordTry(j, t);
    this.write(j);
    return learned;
  }

  /** Every app's journal on this machine. */
  apps(): PlanJournal[] {
    let names: string[] = [];
    try {
      names = fs.readdirSync(this.#dir).filter((n) => n.startsWith(PLAN_PREFIX));
    } catch {
      return [];
    }
    const out: PlanJournal[] = [];
    for (const n of names) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(this.#dir, n, PLAN_JOURNAL_FILE), "utf8");
      } catch {
        continue; // a folder without a journal is not a planner skill
      }
      const j = parsePlanJournal(text, "", this.#now().toISOString());
      if (j.app) out.push(j);
    }
    return out;
  }

  #find(app: string): PlanJournal[] {
    return this.apps().filter((j) => sameOrigin(j.app, app));
  }

  /** The lessons of the given apps (every app when none is given), best first, each with its plain words. */
  lessonsFor(apps?: readonly string[]): PlannerAppLessons[] {
    const all = this.apps();
    const js = apps && apps.length > 0 ? all.filter((j) => apps.some((a) => sameOrigin(j.app, a))) : all;
    return js.map((j) => ({ app: j.app, ...(j.app_name ? { app_name: j.app_name } : {}), lessons: rankedLessons(j).map((l) => ({ ...l, text: lessonText(l) })), dropped: j.dropped }));
  }

  /** What the step check may accept for a planned step of this app (sent with the task as steps_meta done_shows). */
  learnedShows(app: string, step: { instruction: string; goal?: string; done_when?: string }): LearnedShows[] {
    return this.#find(app).flatMap((j) => learnedShowsFor(j, step)).slice(0, 3);
  }

  #change(app: string, fn: (j: PlanJournal) => boolean): boolean {
    for (const j of app ? this.#find(app) : this.apps()) {
      if (fn(j)) {
        j.updated_at = this.#now().toISOString();
        this.write(j);
        return true;
      }
    }
    return false;
  }

  /** Deletes one lesson (app may be empty: then every app is looked in). */
  remove(app: string, id: string): boolean {
    return this.#change(app, (j) => deleteLesson(j, id));
  }

  /** R171: keeps the owner's words about an app as its owner lessons; returns how many were new. */
  rememberOwner(app: string, said: ReadonlyArray<{ text: string; from: "change" | "chat" }>): number {
    if (!app || said.length === 0) return 0;
    const j = this.#find(app)[0] ?? this.read(app);
    const n = rememberOwnerSaid(j, said, this.#now().toISOString());
    if (n > 0) this.write(j);
    return n;
  }

  /** The owner's "This was done" on a words lesson. */
  accept(app: string, id: string): boolean {
    return this.#change(app, (j) => acceptLesson(j, id));
  }

  /** Deletes every planner lesson (only with the exact words: a stray call never does). Returns how many apps were cleared. */
  clear(confirm: unknown): number {
    if (confirm !== CLEAR_PLANNER_CONFIRM) throw new Error(`say "${CLEAR_PLANNER_CONFIRM}" to delete every planner lesson`);
    let n = 0;
    for (const j of this.apps()) {
      this.write({ ...emptyPlanJournal(j.app, this.#now().toISOString()), ...(j.app_name ? { app_name: j.app_name } : {}) });
      n++;
    }
    return n;
  }
}

// ---- what reaches the overlord -------------------------------------------------------------------------------------------------------

const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);
const strs = (v: unknown, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, max) : []);
const OUTCOMES = new Set<TryOutcome>(["confirmed", "doubt", "refused", "skipped", "stopped", "blocked"]);
const USED = new Set(["skill", "direct", "agent", "none"]);

function planWayOf(v: unknown): PlanWay {
  const o = v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const name = str(o["name"]);
  if ((o["kind"] === "command" || o["kind"] === "skill") && name) {
    const inputs: Record<string, string> = {};
    if (o["inputs"] && typeof o["inputs"] === "object") for (const [k, x] of Object.entries(o["inputs"] as Record<string, unknown>)) if (typeof x === "string") inputs[k] = x;
    return { kind: o["kind"], name, inputs };
  }
  return { kind: "agent" };
}

/**
 * The step try a task.progress payload carries (the runner's `step_try`, run.ts #runSteps), checked and completed with what the overlord
 * knows (the task's app and mission when the payload does not say). Undefined when the payload carries none or it is not usable.
 */
export function stepTryFrom(payload: Record<string, unknown>, known: { app?: string; app_name?: string; mission_id?: string; nowIso: string }): StepTry | undefined {
  const t = payload["step_try"];
  if (!t || typeof t !== "object") return undefined;
  const o = t as Record<string, unknown>;
  const task_id = str(payload["task_id"]);
  const mission_id = str(payload["mission_id"]) ?? known.mission_id;
  const app = str(o["app"]) ?? known.app;
  const outcome = o["outcome"] as TryOutcome;
  const step = o["step"];
  const instruction = str(o["instruction"]);
  if (!task_id || !mission_id || !app || !OUTCOMES.has(outcome) || typeof step !== "number" || !instruction) return undefined;
  const used = USED.has(o["used"] as string) ? (o["used"] as StepTry["used"]) : "none";
  const app_name = str(o["app_name"]) ?? known.app_name;
  const run_id = str(payload["run_id"]);
  const said = str(o["said"]);
  return {
    mission_id,
    task_id,
    ...(run_id ? { run_id } : {}),
    step,
    ...(typeof o["seq"] === "number" ? { seq: o["seq"] } : {}),
    app,
    ...(app_name ? { app_name } : {}),
    instruction: clip(instruction, 300),
    goal: clip(str(o["goal"]) ?? instruction, 300),
    done_when: clip(str(o["done_when"]) ?? instruction, 300),
    way: planWayOf(o["way"]),
    used,
    tried: strs(o["tried"], 6),
    outcome,
    evidence: clip(str(o["evidence"]) ?? "", 200),
    page: strs(o["page"], PAGE_KEPT).map((l) => clip(l, 140)),
    ...(said ? { said: clip(said, 400) } : {}),
    at: known.nowIso,
  };
}

/**
 * The tries a task's step results stand for, for a machine that sends no step_try (an older build): its confirmed, doubted and skipped
 * steps, with the plan's own words for each (the mission's step rows of that task, clean-up left out). `heard` holds the `<task>/<step>`
 * pairs a step_try already brought: those are left out.
 */
export function stepTriesFromResults(
  p: { mission_id: string; task_id: string; app: string; app_name?: string; nowIso: string; heard: ReadonlySet<string> },
  rows: ReadonlyArray<{ step_no: number; task_id: string | null; instruction: string; goal?: string; done_when?: string; way_hint?: unknown }>,
  results: ReadonlyArray<{ step: number; instruction: string; way: string; tried: string[]; confirmed: boolean; evidence: string; skipped?: boolean; doubt?: boolean }>,
  isCleanup: (instruction: string) => boolean,
): StepTry[] {
  const own = rows.filter((r) => r.task_id === p.task_id && !isCleanup(r.instruction)).sort((a, b) => a.step_no - b.step_no);
  const out: StepTry[] = [];
  for (const r of results) {
    if (p.heard.has(`${p.task_id}/${r.step}`)) continue;
    const outcome: TryOutcome | undefined = r.skipped ? "skipped" : r.doubt ? "doubt" : r.confirmed ? "confirmed" : undefined;
    if (!outcome) continue;
    const row = own[r.step - 1];
    const done_when = row?.done_when ?? row?.instruction ?? r.instruction;
    out.push({
      mission_id: p.mission_id,
      task_id: p.task_id,
      step: r.step,
      app: p.app,
      ...(p.app_name ? { app_name: p.app_name } : {}),
      instruction: r.instruction,
      goal: row?.goal ?? r.instruction,
      done_when,
      way: wayOfStep({ way_hint: row?.way_hint }),
      used: USED.has(r.way) ? (r.way as StepTry["used"]) : "none",
      tried: [...r.tried],
      outcome,
      evidence: r.evidence,
      at: p.nowIso,
    });
  }
  return out;
}
