// What the overlord judges and tells the owner about a mission: why it is blocked (a step's question, a cap, an approval, an offline
// machine), the goal judgement, stopping it on every machine, the step results and the one end report, and the alert rows.
// Specs: specs/009-missions/spec.md decisions 1, 8 (alerts) and 10 (failures end visible), scenario 7 (goal judgement); E18-S02
// (heartbeats, degraded); docs/spec/05-design.md 3.5. Split out of startOverlord in v1.2.0 N17 (same behaviour).

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import { BLOCK_CANCELLED } from "../../fleet/src/minion/index.ts";
import { MissionWebError, type BlockedTask, type MissionBlock, type MissionReport, type MissionState, type NotificationRow, type NotificationsPort, type StepResult } from "../../mission/src/index.ts";
import { Alerts, memoryNotifications } from "../../mission/src/chat/alerts.ts";
import type { MissionChat } from "../../mission/src/chat/api.ts";
import { GoalJudge, JUDGE_EVENT_KINDS, cardProof, judgeMission, stepProof, type WorkProof } from "../../mission/src/judge/index.ts";
import { buildMissionReport, openSteps, unjudgedVerdict } from "../../mission/src/kanban/report.ts";
import { acceptCard, cardOfBody, reportOf } from "../../mission/src/card/accept.ts";
import type { CardReport } from "../../mission/src/card/types.ts";
import { asRecord } from "../../mission/src/util/coerce.ts";
import { clip } from "../../mission/src/util/text.ts";
import type { KanbanProjection } from "../../mission/src/kanban/project.ts";
import { stepTryFrom } from "../../mission/src/learn/plan_journal.ts";
import { APPROVAL_REFUSAL, blockOf, isStoppedReason, stopReason } from "../../mission/src/plan/resume.ts";
import { byTime, isOwnerQuestion } from "../../mission/src/findings/consume.ts";
import type { FindingsConsumer } from "../../mission/src/findings/index.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { REASON_OFFLINE, degraded } from "../../mission/src/degraded.ts";
import { endedMissionOf } from "./wire_trust_overlord.ts";
import { emitPaneUse, paneUseOfProgress } from "./pane_canvas.ts";
import { writeLogLine } from "./node.ts";
import { reportMissionOf, type LocalMissionRunner, type MissionLedgerEvent } from "./missions.ts";
import { webErr } from "./overlord_web.ts";
import type { OverlordBase, OverlordPlan } from "./overlord_plan.ts";

/** The one line the owner reads after a Stop ended a mission. */
export const STOPPED_SAID = "I stopped the mission on every machine. Your attached tabs and the apps you opened are still open. The end report says what was done.";

/** The owner's login in a stop or continue line ("the owner" when none). */
export function loginOf(actor: string): string {
  return actor.replace(/^human:/, "") || "the owner";
}

/** The result an ended step's `step_try` stands for (an older minion sends its results only at the task's end); none for a step that goes on. */
function resultOfTry(p: Record<string, unknown>): StepResult[] {
  const t = stepTryFrom(p, { app: "-", mission_id: "-", nowIso: "" });
  if (!t || (t.outcome !== "confirmed" && t.outcome !== "doubt" && t.outcome !== "skipped")) return [];
  return [{
    step: t.step,
    instruction: t.instruction,
    way: t.used,
    tried: t.tried as StepResult["tried"],
    confirmed: t.outcome !== "skipped",
    evidence: t.evidence,
    ...(t.outcome === "doubt" ? { doubt: true } : {}),
    ...(t.outcome === "skipped" ? { skipped: true } : {}),
  }];
}

export type OverlordJudge = ReturnType<typeof createOverlordJudge>;

export function createOverlordJudge(
  b: OverlordBase,
  d: {
    plan: OverlordPlan;
    projection: KanbanProjection;
    /** This machine's own mission runner (its steps are cancelled here), or null. */
    local: LocalMissionRunner | null;
    rollout: { onMinionReport(node: string): void };
    /** A mission's board events read back from the ledger (a mission that left memory). */
    scanKanban: (mission_id: string) => Promise<MissionLedgerEvent[]>;
    /** The mission chat (built after this part; read only when a report is posted). */
    chat: () => MissionChat;
    /** The trust wiring's end push (bound after this part is built). */
    missionEnded: (mission_id: string) => Promise<unknown>;
  },
) {
  const { ctx, port, onError, missions, tasks, taskStore, consumer } = b;
  const { plan, projection } = d;

  // ---- alert rows ----
  // E29 notifications, decision 8: kept in memory for reads, written as a `notification` ledger event on the overlord (replayed into
  // memory on restart), and an open row holds its task's card in Needs you.
  const memRows = memoryNotifications();
  const eventTask = new Map<string, string>(); // event_id -> task_id of chat events, to place an alert row's card
  const notifications: NotificationsPort = {
    get: memRows.get,
    put: async (row) => {
      await memRows.put(row);
      await b.append([{ kind: "notification" as LedgerAppendEventInput["kind"], payload: row, sensitivity: "internal" }]);
      const task_id = eventTask.get(row.event_id);
      if (task_id) projection.setOpenAction(task_id, `alert:${row.id}`, row.state === "open" ? `ev:${row.event_id}` : null);
    },
  };
  const alerts = new Alerts({
    notifications,
    interests: (mission_id) => {
      try {
        return missions.get({ mission_id }).mission.interests ?? [];
      } catch {
        return [];
      }
    },
  });

  // ---- the goal judgement ----
  const judge = new GoalJudge({ missions, append: b.append });
  const runJudge = (mission_id: string): void => {
    const runTurn = ctx.runTurn;
    if (!runTurn) return;
    judgeMission({ missions, findings: (id) => consumer.findings(id), proof: workProof, runTurn, append: b.append, notifications, onEvent: (ev) => void judge.book.apply(ev) }, mission_id).catch(onError);
  };
  // A mission left in judging with every goal met (or no goals) ends done. Runs once, after the first read of the
  // ledger has filled the judgement book; later judgements end themselves in judgeMission.
  let stuckSwept = false;
  const sweepStuckJudging = async (): Promise<void> => {
    if (stuckSwept) return;
    stuckSwept = true;
    for (const m of missions.list({}).missions) {
      if (m.state === "judging") await judge.finishByItself(m.mission_id).catch(onError);
    }
  };

  // ---- why a mission is blocked ----
  // What each task_blocked event said (the plain line, the step), for the mission view's `block`; refilled from the ledger on a restart.
  const blockInfo = new Map<string, { reason: string; detail?: string; step?: number; steps?: number; node?: string }>();
  const stepProgress = new Map<string, { step: number; steps: number; node?: string }>();
  // A Continue starts a new task that takes over from the blocked/stopped one (body.resume_of); the old one no longer holds the mission blocked.
  const markTakenOver = (task_id: string, mission_id?: string): void => {
    b.missionStore.stmt("UPDATE mission_task_states SET final = 1 WHERE task_id = ? AND state = 'blocked'").run(task_id);
    if (mission_id) {
      b.missionStore.stmt("UPDATE mission_task_states SET final = 1, block_reason = 'superseded' WHERE mission_id = ? AND state = 'blocked' AND block_reason = 'cancelled'").run(mission_id);
    }
  };
  /** The node a blocked task ran on: the machine that claimed it, else the one it was assigned to. */
  const nodeOfTask = (task_id: string): string => {
    const t = taskStore.get(task_id);
    const claimed = taskStore.runs(task_id).at(-1)?.claimed_by;
    return claimed || (t?.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : "") || blockInfo.get(task_id)?.node || stepProgress.get(task_id)?.node || "";
  };
  /** The step and total steps last seen for a task (from task_blocked, task_progress, or taskStore). */
  const stepOfTask = (task_id: string): { step?: number; steps?: number } => {
    const info = blockInfo.get(task_id);
    const prog = stepProgress.get(task_id);
    let step = info?.step ?? prog?.step;
    let steps = info?.steps ?? prog?.steps;
    const t = taskStore.get(task_id);
    if ((step === undefined || steps === undefined) && t?.last_progress) {
      const m = /\bstep (\d+) of (\d+)\b/i.exec(t.last_progress);
      if (m) {
        step ??= Number(m[1]);
        steps ??= Number(m[2]);
      }
    }
    if (steps === undefined && t?.body) {
      try {
        const list = (JSON.parse(t.body) as { steps?: unknown }).steps;
        if (Array.isArray(list) && list.length > 0) steps = list.length;
      } catch {
        /* non-JSON body */
      }
    }
    return { ...(step !== undefined ? { step } : {}), ...(steps !== undefined ? { steps } : {}) };
  };
  /** A task of the mission waits for an owner approval: a run approval, or a machine's "Waiting for the owner's approval" progress line. */
  const approvalOf = (mission_id: string): { task_id: string; node: string } | undefined => {
    // Only the current run's approval; an older run's can never be the one the owner answers
    const run = runApprovals.pending(mission_id).find((r) => plan.ofCurrentRun(mission_id, r.task_id));
    if (run) return { task_id: run.task_id, node: run.minion };
    for (const t of taskStore.list({ mission_id })) {
      if (!plan.ofCurrentRun(mission_id, t.task_id)) continue;
      if ((t.state === "claimed" || t.state === "running") && /^Waiting for the owner's approval/.test(t.last_progress ?? "")) return { task_id: t.task_id, node: nodeOfTask(t.task_id) };
    }
    return undefined;
  };
  const offlineBlocked = new Set<string>(); // missions the offline pass blocked
  /** Why a blocked or stopped mission is blocked/resumable; undefined for any other state. */
  const blockFor = (mission: { mission_id: string; state: string; state_reason?: string | null }): MissionBlock | undefined => {
    const stopped = mission.state === "failed" && isStoppedReason(mission.state_reason);
    if (mission.state !== "blocked" && !stopped) return undefined;
    const states = consumer.taskStates(mission.mission_id);
    let blocked: BlockedTask[] = states
      // Only the current run's tasks (a 9 Dec one never comes back); times compared as times, not text
      .filter((r) => r.state === "blocked" && r.block_reason !== "superseded" && (stopped || !r.final) && plan.ofCurrentRun(mission.mission_id, r.task_id))
      .sort((x, y) => byTime(x.updated_at, y.updated_at))
      .map((r) => {
        const i = blockInfo.get(r.task_id);
        const s = stepOfTask(r.task_id);
        return { task_id: r.task_id, reason: r.block_reason ?? i?.reason ?? "blocked", ...(i?.detail ? { detail: i.detail } : {}), ...(s.step !== undefined ? { step: s.step } : {}), ...(s.steps !== undefined ? { steps: s.steps } : {}), node: nodeOfTask(r.task_id) };
      });
    if (stopped && blocked.length === 0) {
      blocked = taskStore
        .list({ mission_id: mission.mission_id })
        .filter((t) => plan.ofCurrentRun(mission.mission_id, t.task_id) && t.state !== "done" && t.state !== "accepted")
        .map((t) => ({ task_id: t.task_id, reason: "cancelled", ...stepOfTask(t.task_id), node: nodeOfTask(t.task_id) }));
    }
    const waiting = stopped ? undefined : approvalOf(mission.mission_id);
    return blockOf({
      state: stopped ? "failed" : "blocked",
      ...(stopped ? { reason: mission.state_reason ?? undefined } : offlineBlocked.has(mission.mission_id) ? { reason: "A machine is offline. The mission goes on when it is back." } : {}),
      blocked,
      ...(waiting ? { approval: waiting } : {}),
    });
  };
  const withBlock = <M extends { mission_id: string; state: string; state_reason?: string | null }>(m: M): M & { block?: MissionBlock; stopped?: boolean } => {
    const stopped = m.state === "failed" && isStoppedReason(m.state_reason);
    const block = blockFor(m);
    return { ...m, ...(stopped ? { stopped: true } : {}), ...(block ? { block } : {}) };
  };
  /** The current run's step that waits for the owner's Retry / Skip / Stop (the mission's block of kind question), else undefined. */
  const waitingStep = (mission_id: string): { task_id: string; step?: number } | undefined => {
    try {
      const block = blockFor(missions.get({ mission_id }).mission);
      return block?.kind === "question" && block.task_id ? { task_id: block.task_id, ...(block.step ? { step: block.step } : {}) } : undefined;
    } catch {
      return undefined;
    }
  };

  // ---- stopping a mission on every machine ----
  const emitLog = ctx.log ?? writeLogLine;
  /** A way to cancel each task of a mission once, on the machine that runs it (this machine's own runner, or a task.cancel over the fleet). */
  const taskCanceller = async (reason: string, by?: string) => {
    const selfId = await plan.getSelfId();
    const isSelf = (node: string | null | undefined): boolean => !node || node === "overlord" || (selfId !== "" && node === selfId);
    const cancelled = new Set<string>();
    const cancelTask = async (taskId: string, node: string | null | undefined) => {
      if (!node || cancelled.has(`${taskId}\0${node}`)) return;
      cancelled.add(`${taskId}\0${node}`);
      if (isSelf(node)) await d.local?.cancelTask(taskId, reason).catch(onError);
      else await port.call("fleet.send", { kind: "task.cancel", to: node, payload: { task_id: taskId, reason } }).catch(onError);
    };
    /**
     * Every task of the mission that is not finished, on every machine. the task also ends here, in this machine's task queue
     * (blocked "cancelled"), so it is never sent again: before, only the machine was asked, and a task whose turn did not come back
     * stayed running here; when that machine restarted, its lease ran out and the queue sent the archived mission's task again
     * (and a live mission's task waited behind it). A blocked task is told too (its machine may still be running it).
     */
    const cancelAll = async (missionId: string) => {
      emitLog({ level: "info", msg: "mission run ended", mission_id: missionId, run: plan.runNow(missionId), reason, by: by ?? "overlord" });
      for (const t of taskStore.list({ mission_id: missionId })) {
        if (t.state === "done" || t.state === "accepted") continue;
        const runs = taskStore.runs(t.task_id);
        const activeRun = runs.find((r) => r.state === "running" || r.state === "claimed");
        if (t.state !== "blocked") {
          await tasks.record("task_blocked", { task_id: t.task_id, ...(activeRun ? { run_id: activeRun.run_id } : {}), block_reason: BLOCK_CANCELLED, detail: reason }).catch(onError);
        }
        const nodes = new Set<string>();
        for (const r of runs) if (r.claimed_by) nodes.add(r.claimed_by);
        if (t.assignee.startsWith("minion:")) nodes.add(t.assignee.slice("minion:".length));
        if (activeRun?.claimed_by) await cancelTask(t.task_id, activeRun.claimed_by);
        for (const node of nodes) await cancelTask(t.task_id, node);
      }
      for (const [col, cards] of Object.entries(projection.board(missionId).columns)) {
        for (const card of cards) if (col !== "done" && card.minion) await cancelTask(card.task_id, card.minion);
      }
    };
    return { isSelf, cancelTask, cancelAll };
  };
  /**
   * The owner stops a RUNNING mission (chat "stop mission", the Operation page's Stop, POST /mission/api/<id>/stop). Every step that is
   * not finished is cancelled on every machine at once; the mission ends failed with a "stopped by" reason, which ends it for the machines
   * (each closes only the windows THIS mission opened: the owner's attached tabs and opened apps stay) and makes the single end report
   * say it was stopped and what was done.
   */
  const stopRunningMission = async (missionId: string, actor: string): Promise<{ mission_id: string; state: "failed"; reason: string; said: string }> => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state !== "running") throw new MissionWebError("E_CONFLICT", "The mission is not running, so there is nothing to stop.");
    const reason = stopReason(loginOf(actor), "the mission was stopped while it was running");
    await (await taskCanceller(reason, actor)).cancelAll(missionId);
    const { mission: after } = missions.get({ mission_id: missionId });
    if (after.state === "failed" && isStoppedReason(after.reason ?? "")) {
      return { mission_id: missionId, state: "failed", reason: after.reason!, said: STOPPED_SAID };
    }
    let finalReason = reason;
    if (after.state === "blocked") {
      const block = blockFor(after);
      if (block?.kind === "approval") throw new MissionWebError("E_CONFLICT", APPROVAL_REFUSAL);
      if (block) finalReason = stopReason(loginOf(actor), block.text);
    }
    await missions.transition({ mission_id: missionId, to: "failed", reason: finalReason, by: actor });
    return { mission_id: missionId, state: "failed", reason: finalReason, said: STOPPED_SAID };
  };
  /** Stop a mission: a running one as above; a blocked one ends failed with its block's line (its tasks end everywhere too, never sent again, R127). */
  const stopMission = async (missionId: string, actor: string): Promise<{ mission_id: string; state: "failed"; reason: string }> => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state === "running") {
      const r = await stopRunningMission(missionId, actor);
      return { mission_id: r.mission_id, state: r.state, reason: r.reason };
    }
    if (mission.state !== "blocked") throw new MissionWebError("E_CONFLICT", "This mission is not running or blocked: there is nothing to stop.");
    const block = blockFor(mission);
    if (!block) throw new MissionWebError("E_CONFLICT", "This mission is not running or blocked: there is nothing to stop.");
    if (block.kind === "approval") throw new MissionWebError("E_CONFLICT", APPROVAL_REFUSAL);
    const reason = stopReason(loginOf(actor), block.text);
    await (await taskCanceller(reason, actor)).cancelAll(missionId);
    await missions.transition({ mission_id: missionId, to: "failed", reason, by: actor });
    return { mission_id: missionId, state: "failed", reason };
  };
  /**
   * The owner's bare Stop in a mission's chat (Agent Chat to a machine or the Mission agent, or the mission chat) ends the mission itself:
   * a running one is stopped as the Stop button does it, a blocked one (a step waiting for Retry / Skip / Stop, a cap, an error) is stopped through
   * its block. Null when the mission is neither running nor blocked: there is nothing to end. Before, the Stop only reached the machine's runner
   * or its model ("Stopped - nothing was changed on screen") and the mission stayed running until it was archived.
   */
  const stopIfOpen = async (missionId: string, actor: string): Promise<{ said: string } | null> => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state === "running") return { said: (await stopRunningMission(missionId, actor)).said };
    if (mission.state !== "blocked") return null;
    await stopMission(missionId, actor).catch(webErr);
    return { said: STOPPED_SAID };
  };

  // ---- step results and the one end report ----
  const stepResultsByMission = new Map<string, Map<string, StepResult[]>>(); // keyed `<mission>#<run>`
  const heardFrom = new Map<string, number>(); // task -> the first step whose result this process heard itself (not from the ledger)
  /**
   * Keeps a task's step results. Steps run in order, so a result of step n takes the place of the ones kept for step n and later; the
   * steps before it stay: after a drop the task goes on from its step and reports only the steps it ran then (v1.4.7 nc3).
   */
  const keepStepResults = (missionId: string, taskId: string, stepResults: StepResult[], persist: boolean): void => {
    if (!missionId || !taskId || stepResults.length === 0) return;
    const key = `${missionId}#${plan.runOfTask(missionId, taskId)}`;
    let byTask = stepResultsByMission.get(key);
    if (!byTask) stepResultsByMission.set(key, (byTask = new Map()));
    const had = byTask.get(taskId) ?? [];
    const first = Math.min(...stepResults.map((r) => r.step));
    if (persist) {
      byTask.set(taskId, [...had.filter((r) => r.step < first), ...stepResults]);
      heardFrom.set(taskId, Math.min(first, heardFrom.get(taskId) ?? first));
      void b
        .append([{ kind: "mission_step_results" as LedgerAppendEventInput["kind"], payload: { mission_id: missionId, task_id: taskId, step_results: stepResults }, sensitivity: "internal" }])
        .catch(onError);
      return;
    }
    // a ledger replay: what this process heard itself is newer than any line it reads back
    const live = heardFrom.get(taskId) ?? Infinity;
    byTask.set(taskId, [...had.filter((r) => r.step < first || r.step >= live), ...stepResults.filter((r) => r.step < live)].sort((x, y) => x.step - y.step));
  };
  /** A task's end: the results of its last run, and its steps the planner journal has not heard of yet. */
  const recordStepResults = (missionId: string, taskId: string, stepResults: StepResult[]): void => {
    keepStepResults(missionId, taskId, stepResults, true);
    if (missionId && taskId && stepResults.length > 0) plan.journalStepResults(missionId, taskId, stepResults);
  };
  /**
   * The steps that ended before a task's line (nc3): kept as they come, so a machine that drops out before the task's end takes no result
   * with it. An older minion sends none; its step_try says enough for the report.
   */
  const recordEndedSteps = (p: Record<string, unknown>): void => {
    if (typeof p["task_id"] !== "string") return;
    const mid = typeof p["mission_id"] === "string" ? p["mission_id"] : taskStore.get(p["task_id"])?.mission_id;
    const ended = Array.isArray(p["step_results"]) ? (p["step_results"] as StepResult[]) : resultOfTry(p);
    if (mid) keepStepResults(mid, p["task_id"], ended, true);
  };
  const runResults = (mission_id: string, run = plan.runNow(mission_id)) => stepResultsByMission.get(`${mission_id}#${run}`);
  /** The owner skipped step n of the mission's current run (its results so far say so). */
  const skippedInRun = (mission_id: string, n: number): boolean => [...(runResults(mission_id)?.values() ?? [])].some((rs) => rs.some((r) => r.step === n && r.skipped));
  /** The current run's steps the check did not fully confirm (not done, or done with doubt) go to the planner journal as confirmed by the owner. */
  const journalOwnerConfirmed = (mission_id: string): void => {
    for (const [task_id, results] of runResults(mission_id) ?? []) {
      const owned = results
        .filter((r) => !r.skipped && (!r.confirmed || r.doubt) && r.watch === undefined)
        .map(({ doubt: _d, ...r }) => ({ ...r, confirmed: true, by_owner: true, evidence: `confirmed by the owner; ${r.evidence}`.slice(0, 200) }));
      plan.journalStepResults(mission_id, task_id, owned, new Set<string>());
    }
  };
  const reportedMissions = new Set<string>(); // msg_ids of the reports already in the ledger or posted: `report:<mission>` (run 1), `report:<mission>:<run>`
  const lastReports = new Map<string, MissionReport>(); // R122: the latest report of each mission, for the next run's "what improved" line (M10: only for held missions)
  /** The latest report of a mission that left memory, read from the ledger (same as lastReports would have said). */
  const loadLastReport = async (mission_id: string): Promise<MissionReport | undefined> => {
    try {
      let found: MissionReport | undefined;
      for (const ev of await d.scanKanban(mission_id)) {
        const p = (ev.payload ?? {}) as Record<string, unknown>;
        if (ev.kind === "mission_msg" && typeof p.msg_id === "string" && p.msg_id.startsWith("report:") && p.report && typeof p.report === "object") found = p.report as MissionReport;
      }
      return found;
    } catch (err) {
      onError(err);
      return undefined;
    }
  };
  const lastOutcomeByMission = new Map<string, { met: boolean; verdict: string; noGoals?: boolean }>();
  // What a report with no goals must still name (v1.4.7 nc2), and what the goal check may cite (nc6). All of it is read from the
  // ledger, so a restart says the same.
  const resumedFrom = new Map<string, string>(); // a Continue's task -> the task it took over from
  const cardReviews = new Map<string, CardReport | null>(); // the report each card task was last reviewed with
  // accepted card tasks: `open` says what was not fully checked, `proof` is what the goal check may cite (none for a failed card)
  const acceptedCards = new Map<string, { mission_id: string; open?: string; proof?: WorkProof }>();
  /** An accepted card, judged again from its review: what was left unchecked, or nothing, and what it shows. */
  const noteCard = (task_id: string, result: Record<string, unknown>): void => {
    const task = taskStore.get(task_id);
    const card = task && cardOfBody(task.body)?.card;
    if (!task?.mission_id || !card) return;
    const report = cardReviews.get(task_id);
    cardReviews.delete(task_id);
    const d = acceptCard(card, report, 1);
    const says = (misses: Array<{ says: string }>) => misses.map((m) => `"${clip(m.says, 80)}"`).join(" and ");
    const how =
      report?.status === "failed" ? "ended without its result"
      : d.failed.length > 0 ? `did not pass its check ${says(d.failed)} and was taken as it is`
      : d.unchecked.length > 0 ? `could not check ${says(d.unchecked)}`
      : "";
    acceptedCards.set(task_id, {
      mission_id: task.mission_id,
      ...(how ? { open: `card ${card.card_no} of ${card.cards} (${clip(card.title, 80)}) ${how}` } : {}),
      ...(report && report.status !== "failed" ? { proof: cardProof(task_id, card, report, result, how) } : {}),
    });
  };
  const cardsInRun = (mission_id: string, run: number) =>
    [...acceptedCards].filter(([task_id, c]) => c.mission_id === mission_id && plan.runOfTask(mission_id, task_id) === run).map(([, c]) => c);
  /** The run's step results by task as they stand: a Continue's steps replace the same steps of the task it took over. */
  const standingSteps = (mission_id: string, run: number): Map<string, StepResult[]> => {
    const byTask = runResults(mission_id, run) ?? new Map<string, StepResult[]>();
    const standing = new Map(byTask);
    for (const [task_id, results] of byTask) {
      const again = new Set(results.map((r) => r.step));
      for (let old = resumedFrom.get(task_id); old; old = resumedFrom.get(old)) {
        const before = standing.get(old);
        if (before) standing.set(old, before.filter((r) => !again.has(r.step)));
      }
    }
    return standing;
  };
  /** The run's cards and steps that were not fully checked. */
  const openInRun = (mission_id: string, run: number): string[] => [
    ...cardsInRun(mission_id, run).flatMap((c) => c.open ?? []),
    ...openSteps([...standingSteps(mission_id, run).values()].flat()),
  ];
  /** What the runner confirmed in the mission's current run, for the goal check. */
  const workProof = (mission_id: string): WorkProof[] => {
    const run = plan.runNow(mission_id);
    return [
      ...[...standingSteps(mission_id, run)].flatMap(([task_id, results]) => results.flatMap((r) => stepProof(task_id, r) ?? [])),
      ...cardsInRun(mission_id, run).flatMap((c) => c.proof ?? []),
    ];
  };
  let endedCandidates: Array<{ mission_id: string; state: "done" | "failed" | "stopped"; run: number; reason?: string; at?: string }> = [];
  /** After a batch (so a replay sees the report:* lines already there first): one plain report per ended run, in Agent Chat and on its board card. */
  const postEndReports = async (cursor: number): Promise<void> => {
    const endedBatch = endedCandidates;
    endedCandidates = [];
    for (const c of endedBatch) {
      const msgId = c.run > 1 ? `report:${c.mission_id}:${c.run}` : `report:${c.mission_id}`;
      if (reportedMissions.has(msgId)) continue;
      reportedMissions.add(msgId);
      let objective = "";
      try {
        const m = missions.get({ mission_id: c.mission_id }).mission;
        objective = m.objective ?? m.text ?? "";
      } catch {
        /* mission may not exist in store */
      }
      const stepResults = [...(runResults(c.mission_id, c.run)?.values() ?? [])].flat();
      const fallbackSteps =
        stepResults.length === 0 ? taskStore.list({ mission_id: c.mission_id }).filter((t) => plan.runOfTask(c.mission_id, t.task_id) === c.run).map((t) => ({ title: t.title, state: t.state })) : [];
      const previous = c.run > 1 ? (lastReports.get(c.mission_id) ?? (await loadLastReport(c.mission_id))) : undefined;
      const outcome =
        c.state === "done"
          ? (lastOutcomeByMission.get(c.mission_id) ?? { met: true, verdict: "Objective met." })
          : c.state === "stopped"
            ? { met: false, verdict: c.reason ? `Stopped (${c.reason}).` : "Stopped by owner." }
            : { met: false, verdict: c.reason ? `Objective not met: ${c.reason}` : "Objective not met." };
      const unjudged = c.state === "done" && lastOutcomeByMission.get(c.mission_id)?.noGoals === true;
      const report = buildMissionReport({
        mission_id: c.mission_id,
        state: c.state,
        objective,
        met: outcome.met,
        verdict: unjudged ? unjudgedVerdict(openInRun(c.mission_id, c.run)) : outcome.verdict,
        stepResults,
        fallbackSteps,
        ...(c.run > 1 ? { run: c.run } : {}),
        ...(previous ? { previous } : {}),
        ...(c.at ? { at: c.at } : {}),
      });
      const payload = { mission_id: c.mission_id, msg_id: msgId, from: "overlord", text: report.text, report, at: report.at };
      try {
        const [r] = await b.append([{ kind: "mission_msg", payload, sensitivity: "internal" }]);
        const ev = { event_id: r?.event_id ?? `report-${msgId}`, seq: r?.seq ?? cursor + 1, kind: "mission_msg", ts: report.at, payload };
        lastReports.set(c.mission_id, report);
        const chat = d.chat();
        await chat.apply(ev);
        projection.apply(ev);
        chat.touch(c.mission_id); // M10: a report posted now keeps its mission in memory for the day, whatever time the ledger stamped on it
        projection.touch(c.mission_id);
      } catch (err) {
        onError(err);
      }
    }
  };

  // ---- machines offline ----
  // Heartbeats and task activity per minion node (E18-S02 hello; any task.* from it counts too).
  const lastSeen: Record<string, number> = {};
  const unsub = port.subscribe(["hello", "task.claim", "task.progress", "task.result", "task.blocked"], (dv) => {
    const from = dv.from || dv.envelope.sender || "";
    if (!from) return;
    lastSeen[from] = Date.now();
    projection.noteHeartbeat(`minion:${from}`);
    const p = dv.envelope.payload as Record<string, unknown> | undefined;
    if (dv.envelope.kind === "task.progress") {
      d.rollout.onMinionReport(from);
      // A remote minion's step ended (its chat line carries step_try): the planner journal records it
      if (p?.["step_try"]) plan.recordStepTry(p);
      if (p) recordEndedSteps(p);
      // A step on another machine names the pane its agent acts in: the mission's canvas here follows it
      const use = paneUseOfProgress(from, p);
      if (use) emitPaneUse(use);
    }
    // fleet/src/dispatch/consume.ts strips extra fields when writing task_result / task_blocked to the
    // overlord ledger, so capture step_results directly from the delivered fleet envelope and persist them.
    if ((dv.envelope.kind === "task.result" || dv.envelope.kind === "task.blocked") && p && typeof p.task_id === "string" && Array.isArray(p.step_results)) {
      const mid = typeof p.mission_id === "string" ? p.mission_id : taskStore.get(p.task_id)?.mission_id;
      if (mid) recordStepResults(mid, p.task_id, p.step_results as StepResult[]);
    }
  });
  /** A task that only closes what the mission opened on a machine (fan-out's clean-up task; not a work task that ends with a clean-up step). */
  const cleanupOnly = (body: string): boolean => {
    try {
      return (JSON.parse(body) as { cleanup?: unknown } | null)?.cleanup === true;
    } catch {
      return false;
    }
  };
  const degradedTick = async (): Promise<void> => {
    try {
      const running = taskStore.list({ state: "running" }).filter((t) => t.mission_id);
      // This machine runs its own steps and sends no heartbeat to itself: it is never offline while it runs
      const self = await plan.getSelfId();
      if (self) lastSeen[self] = Date.now();
      // Only the machines a mission's steps use can block it (a clean-up task waits on machines the plan never uses)
      const used: Record<string, string[]> = {};
      for (const mid of new Set(running.map((t) => t.mission_id!))) {
        const nodes = new Set<string>();
        for (const t of taskStore.list({ mission_id: mid })) {
          if (cleanupOnly(t.body)) continue;
          if (t.assignee) nodes.add(t.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : t.assignee);
          const claimed = taskStore.runs(t.task_id).at(-1)?.claimed_by;
          if (claimed) nodes.add(claimed);
        }
        used[mid] = [...nodes];
      }
      const ms: Record<string, { state: MissionState; reason?: string }> = {};
      for (const m of missions.list({}).missions) ms[m.mission_id] = { state: m.state, ...(offlineBlocked.has(m.mission_id) ? { reason: REASON_OFFLINE } : {}) };
      const out = degraded({ tasks: running.map((t) => ({ task_id: t.task_id, mission_id: t.mission_id!, state: t.state, minion: t.assignee })), lastSeen, missions: ms, used, now: Date.now() });
      for (const mv of out.missions) {
        await missions.transition({ mission_id: mv.mission_id, to: mv.to, reason: mv.reason, by: "overlord" });
        if (mv.to === "blocked") offlineBlocked.add(mv.mission_id);
        else offlineBlocked.delete(mv.mission_id);
      }
    } catch (err) {
      onError(err);
    }
  };
  /** A machine's task of a mission runs, or a mission is blocked for an offline machine: the offline pass and the fast poll are needed. */
  const missionRuns = (): boolean => offlineBlocked.size > 0 || taskStore.list({ state: "running" }).some((t) => t.mission_id);

  // ---- the ledger ----
  /** Before the findings consumer sees the event: what a task_blocked or an owner question said, and a Continue's take-over. */
  const noteBlock = (ev: MissionLedgerEvent): void => {
    const q = (ev.payload ?? {}) as Record<string, unknown>;
    const n = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
    if (ev.kind === "task_blocked" && typeof q.task_id === "string") {
      const prev = blockInfo.get(q.task_id);
      const prog = stepProgress.get(q.task_id);
      // nc3: the last step heard before the older block: a task that dropped out, went on and dropped out again is on the later step
      const step = n(q.step) ?? prog?.step ?? prev?.step;
      const steps = n(q.steps) ?? prog?.steps ?? prev?.steps;
      const node = ev.node_id || prev?.node || prog?.node;
      blockInfo.set(q.task_id, {
        reason: typeof q.block_reason === "string" ? q.block_reason : "blocked",
        ...(typeof q.detail === "string" && q.detail.trim() ? { detail: q.detail.trim() } : {}),
        ...(step !== undefined ? { step } : {}),
        ...(steps !== undefined ? { steps } : {}),
        ...(node ? { node } : {}),
      });
    }
    if (ev.kind === "task_progress" && typeof q.task_id === "string") {
      const at = /\bstep (\d+) of (\d+)\b/i.exec(String(q.text ?? ""));
      if (at) stepProgress.set(q.task_id, { step: Number(at[1]), steps: Number(at[2]), ...(ev.node_id ? { node: ev.node_id } : {}) });
      if (isOwnerQuestion(q.text)) {
        // A step waits for the owner's Retry / Skip / Stop: the mission is blocked on it (findings/consume.ts); the block names the step
        blockInfo.set(q.task_id, { reason: "owner_question", ...(at ? { step: Number(at[1]), steps: Number(at[2]) } : {}), ...(ev.node_id ? { node: ev.node_id } : {}) });
      }
    }
    if (ev.kind === "task_assigned" && typeof q.body === "string" && q.body.includes("resume_of")) {
      // A Continue's task takes over from the blocked one (also when the ledger is replayed after a restart)
      try {
        const of = (JSON.parse(q.body) as { resume_of?: unknown }).resume_of;
        if (typeof of === "string" && of) {
          markTakenOver(of);
          if (typeof q.task_id === "string") resumedFrom.set(q.task_id, of);
        }
      } catch {
        /* not a JSON body */
      }
    }
  };
  /** After the board saw the event: alert placement, step results, reports, the goal's outcome, an alert row replayed on restart. */
  const apply = async (ev: MissionLedgerEvent): Promise<void> => {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (typeof p.task_id === "string") eventTask.set(ev.event_id, p.task_id);
    if ((ev.kind === "mission_step_results" || ev.kind === "task_result" || ev.kind === "task_blocked") && typeof p.task_id === "string" && Array.isArray(p.step_results)) {
      const mid = typeof p.mission_id === "string" ? p.mission_id : taskStore.get(p.task_id)?.mission_id;
      if (mid) keepStepResults(mid, p.task_id, p.step_results as StepResult[], false);
    }
    if (ev.kind === "task_result" && ev.imported !== 1 && typeof p.task_id === "string") {
      // as the card lane reads it (mission/src/card/accept.ts): only this node's own ledger, the report rides the review
      if (p.outcome === "review") cardReviews.set(p.task_id, reportOf(p.report));
      if (p.outcome === "accepted") noteCard(p.task_id, asRecord(p.result) ?? {});
    }
    if (ev.kind === "mission_msg" && typeof p.msg_id === "string" && p.msg_id.startsWith("report:") && typeof p.mission_id === "string") {
      reportedMissions.add(p.msg_id);
      if (p.report && typeof p.report === "object") lastReports.set(p.mission_id, p.report as MissionReport);
    }
    if (ev.kind === "mission_goal_confirmed" && typeof p.mission_id === "string") {
      const met = p.outcome === "done";
      const noGoals = p.by === "overlord" && p.note === "no success goals"; // judge/turn.ts finishByItself
      lastOutcomeByMission.set(p.mission_id, { met, noGoals, verdict: met ? (p.by === "overlord" ? "Objective met." : "Objective met (confirmed by the owner).") : "Objective not met." });
    }
    if (ev.kind === "notification" && typeof p.id === "string" && !memRows.get(p.id)) {
      // restart: the row was written before; replay it (and its card's open action) without a new event (the payload is the row it wrote)
      await memRows.put(p as unknown as NotificationRow);
      const task_id = typeof p.event_id === "string" ? eventTask.get(p.event_id) : undefined;
      if (task_id && p.state === "open") projection.setOpenAction(task_id, `alert:${p.id}`, `ev:${p.event_id}`);
    }
  };
  /** After the chat saw the event: a mission's end (its panes close everywhere, its report is due), the judgement book, a move to judging. */
  const settle = (ev: MissionLedgerEvent, res: ReturnType<FindingsConsumer["apply"]>): void => {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    // The mission ended (done, failed, archived): every machine that ran its tasks closes the mission's panes.
    const ended = ev.imported !== 1 ? endedMissionOf(ev) : undefined;
    if (ended) {
      void d.missionEnded(ended).catch(onError);
      const reason = typeof p.reason === "string" ? p.reason : undefined;
      const state: "done" | "failed" | "stopped" =
        ev.kind === "mission_archived" || (reason && (/\b(archiv|stop|cancel)\b/i.test(reason) || /^stopped by /i.test(reason))) ? "stopped" : p.to === "done" ? "done" : "failed";
      endedCandidates.push({ mission_id: ended, state, run: plan.runNow(ended), ...(reason ? { reason } : {}), ...(ev.ts ? { at: ev.ts } : {}) });
    }
    if ((JUDGE_EVENT_KINDS as readonly string[]).includes(ev.kind)) judge.book.apply({ kind: ev.kind, event_id: ev.event_id, seq: ev.seq, payload: p });
    if (res.mission_id && res.changes?.some((c) => c.to === "judging")) runJudge(res.mission_id);
  };
  /** M10: drop what the replay filled for missions that left memory (after the ledger was read and its candidates handled). */
  const trim = (held: Set<string>): void => {
    for (const id of [...reportedMissions]) if (!held.has(reportMissionOf(id))) reportedMissions.delete(id);
    for (const m of [...lastReports.keys()]) if (!held.has(m)) lastReports.delete(m);
    for (const [task_id, c] of acceptedCards) if (!held.has(c.mission_id)) acceptedCards.delete(task_id);
    for (const [k, byTask] of [...stepResultsByMission]) {
      if (held.has(k.slice(0, k.lastIndexOf("#")))) continue;
      for (const task_id of byTask.keys()) heardFrom.delete(task_id); // read back from the ledger later, its lines count again
      stepResultsByMission.delete(k);
    }
  };

  return {
    judge,
    alerts,
    notifications,
    markTakenOver,
    nodeOfTask,
    blockFor,
    withBlock,
    waitingStep,
    taskCanceller,
    stopRunningMission,
    stopMission,
    stopIfOpen,
    recordStepResults,
    recordEndedSteps,
    skippedInRun,
    journalOwnerConfirmed,
    postEndReports,
    sweepStuckJudging,
    degradedTick,
    missionRuns,
    noteBlock,
    apply,
    settle,
    trim,
    close: unsub,
  };
}
