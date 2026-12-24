// Minion mission runner (specs/009-missions/spec.md design decisions 2, 3, 9 and 10, scenarios 3
// and 4; spec 008 design decisions 1 and 7: apps are driven only through the A10 controller and the pane tools).
// It plugs into the existing A8 TaskRunner without editing it:
//   - hook       (TaskRunner.onTask): a task with mission_id opens the app its record names — `web`: a pane on the
//                origin (refused before launch when the node policy does not allow it); `desktop`: the
//                virtual desktop running the launch command (same viewer). The turn text carries the instruction,
//                the mission objective and interests, and any steer note kept while the task was not running.
//   - agents()   wraps the AgentsPort: a mission turn runs through MissionAgentPort with the pane_* and
//                mission_finding tools; each agent step becomes a task.progress line (<= 200 chars) and steers
//                land after the current tool batch as the `steer` event.
//   - storeResult(): the end of a mission turn stores a summary JSON blob as result_ref.
//   - sender()   wraps the FleetSender: task.* events of mission tasks carry mission_id; task.blocked carries the
//                detail (capability_gap need in plain words).
//   - steer()    the owner's words for a task (O2M `task.steer` {task_id, text, by}, or this machine's page). Design
//                research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.2), in order: (1) coded answers, no agent (Stop,
//                the words for this task's waiting approval card, Retry / Skip / "step N worked" / "go to step N"); (2) a turn of the
//                mission's session runs: the words go into it; (3) otherwise a talk turn in the mission's session, answered in the
//                mission's chat. A step that waits for the owner stays waiting. The next step does not start while a talk turn runs.
//   - stampPaneAction(): pane_action payloads appended for a mission canvas carry mission_id and task_id.
//   - stuck step: a once step not confirmed gets ONE more agent turn, told what was tried, what the page showed and the
//     advice posted since the step began, to do it a different way; only then the owner is asked. A later try that says it did
//     the step, on a page showing its place, goes on "with doubt". Steps that save, send, delete, buy or upload get neither.
//     (Wording and the hard cap after Hermes agent/tool_guardrails.py "choose a different approach", MIT, Nous Research.)
//   - one task per machine: the owner's steps for this machine are ONE task (body.steps, in order; a clean-up step
//                last = body.cleanup_last, run after the steps end). ONE pane per app serves every step (#panes); endMission() closes them.
//   - modes:     ONE gate from the mission's mode (the newest this node learnt, else the mode stamped on the task):
//                Apprentice asks Approve / Change / Skip / Stop on this machine before EVERY planned step (#askStep; a task with no
//                planned steps asks once at its start); Change runs the owner's text, recorded edited_by owner. Operator asks ONCE here
//                at the start of the run; a failed step still asks Retry / Skip / Stop. Supervisor never asks here: a failed step gets
//                its one extra try, then the run stops with a report line (no waiting question). Asks are per run, never cached per
//                mission (cache let run 15's successor run unasked); chat-work tasks pass the same gate; a mode change applies
//                from the next step.
//   - ONE session per mission on this machine
//                (mission:<mission_id>, mission_session.ts; the TaskRunner runs every task of the mission in it). #runSteps sends the brief
//                once per run (objective, mode, the WHOLE step list with done-when, app and pane, fixed rules): it rides the run's first
//                agent step turn, so it costs no model call of its own. Each step turn says "Now do step N of M" with the plan status
//                (done / now / next / skipped / changed, <= 15 lines); runner notes (a step's check, the owner's decision) ride the next
//                turn. One turn at a time per mission session (MissionSession.step).
//   - clean-up:  a task whose body says cleanup (the owner wrote a clean-up step) opens no app and runs no agent turn:
//                it closes every app this mission opened on this machine (AppHost.closeMission) and ends done. Nothing else
//                closes a mission's apps (a task's end does not), so an owner-opened app or attached tab always stays.
//   - the mission claims every pane it opens, and its desktop app, which cannot be split.
//                Another mission needing that app waits: one chat line, a look every 10 s, after 2 min the owner is asked (Apprentice,
//                Operator) or the task stops with a report line (Supervisor). A web app never waits: its second mission opens its own tab
//                . Claims end with the mission, a stop here or its clean-up step.
// Failures (agent crash, app crash, an expired approval, a capability gap) end in task.blocked (the canvas stays open);
// nothing is retried here (the breaker decides).
// N22 split: turn_text.ts (the words to the agent), run_lifecycle.ts (state, opening, halting, ending), step_loop.ts (the planned
// steps), watch_step.ts (a timed watch). MissionRunner wires them to the TaskRunner and answers the owner's words.

import type { minion } from "@trellis/fleet";
import { capText, stepFromSummary } from "./cap_text.ts";
import { actionLine, clip, progressLine, resultJson } from "./progress.ts";
import { OWNER_ANSWERS, replyOf, specsOf, stepNamedIn, workedNotWaitingLine } from "./steps.ts";
import { runApprovals, type RunDecision } from "../trust/run_approvals.ts";
import type { AgentStep, MissionTurnOutcome, Steer, TaskAssign, TaskSteer, TurnIO } from "./types.ts";
import { missionSessions, type MissionSession } from "./mission_session.ts";
import { approvalWordOf, missionWordOf } from "../assist/mission_words.ts";
import { answerByWords } from "../assist/api.ts";
import { runApprovalMessage } from "../assist/approvals.ts";
import { ChatDropped } from "../assist/turn_queue.ts";
import { PaneClaims } from "./pane_claims.ts";
import { afterDrop, appRuleLines, missionResumeStep, missionStepCount, missionToolsFor, missionWallSeconds, NO_APP, paneLine, parseBody, planStatusLines, str, strList, type Run } from "./turn_text.ts";
import { BLOCK_AGENT_CRASH, BLOCK_APP_CRASH, BLOCK_APP_UNAVAILABLE, BLOCK_CAPABILITY_GAP, BLOCK_OWNER_STOPPED, cutTalk, endMission, forget, halt, NOT_RUNNING_NOTE, nowOf, openRun, remember, reporterOf, stopBeforeRun, stopTask, type MissionRunnerOptions, type Opening, type RunnerState } from "./run_lifecycle.ts";
import { runSteps, watchedTurn } from "./step_loop.ts";
import { cardFor, cardResultFields, runCard } from "./card_loop.ts";

export { BLOCK_AGENT_CRASH, BLOCK_APP_CRASH, BLOCK_APP_UNAVAILABLE, BLOCK_CAPABILITY_GAP, BLOCK_ORIGIN_NOT_ALLOWED, BLOCK_OWNER_DENIED, BLOCK_OWNER_STOPPED, BLOCK_STEP_UNCONFIRMED, DEFAULT_PAUSE_WAIT_MS, NOT_RUNNING_NOTE, type MissionRunnerOptions } from "./run_lifecycle.ts";
export { DEFAULT_STEP_HEARTBEAT_MS, DEFAULT_STEP_IDLE_MS, DEFAULT_STEP_PAUSE_MS, STEP_IDLE } from "./step_loop.ts";
export { appKeyOf, appOf, DEFAULT_AGENT_WALL_S, DESKTOP_TOOLS, MISSION_TOOLS, MISSION_WALL_MAX_S, MISSION_WALL_PER_STEP_S, missionResumeStep, missionStepCount, missionWallSeconds, PLAN_STATUS_MAX, planStatusLines, taskNeedsStepApproval, turnTextFor } from "./turn_text.ts";

/** The longest answer text carried in task.result (generous: a full machine answer, not a clip). */
const ANSWER_CAP = 60_000;
/** A whole message that only says stop (never a sentence that merely holds the word). */
const BARE_STOP_RE = /^\s*(stop|stop the mission|stop it|end the mission)\s*[.!]*\s*$/i;
/** The words that skip or change the step an Apprentice ask waits on (approve / deny words are approvalWordOf). */
const SKIP_ASK_RE = /^\s*(?:please\s+)?skip(?:\s+(?:it|this step|this|the step|step\s+(\d+)))?(?:\s+please)?\s*[.!]*\s*$/i;
const CHANGE_ASK_RE = /^\s*(?:please\s+)?change(?:\s+(?:it|this step|this|the step|step\s+(\d+)))?(?:\s+to\b|\s*:)\s*(\S[\s\S]*)$/i;
/** The longest answer line (the minion page's work recorder keeps 600 characters of a line). */
const TALK_LINE_MAX = 600;

/** The plain answer inside a stored result: a mission turn stores a summary JSON ({summary}), a plain task stores the text. */
function answerOf(stored: string): string {
  const t = stored.trim();
  try {
    const j = JSON.parse(t) as { summary?: unknown } | null;
    if (j && typeof j === "object" && typeof j.summary === "string") return j.summary.trim();
  } catch { /* plain text */ }
  return t;
}

/**
 * v1.4.7 nc3: a task that comes again after a drop starts at the step the main machine last heard of. When only the link was gone, this
 * machine worked on and knows better: the later of the two steps counts, so nothing it finished meanwhile runs twice, and the results it
 * still has go along (step_loop.ts runSteps reads them).
 */
function fromOwnStep(task: Readonly<TaskAssign>, before: Run | undefined): Readonly<TaskAssign> {
  const body = parseBody(task.body);
  if (!before || !afterDrop(body)) return task;
  const own = Math.max(before.stepNow ?? 1, (before.stepResults?.at(-1)?.step ?? 0) + 1);
  const from = Math.max(own, Number(body["resume_from_step"]) || 1);
  const results = before.stepResults ?? [];
  return { ...task, body: JSON.stringify({ ...body, ...(from > 1 ? { resume_from_step: from } : {}), ...(results.length > 0 ? { step_results: results } : {}) }) };
}

export class MissionRunner {
  readonly #s: RunnerState;
  /** Which mission each pane belongs to, and which holds each app that cannot be split. */
  readonly claims: PaneClaims;
  #talks = 0;

  constructor(opts: MissionRunnerOptions) {
    const onError = opts.onError ?? (() => {});
    const warmSession = opts.warmSession ?? opts.agent.warmSession;
    this.claims = new PaneClaims();
    const s: RunnerState = {
      o: opts,
      onError,
      claims: this.claims,
      missions: missionSessions({
        steerTurn: (agent, session_id, text, by) => (s.steerTurn ? s.steerTurn(agent, session_id, text, by) : Promise.reject(new Error("no turn.steer on this machine"))),
        cancelTurn: (agent, session_id) => (s.cancelTurn ? s.cancelTurn(agent, session_id) : Promise.resolve()),
        talkTurn: (session, text) => this.#talkTurn(session, text),
        ...(warmSession ? { warmSession: (agent, session_id) => warmSession(agent, session_id) } : {}),
        ...(opts.contextUsage ? { contextUsage: opts.contextUsage } : {}),
        ...(opts.compactions ? { compactions: opts.compactions } : {}),
        onError: (err) => onError(err),
      }),
      bySession: new Map(),
      byTask: new Map(),
      byPane: new Map(),
      uncovered: new Set(),
      notes: new Map(),
      past: new Map(),
      spokenTo: new Map(),
      inTalk: new Map(),
      opening: new Map(),
      stoppedEarly: new Map(),
      answers: new Map(),
      sessions: new Map(),
      panes: new Map(),
      hints: new Map(),
      ended: new Set(),
      stopped: new Set(),
    };
    this.#s = s;
  }

  /** The mission's one session on this machine (mission:<mission_id>). */
  missionSession(mission_id: string): MissionSession {
    return this.#s.missions.of(mission_id);
  }

  /** Registers the hook on a TaskRunner (or the process-wide onTask). Returns the unregister function. */
  install(target: { onTask(h: minion.TaskHook): () => void }): () => void {
    return target.onTask(this.hook);
  }

  /** TaskRunner hook: opens the task's app before the turn and rewrites the turn text. */
  readonly hook: minion.TaskHook = async (assigned, ctx) => {
    const s = this.#s;
    const task = fromOwnStep(assigned, s.byTask.get(assigned.task_id) ?? s.past.get(assigned.task_id));
    const mission_id = str(task.mission_id);
    if (!mission_id) return undefined;
    // What the owner's words reach while the task still waits for its run approval or opens its app, and after, if it gets no run
    const waiting: Run = { task, mission_id, app: NO_APP, pane_id: "", running: false, steps: 0, steers: [], agent: ctx.agent, session_id: ctx.session_id };
    // A bare Stop the owner sent before this task reached the machine (kept as a note) stops it here
    if ((s.notes.get(task.task_id) ?? []).some((n) => BARE_STOP_RE.test(n))) {
      s.notes.delete(task.task_id);
      remember(s, waiting);
      return stopBeforeRun(s, task);
    }
    const opening: Opening = { stop: false, run: waiting };
    s.opening.set(task.task_id, opening);
    try {
      return await openRun(s, task, ctx, mission_id, opening);
    } finally {
      if (s.opening.get(task.task_id) === opening) s.opening.delete(task.task_id);
      // a task that never got a run (denied, its app did not open, stopped early) is still the mission's: the owner can ask its agent
      if (!s.byTask.has(task.task_id)) remember(s, waiting);
    }
  };

  /**
   * Kept for its callers (aux-node missions.ts onMissionMode): no approval is cached, and the runner reads the mode before every
   * step (run_lifecycle.ts modeOf), so a mode change needs nothing here.
   */
  modeChanged(_mission_id: string, _mode: string): void {}

  /** The mission ended (done, failed or archived): closes the apps it opened on this machine; the closed pane ids. */
  endMission(mission_id: string): Promise<string[]> {
    return endMission(this.#s, mission_id);
  }

  /** Stop a task of this runner now (its mission was stopped or archived): returns false when it is not running here. */
  stopTask(task_id: string, reason?: string): boolean {
    return stopTask(this.#s, task_id, reason);
  }

  /** Wraps the agents port: mission turns go through the MissionAgentPort, others pass through. */
  agents(inner: minion.AgentsPort): minion.AgentsPort {
    const s = this.#s;
    if (inner.steerTurn) s.steerTurn = (agent, session_id, text, by) => inner.steerTurn!(agent, session_id, text, by);
    s.cancelTurn = (agent, session_id) => inner.cancelTurn(agent, session_id);
    return {
      listAgents: () => inner.listAgents(),
      cancelTurn: (agent, session_id) => inner.cancelTurn(agent, session_id),
      ...(inner.steerTurn ? { steerTurn: (agent: string, session_id: string, text: string, by: string) => inner.steerTurn!(agent, session_id, text, by) } : {}),
      runTurn: (req) => {
        const run = s.bySession.get(req.session_id);
        // a run's turn came back: the mission keeps its tabs (its next task works in the same pane); only its end or a stop frees them
        return run ? this.#runMission(run, req).finally(() => (run.turnDone = true)) : inner.runTurn(req);
      },
    };
  }

  /** Wraps storeResult: a mission turn's final text (the summary JSON) is stored as a blob. */
  storeResult(inner?: (task: Readonly<TaskAssign>, text: string) => Promise<string>) {
    return async (task: Readonly<TaskAssign>, text: string): Promise<string> => {
      this.#s.answers.set(task.task_id, answerOf(text).slice(0, ANSWER_CAP));
      if (this.#s.byTask.has(task.task_id)) return this.#s.o.storeBlob(text);
      return inner ? inner(task, text) : this.#s.o.storeBlob(text);
    };
  }

  /** Wraps the fleet sender: mission_id on task.* of mission tasks, detail on task.blocked; ends the run. */
  sender(inner: minion.FleetSender): minion.FleetSender {
    const s = this.#s;
    return {
      send: async (kind, payload) => {
        const task_id = payload["task_id"];
        const run = typeof task_id === "string" ? s.byTask.get(task_id) : undefined;
        // The result blob lives only in THIS machine's core (the overlord's core cannot read it), so the full answer
        // text rides in the task.result payload itself; the overlord chat shows it from there.
        const answer = typeof task_id === "string" ? s.answers.get(task_id) : undefined;
        if (typeof task_id === "string" && (kind === "task.result" || kind === "task.blocked")) s.answers.delete(task_id);
        const early = typeof task_id === "string" && kind === "task.blocked" ? s.stoppedEarly.get(task_id) : undefined;
        if (early && typeof task_id === "string") s.stoppedEarly.delete(task_id);
        if (!run && early && (payload["block_reason"] === BLOCK_OWNER_STOPPED || payload["block_reason"] === BLOCK_APP_UNAVAILABLE) && payload["detail"] === undefined) return inner.send(kind, { ...payload, detail: early });
        if (!run) return inner.send(kind, kind === "task.result" && answer && payload["text"] === undefined ? { ...payload, text: answer } : payload);
        const p: Record<string, unknown> = { ...payload, mission_id: run.mission_id };
        // A mission task's result is judged with the mission (goal judgement + owner confirm, scenario 7), not
        // reviewed one by one: it ends done (Done column) unless the turn named another outcome.
        // a watch job's first look is only progress; the mission stays running until the watch ends (missions.ts endWatchTask).
        if (kind === "task.result" && run.watch) {
          const text = typeof p["text"] === "string" ? p["text"] : "First look done; watching.";
          forget(s, run);
          return inner.send("task.progress", { task_id: p["task_id"], ...(p["run_id"] !== undefined ? { run_id: p["run_id"] } : {}), mission_id: run.mission_id, text: clip(`First look done; watching. ${text}`, 200) });
        }
        if (kind === "task.result") Object.assign(p, cardResultFields(run)); // a mission card ends in review, with its report
        if (kind === "task.result" && p["outcome"] === undefined) p["outcome"] = "done";
        if (kind === "task.result" && answer && p["text"] === undefined) p["text"] = answer;
        if (kind === "task.blocked" && run.detail) p["detail"] = run.detail;
        if (kind === "task.blocked" && run.capStep) Object.assign(p, run.capStep); // R87: step and steps as numbers beside the plain line
        if ((kind === "task.result" || kind === "task.blocked") && run.stepResults && run.stepResults.length > 0) p["step_results"] = run.stepResults;
        // A task's end closes nothing: the apps stay open until the owner's clean-up step (or the owner) closes them.
        // a task's end does not free the mission's tabs: the mission holds its pane until it ends or is stopped (its next task works there)
        if (kind === "task.blocked" || kind === "task.result") forget(s, run);
        const sent = await inner.send(kind, p);
        // After the send: the needs_change block must land after the minion's own capability_gap block.
        if (kind === "task.blocked" && payload["block_reason"] === BLOCK_CAPABILITY_GAP && s.o.onGap) {
          const minion = s.o.node ?? str(run.task["minion"]);
          try {
            await s.o.onGap({ task_id: run.task.task_id, mission_id: run.mission_id, need: run.detail ?? "", ...(str(run.task.run_id) ? { run_id: str(run.task.run_id)! } : {}), ...(minion ? { minion } : {}) });
          } catch (err) {
            s.onError(err);
          }
        }
        return sent;
      },
    };
  }

  /**
   * The owner's words for a task. Coded answers first (no agent); else into the mission session's running turn; else a talk turn
   * of the mission's session, answered in the mission's chat. "kept": this machine has not received that task yet.
   */
  async steer(payload: TaskSteer): Promise<"steered" | "kept"> {
    const s = this.#s;
    const run = s.byTask.get(payload.task_id);
    // Words posted to the task are advice for a stuck step's next try (a bare Retry / Skip / Stop says nothing)
    if (run && (!replyOf(payload.text) || payload.text.trim().split(/\s+/).length > 3)) (run.heard ??= []).push({ at: Date.now(), text: payload.text });
    const opening = run ? undefined : s.opening.get(payload.task_id);
    const bareStop = BARE_STOP_RE.test(payload.text);
    if (opening && bareStop) {
      // The task is still waiting for its run approval or opening its app: it stops there, no step runs
      opening.stop = true;
      runApprovals.cancelTask(payload.task_id, "stopped by owner");
      return "steered";
    }
    if (run && bareStop) {
      // The owner's bare Stop ends the run at ANY step, as archive does (stopTask): the question it waits on, its watch or the
      // agent's turn ends and no later step runs. Before, only a doubted step, a watch or a paused question heard it; mid-step it went
      // to the agent as a note (effibit01 Changi run: Stop during step 3's extra try, then steps 4, 5 and 6 still ran).
      halt(s, run, "stopped by owner");
      return "steered";
    }
    const target = run ?? opening?.run ?? s.past.get(payload.task_id);
    if (!target) return this.#keepNote(payload);
    const report = reporterOf(s, target);
    if (bareStop) {
      // the task had ended: Stop ends a talk turn about it
      if (!cutTalk(s, target.mission_id)) await report("Nothing is running for this mission here, so there is nothing to stop.");
      return "steered";
    }
    const by = payload.by || "owner";
    if (await this.#answerCard(target, payload.text, by)) return "steered";
    if (run?.asking) {
      // The task is paused on an unconfirmed step: the owner's reply is the answer (Retry / Skip / Stop), not words for an agent
      const reply = replyOf(payload.text);
      const named = stepNamedIn(payload.text);
      if (reply === "worked" && named !== undefined && named !== run.asking.step) {
        // "step 3 worked" while step 4 waits: only the waiting step can be confirmed; one the owner skipped stays not done
        const skipped = (run.stepResults ?? []).some((r) => r.step === named && r.skipped);
        await report(workedNotWaitingLine({ named, waiting: run.asking.step, ...(run.stepTotal ? { steps: run.stepTotal } : {}), skipped }));
        return "steered";
      }
      if (reply === "goto" && (named === undefined || named < 1 || (run.stepTotal !== undefined && named > run.stepTotal))) {
        await report(`There is no step ${named ?? ""} in this run${run.stepTotal ? ` (it has ${run.stepTotal} steps)` : ""}. ${OWNER_ANSWERS} To move, say "go to step <number>".`);
        return "steered";
      }
      if (reply) {
        run.asking.answer(reply, named);
        return "steered";
      }
      // any other words go to the agent below; the step stays paused
    }
    if (run?.watching && replyOf(payload.text) === "stop") {
      // The owner's Stop ends the watch; other words go to the agent below and the watch goes on
      run.watching.stop();
      return "steered";
    }
    if (s.ended.has(target.mission_id)) {
      await report("This mission has ended on this machine, so there is no agent to answer.");
      return "steered";
    }
    const session = s.missions.of(target.mission_id);
    // between a watch's checks its agent reads the page quietly: the owner's words get a turn of their own after that reading
    if (session.busy() && (!run?.watching || s.inTalk.has(target.mission_id))) {
      // Straight to the running turn: the agent ledgers kind steer on receipt and adds it before its next model call
      // (a turn waiting on a long model call would otherwise not see it until the next tool batch).
      const agent = run?.agent ?? session.agent;
      if (s.steerTurn && agent) {
        try {
          await s.steerTurn(agent, session.id, payload.text, by);
          return "steered";
        } catch (err) {
          s.onError(err);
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
    const kept = this.#s.notes.get(payload.task_id) ?? [];
    kept.push(payload.text);
    this.#s.notes.set(payload.task_id, kept);
    try {
      await this.#s.o.sender.send("task.progress", { task_id: payload.task_id, text: NOT_RUNNING_NOTE });
    } catch (err) {
      this.#s.onError(err);
    }
    return "kept";
  }

  /**
   * Words that answer the approval card this task waits on (only its own), in code. Approve / deny words are the shared approval words, as
   * on the buttons; a step ask also takes Skip, "change to <new step>" and Stop. False: the words are no answer to a card.
   */
  async #answerCard(run: Run, text: string, by: string): Promise<boolean> {
    const waiting = runApprovals.pending(run.mission_id).filter((a) => a.task_id === run.task.task_id);
    if (waiting.length === 0) return false;
    const report = reporterOf(this.#s, run);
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
      const live = this.#s.byTask.get(run.task.task_id);
      if (!live) return false;
      halt(this.#s, live, "stopped by owner");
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

  /** A talk turn in the mission's session, after the turn that runs now. Not awaited: the answer comes as a line in the mission's chat. */
  #talk(run: Run, text: string, by: string): void {
    const session = this.#s.missions.of(run.mission_id);
    session.agent ??= run.agent;
    this.#s.spokenTo.set(run.mission_id, run);
    session.talk(text, by).catch(async (err) => {
      if (err instanceof ChatDropped) return;
      this.#s.onError(err);
      await reporterOf(this.#s, run)(clip(`I could not answer that: ${err instanceof Error ? err.message : String(err)}`, TALK_LINE_MAX));
    });
  }

  /**
   * The owner's turn itself (MissionSession.talk): the mission's pane and tools, the plan as it stands, the owner's words. The
   * answer is said in the mission's chat before the session is free again, so it comes before the next step's lines.
   */
  async #talkTurn(session: MissionSession, said: string): Promise<MissionTurnOutcome> {
    const s = this.#s;
    const nothing: MissionTurnOutcome = { stop_reason: "cancelled", text: "" };
    const mission_id = session.mission_id;
    const run = [...s.byTask.values()].find((r) => r.mission_id === mission_id && !r.cleanup && !r.stopAsked) ?? s.spokenTo.get(mission_id);
    const agent = run?.agent ?? session.agent;
    if (!run || !agent || s.ended.has(mission_id)) return nothing;
    run.agent = agent;
    run.session_id = session.id;
    const report = reporterOf(s, run);
    const wall_s = missionWallSeconds(1, s.o.agentWallS);
    const turn = {
      agent,
      session_id: session.id,
      turn_id: `${run.task.task_id}-owner-${++this.#talks}`,
      trigger: "owner",
      ...(run.model ? { model: run.model } : {}),
      ...(wall_s !== undefined ? { wall_s } : {}),
      text: this.#talkText(run, said),
      tools: missionToolsFor(run),
      pane_id: run.pane_id || ([...(s.panes.get(mission_id)?.values() ?? [])][0] ?? ""),
      mission_id,
      task_id: run.task.task_id,
    };
    const io: TurnIO = {
      step: async (st) => {
        if (st.action) await report(actionLine("Done at your request", st));
        return run.steers.splice(0);
      },
    };
    s.inTalk.set(mission_id, run);
    let out: MissionTurnOutcome;
    try {
      out = await watchedTurn(s, run, turn, io, "Your message");
    } catch (err) {
      s.onError(err);
      out = { stop_reason: "error", detail: err instanceof Error ? err.message : String(err) };
    } finally {
      if (s.inTalk.get(mission_id) === run) s.inTalk.delete(mission_id);
    }
    if (out.stop_reason === "cancelled") return nothing;
    const answer = out.capability_gap
      ? `I cannot do that here: ${out.capability_gap}`
      : out.stop_reason === "end" ? (out.text ?? "") : `I could not answer that: ${out.detail ?? out.stop_reason}`;
    await report(this.#talkReply(run, answer));
    return { stop_reason: out.stop_reason, text: answer };
  }

  /** Whether the task's run is still on this machine (running, or still opening). */
  #live(run: Run): boolean {
    return this.#s.byTask.has(run.task.task_id) || this.#s.opening.has(run.task.task_id);
  }

  /** What the talk turn is told: how to answer, the pane, the plan with the steps still to do, what waits, then the owner's words. */
  #talkText(run: Run, said: string): string {
    const body = parseBody(run.task.body);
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
    if (!this.#live(run)) lines.push("That run has ended; no step is running.");
    else if (run.asking) lines.push(`Step ${run.asking.step} is paused: it could not be confirmed and waits for the owner's Retry, Skip or Stop.`);
    else if (ask) lines.push(`${ask.kind === "step" ? `Step ${ask.step} has` : "The steps have"} not run yet: the owner has not approved. Do not do it yourself.`);
    else if (run.watching) lines.push("A watch step is running now; the runner does its checks.");
    lines.push(said);
    return lines.join("\n");
  }

  /** The agent's answer as the mission chat's line, with what still waits for the owner. */
  #talkReply(run: Run, answer: string): string {
    let say = answer.replace(/```[a-z]*\n?/gi, "").trim() || "I have nothing to add.";
    if (/^step\b/i.test(say)) say = `Answer: ${say}`; // a line that starts "Step N" is read as the runner's own step line
    let waits = "";
    if (this.#live(run)) {
      const ask = runApprovals.pending(run.mission_id).find((a) => a.task_id === run.task.task_id);
      // OWNER_ANSWERS closes the line: the main machine reads the last line to know a step still waits (findings/consume.ts isOwnerQuestion)
      if (run.asking) waits = `Step ${run.asking.step} still waits for your answer. ${OWNER_ANSWERS}`;
      else if (ask?.kind === "step") waits = `Step ${ask.step} of ${ask.steps} still waits for your approval: Approve, Change, Skip or Stop.`;
      else if (ask) waits = "The run still waits for your approval: Approve or Deny.";
    }
    const tail = waits ? `\n\n${waits}` : "";
    return `${clip(say, TALK_LINE_MAX - tail.length)}${tail}`;
  }

  /** Adds mission_id/task_id to a pane_action payload of a mission canvas (decision 9). */
  stampPaneAction(payload: Record<string, unknown>): Record<string, unknown> {
    const pane_id = payload["pane_id"];
    const run = typeof pane_id === "string" ? this.#s.byPane.get(pane_id) : undefined;
    return run ? { ...payload, mission_id: run.mission_id, task_id: run.task.task_id } : payload;
  }

  /**
   * The agent's latest RUNNING run (else its latest run) of a mission not ended, never the first one kept: an older mission's run that
   * never ended (its turn did not come back) scoped the agent to that mission, so the owner's attached tab of the new mission was hidden
   * from it and the agent worked in its own hidden pane instead.
   */
  #runOfAgent(agent: string): Run | undefined {
    let found: Run | undefined;
    for (const run of this.#s.byTask.values()) {
      if (run.agent !== agent || this.#s.ended.has(run.mission_id)) continue;
      if (run.running || !found?.running) found = run;
    }
    return found;
  }

  /**
   * The node saw `agent` act on `pane_id` (pane_act / pane_snapshot / pane_open, whoever opened the pane). The agent's running run
   * remembers it (its next chat lines name it as acting_pane); answers that run's mission, or undefined when the agent runs for none.
   */
  notePaneUse(agent: string, pane_id: string): string | undefined {
    const found = this.#runOfAgent(agent);
    if (found && pane_id) found.acting = pane_id;
    return found?.mission_id;
  }

  /** The mission a running task of this agent belongs to (undefined when the agent runs for none): scopes attached browser tabs. */
  missionOfAgent(agent: string): string | undefined {
    return this.#runOfAgent(agent)?.mission_id;
  }

  /**
   * Whether the mission's session is live here. It is the mission, not a turn: true from its first task here until it
   * ends (endMission: done, failed, stopped, archived) or the owner stops it here, also between two of its tasks, so the 10-minute stale
   * time never frees a live mission's tab. False once ended or stopped; undefined for a mission this machine does not know.
   */
  missionLive(mission_id: string): boolean | undefined {
    const s = this.#s;
    if (s.ended.has(mission_id)) return false;
    if ([...s.byTask.values()].some((r) => r.mission_id === mission_id && !r.stopAsked)) return true;
    if (s.stopped.has(mission_id)) return false;
    return s.sessions.has(mission_id) || s.panes.has(mission_id) ? true : undefined;
  }

  /** The mission this node's latest running task belongs to (a minion has no Operation page: it is the mission the overlord has running here). */
  currentMission(): { id: string; name: string } | undefined {
    let found: Run | undefined;
    for (const run of this.#s.byTask.values()) if (run.running && !this.#s.ended.has(run.mission_id)) found = run;
    return found ? { id: found.mission_id, name: str(parseBody(found.task.body)["mission_name"]) ?? found.mission_id } : undefined;
  }

  /** Wraps an event appender so pane_action events under a mission run carry its ids. */
  wrapAppend<R>(append: (kind: string, payload: Record<string, unknown>) => R) {
    return (kind: string, payload: Record<string, unknown>): R =>
      append(kind, kind === "pane_action" ? this.stampPaneAction(payload) : payload);
  }

  async #runMission(run: Run, req: minion.TurnRequest): Promise<minion.TurnOutcome> {
    const s = this.#s;
    run.running = true;
    run.agent = req.agent;
    if (req.model) run.model = req.model;
    const session = s.missions.of(run.mission_id);
    session.agent = req.agent; // R205-A: the mission's agent on this machine
    run.session_id = session.id;
    if (run.stopAsked) {
      run.running = false;
      return { stop_reason: "cancelled" }; // R127: cancelled before its turn began
    }
    const body = parseBody(run.task.body);
    if (!run.cleanup && s.o.onStepStart) {
      try {
        await s.o.onStepStart({ id: run.mission_id, name: str(body["mission_name"]) ?? run.mission_id });
      } catch (err) {
        s.onError(err);
      }
    }
    // The step starts on its pane: the mission's canvas shows it (the owner may pick another until the agent moves to a different pane)
    if (!run.cleanup && run.pane_id) {
      run.acting = run.pane_id;
      try {
        s.o.onPaneUse?.({ mission_id: run.mission_id, pane_id: run.pane_id });
      } catch (err) {
        s.onError(err);
      }
    }
    if (run.cleanup) {
      try {
        return await this.#cleanup(run);
      } finally {
        run.running = false;
      }
    }
    const report = reporterOf(s, run);
    const io = {
      step: async (st: AgentStep): Promise<Steer[]> => {
        run.steps++;
        const said = stepFromSummary(st.summary);
        // Highest N seen (an old plan's turn numbers its own steps; a planned run's step is the runner's own)
        if (run.stepTotal === undefined && said !== undefined && said > (run.stepNow ?? 0)) run.stepNow = said;
        // In a planned step each action the agent takes and its outcome is a chat line ("Step 3 of 7 · clicked ... -> ok: ...");
        // a turn of an old plan (no planned steps) says them as "Action n" when its agent port names the action, else the trace as before
        const planned = run.stepTotal !== undefined && run.stepNow !== undefined && !run.watching;
        await report(planned ? actionLine(`Step ${run.stepNow} of ${run.stepTotal}`, st) : st.action ? actionLine(`Action ${run.steps}`, st) : progressLine(st, run.steps));
        return run.steers.splice(0);
      },
    };
    let out;
    const startedAt = Date.now();
    // The turn's time limit grows with the owner's step count (a flat 10 minutes stopped a 5-step task on step 2).
    const wall_s = missionWallSeconds(missionStepCount(body), s.o.agentWallS);
    // A plan's once steps run one by one (skill, direct way, agent on the page), each confirmed against its done-when
    const card = cardFor(run, body);
    const specs = s.o.steps && run.pane_id && !run.watch && !card ? specsOf(body) : [];
    try {
      out = card
        ? await runCard(s, run, req, body, card)
        : specs.length > 0
          ? await runSteps(s, run, req, io, specs)
          : await session.step(() =>
              s.o.agent.runTurn({ ...req, session_id: session.id, ...(wall_s !== undefined ? { wall_s } : {}), tools: missionToolsFor(run), pane_id: run.pane_id, mission_id: run.mission_id, task_id: run.task.task_id }, io),
            );
    } catch (err) {
      s.onError(err);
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
        // The owner's clean-up was the last step of this task: it runs now, after the work above ended well.
        let note: string;
        try {
          const closed = await this.#closeApps(run);
          note = closed.length === 0 ? "Clean-up: nothing to close here." : `Clean-up: closed ${closed.length} app${closed.length === 1 ? "" : "s"} this mission opened.`;
        } catch (err) {
          s.onError(err);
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
    // A cap or an error ends with one plain line (which step, why) instead of just the reason word.
    // a planned step's cap says how long THAT step ran (the run said "after 50 minutes", the whole task's limit, 10 minutes)
    const minutes = specs.length > 0 && run.stepSince !== undefined ? (nowOf(s) - run.stepSince) / 60_000 : wall_s !== undefined ? wall_s / 60 : (Date.now() - startedAt) / 60_000;
    const line = this.#capLine(run, reason, out.detail, minutes);
    if (line) run.detail = line;
    else if (out.detail) run.detail = clip(out.detail, 500);
    return { stop_reason: reason };
  }

  /** The plain line for a task that stopped on a cap or an error, on the step the agent named last; sets run.capStep. */
  #capLine(run: Run, reason: string, detail: string | undefined, minutes: number): string | undefined {
    const body = parseBody(run.task.body);
    const all = strList(body["steps"]);
    const list = body["cleanup_last"] === true ? all.slice(0, -1) : all;
    const steps = Math.max(1, list.length);
    const step = Math.min(steps, Math.max(1, run.stepNow ?? missionResumeStep(body)));
    const stepText = list[step - 1] ?? str(body["instruction"]) ?? str(body["text"]);
    const line = capText({ reason, step, steps, ...(stepText ? { stepText } : {}), minutes, ...(detail ? { detail } : {}) });
    if (line) run.capStep = { step, steps };
    return line;
  }

  /** Waits for the mission's other tasks here to end, then closes what this mission opened here (the panes of its tasks and of its agents' turns). Throws when closing fails. */
  async #closeApps(run: Run): Promise<string[]> {
    const s = this.#s;
    const until = Date.now() + (s.o.cleanupWaitMs ?? 600_000);
    const busy = (): boolean => [...s.byTask.values()].some((r) => r !== run && r.mission_id === run.mission_id && !r.cleanup && r.running);
    while (busy() && Date.now() < until) await new Promise((r) => setTimeout(r, 100));
    const sessions = [...(s.sessions.get(run.mission_id)?.values() ?? [])];
    const closed = (await s.o.host.closeMission?.({ mission_id: run.mission_id, sessions })) ?? [];
    s.sessions.delete(run.mission_id);
    s.panes.delete(run.mission_id);
    s.claims.releaseMission(run.mission_id); // R205-D: its apps are closed
    return closed;
  }

  /** The clean-up step. Waits for the mission's other tasks here to end, then closes what this mission opened here. */
  async #cleanup(run: Run): Promise<minion.TurnOutcome> {
    let closed: string[] = [];
    try {
      closed = await this.#closeApps(run);
    } catch (err) {
      this.#s.onError(err);
      run.detail = clip(err instanceof Error ? err.message : String(err), 500);
      return { stop_reason: BLOCK_APP_CRASH };
    }
    const summary = closed.length === 0 ? "Nothing to close here: this mission opened no apps on this machine." : `Closed ${closed.length} app${closed.length === 1 ? "" : "s"} this mission opened.`;
    await reporterOf(this.#s, run)(summary);
    run.steps++;
    return { stop_reason: "end", text: resultJson({ mission_id: run.mission_id, task_id: run.task.task_id, app_id: "", pane_id: "", steps: run.steps, summary, closed }) };
  }
}

export function createMissionRunner(opts: MissionRunnerOptions): MissionRunner {
  return new MissionRunner(opts);
}
