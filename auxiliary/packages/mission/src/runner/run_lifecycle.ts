// A mission run's life on the working machine (specs/009-missions/spec.md decisions 2, 9 and 10; R197 start gate; R205-D pane
// claims; N22 split out of run.ts): the state the runner keeps, opening a run (start gate, app wait, pane), the owner's question
// on a paused step, halting a run, stopping a task and ending a mission. MissionRunner (run.ts) wires these to the TaskRunner.
import type { minion } from "@trellis/fleet";
import { cardFor } from "./card_loop.ts";
import { clip } from "./progress.ts";
import { specsOf, type OwnerReply, type StepPort } from "./steps.ts";
import { MODE_RULES, type Mode } from "../trust/modes.ts";
import { askBeforeEachStep, askOnceAtStart, askWhenUnconfirmed } from "../trust/policy.ts";
import { runApprovals, type RunDecision } from "../trust/run_approvals.ts";
import type { AppHost, MissionAgentPort, RunnerApp, TaskAssign } from "./types.ts";
import { ownerWords, type MissionSessions } from "./mission_session.ts";
import { APP_ASK_AFTER_MS, APP_RECHECK_MS, appWaitLine, claimKeyOf, type ClaimOwner, type PaneClaims } from "./pane_claims.ts";
import { appKeyOf, appOf, missionToolsFor, NO_APP, parseBody, str, strList, turnTextFor, type Body, type Run } from "./turn_text.ts";

export const BLOCK_ORIGIN_NOT_ALLOWED = "origin_not_allowed";
export const BLOCK_APP_UNAVAILABLE = "app_unavailable";
export const BLOCK_APP_CRASH = "app_crash";
export const BLOCK_AGENT_CRASH = "agent_crash";
export const BLOCK_CAPABILITY_GAP = "capability_gap";
/** The owner said no to a run in Apprentice mode (on this machine's page, or in Agent Chat on the overlord). */
export const BLOCK_OWNER_DENIED = "owner_denied";
/** A once step could not be confirmed after the agent's try, and the owner did not answer in time: the task ends blocked on that step (Continue works). */
export const BLOCK_STEP_UNCONFIRMED = "step_unconfirmed";
/** The owner answered Stop to the paused step's question. */
export const BLOCK_OWNER_STOPPED = "owner_stopped";
export const NOT_RUNNING_NOTE = "not running, note kept";
/** How long a paused step waits for the owner's Retry / Skip / Stop before the task ends blocked (default 30 minutes). */
export const DEFAULT_PAUSE_WAIT_MS = 30 * 60_000;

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
  /** Called once when a mission task ends blocked with capability_gap (the gap handler's onTaskBlocked). */
  onGap?: (ev: { task_id: string; mission_id: string; need: string; run_id?: string; minion?: string }) => unknown;
  /** This minion's node id (task.assign carries none); names the minion that hit a gap. */
  node?: string;
  /** How long a clean-up step waits for the mission's other tasks on this machine to end (default 10 minutes). */
  cleanupWaitMs?: number;
  /** The agent's own turn time limit in seconds (its toml caps.wall_s); a mission task never gets less. Default 600. */
  agentWallS?: number;
  /** How a planned once step is run and confirmed (skill, direct way, page look). Absent: the task runs as one agent turn as before. */
  steps?: StepPort;
  /** How long a paused step waits for the owner's answer (ms; default 30 minutes). */
  pauseWaitMs?: number;
  /**
   * A step the check did not confirm keeps its live recording (StepPort.learnBegin) until the owner answers the paused
   * question: "step 4 worked" ends it confirmed (the skill is kept and marked working), any other answer ends it not confirmed. Absent:
   * the recording ends not confirmed at once, before the question (as before; the node wiring, aux-node missions.ts, sets it).
   */
  holdLearnForOwner?: boolean;
  /** The clock a watch step runs by (tests move it by hand). Default: Date.now and a real timer. */
  watchClock?: { now(): number; sleep(ms: number): Promise<void> };
  /** Data a watch reads whose own time is older than this many seconds is not live (default 300 = 5 minutes). */
  staleAfterS?: number;
  /** The longest the check after an action may take (ms; default 4 s): one page read and the smarter check, together. */
  checkCapMs?: number;
  /** How the check's cap waits (tests move a clock by hand). Default: a real timer. */
  checkSleep?: (ms: number) => Promise<void>;
  /**
   * A step of this mission starts its turn here (awaited before the first agent turn, page check or pane action). The node moves the
   * owner's attached tabs to this mission now (wire_services.ts bindBrowserTabMission stepStarted), not on its next 3 s sync: in those
   * seconds the tab still carried the previous mission and the step's agent met it hidden / E_FORBIDDEN. A failure here never stops the step.
   */
  onStepStart?: (mission: { id: string; name: string }) => Promise<void> | void;
  /**
   * A step of this mission starts on its pane (called right after onStepStart, before the first agent turn). The node puts that pane
   * on the mission's Main canvas (aux-node pane_canvas.ts emitPaneUse). Every chat line of the run also carries `acting_pane` (the pane the
   * step's agent last acted on, see notePaneUse), so the main machine follows a step on another machine too. A failure never stops the step.
   */
  onPaneUse?: (e: { mission_id: string; pane_id: string }) => void;
  /**
   * A planned step's agent turn that does nothing (no tool step) for this long is stopped and said in the chat, and the
   * step goes on as a try that was not confirmed (ms; default 150 s). The run sat 10 silent minutes on one step.
   */
  stepIdleMs?: number;
  /** While a planned step's agent turn works, one chat line this often says what it is doing (ms; default 60 s). */
  stepHeartbeatMs?: number;
  /** The pause after each plan step before the next one starts (ms; default 3000; 0 = none). Not after the last step; the owner's Stop ends it at once. */
  stepPauseMs?: number;
  /** Warms a mission session on task arrival (default: agent.warmSession when present). */
  warmSession?: (agent: string, session_id: string) => Promise<void>;
  /** Reads latest context usage {used, window, compactions?} for a mission session segment at brief() time. */
  contextUsage?: (session_id: string, mission_id: string) => { used?: number; window?: number; compactions?: number } | null | undefined | Promise<{ used?: number; window?: number; compactions?: number } | null | undefined>;
  /** Reads compaction count for a mission session segment at brief() time. */
  compactions?: (session_id: string, mission_id: string) => number | Promise<number>;
  /** How often a mission waiting for another mission's app looks again (ms; default 10 s). */
  appRecheckMs?: number;
  /** How long it waits before the owner is asked, or in Supervisor the task stops (ms; default 2 minutes). */
  appAskAfterMs?: number;
}

/** A task in the hook whose run is not registered yet (waiting for the run approval, opening its app); a bare Stop marks it. */
export interface Opening {
  stop: boolean;
  run: Run;
}

/** Everything the runner keeps on this machine; one per MissionRunner, shared by its modules. */
export interface RunnerState {
  readonly o: MissionRunnerOptions;
  readonly onError: (err: unknown) => void;
  /** ONE session per mission on this machine (mission:<mission_id>): one turn at a time, the brief and runner notes ride its next turn. */
  readonly missions: MissionSessions;
  /** Which mission each pane belongs to, and which holds each app that cannot be split. */
  readonly claims: PaneClaims;
  readonly bySession: Map<string, Run>;
  readonly byTask: Map<string, Run>;
  readonly byPane: Map<string, Run>;
  /** The mission+pane pairs whose page was already looked at for a dialog (once: a dialog a later step's or task's own work opens is never closed). */
  readonly uncovered: Set<string>;
  /** Words for a task this machine has not received yet; given to its first turn. */
  readonly notes: Map<string, string[]>;
  /** The tasks that ended here (newest last): the owner can still talk to their mission's agent. */
  readonly past: Map<string, Run>;
  /** Per mission, the task the owner last spoke to, and the one whose talk turn runs now. */
  readonly spokenTo: Map<string, Run>;
  readonly inTalk: Map<string, Run>;
  /** Tasks in the hook whose run is not registered yet: the owner's bare Stop marks them and they end owner_stopped. */
  readonly opening: Map<string, Opening>;
  /** The plain detail for a task stopped before its run began (no run holds it any more when task.blocked goes out). */
  readonly stoppedEarly: Map<string, string>;
  /** The final answer text per task, kept from storeResult until task.result goes out (the blob stays on this machine). */
  readonly answers: Map<string, string>;
  /** The agent turns (agent + session) each mission ran on this machine: the panes they opened are the mission's. */
  readonly sessions: Map<string, Map<string, { agent: string; session_id: string }>>;
  /** The panes this runner opened per mission and app (web origin or desktop command): every step of the mission reuses them. */
  readonly panes: Map<string, Map<string, string>>;
  /** What the host said about a pane (a desktop window, an attached tab), kept so a later step that reuses the pane is told the same. */
  readonly hints: Map<string, { window_query?: { name: string; process?: string }; attached?: boolean }>;
  /** Missions this machine was told ended (endMission): a run of theirs left behind (a turn that never came back) no longer scopes tabs. */
  readonly ended: Set<string>;
  /** Missions the owner stopped here (a step halted: Stop, task.cancel): their tabs are free until a task of theirs runs again. */
  readonly stopped: Set<string>;
  /** The inner agents port's turn.steer (agents()): a steer reaches the running turn at once, not after the batch. */
  steerTurn?: (agent: string, session_id: string, text: string, by: string) => Promise<void>;
  /** The inner agents port's cancelTurn (agents()): owner Stop cancels a running watch check's agent turn at once. */
  cancelTurn?: (agent: string, session_id: string) => Promise<void>;
}

/** How many ended tasks the owner can still talk to on this machine. */
const PAST_KEPT = 50;

/** What untilStop gives back when the owner's Stop came first. */
export const CUT: unique symbol = Symbol("cut");

/**
 * The mission's mode on this machine NOW: the newest this node learnt (a mission.mode push via wire_trust_minion, or an earlier
 * task body) wins; the mode stamped on the task at fan-out (plan/fanout.ts, plan/work.ts) is the fallback. Read again before every
 * step, so a mode change applies from the next step.
 */
export function modeOf(mission_id: string, body: Body): Mode | undefined {
  const m = runApprovals.modeOf(mission_id) ?? str(body["mode"]);
  return m === "advisor" || m === "operator" || m === "supervisor" ? m : undefined;
}

export function nodeName(s: RunnerState, task: TaskAssign): string {
  return s.o.node ?? str(task["minion"]) ?? "this machine";
}

/** The runner's clock (the watch clock in tests). */
export function nowOf(s: RunnerState): number {
  return s.o.watchClock?.now() ?? Date.now();
}

/** The turn request for one agent turn of this task in the mission's session (the pane tools, this task's ids). */
export function turnOf(s: RunnerState, run: Run, req: minion.TurnRequest, text: string, wall_s?: number) {
  const session = s.missions.of(run.mission_id);
  run.session_id = session.id;
  return { ...req, session_id: session.id, text, ...(wall_s !== undefined ? { wall_s } : {}), tools: missionToolsFor(run), pane_id: run.pane_id, mission_id: run.mission_id, task_id: run.task.task_id };
}

/** One line in the mission's chat for a task that has no run yet (the start ask, the app wait). */
function progressTo(s: RunnerState, task: TaskAssign, mission_id: string): (text: string) => Promise<void> {
  return async (text) => {
    try {
      await s.o.sender.send("task.progress", { task_id: task.task_id, run_id: task.run_id, mission_id, text: clip(text) });
    } catch (err) {
      s.onError(err);
    }
  };
}

/** A line in the run's chat. `extra` rides on the line's payload (step_try: what the ended step tells the overlord's planner journal). */
export function reporterOf(s: RunnerState, run: Run): (text: string, extra?: Record<string, unknown>) => Promise<void> {
  return async (text, extra) => {
    try {
      const acting = run.acting || run.pane_id;
      await s.o.sender.send("task.progress", {
        task_id: run.task.task_id,
        run_id: run.task.run_id,
        mission_id: run.mission_id,
        text,
        // The pane the step's agent acts in, so the main machine shows it on the mission's canvas (a step on another machine too)
        ...(acting ? { acting_pane: acting } : {}),
        ...(extra ?? {}),
      });
    } catch (err) {
      s.onError(err);
    }
  };
}

/** The owner stopped the task before its run began: it ends blocked owner_stopped, no step runs. */
export function stopBeforeRun(s: RunnerState, task: TaskAssign): minion.TaskHookResult {
  s.stoppedEarly.set(task.task_id, "Stopped by the owner before step 1 started.");
  return { block: BLOCK_OWNER_STOPPED };
}

/** Opens the task's run: the start gate, the app (waiting for another mission's desktop app), its pane; answers the turn text or a block. */
export async function openRun(s: RunnerState, task: TaskAssign, ctx: minion.TaskContext, mission_id: string, opening: { stop: boolean }): Promise<minion.TaskHookResult | undefined> {
  s.ended.delete(mission_id); // R122: a rerun of an ended mission runs here again
  s.stopped.delete(mission_id);
  const arrivalSession = s.missions.of(mission_id);
  arrivalSession.agent ??= ctx.agent;
  void arrivalSession.warm(ctx.agent);
  const body = parseBody(task.body);
  const chatWork = body["chat_work"] === true; // R50: work taken from Agent Chat has no planned app; the agent opens what it needs
  const cleanup = body["cleanup"] === true; // R68: a clean-up step opens no app
  const app = cleanup ? NO_APP : (appOf(task, body) ?? (chatWork ? NO_APP : undefined));
  // The start gate, per RUN (never cached per mission). Operator: ONE ask here before the run (not for an owner's clean-up
  // task, which only closes what the mission opened). Apprentice: the planned steps each ask before they run (step loop); a task with
  // no planned steps (one agent turn) asks once here, except a mission card, which asks its own question before its turn
  // (card_loop.ts runCard). Supervisor: never. A plan approved on the overlord, or work taken from Agent Chat, does not skip it.
  const mode = modeOf(mission_id, body);
  const carded = app !== undefined && cardFor({ app, mission_id, cleanup, watch: chatWork && !!body["watch"] }, body) !== undefined;
  const stepped = !!s.o.steps && !cleanup && app !== undefined && app !== NO_APP && !(chatWork && body["watch"]) && specsOf(body).length > 0;
  if ((askOnceAtStart(mode) && !cleanup) || (askBeforeEachStep(mode) && !stepped && !carded)) {
    const d = await askOwner(s, task, mission_id, body, mode!);
    if (opening.stop) return stopBeforeRun(s, task);
    if (d !== "approve") return { block: BLOCK_OWNER_DENIED };
  }
  if (!app) return { block: BLOCK_APP_UNAVAILABLE };
  let url: string | undefined;
  if (app !== NO_APP && app.source === "web") {
    url = webOrigin(app.origin);
    if (!url || !s.o.allowOrigin(url)) return { block: BLOCK_ORIGIN_NOT_ALLOWED };
  }
  // A desktop app another mission uses: wait for it (a web app never waits: the host gives this mission its own tab)
  const owner: ClaimOwner = { mission_id, name: str(body["mission_name"]) ?? mission_id };
  if (app.source === "desktop") {
    const ended = await waitForApp(s, task, body, owner, app, opening, ctx.signal);
    if (ended) return ended;
  }
  let pane_id = "";
  try {
    if (app !== NO_APP) {
      // ONE pane per app per machine per mission: a later step of the mission reuses the pane an earlier one opened.
      // the pane is chosen once, when the mission first opens the app here (host.open: a free attached tab, else a new one),
      // and kept for the whole mission: no switch to a tab attached later (switch left the steps on two panes). It is given up
      // only when it closed or another live session holds it now (host.hold false: its hold went stale and another session took it).
      const key = appKeyOf(app);
      const known = s.panes.get(mission_id)?.get(key);
      const holder = known ? s.claims.paneOwner(known) : undefined;
      if (known && (!holder || holder.mission_id === mission_id) &&(!s.o.host.isOpen || s.o.host.isOpen(known)) && (!s.o.host.hold || s.o.host.hold({ pane_id: known, mission_id }))) {
        pane_id = known;
      } else {
        const opened = await s.o.host.open({
          agentId: ctx.agent,
          sessionId: arrivalSession.id,
          source: app.source,
          ...(url !== undefined ? { url } : {}),
          ...(app.source === "desktop" ? { command: app.command } : {}),
          mission_id,
          task_id: task.task_id,
        });
        pane_id = opened.pane_id;
        if (opened.window_query || opened.attached) s.hints.set(pane_id, { ...(opened.window_query ? { window_query: opened.window_query } : {}), ...(opened.attached ? { attached: true } : {}) });
        const mine = s.panes.get(mission_id) ?? new Map<string, string>();
        mine.set(key, pane_id);
        s.panes.set(mission_id, mine);
      }
      s.claims.claimPane(pane_id, owner);
      if (app.source === "desktop") s.claims.claimApp(claimKeyOf(app), owner, pane_id);
    }
  } catch (err) {
    if (app.source === "desktop") s.claims.releaseApp(claimKeyOf(app), mission_id);
    s.onError(err);
    return { block: BLOCK_APP_CRASH };
  }
  if (opening.stop) {
    // The owner stopped it: the pane it just took is free again (no step of this task will use it)
    if (pane_id) stopHolds(s, mission_id);
    return stopBeforeRun(s, task);
  }
  const prev = s.byTask.get(task.task_id);
  if (prev) forget(s, prev);
  const hint = pane_id ? s.hints.get(pane_id) : undefined;
  const run: Run = { task, mission_id, app, pane_id, ...(hint?.window_query ? { window_query: hint.window_query } : {}), ...(hint?.attached ? { attached: true } : {}), running: false, steps: 0, steers: [], ...(chatWork && body["watch"] ? { watch: true } : {}), ...(cleanup ? { cleanup: true } : {}), ...(!cleanup && body["cleanup_last"] === true ? { cleanupLast: true } : {}) };
  const mine = s.sessions.get(mission_id) ?? new Map();
  mine.set(`${ctx.agent}\0${arrivalSession.id}`, { agent: ctx.agent, session_id: arrivalSession.id });
  s.sessions.set(mission_id, mine);
  s.bySession.set(ctx.session_id, run);
  s.byTask.set(task.task_id, run);
  // A task.cancel (the mission was stopped or archived) ends the run whatever it waits on, so the machine's task really ends
  ctx.signal?.addEventListener("abort", () => {
    const reason = typeof ctx.signal?.reason === "string" && ctx.signal.reason.trim() ? ctx.signal.reason.trim() : undefined;
    halt(s, run, reason);
  }, { once: true });
  if (pane_id) s.byPane.set(pane_id, run);
  const notes = s.notes.get(task.task_id) ?? [];
  s.notes.delete(task.task_id);
  // Planned steps do not use turnTextFor's text, so words that came before the task ride the first step turn
  if (stepped) for (const n of notes) s.missions.of(mission_id).note(ownerWords(n, "owner"));
  let openPanes: Array<{ pane_id: string; app: string }> = [];
  try {
    openPanes = cleanup ? [] : (s.o.host.openPanes?.({ mission_id, sessions: [...mine.values()] }) ?? []);
  } catch (err) {
    s.onError(err);
  }
  return { text: turnTextFor(run, body, notes, openPanes) };
}

function webOrigin(origin: string): string | undefined {
  try {
    const u = new URL(origin);
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin : undefined;
  } catch {
    return undefined;
  }
}

/** The other mission using this app now; a claim whose pane has closed is dropped. */
function appHolder(s: RunnerState, key: string, mission_id: string): ClaimOwner | undefined {
  const o = s.claims.appOwner(key);
  if (!o || o.mission_id === mission_id) return undefined;
  if (o.pane_id && s.o.host.isOpen && !s.o.host.isOpen(o.pane_id)) {
    s.claims.releaseApp(key, o.mission_id);
    return undefined;
  }
  return o;
}

/**
 * Waits until no other mission uses the app, then claims it in the same tick, so two waiting missions never both
 * get it. One chat line, a look every appRecheckMs; after appAskAfterMs Supervisor stops with a report line, otherwise the owner is
 * asked (Approve = wait as long again, Deny = stop) while the looking goes on. Returns the block when the task ends here.
 */
async function waitForApp(s: RunnerState, task: TaskAssign, body: Body, owner: ClaimOwner, app: Extract<RunnerApp, { source: "desktop" }>, opening: { stop: boolean }, signal?: AbortSignal): Promise<minion.TaskHookResult | undefined> {
  const key = claimKeyOf(app);
  const label = app.name ?? (app.app_id || app.command);
  const { mission_id } = owner;
  const say = progressTo(s, task, mission_id);
  const stopped = (): boolean => opening.stop || signal?.aborted === true || s.ended.has(mission_id);
  const askAfter = s.o.appAskAfterMs ?? APP_ASK_AFTER_MS;
  let since = Date.now();
  let said = false;
  let asked: { answer?: RunDecision } | undefined;
  for (;;) {
    if (stopped()) {
      if (asked) runApprovals.cancelTask(task.task_id, "stopped by owner");
      return stopBeforeRun(s, task);
    }
    const holder = appHolder(s, key, mission_id);
    if (!holder) {
      if (asked && !asked.answer) runApprovals.cancelTask(task.task_id, `${label} is free now`);
      s.claims.claimApp(key, owner);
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
      const mode = modeOf(mission_id, body);
      if (!askWhenUnconfirmed(mode)) {
        const line = `Stopped: ${still}. Run this mission again when that one has ended.`;
        await say(line);
        s.stoppedEarly.set(task.task_id, line);
        return { block: BLOCK_APP_UNAVAILABLE };
      }
      const ask: { answer?: RunDecision } = {};
      asked = ask;
      const node = nodeName(s, task);
      void runApprovals.request({ mission_id, task_id: task.task_id, minion: node, what: clip(`${still}. Approve to keep waiting, or Deny to stop this task.`, 160), kind: "start", ...(mode ? { mode } : {}) }).decision.then((d) => (ask.answer = d));
      await say(`${still}. Approve on ${node} to keep waiting, or Deny to stop.`);
      continue;
    }
    // short naps up to the next look, so a Stop or the owner's answer is taken at once
    const next = Date.now() + (s.o.appRecheckMs ?? APP_RECHECK_MS);
    while (Date.now() < next && !stopped() && !asked?.answer) await new Promise((r) => setTimeout(r, Math.min(200, next - Date.now())));
  }
}

/**
 * The start ask. The task waits here for the owner; the mission's chat is told (task.progress, this mission only)
 * and says where to approve. Operator: once per run; Apprentice: a task with no planned steps.
 */
async function askOwner(s: RunnerState, task: TaskAssign, mission_id: string, body: Body, mode: Mode): Promise<RunDecision> {
  const node = nodeName(s, task);
  const steps = strList(body["steps"]);
  const what = clip(steps.length > 1 ? `${steps.length} steps: ${steps.join("; ")}` : (str(body["instruction"]) ?? str(body["text"]) ?? str(task["title"]) ?? task.task_id), 160);
  const { decision } = runApprovals.request({ mission_id, task_id: task.task_id, minion: node, what, kind: "start", mode });
  const say = progressTo(s, task, mission_id);
  await say(`Waiting for the owner's approval on ${node} (${MODE_RULES[mode].label} mode${askOnceAtStart(mode) ? ", once for this run" : ""}) before starting: ${what}`);
  const d = await decision;
  await say(d === "approve" ? `Owner approved on ${node}; starting.` : `Owner did not approve on ${node}; not started.`);
  return d;
}

/**
 * The task is paused: ONE chat message with the question, then it waits for the owner's Retry / Skip / Stop (steer), or the wait runs
 * out. Supervisor: no waiting question on this machine: the run stops on this step and says so (as if nobody answered).
 */
export async function askPaused(s: RunnerState, run: Run, step: number, question: string, extra?: Record<string, unknown>): Promise<OwnerReply | "timeout"> {
  if (!askWhenUnconfirmed(modeOf(run.mission_id, parseBody(run.task.body)))) {
    await reporterOf(s, run)(clip(`Step ${step}${run.stepTotal ? ` of ${run.stepTotal}` : ""} needs a decision, so the run stops here (Supervisor mode: no question is asked). ${question.split("\n")[0] ?? ""}`, 500), extra);
    return "timeout";
  }
  await reporterOf(s, run)(question, extra);
  const wait = s.o.pauseWaitMs ?? DEFAULT_PAUSE_WAIT_MS;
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

/**
 * Waits for a skill replay, the app's direct way or the pause between steps, or for the owner's Stop (halt calls run.cutWay),
 * whichever comes first. Work cut short goes on in the background; its end (or error) is dropped.
 */
export async function untilStop<T>(s: RunnerState, run: Run, work: Promise<T>): Promise<T | typeof CUT> {
  if (run.stopAsked) {
    work.catch(s.onError);
    return CUT;
  }
  let cut: (() => void) | undefined;
  const stopped = new Promise<typeof CUT>((res) => (cut = () => res(CUT)));
  run.cutWay = cut;
  try {
    const got = await Promise.race([work, stopped]);
    if (got === CUT) work.catch(s.onError);
    return got;
  } finally {
    if (run.cutWay === cut) run.cutWay = undefined;
  }
}

/**
 * The mission ended (done, failed or archived): close the apps it opened on this machine (the panes its tasks opened and the
 * ones its agents opened in its turns) and forget its approval. Owner-opened apps and attached tabs are never in the list.
 * Returns the closed pane ids.
 */
export async function endMission(s: RunnerState, mission_id: string): Promise<string[]> {
  s.ended.add(mission_id);
  for (const k of [...s.uncovered]) if (k.startsWith(`${mission_id}:`)) s.uncovered.delete(k);
  // A step of the ended mission still running here stops (a turn that never came back held the machine's next tasks)
  for (const run of s.byTask.values()) if (run.mission_id === mission_id) halt(s, run);
  cutTalk(s, mission_id); // R205-B: also a talk turn about a task that had already ended
  s.spokenTo.delete(mission_id);
  const sessions = [...(s.sessions.get(mission_id)?.values() ?? [])];
  s.panes.delete(mission_id);
  s.sessions.delete(mission_id);
  s.missions.end(mission_id); // R205-A: no more turns of its session here (the ledger keeps its history)
  release(s, mission_id); // R180: the mission ended: the tabs it held are free
  try {
    return (await s.o.host.closeMission?.({ mission_id, sessions })) ?? [];
  } catch (err) {
    s.onError(err);
    return [];
  }
}

/** Stop a task of this runner now (its mission was stopped or archived): returns false when it is not running here. */
export function stopTask(s: RunnerState, task_id: string, reason?: string): boolean {
  const run = s.byTask.get(task_id);
  if (run) {
    halt(s, run, reason);
    return true;
  }
  // A task still waiting for its run approval or opening its app stops there (no step runs)
  const opening = s.opening.get(task_id);
  if (!opening) return false;
  opening.stop = true;
  runApprovals.cancelTask(task_id, reason);
  return true;
}

/** Ends a run whatever it waits on: the owner's answer to a paused step, a timed watch, the agent's turn; no later step runs. */
export function halt(s: RunnerState, run: Run, reason?: string): void {
  if (run.stopAsked) return;
  run.stopAsked = true;
  stopHolds(s, run.mission_id); // R180 review (3): the mission was stopped here: its tabs are free
  runApprovals.cancelTask(run.task.task_id, reason); // R197: a step waiting for its Apprentice approval ends now (its ask closes as cancelled)
  const talking = cutTalk(s, run.mission_id); // R205-B: the owner's talk turn ends too, and those still waiting are dropped
  // a watch's own stop cancels its reading turn (no agent turn runs between its checks): cancelled once, not twice
  const watching = run.watching;
  try {
    run.asking?.answer("stop");
    watching?.stop();
    run.cutTurn?.(); // R146: a planned step's turn ends now, not when (or if) the cancelled turn comes back
  } catch (err) {
    s.onError(err);
  }
  // A skill replay or direct way in flight ends now too; no agent turn runs then, so no cancelTurn is sent for one
  const replaying = run.cutWay;
  try {
    replaying?.();
  } catch (err) {
    s.onError(err);
  }
  if (!talking && !watching && !replaying && s.cancelTurn && run.running && run.agent && run.session_id) s.cancelTurn(run.agent, run.session_id).catch(s.onError);
}

/** The owner's Stop (or the mission's end): the running talk turn is cancelled and those waiting are dropped. True if one ran. */
export function cutTalk(s: RunnerState, mission_id: string): boolean {
  const session = s.missions.of(mission_id);
  session.dropTalks();
  const run = s.inTalk.get(mission_id);
  if (!run) return false;
  s.inTalk.delete(mission_id);
  try {
    run.cutTurn?.();
  } catch (err) {
    s.onError(err);
  }
  if (s.cancelTurn && run.agent) s.cancelTurn(run.agent, session.id).catch(s.onError);
  return true;
}

/** The owner stopped the mission's work here: its tabs are free (unless another task of it still works here). */
function stopHolds(s: RunnerState, mission_id: string): void {
  if ([...s.byTask.values()].some((r) => r.mission_id === mission_id && !r.stopAsked && !r.turnDone)) return;
  s.stopped.add(mission_id);
  release(s, mission_id);
}

/** Frees the panes the mission held on this machine (host.release); never throws. */
function release(s: RunnerState, mission_id: string): void {
  s.claims.releaseMission(mission_id); // R205-D: a mission waiting for one of its apps can have it
  try {
    s.o.host.release?.({ mission_id });
  } catch (err) {
    s.onError(err);
  }
}

export function forget(s: RunnerState, run: Run): void {
  for (const [k, v] of s.bySession) if (v === run) s.bySession.delete(k);
  if (s.byTask.get(run.task.task_id) === run) s.byTask.delete(run.task.task_id);
  if (s.byPane.get(run.pane_id) === run) s.byPane.delete(run.pane_id);
  remember(s, run);
}

/** Keeps a task that ended here, so the owner's words for it still reach its mission's agent. */
export function remember(s: RunnerState, run: Run): void {
  s.past.delete(run.task.task_id);
  s.past.set(run.task.task_id, run);
  if (s.past.size > PAST_KEPT) s.past.delete(s.past.keys().next().value!);
}
