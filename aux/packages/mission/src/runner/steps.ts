// R112d (Kheira v1.0.4; CHANGELOG R112, docs/spec 03 + 05 step fields from R112a plan/turn.ts): the pieces the mission runner uses to run
// a plan's once steps one by one. Nothing here knows an app: a step brings its own goal, done-when and way hint, and every surface
// (a learned skill, the page look) is an injected port.
//   - specsOf       the planned steps of a task body (steps_meta), a clean-up step left out
//   - StepPort      what the runner needs: run a learned skill, look at the page structure, (optionally) the direct way and a smarter check
//   - confirmDoneWhen  the default check of a done-when against page structure (names, states, things that must show; never pixels)
//   - replyOf       the owner's Retry / Skip / Stop word from a chat reply
//   - pausedQuestion  the ONE plain question a paused task asks

import { clip } from "./progress.ts";

export type StepWay = "skill" | "direct" | "agent";

/** One planned step as the task body carries it (R112a PlanStep fields, defaults filled). */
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
  /** R112e: a timed watch step: every check's line and the pictures, kept for the report. */
  watch?: WatchResult;
  /** R122: seconds the step took (all ways tried), for the "what improved" line of the next run's report. */
  secs?: number;
  /** R122: the skill that did the step (way "skill"). */
  skill?: string;
  /** R122: the skill saved from this step the agent worked out live (way "agent", confirmed). */
  learned?: string;
}

/** R112e: what one check of a watch step read from the page. */
export interface WatchReading {
  /** False when the page could not be read (blank, still loading, the app gone). Two in a row pause the task and ask the owner. */
  readable: boolean;
  /** The target the page shows now: the one that was asked for while it is still there, a new one that fits the goal when it was lost; none when nothing fits. */
  target?: string;
  /** Plain words: what the page shows about the target (position, altitude, state...). */
  detail: string;
}

/** R112f: one target followed during a watch step, with from/to times and what changed. */
export interface WatchTargetSpan {
  target: string;
  from_s: number;
  to_s: number;
  summary: string;
}

/** R112e: what a finished watch step keeps for the report. */
export interface WatchResult {
  checks: number;
  /** The one line posted in chat at every check, in order. */
  lines: string[];
  /** A small picture at the start, on each target change and at the end (`ref` as the port's snap gave it). */
  pictures: Array<{ at_s: number; why: "start" | "change" | "end"; ref: string }>;
  /** time = it ran to for_min; skipped = the owner chose Skip on the unreadable-page question; stopped = owner stopped. */
  ended: "time" | "skipped" | "stopped";
  /** The target being followed at the end (none when nothing fit). */
  target?: string;
  /** R112f: targets followed with from/to times (seconds from watch start) and what changed. */
  targets?: WatchTargetSpan[];
}

export interface StepSkillCall {
  pane_id: string;
  name: string;
  inputs: Record<string, string>;
  signal?: AbortSignal;
}
/** A learned skill's replay result, narrowed (mission/src/learn ReplayResult). */
export interface StepSkillResult {
  status: "done" | "failed" | "needs_input" | "needs_agent";
  message: string;
  /** The end state the run saw on the page (D94), when the skill has one. */
  confirmed?: string;
  /** The page's elements when a step could not be matched. */
  page?: string[];
}

export interface StepPort {
  /** Runs the learned skill by name with its inputs on the pane (replay with its own goal check, D94 to D97; its direct way is part of it). */
  runSkill?(p: StepSkillCall): Promise<StepSkillResult>;
  /** The app's direct way for a step whose hint is "direct" (an address change). */
  direct?(p: { pane_id: string; step: StepSpec }): Promise<StepSkillResult>;
  /** The page structure now: one line per named element, e.g. `switch "Live Flights: ON"`. Never pixels. */
  look(pane_id: string): Promise<string[]>;
  /** A smarter done-when check than the words check (default: confirmDoneWhen). */
  confirm?(step: StepSpec, page: string[]): boolean | Promise<boolean>;
  /**
   * R112e: one check of a watch step. Reads the page for `target` (the one being followed; none at the first check or after it was lost),
   * keeps it while the page still shows it, and otherwise picks a new one that fits the step's goal. Absent: the machine's agent does the
   * reading, one short turn per check.
   */
  watchRead?(p: { pane_id: string; step: StepSpec; target?: string }): Promise<WatchReading>;
  /** R112e: a small picture of the page now (a stored reference), kept for the report. Absent: no pictures. */
  snap?(pane_id: string): Promise<string | undefined>;
  /**
   * R122: the agent is about to work a step out live on the pane: start following what it does, so the step can become a skill.
   * Returns a token for learnEnd, or undefined when nothing is followed (no learning here, the pane is already followed, a skill is being repaired).
   */
  learnBegin?(p: { pane_id: string; step: StepSpec }): Promise<string | undefined>;
  /**
   * R122: the agent's try is over and the done-when was checked. confirmed: what it did is saved as a skill for the app (blanks from the typed
   * values) and the skill's name comes back; not confirmed: nothing is saved. Always called once for a token learnBegin gave.
   */
  learnEnd?(p: { pane_id: string; token: string; step: StepSpec; confirmed: boolean }): Promise<{ skill?: string } | undefined>;
  /** R122: a step tried a learned skill: confirmed keeps its test result (it works), not confirmed hands it to the skill repair. */
  skillResult?(p: { pane_id: string; name: string; confirmed: boolean; message: string }): Promise<void>;
}

/** m:ss of a number of seconds. */
export function clockText(sec: number): string {
  const s = Math.max(0, Math.round(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/**
 * R112e: the ONE short line a watch posts in chat at a check: the time, the target and what changed. `prev` is the last readable check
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

/** R112e: the ONE plain question when a watch could not read the page at two checks in a row. */
export function watchPausedQuestion(p: { step: number; steps: number; instruction: string; at_s: number; detail: string }): string {
  return (
    `I stopped watching at ${clockText(p.at_s)} in step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". I could not read the page at the last two checks (${clip(p.detail, 100)}). ` +
    `Nothing else is running. Reply Retry (keep watching), Skip (end the watch and go on to the next step) or Stop (end the mission).`
  );
}

/** R112e: the JSON a machine's agent answers a watch check with: the first {...} in its text, read into a WatchReading (unreadable when it says none). */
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

function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

function wayOf(v: unknown): StepSpec["way_hint"] | undefined {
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
    const way = wayOf(o["way_hint"]);
    out.push({
      n: i + 1,
      instruction,
      goal: str(o["goal"]) ?? instruction,
      done_when: str(o["done_when"]) ?? instruction,
      kind: o["kind"] === "watch" ? "watch" : "once",
      ...(typeof o["every_s"] === "number" ? { every_s: o["every_s"] } : {}),
      ...(typeof o["for_min"] === "number" ? { for_min: o["for_min"] } : {}),
      ...(way !== undefined ? { way_hint: way } : {}),
    });
  });
  return out;
}

const STOP = new Set(
  ("the a an and or of to in on at is are be it its it's this that with for from by as not no then than but if when while has have had can " +
    "says say said show shows shown showing displays display displayed appear appears visible one any each there their into onto being been now").split(" "),
);

interface Words {
  /** Names, numbers, quoted phrases and ON/OFF: must all be on the page. */
  must: string[];
  /** Plain content words. */
  plain: string[];
}

function wordsOf(doneWhen: string): Words {
  const must: string[] = [];
  const plain: string[] = [];
  let text = doneWhen;
  for (const m of text.matchAll(/["“']([^"”']{2,60})["”']/g)) must.push(m[1]!.toLowerCase());
  text = text.replace(/["“'][^"”']{2,60}["”']/g, " ");
  const tokens = text.split(/[^A-Za-z0-9]+/).filter(Boolean);
  const seen = new Set<string>();
  tokens.forEach((raw, i) => {
    const w = raw.replace(/'s$/i, "");
    const low = w.toLowerCase();
    if (seen.has(low)) return;
    if (/^[A-Z]{2,}$/.test(w)) { must.push(w); seen.add(low); return; } // ON, OFF, SQ321
    if (/\d/.test(w)) { must.push(low); seen.add(low); return; }
    if (i > 0 && /^[A-Z][a-z]/.test(w) && !STOP.has(low)) { must.push(low); seen.add(low); return; } // a name: Changi
    if (w.length >= 4 && !STOP.has(low)) { plain.push(low); seen.add(low); }
  });
  return { must, plain };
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
 * The default check of a step's done-when against the page structure (the named elements and their states). It is deliberately
 * strict about what the owner named (a place, a number, ON or OFF) and loose about plain words; a smarter check can replace it
 * (StepPort.confirm). `evidence` is a short line of what the page showed.
 */
export function confirmDoneWhen(doneWhen: string, page: string[]): { confirmed: boolean; evidence: string } {
  const lines = page.join("\n");
  const text = lines.toLowerCase();
  const { must, plain } = wordsOf(doneWhen);
  const evidenceOf = (hits: string[]): string => {
    const want = hits.map((h) => h.toLowerCase());
    const rows = page.filter((l) => want.some((w) => l.toLowerCase().includes(w)));
    const picked = (rows.length > 0 ? rows : page).slice(0, 3);
    return clip(picked.join("; ") || "the page shows nothing I can read", 160);
  };
  if (page.length === 0) return { confirmed: false, evidence: "the page shows nothing I can read" };
  const missing = must.filter((w) => !onPage(w, text, lines));
  const present = plain.filter((w) => text.includes(w));
  if (missing.length > 0) return { confirmed: false, evidence: evidenceOf([...must, ...plain]) };
  if (must.length === 0) {
    const ok = plain.length === 0 || present.length / plain.length >= 0.6;
    return { confirmed: ok, evidence: evidenceOf(present.length > 0 ? present : plain) };
  }
  // names and states all show; a done-when that names more than that also needs one of its plain words on the page
  const ok = plain.length === 0 || present.length > 0 || must.length >= 2;
  return { confirmed: ok, evidence: evidenceOf([...must, ...present]) };
}

export type OwnerReply = "retry" | "skip" | "stop";

/** The owner's word in a chat reply: Retry (try again), Skip (next step), Stop (end the mission); undefined when it says none. */
export function replyOf(text: string): OwnerReply | undefined {
  const t = text.toLowerCase();
  if (/\b(stop|cancel|abort|quit|end it|end the mission)\b/.test(t)) return "stop";
  if (/\b(skip|next step|move on|go on without)\b/.test(t)) return "skip";
  if (/\b(retry|try again|again|redo)\b/.test(t)) return "retry";
  return undefined;
}

/** The ONE plain question a paused task asks the owner: which step, what was tried, what the page shows, the three answers. */
export function pausedQuestion(p: { step: number; steps: number; instruction: string; done_when: string; tried: StepWay[]; evidence: string }): string {
  const ways = p.tried.map((w) => (w === "skill" ? "a saved skill" : w === "direct" ? "the app's direct way" : "working on the page myself")).join(", then ");
  return (
    `I stopped at step ${p.step} of ${p.steps}: "${clip(p.instruction, 100)}". I tried ${ways || "the step"} but cannot confirm that ${clip(p.done_when, 100)}. ` +
    `The page shows: ${p.evidence}. Nothing else is running. Reply Retry (try this step again), Skip (go on to the next step) or Stop (end the mission).`
  );
}
