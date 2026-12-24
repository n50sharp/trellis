// The mission runner's words to the agent (specs/009-missions/spec.md decisions 2 and 3; R205-A brief; N22 split out of run.ts):
// the task body read as fields, the turn text of a task with no planned steps (turnTextFor), the run's brief, the plan status block,
// one planned step's turn text and one watch check's turn text. Also the Run record every runner module shares.
import { CANVAS_APP_RULE } from "./canvas_rule.ts";
import { clip } from "./progress.ts";
import { FINDING_RULE, LAYER_ON_RULE, NO_RELOAD_RULE, NO_SETTLE_WAIT_RULE, SEARCH_BOX_RULE, type PlaceAt } from "./step_check.ts";
import { STEP_DONE_ASK, type OwnerReply, type StepPick, type StepResult, type StepSpec } from "./steps.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { MODE_RULES, type Mode } from "../trust/modes.ts";
import { askBeforeEachStep, askWhenUnconfirmed } from "../trust/policy.ts";
import type { RunnerApp, Steer, TaskAssign } from "./types.ts";

/** Tools a mission agent gets (registry names): the five pane tools plus mission_finding. */
export const MISSION_TOOLS = ["pane_open", "pane_snapshot", "pane_act", "pane_lease", "pane_list", "mission_finding"] as const;

/** A step on a desktop app also gets these two tools (they take the window the app host handed over). */
export const DESKTOP_TOOLS = ["desktop_snapshot", "desktop_act"] as const;

/** A mission task gets about 10 minutes per step. */
export const MISSION_WALL_PER_STEP_S = 600;
/** ...and at most 60 minutes. */
export const MISSION_WALL_MAX_S = 3600;
/** The agent's usual turn time limit (caps.wall_s 600) when the node does not say. */
export const DEFAULT_AGENT_WALL_S = 600;

export interface Run {
  task: TaskAssign;
  mission_id: string;
  app: RunnerApp;
  pane_id: string;
  /** The desktop window the host gave this step (desktop_snapshot / desktop_act take it as `window`). */
  window_query?: { name: string; process?: string };
  /** The pane is a tab the owner attached in their own browser: the step works in it and nothing here closes it. */
  attached?: boolean;
  running: boolean;
  steps: number;
  steers: Steer[];
  detail?: string;
  /** The highest "Step N:" the agent's progress notes named this run (none seen: step 1). */
  stepNow?: number;
  /** Set with a cap line in `detail`: the step the task stopped on and the owner's step count (sent as numbers on task.blocked). */
  capStep?: { step: number; steps: number };
  /** A watch job from Agent Chat: the first look is progress, not the end (the mission keeps running while the watch lives). */
  watch?: boolean;
  /** The owner's clean-up step: closes the mission's apps on this machine, opens nothing, runs no agent turn. */
  cleanup?: boolean;
  /** The machine's one ordered task ends with the owner's clean-up step: the apps this mission opened here close when the steps end. */
  cleanupLast?: boolean;
  /** The pane this run's agent last acted on (its own pane when the step starts); carried on its chat lines as acting_pane. */
  acting?: string;
  /** The agent and session of the running turn (set by runMission): owner steers go straight to it. */
  agent?: string;
  session_id?: string;
  /** Set while a step waits for the owner's Retry / Skip / Stop (the task is paused; nothing else runs). */
  asking?: { step: number; answer(r: OwnerReply, named?: number): void };
  /** The step the owner's last answer named ("go to step 5"), read by the step loop after the pause. */
  named?: number;
  /** What each planned once step ended with (way used, confirmed or not, short page evidence), kept for the report. */
  stepResults?: StepResult[];
  /** What the app command of the step being worked picked, until that step's result is made (its pick, unless the agent then chose another). */
  pickSeen?: { step: number; pick: StepPick };
  /** What was steered to this task, and when: advice for a stuck step's next try. */
  heard?: Array<{ at: number; text: string }>;
  /** A step of this run went on with doubt (or on the agent's word): from then a bare "Stop" ends the task. */
  doubted?: boolean;
  /** The places the plan's steps name with coordinates, for a step that moves the map to one of them. */
  places?: PlaceAt[];
  /** The page the last readable check saw, and the one the current step started from (for a map move with no known coordinates). */
  lastSeen?: string[];
  stepStartPage?: string[] | undefined;
  /** What the agent typed during the try being checked (from its action lines); an echo of it on the page is never evidence. */
  typedNow?: string[];
  /** The owner said that Stop. */
  stopAsked?: boolean;
  /** The run's agent turn came back (its work here is over): it no longer keeps the mission's tab hold live. */
  turnDone?: boolean;
  /** Set while a planned step's agent turn runs: ends the wait on it at once (the owner's Stop, archive). */
  cutTurn?: () => void;
  /** Set while a skill replay or the app's direct way runs: the owner's Stop ends the wait on it at once (no agent turn to cancel). */
  cutWay?: () => void;
  /** Set while a watch step runs: the owner's Stop ends the watch at once (steer), whatever the watch is waiting on. */
  watching?: { stop(): void };
  /** The planned steps' count, and when (runner clock) the step being worked was posted as begun: a cap line says that step's real minutes. */
  stepTotal?: number;
  stepSince?: number;
  /** The run's planned steps (an owner's Change replaces one in place) and the step it started from, for the plan status block. */
  specs?: StepSpec[];
  resumeFrom?: number;
  /** The model the task's turns run on: the owner's talk turn uses the same one. */
  model?: string;
}

export type Body = Record<string, unknown>;

export function parseBody(body: TaskAssign["body"]): Body {
  if (typeof body !== "string") return body;
  try {
    const v: unknown = JSON.parse(body);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Body) : { instruction: body };
  } catch {
    return { instruction: body };
  }
}

export function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

export function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
}

/** The owner's steps of a task body, without the clean-up step this machine does itself. */
function ownerSteps(body: Body): string[] {
  const all = strList(body["steps"]);
  return body["cleanup_last"] === true ? all.slice(0, -1) : all;
}

/** How many of the owner's steps a task body holds, not counting the clean-up step this machine does itself. */
export function missionStepCount(body: Body): number {
  const n = ownerSteps(body).length;
  // Continue: the steps before resume_from_step are done, so the fresh time budget is for the steps left.
  return n === 0 ? 0 : Math.max(1, n - (missionResumeStep(body) - 1));
}

/**
 * Continue: the 1-based step a re-dispatched task starts from (body.resume_from_step). 1 when the body says none, or a number
 * that does not fit the task's own steps (never past the last owner step: the clean-up step stays last).
 */
export function missionResumeStep(body: Body): number {
  const v = body["resume_from_step"];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 2) return 1;
  const n = ownerSteps(body).length;
  return n === 0 ? 1 : Math.min(v, n);
}

/** v1.4.7 nc3: this task was running when its machine dropped out, and went out again (plan/resume.ts dropBodyOf). */
export const afterDrop = (body: Body): boolean => body["resume_after_drop"] === true;

/** nc3: what the agent is told about the work that was running when the machine dropped out (`what`: "this step", "this job"). */
export function dropWords(what: string): string {
  return `The machine dropped out while ${what} was running, so it may be done, half done or not started. Look at the app first, before you click or type anything. Do only what is missing. Do not repeat what is already done, above all anything that saves, sends, deletes, buys or uploads: if you cannot see whether that went through, do not do it again and say so.`;
}

/**
 * The turn time limit (seconds) for a mission task of `steps` steps: about 10 minutes per step, never less than the
 * agent's own limit, at most 60 minutes. A task with no steps list (steps 0) returns undefined: the agent keeps its default.
 */
export function missionWallSeconds(steps: number, agentWallS: number = DEFAULT_AGENT_WALL_S): number | undefined {
  if (!Number.isFinite(steps) || steps <= 0) return undefined;
  const own = Number.isFinite(agentWallS) && agentWallS > 0 ? agentWallS : DEFAULT_AGENT_WALL_S;
  return Math.min(Math.max(Math.floor(steps) * MISSION_WALL_PER_STEP_S, own), Math.max(MISSION_WALL_MAX_S, own));
}

/** The task's app record: task.app, else body.app, else a web record on body.app_origin (fan-out default). */
export function appOf(task: TaskAssign, body: Body): RunnerApp | undefined {
  const raw = (task["app"] ?? body["app"]) as unknown;
  if (typeof raw === "object" && raw !== null) {
    const r = raw as Record<string, unknown>;
    const app_id = str(r["app_id"]) ?? str(task.app_id) ?? "";
    const name = str(r["name"]);
    if (r["source"] === "desktop") {
      const command = str(r["command"]);
      return command ? { app_id, source: "desktop", command, ...(name ? { name } : {}) } : undefined;
    }
    const origin = str(r["origin"]) ?? str(body["app_origin"]);
    return origin ? { app_id: app_id || origin, source: "web", origin, ...(name ? { name } : {}) } : undefined;
  }
  const origin = str(typeof raw === "string" ? raw : undefined) ?? str(body["app_origin"]);
  return origin ? { app_id: str(task.app_id) ?? origin, source: "web", origin } : undefined;
}

export const NO_APP: RunnerApp = { app_id: "", source: "web", origin: "" };

/** The key of an app for pane reuse: the web origin, or the desktop launch command. */
export function appKeyOf(app: RunnerApp): string {
  return app.source === "web" ? app.origin : `desktop:${app.command}`;
}

export const SENSITIVE_STEP_RE = /\b(save|saving|send|sending|delete|deleting|buy|buying|purchase|purchasing|upload|uploading)\b/i;

/** true when any step in the task saves, sends, deletes, buys or uploads (still asks even after plan approval). */
export function taskNeedsStepApproval(body: Body): boolean {
  const texts: string[] = [];
  const steps = strList(body["steps"]);
  if (steps.length > 0) texts.push(...steps);
  else {
    const inst = str(body["instruction"]) ?? str(body["text"]);
    if (inst) texts.push(inst);
  }
  const meta = Array.isArray(body["steps_meta"]) ? (body["steps_meta"] as Array<Record<string, unknown>>) : [];
  for (const m of meta) {
    if (typeof m?.instruction === "string") texts.push(m.instruction);
    if (typeof m?.goal === "string") texts.push(m.goal);
  }
  return texts.some((t) => SENSITIVE_STEP_RE.test(t));
}

/** The tools for one turn of this run: the pane tools, plus the two desktop tools when the step's app is a desktop app. */
export function missionToolsFor(run: Run): string[] {
  return run.app.source === "desktop" ? [...MISSION_TOOLS, ...DESKTOP_TOOLS] : [...MISSION_TOOLS];
}

/** Where the step's app is, in the words the agent is told. */
function whereOf(run: Run): string {
  if (run.app.source === "web") return run.attached ? `web app at ${run.app.origin}, in the tab the owner attached in their own browser` : `web app at ${run.app.origin}`;
  const w = run.window_query;
  return w ? `desktop app (${run.app.command}), its window "${w.name}"${w.process ? ` of ${w.process}` : ""}` : `desktop app (${run.app.command}) on the virtual desktop`;
}

/** The extra rules for a desktop window and for the owner's attached tab. */
export function appRuleLines(run: Run): string[] {
  const out: string[] = [];
  if (run.app.source === "desktop" && run.window_query) {
    out.push(`Work in that window with desktop_snapshot and desktop_act, giving window {"name": ${JSON.stringify(run.window_query.name)}${run.window_query.process ? `, "process": ${JSON.stringify(run.window_query.process)}` : ""}}. Do not start the app again, and do not close it.`);
  }
  if (run.attached) out.push("This tab is the owner's own: work in it, but never close it and never leave the app's pages for another site.");
  return out;
}

const TOOLS_LINE = `Use the tools ${MISSION_TOOLS.join(", ")}. Record anything you find with mission_finding. If a step needs a tool you do not have, stop and say what you need in plain words.`;

/** The fixed rules of a mission turn (said once per run in the brief, and in a task's one turn when it has no planned steps). */
function fixedRuleLines(): string[] {
  return [
    NO_RELOAD_RULE, LAYER_ON_RULE, SEARCH_BOX_RULE, // R168
    NO_SETTLE_WAIT_RULE, FINDING_RULE, // R174
    CANVAS_APP_RULE, // D40
    PLAIN_REPLY, // R69: the owner reads this answer in Agent Chat
    TOOLS_LINE,
  ];
}

/** The mission's objective and the interests to report, as the body or the task says them. */
function objectiveLines(run: Run, body: Body): string[] {
  const out: string[] = [];
  const objective = str(body["objective"]) ?? str(run.task["objective"]);
  if (objective) out.push(`Mission objective: ${objective}`);
  const interests = strList(body["interests"] ?? run.task["interests"]);
  if (interests.length > 0) out.push(`Report anything about: ${interests.join("; ")}`);
  return out;
}

/** The turn text of a task with no planned steps: the whole instruction and steps list, as ONE agent turn. */
export function turnTextFor(run: Run, body: Body, notes: string[], openPanes: Array<{ pane_id: string; app: string }> = []): string {
  const lines = [`Mission ${run.mission_id}, task ${run.task.task_id}.`, ...objectiveLines(run, body)];
  if (run.pane_id) {
    lines.push(`Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${whereOf(run)}, pane ${run.pane_id}.`);
    lines.push(...appRuleLines(run));
  }
  const others = openPanes.filter((p) => p.pane_id !== run.pane_id);
  if (others.length > 0) {
    lines.push(`This mission already has these apps open on this machine: ${others.map((p) => `${p.app} (pane ${p.pane_id})`).join("; ")}. Use that pane for the app (pane_snapshot, pane_act); never open the same app a second time with pane_open.`);
  }
  lines.push(`Instruction: ${str(body["instruction"]) ?? str(body["text"]) ?? ""}`);
  // The machine's steps are ONE task, in the owner's order; a clean-up step last is done by this machine when the steps end.
  const all = strList(body["steps"]);
  const steps = ownerSteps(body);
  if (steps.length > 0) lines.push("Steps:", ...steps.map((s, i) => `${i + 1}. ${s}`));
  // Continue: this task was started again from the step an earlier run stopped on; the steps before it are done.
  const from = missionResumeStep(body);
  if (steps.length > 0 && from > 1) lines.push(`Steps 1..${from - 1} are done; continue from step ${from}. Do not repeat the finished steps.`);
  if (afterDrop(body)) lines.push(dropWords(from > 1 ? `step ${from}` : "this task"));
  // The owner sees which step a stopped task was on: the agent starts each progress note with the step number.
  if (steps.length > 0) lines.push(`Start each progress note with "Step N:" for the step you are on (for example "Step 2: filling in the form"), N being the number in the list above.`);
  if (body["cleanup_last"] === true && all.length > 0) lines.push(`The last step ("${all[all.length - 1]}") is done for you when the steps above end: this machine closes the apps this mission opened. Do not close anything yourself, and do not skip or reorder the steps.`);
  else if (steps.length > 1) lines.push("Do the steps in this order, one after the other, in the same app pane.");
  const watch = body["watch"] as { every_minutes?: unknown } | undefined;
  const report = str(body["report_when"]);
  if (watch) {
    const every = typeof watch.every_minutes === "number" && watch.every_minutes >= 1 ? watch.every_minutes : 5;
    lines.push(`This is a watch job: do the first look now. After you, the machine's agent re-checks every ${every} minutes and tells the owner in Agent Chat${report ? ` when ${report}` : ""}. Say in your result what you saw.`);
  } else if (report) lines.push(`Tell the owner when: ${report}`);
  for (const n of notes) lines.push(`Owner note: ${n}`);
  lines.push(...fixedRuleLines());
  return lines.join("\n");
}

/** Where the step's app is and which pane or window to use (in the brief, and in every later step prompt so compaction never loses it). */
export function paneLine(run: Run): string {
  return `Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${whereOf(run)}, pane ${run.pane_id}. ${run.window_query ? "Use that window (desktop_snapshot, desktop_act)" : "Use that pane (pane_snapshot, pane_act)"}; never open the same app a second time.`;
}

/**
 * The run's brief, sent once per run in the mission's session (it rides the run's first agent step turn): the mission and its
 * objective, the mode, the WHOLE step list with each done-when, the app and pane, and the fixed rules.
 */
export function missionBrief(run: Run, body: Body, specs: StepSpec[], mode: Mode | undefined, from = 1): string {
  const name = str(body["mission_name"]);
  const lines = [`Mission brief (once per run; keep it for every step): mission ${run.mission_id}${name ? ` "${name}"` : ""}, task ${run.task.task_id}. I give you this machine's steps one at a time and check each one against its done-when on the page.`];
  lines.push(...objectiveLines(run, body));
  if (mode) lines.push(`Mode: ${MODE_RULES[mode].label}${askBeforeEachStep(mode) ? " (the owner approves each step before it runs)" : !askWhenUnconfirmed(mode) ? " (no questions: a step that fails ends the run with a report)" : ""}.`);
  lines.push(`This machine's steps (${specs.length}), in order:`);
  for (const sp of specs) {
    const goal = sp.goal !== sp.instruction ? ` Goal: ${clip(sp.goal, 160)}.` : "";
    const watch = sp.kind === "watch" ? ` (a watch: every ${sp.every_s ?? 60} s for ${sp.for_min ?? 5} min; I run the checks)` : "";
    lines.push(`${sp.n}. ${clip(sp.instruction, 240)}.${goal} Done when: ${clip(sp.done_when, 200)}.${watch}`);
  }
  if (from > 1) lines.push(`Steps 1..${from - 1} were done in an earlier run; this run starts at step ${from}. Do not repeat them.`);
  if (run.pane_id) lines.push(paneLine(run), ...appRuleLines(run));
  lines.push(...fixedRuleLines());
  lines.push("End of the brief.");
  return lines.join("\n");
}

/** The plan status lines' cap (header included). */
export const PLAN_STATUS_MAX = 15;

/**
 * The plan status block re-sent with every step (so the plan survives compaction): one line per step, done / now / next /
 * skipped / changed by the owner, at most PLAN_STATUS_MAX lines (a long plan shows the steps around the current one and counts the rest).
 */
export function planStatusLines(specs: StepSpec[], results: StepResult[], now: number, from = 1): string[] {
  const total = specs.length;
  const nowAt = Math.max(0, specs.findIndex((sp) => sp.n === now));
  const latest = (n: number): StepResult | undefined => results.findLast((x) => x.step === n);
  // the step texts are in the brief and in "Do ONLY this step now": a row names the step by its number only (a row that repeated the text
  // would put every step's words in every prompt)
  const row = (sp: StepSpec, k: number): string => {
    const r = latest(sp.n);
    const changed = (sp as EditedSpec).edited_from !== undefined ? " (changed by the owner)" : "";
    if (sp.n === now) return `${sp.n} → now${changed}`;
    if (r?.skipped) return `${sp.n} skipped by the owner`;
    if (r?.confirmed) return `${sp.n} ✓ ${r.by_owner ? "confirmed by the owner" : r.doubt ? "done with doubt" : "confirmed"}: ${clip(r.evidence, 80)}`;
    if (r) return `${sp.n} ✗ not confirmed: ${clip(r.evidence, 80)}`;
    if (sp.n < from) return `${sp.n} ✓ done in an earlier run`;
    return `${sp.n} ○ ${k === nowAt + 1 ? "next" : "later"}${changed}`;
  };
  const head = `Plan (step ${now} of ${total}):`;
  const room = PLAN_STATUS_MAX - 1;
  if (total <= room) return [head, ...specs.map(row)];
  // a long plan: the steps around the current one; the earlier and later ones counted on one line each
  const shown = room - 2;
  const start = Math.min(Math.max(0, nowAt - 3), total - shown);
  const end = start + shown;
  const out = [head];
  if (start > 0) {
    const before = specs.slice(0, start).map((sp) => latest(sp.n));
    const ok = before.filter((r) => r?.confirmed && !r.skipped).length;
    const skipped = before.filter((r) => r?.skipped).length;
    out.push(`${specs[0]!.n}-${specs[start - 1]!.n}: ${ok} confirmed, ${skipped} skipped, ${start - ok - skipped} not confirmed or done earlier`);
  }
  out.push(...specs.slice(start, end).map((sp, j) => row(sp, start + j)));
  if (end < total) out.push(`${specs[end]!.n}-${specs[total - 1]!.n}: still to do`);
  return out;
}

/**
 * The turn text for ONE planned step: its goal and done-when (the agent works the page until the page shows it).
 * "Now do step N of M" with the plan status block; `preface` (the run's brief when this is its first agent step turn, and the
 * runner notes since the last turn) comes first. The fixed rules are in the brief, not repeated here.
 */
export function stepTurnText(run: Run, body: Body, spec: StepSpec, again: string[] = [], skills: string[] = [], plan: { preface?: string[]; status?: string[] } = {}): string {
  const preface = plan.preface ?? [];
  const briefed = preface.some((l) => l.startsWith("Mission brief"));
  const lines = [...preface];
  lines.push(`Mission ${run.mission_id}, task ${run.task.task_id}. Now do step ${spec.n} of ${run.stepTotal ?? spec.n}.`);
  if (!briefed) {
    const objective = str(body["objective"]) ?? str(run.task["objective"]);
    if (objective) lines.push(`Mission objective: ${objective}`);
    lines.push(paneLine(run), ...appRuleLines(run));
  }
  lines.push(`Do ONLY this step now: ${spec.instruction}`);
  if (spec.goal !== spec.instruction) lines.push(`Its goal: ${spec.goal}`);
  lines.push(...(plan.status ?? []));
  lines.push(...skills); // R160: the app's working skills and the rule to use one that fits (empty when the app has none)
  lines.push(`Done when: ${spec.done_when}. The result of your last pane_act already shows the page (read it with pane_snapshot only when it did not); stop as soon as the page shows this, and say what it shows. If it cannot be reached, say what the page shows instead.`);
  lines.push(...again);
  lines.push(STEP_DONE_ASK);
  return lines.join("\n");
}

/** The line of a watch check that follows what an earlier step picked: that one by name and ids, and no other. */
function pickLine(pick: StepPick): string {
  const ids = Object.entries(pick.ids).filter(([, v]) => v.toLowerCase() !== pick.name.toLowerCase()).map(([k, v]) => `, ${k} ${v}`).join("");
  return `The target you follow: ${pick.name}${ids}. It was picked in an earlier step. Look at the page for it (select it on the page if its details are not showing) and answer with "target":${JSON.stringify(pick.name)}. If the page does not show it, answer "readable":false and say so; never follow another one in its place.`;
}

/** One watch check done by the machine's agent: look at the page, keep the target while it shows, else pick one that fits the goal (a `pick` from an earlier step is never replaced). */
export function watchTurnText(run: Run, spec: StepSpec, target: string | undefined, notLive?: { target: string | undefined; reason: string }, pick?: StepPick): string {
  const lines = [`Mission ${run.mission_id}, task ${run.task.task_id}.`];
  const where = run.app.source === "web" ? `web app at ${run.app.origin}` : `desktop app (${run.app.command}) on the virtual desktop`;
  lines.push(`Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${where}, pane ${run.pane_id}. Use that pane (pane_snapshot); never open the same app a second time.`);
  lines.push(`You are watching: ${spec.instruction}`);
  lines.push(`Goal: ${spec.goal}`);
  if (spec.command) lines.push(`The app's command cannot give this now: read where the aircraft is from the app's own panel for the selected aircraft (its position, altitude and the time it shows).`);
  if (notLive) {
    // The app command's data is not live: the agent reads what the page itself shows now, and says the time it shows
    lines.push(`The data the app's command gave${notLive.target ? ` for ${notLive.target}` : ""} is not current: ${notLive.reason}. Do not use it. (A layer or feed shown as FALLBACK, a backup feed, is a WORKING state: judge only by the times, never call it failed.) Read the LIVE layer on the page itself (the map or list as it shows now), pick a target that fits the goal and is moving now${notLive.target ? ` (not ${notLive.target})` : ""}, and end \"detail\" with \"at HH:MM:SSZ\", the time the page shows for it, when it shows one.`);
  }
  lines.push(notLive ? `You have no target yet. Look at the page for what fits the goal and select it if the app needs that.` : pick ? pickLine(pick) : target ? `The target you follow: ${target}. Look at the page for it. If it is still there, keep it. If it is gone, pick a new one that fits the goal (select it on the page if the app needs that) and say so.` : `You have no target yet. Look at the page for what fits the goal (the thing already selected, else pick one that fits) and select it if the app needs that.`);
  lines.push(`This is ONE quick check: look, do not wander. Answer with ONE line of JSON and nothing else: {"readable":true,"target":"<its name>","detail":"<what the page shows about it now, in a few plain words>"}. Use "readable":false when the page cannot be read, and leave "target" out when nothing fits.`);
  lines.push(CANVAS_APP_RULE);
  lines.push(`Use the tools ${MISSION_TOOLS.join(", ")}.`);
  return lines.join("\n");
}

/** A planned step the owner changed before it ran (Apprentice "Change"): its text as planned rides along. */
export type EditedSpec = StepSpec & { edited_from?: string };

/** What a step result and its journal entry record of the owner's change (nothing for an unchanged step). */
export function editOf(spec: StepSpec): { edited_by?: "owner"; edited_from?: string } {
  const from = (spec as EditedSpec).edited_from;
  return from !== undefined ? { edited_by: "owner", edited_from: from } : {};
}
