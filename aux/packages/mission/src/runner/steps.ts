// The pieces the mission runner uses to run
// a plan's once steps one by one. Nothing here knows an app: a step brings its own goal, done-when and way hint, and every surface
// (a learned skill, the page look) is an injected port.
//   - specsOf       the planned steps of a task body (steps_meta), a clean-up step left out
//   - StepPort      what the runner needs: run a learned skill, look at the page structure, (optionally) the direct way and a smarter check
//   - confirmDoneWhen  the default check of a done-when against page structure and address (names, states, near numbers; never pixels)
//   - replyOf       the owner's Retry / Skip / Stop word from a chat reply
//   - pausedQuestion  the ONE plain question a paused task asks
//   - a step whose way_hint is "command:<name>" is a "direct" step that carries `command` (plan/command_step.ts runs it)
//   - stuckLines / saidDone / placeShown  the one extra try of a stuck step, and when it goes on "with doubt"
//     (the wording "choose a different approach" and the hard cap come from Hermes agent/tool_guardrails.py, MIT, Nous Research)

import { commandOf, hintValue, showCommandName, type StepCommand } from "../plan/command_step.ts";
import { clip } from "./progress.ts";
import { optStr } from "../util/coerce.ts";

export type StepWay = "skill" | "direct" | "agent";

/** A learned way the app shows a step done (the planner journal, learn/plan_journal.ts), sent in steps_meta done_shows. */
export interface LearnedShows {
  /** The done-when it was learned for. */
  want: string;
  /** The page lines that show it done (numbers that change are matched loosely, positions within 0.1: plan_journal_words.ts lineMatches). */
  shows: string[];
}

/** The learned states of a task body's step meta (steps_meta[].done_shows), cleaned. */
export function learnedShowsOf(v: unknown): LearnedShows[] {
  if (!Array.isArray(v)) return [];
  const out: LearnedShows[] = [];
  for (const o of v) {
    if (!o || typeof o !== "object") continue;
    const want = (o as { want?: unknown }).want;
    const shows = (o as { shows?: unknown }).shows;
    if (!Array.isArray(shows)) continue;
    const lines = shows.filter((s): s is string => typeof s === "string" && s.trim() !== "").slice(0, 3);
    if (lines.length > 0) out.push({ want: typeof want === "string" ? want : "", shows: lines });
  }
  return out.slice(0, 3);
}

/** One planned step as the task body carries it (PlanStep fields, defaults filled). */
export interface StepSpec {
  /** 1-based position among the task's own (non clean-up) steps. */
  n: number;
  instruction: string;
  goal: string;
  done_when: string;
  kind: "once" | "watch";
  every_s?: number;
  for_min?: number;
  way_hint?: "direct" | "agent" | { skill: string; inputs: Record<string, string> };
  /** The app's own command that does this step (way_hint is then "direct"). */
  command?: StepCommand;
  /** How the app showed a step like this done before (the planner journal's learned states): the check accepts them too. */
  done_shows?: LearnedShows[];
}

/** The one thing a pick step chose: its name and the answer row's identity fields (icao24, callsign, id...; none when only the agent named it). */
export interface StepPick {
  name: string;
  ids: Record<string, string>;
}

/** What one step ended with, kept for the report. */
export interface StepResult {
  step: number;
  instruction: string;
  /** The way that got it done (or the last way tried when it was not confirmed). */
  way: StepWay | "none";
  /** Every way tried, in order. */
  tried: StepWay[];
  confirmed: boolean;
  /** Short page evidence (names and states the page showed), at most 160 characters. */
  evidence: string;
  /** The owner chose Skip for this step. */
  skipped?: boolean;
  /** The check never passed, but the try said it did the step and the page shows its place: counted as done, with doubt. */
  doubt?: boolean;
  /** Confirmed on the agent's own "Step done: yes" because the page did not show the step failed (shown in the chat line as "agent, lenient"). */
  lenient?: boolean;
  /** A timed watch step: every check's line and the pictures, kept for the report. */
  watch?: WatchResult;
  /** Seconds the step took (all ways tried), for the "what improved" line of the next run's report. */
  secs?: number;
  /** The skill that did the step (way "skill"). */
  skill?: string;
  /** The skill saved from this step the agent worked out live (way "agent", confirmed). */
  learned?: string;
  /** The check never passed, but the owner said the step worked: confirmed by the owner (`way` keeps the last way tried). */
  by_owner?: boolean;
  /** What this step picked, when it picked one thing: a later step that follows "that same one" reads this one (step_check.ts followedPick). */
  pick?: StepPick;
}

/** What one check of a watch step read from the page. */
export interface WatchReading {
  /** False when the page could not be read (blank, still loading, the app gone). A watch goes on; after WATCH_NO_READING_MS without a reading it ends (watch_step.ts). */
  readable: boolean;
  /** The target the page shows now: the one that was asked for while it is still there, a new one that fits the goal when it was lost; none when nothing fits. */
  target?: string;
  /** Plain words: what the page shows about the target (position, altitude, state...). */
  detail: string;
  /** The time the data itself is from (ms since the epoch), when the answer says so. Absent: the runner reads a time out of `detail`, else the data is taken as live. */
  at_ms?: number;
  /** This reading came from the agent looking at the screen (not the app command): the rest of the watch is read that way. */
  screen?: boolean;
}

/** One target followed during a watch step, with from/to times and what changed. */
export interface WatchTargetSpan {
  target: string;
  from_s: number;
  to_s: number;
  summary: string;
}

/** What a finished watch step keeps for the report. */
export interface WatchResult {
  checks: number;
  /** The one line posted in chat at every check, in order. */
  lines: string[];
  /** A small picture at the start, on each target change and at the end (`ref` as the port's snap gave it). */
  pictures: Array<{ at_s: number; why: "start" | "change" | "end"; ref: string }>;
  /** time = it ran to for_min; skipped = the owner chose Skip on the not-current-data question; stopped = owner stopped; unread = nothing could be read for WATCH_NO_READING_MS. */
  ended: "time" | "skipped" | "stopped" | "unread";
  /** The target being followed at the end (none when nothing fit). */
  target?: string;
  /** Targets followed with from/to times (seconds from watch start) and what changed. */
  targets?: WatchTargetSpan[];
}

export interface StepSkillCall {
  pane_id: string;
  name: string;
  inputs: Record<string, string>;
  signal?: AbortSignal;
  /** The step puts a place in view / searches: a typed box is cleared first and Enter follows the typing (owner rule). */
  search?: boolean;
}
/** A learned skill's replay result, narrowed (mission/src/learn ReplayResult). */
export interface StepSkillResult {
  status: "done" | "failed" | "needs_input" | "needs_agent";
  message: string;
  /** The end state the run saw on the page, when the skill has one. */
  confirmed?: string;
  /** The page's elements when a step could not be matched. */
  page?: string[];
  /** The app command answered with data that is not current ("12:32Z, over 5 hours old"): the step is not done by it, the agent does it on screen. */
  stale?: string;
  /**
   * The app command picked this one thing (its name) out of a list whose data is current. The pick is the step's evidence even when the
   * step's words mention the map: a canvas-only map shows no text for it, and the place check is for a step that moves the map.
   */
  picked?: string;
  /** With `picked`: the picked row's identity fields. */
  pickIds?: Record<string, string>;
  /** With status "failed": the app's current data holds nothing that fits the step ("no aircraft is leaving Changi right now"). Said as it is; no agent picks something else. */
  none?: string;
}

export interface StepPort {
  /** Runs the learned skill by name with its inputs on the pane (replay with its own goal check, its direct way is part of it). */
  runSkill?(p: StepSkillCall): Promise<StepSkillResult>;
  /** The app's direct way for a step whose hint is "direct": an address change, or the step's command. */
  direct?(p: { pane_id: string; step: StepSpec; show?: boolean; pick?: StepPick }): Promise<StepSkillResult>;
  /**
   * The agent is about to work a page step on this pane: a dialog in the middle of the page is closed first, with a control that only closes it
   * (Close, Skip, Not now; never Next, OK, Save, Confirm). `cleared` is what was pressed; `note` goes to the agent when a dialog stays that could not be
   * closed safely (and says why). Absent: nothing is checked.
   */
  uncover?(p: { pane_id: string; step: StepSpec }): Promise<{ cleared: string[]; note?: string }>;
  /** The page structure now: one line per named element, e.g. `switch "Live Flights: ON"`. Never pixels. */
  /** `keep`: words (the names the agent's answer gives) whose page-text lines are always read, however big the page. */
  look(pane_id: string, keep?: readonly string[]): Promise<string[]>;
  /**
   * The recommendation lines posted for this mission (missioner or minion) since `since_ms` (Date.now() time the step began),
   * given to the extra try and to the owner's Retry. Absent: only the words steered to the task are given.
   */
  advice?(p: { mission_id: string; task_id: string; since_ms: number }): Promise<string[]>;
  /** A smarter done-when check than the words check (default: confirmDoneWhen). */
  confirm?(step: StepSpec, page: string[]): boolean | Promise<boolean>;
  /**
   * One check of a watch step. Reads the page for `target` (the one being followed; none at the first check or after it was lost),
   * keeps it while the page still shows it, and otherwise picks a new one that fits the step's goal. Absent: the machine's agent does the
   * reading, one short turn per check.
   */
  watchRead?(p: { pane_id: string; step: StepSpec; target?: string }): Promise<WatchReading>;
  /** A small picture of the page now (a stored reference), kept for the report. Absent: no pictures. */
  snap?(pane_id: string): Promise<string | undefined>;
  /**
   * The agent is about to work a step out live on the pane: start following what it does, so the step can become a skill.
   * Returns a token for learnEnd, or undefined when nothing is followed (no learning here, the pane is already followed, a skill is being repaired).
   */
  learnBegin?(p: { pane_id: string; step: StepSpec }): Promise<string | undefined>;
  /**
   * The agent's try is over and the done-when was checked. confirmed: what it did is saved as a skill for the app (blanks from the typed
   * values) and the skill's name comes back; not confirmed: nothing is saved. Always called once for a token learnBegin gave.
   */
  learnEnd?(p: { pane_id: string; token: string; step: StepSpec; confirmed: boolean }): Promise<{ skill?: string } | undefined>;
  /** A step tried a learned skill: confirmed keeps its test result (it works), not confirmed hands it to the skill repair. */
  skillResult?(p: { pane_id: string; name: string; confirmed: boolean; message: string }): Promise<void>;
  /**
   * The app's learned skills that WORK on this machine (name, what it does, its blanks; the app's own commands too). They are listed in
   * the step prompt the agent gets, so it uses one that fits before working the page itself. `app` is the app's origin (web) or id (desktop).
   * Absent or empty: the prompt says nothing about skills.
   */
  appSkills?(p: { app: string }): Promise<Array<{ name: string; goal?: string; inputs?: string[]; command?: boolean }>>;
  /**
   * One check of a watch step that has a `command`: the command is read again and its answer is the reading. Kept apart from
   * watchRead on purpose: a port with watchRead reads EVERY watch, and only command steps can be read this way.
   */
  watchCommand?(p: { pane_id: string; step: StepSpec; target?: string; pick?: StepPick }): Promise<WatchReading>;
  /**
   * The data a watch reads went old or froze: look once more for a FRESH target (the find command run again), other than `target`.
   * Undefined when nothing fresher is found or there is no way to look. Never changes anything in the app.
   */
  watchRefresh?(p: { pane_id: string; step: StepSpec; target?: string }): Promise<WatchReading | undefined>;
}

/** At most this many of the app's skills go into a step prompt (the card lists them best first). */
export const SKILLS_IN_PROMPT = 12;

/**
 * The lines of a step
 * prompt that list the app's working skills and tell the agent what to do with them: use one that fits, else do the step itself, and always
 * say which. No lines when the app has no working skill (nothing to use, nothing to say).
 */
export function skillPromptLines(skills: Array<{ name: string; goal?: string; inputs?: string[]; command?: boolean }> | undefined): string[] {
  const named = (skills ?? []).filter((k) => typeof k.name === "string" && k.name.trim() !== "");
  const list = named.slice(0, SKILLS_IN_PROMPT);
  if (list.length === 0) return [];
  // The app's show command is always listed (it is how a pick gets on the screen of a canvas-only map), even past the cap
  const showCmd = named.find((k) => k.command && showCommandName(k.name));
  if (showCmd && !list.includes(showCmd)) list.push(showCmd);
  const row = (k: (typeof list)[number]): string => {
    const goal = (k.goal ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
    const blanks = (k.inputs ?? []).filter((i) => typeof i === "string" && i.trim() !== "").slice(0, 6);
    return `  - "${k.name.trim()}"${k.command ? " (app command)" : ""}${blanks.length ? ` [needs: ${blanks.join(", ")}]` : ""}${goal ? `: ${goal}` : ""}`;
  };
  // The agent is told HOW to run an app command (run 1 on Ryzen: it could not, and fell back to another site's data), and, when the app
  // has its own show command, how to pick on an app that draws its things only on a map or canvas (no page text to read or click)
  const commands = list.filter((k) => k.command);
  const show = commands.find((k) => showCommandName(k.name));
  const commandLines = commands.length
    ? [
        'Run an (app command) with app_op: app is this app\'s address, op is the command\'s name, args are its inputs (e.g. {"area": {"lat": 1.36, "lon": 103.99, "radius_km": 30}}); app_op with no op lists the commands and their inputs. A command that only reads runs without asking; one that changes something asks the owner first. Its answer says how old its data is.',
        ...(show
          ? [
              // The pick comes from the app's own live data, for every find/pick/select step, not only a canvas-only map
              `To find, pick or select one thing (the owner's way, first): run the app's read command that lists the live things around the place, choose ONE name from its current answer (a callsign, name or id), show it on the screen with "${show.name.trim()}" (its lat and lon from the answer), and post its name and details from the answer with how old the data is; to follow or track it later, use the app's track or info command with its id. Do not click map pixels or type into the app's ask box to pick. This is also the way when the app draws the things only on a map or canvas. If the data is not current, run the command once more; if it is still old, use the freshest source you can reach and say plainly how old it is. Never give an old pick as current.`,
            ]
          : []),
      ]
    : [];
  return [
    "Learned skills of this app that work (use skills before working the page):",
    ...list.map(row),
    "Check this list first. If a skill fits this step, use it (do the step the way that skill does it; its words say what it achieves). If none fits, do the step yourself on the page. Say in your answer which skill you used, or that none fit.",
    ...commandLines,
  ];
}

/** m:ss of a number of seconds. */
export function clockText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * The ONE short line a watch posts in chat at a check: the time, the target and what changed. `prev` is the last readable check
 * (its target and detail); the line is plain words and never starts with "Step N:" (the chat hides those as traces).
 */
export function checkLine(p: { n: number; at_s: number; of_s: number; reading: WatchReading; prev?: { target?: string; detail: string } }): string {
  const head = `Check ${p.n} (${clockText(p.at_s)} of ${clockText(p.of_s)}): `;
  const { reading, prev } = p;
  if (!reading.readable) return clip(`${head}could not read the page (${reading.detail || "nothing shows"}); I will look again.`, 200);
  const was = prev?.target;
  const now = reading.target;
  let body: string;
  if (!now) body = was ? `lost ${was} (it is not on the page any more) and found nothing else that fits yet.` : `nothing to follow yet. ${reading.detail}`;
  else if (now !== was) body = was ? `lost ${was}, now following ${now}: ${reading.detail}` : `following ${now}: ${reading.detail}`;
  else if (prev && prev.detail === reading.detail) body = `${now}: no change, ${reading.detail}`;
  else body = `${now}: ${reading.detail}${prev ? ` (was ${prev.detail})` : ""}`;
  return clip(`${head}${body}`, 200);
}

/** Why a check's data is not taken as live: old (its own time is past the limit) or frozen (the same reading over several checks). */
export type NotLive = { kind: "old"; words: string } | { kind: "frozen"; checks: number; words?: string };

/**
 * The ONE line a watch posts at a check whose data is not current. It says so plainly and never says "following" or "no change":
 * `Check 1 (0:00 of 10:00): QFA2: the data is from 12:57Z, over an hour old, so this is not current (position -0.2130, 105.8257, altitude 8534 m).`
 */
export function notLiveLine(p: { n: number; at_s: number; of_s: number; reading: WatchReading; why: NotLive }): string {
  const head = `Check ${p.n} (${clockText(p.at_s)} of ${clockText(p.of_s)}): `;
  const who = p.reading.target ? `${p.reading.target}: ` : "";
  const seen = p.reading.detail.replace(/,?\s*\bat \d\d:\d\d(?::\d\d)?Z\b/g, "").trim();
  // an app's own words about a backup feed (FALLBACK, "no live feed") are a working state, never repeated as if the feed failed (owner, 7 Dec)
  const what = seen && !/fallback|no live feed/i.test(seen) ? ` (${seen})` : "";
  const body =
    p.why.kind === "old"
      ? `the data is from ${p.why.words}, so this is not current${what}.`
      : `the data has not changed for ${p.why.checks} checks${p.why.words ? ` (still from ${p.why.words})` : ""}, so it may not be current${what}.`;
  return clip(`${head}${who}${body}`, 200);
}

/** The ONE plain question when a watch could only get data that is not live, after trying another way. */
export function watchStaleQuestion(p: { step: number; steps: number; instruction: string; at_s: number; detail: string }): string {
  return (
    `I stopped watching at ${clockText(p.at_s)} in step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". The data I can read is not current (${clip(p.detail, 120)}) and I tried another way. ` +
    `Nothing else is running. Reply Retry (read it again), Skip (end the watch and go on to the next step) or Stop (end the mission).`
  );
}

/** The question a watch asked when it could not read the page twice in a row, up to 1.3.0. The runner no longer asks it (a watch that cannot read ends by itself, watch_step.ts). */
export function watchPausedQuestion(p: { step: number; steps: number; instruction: string; at_s: number; detail: string }): string {
  return (
    `I stopped watching at ${clockText(p.at_s)} in step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". I could not read the page at the last two checks (${clip(p.detail, 100)}). ` +
    `Nothing else is running. Reply Retry (keep watching), Skip (end the watch and go on to the next step) or Stop (end the mission).`
  );
}

/**
 * The ONE plain question when a watch of "that same X" has nothing to follow (the step that was to choose it was skipped or not
 * done): it did not start. Retry goes back to that earlier step; without one, only Skip or Stop.
 */
export function nothingChosenQuestion(p: { step: number; steps: number; instruction: string; why: string; chooser?: number }): string {
  const replies = p.chooser !== undefined
    ? `Reply Retry (try step ${p.chooser} again), Skip (skip this watch and go on) or Stop (end the mission).`
    : `Reply Skip (skip this watch and go on) or Stop (end the mission).`;
  return `I did not start step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". Nothing was chosen to follow: ${p.why}. Nothing else is running. ${replies}`;
}

/** The JSON a machine's agent answers a watch check with: the first {...} in its text, read into a WatchReading (unreadable when it says none). */
export function readingOf(text: string | undefined): WatchReading {
  const t = text ?? "";
  for (let from = t.indexOf("{"); from >= 0; from = t.indexOf("{", from + 1)) {
    const to = t.lastIndexOf("}");
    if (to <= from) break;
    try {
      const j = JSON.parse(t.slice(from, to + 1)) as Record<string, unknown>;
      if (j && typeof j === "object") {
        const target = str(j["target"]);
        const detail = str(j["detail"]) ?? "";
        return { readable: j["readable"] !== false, ...(target ? { target } : {}), detail };
      }
    } catch { /* try the next brace */ }
  }
  return { readable: false, detail: "no answer I can read" };
}

const str = optStr;

function wayOf(v0: unknown): StepSpec["way_hint"] | undefined {
  // A skill the planner wrote as a JSON string is the skill it holds
  const v = hintValue(v0);
  if (v === "direct" || v === "agent") return v;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    const skill = str(o["skill"]);
    if (!skill) return undefined;
    const inputs: Record<string, string> = {};
    if (o["inputs"] && typeof o["inputs"] === "object") for (const [k, val] of Object.entries(o["inputs"] as Record<string, unknown>)) if (typeof val === "string") inputs[k] = val;
    return { skill, inputs };
  }
  return undefined;
}

/**
 * The planned steps of a task body, in order, a clean-up step (body.cleanup_last, the last one) left out. Empty when the body carries no
 * steps_meta (an old plan: the runner then runs the whole task as one agent turn as before).
 */
export function specsOf(body: Record<string, unknown>): StepSpec[] {
  const meta = Array.isArray(body["steps_meta"]) ? (body["steps_meta"] as unknown[]) : [];
  if (meta.length === 0) return [];
  const list = body["cleanup_last"] === true ? meta.slice(0, -1) : meta;
  const out: StepSpec[] = [];
  list.forEach((m, i) => {
    const o = (m && typeof m === "object" ? m : {}) as Record<string, unknown>;
    const steps = Array.isArray(body["steps"]) ? (body["steps"] as unknown[]) : [];
    const instruction = str(o["instruction"]) ?? str(steps[i]) ?? str(body["instruction"]) ?? "";
    if (!instruction) return;
    const command = commandOf(o["way_hint"]);
    const way = command ? "direct" : wayOf(o["way_hint"]);
    const shows = learnedShowsOf(o["done_shows"]);
    out.push({
      n: i + 1,
      instruction,
      goal: str(o["goal"]) ?? instruction,
      done_when: str(o["done_when"]) ?? instruction,
      kind: o["kind"] === "watch" ? "watch" : "once",
      ...(typeof o["every_s"] === "number" ? { every_s: o["every_s"] } : {}),
      ...(typeof o["for_min"] === "number" ? { for_min: o["for_min"] } : {}),
      ...(way !== undefined ? { way_hint: way } : {}),
      ...(command ? { command } : {}),
      ...(shows.length > 0 ? { done_shows: shows } : {}),
    });
  });
  return out;
}

const STOP = new Set(
  ("the a an and or of to in on at is are be it its it's this that with for from by as not no then than but if when while has have had can " +
    "says say said show shows shown showing displays display displayed appear appears visible one any each there their into onto being been now").split(" "),
);

/** A number a done-when asks for, or one the page shows. */
interface Num {
  raw: string;
  value: number;
  /** Set when the text names it: lat=1.35, longitude 103.99. */
  label?: "lat" | "lon";
}

export interface Words {
  /** Quoted phrases, ON/OFF and other ALL CAPS words, ids such as SQ321: must be on the page as written. */
  exact: string[];
  /** Names inside the sentence (a place, a panel). */
  names: string[];
  /** Numbers on their own, matched with a tolerance. */
  numbers: Array<Num & { coord: boolean }>;
  /** Plain content words. */
  plain: string[];
}

const NUMBER = String.raw`(?<![A-Za-z0-9_.])-?(?:\d{1,3}(?:,\d{3})+(?!\d)|\d+)(?:\.\d+)?`;
const LABEL = /(?<![A-Za-z/])(lat|latitude|lon|lng|longitude)\b\s*(?:[=:]\s*|(?:is|of)\s+)?$/i;
/** Words that only say how a position is written, never something a page has to show. */
const POSITION_WORDS = new Set(["lat", "lon", "lng", "latitude", "longitude", "url", "hash"]);

/** The number written as `raw` at `index` of `input`, with the lat/lon label before it when there is one. */
function numberAt(raw: string, index: number, input: string): Num {
  const label = LABEL.exec(input.slice(0, index))?.[1]?.toLowerCase();
  return { raw, value: Number(raw.replace(/,/g, "")), ...(label ? { label: label.startsWith("lat") ? "lat" : "lon" } : {}) };
}

/** The words a done-when asks the page for (exported for the planner journal, learn/plan_journal_words.ts). */
export function wordsOf(doneWhen: string): Words {
  const exact: string[] = [];
  const names: string[] = [];
  const plain: string[] = [];
  const numbers: Words["numbers"] = [];
  // a single quote opens a phrase only at a word's edge, so the apostrophes of "God's ... What's" are not a quotation
  let text = doneWhen.replace(/["“]([^"”]{2,60})["”]|(?<![A-Za-z0-9])['‘]([^'’]{2,60})['’](?![A-Za-z0-9])/g, (_all, a?: string, b?: string) => {
    const phrase = (a ?? b)!;
    // a quoted position or number ("lat=1.35") is still a number, matched with the tolerance
    if (/\d/.test(phrase) && /^(?:latitude|longitude|lat|lon|lng|[\d\s.,=:&-])+$/i.test(phrase)) return ` ${phrase} `;
    exact.push(phrase.toLowerCase());
    return " ";
  });
  const positions = /\b(coordinates?|latitude|longitude|lat|lon|lng)\b/i.test(doneWhen);
  text = text.replace(new RegExp(`${NUMBER}(?![A-Za-z0-9_]|\\.\\d)`, "g"), (raw: string, index: number, input: string) => {
    const n = numberAt(raw, index, input);
    const decimals = raw.split(".")[1]?.length ?? 0;
    const coord = Math.abs(n.value) <= 180 && (n.label !== undefined || decimals >= 3 || (decimals > 0 && positions));
    numbers.push({ ...n, coord });
    return " 0 "; // a place holder, so a name after a leading number is still read as inside the sentence
  });
  const tokens = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const seen = new Set<string>();
  tokens.forEach((raw, i) => {
    const w = raw.replace(/'s$/i, "");
    const low = w.toLowerCase();
    if (w === "0" || seen.has(low) || POSITION_WORDS.has(low)) return;
    if (/^[A-Z]{2,}$/.test(w)) { exact.push(w); seen.add(low); return; } // ON, OFF
    if (/\d/.test(w)) { exact.push(low); seen.add(low); return; } // an id: SQ321
    if (i > 0 && /^[A-Z][a-z]/.test(w) && !STOP.has(low)) { names.push(w); seen.add(low); return; } // a name: Changi
    if (w.length >= 4 && !STOP.has(low)) { plain.push(low); seen.add(low); }
  });
  return { exact, names, numbers, plain };
}

/** The page's numbers a wanted position is compared with: those under the same label (lat=, lon=), else every decimal number. */
function positionsFor(want: Num, page: Num[]): Num[] {
  const same = want.label ? page.filter((n) => n.label === want.label) : [];
  return same.length > 0 ? same : page.filter((n) => n.raw.includes("."));
}

/** Sign, count of whole digits, and all the digits of a number as written. */
function digitsOf(raw: string): { neg: boolean; whole: number; digits: string } {
  const [whole = "", frac = ""] = raw.replace(/[,-]/g, "").split(".");
  const w = whole.replace(/^0+(?=\d)/, "");
  return { neg: raw.startsWith("-"), whole: w.length, digits: w + frac };
}

/**
 * A position matches within 0.1 (the same place to one decimal). Any other number matches one of the same size whose first three
 * digits agree (35000 and 35,012); one or two digits must agree in full (12 is not 13).
 */
function numberShown(want: Words["numbers"][number], page: Num[]): boolean {
  if (want.coord) return positionsFor(want, page).some((n) => Math.abs(n.value - want.value) <= 0.1 + 1e-9);
  const a = digitsOf(want.raw);
  const lead = a.digits.slice(0, 3);
  return page.some((n) => {
    const b = digitsOf(n.raw);
    return a.neg === b.neg && a.whole === b.whole && b.digits.startsWith(lead);
  });
}

/** A position the page contradicts: it shows positions and none is within one degree. That is another place, whatever the names say. */
function elsewhere(want: Words["numbers"][number], page: Num[]): boolean {
  if (!want.coord) return false;
  const pool = positionsFor(want, page);
  return pool.length > 0 && pool.every((n) => Math.abs(n.value - want.value) > 1);
}

/** True when the word is on the page: ON/OFF as a state word (ALL CAPS in a name or an [on]/[off] mark); other words anywhere, any case. */
function onPage(word: string, text: string, lines: string): boolean {
  if (word === "ON" || word === "OFF") {
    const w = word === "ON" ? "on" : "off";
    return new RegExp(`\\b${word}\\b`).test(lines) || new RegExp(`\\[${w}\\]`, "i").test(lines);
  }
  return text.includes(word.toLowerCase());
}

/**
 * The default check of a step's done-when against the page structure (the named elements and their states, and its address as an
 * `address "..."` line). A step is confirmed by what it achieved: quoted phrases, ON/OFF and ids must show as written; a
 * number only near enough (numberShown). When every name shows, a differing number does not block, and when a matching latitude and
 * longitude prove the place, a missing name does not either; the evidence says which. Plain words are checked loosely, and a smarter
 * check can replace all of it (StepPort.confirm). `evidence` is a short line of what the page showed.
 */
export function confirmDoneWhen(doneWhen: string, page: string[]): { confirmed: boolean; evidence: string } {
  const lines = page.join("\n");
  const text = lines.toLowerCase();
  const { exact, names, numbers, plain } = wordsOf(doneWhen);
  const rowsOf = (hits: string[]): string => {
    const want = hits.map((h) => h.toLowerCase());
    const rows = page.filter((l) => want.some((w) => l.toLowerCase().includes(w)));
    const picked = (rows.length > 0 ? rows : page).slice(0, 3);
    return picked.join("; ") || "the page shows nothing I can read";
  };
  const result = (confirmed: boolean, hits: string[], note = ""): { confirmed: boolean; evidence: string } => ({ confirmed, evidence: clip(note + rowsOf(hits), 160) });
  if (page.length === 0) return result(false, []);
  const shown = page.flatMap((l) => [...l.matchAll(new RegExp(NUMBER, "g"))].map((m) => numberAt(m[0], m.index, l)));
  const present = plain.filter((w) => text.includes(w));
  const wanted = [...exact, ...names, ...numbers.map((n) => n.raw)];
  const missingNames = names.filter((w) => !onPage(w, text, lines));
  const off = numbers.filter((n) => !numberShown(n, shown));
  if (exact.some((w) => !onPage(w, text, lines))) return result(false, [...wanted, ...plain]);
  if (off.length > 0) {
    const ok = names.length > 0 && missingNames.length === 0 && !off.some((n) => elsewhere(n, shown));
    return ok ? result(true, names, `the numbers differ (plan: ${off.map((n) => n.raw).join(", ")}) but the names show: `) : result(false, [...wanted, ...plain]);
  }
  if (missingNames.length > 0) {
    const ok = numbers.filter((n) => n.coord).length >= 2;
    return ok ? result(true, ["address ", ...names], `the position matches, though the page does not say ${missingNames.join(", ")}: `) : result(false, [...wanted, ...plain]);
  }
  if (wanted.length === 0) {
    const ok = plain.length === 0 || present.length / plain.length >= 0.6;
    return result(ok, present.length > 0 ? present : plain);
  }
  // names, states and numbers all show; a done-when that names more than that also needs one of its plain words on the page
  const ok = plain.length === 0 || present.length > 0 || wanted.length >= 2;
  return result(ok, [...wanted, ...present]);
}

/** How a step's agent turn is asked to say whether it did the step (read by saidDone). */
export const STEP_DONE_ASK = `End your answer with one line on its own: "Step done: yes" if you did what this step asks and saw it on the page, else "Step done: no".`;

/** true only when the try's last "Step done:" line says yes. No such line is no success signal. */
/**
 * A step whose whole job is to post something in the chat (the result, a summary, a report to the owner).
 * Nothing on the app's page can show it, so it is confirmed by the agent's own reply, not by reading the page (the Changi
 * run's step 7 "Post the result in the chat..." waited and retried for minutes and the mission never ended).
 */
export function chatOnlyStep(spec: Pick<StepSpec, "instruction" | "goal" | "done_when" | "kind">): boolean {
  if (spec.kind !== "once") return false;
  // A step that also changes or names the page's state is never chat-only: its chat line is not its proof
  if (pageStateStep(spec)) return false;
  const t = `${spec.instruction} ${spec.goal} ${spec.done_when}`;
  return /\b(post|write|give|send|share|report|say|tell|summari[sz]e)\w*\b[^.]{0,80}\b(in|into|to) (the |this )?(mission )?chat\b/i.test(t)
    || /^\s*(post|write|give|report|summari[sz]e)\w*\s+(the |a )?(result|summary|report|findings)\b/i.test(spec.instruction);
}

/**
 * A verb that CHANGES the app's page, said as an order: at the start of a clause (the instruction's start, after
 * . ; : , or after and/then/to/so/first/also/please), in its plain form, and followed by what it acts on (the/a/its/one/this, a Name,
 * a number) or by its particle (on/off/in/out/to/for). So "switch the Live Flights layer ON", "and open its details panel", "Move the
 * map view to ..." are page changes, while "the number of aircraft visible", "the selected aircraft's flight number", "open questions",
 * "whether the layer is ON or OFF" and "the details panel was open" only name things a report step talks about.
 */
const PAGE_ACT_VERBS = ["switch", "turn", "toggle", "enable", "disable", "select", "highlight", "open", "click", "press", "tap", "expand", "collapse", "zoom", "pan", "scroll", "drag", "move", "search", "filter", "fly", "navigate", "go"];
// case-sensitive on purpose: "[A-Z0-9]" is a Name or a number ("Open God's Eye View"), never a plain word ("open questions")
const PAGE_ACT_RE = new RegExp(
  `(?:^|[.;:!?,]\\s*|\\b(?:[Aa]nd|[Tt]hen|to|so|[Ff]irst|[Aa]lso|[Pp]lease)\\s+)` +
    `(?:${PAGE_ACT_VERBS.map((v) => `[${v[0]}${v[0]!.toUpperCase()}]${v.slice(1)}`).join("|")})\\s+` +
    `(?:(?:on|off|in|out|to|into|for|up|down|onto)\\b|(?:the|a|an|its|their|one|this|that|each|every|any|some)\\s|[A-Z0-9])`,
);
/**
 * A done-when that says the page is in a state ("the Live Flights layer is ON", "the details panel is open", "the map shows
 * Changi"): a predicate, not an adjective ("a chat line lists the enabled layers" names no page state), and not about the chat.
 */
const PAGE_STATE_RE =
  /\b(?:(?:is|are|be|stays?|becomes?|reads?|turned|switched|set|now)\s+(?:on|off|open|opened|selected|highlighted|visible|displayed|enabled|disabled|checked|expanded|shown|cent(?:red|ered)|zoomed|in view|on screen)|(?:map|page|view|panel|card|layer|switch|screen|globe|app)\s+(?:shows?|reads?|displays?))\b(?![^.]{0,40}\b(?:in|into|on|to)\s+(?:the\s+|this\s+)?(?:mission\s+)?chat\b)/i;

/**
 * A step whose instruction changes the app's page by its verb ("switch the Live Flights layer ON", "select one aircraft ... and
 * open its details panel", "Move the map view to ...") or whose done-when says the page is in a state ("the Live Flights layer is
 * ON"). It is confirmed by reading the page (or the skill's own result), never by a chat post alone: the effibit01 Changi run
 * confirmed "switch the Live Flights layer ON and post a chat line ..." because the agent posted it, while the next checks read the
 * layer OFF. told by the verb and the done-when's predicate, not by any page word anywhere in the step (a report step
 * about "the selected aircraft's flight number" or "open questions" stays a report step).
 */
export function pageStateStep(spec: Pick<StepSpec, "instruction" | "goal" | "done_when">): boolean {
  return PAGE_ACT_RE.test(spec.instruction) || PAGE_STATE_RE.test(spec.done_when ?? "");
}

/** The data a report step asks for, each with what its answer must hold to carry it. */
const ASKED_DATA: Array<{ asks: RegExp; carries: RegExp }> = [
  // a callsign, flight number or registration has a digit (SQ321, 3K685, 9V-SKA); "none found" is an answer too
  { asks: /\b(?:call\s*signs?|flight\s+(?:numbers?|no\.?)|registrations?|tail\s+numbers?)\b/i, carries: /\d|\b(?:none|zero|nothing)\b|\bno\s+(?:\w+\s+){0,2}(?:aircraft|flights?|departures?|arrivals?|callsigns?|results?|data)\b/i },
  // a count, an altitude, a heading, a speed or a position is a number ("zero", "none" for a count of nothing)
  { asks: /\b(?:count|how many|number of|altitudes?|headings?|speeds?|positions?|coordinates|latitude|longitude)\b/i, carries: /\d|\b(?:none|zero|nothing|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b|\bno\s+(?:\w+\s+){0,2}(?:aircraft|flights?|departures?|arrivals?|results?|data)\b/i },
];

/**
 * A report step that asks for data ("record each one's callsign ... and post the list plus the count",
 * "post the selected aircraft's flight number") is confirmed by the agent's chat answer only when that answer carries the data: the
 * effibit01 run confirmed step 4 "the agent posted it in the chat" with a reply naming no aircraft and no count while Live Flights was
 * OFF. A step that asks for no data (a summary, "say the feed was limited") is carried by any answer. Returns what is missing, or "".
 */
export function missingReportData(spec: Pick<StepSpec, "instruction" | "done_when">, said: string): string {
  const asked = `${spec.instruction} ${spec.done_when ?? ""}`;
  const reply = said.replace(/step done\s*:\s*\w+/gi, " ");
  const missing = ASKED_DATA.filter((d) => d.asks.test(asked) && !d.carries.test(reply)).map((d) => asked.match(d.asks)?.[0]?.toLowerCase() ?? "");
  return missing.filter(Boolean).join(" and ");
}

/** Lower case words of a name or title, curly quotes made plain ("God’s Eye View" -> "god s eye view"). */
const plainWords = (s: string): string => s.toLowerCase().replace(/[\u2018\u2019']/g, " ").replace(/[^a-z0-9.:]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * A once step whose job is to have the app itself open ("open God's Eye View at the attached app address", "open the attached
 * app"), not something inside it ("open the AI chat panel in God's Eye View"): what follows the verb, up to "at"/"in"/a comma, is the
 * app's name or the app/site/page itself.
 */
export function appOpenStep(spec: Pick<StepSpec, "instruction" | "kind">, appName?: string): boolean {
  if (spec.kind !== "once") return false;
  const name = appName ? plainWords(appName) : "";
  const verb = /\b(?:open|load|launch|bring up|go to|navigate to)\s+(.{1,80}?)(?=\s(?:at|in|on|from|via|with|to|and|then|so)\s|[,;(]|\.(?:\s|$)|$)/gi;
  for (const m of spec.instruction.matchAll(verb)) {
    const what = plainWords(m[1] ?? "");
    if (/\b(panel|layer|menu|dialog|card|list|settings|search|details|sidebar|drawer|section|view of|tool|chat)\b/.test(what)) continue;
    // a step that also does something in the app after opening it ("... and turn on Live Flights") is not done by the app being open
    const rest = spec.instruction.slice((m.index ?? 0) + m[0].length);
    if (/\b(?:and|then)\s+(?:also\s+)?(?:turn|click|search|find|select|switch|zoom|set|type|enter|bring|follow|track|toggle|enable|disable|add|remove|move|pan|show|filter|pick|choose|press|run|draw|fly|go)\b/i.test(rest)) return false;
    if (name.length >= 3 && what.includes(name)) return true;
    if (/\b(app|application|site|web ?page|page|address|url)\b/.test(what)) return true;
    // k62g: a Name the step itself gives ("Open OSIRIS and wait ..."), when the runner has no app name (an app given by its address only)
    // or another one: only a candidate, the page's title must still name it (appShownOnPage)
    if (/^[A-Z0-9]/.test((m[1] ?? "").trim()) && what.split(" ").length <= 4) return true;
  }
  return false;
}

/**
 * The page line that shows the step's app is open in the pane: a page title naming the app (or a title the done-when names), or
 * an address on the app's origin. Undefined when the pane shows something else.
 */
export function appShownOnPage(page: string[], app: { name?: string; origin?: string }, doneWhen = ""): string | undefined {
  // k62g: the site's own name, the title's first part ("OSIRIS" of "OSIRIS — Open Source Intelligence Platform | ..."), when the step says it as a word
  const siteIn = (title: string, wanted: string): boolean => {
    const site = plainWords(title.split(/\s+[—–|-]\s+|\s*\|\s*/)[0] ?? "");
    return site.length >= 3 && ` ${wanted} `.includes(` ${site} `);
  };
  const name = app.name ? plainWords(app.name) : "";
  const want = plainWords(doneWhen);
  let origin = "";
  try {
    origin = app.origin ? new URL(app.origin).origin : "";
  } catch {
    origin = "";
  }
  for (const line of page) {
    const title = /^page "(.*)"$/.exec(line)?.[1];
    if (title !== undefined) {
      const t = plainWords(title);
      if (t && ((name.length >= 3 && t.includes(name)) || (t.length >= 4 && want.includes(t)) || siteIn(title, want))) return line;
      continue;
    }
    const address = /^address "(.*)"$/.exec(line)?.[1];
    if (address !== undefined && origin) {
      try {
        if (new URL(address).origin === origin) return line;
      } catch {
        // not an address
      }
    }
  }
  return undefined;
}

/**
 * k62g: a done-when only a picture can show: the map, the globe or what is in view, with no ON/OFF state to read (the map is a canvas, its page
 * lines may not say the place). Its proof is the agent's own "Step done: yes", taken when the page shows the app open and no failure.
 */
export function pictureOnlyStep(spec: Pick<StepSpec, "done_when">): boolean {
  if (wordsOf(spec.done_when).exact.some((w) => w === "ON" || w === "OFF")) return false;
  return /\b(?:map|globe|canvas|on screen|in view|zoomed|cent(?:re|er)(?:d|ed)?|jumped|moved|marker|highlighted)\b/i.test(spec.done_when);
}

export function saidDone(text: string | undefined): boolean {
  return [...(text ?? "").matchAll(/step done\s*:[\s*_]*(yes|no)\b/gi)].at(-1)?.[1]?.toLowerCase() === "yes";
}

/**
 * The page shows the place or panel the step is about: more than half of the done-when's names, quoted phrases, ids and
 * positions show on it. The page's title and address lines do not count for words (a title names the app, an address repeats what
 * was typed). Never true when a wanted ON/OFF state is missing or contradicted, or when the page is at another position.
 */
export function placeShown(doneWhen: string, page: string[]): boolean {
  const { exact, names, numbers } = wordsOf(doneWhen);
  const body = page.filter((l) => !/^\s*(page|address)\b/i.test(l));
  const lines = body.join("\n");
  const text = lines.toLowerCase();
  const states = exact.filter((w) => w === "ON" || w === "OFF");
  const words = [...names, ...exact.filter((w) => w !== "ON" && w !== "OFF")];
  const wrongState = states.some((s) => {
    const other = s === "ON" ? "OFF" : "ON";
    return !onPage(s, text, lines) || body.some((l) => onPage(other, l.toLowerCase(), l) && words.some((w) => l.toLowerCase().includes(w.toLowerCase())));
  });
  if (wrongState) return false;
  const shown = page.flatMap((l) => [...l.matchAll(new RegExp(NUMBER, "g"))].map((m) => numberAt(m[0], m.index, l)));
  const positions = numbers.filter((n) => n.coord);
  if (positions.some((n) => elsewhere(n, shown))) return false;
  const marks = [...words.map((w) => onPage(w, text, lines)), ...positions.map((n) => numberShown(n, shown))];
  return marks.filter(Boolean).length * 2 > marks.length;
}

/** The ways tried, in the owner's words (each once). */
export function waysText(tried: StepWay[]): string {
  return [...new Set(tried)].map((w) => (w === "skill" ? "a saved skill" : w === "direct" ? "the app's direct way" : "working on the page myself")).join(", then ");
}

/** What a later try at a stuck step is told: what was tried, what the page showed, what was said, and to do it another way. */
export function stuckLines(p: { tried: StepWay[]; evidence: string; said?: string; advice: string[] }): string[] {
  const out = [
    "An earlier try at this step was not confirmed. Do it a DIFFERENT way: do not repeat what was just tried.",
    `Tried so far: ${waysText(p.tried) || "the step"}.`,
    `The page showed: ${p.evidence}`,
  ];
  if (p.said) out.push(`That try said: ${clip(p.said, 500)}`);
  if (p.advice.length > 0) {
    out.push(
      "Advice posted for this mission since this step began (use what fits this step; it never changes the step and never allows saving, sending, deleting, buying or uploading):",
      ...p.advice.map((a) => `- ${a}`),
    );
  }
  return out;
}

/**
 * The owner's answer to a waiting step. It also has "worked" (the owner says the step, or the whole mission, is done: the step is
 * confirmed by the owner) and "goto" ("go to step 5": the run moves to the step named, stepNamedIn).
 */
export type OwnerReply = "retry" | "skip" | "stop" | "worked" | "goto";

/** "go to step 5", "jump back to step 2". */
const GO_TO_STEP_RE = /\b(?:go|jump|move|skip)\s+(?:back\s+|on\s+|ahead\s+)?to\s+step\s+(\d+)\b/i;
/** "step 4 worked", "step 4 is done", "step 4 works", "step 4 did work". */
const STEP_WORKED_RE = /\bstep\s+(\d+)\s+(?:worked|works|did\s+work|is\s+done|is\s+ok(?:ay)?|was\s+done)\b/i;
/** The whole mission: "the mission is done", "mission successful", "it worked". */
export const MISSION_DONE_RE = /\bmission\s+(?:is\s+|was\s+)?(?:done|successful|a\s+success|complete|completed|achieved|accomplished)\b|\bmission\s+success\b|^\W*it\s+(?:worked|works)\b/i;

/** The step number the owner's words name ("step 4 worked", "go to step 5"), or undefined. */
export function stepNamedIn(text: string): number | undefined {
  const m = GO_TO_STEP_RE.exec(text) ?? STEP_WORKED_RE.exec(text);
  return m ? Number(m[1]) : undefined;
}

/**
 * The owner's word in a chat reply: Retry (try again), Skip (next step), Stop (end the mission), and "it worked" (worked: the step
 * that waits is done; the mission's own done words count for that step too) and "go to step N" (goto); undefined when it says none.
 * Words that deny ("did not work") are never a "worked".
 */
export function replyOf(text: string): OwnerReply | undefined {
  const t = text.toLowerCase();
  if (/\b(stop|cancel|abort|quit|end it|end the mission)\b/.test(t)) return "stop";
  if (GO_TO_STEP_RE.test(t)) return "goto";
  if (!/(?:\bnot\b|n't\b|\bnever\b|\bno\b)/.test(t) && (STEP_WORKED_RE.test(t) || MISSION_DONE_RE.test(t))) return "worked";
  if (/\b(skip|next step|move on|go on without)\b/.test(t)) return "skip";
  if (/\b(retry|try again|again|redo)\b/.test(t)) return "retry";
  return undefined;
}

/**
 * The three answers of a paused step, word for word: findings/consume.ts isOwnerQuestion knows the step still waits from this sentence, so
 * every line said while it waits (the question, a reprompt) keeps it.
 */
export const OWNER_ANSWERS = "Reply Retry (try this step again), Skip (go on to the next step) or Stop (end the mission).";

/** The line said when the owner says a step worked that is not the step that waits (one they skipped stays not done). */
export function workedNotWaitingLine(p: { named: number; waiting: number; steps?: number; skipped: boolean }): string {
  const waits = `step ${p.waiting}${p.steps ? ` of ${p.steps}` : ""}`;
  const head = p.skipped ? `Step ${p.named} stays not done: you said Skip for it. Now ${waits} waits.` : `Only ${waits} waits now, not step ${p.named}.`;
  return `${head} ${OWNER_ANSWERS} If step ${p.waiting} worked, say "step ${p.waiting} worked".`;
}

/** The ONE plain question a paused task asks the owner: which step, what was tried, what the page shows, the three answers. */
export function pausedQuestion(p: { step: number; steps: number; instruction: string; done_when: string; tried: StepWay[]; evidence: string }): string {
  const ways = waysText(p.tried);
  return (
    `I stopped at step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". I tried ${ways || "the step"} but cannot confirm that ${clip(p.done_when, 100)}. ` +
    // The owner can also say the step did work (it is then confirmed by the owner and learned from)
    `The page shows: ${p.evidence}. Nothing else is running. ${OWNER_ANSWERS} If it did work, say "step ${p.step} worked".`
  );
}

/**
 * k62m (v1.3.5, Cheng 19 Dec "the agent claimed he did these steps but didn't"): one entry of a run's action record, the runner's own
 * line for each tool step the agent took (step_loop.ts watchedTurn): its words (summary and action) and whether it came back OK.
 */
export interface ActionRecord {
  /** The step's summary and action words together: what the target text of a claim is looked for in. */
  text: string;
  /** The action words alone ('clicked e1084, then typed "Marina Bay Sands" into e56'): which kind of action it was. */
  action: string;
  ok: boolean;
}

/** A claimed action: one of the five verbs and a quoted ("X", “X”, **X**) or named (Capitalised Words) target right after it. */
const CLAIM_RE = /\b(typed|clicked|picked|selected|set)\s+(?:(?:on|in|the|as|to)\s+)?(?:"([^"\n]{2,80})"|“([^”\n]{2,80})”|\*\*([^*\n]{2,80})\*\*|([A-Z][\w'’&.-]*(?:\s+(?:of|de|la|[A-Z][\w'’&.-]*))*))/g;
/** Words right before the verb that make it no claim of a done action: a negation, a plan, or a state ("is set", "already selected"). */
const NOT_A_CLAIM_RE = /(?:n't|\b(?:not|never|no|nothing|without|will|would|should|could|can|cannot|to|is|are|was|were|be|been|being|already|still))\s+(?:\w+\s+)?$/i;
const FLAT = (t: string): string => t.replace(/[*"“”]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();

/** The actions an agent's reply says it did, as "typed \"X\"" / "picked X". Quoted page text ('the page reads "typed X"') is skipped. */
export function claimedActions(text: string): Array<{ verb: string; target: string; words: string }> {
  const quoted: Array<[number, number]> = [...text.matchAll(/"[^"\n]*"|“[^”\n]*”/g)].map((m) => [m.index!, m.index! + m[0].length]);
  const out: Array<{ verb: string; target: string; words: string }> = [];
  for (const m of text.matchAll(CLAIM_RE)) {
    const at = m.index!;
    if (quoted.some(([a, b]) => at > a && at < b)) continue;
    if (NOT_A_CLAIM_RE.test(text.slice(Math.max(0, at - 30), at))) continue;
    const verb = m[1]!.toLowerCase();
    const q = m[2] ?? m[3] ?? m[4];
    // a named target ends at the sentence: "picked Sentosa." names Sentosa
    const target = (q ?? (m[5] ?? "").replace(/[.'’-]+$/, "")).trim();
    if (target.length < 2 || /^(?:I|It|The|A|An)$/.test(target)) continue;
    out.push({ verb, target, words: `${verb} ${q !== undefined ? `"${target}"` : target}` });
  }
  return out;
}

/**
 * The claims of a reply with no OK action behind them in the record (cheap, not strict): a typed claim needs an OK action that typed
 * text overlapping the target; a click, pick, select or set needs an OK click, pick, select, press or typing whose words name the target.
 * A read of the page is never a receipt. What it returns is told back in plain words ("typed \"Sentosa\"").
 */
export function unbackedClaims(text: string, record: readonly ActionRecord[]): string[] {
  const done = record.filter((r) => r.ok);
  const overlaps = (a: string, b: string): boolean => a.length >= 3 && b.length >= 3 && (a.includes(b) || b.includes(a));
  const out: string[] = [];
  for (const c of claimedActions(text)) {
    const want = FLAT(c.target);
    const backed = done.some((r) => {
      const typed = [...r.action.matchAll(/typed "([^"]*)"/g)].map((m) => FLAT(m[1]!.replace(/…$/, "")));
      if (c.verb === "typed") return typed.some((t) => overlaps(t, want));
      if (!/\b(?:clicked|picked|selected|pressed|typed|ran the app command)\b/i.test(r.action)) return false;
      return FLAT(r.text).includes(want) || typed.some((t) => overlaps(t, want));
    });
    if (!backed && !out.includes(c.words)) out.push(c.words);
  }
  return out;
}
