// T107 minion mission runner (E36-S03; specs/009-missions/spec.md design decisions 2, 3, 9 and 10, scenarios 3
// and 4; spec 008 design decisions 1 and 7: apps are driven only through the A10 controller and the pane tools).
// It plugs into the existing A8 TaskRunner (T100) without editing it:
//   - hook       (TaskRunner.onTask): a task with mission_id opens the app its record names — `web`: a pane on the
//                origin (refused before launch when the node policy does not allow it); `desktop`: the E16-S08
//                virtual desktop running the launch command (same viewer). The turn text carries the instruction,
//                the mission objective and interests, and any steer note kept while the task was not running.
//   - agents()   wraps the AgentsPort: a mission turn runs through MissionAgentPort with the pane_* and
//                mission_finding tools; each agent step becomes a task.progress line (<= 200 chars) and steers
//                land after the current tool batch as the E28 `steer` event.
//   - storeResult(): the end of a mission turn stores a summary JSON blob as result_ref.
//   - sender()   wraps the FleetSender: task.* events of mission tasks carry mission_id; task.blocked carries the
//                detail (capability_gap need in plain words).
//   - steer()    the owner's words for a task (O2M `task.steer` {task_id, text, by}, or this machine's page). R205-B (design
//                research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.2), in order: (1) coded answers, no agent (Stop,
//                the words for this task's waiting approval card, Retry / Skip / "step N worked" / "go to step N"); (2) a turn of the
//                mission's session runs: the words go into it; (3) otherwise a talk turn in the mission's session, answered in the
//                mission's chat. A step that waits for the owner stays waiting. The next step does not start while a talk turn runs.
//   - stampPaneAction(): pane_action payloads appended for a mission canvas carry mission_id and task_id.
//   - stuck step (D109b): a once step not confirmed gets ONE more agent turn, told what was tried, what the page showed and the
//     advice posted since the step began, to do it a different way; only then the owner is asked. A later try that says it did
//     the step, on a page showing its place, goes on "with doubt". Steps that save, send, delete, buy or upload get neither.
//     (Wording and the hard cap after Hermes agent/tool_guardrails.py "choose a different approach", MIT, Nous Research.)
//   - one task per machine (v0.11.1 D48): the owner's steps for this machine are ONE task (body.steps, in order; a clean-up step
//                last = body.cleanup_last, run after the steps end). ONE pane per app serves every step (#panes); endMission() closes them.
//   - modes      (R197, v1.1.1 D16): ONE gate from the mission's mode (the newest this node learnt, else the mode stamped on the task):
//                Apprentice asks Approve / Change / Skip / Stop on this machine before EVERY planned step (#askStep; a task with no
//                planned steps asks once at its start); Change runs the owner's text, recorded edited_by owner. Operator asks ONCE here
//                at the start of the run; a failed step still asks Retry / Skip / Stop. Supervisor never asks here: a failed step gets
//                its one extra try, then the run stops with a report line (no waiting question). Asks are per run, never cached per
//                mission (D48's cache let run 15's successor run unasked); chat-work tasks pass the same gate; a mode change applies
//                from the next step.
//   - R205-A     (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md 2.1): ONE session per mission on this machine
//                (mission:<mission_id>, mission_session.ts; the TaskRunner runs every task of the mission in it). #runSteps sends the brief
//                once per run (objective, mode, the WHOLE step list with done-when, app and pane, fixed rules): it rides the run's first
//                agent step turn, so it costs no model call of its own. Each step turn says "Now do step N of M" with the plan status
//                (done / now / next / skipped / changed, <= 15 lines); runner notes (a step's check, the owner's decision) ride the next
//                turn. One turn at a time per mission session (MissionSession.step).
//   - clean-up   (R68): a task whose body says cleanup (the owner wrote a clean-up step) opens no app and runs no agent turn:
//                it closes every app this mission opened on this machine (AppHost.closeMission) and ends done. Nothing else
//                closes a mission's apps (a task's end does not), so an owner-opened app or attached tab always stays.
//   - R205-D     (design 2.3, pane_claims.ts): the mission claims every pane it opens, and its desktop app, which cannot be split.
//                Another mission needing that app waits: one chat line, a look every 10 s, after 2 min the owner is asked (Apprentice,
//                Operator) or the task stops with a report line (Supervisor). A web app never waits: its second mission opens its own tab
//                (R180). Claims end with the mission, a stop here or its clean-up step.
// Failures (agent crash, app crash, an expired approval, a capability gap) end in task.blocked (the canvas stays open,
// R68); nothing is retried here (the T101 breaker decides).

import type { minion } from "@trellis/fleet";
import { CANVAS_APP_RULE } from "./canvas_rule.ts";
import { learnedShown, pageLinesFor, wayOfStep } from "../learn/plan_journal_words.ts";
import { capText, stepFromSummary } from "./cap_text.ts";
import { ACTION_MAX, actionLine, clip, inputsWords, plainText, progressLine, RESULT_MAX, resultJson } from "./progress.ts";
import { CHECK_CAP_MS, FINDING_RULE, LATE, LAYER_ON_RULE, NO_RELOAD_RULE, NO_SETTLE_WAIT_RULE, SEARCH_BOX_RULE, evidencePage, isPlaceStep, lenientVerdict, notDoneWords, nothingChosen, pickWords, placeEvidence, placesOf, saidNotDone, withinCap, type PlaceAt } from "./step_check.ts";
import { ageWords, DEFAULT_STALE_AFTER_S, FROZEN_AFTER_CHECKS, isOld, stampInText } from "./fresh.ts";
import { appOpenStep, appShownOnPage, chatOnlyStep, checkLine, missingReportData, clockText, confirmDoneWhen, nothingChosenQuestion, pausedQuestion, placeShown, OWNER_ANSWERS, readingOf, replyOf, saidDone, stepNamedIn, workedNotWaitingLine, specsOf, STEP_DONE_ASK, stuckLines, watchPausedQuestion, notLiveLine, watchStaleQuestion, type NotLive, type OwnerReply, type StepPort, type StepResult, type StepSkillResult, type StepSpec, type StepWay, type WatchReading, type WatchResult, type WatchTargetSpan, skillPromptLines } from "./steps.ts";
import { PLAIN_REPLY } from "../chat/plain_reply.ts";
import { MODE_RULES, type Mode } from "../trust/modes.ts";
import { runApprovals, type RunDecision } from "../trust/run_approvals.ts";
import type { AgentStep, AppHost, MissionAgentPort, MissionTurnOutcome, RunnerApp, Steer, TaskAssign, TaskSteer, TurnIO } from "./types.ts";
import { missionSessions, ownerWords, type MissionSession, type MissionSessions } from "./mission_session.ts";
import { approvalWordOf, missionWordOf } from "../assist/mission_words.ts";
import { answerByWords } from "../assist/api.ts";
import { runApprovalMessage } from "../assist/approvals.ts";
import { ChatDropped } from "../assist/turn_queue.ts";
import { APP_ASK_AFTER_MS, APP_RECHECK_MS, appWaitLine, claimKeyOf, PaneClaims, type ClaimOwner } from "./pane_claims.ts";

/** Tools a mission agent gets (registry names): the five pane tools plus mission_finding (T108). */
export const MISSION_TOOLS = ["pane_open", "pane_snapshot", "pane_act", "pane_lease", "pane_list", "mission_finding"] as const;

/** R113l: a step on a desktop app also gets these two tools (they take the window the app host handed over). */
export const DESKTOP_TOOLS = ["desktop_snapshot", "desktop_act"] as const;

export const BLOCK_ORIGIN_NOT_ALLOWED = "origin_not_allowed";
export const BLOCK_APP_UNAVAILABLE = "app_unavailable";
export const BLOCK_APP_CRASH = "app_crash";
export const BLOCK_AGENT_CRASH = "agent_crash";
export const BLOCK_CAPABILITY_GAP = "capability_gap";
/** R73: the owner said no to a run in Apprentice mode (on this machine's page, or in Agent Chat on the overlord). */
export const BLOCK_OWNER_DENIED = "owner_denied";
/** R112d: a once step could not be confirmed after the agent's try, and the owner did not answer in time: the task ends blocked on that step (Continue works). */
export const BLOCK_STEP_UNCONFIRMED = "step_unconfirmed";
/** R112d: the owner answered Stop to the paused step's question. */
export const BLOCK_OWNER_STOPPED = "owner_stopped";
export const NOT_RUNNING_NOTE = "not running, note kept";
/** R112d: how long a paused step waits for the owner's Retry / Skip / Stop before the task ends blocked (default 30 minutes). */
export const DEFAULT_PAUSE_WAIT_MS = 30 * 60_000;
/** R183: how long the runner waits after a plan step ends (confirmed, skipped or answered) before the next step starts (ms; default 3 s). */
export const DEFAULT_STEP_PAUSE_MS = 3000;
/** D39: the longest answer text carried in task.result (generous: a full machine answer, not a clip). */
const ANSWER_CAP = 60_000;

/** The plain answer inside a stored result: a mission turn stores a summary JSON ({summary}), a plain task stores the text. */
function answerOf(stored: string): string {
  const t = stored.trim();
  try {
    const j = JSON.parse(t) as { summary?: unknown } | null;
    if (j && typeof j === "object" && typeof j.summary === "string") return j.summary.trim();
  } catch { /* plain text */ }
  return t;
}

export interface MissionRunnerOptions {
  host: AppHost;
  agent: MissionAgentPort;
  /** The node's policy: may this agent open the origin? (any http(s) origin it allows). */
  allowOrigin: (origin: string) => boolean;
  /** Stores a blob, returns its `sha256:` ref. */
  storeBlob: (text: string) => Promise<string>;
  /** Raw fleet sender, used for steer answers on tasks this runner does not run. */
  sender: minion.FleetSender;
  onError?: (err: unknown) => void;
  /** T148: called once when a mission task ends blocked with capability_gap (the gap handler's onTaskBlocked). */
  onGap?: (ev: { task_id: string; mission_id: string; need: string; run_id?: string; minion?: string }) => unknown;
  /** This minion's node id (task.assign carries none); names the minion that hit a gap. */
  node?: string;
  /** R68: how long a clean-up step waits for the mission's other tasks on this machine to end (default 10 minutes). */
  cleanupWaitMs?: number;
  /** R87: the agent's own turn time limit in seconds (its toml caps.wall_s); a mission task never gets less. Default 600. */
  agentWallS?: number;
  /** R112d: how a planned once step is run and confirmed (skill, direct way, page look). Absent: the task runs as one agent turn as before. */
  steps?: StepPort;
  /** R112d: how long a paused step waits for the owner's answer (ms; default 30 minutes). */
  pauseWaitMs?: number;
  /**
   * v1.1.1 D19 (R195): a step the check did not confirm keeps its live recording (StepPort.learnBegin) until the owner answers the paused
   * question: "step 4 worked" ends it confirmed (the skill is kept and marked working), any other answer ends it not confirmed. Absent:
   * the recording ends not confirmed at once, before the question (as before; the node wiring, aux-node missions.ts, sets it).
   */
  holdLearnForOwner?: boolean;
  /** R112e: the clock a watch step runs by (tests move it by hand). Default: Date.now and a real timer. */
  watchClock?: { now(): number; sleep(ms: number): Promise<void> };
  /** R166: data a watch reads whose own time is older than this many seconds is not live (default 300 = 5 minutes). */
  staleAfterS?: number;
  /** R159: the longest the check after an action may take (ms; default 4 s): one page read and the smarter check, together. */
  checkCapMs?: number;
  /** R159: how the check's cap waits (tests move a clock by hand). Default: a real timer. */
  checkSleep?: (ms: number) => Promise<void>;
  /**
   * R136: a step of this mission starts its turn here (awaited before the first agent turn, page check or pane action). The node moves the
   * owner's attached tabs to this mission now (wire_services.ts bindBrowserTabMission stepStarted), not on its next 3 s sync: in those
   * seconds the tab still carried the previous mission and the step's agent met it hidden / E_FORBIDDEN. A failure here never stops the step.
   */
  onStepStart?: (mission: { id: string; name: string }) => Promise<void> | void;
  /**
   * R180: a step of this mission starts on its pane (called right after onStepStart, before the first agent turn). The node puts that pane
   * on the mission's Main canvas (aux-node pane_canvas.ts emitPaneUse). Every chat line of the run also carries `acting_pane` (the pane the
   * step's agent last acted on, see notePaneUse), so the main machine follows a step on another machine too. A failure never stops the step.
   */
  onPaneUse?: (e: { mission_id: string; pane_id: string }) => void;
  /**
   * v1.0.11 Changi: a planned step's agent turn that does nothing (no tool step) for this long is stopped and said in the chat, and the
   * step goes on as a try that was not confirmed (ms; default 150 s). The v1.0.10 run sat 10 silent minutes on one step.
   */
  stepIdleMs?: number;
  /** v1.0.11 Changi: while a planned step's agent turn works, one chat line this often says what it is doing (ms; default 60 s). */
  stepHeartbeatMs?: number;
  /** R183: the pause after each plan step before the next one starts (ms; default 3000; 0 = none). Not after the last step; the owner's Stop ends it at once. */
  stepPauseMs?: number;
  /** R205-E: warms a mission session on task arrival (default: agent.warmSession when present). */
  warmSession?: (agent: string, session_id: string) => Promise<void>;
  /** R205-E: reads latest context usage {used, window, compactions?} for a mission session segment at brief() time. */
  contextUsage?: (session_id: string, mission_id: string) => { used?: number; window?: number; compactions?: number } | null | undefined | Promise<{ used?: number; window?: number; compactions?: number } | null | undefined>;
  /** R205-E: reads compaction count for a mission session segment at brief() time. */
  compactions?: (session_id: string, mission_id: string) => number | Promise<number>;
  /** R205-D: how often a mission waiting for another mission's app looks again (ms; default 10 s). */
  appRecheckMs?: number;
  /** R205-D: how long it waits before the owner is asked, or in Supervisor the task stops (ms; default 2 minutes). */
  appAskAfterMs?: number;
}

/** v1.0.11 Changi: the stop reason of a step's agent turn the runner cut off for doing nothing (never sent: the step goes on unconfirmed). */
export const STEP_IDLE = "step_idle";
export const DEFAULT_STEP_IDLE_MS = 150_000;
export const DEFAULT_STEP_HEARTBEAT_MS = 60_000;

/** R112e: the longest one watch check's agent reading may take (seconds), so a check never runs long past its time. */
const WATCH_READ_WALL_S = 60;
/** R112e rework: the last check read by the agent gets this fixed reading time and ENDS at for_min: it starts this many seconds before it, and every earlier read ends before that. */
const WATCH_FINAL_READ_S = 45;

/** R87: a mission task gets about 10 minutes per step. */
export const MISSION_WALL_PER_STEP_S = 600;
/** R87: ...and at most 60 minutes. */
export const MISSION_WALL_MAX_S = 3600;
/** R87: the agent's usual turn time limit (caps.wall_s 600) when the node does not say. */
export const DEFAULT_AGENT_WALL_S = 600;

/** R87: how many of the owner's steps a task body holds, not counting the clean-up step this machine does itself. */
export function missionStepCount(body: Record<string, unknown>): number {
  const all = strList(body["steps"]);
  const n = body["cleanup_last"] === true ? Math.max(0, all.length - 1) : all.length;
  // R87 Continue: the steps before resume_from_step are done, so the fresh time budget is for the steps left.
  return n === 0 ? 0 : Math.max(1, n - (missionResumeStep(body) - 1));
}

/**
 * R87 Continue: the 1-based step a re-dispatched task starts from (body.resume_from_step). 1 when the body says none, or a number
 * that does not fit the task's own steps (never past the last owner step: the clean-up step stays last).
 */
export function missionResumeStep(body: Record<string, unknown>): number {
  const v = body["resume_from_step"];
  if (typeof v !== "number" || !Number.isInteger(v) || v < 2) return 1;
  const all = strList(body["steps"]);
  const n = body["cleanup_last"] === true ? Math.max(0, all.length - 1) : all.length;
  return n === 0 ? 1 : Math.min(v, n);
}

/**
 * R87: the turn time limit (seconds) for a mission task of `steps` steps: about 10 minutes per step, never less than the
 * agent's own limit, at most 60 minutes. A task with no steps list (steps 0) returns undefined: the agent keeps its default.
 */
export function missionWallSeconds(steps: number, agentWallS: number = DEFAULT_AGENT_WALL_S): number | undefined {
  if (!Number.isFinite(steps) || steps <= 0) return undefined;
  const own = Number.isFinite(agentWallS) && agentWallS > 0 ? agentWallS : DEFAULT_AGENT_WALL_S;
  return Math.min(Math.max(Math.floor(steps) * MISSION_WALL_PER_STEP_S, own), Math.max(MISSION_WALL_MAX_S, own));
}

interface Run {
  task: TaskAssign;
  mission_id: string;
  app: RunnerApp;
  pane_id: string;
  /** R113l: the desktop window the host gave this step (desktop_snapshot / desktop_act take it as `window`). */
  window_query?: { name: string; process?: string };
  /** R113l: the pane is a tab the owner attached in their own browser: the step works in it and nothing here closes it. */
  attached?: boolean;
  running: boolean;
  steps: number;
  steers: Steer[];
  detail?: string;
  /** R87: the highest "Step N:" the agent's progress notes named this run (none seen: step 1). */
  stepNow?: number;
  /** R87: set with a cap line in `detail`: the step the task stopped on and the owner's step count (sent as numbers on task.blocked). */
  capStep?: { step: number; steps: number };
  /** R50: a watch job from Agent Chat: the first look is progress, not the end (the mission keeps running while the watch lives). */
  watch?: boolean;
  /** R68: the owner's clean-up step: closes the mission's apps on this machine, opens nothing, runs no agent turn. */
  cleanup?: boolean;
  /** D48: the machine's one ordered task ends with the owner's clean-up step: the apps this mission opened here close when the steps end. */
  cleanupLast?: boolean;
  /** R180: the pane this run's agent last acted on (its own pane when the step starts); carried on its chat lines as acting_pane. */
  acting?: string;
  /** The agent and session of the running turn (set by #runMission): owner steers go straight to it. */
  agent?: string;
  session_id?: string;
  /** R112d: set while a step waits for the owner's Retry / Skip / Stop (the task is paused; nothing else runs). */
  asking?: { step: number; answer(r: OwnerReply, named?: number): void };
  /** R195: the step the owner's last answer named ("go to step 5"), read by #runSteps after the pause. */
  named?: number;
  /** R112d: what each planned once step ended with (way used, confirmed or not, short page evidence), kept for the report. */
  stepResults?: StepResult[];
  /** D109b: what was steered to this task, and when: advice for a stuck step's next try. */
  heard?: Array<{ at: number; text: string }>;
  /** D109b: a step of this run went on with doubt (R159: or on the agent's word): from then a bare "Stop" ends the task. */
  doubted?: boolean;
  /** R159: the places the plan's steps name with coordinates, for a step that moves the map to one of them. */
  places?: PlaceAt[];
  /** Review t99bb8177: the page the last readable check saw, and the one the current step started from (for a map move with no known coordinates). */
  lastSeen?: string[];
  stepStartPage?: string[] | undefined;
  /** R175: what the agent typed during the try being checked (from its action lines); an echo of it on the page is never evidence. */
  typedNow?: string[];
  /** D109b: the owner said that Stop. */
  stopAsked?: boolean;
  /** R180: the run's agent turn came back (its work here is over): it no longer keeps the mission's tab hold live. */
  turnDone?: boolean;
  /** R146: set while a planned step's agent turn runs: ends the wait on it at once (the owner's Stop, archive). */
  cutTurn?: () => void;
  /** v1.0.12 review: set while a skill replay or the app's direct way runs: the owner's Stop ends the wait on it at once (no agent turn to cancel). */
  cutWay?: () => void;
  /** R112e: set while a watch step runs: the owner's Stop ends the watch at once (steer), whatever the watch is waiting on. */
  watching?: { stop(): void };
  /** v1.0.11: the planned steps' count, and when (runner clock) the step being worked was posted as begun: a cap line says that step's real minutes. */
  stepTotal?: number;
  stepSince?: number;
  /** R205-A: the run's planned steps (an owner's Change replaces one in place) and the step it started from, for the plan status block. */
  specs?: StepSpec[];
  resumeFrom?: number;
  /** R205-B: the model the task's turns run on: the owner's talk turn uses the same one. */
  model?: string;
}

type Body = Record<string, unknown>;

/** D109b: what the last try at a stuck step ended with, told to the next one. */
interface LastTry {
  tried: StepWay[];
  evidence: string;
  said?: string;
}

/** D109b: one try at a step: its result, the agent's own last words and the page as checked. */
interface Tried {
  result: StepResult;
  said?: string;
  page: string[];
  /** R195: the live recording of this try, held open for the owner's word (holdLearnForOwner); ended by #runSteps (#endHeld). */
  held?: string;
}

/** R173: the command watch's reading says no earlier answer gave it the thing to follow (command_step.ts commandArgs). */
const NO_PICK_RE = /no earlier answer gave it/i;

/** R148: what came of a skill or app command, in plain words ("done: <what it saw or said>", "failed: <why>"). */
function skillOutcome(res: StepSkillResult): string {
  const said = plainText(res.status === "done" ? (res.confirmed ?? res.message) : res.message, 160);
  const word = res.status === "done" ? "done" : res.status === "failed" ? "failed" : res.status === "needs_input" ? "needs an input" : "left to the agent";
  return said ? `${word}: ${said}` : word;
}

/** D109b: a whole message that only says stop (never a sentence that merely holds the word). */
/** v1.0.12 review: what #untilStop gives back when the owner's Stop came first. */
const CUT: unique symbol = Symbol("cut");
const BARE_STOP_RE = /^\s*(stop|stop the mission|stop it|end the mission)\s*[.!]*\s*$/i;
/** D109b: the newest advice lines given to a try, and the longest one of them. */
const ADVICE_MAX = 6;
const ADVICE_CHARS = 600;
/** R205-B: the words that skip or change the step an Apprentice ask waits on (approve / deny words are R202's approvalWordOf). */
const SKIP_ASK_RE = /^\s*(?:please\s+)?skip(?:\s+(?:it|this step|this|the step|step\s+(\d+)))?(?:\s+please)?\s*[.!]*\s*$/i;
const CHANGE_ASK_RE = /^\s*(?:please\s+)?change(?:\s+(?:it|this step|this|the step|step\s+(\d+)))?(?:\s+to\b|\s*:)\s*(\S[\s\S]*)$/i;
/** R205-B: the longest answer line (the minion page's work recorder keeps 600 characters of a line). */
const TALK_LINE_MAX = 600;
/** R205-B: how many ended tasks the owner can still talk to on this machine. */
const PAST_KEPT = 50;

function chatBodyOf(task: TaskAssign): Body {
  return parseBody(task.body);
}

function parseBody(body: TaskAssign["body"]): Body {
  if (typeof body !== "string") return body;
  try {
    const v: unknown = JSON.parse(body);
    return typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Body) : { instruction: body };
  } catch {
    return { instruction: body };
  }
}

function str(v: unknown): string | undefined {
  return typeof v === "string" && v !== "" ? v : undefined;
}

function strList(v: unknown): string[] {
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : [];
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

function webOrigin(origin: string): string | undefined {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

const NO_APP: RunnerApp = { app_id: "", source: "web", origin: "" };

/** D48: the key of an app for pane reuse: the web origin, or the desktop launch command. */
export function appKeyOf(app: RunnerApp): string {
  return app.source === "web" ? app.origin : `desktop:${app.command}`;
}

const SENSITIVE_STEP_RE = /\b(save|saving|send|sending|delete|deleting|buy|buying|purchase|purchasing|upload|uploading)\b/i;

/** R112c: true when any step in the task saves, sends, deletes, buys or uploads (still asks even after plan approval). */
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

/** R113l: the tools for one turn of this run: the pane tools, plus the two desktop tools when the step's app is a desktop app. */
function missionToolsFor(run: Run): string[] {
  return run.app.source === "desktop" ? [...MISSION_TOOLS, ...DESKTOP_TOOLS] : [...MISSION_TOOLS];
}

/** R113l: where the step's app is, in the words the agent is told. */
function whereOf(run: Run): string {
  if (run.app.source === "web") return run.attached ? `web app at ${run.app.origin}, in the tab the owner attached in their own browser` : `web app at ${run.app.origin}`;
  const w = run.window_query;
  return w ? `desktop app (${run.app.command}), its window "${w.name}"${w.process ? ` of ${w.process}` : ""}` : `desktop app (${run.app.command}) on the virtual desktop`;
}

/** R113l: the extra rules for a desktop window and for the owner's attached tab. */
function appRuleLines(run: Run): string[] {
  const out: string[] = [];
  if (run.app.source === "desktop" && run.window_query) {
    out.push(`Work in that window with desktop_snapshot and desktop_act, giving window {"name": ${JSON.stringify(run.window_query.name)}${run.window_query.process ? `, "process": ${JSON.stringify(run.window_query.process)}` : ""}}. Do not start the app again, and do not close it.`);
  }
  if (run.attached) out.push("This tab is the owner's own: work in it, but never close it and never leave the app's pages for another site.");
  return out;
}

export function turnTextFor(run: Run, body: Body, notes: string[], openPanes: Array<{ pane_id: string; app: string }> = []): string {
  const lines = [`Mission ${run.mission_id}, task ${run.task.task_id}.`];
  const objective = str(body["objective"]) ?? str(run.task["objective"]);
  if (objective) lines.push(`Mission objective: ${objective}`);
  const interests = strList(body["interests"] ?? run.task["interests"]);
  if (interests.length > 0) lines.push(`Report anything about: ${interests.join("; ")}`);
  if (run.pane_id) {
    lines.push(`Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${whereOf(run)}, pane ${run.pane_id}.`);
    lines.push(...appRuleLines(run));
  }
  const others = openPanes.filter((p) => p.pane_id !== run.pane_id);
  if (others.length > 0) {
    lines.push(`This mission already has these apps open on this machine: ${others.map((p) => `${p.app} (pane ${p.pane_id})`).join("; ")}. Use that pane for the app (pane_snapshot, pane_act); never open the same app a second time with pane_open.`);
  }
  lines.push(`Instruction: ${str(body["instruction"]) ?? str(body["text"]) ?? ""}`);
  // D48: the machine's steps are ONE task, in the owner's order; a clean-up step last is done by this machine when the steps end.
  const cleanupLast = body["cleanup_last"] === true;
  const all = strList(body["steps"]);
  const steps = cleanupLast ? all.slice(0, -1) : all;
  if (steps.length > 0) lines.push("Steps:", ...steps.map((s, i) => `${i + 1}. ${s}`));
  // R87 Continue: this task was started again from the step an earlier run stopped on; the steps before it are done.
  const from = missionResumeStep(body);
  if (steps.length > 0 && from > 1) lines.push(`Steps 1..${from - 1} are done; continue from step ${from}. Do not repeat the finished steps.`);
  // R87: the owner sees which step a stopped task was on: the agent starts each progress note with the step number.
  if (steps.length > 0) lines.push(`Start each progress note with "Step N:" for the step you are on (for example "Step 2: filling in the form"), N being the number in the list above.`);
  if (cleanupLast && all.length > 0) lines.push(`The last step ("${all[all.length - 1]}") is done for you when the steps above end: this machine closes the apps this mission opened. Do not close anything yourself, and do not skip or reorder the steps.`);
  else if (steps.length > 1) lines.push("Do the steps in this order, one after the other, in the same app pane.");
  const watch = body["watch"] as { every_minutes?: unknown } | undefined;
  const report = str(body["report_when"]);
  if (watch) {
    const every = typeof watch.every_minutes === "number" && watch.every_minutes >= 1 ? watch.every_minutes : 5;
    lines.push(`This is a watch job: do the first look now. After you, the machine's agent re-checks every ${every} minutes and tells the owner in Agent Chat${report ? ` when ${report}` : ""}. Say in your result what you saw.`);
  } else if (report) lines.push(`Tell the owner when: ${report}`);
  for (const n of notes) lines.push(`Owner note: ${n}`);
  lines.push(NO_RELOAD_RULE, LAYER_ON_RULE, SEARCH_BOX_RULE); // R168
  lines.push(NO_SETTLE_WAIT_RULE, FINDING_RULE); // R174
  lines.push(CANVAS_APP_RULE); // D40
  lines.push(PLAIN_REPLY); // R69: the owner reads this answer in Agent Chat
  lines.push(
    `Use the tools ${MISSION_TOOLS.join(", ")}. Record anything you find with mission_finding. ` +
      `If a step needs a tool you do not have, stop and say what you need in plain words.`,
  );
  return lines.join("\n");
}

/** R205-A: the fixed rules of a mission step, said once per run in the brief (before R205 they were repeated in every step prompt). */
function fixedRuleLines(): string[] {
  return [
    NO_RELOAD_RULE, LAYER_ON_RULE, SEARCH_BOX_RULE, // R168
    NO_SETTLE_WAIT_RULE, FINDING_RULE, // R174
    CANVAS_APP_RULE,
    PLAIN_REPLY,
    `Use the tools ${MISSION_TOOLS.join(", ")}. Record anything you find with mission_finding. If a step needs a tool you do not have, stop and say what you need in plain words.`,
  ];
}

/** R205-A: where the step's app is and which pane or window to use (in the brief, and in every later step prompt so compaction never loses it). */
function paneLine(run: Run): string {
  return `Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${whereOf(run)}, pane ${run.pane_id}. ${run.window_query ? "Use that window (desktop_snapshot, desktop_act)" : "Use that pane (pane_snapshot, pane_act)"}; never open the same app a second time.`;
}

/**
 * R205-A: the run's brief, sent once per run in the mission's session (it rides the run's first agent step turn): the mission and its
 * objective, the mode, the WHOLE step list with each done-when, the app and pane, and the fixed rules.
 */
function missionBrief(run: Run, body: Body, specs: StepSpec[], mode: Mode | undefined, from = 1): string {
  const name = str(body["mission_name"]);
  const lines = [`Mission brief (once per run; keep it for every step): mission ${run.mission_id}${name ? ` "${name}"` : ""}, task ${run.task.task_id}. I give you this machine's steps one at a time and check each one against its done-when on the page.`];
  const objective = str(body["objective"]) ?? str(run.task["objective"]);
  if (objective) lines.push(`Mission objective: ${objective}`);
  const interests = strList(body["interests"] ?? run.task["interests"]);
  if (interests.length > 0) lines.push(`Report anything about: ${interests.join("; ")}`);
  if (mode) lines.push(`Mode: ${MODE_RULES[mode].label}${mode === "advisor" ? " (the owner approves each step before it runs)" : mode === "supervisor" ? " (no questions: a step that fails ends the run with a report)" : ""}.`);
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

/** R205-A: the plan status lines' cap (header included). */
export const PLAN_STATUS_MAX = 15;

/**
 * R205-A: the plan status block re-sent with every step (so the plan survives compaction): one line per step, done / now / next /
 * skipped / changed by the owner, at most PLAN_STATUS_MAX lines (a long plan shows the steps around the current one and counts the rest).
 */
export function planStatusLines(specs: StepSpec[], results: StepResult[], now: number, from = 1): string[] {
  const total = specs.length;
  const nowAt = Math.max(0, specs.findIndex((sp) => sp.n === now));
  // the step texts are in the brief and in "Do ONLY this step now": a row names the step by its number only (a row that repeated the text
  // would put every step's words in every prompt)
  const row = (sp: StepSpec, k: number): string => {
    const r = [...results].reverse().find((x) => x.step === sp.n);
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
    const before = specs.slice(0, start).map((sp) => [...results].reverse().find((x) => x.step === sp.n));
    const ok = before.filter((r) => r?.confirmed && !r.skipped).length;
    const skipped = before.filter((r) => r?.skipped).length;
    out.push(`${specs[0]!.n}-${specs[start - 1]!.n}: ${ok} confirmed, ${skipped} skipped, ${start - ok - skipped} not confirmed or done earlier`);
  }
  out.push(...specs.slice(start, end).map((sp, j) => row(sp, start + j)));
  if (end < total) out.push(`${specs[end]!.n}-${specs[total - 1]!.n}: still to do`);
  return out;
}

/**
 * R112d: the turn text for ONE planned step: its goal and done-when (the agent works the page until the page shows it).
 * R205-A: "Now do step N of M" with the plan status block; `preface` (the run's brief when this is its first agent step turn, and the
 * runner notes since the last turn) comes first. The fixed rules are in the brief, not repeated here.
 */
function stepTurnText(run: Run, body: Body, spec: StepSpec, again: string[] = [], skills: string[] = [], plan: { preface?: string[]; status?: string[] } = {}): string {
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

/** R197: a planned step the owner changed before it ran (Apprentice "Change"): its text as planned rides along. */
type EditedSpec = StepSpec & { edited_from?: string };

/** R197: what a step result and its journal entry record of the owner's change (nothing for an unchanged step). */
function editOf(spec: StepSpec): { edited_by?: "owner"; edited_from?: string } {
  const from = (spec as EditedSpec).edited_from;
  return from !== undefined ? { edited_by: "owner", edited_from: from } : {};
}

function lastTryOf(t: Tried): LastTry {
  return { tried: t.result.tried, evidence: t.result.evidence, ...(t.said ? { said: t.said } : {}) };
}

export class MissionRunner {
  readonly #o: MissionRunnerOptions;
  readonly #bySession = new Map<string, Run>();
  readonly #byTask = new Map<string, Run>();
  readonly #byPane = new Map<string, Run>();
  /** R154: the mission+pane pairs whose page was already looked at for a dialog (once: a dialog a later step's or task's own work opens is never closed). */
  readonly #uncovered = new Set<string>();
  /** Words for a task this machine has not received yet; given to its first turn. */
  readonly #notes = new Map<string, string[]>();
  /** R205-B: the tasks that ended here (newest last): the owner can still talk to their mission's agent. */
  readonly #past = new Map<string, Run>();
  /** R205-B: per mission, the task the owner last spoke to, and the one whose talk turn runs now. */
  readonly #spokenTo = new Map<string, Run>();
  readonly #inTalk = new Map<string, Run>();
  #talks = 0;
  /**
   * v1.0.12 review (R145/R146a): a task in the hook whose run is not registered yet (waiting for the run approval, opening its app).
   * The owner's bare Stop then marks it, and the hook blocks it owner_stopped instead of running every step (before, the Stop was kept
   * as a note and ignored).
   */
  readonly #opening = new Map<string, { stop: boolean; run: Run }>();
  /** v1.0.12 review: the plain detail for a task stopped before its run began (no run holds it any more when task.blocked goes out). */
  readonly #stoppedEarly = new Map<string, string>();
  /** D39: the final answer text per task, kept from storeResult until task.result goes out (the blob stays on this machine). */
  readonly #answers = new Map<string, string>();
  /** R68: the agent turns (agent + session) each mission ran on this machine: the panes they opened are the mission's. */
  readonly #sessions = new Map<string, Map<string, { agent: string; session_id: string }>>();
  /** D48: the panes this runner opened per mission and app (web origin or desktop command): every step of the mission reuses them. */
  readonly #panes = new Map<string, Map<string, string>>();
  /** R205-D: which mission each pane belongs to, and which holds each app that cannot be split. */
  readonly claims = new PaneClaims();
  /** R113l: what the host said about a pane (a desktop window, an attached tab), kept so a later step that reuses the pane (D48) is told the same. */
  readonly #hints = new Map<string, { window_query?: { name: string; process?: string }; attached?: boolean }>();
  /** R127: missions this machine was told ended (endMission): a run of theirs left behind (a turn that never came back) no longer scopes tabs. */
  readonly #ended = new Set<string>();
  /** R180 review (3): missions the owner stopped here (a step halted: Stop, task.cancel): their tabs are free until a task of theirs runs again. */
  readonly #stopped = new Set<string>();
  #onError: (err: unknown) => void;
  /** The inner agents port's turn.steer (agents()): a steer reaches the running turn at once, not after the batch. */
  #steerTurn?: (agent: string, session_id: string, text: string, by: string) => Promise<void>;
  /** R112e review: the inner agents port's cancelTurn (agents()): owner Stop cancels a running watch check's agent turn at once. */
  #cancelTurn?: (agent: string, session_id: string) => Promise<void>;
  /** R205-A: ONE session per mission on this machine (mission:<mission_id>): one turn at a time, the brief and runner notes ride its next turn. */
  readonly #missions: MissionSessions;

  constructor(opts: MissionRunnerOptions) {
    this.#o = opts;
    this.#onError = opts.onError ?? (() => {});
    const warmSession = opts.warmSession ?? opts.agent.warmSession;
    this.#missions = missionSessions({
      steerTurn: (agent, session_id, text, by) => (this.#steerTurn ? this.#steerTurn(agent, session_id, text, by) : Promise.reject(new Error("no turn.steer on this machine"))),
      cancelTurn: (agent, session_id) => (this.#cancelTurn ? this.#cancelTurn(agent, session_id) : Promise.resolve()),
      talkTurn: (session, text) => this.#talkTurn(session, text),
      ...(warmSession ? { warmSession: (agent, session_id) => warmSession(agent, session_id) } : {}),
      ...(opts.contextUsage ? { contextUsage: opts.contextUsage } : {}),
      ...(opts.compactions ? { compactions: opts.compactions } : {}),
      onError: (err) => this.#onError(err),
    });
  }

  /** R205-A: the mission's one session on this machine (mission:<mission_id>). */
  missionSession(mission_id: string): MissionSession {
    return this.#missions.of(mission_id);
  }

  /** Registers the hook on a TaskRunner (or the process-wide onTask). Returns the unregister function. */
  install(target: { onTask(h: minion.TaskHook): () => void }): () => void {
    return target.onTask(this.hook);
  }

  /** TaskRunner hook: opens the task's app before the turn and rewrites the turn text. */
  readonly hook: minion.TaskHook = async (task, ctx) => {
    const mission_id = str(task.mission_id);
    if (!mission_id) return undefined;
    // R205-B: what the owner's words reach while the task still waits for its run approval or opens its app, and after, if it gets no run
    const waiting: Run = { task, mission_id, app: NO_APP, pane_id: "", running: false, steps: 0, steers: [], agent: ctx.agent, session_id: ctx.session_id };
    // v1.0.12 review: a bare Stop the owner sent before this task reached the machine (kept as a note) stops it here
    if ((this.#notes.get(task.task_id) ?? []).some((n) => BARE_STOP_RE.test(n))) {
      this.#notes.delete(task.task_id);
      this.#remember(waiting);
      return this.#stopBeforeRun(task);
    }
    const opening = { stop: false, run: waiting };
    this.#opening.set(task.task_id, opening);
    try {
      return await this.#openRun(task, ctx, mission_id, opening);
    } finally {
      if (this.#opening.get(task.task_id) === opening) this.#opening.delete(task.task_id);
      // a task that never got a run (denied, its app did not open, stopped early) is still the mission's: the owner can ask its agent
      if (!this.#byTask.has(task.task_id)) this.#remember(waiting);
    }
  };

  /** v1.0.12 review: the owner stopped the task before its run began: it ends blocked owner_stopped, no step runs. */
  #stopBeforeRun(task: TaskAssign): minion.TaskHookResult {
    this.#stoppedEarly.set(task.task_id, "Stopped by the owner before step 1 started.");
    return { block: BLOCK_OWNER_STOPPED };
  }

  async #openRun(task: TaskAssign, ctx: minion.TaskContext, mission_id: string, opening: { stop: boolean }): Promise<minion.TaskHookResult | undefined> {
    this.#ended.delete(mission_id); // R122: a rerun of an ended mission runs here again
    this.#stopped.delete(mission_id);
    const arrivalSession = this.#missions.of(mission_id);
    arrivalSession.agent ??= ctx.agent;
    void arrivalSession.warm(ctx.agent);
    const body = parseBody(task.body);
    const chatWork = body["chat_work"] === true; // R50: work taken from Agent Chat has no planned app; the agent opens what it needs
    const cleanup = body["cleanup"] === true; // R68: a clean-up step opens no app
    const app = cleanup ? NO_APP : (appOf(task, body) ?? (chatWork ? NO_APP : undefined));
    // R197: the start gate, per RUN (never cached per mission). Operator: ONE ask here before the run (not for an owner's clean-up
    // task, which only closes what the mission opened). Apprentice: the planned steps each ask before they run (#runSteps); a task with
    // no planned steps (one agent turn) asks once here. Supervisor: never. A plan approved on the overlord, or work taken from Agent
    // Chat, does not skip it.
    const mode = this.#modeOf(mission_id, body);
    const stepped = !!this.#o.steps && !cleanup && app !== undefined && app !== NO_APP && !(chatWork && body["watch"]) && specsOf(body).length > 0;
    if ((mode === "operator" && !cleanup) || (mode === "advisor" && !stepped)) {
      const d = await this.#askOwner(task, mission_id, body, mode);
      if (opening.stop) return this.#stopBeforeRun(task);
      if (d !== "approve") return { block: BLOCK_OWNER_DENIED };
    }
    if (!app) return { block: BLOCK_APP_UNAVAILABLE };
    let url: string | undefined;
    if (app === NO_APP) {
      // no pane to open: the agent has the pane tools and opens the apps the instruction names
    } else if (app.source === "web") {
      url = webOrigin(app.origin);
      if (!url || !this.#o.allowOrigin(url)) return { block: BLOCK_ORIGIN_NOT_ALLOWED };
    }
    // R205-D: a desktop app another mission uses: wait for it (a web app never waits: the host gives this mission its own tab, R180)
    const owner: ClaimOwner = { mission_id, name: str(body["mission_name"]) ?? mission_id };
    if (app.source === "desktop") {
      const ended = await this.#waitForApp(task, body, owner, app, opening, ctx.signal);
      if (ended) return ended;
    }
    let pane_id = "";
    try {
      if (app !== NO_APP) {
        // D48: ONE pane per app per machine per mission: a later step of the mission reuses the pane an earlier one opened.
        // R180 (3): the pane is chosen once, when the mission first opens the app here (host.open: a free attached tab, else a new one),
        // and kept for the whole mission: no switch to a tab attached later (R127's switch left the steps on two panes). It is given up
        // only when it closed or another live session holds it now (host.hold false: its hold went stale and another session took it).
        const key = appKeyOf(app);
        const known = this.#panes.get(mission_id)?.get(key);
        if (known && !this.#othersPane(known, mission_id) && (!this.#o.host.isOpen || this.#o.host.isOpen(known)) && (!this.#o.host.hold || this.#o.host.hold({ pane_id: known, mission_id }))) {
          pane_id = known;
        } else {
          const opened = await this.#o.host.open({
            agentId: ctx.agent,
            sessionId: arrivalSession.id,
            source: app.source,
            ...(url !== undefined ? { url } : {}),
            ...(app.source === "desktop" ? { command: app.command } : {}),
            mission_id,
            task_id: task.task_id,
          });
          pane_id = opened.pane_id;
          if (opened.window_query || opened.attached) this.#hints.set(pane_id, { ...(opened.window_query ? { window_query: opened.window_query } : {}), ...(opened.attached ? { attached: true } : {}) });
          const mine = this.#panes.get(mission_id) ?? new Map<string, string>();
          mine.set(key, pane_id);
          this.#panes.set(mission_id, mine);
        }
        this.claims.claimPane(pane_id, owner);
        if (app.source === "desktop") this.claims.claimApp(claimKeyOf(app), owner, pane_id);
      }
    } catch (err) {
      if (app.source === "desktop") this.claims.releaseApp(claimKeyOf(app), mission_id);
      this.#onError(err);
      return { block: BLOCK_APP_CRASH };
    }
    if (opening.stop) {
      // R180: the owner stopped it: the pane it just took is free again (no step of this task will use it)
      if (pane_id) this.#stopHolds(mission_id);
      return this.#stopBeforeRun(task);
    }
    const prev = this.#byTask.get(task.task_id);
    if (prev) this.#forget(prev);
    const hint = pane_id ? this.#hints.get(pane_id) : undefined;
    const run: Run = { task, mission_id, app, pane_id, ...(hint?.window_query ? { window_query: hint.window_query } : {}), ...(hint?.attached ? { attached: true } : {}), running: false, steps: 0, steers: [], ...(chatBodyOf(task).chat_work === true && chatBodyOf(task).watch ? { watch: true } : {}), ...(cleanup ? { cleanup: true } : {}), ...(!cleanup && body["cleanup_last"] === true ? { cleanupLast: true } : {}) };
    const mine = this.#sessions.get(mission_id) ?? new Map();
    mine.set(`${ctx.agent}\0${arrivalSession.id}`, { agent: ctx.agent, session_id: arrivalSession.id });
    this.#sessions.set(mission_id, mine);
    this.#bySession.set(ctx.session_id, run);
    this.#byTask.set(task.task_id, run);
    // R127: a task.cancel (the mission was stopped or archived) ends the run whatever it waits on, so the machine's task really ends
    ctx.signal?.addEventListener("abort", () => {
      const reason = typeof ctx.signal?.reason === "string" && ctx.signal.reason.trim() ? ctx.signal.reason.trim() : undefined;
      this.#halt(run, reason);
    }, { once: true });
    if (pane_id) this.#byPane.set(pane_id, run);
    const notes = this.#notes.get(task.task_id) ?? [];
    this.#notes.delete(task.task_id);
    // R205-B (R204): planned steps do not use turnTextFor's text, so words that came before the task ride the first step turn
    if (stepped) for (const n of notes) this.#missions.of(mission_id).note(ownerWords(n, "owner"));
    let openPanes: Array<{ pane_id: string; app: string }> = [];
    try {
      openPanes = cleanup ? [] : (this.#o.host.openPanes?.({ mission_id, sessions: [...mine.values()] }) ?? []);
    } catch (err) {
      this.#onError(err);
    }
    return { text: turnTextFor(run, body, notes, openPanes) };
  }

  #othersPane(pane_id: string, mission_id: string): boolean {
    const o = this.claims.paneOwner(pane_id);
    return o !== undefined && o.mission_id !== mission_id;
  }

  /** R205-D: the other mission using this app now; a claim whose pane has closed is dropped. */
  #appHolder(key: string, mission_id: string): ClaimOwner | undefined {
    const o = this.claims.appOwner(key);
    if (!o || o.mission_id === mission_id) return undefined;
    if (o.pane_id && this.#o.host.isOpen && !this.#o.host.isOpen(o.pane_id)) {
      this.claims.releaseApp(key, o.mission_id);
      return undefined;
    }
    return o;
  }

  /**
   * R205-D (design 2.3): waits until no other mission uses the app, then claims it in the same tick, so two waiting missions never both
   * get it. One chat line, a look every appRecheckMs; after appAskAfterMs Supervisor stops with a report line, otherwise the owner is
   * asked (Approve = wait as long again, Deny = stop) while the looking goes on. Returns the block when the task ends here.
   */
  async #waitForApp(task: TaskAssign, body: Body, owner: ClaimOwner, app: Extract<RunnerApp, { source: "desktop" }>, opening: { stop: boolean }, signal?: AbortSignal): Promise<minion.TaskHookResult | undefined> {
    const key = claimKeyOf(app);
    const label = app.name ?? (app.app_id || app.command);
    const { mission_id } = owner;
    const say = async (text: string): Promise<void> => {
      try {
        await this.#o.sender.send("task.progress", { task_id: task.task_id, run_id: task.run_id, mission_id, text: clip(text) });
      } catch (err) {
        this.#onError(err);
      }
    };
    const stopped = (): boolean => opening.stop || signal?.aborted === true || this.#ended.has(mission_id);
    const askAfter = this.#o.appAskAfterMs ?? APP_ASK_AFTER_MS;
    let since = Date.now();
    let said = false;
    let asked: { answer?: RunDecision } | undefined;
    for (;;) {
      if (stopped()) {
        if (asked) runApprovals.cancelTask(task.task_id, "stopped by owner");
        return this.#stopBeforeRun(task);
      }
      const holder = this.#appHolder(key, mission_id);
      if (!holder) {
        if (asked && !asked.answer) runApprovals.cancelTask(task.task_id, `${label} is free now`);
        this.claims.claimApp(key, owner);
        return undefined;
      }
      if (!said) {
        said = true;
        await say(appWaitLine(label, holder.name));
        continue;
      }
      if (asked?.answer) {
        if (asked.answer !== "approve") return { block: BLOCK_OWNER_DENIED };
        asked = undefined;
        since = Date.now();
      } else if (!asked && Date.now() - since >= askAfter) {
        const still = `${label} is still in use by mission ${holder.name}`;
        const mode = this.#modeOf(mission_id, body);
        if (mode === "supervisor") {
          const line = `Stopped: ${still}. Run this mission again when that one has ended.`;
          await say(line);
          this.#stoppedEarly.set(task.task_id, line);
          return { block: BLOCK_APP_UNAVAILABLE };
        }
        const ask: { answer?: RunDecision } = {};
        asked = ask;
        const node = this.#nodeName(task);
        void runApprovals.request({ mission_id, task_id: task.task_id, minion: node, what: clip(`${still}. Approve to keep waiting, or Deny to stop this task.`, 160), kind: "start", ...(mode ? { mode } : {}) }).decision.then((d) => (ask.answer = d));
        await say(`${still}. Approve on ${node} to keep waiting, or Deny to stop.`);
        continue;
      }
      // short naps up to the next look, so a Stop or the owner's answer is taken at once
      const next = Date.now() + (this.#o.appRecheckMs ?? APP_RECHECK_MS);
      while (Date.now() < next && !stopped() && !asked?.answer) await new Promise((r) => setTimeout(r, Math.min(200, next - Date.now())));
    }
  }

  /**
   * R197: the mission's mode on this machine NOW: the newest this node learnt (a mission.mode push via wire_trust_minion, or an earlier
   * task body) wins; the mode stamped on the task at fan-out (plan/fanout.ts, plan/work.ts) is the fallback. Read again before every
   * step, so a mode change applies from the next step.
   */
  #modeOf(mission_id: string, body: Body): Mode | undefined {
    const m = runApprovals.modeOf(mission_id) ?? str(body["mode"]);
    return m === "advisor" || m === "operator" || m === "supervisor" ? m : undefined;
  }

  /**
   * D48 kept for its callers (aux-node missions.ts onMissionMode): R197 caches no approval, and the runner reads the mode before every
   * step (#modeOf), so a mode change needs nothing here.
   */
  modeChanged(_mission_id: string, _mode: string): void {}

  /**
   * D48: the mission ended (done, failed or archived): close the apps it opened on this machine (the panes its tasks opened and the
   * ones its agents opened in its turns) and forget its approval. Owner-opened apps and attached tabs are never in the list.
   * Returns the closed pane ids.
   */
  async endMission(mission_id: string): Promise<string[]> {
    this.#ended.add(mission_id);
    for (const k of [...this.#uncovered]) if (k.startsWith(`${mission_id}:`)) this.#uncovered.delete(k);
    // R127: a step of the ended mission still running here stops (a turn that never came back held the machine's next tasks)
    for (const run of this.#byTask.values()) if (run.mission_id === mission_id) this.#halt(run);
    this.#cutTalk(mission_id); // R205-B: also a talk turn about a task that had already ended
    this.#spokenTo.delete(mission_id);
    const sessions = [...(this.#sessions.get(mission_id)?.values() ?? [])];
    this.#panes.delete(mission_id);
    this.#sessions.delete(mission_id);
    this.#missions.end(mission_id); // R205-A: no more turns of its session here (the ledger keeps its history)
    this.#release(mission_id); // R180: the mission ended: the tabs it held are free
    try {
      return (await this.#o.host.closeMission?.({ mission_id, sessions })) ?? [];
    } catch (err) {
      this.#onError(err);
      return [];
    }
  }

  /** R127: stop a task of this runner now (its mission was stopped or archived): returns false when it is not running here. */
  stopTask(task_id: string, reason?: string): boolean {
    const run = this.#byTask.get(task_id);
    if (!run) {
      // v1.0.12 review: a task still waiting for its run approval or opening its app stops there (no step runs)
      const opening = this.#opening.get(task_id);
      if (!opening) return false;
      opening.stop = true;
      runApprovals.cancelTask(task_id, reason);
      return true;
    }
    this.#halt(run, reason);
    return true;
  }

  /** R127: ends a run whatever it waits on: the owner's answer to a paused step, a timed watch, the agent's turn; no later step runs. */
  #halt(run: Run, reason?: string): void {
    if (run.stopAsked) return;
    run.stopAsked = true;
    this.#stopHolds(run.mission_id); // R180 review (3): the mission was stopped here: its tabs are free
    runApprovals.cancelTask(run.task.task_id, reason); // R197: a step waiting for its Apprentice approval ends now (its ask closes as cancelled)
    const talking = this.#cutTalk(run.mission_id); // R205-B: the owner's talk turn ends too, and those still waiting are dropped
    // a watch's own stop cancels its reading turn (no agent turn runs between its checks): cancelled once, not twice
    const watching = run.watching;
    try {
      run.asking?.answer("stop");
      watching?.stop();
      run.cutTurn?.(); // R146: a planned step's turn ends now, not when (or if) the cancelled turn comes back
    } catch (err) {
      this.#onError(err);
    }
    // v1.0.12 review: a skill replay or direct way in flight ends now too; no agent turn runs then, so no cancelTurn is sent for one
    const replaying = run.cutWay;
    try {
      replaying?.();
    } catch (err) {
      this.#onError(err);
    }
    if (!talking && !watching && !replaying && this.#cancelTurn && run.running && run.agent && run.session_id) this.#cancelTurn(run.agent, run.session_id).catch(this.#onError);
  }

  /**
   * R73 / R197: the start ask. The task waits here for the owner; the mission's chat is told (task.progress, this mission only: R194)
   * and says where to approve. Operator: once per run; Apprentice: a task with no planned steps.
   */
  async #askOwner(task: TaskAssign, mission_id: string, body: Body, mode: Mode): Promise<RunDecision> {
    const node = this.#nodeName(task);
    const steps = strList(body["steps"]);
    const what = clip(steps.length > 1 ? `${steps.length} steps: ${steps.join("; ")}` : (str(body["instruction"]) ?? str(body["text"]) ?? str(task["title"]) ?? task.task_id), 160);
    const { decision } = runApprovals.request({ mission_id, task_id: task.task_id, minion: node, what, kind: "start", mode });
    const say = async (text: string): Promise<void> => {
      try {
        await this.#o.sender.send("task.progress", { task_id: task.task_id, run_id: task.run_id, mission_id, text: clip(text) });
      } catch (err) {
        this.#onError(err);
      }
    };
    const label = MODE_RULES[mode].label;
    await say(`Waiting for the owner's approval on ${node} (${label} mode${mode === "operator" ? ", once for this run" : ""}) before starting: ${what}`);
    const d = await decision;
    await say(d === "approve" ? `Owner approved on ${node}; starting.` : `Owner did not approve on ${node}; not started.`);
    return d;
  }

  #nodeName(task: TaskAssign): string {
    return this.#o.node ?? str(task["minion"]) ?? "this machine";
  }

  /**
   * R197 Apprentice: the ask before ONE planned step, on this machine: Approve / Change / Skip / Stop. The line in the mission's chat
   * starts "Waiting for the owner's approval" (aux-node missions.ts approvalOf reads it). Answers the decision and, for Change, the text.
   */
  async #askStep(run: Run, spec: StepSpec, total: number): Promise<{ decision: RunDecision; text?: string }> {
    const node = this.#nodeName(run.task);
    const what = clip(`Step ${spec.n} of ${total}: ${spec.instruction}`, 200);
    const { approval, decision } = runApprovals.request({ mission_id: run.mission_id, task_id: run.task.task_id, minion: node, what, kind: "step", mode: "advisor", step: spec.n, steps: total, step_text: spec.instruction });
    await this.#reporter(run)(clip(`Waiting for the owner's approval on ${node} (Apprentice mode) before step ${spec.n} of ${total}: ${spec.instruction}. Approve, Change, Skip or Stop.`));
    const d = await decision;
    return d === "edit" && approval.edited_text ? { decision: d, text: approval.edited_text } : { decision: d === "edit" ? "approve" : d };
  }

  /** Wraps the agents port: mission turns go through the MissionAgentPort, others pass through. */
  agents(inner: minion.AgentsPort): minion.AgentsPort {
    if (inner.steerTurn) this.#steerTurn = (agent, session_id, text, by) => inner.steerTurn!(agent, session_id, text, by);
    this.#cancelTurn = (agent, session_id) => inner.cancelTurn(agent, session_id);
    return {
      listAgents: () => inner.listAgents(),
      cancelTurn: (agent, session_id) => inner.cancelTurn(agent, session_id),
      ...(inner.steerTurn ? { steerTurn: (agent: string, session_id: string, text: string, by: string) => inner.steerTurn!(agent, session_id, text, by) } : {}),
      runTurn: (req) => {
        const run = this.#bySession.get(req.session_id);
        return run ? this.#runMission(run, req).finally(() => this.#turnEnded(run)) : inner.runTurn(req);
      },
    };
  }

  /** Wraps storeResult: a mission turn's final text (the summary JSON) is stored as a blob. */
  storeResult(inner?: (task: Readonly<TaskAssign>, text: string) => Promise<string>) {
    return async (task: Readonly<TaskAssign>, text: string): Promise<string> => {
      this.#answers.set(task.task_id, answerOf(text).slice(0, ANSWER_CAP));
      if (this.#byTask.has(task.task_id)) return this.#o.storeBlob(text);
      return inner ? inner(task, text) : this.#o.storeBlob(text);
    };
  }

  /** Wraps the fleet sender: mission_id on task.* of mission tasks, detail on task.blocked; ends the run. */
  sender(inner: minion.FleetSender): minion.FleetSender {
    return {
      send: async (kind, payload) => {
        const task_id = payload["task_id"];
        const run = typeof task_id === "string" ? this.#byTask.get(task_id) : undefined;
        // D39: the result blob lives only in THIS machine's core (the overlord's core cannot read it), so the full answer
        // text rides in the task.result payload itself; the overlord chat shows it from there.
        const answer = typeof task_id === "string" ? this.#answers.get(task_id) : undefined;
        if (typeof task_id === "string" && (kind === "task.result" || kind === "task.blocked")) this.#answers.delete(task_id);
        const early = typeof task_id === "string" && kind === "task.blocked" ? this.#stoppedEarly.get(task_id) : undefined;
        if (early && typeof task_id === "string") this.#stoppedEarly.delete(task_id);
        if (!run && early && (payload["block_reason"] === BLOCK_OWNER_STOPPED || payload["block_reason"] === BLOCK_APP_UNAVAILABLE) && payload["detail"] === undefined) return inner.send(kind, { ...payload, detail: early });
        if (!run) return inner.send(kind, kind === "task.result" && answer && payload["text"] === undefined ? { ...payload, text: answer } : payload);
        const p: Record<string, unknown> = { ...payload, mission_id: run.mission_id };
        // A mission task's result is judged with the mission (goal judgement + owner confirm, scenario 7), not
        // reviewed one by one: it ends done (Done column) unless the turn named another outcome.
        // R50: a watch job's first look is only progress; the mission stays running until the watch ends (missions.ts endWatchTask).
        if (kind === "task.result" && run.watch) {
          const text = typeof p["text"] === "string" ? p["text"] : "First look done; watching.";
          this.#forget(run);
          return inner.send("task.progress", { task_id: p["task_id"], ...(p["run_id"] !== undefined ? { run_id: p["run_id"] } : {}), mission_id: run.mission_id, text: clip(`First look done; watching. ${text}`, 200) });
        }
        if (kind === "task.result" && p["outcome"] === undefined) p["outcome"] = "done";
        if (kind === "task.result" && answer && p["text"] === undefined) p["text"] = answer;
        if (kind === "task.blocked" && run.detail) p["detail"] = run.detail;
        if (kind === "task.blocked" && run.capStep) Object.assign(p, run.capStep); // R87: step and steps as numbers beside the plain line
        if ((kind === "task.result" || kind === "task.blocked") && run.stepResults && run.stepResults.length > 0) p["step_results"] = run.stepResults;
        // R68: a task's end closes nothing: the apps stay open until the owner's clean-up step (or the owner) closes them.
        // R180 review (3): a task's end does not free the mission's tabs: the mission holds its pane until it ends or is stopped (its next task works there)
        if (kind === "task.blocked" || kind === "task.result") this.#forget(run);
        const sent = await inner.send(kind, p);
        // After the send: the needs_change block must land after the minion's own capability_gap block.
        if (kind === "task.blocked" && payload["block_reason"] === BLOCK_CAPABILITY_GAP && this.#o.onGap) {
          const minion = this.#o.node ?? str(run.task["minion"]);
          try {
            await this.#o.onGap({ task_id: run.task.task_id, mission_id: run.mission_id, need: run.detail ?? "", ...(str(run.task.run_id) ? { run_id: str(run.task.run_id)! } : {}), ...(minion ? { minion } : {}) });
          } catch (err) {
            this.#onError(err);
          }
        }
        return sent;
      },
    };
  }

  /**
   * R205-B: the owner's words for a task. Coded answers first (no agent); else into the mission session's running turn; else a talk turn
   * of the mission's session, answered in the mission's chat. "kept": this machine has not received that task yet.
   */
  async steer(payload: TaskSteer): Promise<"steered" | "kept"> {
    const run = this.#byTask.get(payload.task_id);
    // D109b: words posted to the task are advice for a stuck step's next try (a bare Retry / Skip / Stop says nothing)
    if (run && (!replyOf(payload.text) || payload.text.trim().split(/\s+/).length > 3)) (run.heard ??= []).push({ at: Date.now(), text: payload.text });
    const opening = run ? undefined : this.#opening.get(payload.task_id);
    const bareStop = BARE_STOP_RE.test(payload.text);
    if (opening && bareStop) {
      // v1.0.12 review: the task is still waiting for its run approval or opening its app: it stops there, no step runs
      opening.stop = true;
      runApprovals.cancelTask(payload.task_id, "stopped by owner");
      return "steered";
    }
    if (run && bareStop) {
      // R146: the owner's bare Stop ends the run at ANY step, as archive does (stopTask): the question it waits on, its watch or the
      // agent's turn ends and no later step runs. Before, only a doubted step, a watch or a paused question heard it; mid-step it went
      // to the agent as a note (effibit01 Changi run: Stop during step 3's extra try, then steps 4, 5 and 6 still ran).
      this.#halt(run, "stopped by owner");
      return "steered";
    }
    const target = run ?? opening?.run ?? this.#past.get(payload.task_id);
    if (!target) return this.#keepNote(payload);
    if (bareStop) {
      // the task had ended: Stop ends a talk turn about it
      if (!this.#cutTalk(target.mission_id)) await this.#reporter(target)("Nothing is running for this mission here, so there is nothing to stop.");
      return "steered";
    }
    const by = payload.by || "owner";
    if (await this.#answerCard(target, payload.text, by)) return "steered";
    if (run?.asking) {
      // R112d: the task is paused on an unconfirmed step: the owner's reply is the answer (Retry / Skip / Stop), not words for an agent
      const reply = replyOf(payload.text);
      const named = stepNamedIn(payload.text);
      if (reply === "worked" && named !== undefined && named !== run.asking.step) {
        // R195: "step 3 worked" while step 4 waits: only the waiting step can be confirmed; one the owner skipped stays not done
        const skipped = (run.stepResults ?? []).some((r) => r.step === named && r.skipped);
        await this.#reporter(run)(workedNotWaitingLine({ named, waiting: run.asking.step, ...(run.stepTotal ? { steps: run.stepTotal } : {}), skipped }));
        return "steered";
      }
      if (reply === "goto" && (named === undefined || named < 1 || (run.stepTotal !== undefined && named > run.stepTotal))) {
        await this.#reporter(run)(`There is no step ${named ?? ""} in this run${run.stepTotal ? ` (it has ${run.stepTotal} steps)` : ""}. ${OWNER_ANSWERS} To move, say "go to step <number>".`);
        return "steered";
      }
      if (reply) {
        run.asking.answer(reply, named);
        return "steered";
      }
      // any other words go to the agent below; the step stays paused
    }
    if (run?.watching && replyOf(payload.text) === "stop") {
      // R112e: the owner's Stop ends the watch; other words go to the agent below and the watch goes on
      run.watching.stop();
      return "steered";
    }
    if (this.#ended.has(target.mission_id)) {
      await this.#reporter(target)("This mission has ended on this machine, so there is no agent to answer.");
      return "steered";
    }
    const session = this.#missions.of(target.mission_id);
    // between a watch's checks its agent reads the page quietly: the owner's words get a turn of their own after that reading
    if (session.busy() && (!run?.watching || this.#inTalk.has(target.mission_id))) {
      // Straight to the running turn: the agent ledgers kind steer on receipt and adds it before its next model call
      // (a turn waiting on a long model call would otherwise not see it until the next tool batch).
      const agent = run?.agent ?? session.agent;
      if (this.#steerTurn && agent) {
        try {
          await this.#steerTurn(agent, session.id, payload.text, by);
          return "steered";
        } catch (err) {
          this.#onError(err);
        }
      }
      if (run) {
        run.steers.push({ text: payload.text, by: payload.by });
        return "steered";
      }
    }
    // trust/recommend.ts tells the task what the owner did on the page: news for the next turn, not a message to answer
    if (payload.text.startsWith("The owner did: ")) session.note(payload.text);
    else this.#talk(target, payload.text, by);
    return "steered";
  }

  /** Words for a task this machine has not received yet: kept for its first turn, and said so. */
  async #keepNote(payload: TaskSteer): Promise<"kept"> {
    const kept = this.#notes.get(payload.task_id) ?? [];
    kept.push(payload.text);
    this.#notes.set(payload.task_id, kept);
    try {
      await this.#o.sender.send("task.progress", { task_id: payload.task_id, text: NOT_RUNNING_NOTE });
    } catch (err) {
      this.#onError(err);
    }
    return "kept";
  }

  /**
   * R205-B: words that answer the approval card this task waits on (only its own: R194), in code. Approve / deny words are R202's, as
   * on the buttons; a step ask also takes Skip, "change to <new step>" and Stop (R197). False: the words are no answer to a card.
   */
  async #answerCard(run: Run, text: string, by: string): Promise<boolean> {
    const waiting = runApprovals.pending(run.mission_id).filter((a) => a.task_id === run.task.task_id);
    if (waiting.length === 0) return false;
    const report = this.#reporter(run);
    if (approvalWordOf(text)) {
      const cards = {
        decide: async (id: string, d: RunDecision) => {
          if (!runApprovals.decide(id, d, by)) throw new Error("it does not wait any more");
        },
      } as unknown as Parameters<typeof answerByWords>[0];
      const say = await answerByWords(cards, waiting.map((a) => runApprovalMessage(a)), text, by);
      if (say) await report(clip(say));
      return say !== undefined;
    }
    const ask = waiting.find((a) => a.kind === "step");
    if (!ask) return false;
    if (missionWordOf(text) === "stop") {
      const live = this.#byTask.get(run.task.task_id);
      if (!live) return false;
      this.#halt(live, "stopped by owner");
      return true;
    }
    const skip = SKIP_ASK_RE.exec(text);
    const change = skip ? null : CHANGE_ASK_RE.exec(text);
    if (!skip && !change) return false;
    const named = (skip ?? change)![1];
    if (named && ask.step !== undefined && Number(named) !== ask.step) {
      await report(`The approval that waits here is for step ${ask.step}, not step ${Number(named)}. Nothing was done.`);
      return true;
    }
    // the runner says what it does next ("Skipping step 3 of 4 as you said.", "Step 3 of 4 changed by you: ...")
    return skip ? runApprovals.decide(ask.id, "skip", by) : runApprovals.decide(ask.id, "edit", by, change![2]);
  }

  /** R205-B: a talk turn in the mission's session, after the turn that runs now. Not awaited: the answer comes as a line in the mission's chat. */
  #talk(run: Run, text: string, by: string): void {
    const session = this.#missions.of(run.mission_id);
    session.agent ??= run.agent;
    this.#spokenTo.set(run.mission_id, run);
    session.talk(text, by).catch(async (err) => {
      if (err instanceof ChatDropped) return;
      this.#onError(err);
      await this.#reporter(run)(clip(`I could not answer that: ${err instanceof Error ? err.message : String(err)}`, TALK_LINE_MAX));
    });
  }

  /**
   * R205-B: the owner's turn itself (MissionSession.talk): the mission's pane and tools, the plan as it stands, the owner's words. The
   * answer is said in the mission's chat before the session is free again, so it comes before the next step's lines.
   */
  async #talkTurn(session: MissionSession, said: string): Promise<MissionTurnOutcome> {
    const nothing: MissionTurnOutcome = { stop_reason: "cancelled", text: "" };
    const mission_id = session.mission_id;
    const run = [...this.#byTask.values()].find((r) => r.mission_id === mission_id && !r.cleanup && !r.stopAsked) ?? this.#spokenTo.get(mission_id);
    const agent = run?.agent ?? session.agent;
    if (!run || !agent || this.#ended.has(mission_id)) return nothing;
    run.agent = agent;
    run.session_id = session.id;
    const report = this.#reporter(run);
    const wall_s = missionWallSeconds(1, this.#o.agentWallS);
    const turn = {
      agent,
      session_id: session.id,
      turn_id: `${run.task.task_id}-owner-${++this.#talks}`,
      trigger: "owner",
      ...(run.model ? { model: run.model } : {}),
      ...(wall_s !== undefined ? { wall_s } : {}),
      text: this.#talkText(run, said),
      tools: missionToolsFor(run),
      pane_id: run.pane_id || ([...(this.#panes.get(mission_id)?.values() ?? [])][0] ?? ""),
      mission_id,
      task_id: run.task.task_id,
    };
    const io: TurnIO = {
      step: async (st) => {
        if (st.action) await report(actionLine("Done at your request", st));
        return run.steers.splice(0);
      },
    };
    this.#inTalk.set(mission_id, run);
    let out: MissionTurnOutcome;
    try {
      out = await this.#watchedTurn(run, turn, io, "Your message");
    } catch (err) {
      this.#onError(err);
      out = { stop_reason: "error", detail: err instanceof Error ? err.message : String(err) };
    } finally {
      if (this.#inTalk.get(mission_id) === run) this.#inTalk.delete(mission_id);
    }
    if (out.stop_reason === "cancelled") return nothing;
    const answer = out.capability_gap
      ? `I cannot do that here: ${out.capability_gap}`
      : out.stop_reason === "end" ? (out.text ?? "") : `I could not answer that: ${out.detail ?? out.stop_reason}`;
    await report(this.#talkReply(run, answer));
    return { stop_reason: out.stop_reason, text: answer };
  }

  /** R205-B: what the talk turn is told: how to answer, the pane, the plan with the steps still to do, what waits, then the owner's words. */
  #talkText(run: Run, said: string): string {
    const body = chatBodyOf(run.task);
    const lines = [
      "The owner is talking to you in this mission's chat. Answer them in a few short plain sentences. If they ask you to do something on your mission's page, do it with your tools. Do not start or carry on a planned step on your own: the mission runner gives you each step.",
      `Mission ${run.mission_id}, task ${run.task.task_id}.`,
    ];
    const objective = str(body["objective"]) ?? str(run.task["objective"]);
    if (objective) lines.push(`Mission objective: ${objective}`);
    if (run.pane_id) lines.push(paneLine(run), ...appRuleLines(run));
    const specs = run.specs ?? specsOf(body);
    if (specs.length > 0) {
      const from = run.resumeFrom ?? 1;
      const results = run.stepResults ?? [];
      const left = specs.filter((sp) => sp.n >= from && !results.some((r) => r.step === sp.n && (r.confirmed || r.skipped)));
      lines.push(...planStatusLines(specs, results, run.stepNow ?? from, from));
      if (left.length > 0) lines.push("Steps still to do:", ...left.slice(0, 8).map((sp) => `${sp.n}. ${clip(sp.instruction, 200)}`));
    }
    const ask = runApprovals.pending(run.mission_id).find((a) => a.task_id === run.task.task_id);
    if (!this.#byTask.has(run.task.task_id) && !this.#opening.has(run.task.task_id)) lines.push("That run has ended; no step is running.");
    else if (run.asking) lines.push(`Step ${run.asking.step} is paused: it could not be confirmed and waits for the owner's Retry, Skip or Stop.`);
    else if (ask) lines.push(`${ask.kind === "step" ? `Step ${ask.step} has` : "The steps have"} not run yet: the owner has not approved. Do not do it yourself.`);
    else if (run.watching) lines.push("A watch step is running now; the runner does its checks.");
    lines.push(said);
    return lines.join("\n");
  }

  /** R205-B: the agent's answer as the mission chat's line, with what still waits for the owner. */
  #talkReply(run: Run, answer: string): string {
    let say = answer.replace(/```[a-z]*\n?/gi, "").trim() || "I have nothing to add.";
    if (/^step\b/i.test(say)) say = `Answer: ${say}`; // a line that starts "Step N" is read as the runner's own step line
    let waits = "";
    if (this.#byTask.has(run.task.task_id) || this.#opening.has(run.task.task_id)) {
      const ask = runApprovals.pending(run.mission_id).find((a) => a.task_id === run.task.task_id);
      // OWNER_ANSWERS closes the line: the main machine reads the last line to know a step still waits (findings/consume.ts isOwnerQuestion)
      if (run.asking) waits = `Step ${run.asking.step} still waits for your answer. ${OWNER_ANSWERS}`;
      else if (ask?.kind === "step") waits = `Step ${ask.step} of ${ask.steps} still waits for your approval: Approve, Change, Skip or Stop.`;
      else if (ask) waits = "The run still waits for your approval: Approve or Deny.";
    }
    const tail = waits ? `\n\n${waits}` : "";
    return `${clip(say, TALK_LINE_MAX - tail.length)}${tail}`;
  }

  /** R205-B: the owner's Stop (or the mission's end): the running talk turn is cancelled and those waiting are dropped. True if one ran. */
  #cutTalk(mission_id: string): boolean {
    const session = this.#missions.of(mission_id);
    session.dropTalks();
    const run = this.#inTalk.get(mission_id);
    if (!run) return false;
    this.#inTalk.delete(mission_id);
    try {
      run.cutTurn?.();
    } catch (err) {
      this.#onError(err);
    }
    if (this.#cancelTurn && run.agent) this.#cancelTurn(run.agent, session.id).catch(this.#onError);
    return true;
  }

  /**
   * R205-B: before a step starts: the owner's talk turns end first; after one (or when `pause`, between two steps) the R183 pause.
   * False when the owner stopped the run meanwhile.
   */
  async #beforeStep(run: Run, pause: boolean): Promise<boolean> {
    let due = pause;
    for (;;) {
      for (let talk = this.#missions.of(run.mission_id).talks(); talk; talk = this.#missions.of(run.mission_id).talks()) {
        if ((await this.#untilStop(run, talk)) === CUT) return false;
        due = true;
      }
      if (!due) return !run.stopAsked;
      due = false;
      if (!(await this.#pauseBetweenSteps(run))) return false;
    }
  }

  /** Adds mission_id/task_id to a pane_action payload of a mission canvas (decision 9). */
  stampPaneAction(payload: Record<string, unknown>): Record<string, unknown> {
    const pane_id = payload["pane_id"];
    const run = typeof pane_id === "string" ? this.#byPane.get(pane_id) : undefined;
    return run ? { ...payload, mission_id: run.mission_id, task_id: run.task.task_id } : payload;
  }

  /**
   * R180: the node saw `agent` act on `pane_id` (pane_act / pane_snapshot / pane_open, whoever opened the pane). The agent's running run
   * remembers it (its next chat lines name it as acting_pane); answers that run's mission, or undefined when the agent runs for none.
   */
  notePaneUse(agent: string, pane_id: string): string | undefined {
    let found: Run | undefined;
    for (const run of this.#byTask.values()) {
      if (run.agent !== agent || this.#ended.has(run.mission_id)) continue;
      if (run.running || !found?.running) found = run;
    }
    if (!found) return undefined;
    if (pane_id) found.acting = pane_id;
    return found.mission_id;
  }

  /** The mission a running task of this agent belongs to (undefined when the agent runs for none): scopes attached browser tabs. */
  missionOfAgent(agent: string): string | undefined {
    // R127: the agent's latest RUNNING run (else its latest run), never the first one kept: an older mission's run that never ended
    // (its turn did not come back) scoped the agent to that mission, so the owner's attached tab of the new mission was hidden from it
    // and the agent worked in its own hidden pane instead.
    let found: Run | undefined;
    for (const run of this.#byTask.values()) {
      if (run.agent !== agent || this.#ended.has(run.mission_id)) continue;
      if (run.running || !found?.running) found = run;
    }
    return found?.mission_id;
  }

  /**
   * R180 review (3): whether the mission's session is live here. It is the mission, not a turn: true from its first task here until it
   * ends (endMission: done, failed, stopped, archived) or the owner stops it here, also between two of its tasks, so the 10-minute stale
   * time never frees a live mission's tab. False once ended or stopped; undefined for a mission this machine does not know.
   */
  missionLive(mission_id: string): boolean | undefined {
    if (this.#ended.has(mission_id)) return false;
    const working = [...this.#byTask.values()].some((r) => r.mission_id === mission_id && !r.stopAsked);
    if (working) return true;
    if (this.#stopped.has(mission_id)) return false;
    return this.#sessions.has(mission_id) || this.#panes.has(mission_id) ? true : undefined;
  }

  /** A run's turn came back. R180 review (3): the mission keeps its tabs (its next task works in the same pane); only its end or a stop frees them. */
  #turnEnded(run: Run): void {
    run.turnDone = true;
  }

  /** R180 review (3): the owner stopped the mission's work here: its tabs are free (unless another task of it still works here). */
  #stopHolds(mission_id: string): void {
    if ([...this.#byTask.values()].some((r) => r.mission_id === mission_id && !r.stopAsked && !r.turnDone)) return;
    this.#stopped.add(mission_id);
    this.#release(mission_id);
  }

  /** R180: frees the panes the mission held on this machine (host.release); never throws. */
  #release(mission_id: string): void {
    this.claims.releaseMission(mission_id); // R205-D: a mission waiting for one of its apps can have it
    try {
      this.#o.host.release?.({ mission_id });
    } catch (err) {
      this.#onError(err);
    }
  }

  /** The mission this node's latest running task belongs to (a minion has no Operation page: it is the mission the overlord has running here). */
  currentMission(): { id: string; name: string } | undefined {
    let found: Run | undefined;
    for (const run of this.#byTask.values()) if (run.running && !this.#ended.has(run.mission_id)) found = run;
    if (!found) return undefined;
    const n = parseBody(found.task.body)["mission_name"];
    return { id: found.mission_id, name: typeof n === "string" && n ? n : found.mission_id };
  }

  /** Wraps an event appender so pane_action events under a mission run carry its ids. */
  wrapAppend<R>(append: (kind: string, payload: Record<string, unknown>) => R) {
    return (kind: string, payload: Record<string, unknown>): R =>
      append(kind, kind === "pane_action" ? this.stampPaneAction(payload) : payload);
  }

  async #runMission(run: Run, req: minion.TurnRequest): Promise<minion.TurnOutcome> {
    run.running = true;
    run.agent = req.agent;
    if (req.model) run.model = req.model;
    const session = this.#missions.of(run.mission_id);
    session.agent = req.agent; // R205-A: the mission's agent on this machine
    run.session_id = session.id;
    if (run.stopAsked) {
      run.running = false;
      return { stop_reason: "cancelled" }; // R127: cancelled before its turn began
    }
    if (!run.cleanup && this.#o.onStepStart) {
      const n = parseBody(run.task.body)["mission_name"];
      try {
        await this.#o.onStepStart({ id: run.mission_id, name: typeof n === "string" && n ? n : run.mission_id });
      } catch (err) {
        this.#onError(err);
      }
    }
    // R180: the step starts on its pane: the mission's canvas shows it (the owner may pick another until the agent moves to a different pane)
    if (!run.cleanup && run.pane_id) {
      run.acting = run.pane_id;
      try {
        this.#o.onPaneUse?.({ mission_id: run.mission_id, pane_id: run.pane_id });
      } catch (err) {
        this.#onError(err);
      }
    }
    if (run.cleanup) {
      try {
        return await this.#cleanup(run);
      } finally {
        run.running = false;
      }
    }
    const report = this.#reporter(run);
    const io = {
      step: async (s: AgentStep): Promise<Steer[]> => {
        run.steps++;
        const said = stepFromSummary(s.summary);
        // R87: highest N seen (an old plan's turn numbers its own steps; a planned run's step is the runner's own: R148)
        if (run.stepTotal === undefined && said !== undefined && said > (run.stepNow ?? 0)) run.stepNow = said;
        // R148: in a planned step each action the agent takes and its outcome is a chat line ("Step 3 of 7 · clicked ... -> ok: ...");
        // a turn of an old plan (no planned steps) says them as "Action n" when its agent port names the action, else the trace as before
        const planned = run.stepTotal !== undefined && run.stepNow !== undefined && !run.watching;
        await report(planned ? actionLine(`Step ${run.stepNow} of ${run.stepTotal}`, s) : s.action ? actionLine(`Action ${run.steps}`, s) : progressLine(s, run.steps));
        return run.steers.splice(0);
      },
    };
    let out;
    const startedAt = Date.now();
    // R87: the turn's time limit grows with the owner's step count (a flat 10 minutes stopped a 5-step task on step 2).
    const wall_s = missionWallSeconds(missionStepCount(chatBodyOf(run.task)), this.#o.agentWallS);
    // R112d: a plan's once steps run one by one (skill, direct way, agent on the page), each confirmed against its done-when
    const specs = this.#o.steps && run.pane_id && !run.watch ? specsOf(chatBodyOf(run.task)) : [];
    try {
      out =
        specs.length > 0
          ? await this.#runSteps(run, req, io, specs)
          : await session.step(() =>
              this.#o.agent.runTurn(
                {
                  ...req,
                  session_id: session.id,
                  ...(wall_s !== undefined ? { wall_s } : {}),
                  tools: missionToolsFor(run),
                  pane_id: run.pane_id,
                  mission_id: run.mission_id,
                  task_id: run.task.task_id,
                },
                io,
              ),
            );
    } catch (err) {
      this.#onError(err);
      out = { stop_reason: BLOCK_AGENT_CRASH, detail: err instanceof Error ? err.message : String(err) };
    } finally {
      run.running = false;
    }
    if (out.capability_gap) {
      run.detail = clip(out.capability_gap, 500);
      return { stop_reason: BLOCK_CAPABILITY_GAP };
    }
    if (out.stop_reason === "end") {
      let said = out.text ?? "";
      if (run.cleanupLast) {
        // D48: the owner's clean-up was the last step of this task: it runs now, after the work above ended well.
        let note: string;
        try {
          const closed = await this.#closeApps(run);
          note = closed.length === 0 ? "Clean-up: nothing to close here." : `Clean-up: closed ${closed.length} app${closed.length === 1 ? "" : "s"} this mission opened.`;
        } catch (err) {
          this.#onError(err);
          note = "Clean-up: the apps could not be closed.";
        }
        said = `${said}${said ? "\n\n" : ""}${note}`;
      }
      const summary = resultJson({
        mission_id: run.mission_id,
        task_id: run.task.task_id,
        app_id: run.app.app_id,
        pane_id: run.pane_id,
        steps: run.steps,
        summary: said,
        ...(run.stepResults && run.stepResults.length > 0 ? { step_results: run.stepResults } : {}),
      });
      return { stop_reason: "end", text: summary };
    }
    const reason = out.stop_reason === "error" ? BLOCK_AGENT_CRASH : out.stop_reason;
    // R87: a cap or an error ends with one plain line (which step, why) instead of just the reason word.
    // v1.0.11: a planned step's cap says how long THAT step ran (the v1.0.10 run said "after 50 minutes", the whole task's limit, 10 minutes in)
    const minutes = specs.length > 0 && run.stepSince !== undefined ? (this.#now() - run.stepSince) / 60_000 : wall_s !== undefined ? wall_s / 60 : (Date.now() - startedAt) / 60_000;
    const line = this.#capLine(run, reason, out.detail, minutes);
    if (line) run.detail = line;
    else if (out.detail) run.detail = clip(out.detail, 500);
    return { stop_reason: reason };
  }

  /** The turn request for one agent turn of this task (the pane tools, this task's ids). */
  #turnOf(run: Run, req: minion.TurnRequest, text: string, wall_s?: number) {
    const session = this.#missions.of(run.mission_id);
    run.session_id = session.id;
    return {
      ...req,
      session_id: session.id,
      text,
      ...(wall_s !== undefined ? { wall_s } : {}),
      tools: missionToolsFor(run),
      pane_id: run.pane_id,
      mission_id: run.mission_id,
      task_id: run.task.task_id,
    };
  }

  /**
   * R112d: runs the task's planned once steps in order. Each step is tried the best way, in this order: the way_hint skill with its
   * inputs (replay with its own goal check), the app's direct way (hint "direct"), then the machine's agent on the page with the
   * step's goal and done-when. After each try the done-when is checked from page structure. Confirmed: next step. Not confirmed
   * after the agent's try: the task pauses and the owner gets ONE plain question (Retry / Skip / Stop); nothing else runs meanwhile.
   * A watch step (R112e) and the steps after it go to the agent as one turn, as before.
   */
  async #runSteps(run: Run, req: minion.TurnRequest, io: TurnIO, specs: StepSpec[]): Promise<MissionTurnOutcome> {
    const port = this.#o.steps!;
    const body = chatBodyOf(run.task);
    const report = this.#reporter(run);
    const total = specs.length;
    const results: StepResult[] = (run.stepResults = []);
    run.stepTotal = total;
    run.places = placesOf(specs);
    const wall_s = missionWallSeconds(1, this.#o.agentWallS);
    let i = missionResumeStep(body) - 1;
    // R205-A: the brief (the WHOLE step list) once per run in the mission's session: it rides the run's first agent step turn
    run.specs = specs;
    run.resumeFrom = i + 1;
    const session = this.#missions.of(run.mission_id);
    // built when it is sent, so it lists the plan as it is then (a step the owner changed before it ran shows the owner's text only)
    await session.brief(() => missionBrief(run, body, specs, this.#modeOf(run.mission_id, body), run.resumeFrom ?? 1));
    run.session_id = session.id;
    const mine = this.#sessions.get(run.mission_id);
    if (mine) mine.set(`${req.agent}\0${session.id}`, { agent: req.agent, session_id: session.id });
    /** R205-A/R205-E: a runner note (a step's check, the owner's decision) for the session's next turn and rollover digest. */
    const note = (text: string): void => {
      const clipped = clip(text, 240);
      session.note(clipped);
      session.recordResult(clipped);
    };
    // D109b: the stuck state of the step being worked: when it began, whether its one extra try is spent, what the last try ended with
    let stuck: { step: number; since: number; extraUsed: boolean; last?: LastTry } | undefined;
    const stoppedAt = (spec: StepSpec): MissionTurnOutcome => ({ stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner at step ${spec.n} of ${total}: ${spec.instruction}`, 500) });
    // R158: each end of a once step (confirmed, with doubt, refused and paused, skipped, stopped, blocked) goes to the overlord's planner journal on its chat line
    const ends = new Map<number, number>();
    const stepTry = (spec: StepSpec, t: Tried, r: StepResult, outcome: "confirmed" | "doubt" | "refused" | "skipped" | "stopped" | "blocked"): Record<string, unknown> => {
      const seq = (ends.get(spec.n) ?? 0) + 1;
      ends.set(spec.n, seq);
      const app = run.app.source === "web" ? run.app.origin : run.app.app_id;
      return {
        step_try: {
          step: spec.n,
          seq,
          app,
          ...(run.app.name ? { app_name: run.app.name } : {}),
          instruction: spec.instruction,
          ...editOf(spec),
          goal: spec.goal,
          done_when: spec.done_when,
          way: wayOfStep(spec),
          used: r.way,
          tried: r.tried,
          outcome,
          evidence: r.evidence,
          page: pageLinesFor(spec, t.page),
          ...(t.said ? { said: clip(t.said, 400) } : {}),
        },
      };
    };
    // R158b: a step the owner stops ends with a stopped try (neither worked nor failed: what the page showed, for the journal's entry); a step
    // that was not tried yet in this pass (the Stop came before it began) has nothing to tell. A try the Stop cut short has no page of its own.
    const stopped = async (spec: StepSpec, tried?: Tried | { out: MissionTurnOutcome }): Promise<MissionTurnOutcome> => {
      await this.#endHeld(run, port, spec, tried, false);
      const t: Tried = tried && "result" in tried ? tried : { page: [], result: { step: spec.n, instruction: spec.instruction, ...editOf(spec), way: "none", tried: [], confirmed: false, evidence: "stopped by the owner" } };
      if (tried) await report(clip(`Step ${spec.n} of ${total} stopped by you.`), stepTry(spec, t, t.result, "stopped"));
      return stoppedAt(spec);
    };
    // R183: set where a step ends and the loop moves on to the next one: the next step starts after the pause
    let pauseNext = false;
    // R197: the steps the owner already answered in this run (a Retry of the same step, or a watch sent back to it, asks no second time)
    const answered = new Set<number>();
    /**
     * v1.1.1 D19 (R195): "go to step N" while a step waits. Forward: the waiting step (and any between) is left as skipped by the owner; back:
     * the named step and those after it run again (their old results leave the list). False when the run has no such step.
     */
    const goTo = async (spec: StepSpec, n: number | undefined, tried?: Tried, r?: StepResult): Promise<boolean> => {
      const k = n === undefined ? -1 : specs.findIndex((x) => x.n === n);
      if (k < 0) return false;
      if (k > i) {
        for (let j = i; j < k; j++) {
          const sp = specs[j]!;
          if (results.some((x) => x.step === sp.n)) continue;
          results.push(j === i && r ? { ...r, skipped: true } : { step: sp.n, instruction: sp.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: `skipped by the owner: they went to step ${n}` });
        }
      } else {
        const from = results.findIndex((x) => x.step >= specs[k]!.n);
        if (from >= 0) results.splice(from);
      }
      note(`The owner moved the run to step ${specs[k]!.n}.`);
      await report(clip(`Going to step ${specs[k]!.n} of ${total} as you said.`), k > i && tried && r ? stepTry(spec, tried, r, "skipped") : undefined);
      delete run.capStep;
      i = k;
      pauseNext = true;
      return true;
    };
    while (i < total) {
      let spec = specs[i]!;
      if (run.stopAsked) return stopped(spec);
      if (pauseNext) {
        pauseNext = false;
        if (!(await this.#beforeStep(run, true))) return stopped(spec);
      }
      // R197 Apprentice: the owner approves EVERY step on this machine before it runs (the mode read now: a change applies from here)
      if (!answered.has(spec.n) && this.#modeOf(run.mission_id, body) === "advisor") {
        run.stepNow = spec.n;
        const a = await this.#askStep(run, spec, total);
        answered.add(spec.n);
        if (run.stopAsked) return stopped(spec);
        if (a.decision === "deny") {
          await report(clip(`Stopped before step ${spec.n} of ${total} as you said.`));
          return stoppedAt(spec);
        }
        if (a.decision === "skip") {
          results.push({ step: spec.n, instruction: spec.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: "skipped by the owner before it ran" });
          note(`The owner skipped step ${spec.n} before it ran.`);
          await report(clip(`Skipping step ${spec.n} of ${total} as you said.`));
          i++;
          continue;
        }
        if (a.decision === "edit" && a.text) {
          // the owner's text runs instead, by the agent (the old step's skill or command would do the old step); recorded edited_by owner
          const edited: EditedSpec = {
            n: spec.n,
            instruction: a.text,
            goal: spec.goal === spec.instruction ? a.text : spec.goal,
            done_when: spec.done_when,
            kind: spec.kind,
            ...(spec.every_s !== undefined ? { every_s: spec.every_s } : {}),
            ...(spec.for_min !== undefined ? { for_min: spec.for_min } : {}),
            way_hint: "agent",
            edited_from: spec.instruction,
          };
          specs[i] = spec = edited;
          note(`The owner changed step ${spec.n} before it ran; its new text is in the plan.`);
          await report(clip(`Step ${spec.n} of ${total} changed by you: ${a.text}`));
        }
      }
      if (!(await this.#beforeStep(run, false))) return stopped(spec); // R205-B: never while the owner's talk turn runs
      run.stepNow = spec.n;
      run.stepSince = this.#now();
      await report(clip(`Step ${spec.n} of ${total}: ${spec.instruction}`));
      if (spec.kind === "watch") {
        // R175: a watch of "that same X" when nothing was chosen (the step that was to choose it was skipped or not done) does not start:
        // it says so plainly and asks the owner (Retry that earlier step / Skip the watch / Stop)
        const none = nothingChosen(spec, specs.slice(0, i), results);
        if (none) {
          const back = specs.findIndex((s) => s.n === none.chooser);
          const question = nothingChosenQuestion({ step: spec.n, steps: total, instruction: spec.instruction, why: none.why, ...(back >= 0 ? { chooser: none.chooser } : {}) });
          run.capStep = { step: spec.n, steps: total };
          const answer = await this.#pause(run, spec.n, question);
          if (answer === "goto" && (await goTo(spec, run.named))) continue;
          if (answer === "retry" && back >= 0) {
            // the earlier step is tried again from its start; its old result (and those after it) leave the list
            const from = results.findIndex((r) => r.step >= specs[back]!.n);
            if (from >= 0) results.splice(from);
            delete run.capStep;
            i = back;
            continue;
          }
          // R195: "it worked" cannot confirm a watch that never started (nothing was chosen to follow): it goes on as a Skip
          if (answer === "skip" || answer === "retry" || answer === "worked" || answer === "goto") {
            results.push({ step: spec.n, instruction: spec.instruction, way: "none", tried: [], confirmed: false, skipped: true, evidence: clip(`not started: ${none.why}`, 160) });
            await report(clip(`Skipping step ${spec.n} of ${total}: nothing was chosen to follow.`));
            delete run.capStep;
            i++;
            pauseNext = true;
            continue;
          }
          if (answer === "stop") return stoppedAt(spec);
          if (this.#modeOf(run.mission_id, body) !== "supervisor") await report(clip(`Step ${spec.n} of ${total}: no answer, so this task ends here, blocked on this step.`));
          return { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) };
        }
        // R112e: a timed watch: the runner checks the page every every_s seconds for for_min minutes, one chat line per check
        const w = await this.#runWatch(run, req, port, spec, total);
        if ("out" in w) return w.out;
        results.push(w.result);
        note(`Step ${spec.n} (a watch) ended: ${w.result.evidence}`);
        delete run.capStep;
        i++;
        pauseNext = true;
        continue;
      }
      if (stuck?.step !== spec.n) {
        stuck = { step: spec.n, since: Date.now(), extraUsed: false };
        // the page this step starts from; not reset on the owner's Retry of the same step (the refused tries may have moved the page)
        run.stepStartPage = run.lastSeen;
      }
      const since = stuck.since;
      const again = async (last: LastTry): Promise<{ last: LastTry; advice: string[] }> => ({ last, advice: await this.#adviceFor(run, since) });
      let tried = await this.#tryStep(run, req, io, port, spec, wall_s, stuck.last ? await again(stuck.last) : undefined);
      if (run.stopAsked) return stopped(spec, tried);
      if ("out" in tried) return tried.out;
      // a step that saves, sends, deletes, buys or uploads is never repeated or passed without the owner: it may already have happened
      const careful = SENSITIVE_STEP_RE.test(`${spec.instruction} ${spec.goal}`);
      if (!tried.result.confirmed && !careful && !stuck.extraUsed) {
        stuck.extraUsed = true;
        stuck.last = lastTryOf(tried);
        await report(clip(`Step ${spec.n} of ${total} is not confirmed yet: trying a different way once.`));
        // R195: the extra try records nothing of its own (agentOnly): the first try's held recording goes on through it and waits for the
        // owner's word with the question (it then holds what both tries did on the page)
        const extra = await this.#tryStep(run, req, io, port, spec, wall_s, await again(stuck.last), true);
        if (run.stopAsked) {
          await this.#endHeld(run, port, spec, tried, false);
          return stopped(spec, "result" in extra ? extra : tried);
        }
        if ("out" in extra) {
          // an extra try that ran out of time or broke must not make things worse: the owner is asked, as before
          if (extra.out.capability_gap || extra.out.stop_reason === "cancelled") {
            await this.#endHeld(run, port, spec, tried, false);
            return extra.out;
          }
        } else {
          const first: StepResult = tried.result;
          const held = tried.held;
          tried = { ...extra, result: { ...extra.result, tried: [...new Set([...first.tried, ...extra.result.tried])], secs: (first.secs ?? 0) + (extra.result.secs ?? 0) }, ...(held !== undefined ? { held } : {}) };
        }
      }
      let r = tried.result;
      // R175: never "with doubt" when the agent's own answer says it could not do it; unrelated buttons are no evidence for it either
      if (!r.confirmed && !careful && stuck.last && saidDone(tried.said) && !saidNotDone(tried.said) && placeShown(spec.done_when, evidencePage(spec.done_when, tried.page, run.typedNow ?? []))) {
        run.doubted = true;
        await this.#endHeld(run, port, spec, tried, false);
        await report(clip(`Step ${spec.n} of ${total} confirmed with doubt: ${clip(r.evidence, 90)}. I am going on; say Stop to end the mission.`), stepTry(spec, tried, r, "doubt"));
        results.push({ ...r, confirmed: true, doubt: true, evidence: clip(`with doubt: ${r.evidence}`, 160) });
        note(`Step ${spec.n} was checked: not shown on the page, going on with doubt: ${r.evidence}`);
        delete run.capStep;
        i++;
        pauseNext = true;
        continue;
      }
      if (r.confirmed) {
        // R195: confirmed by the extra try: the first try's held recording is not kept (as before: only a try confirmed on its own is learned)
        await this.#endHeld(run, port, spec, tried, false);
        results.push(r);
        note(`Step ${spec.n} was checked: confirmed${r.lenient ? " on your word" : ""}: ${r.evidence}`);
        // R159: accepted on the agent's word (the page did not show it failed): said so in the line, and a bare Stop then ends the task (as after a doubt)
        if (r.lenient) run.doubted = true;
        await report(clip(`Step ${spec.n} of ${total} confirmed (${r.way === "none" ? "already so" : r.way}${r.lenient ? ", lenient" : ""}): ${r.evidence}`), stepTry(spec, tried, r, r.lenient ? "doubt" : "confirmed"));
        i++;
        pauseNext = true;
        continue;
      }
      stuck.last = lastTryOf(tried);
      run.capStep = { step: spec.n, steps: total };
      if (this.#modeOf(run.mission_id, body) === "supervisor") {
        // R197 Supervisor: no waiting question on this machine: the step had its one extra try (a step that saves, sends, deletes, buys
        // or uploads gets none: it may already have happened), so the run stops here and says why in the mission's chat
        const line = clip(`Step ${spec.n} of ${total} could not be confirmed after ${careful ? "one try (it changes something, so it is never repeated)" : "one retry"}, so the run stops here (Supervisor mode: no question is asked). Tried: ${r.tried.join(", ") || "nothing"}. The page shows: ${r.evidence}`, 500);
        await this.#endHeld(run, port, spec, tried, false);
        await report(line, stepTry(spec, tried, r, "blocked"));
        return { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: line };
      }
      const question = pausedQuestion({ step: spec.n, steps: total, instruction: spec.instruction, done_when: spec.done_when, tried: r.tried, evidence: r.evidence });
      const answer = await this.#pause(run, spec.n, question, stepTry(spec, tried, r, "refused"));
      if (answer === "worked") {
        // v1.1.1 D19 (R195): the owner says the step worked: confirmed by the owner, learned from like a confirmed step (the held recording
        // becomes a skill and is marked working; a saved skill that did the step is told it worked) and the journal hears a confirmed try
        const learned = await this.#endHeld(run, port, spec, tried, true);
        const skill = r.way === "skill" && spec.way_hint && typeof spec.way_hint === "object" ? spec.way_hint.skill : undefined;
        if (skill && port.skillResult) await port.skillResult({ pane_id: run.pane_id, name: skill, confirmed: true, message: "the owner said it worked" }).catch((err) => this.#onError(err));
        const ok: StepResult = { ...r, confirmed: true, by_owner: true, evidence: clip(`confirmed by the owner; the page showed: ${r.evidence}`, 160), ...(learned ? { learned } : {}), ...(skill ? { skill } : {}) };
        results.push(ok);
        note(`The owner said step ${spec.n} worked.`);
        await report(clip(`Step ${spec.n} of ${total} confirmed by you: you said it worked.`), stepTry(spec, tried, ok, "confirmed"));
        delete run.capStep;
        i++;
        pauseNext = true;
        continue;
      }
      await this.#endHeld(run, port, spec, tried, false);
      if (answer === "goto" && (await goTo(spec, run.named, tried, r))) continue;
      if (answer === "retry" || answer === "goto") {
        note(`Step ${spec.n} was not confirmed (${r.evidence}); the owner asked to try it again.`);
        continue;
      }
      if (answer === "skip") {
        results.push({ ...r, skipped: true });
        note(`Step ${spec.n} was not confirmed; the owner skipped it.`);
        await report(clip(`Skipping step ${spec.n} of ${total} as you said.`), stepTry(spec, tried, r, "skipped"));
        delete run.capStep;
        i++;
        pauseNext = true;
        continue;
      }
      if (answer === "stop") return stopped(spec, tried);
      // R158b: nobody answered: the task ends blocked on this step; the journal hears it as blocked (the refusal, counted once)
      await report(clip(`Step ${spec.n} of ${total}: no answer, so this task ends here, blocked on this step.`), stepTry(spec, tried, r, "blocked"));
      return { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) };
    }
    delete run.capStep;
    const lines = results.map((r) => `Step ${r.step}: ${r.instruction}: ${r.skipped ? "skipped by the owner" : r.by_owner ? "done (confirmed by the owner)" : r.doubt ? `done with doubt (${r.way})` : r.confirmed ? `done (${r.way === "none" ? "already so" : r.way}${r.lenient ? ", lenient" : ""})` : "not confirmed"}. ${r.evidence}`);
    return { stop_reason: "end", text: lines.join("\n") };
  }

  /**
   * R112e: a timed watch step. Checks on a fixed grid (the start, then every every_s seconds) up to for_min minutes after the start:
   * at each check the page is read for the target (StepPort.watchRead, else one short agent turn), the same target is kept while the
   * page shows it, a new one that fits the goal is taken when it is lost, and ONE short line is posted in chat (time, target, what
   * changed). A small picture is kept at the start, at each target change and at the end. No check starts after the end time and
   * no wait goes past it; the owner's Stop ends it at once. A page that cannot be read at two checks in a row pauses and asks (R112d).
   */
  async #runWatch(run: Run, req: minion.TurnRequest, port: StepPort, spec: StepSpec, total: number): Promise<{ result: StepResult } | { out: MissionTurnOutcome }> {
    const clock = this.#o.watchClock ?? { now: () => Date.now(), sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)) };
    const report = this.#reporter(run);
    const everyMs = Math.max(1, Math.floor(spec.every_s ?? 30)) * 1000;
    const forMs = Math.max(1, spec.for_min ?? 10) * 60_000;
    const t0 = clock.now();
    const deadline = t0 + forMs;
    const sec = (): number => Math.min(forMs, Math.max(0, clock.now() - t0)) / 1000;
    let stopped = false;
    let readingTurn = false;
    let wake: (() => void) | undefined;
    const stopP = new Promise<void>((res) => (wake = res));
    const stopWatch = (): void => {
      stopped = true;
      wake?.();
      if (readingTurn && this.#cancelTurn && run.agent && run.session_id) {
        void this.#cancelTurn(run.agent, run.session_id).catch(this.#onError);
      }
    };
    run.watching = { stop: stopWatch };
    // D109c: a watch step with an app command is read by that command (watchCommand), not by looking at the page.
    const commandRead = spec.command && port.watchCommand ? port.watchCommand.bind(port) : undefined;
    const portRead = (commandRead ?? port.watchRead)?.bind(port);
    // R173: a command watch whose data is old (and the agent read the live screen instead), or that has no pick to follow, is read from the screen from then on
    let viaScreen = false;
    let nodeRead = portRead;
    const lines: string[] = [];
    const pictures: WatchResult["pictures"] = [];
    const spans: Array<{ target: string; from_s: number; to_s: number; first_detail: string; last_detail: string }> = [];
    let n = 0;
    let target: string | undefined;
    let prev: { target?: string; detail: string } | undefined;
    let misses = 0;
    let lastDetail = "";
    let k = 0;
    let ended: WatchResult["ended"] = "time";
    // R166: data that is old (its own time past the limit) or frozen (identical over FROZEN_AFTER_CHECKS checks) is NOT live: it is told plainly,
    // never called "following", gets ONE other try per such stretch (a fresh pick, else the agent reads the live page), then asks the owner
    const limitS = this.#o.staleAfterS ?? DEFAULT_STALE_AFTER_S;
    let lastSig: string | undefined;
    let sameRun = 0;
    let tried = false;
    let notLive: string | undefined; // why the last check's data was not live (plain words), while it is not
    const stampOf = (r: WatchReading): number | undefined => r.at_ms ?? stampInText(r.detail, clock.now());
    const movesLike = (r: WatchReading): boolean => !/\bon the ground\b|\bparked\b|\bstationary\b/i.test(r.detail) && (stampOf(r) !== undefined || /\bposition\s+-?\d/i.test(r.detail));
    const sigOf = (r: WatchReading): string => `${r.target ?? ""}|${r.detail}`;
    const judge = (r: WatchReading, same: number): NotLive | undefined => {
      if (!r.readable) return undefined;
      const at = stampOf(r);
      if (at !== undefined && isOld(at, clock.now(), limitS)) return { kind: "old", words: ageWords(at, clock.now()) };
      if (same >= FROZEN_AFTER_CHECKS && movesLike(r)) return { kind: "frozen", checks: same, ...(at !== undefined ? { words: ageWords(at, clock.now()) } : {}) };
      return undefined;
    };
    const targetsOf = (): WatchTargetSpan[] =>
      spans.map((s) => ({
        target: s.target,
        from_s: s.from_s,
        to_s: s.to_s,
        summary: clip(s.first_detail !== s.last_detail ? `${s.first_detail} -> ${s.last_detail}` : s.last_detail, 120),
      }));
    const recordStopped = async (): Promise<void> => {
      if (n > 0 && pictures.at(-1)?.why !== "end") await picture("end");
      const targets = targetsOf();
      const evidence = notLive ? `not current: ${notLive}` : prev ? `${target ? `following ${target}: ` : ""}${prev.detail}` : lastDetail || `stopped at ${clockText(sec())}`;
      run.stepResults?.push({
        step: spec.n,
        instruction: spec.instruction,
        way: "agent",
        tried: ["agent"],
        confirmed: false,
        evidence: clip(evidence, 160),
        watch: { checks: n, lines, pictures, ended: "stopped", ...(target ? { target } : {}), ...(targets.length > 0 ? { targets } : {}) },
      });
    };
    const picture = async (why: "start" | "change" | "end"): Promise<void> => {
      if (!port.snap) return;
      const at_s = Math.round(sec());
      if (why === "end" && pictures.at(-1)?.at_s === at_s) return; // a change picture at this very second already shows the end
      try {
        const ref = await port.snap(run.pane_id);
        if (ref) pictures.push({ at_s, why, ref });
      } catch (err) {
        this.#onError(err);
      }
    };
    const wait = async (ms: number): Promise<void> => {
      if (ms > 0 && !stopped) await Promise.race([clock.sleep(ms), stopP]);
    };
    try {
      for (;;) {
        let at = t0 + k * everyMs;
        if (at > deadline) break;
        // a check by the agent takes seconds: every grid point inside the last WATCH_FINAL_READ_S becomes ONE final check that starts that
        // long before the end time, so its read can finish and the watch still ends exactly at for_min (a node's own page reading has no such wait)
        const reserve = !nodeRead && forMs > WATCH_FINAL_READ_S * 1000 ? WATCH_FINAL_READ_S * 1000 : 0;
        const final = reserve > 0 && at >= deadline - reserve;
        if (final) at = deadline - reserve;
        await wait(at - clock.now());
        if (stopped || clock.now() > deadline) break;
        n++;
        let reading: WatchReading;
        try {
          if (nodeRead) {
            reading = await nodeRead({ pane_id: run.pane_id, step: spec, ...(target ? { target } : {}) });
            // R173: the command cannot read it because no earlier answer gave it the aircraft (a stale pick was not kept): the agent follows it on screen
            if (commandRead && !viaScreen && !reading.readable && NO_PICK_RE.test(reading.detail)) {
              viaScreen = true;
              nodeRead = undefined;
              await report(clip(`The app command has no aircraft to follow (${reading.detail}), so I follow it on the app's screen.`, 200));
              readingTurn = true;
              try {
                reading = await this.#watchViaAgent(run, req, spec, target, Math.max(1, Math.min(WATCH_READ_WALL_S, Math.floor((deadline - clock.now()) / 1000))));
              } finally {
                readingTurn = false;
              }
            }
          } else {
            readingTurn = true;
            try {
              reading = await this.#watchViaAgent(run, req, spec, target, final ? WATCH_FINAL_READ_S : Math.max(1, Math.min(WATCH_READ_WALL_S, Math.floor((deadline - reserve - clock.now()) / 1000))));
            } finally {
              readingTurn = false;
            }
          }
        } catch (err) {
          this.#onError(err);
          reading = { readable: false, detail: err instanceof Error ? err.message : String(err) };
        }
        if (stopped) break;
        if (n === 1) await picture("start");
        const same = reading.readable && sigOf(reading) === lastSig ? sameRun + 1 : 1;
        let why = judge(reading, same);
        const line = why
          ? notLiveLine({ n, at_s: sec(), of_s: forMs / 1000, reading, why })
          : checkLine({ n, at_s: sec(), of_s: forMs / 1000, reading, ...(prev ? { prev } : {}) });
        lines.push(line);
        await report(line);
        let live = reading;
        if (why && !tried) {
          // R166: another way, ONCE for this stretch of not-live data: a fresh pick (the find command again), else the agent reads the live page
          tried = true;
          const was = reading.target;
          const reason = why.kind === "old" ? `its data is from ${why.words}` : `its reading has not changed for ${why.checks} checks`;
          const alt = await this.#watchOtherWay({ run, req, port, spec, target: was, reason, viaAgent: nodeRead !== undefined, fresh: (r) => r.readable && !judge(r, 1), now: clock.now, deadline, turning: (on) => (readingTurn = on) });
          if (stopped) break;
          if (alt && alt.readable && !judge(alt, 1)) {
            await report(clip(`The data was not current, so I looked another way and now have fresh data${alt.target ? ` on ${alt.target}` : ""}: ${alt.detail}`, 200));
            // R173: the agent read the live screen because the command's data was old: the command is not read again, the screen is followed
            if (alt.screen && commandRead && !viaScreen) {
              viaScreen = true;
              nodeRead = undefined;
              await report("The app command's data was old, so I follow the aircraft on the app's screen from now on.");
            }
            live = alt;
            why = undefined;
            lastSig = undefined;
            sameRun = 0;
          } else {
            await report(clip(`I looked another way and found nothing fresher: the data is still not current.`, 200));
          }
        }
        if (why) {
          // not live and nothing fresher: counts like a page that cannot be read (two in a row ask the owner), but nothing is followed
          lastSig = reading.readable ? sigOf(reading) : lastSig;
          sameRun = same;
          misses++;
          notLive = `${reading.target ? `${reading.target}: ` : ""}${why.kind === "old" ? `the data is from ${why.words}` : `the data has not changed for ${why.checks} checks`}`;
          lastDetail = notLive;
          if (misses >= 2) {
            run.capStep = { step: spec.n, steps: total };
            const question = watchStaleQuestion({ step: spec.n, steps: total, instruction: spec.instruction, at_s: sec(), detail: notLive });
            run.watching = undefined;
            const answer = await this.#pause(run, spec.n, question);
            run.watching = { stop: stopWatch };
            delete run.capStep;
            misses = 0;
            tried = false; // the owner said Retry: one more other try
            if (answer === "stop") {
              await recordStopped();
              return { out: { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner while watching at step ${spec.n} of ${total}: ${spec.instruction}`, 500) } };
            }
            if (answer === "timeout") return { out: { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) } };
            if (answer === "skip") {
              ended = "skipped";
              await report(clip(`Skipping the rest of the watch in step ${spec.n} of ${total} as you said.`));
              break;
            }
          }
        } else if (live.readable) {
          misses = 0;
          notLive = undefined;
          if (live === reading) {
            lastSig = sigOf(reading);
            sameRun = same;
          }
          // fresh and changing again: a later not-live stretch gets its own other try
          if (live !== reading || same === 1) tried = false;
          if (n > 1 && live.target !== undefined && live.target !== target) await picture("change");
          if (live.target) {
            const at_s = Math.round(sec());
            const cur = spans.at(-1);
            if (cur && cur.target === live.target) {
              cur.to_s = at_s;
              cur.last_detail = live.detail;
            } else {
              spans.push({ target: live.target, from_s: at_s, to_s: at_s, first_detail: live.detail, last_detail: live.detail });
            }
          }
          target = live.target;
          prev = { ...(live.target ? { target: live.target } : {}), detail: live.detail };
          lastDetail = live.detail;
        } else {
          misses++;
          lastDetail = reading.detail;
          if (misses >= 2) {
            run.capStep = { step: spec.n, steps: total };
            const question = watchPausedQuestion({ step: spec.n, steps: total, instruction: spec.instruction, at_s: sec(), detail: lastDetail });
            run.watching = undefined; // the owner's reply is the answer now (steer's asking branch), not a watch Stop
            const answer = await this.#pause(run, spec.n, question);
            run.watching = { stop: stopWatch };
            delete run.capStep;
            misses = 0;
            if (answer === "stop") {
              await recordStopped();
              return { out: { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner while watching at step ${spec.n} of ${total}: ${spec.instruction}`, 500) } };
            }
            if (answer === "timeout") return { out: { stop_reason: BLOCK_STEP_UNCONFIRMED, detail: clip(question, 500) } };
            if (answer === "skip") {
              ended = "skipped";
              await report(clip(`Skipping the rest of the watch in step ${spec.n} of ${total} as you said.`));
              break;
            }
          }
        }
        if (final) break;
        k++;
      }
      if (stopped) {
        await recordStopped();
        await report(clip(`Watch stopped as you said at ${clockText(sec())}.`));
        return { out: { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner while watching at step ${spec.n} of ${total}: ${spec.instruction}`, 500) } };
      }
      if (ended === "time") {
        await wait(deadline - clock.now()); // a grid that does not end on for_min: the watch still ends exactly at it
        if (stopped) {
          await recordStopped();
          return { out: { stop_reason: BLOCK_OWNER_STOPPED, detail: clip(`Stopped by the owner while watching at step ${spec.n} of ${total}: ${spec.instruction}`, 500) } };
        }
      }
      await picture("end");
    } finally {
      run.watching = undefined;
    }
    const readable = lines.length > 0 && prev !== undefined;
    const targets = targetsOf();
    const watch: WatchResult = { checks: n, lines, pictures, ended, ...(target ? { target } : {}), ...(targets.length > 0 ? { targets } : {}) };
    // R166: a watch that ends on data that is not live says that, never "following"; it is not a confirmed watch
    const evidence = notLive ? `the data is not current: ${notLive}` : prev ? `${target ? `following ${target}: ` : "nothing followed: "}${prev.detail}` : lastDetail || "the page could not be read";
    await report(clip(`Watch done after ${n} check${n === 1 ? "" : "s"}${ended === "skipped" ? " (ended early as you said)" : ""}. ${evidence}`));
    return { result: { step: spec.n, instruction: spec.instruction, way: "agent", tried: ["agent"], confirmed: readable && !notLive, evidence: clip(evidence, 160), ...(ended === "skipped" ? { skipped: true } : {}), watch } };
  }

  /**
   * R166: the data a watch reads is not live (old or frozen): ONE other try. First the port's fresh pick (the find command run again, never
   * the target that went old); when that gives nothing fresh and the watch is read by a command, the agent reads the live page itself.
   * Never changes anything in the app. Undefined when neither found fresh data.
   */
  async #watchOtherWay(p: {
    run: Run;
    req: minion.TurnRequest;
    port: StepPort;
    spec: StepSpec;
    target: string | undefined;
    reason: string;
    viaAgent: boolean;
    fresh: (r: WatchReading) => boolean;
    now: () => number;
    deadline: number;
    turning: (on: boolean) => void;
  }): Promise<WatchReading | undefined> {
    if (p.port.watchRefresh) {
      try {
        const got = await p.port.watchRefresh({ pane_id: p.run.pane_id, step: p.spec, ...(p.target ? { target: p.target } : {}) });
        if (got && p.fresh(got)) return got;
      } catch (err) {
        this.#onError(err);
      }
    }
    const left_s = Math.floor((p.deadline - p.now()) / 1000);
    if (!p.viaAgent || left_s < 5) return undefined;
    p.turning(true);
    try {
      const got = await this.#watchViaAgent(p.run, p.req, p.spec, undefined, Math.max(1, Math.min(WATCH_READ_WALL_S, left_s)), { target: p.target, reason: p.reason });
      return p.fresh(got) ? { ...got, screen: true } : undefined;
    } catch (err) {
      this.#onError(err);
      return undefined;
    } finally {
      p.turning(false);
    }
  }

  /** R112e: one watch check done by the machine's agent: it looks at the page, keeps the target while it shows, else picks a new one that fits the goal. */
  async #watchViaAgent(run: Run, req: minion.TurnRequest, spec: StepSpec, target: string | undefined, wall_s: number, notLive?: { target: string | undefined; reason: string }): Promise<WatchReading> {
    const lines = [`Mission ${run.mission_id}, task ${run.task.task_id}.`];
    const where = run.app.source === "web" ? `web app at ${run.app.origin}` : `desktop app (${run.app.command}) on the virtual desktop`;
    lines.push(`Your app${run.app.name ? ` ${run.app.name}` : ""} is open on your canvas: ${where}, pane ${run.pane_id}. Use that pane (pane_snapshot); never open the same app a second time.`);
    lines.push(`You are watching: ${spec.instruction}`);
    lines.push(`Goal: ${spec.goal}`);
    if (spec.command) lines.push(`The app's command cannot give this now: read where the aircraft is from the app's own panel for the selected aircraft (its position, altitude and the time it shows).`);
    if (notLive) {
      // R166: the app command's data is not live: the agent reads what the page itself shows now, and says the time it shows
      lines.push(`The data the app's command gave${notLive.target ? ` for ${notLive.target}` : ""} is not current: ${notLive.reason}. Do not use it. (A layer or feed shown as FALLBACK, a backup feed, is a WORKING state: judge only by the times, never call it failed.) Read the LIVE layer on the page itself (the map or list as it shows now), pick a target that fits the goal and is moving now${notLive.target ? ` (not ${notLive.target})` : ""}, and end \"detail\" with \"at HH:MM:SSZ\", the time the page shows for it, when it shows one.`);
    }
    lines.push(notLive ? `You have no target yet. Look at the page for what fits the goal and select it if the app needs that.` : target ? `The target you follow: ${target}. Look at the page for it. If it is still there, keep it. If it is gone, pick a new one that fits the goal (select it on the page if the app needs that) and say so.` : `You have no target yet. Look at the page for what fits the goal (the thing already selected, else pick one that fits) and select it if the app needs that.`);
    lines.push(`This is ONE quick check: look, do not wander. Answer with ONE line of JSON and nothing else: {"readable":true,"target":"<its name>","detail":"<what the page shows about it now, in a few plain words>"}. Use "readable":false when the page cannot be read, and leave "target" out when nothing fits.`);
    lines.push(CANVAS_APP_RULE);
    lines.push(`Use the tools ${MISSION_TOOLS.join(", ")}.`);
    const quiet: TurnIO = { step: async () => run.steers.splice(0) };
    const out = await this.#missions.of(run.mission_id).step(() => this.#o.agent.runTurn(this.#turnOf(run, req, lines.join("\n"), wall_s), quiet));
    if (out.stop_reason !== "end") return { readable: false, detail: clip(out.detail ?? `the agent stopped (${out.stop_reason})`, 100) };
    return readingOf(out.text);
  }

  /** D109b: the advice for a stuck step: the port's recommendation lines and what was steered to the task, since the step began; newest last. */
  async #adviceFor(run: Run, since_ms: number): Promise<string[]> {
    let posted: string[] = [];
    try {
      posted = (await this.#o.steps?.advice?.({ mission_id: run.mission_id, task_id: run.task.task_id, since_ms })) ?? [];
    } catch (err) {
      this.#onError(err);
    }
    const said = (run.heard ?? []).filter((h) => h.at >= since_ms).map((h) => h.text);
    return [...new Set([...posted, ...said].map((t) => clip(t.trim(), ADVICE_CHARS)).filter(Boolean))].slice(-ADVICE_MAX);
  }

  /**
   * R112d: one once step: the ways in order, each followed by the done-when check. Returns the step's result, or the agent's own stop
   * (a crash or a gap). D109b: `again` tells the agent how the last try went; `agentOnly` is the one extra try (no skill, no direct
   * way, and not followed for learning: it starts from a half-done page, so a skill saved from it would miss the first actions).
   */
  async #tryStep(run: Run, req: minion.TurnRequest, io: TurnIO, port: StepPort, spec: StepSpec, wall_s: number | undefined, again?: { last: LastTry; advice: string[] }, agentOnly = false): Promise<Tried | { out: MissionTurnOutcome }> {
    const tried: StepWay[] = [];
    const hint = spec.way_hint;
    const clock = this.#o.watchClock?.now ?? (() => Date.now());
    run.typedNow = [];
    // R148: one readable chat line of this step (an action and its outcome, or what the step got)
    const say = (text: string, max = ACTION_MAX): Promise<void> => this.#reporter(run)(clip(`Step ${spec.n} of ${run.stepTotal ?? spec.n} · ${text}`, max));
    const t0 = clock();
    let seen: string[] = [];
    let said: string | undefined;
    const result = (way: StepWay | "none", confirmed: boolean, evidence: string, extra: Partial<StepResult> = {}): Tried => ({
      page: seen,
      ...(said ? { said } : {}),
      result: { step: spec.n, instruction: spec.instruction, ...editOf(spec), way, tried: [...tried], confirmed, evidence: clip(evidence, 160), secs: Math.max(0, Math.round((clock() - t0) / 1000)), ...extra },
    });
    // R159: ONE page read (look and the smarter check together) under a hard cap; a read that fails or runs out of time is "not read", never a refusal.
    // `lenient`: the agent's own "Step done: yes" counts when the page does not show the step failed (lenientVerdict).
    const check = async (res?: StepSkillResult, lenient = false): Promise<{ confirmed: boolean; evidence: string; lenient?: boolean }> => {
      let page: string[] = [];
      let readable = true as boolean;
      let vetoed = false as boolean;
      let base = confirmDoneWhen(spec.done_when, page);
      let confirmed = false as boolean;
      const read = async (): Promise<void> => {
        // R179: the lines that carry the names the agent's answer gives (its pick's callsign, airline) are always read
        const looked = await port.look(run.pane_id, pickWords(said));
        // R175: a button or box that does not name the step's subject, or that repeats what the agent typed, is never evidence; a check that
        // is not confirmed still says what the whole page shows
        const ev = confirmDoneWhen(spec.done_when, evidencePage(spec.done_when, looked, run.typedNow ?? []));
        const b = ev.confirmed ? ev : { confirmed: false, evidence: confirmDoneWhen(spec.done_when, looked).evidence };
        let c = b.confirmed;
        let v = false;
        if (port.confirm) {
          try {
            c = await port.confirm(spec, looked);
            v = !c;
          } catch (err) {
            this.#onError(err);
          }
        }
        // set together, only when the whole read finished in time
        page = looked;
        base = b;
        confirmed = c;
        vetoed = v;
      };
      try {
        const got = await withinCap(read(), this.#o.checkCapMs ?? CHECK_CAP_MS, this.#o.checkSleep);
        if (got === LATE) readable = false;
      } catch (err) {
        this.#onError(err);
        readable = false;
      }
      seen = page;
      if (readable && page.length > 0) run.lastSeen = page;
      // R175 (never fabricate, enforced in code): the agent's own answer says it could not do the step: not confirmed, whatever the page
      // shows; the normal not-done path follows (one more way, then the owner's question)
      if (said && saidNotDone(said)) {
        const shows = confirmDoneWhen(spec.done_when, page).evidence;
        const no = /step done\s*:[\s*_]*no\b/i.test([...said.matchAll(/step done\s*:[\s*_]*\w+/gi)].at(-1)?.[0] ?? "");
        return { confirmed: false, evidence: no ? shows : clip(`"${notDoneWords(said)}", the agent said; ${shows}`, 160) };
      }
      // R168: a skill that was to put a place in view is confirmed by the MAP (near the place, or moved since before the step), never by an open
      // dropdown or the skill's own words; not confirmed: the normal extra try / owner question applies
      // R176: not for an app command's pick out of current data (the map may draw it only on its canvas; the pick is the evidence)
      if (res && !res.picked && isPlaceStep(spec, run.places ?? [])) {
        const ev = readable ? placeEvidence(spec, page, run.places ?? [], run.stepStartPage) : "";
        return ev ? { confirmed: true, evidence: ev } : { confirmed: false, evidence: readable ? "the map did not move to the place" : "the map could not be read in time" };
      }
      // R158 / R153: the app showed a step like this done this way before (the planner journal's learned state, sent with the plan)
      if (!confirmed) {
        const learned = learnedShown(spec.done_shows, page);
        if (learned) return { confirmed: true, evidence: `the app shows it done the way it did before: ${learned}` };
      }
      // a skill whose own end state the replay SAW is confirmed by that, even when the step's words name it differently
      if (!confirmed && res?.status === "done" && res.confirmed) return { confirmed: true, evidence: `the skill saw: ${res.confirmed}` };
      // R127: a step that opens the app is done when the pane shows the app (its title or address), not only when every panel shows
      const app = !confirmed && appOpen ? appShownOnPage(page, run.app, spec.done_when) : undefined;
      if (app) return { confirmed: true, evidence: `the app is open: ${app}` };
      // R159: the agent said it did the step and the page does not show it failed (an explicit OFF, error text, another place): accepted, marked lenient.
      // Never for a report-only step (R146: its chat answer must carry the data), a step that saves/sends/deletes/buys/uploads, or when the node's own check said no.
      if (!confirmed && lenient && !vetoed && !chatOnlyStep(spec) && !SENSITIVE_STEP_RE.test(`${spec.instruction} ${spec.goal}`)) {
        const v = lenientVerdict({ step: spec, page, ...(said ? { said } : {}), readable, ...(run.places ? { places: run.places } : {}), ...(run.stepStartPage ? { before: run.stepStartPage } : {}), typed: run.typedNow ?? [] });
        if (v.accept) return { confirmed: true, evidence: v.evidence, lenient: true };
      }
      return { confirmed, evidence: base.evidence };
    };
    // v1.0.11: a step that posts in the chat AND names the app's command or skill ("run Aircraft in area ... and post the result in chat") runs
    // that way first: the runner posts its answer in the chat itself. Only a step with no app way is left to the agent's reply (95cffa25).
    const chatOnly = chatOnlyStep(spec) && !spec.command && !(hint && typeof hint === "object");
    const appOpen = appOpenStep(spec, run.app.name);
    // R127: the app is already open in the step's pane (the owner's attached tab): nothing to do, and no agent turn that could wander off
    if (!agentOnly && appOpen) {
      const c = await check();
      if (c.confirmed) return result("none", true, c.evidence);
    }
    if (!agentOnly && !chatOnly && hint && typeof hint === "object" && port.runSkill) {
      tried.push("skill");
      let res: StepSkillResult;
      const inputs = inputsWords(hint.inputs);
      try {
        const got = await this.#untilStop(run, port.runSkill({ pane_id: run.pane_id, name: hint.skill, inputs: hint.inputs, ...(isPlaceStep(spec, run.places ?? []) ? { search: true } : {}) }));
        if (got === CUT) return result("skill", false, "stopped by the owner during the skill replay", { skill: hint.skill });
        res = got;
      } catch (err) {
        this.#onError(err);
        res = { status: "failed", message: err instanceof Error ? err.message : String(err) };
      }
      // R148: the skill, its inputs and what came of it, in the chat
      await say(`ran the skill "${hint.skill}"${inputs ? ` with ${inputs}` : ""} -> ${skillOutcome(res)}`);
      let ok = false;
      let evidence = "";
      if (res.status === "done") {
        const c = await check(res);
        ok = c.confirmed;
        evidence = c.evidence;
      }
      // R122: the skill's test result is kept when it worked here, and it goes to the skill repair when it did not
      if (port.skillResult) {
        try {
          await port.skillResult({ pane_id: run.pane_id, name: hint.skill, confirmed: ok, message: res.message });
        } catch (err) {
          this.#onError(err);
        }
      }
      if (ok) return result("skill", true, evidence, { skill: hint.skill });
    }
    // R173: what the agent is told when the step's command answered with data that is not current
    const staleTold: string[] = [];
    if (!agentOnly && !chatOnly && hint === "direct" && port.direct) {
      tried.push("direct");
      let res: StepSkillResult;
      try {
        // v1.0.11: the answer is also SHOWN (a command that answers the app's own view address opens it in the pane).
        // R165: in every pane, not only the owner's attached tab: a data command that ran in the background changed nothing on the app screen
        const got = await this.#untilStop(run, port.direct({ pane_id: run.pane_id, step: spec, show: true }));
        if (got === CUT) return result("direct", false, "stopped by the owner during the app's direct way");
        res = got;
      } catch (err) {
        this.#onError(err);
        res = { status: "failed", message: err instanceof Error ? err.message : String(err) };
      }
      // R148: the app's command (or its direct way), its inputs and what came of it, in the chat
      const cmdInputs = inputsWords(spec.command?.inputs);
      await say(`${spec.command ? `ran the app command "${spec.command.name}"${cmdInputs ? ` with ${cmdInputs}` : ""}` : "used the app's direct way"} -> ${skillOutcome(res)}`);
      if (res.status === "done") {
        const c = await check(res);
        if (c.confirmed) return result("direct", true, c.evidence);
      }
      // R173: old data never finishes the step; the agent does it, told why (and never given the old pick).
      // R176: on an app that draws its things only on a map or canvas the screen has nothing to read or click: the agent looks again with the app's
      // commands, else uses the freshest source it can reach, and always says how old the data it gives is (never a silent stale pick)
      if (res.stale)
        staleTold.push(
          `The app command's data was ${res.stale}; it is not current and its pick is not used; pick from the live map on screen when the page shows the things as text: look at what the app shows now, click one that fits the step, and read its name from the app's own panel. When the app draws them only on a map or canvas (no text for them on the page), run the app's read command once more with app_op; if its data is still old, use the freshest source you can reach and say plainly how old the data you give is. Never post a pick from old data as if it were current.`,
        );
    }
    tried.push("agent");
    // R154: a dialog or first-run screen over the page is closed before the agent starts (close-only controls), so its first clicks do not land on it;
    // done before learnBegin, so the closing is not kept as a step of the skill. A dialog that stays is told to the agent with the reason.
    const coverTold: string[] = [];
    // Only before the task's FIRST page action: not after this step's skill or direct way worked the pane (it may have opened the dialog the agent now
    // works in), not when an earlier step ran, not in a Continue/resume task (the page is where the earlier work left it), not on a retry or the
    // extra try. Once per mission and pane, so a later task never closes what an earlier one opened.
    const firstAction = !tried.some((w) => w === "skill" || w === "direct") && !agentOnly && !again && (run.stepResults?.length ?? 0) === 0 && missionResumeStep(chatBodyOf(run.task)) === 1;
    const uncoverKey = `${run.mission_id}:${run.pane_id}`;
    if (port.uncover && firstAction && !chatOnly && !run.window_query && !this.#uncovered.has(uncoverKey)) {
      this.#uncovered.add(uncoverKey);
      try {
        const u = await port.uncover({ pane_id: run.pane_id, step: spec });
        if (u.cleared.length > 0) {
          const pressed = u.cleared.map((c) => `"${c}"`).join(", then ");
          await say(`closed a screen over the page first: pressed ${pressed}`);
          // the agent is told what was closed, so it can open it again if the step needed it
          coverTold.push(`Before you started I closed a screen over the page (pressed ${pressed}). If the step needed it, open it again.`);
        }
        if (u.note) {
          coverTold.push(u.note);
          await say(`a dialog is still over the page: ${u.note}`);
        }
      } catch (err) {
        this.#onError(err);
      }
    }
    // R122: what the agent does on the page is followed, so a step it worked out live can become a skill (only when it is confirmed below)
    let token: string | undefined;
    if (!agentOnly && port.learnBegin) {
      try {
        token = await port.learnBegin({ pane_id: run.pane_id, step: spec });
      } catch (err) {
        this.#onError(err);
      }
    }
    const endLearn = async (confirmed: boolean): Promise<string | undefined> => {
      if (token === undefined || !port.learnEnd) return undefined;
      const t = token;
      token = undefined;
      try {
        return (await port.learnEnd({ pane_id: run.pane_id, token: t, step: spec, confirmed }))?.skill;
      } catch (err) {
        this.#onError(err);
        return undefined;
      }
    };
    let out: MissionTurnOutcome;
    try {
      const told = [...staleTold, ...coverTold, ...(again ? stuckLines({ ...again.last, advice: again.advice }) : [])];
      const skills = await this.#skillLines(run, port);
      // R205-A: the plan status block, and what rides this turn (the run's brief on its first agent step turn, the runner notes); taken
      // inside the session's turn so a turn that waits for another one of this mission carries what was noted meanwhile
      const status = planStatusLines(run.specs ?? [spec], run.stepResults ?? [], spec.n, run.resumeFrom ?? 1);
      out = await this.#stepTurn(run, (preface) => this.#turnOf(run, req, stepTurnText(run, chatBodyOf(run.task), spec, told, skills, { preface, status }), wall_s), io, spec);
    } catch (err) {
      this.#onError(err);
      out = { stop_reason: BLOCK_AGENT_CRASH, detail: err instanceof Error ? err.message : String(err) };
    }
    if (out.stop_reason === STEP_IDLE && !out.capability_gap) {
      // v1.0.11: the turn did nothing and was stopped: a try that is not confirmed (unless the page already shows the step done)
      const c = await check();
      await endLearn(false);
      return result("agent", c.confirmed, c.confirmed ? c.evidence : `${out.detail ?? "the agent did nothing"}; the page shows: ${c.evidence}`);
    }
    if (out.capability_gap || out.stop_reason !== "end") {
      await endLearn(false);
      return { out };
    }
    said = out.text?.trim();
    // R148: what the step got (the agent's own answer: counts, flight numbers, positions), as a readable chat line
    const got = plainText(said, RESULT_MAX);
    if (got) await say(`result: ${got}`, RESULT_MAX + 40);
    // a step that only posts in the chat is done when the agent posted it: the app's page can never show the chat
    // R146: only a step whose whole job is the chat post (chatOnlyStep never takes a page-state step), and not when the agent itself says it did not do it
    // v1.0.12 review: and only when the answer carries the data the step asks for (a callsign, a count), not "I posted the list"
    const postedOnly = chatOnlyStep(spec) && !/step done\s*:[\s*_]*no\b/i.test(said ?? "") && !saidNotDone(said) && (said ?? "").replace(/step done\s*:\s*\w+/gi, "").trim().length >= 20;
    const lacking = postedOnly ? missingReportData(spec, said ?? "") : "";
    if (postedOnly && !lacking) {
      await endLearn(false);
      return result("agent", true, "the agent posted it in the chat");
    }
    const c = await check(undefined, !lacking);
    const evidence = lacking && !c.confirmed ? `the agent's answer in the chat names no ${lacking}; ${c.evidence}` : c.evidence;
    if (!c.confirmed && this.#o.holdLearnForOwner && token !== undefined && port.learnEnd) {
      // R195: not confirmed by the check, but the owner may still say it worked: the recording stays open until their answer (#endHeld)
      const held = token;
      token = undefined;
      return { ...result("agent", false, evidence), held };
    }
    const learned = await endLearn(c.confirmed);
    return result("agent", c.confirmed, evidence, { ...(learned ? { learned } : {}), ...(c.lenient ? { lenient: true } : {}) });
  }

  /** R160: the step prompt's lines about the app's working skills (StepPort.appSkills); none when the port cannot say or it fails. */
  async #skillLines(run: Run, port: StepPort): Promise<string[]> {
    if (!port.appSkills) return [];
    try {
      return skillPromptLines(await port.appSkills({ app: run.app.source === "web" ? run.app.origin : run.app.app_id }));
    } catch (err) {
      this.#onError(err);
      return [];
    }
  }

  /**
   * v1.0.12 review (R146a): waits for a skill replay or the app's direct way, or for the owner's Stop (#halt calls run.cutWay), whichever
   * comes first. A replay cut short goes on in the background; its end (or error) is dropped.
   */
  async #untilStop<T>(run: Run, work: Promise<T>): Promise<T | typeof CUT> {
    if (run.stopAsked) {
      work.catch(this.#onError);
      return CUT;
    }
    let cut: (() => void) | undefined;
    const stopped = new Promise<typeof CUT>((res) => (cut = () => res(CUT)));
    run.cutWay = cut;
    try {
      const got = await Promise.race([work, stopped]);
      if (got === CUT) work.catch(this.#onError);
      return got;
    } finally {
      if (run.cutWay === cut) run.cutWay = undefined;
    }
  }

  /**
   * R183: the pause between two plan steps (stepPauseMs, default 3 s): the app settles and the agent sees the finished page. The owner's
   * Stop (#halt calls run.cutWay) ends it at once. Returns false when the run was stopped meanwhile.
   */
  async #pauseBetweenSteps(run: Run): Promise<boolean> {
    const ms = this.#o.stepPauseMs ?? DEFAULT_STEP_PAUSE_MS;
    if (ms <= 0) return !run.stopAsked;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = new Promise<void>((res) => (timer = setTimeout(res, ms)));
    const got = await this.#untilStop(run, waited);
    if (timer) clearTimeout(timer);
    return got !== CUT && !run.stopAsked;
  }

  /** The runner's clock (the watch clock in tests). */
  #now(): number {
    return this.#o.watchClock?.now() ?? Date.now();
  }

  /**
   * v1.0.11 Changi: one planned step's agent turn, watched. While it works, a chat line every stepHeartbeatMs says how long and what it
   * did last (its own "step N:" notes are traces the chat hides). A turn with no tool step for stepIdleMs is cancelled, said in the chat,
   * and ends as STEP_IDLE: the step goes on as a try that was not confirmed (the extra try, then the owner's question), never a silent
   * wait for the whole step limit. The cut-off does not wait for the cancelled turn to come back.
   */
  async #stepTurn(run: Run, turnOf: (preface: string[]) => Parameters<MissionAgentPort["runTurn"]>[0], io: TurnIO, spec: StepSpec): Promise<MissionTurnOutcome> {
    // R205-A: one turn at a time in the mission's session; the lock is held until this step's wait ends (also when the idle cut-off or the
    // owner's Stop ends it before the cancelled turn comes back, as before)
    const session = this.#missions.of(run.mission_id);
    return session.step(async () => {
      if (run.stopAsked) return { stop_reason: "cancelled", detail: "stopped by the owner" };
      return this.#watchedTurn(run, turnOf(session.preface()), io, `Step ${spec.n}${run.stepTotal ? ` of ${run.stepTotal}` : ""}`);
    });
  }

  async #watchedTurn(run: Run, turn: Parameters<MissionAgentPort["runTurn"]>[0], io: TurnIO, head: string): Promise<MissionTurnOutcome> {
    const report = this.#reporter(run);
    const idleMs = Math.max(1, this.#o.stepIdleMs ?? DEFAULT_STEP_IDLE_MS);
    const beatMs = Math.max(1, this.#o.stepHeartbeatMs ?? DEFAULT_STEP_HEARTBEAT_MS);
    const t0 = Date.now();
    let lastAt = t0;
    let last: string | undefined;
    const watched: TurnIO = {
      step: async (s) => {
        lastAt = Date.now();
        last = s.summary;
        // R175: what the agent typed (its action line: typed "..." into e69), so an echo of it on the page is not taken as evidence
        for (const m of (s.action ?? "").matchAll(/typed "([^"]{4,})"/g)) run.typedNow?.push(m[1]!);
        return io.step(s);
      },
    };
    const timers: Array<ReturnType<typeof setInterval>> = [];
    let finished = false;
    let cut: (() => void) | undefined;
    const idle = new Promise<MissionTurnOutcome>((resolve) => {
      const beat = setInterval(() => {
        if (finished) return;
        const did = last ? `last: ${clip(last.replace(/^\s*step\s+\d+\s*[:.\-–]\s*/i, "").replace(/\s+/g, " ").trim(), 100)}` : "no action yet";
        void report(clip(`${head}: still working on it (${clockText((Date.now() - t0) / 1000)} so far; ${did}).`));
      }, beatMs);
      const check = setInterval(() => {
        if (finished || Date.now() - lastAt < idleMs) return;
        finished = true;
        const quiet = clockText((Date.now() - lastAt) / 1000);
        if (this.#cancelTurn && run.agent && run.session_id) void this.#cancelTurn(run.agent, run.session_id).catch(this.#onError);
        void report(clip(`${head}: the agent did nothing for ${quiet}, so I stopped its turn.`));
        resolve({ stop_reason: STEP_IDLE, detail: `the agent did nothing for ${quiet} and was stopped` });
      }, Math.max(5, Math.min(1000, Math.floor(idleMs / 5))));
      beat.unref?.();
      check.unref?.();
      timers.push(beat, check);
      // R146: the owner's Stop (#halt) ends the step's turn at once; the cancel was sent there
      cut = () => {
        if (finished) return;
        finished = true;
        resolve({ stop_reason: "cancelled", detail: "stopped by the owner" });
      };
      run.cutTurn = cut;
    });
    const work = this.#o.agent.runTurn(turn, watched);
    work.catch(() => undefined); // a turn left behind by the cut-off must not end as an unhandled rejection
    try {
      return await Promise.race([work, idle]);
    } finally {
      finished = true;
      for (const t of timers) clearInterval(t);
      if (run.cutTurn === cut) run.cutTurn = undefined;
    }
  }

  /** v1.1.1 D19 (R195): ends a try's held live recording (holdLearnForOwner): confirmed keeps it as a skill. The saved skill's name, if any. */
  async #endHeld(run: Run, port: StepPort, spec: StepSpec, t: Tried | { out: MissionTurnOutcome } | undefined, confirmed: boolean): Promise<string | undefined> {
    if (!t || !("result" in t) || t.held === undefined || !port.learnEnd) return undefined;
    const token = t.held;
    delete t.held;
    try {
      return (await port.learnEnd({ pane_id: run.pane_id, token, step: spec, confirmed }))?.skill;
    } catch (err) {
      this.#onError(err);
      return undefined;
    }
  }

  /** R112d: the task is paused: ONE chat message with the question, then it waits for the owner's Retry / Skip / Stop (steer), or the wait runs out. */
  async #pause(run: Run, step: number, question: string, extra?: Record<string, unknown>): Promise<OwnerReply | "timeout"> {
    if (this.#modeOf(run.mission_id, chatBodyOf(run.task)) === "supervisor") {
      // R197 Supervisor: no waiting question on this machine: the run stops on this step and says so (as if nobody answered)
      await this.#reporter(run)(clip(`Step ${step}${run.stepTotal ? ` of ${run.stepTotal}` : ""} needs a decision, so the run stops here (Supervisor mode: no question is asked). ${question.split("\n")[0] ?? ""}`, 500), extra);
      return "timeout";
    }
    await this.#reporter(run)(question, extra);
    const wait = this.#o.pauseWaitMs ?? DEFAULT_PAUSE_WAIT_MS;
    return await new Promise<OwnerReply | "timeout">((resolve) => {
      const timer = setTimeout(() => done("timeout"), wait);
      timer.unref?.();
      const done = (r: OwnerReply | "timeout", named?: number): void => {
        clearTimeout(timer);
        if (run.asking?.step === step) run.asking = undefined;
        if (named !== undefined) run.named = named;
        else delete run.named;
        resolve(r);
      };
      run.asking = { step, answer: (r, named) => done(r, named) };
    });
  }

  /** R87: the plain line for a task that stopped on a cap or an error, on the step the agent named last; sets run.capStep. */
  #capLine(run: Run, reason: string, detail: string | undefined, minutes: number): string | undefined {
    const body = chatBodyOf(run.task);
    const all = strList(body["steps"]);
    const list = body["cleanup_last"] === true ? all.slice(0, -1) : all;
    const steps = Math.max(1, list.length);
    const step = Math.min(steps, Math.max(1, run.stepNow ?? missionResumeStep(body)));
    const stepText = list[step - 1] ?? str(body["instruction"]) ?? str(body["text"]);
    const line = capText({ reason, step, steps, ...(stepText ? { stepText } : {}), minutes, ...(detail ? { detail } : {}) });
    if (line) run.capStep = { step, steps };
    return line;
  }

  /** R158: `extra` rides on the chat line's payload (step_try: what the ended step tells the overlord's planner journal). */
  #reporter(run: Run): (text: string, extra?: Record<string, unknown>) => Promise<void> {
    return async (text, extra) => {
      try {
        const acting = run.acting || run.pane_id;
        await this.#o.sender.send("task.progress", {
          task_id: run.task.task_id,
          run_id: run.task.run_id,
          mission_id: run.mission_id,
          text,
          // R180: the pane the step's agent acts in, so the main machine shows it on the mission's canvas (a step on another machine too)
          ...(acting ? { acting_pane: acting } : {}),
          ...(extra ?? {}),
        });
      } catch (err) {
        this.#onError(err);
      }
    };
  }

  /** R68: waits for the mission's other tasks here to end, then closes what this mission opened here (the panes of its tasks and of its agents' turns). Throws when closing fails. */
  async #closeApps(run: Run): Promise<string[]> {
    const until = Date.now() + (this.#o.cleanupWaitMs ?? 600_000);
    const busy = (): boolean => [...this.#byTask.values()].some((r) => r !== run && r.mission_id === run.mission_id && !r.cleanup && r.running);
    while (busy() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    const sessions = [...(this.#sessions.get(run.mission_id)?.values() ?? [])];
    const closed = (await this.#o.host.closeMission?.({ mission_id: run.mission_id, sessions })) ?? [];
    this.#sessions.delete(run.mission_id);
    this.#panes.delete(run.mission_id);
    this.claims.releaseMission(run.mission_id); // R205-D: its apps are closed
    return closed;
  }

  /** R68: the clean-up step. Waits for the mission's other tasks here to end, then closes what this mission opened here. */
  async #cleanup(run: Run): Promise<minion.TurnOutcome> {
    const report = this.#reporter(run);
    let closed: string[] = [];
    try {
      closed = await this.#closeApps(run);
    } catch (err) {
      this.#onError(err);
      run.detail = clip(err instanceof Error ? err.message : String(err), 500);
      return { stop_reason: BLOCK_APP_CRASH };
    }
    const summary = closed.length === 0 ? "Nothing to close here: this mission opened no apps on this machine." : `Closed ${closed.length} app${closed.length === 1 ? "" : "s"} this mission opened.`;
    await report(summary);
    run.steps++;
    return { stop_reason: "end", text: resultJson({ mission_id: run.mission_id, task_id: run.task.task_id, app_id: "", pane_id: "", steps: run.steps, summary, closed }) };
  }

  #forget(run: Run): void {
    for (const [k, v] of this.#bySession) if (v === run) this.#bySession.delete(k);
    if (this.#byTask.get(run.task.task_id) === run) this.#byTask.delete(run.task.task_id);
    if (this.#byPane.get(run.pane_id) === run) this.#byPane.delete(run.pane_id);
    this.#remember(run);
  }

  /** R205-B: keeps a task that ended here, so the owner's words for it still reach its mission's agent. */
  #remember(run: Run): void {
    this.#past.delete(run.task.task_id);
    this.#past.set(run.task.task_id, run);
    if (this.#past.size > PAST_KEPT) this.#past.delete(this.#past.keys().next().value!);
  }
}

export function createMissionRunner(opts: MissionRunnerOptions): MissionRunner {
  return new MissionRunner(opts);
}
