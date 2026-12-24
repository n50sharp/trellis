// The overlord's mission chat and what Agent Chat asks about missions: the chat (its tasks, steer, Stop, the owner's done words), a
// mission read back from the ledger when a page asks for one that left memory, and the talk helpers (which mission, which machine,
// which run). Specs: specs/009-missions/spec.md decisions 3, 5 and 7 (task.steer, chat and kanban projections); docs/spec/05-design.md 3.5.
// Split out of startOverlord in v1.2.0 N17 (same behaviour).

import { randomUUID } from "node:crypto";
import os from "node:os";

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import type { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import type { ChatTask, Missions } from "../../mission/src/index.ts";
import { MissionChat } from "../../mission/src/chat/api.ts";
import { missionWordOf, wordStep } from "../../mission/src/assist/mission_words.ts";
import { workedNotWaitingLine } from "../../mission/src/runner/steps.ts";
import { isOpenMission } from "../../mission/src/assist/assist.ts";
import type { MissionLineNames } from "../../mission/src/assist/mission_lines.ts";
import { missionPlainName } from "../../mission/src/plan/index.ts";
import { isDropEvent } from "../../mission/src/plan/resume.ts";
import { READ_BATCH, skipImported, type LocalMissionRunner, type MissionLedgerEvent, type MissionsCorePort } from "./missions.ts";
import { humanActor, type OverlordBase, type OverlordPlan } from "./overlord_plan.ts";
import type { OverlordJudge } from "./overlord_judge.ts";

/** The ledger kinds a mission's chat and board are rebuilt from. */
const MISSION_KINDS = ["mission_msg", "steer", "follow_up", "task_assigned", "task_claimed", "task_progress", "task_result", "task_blocked", "mission_finding", "approval_requested", "approval_decided", "approval_expired", "mission_goal_judgement", "change_proposed", "change_decided", "pane_opened", "pane_action", "mission_state_change"] as const;

export function chatTask(
  t: { task_id: string; mission_id: string | null; assignee: string; state: string; title: string; app: Record<string, unknown> | null },
  claimedBy?: string | null,
): ChatTask {
  return {
    task_id: t.task_id,
    mission_id: t.mission_id,
    assignee: t.assignee,
    // the machine that really runs it: the node that claimed it (a capability:<c> task), else the planned minion
    ...(claimedBy ? { minion: `minion:${claimedBy}` } : t.assignee.startsWith("minion:") ? { minion: t.assignee } : {}),
    state: t.state,
    instruction: t.title,
    app: t.app,
  };
}

/** The chat's, the gap handler's and the rollout's view of the task queue. */
export function chatTasksOf(taskStore: TaskStore, tasks: FleetTasks) {
  const claimedBy = (task_id: string): string | null => taskStore.runs(task_id).find((r) => r.state === "running" || r.state === "claimed")?.claimed_by ?? null;
  return {
    get: (task_id: string) => {
      const t = taskStore.get(task_id);
      return t ? chatTask(t, claimedBy(task_id)) : null;
    },
    list: (mission_id: string) => taskStore.list({ mission_id }).map((t) => chatTask(t, claimedBy(t.task_id))),
    create: (p: Parameters<FleetTasks["create"]>[0]) => tasks.create(p) as Promise<{ task: { task_id: string } }>,
  };
}

export type MissionScan = { chat: MissionLedgerEvent[]; kanban: MissionLedgerEvent[] };

/**
 * The open missions (store state, refreshed before each trim): only they and ended ones touched in the last day stay in memory. One mission's
 * events from the ledger (own and replicated), for a page that asks for a mission that left memory: the chat and the board share one scan.
 */
export function createMissionScan(d: { port: MissionsCorePort; taskStore: TaskStore; missions: Missions; missionOf: (ev: MissionLedgerEvent) => string | null }) {
  let openIds = new Set<string>();
  const refreshOpen = (): void => {
    const now = Date.now();
    openIds = new Set(
      d.missions
        .list({ includeArchived: true })
        // open, or ended/archived but changed in the last day (the store's own clock: the ledger events of a replay carry old times)
        .missions.filter((m) => (!m.archived && m.state !== "done" && m.state !== "failed") || now - Date.parse(m.updated_at ?? "") < 24 * 3600 * 1000)
        .map((m) => m.mission_id),
    );
  };
  let lastScan: { mission_id: string; p: Promise<MissionScan> } | null = null;
  const scan = (mission_id: string): Promise<MissionScan> => {
    if (lastScan?.mission_id === mission_id) return lastScan.p;
    const p = (async (): Promise<MissionScan> => {
      const taskIds = new Set(d.taskStore.list({ mission_id }).map((t) => t.task_id));
      const out: MissionScan = { chat: [], kanban: [] };
      const requests = new Set<string>();
      const decided: MissionLedgerEvent[] = [];
      const take = (ev: MissionLedgerEvent): void => {
        const q = (ev.payload ?? {}) as Record<string, unknown>;
        if (q.mission_id === mission_id && typeof q.task_id === "string") taskIds.add(q.task_id);
        if (d.missionOf(ev) === mission_id && !isDropEvent(ev)) out.chat.push(ev); // nc3: the owner reads the plain line fleet.ts sayDropped wrote
        const mine = q.mission_id === mission_id || (typeof q.task_id === "string" && taskIds.has(q.task_id));
        if (ev.kind === "approval_decided" || ev.kind === "approval_expired") decided.push(ev);
        else if (mine) {
          out.kanban.push(ev);
          if (ev.kind === "approval_requested" && typeof q.request_id === "string") requests.add(q.request_id);
        }
      };
      for (let from = 1; ; ) {
        const batch = await d.port.ledgerRead(from, READ_BATCH, MISSION_KINDS);
        for (const ev of batch) (from = Math.max(from, ev.seq + 1), take(ev));
        if (batch.length < READ_BATCH) break;
      }
      if (d.port.ledgerReadImported) {
        for (let from = 1; ; ) {
          const batch = await d.port.ledgerReadImported(from, READ_BATCH, MISSION_KINDS);
          for (const ev of batch) {
            from = Math.max(from, (ev.import_seq ?? 0) + 1);
            if (!skipImported(ev.kind)) take(ev);
          }
          if (batch.length < READ_BATCH) break;
        }
      }
      for (const ev of decided) if (requests.has(String(((ev.payload ?? {}) as Record<string, unknown>).request_id))) out.kanban.push(ev);
      return out;
    })();
    lastScan = { mission_id, p };
    p.catch(() => {
      if (lastScan?.p === p) lastScan = null;
    });
    setTimeout(() => {
      if (lastScan?.p === p) lastScan = null;
    }, 15_000).unref?.();
    return p;
  };
  return { isOpen: (mission_id: string): boolean => openIds.has(mission_id), refreshOpen, scan };
}

export type OverlordChat = ReturnType<typeof createOverlordChat>;

export function createOverlordChat(
  b: OverlordBase,
  d: {
    plan: OverlordPlan;
    judge: OverlordJudge;
    scan: ReturnType<typeof createMissionScan>;
    chatTasks: ReturnType<typeof chatTasksOf>;
    fleet: { send(msg: { kind: string; to: string; payload: unknown }): Promise<unknown> };
    /** A change: approval in the chat goes to the changes service. */
    decideChange: (id: string, p: { decision: "approve" | "deny"; note?: string; by?: string }) => Promise<unknown>;
    local: LocalMissionRunner | null;
  },
) {
  const { port, onError, missions, taskStore } = b;
  const { plan, judge } = d;

  /**
   * The mission chat POST (no `to`) of the mission's done words ("the mission is done") ends the mission as the owner's
   * confirm (ownerConfirm) before the owner's line is kept, so the step-answer path below finds nothing waiting; the plain line follows it.
   */
  class OwnerWordsChat extends MissionChat {
    override async post(mission_id: string, body: { text: string; to?: string; resume?: boolean }, by: string) {
      const text = typeof body?.text === "string" ? body.text.trim() : "";
      if (body?.to || missionWordOf(text) !== "done") return super.post(mission_id, body, by);
      let said: string | null;
      try {
        said = (await ownerConfirm(mission_id, by))?.said ?? null;
      } catch (err) {
        said = `I could not end the mission: ${err instanceof Error && err.message ? err.message : String(err)}`;
      }
      const msg = await super.post(mission_id, body, by);
      if (said) await sayInChat(mission_id, said);
      return msg;
    }
  }
  /** One plain line from the mission in its own chat (the ledger's mission_msg, applied to the chat at once). */
  const sayInChat = async (mission_id: string, text: string): Promise<void> => {
    const payload = { mission_id, msg_id: `owner-word:${randomUUID().slice(0, 12)}`, from: "mission", text, at: new Date().toISOString() };
    const [r] = await b.append([{ kind: "mission_msg" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }]);
    await chat.apply({ seq: r?.seq ?? 0, event_id: r?.event_id ?? payload.msg_id, kind: "mission_msg", payload });
  };
  const chat = new OwnerWordsChat({
    append: b.append,
    fleet: d.fleet,
    tasks: d.chatTasks,
    approvals: {
      decide: (id, p) =>
        id.startsWith("change:")
          ? d.decideChange(id, { decision: p.decision, ...(p.note ? { note: p.note } : {}), by: p.by })
          : port.call("approvals.decide", { id, decision: p.decision, reason: p.note ?? "" }),
    },
    alerts: judge.alerts,
    // main-machine steps are assigned minion:<own node id>; the core cannot send to itself, so the local runner takes the steer
    selfNode: () => {
      if (!plan.selfId()) void plan.getSelfId();
      return plan.selfId() || undefined;
    },
    localSteer: async (p) => {
      if (!d.local) throw new Error("this machine has no mission runner for its own tasks");
      await d.local.runner.steer(p);
    },
    // "stop mission" in chat ends every running step on every machine (the same stop as the Operation page's Stop button)
    stopMission: async (mission_id, by) => ({ said: (await judge.stopRunningMission(mission_id, by)).said }),
    // A bare Stop in the mission chat ends the mission as well as telling the runner
    stopIfOpen: (mission_id, by) => judge.stopIfOpen(mission_id, by),
    // "retry" / "skip" answer the CURRENT run's step that waits for Retry / Skip / Stop (its block of kind question)
    waitingTask: (mission_id) => judge.waitingStep(mission_id),
    // The reply names the machine as the owner knows it ("Retrying step 2 on effibit01."), never its node id
    machineName: (node) => plan.planMachines()[node],
    // The main machine is named by this computer's name, never "main machine" or its node id
    selfName: () => os.hostname() || undefined,
    // GET chat/agents lists the current run's tasks only (15 old runs were 15 Talk to entries)
    currentRun: (mission_id, task_id) => plan.ofCurrentRun(mission_id, task_id),
    // Open missions and ended ones touched in the last day stay in memory; an older one is read from the ledger when a page asks
    isOpen: d.scan.isOpen,
    load: async (m) => (await d.scan.scan(m)).chat,
  });

  /**
   * Owner, 10 Dec: "I should be able to say the mission is successful thru the chat agent and not always saying cannot
   * confirm mission objectives which will not learn". The owner's word that the mission is done: a step that waits for the owner is answered
   * "worked" first (the runner confirms it by the owner and keeps its recording as a working skill), every open task is cancelled on every
   * machine (taskCanceller), the mission moves to judging and the owner's mission_goal_confirmed ends it done (judge/confirm.ts ownerConfirm);
   * the end report says "Objective met (confirmed by the owner)." The planner journal hears the run's steps as confirmed tries (a step the
   * owner skipped stays skipped). Null when the mission is not running, blocked or judging.
   */
  const ownerConfirm = async (mission_id: string, by: string): Promise<{ said: string } | null> => {
    const actor = humanActor(by);
    const { mission } = missions.get({ mission_id });
    if (mission.state !== "running" && mission.state !== "blocked" && mission.state !== "judging") return null;
    const name = missionPlainName(mission) || "The mission";
    const w = judge.waitingStep(mission_id);
    if (w) await chat.answerWaiting(mission_id, w.step !== undefined ? `step ${w.step} worked` : "it worked", actor).catch(onError);
    if (mission.state !== "judging") {
      const reason = "the owner said the mission is done";
      await (await judge.taskCanceller(reason, actor)).cancelAll(mission_id);
      if (mission.state === "blocked") await missions.transition({ mission_id, to: "running", reason, by: actor });
      await missions.transition({ mission_id, to: "judging", reason, by: actor });
    }
    await judge.judge.ownerConfirm(mission_id, {}, actor);
    judge.journalOwnerConfirmed(mission_id);
    return { said: `${name} is done: confirmed by you. What this run did is kept as working steps for next time.` };
  };
  /**
   * The owner's words typed in the mission's own chat (Agent Chat with that mission) that answer the
   * waiting step: sent the mission chat's steer way (MissionChat.answerWaiting -> task.steer -> the runner; the main machine's own runner for
   * n-local), never to a model. The plain line to say back, or null when they are no answer or no step waits.
   */
  const missionAct = async (mission_id: string, words: string, by: string): Promise<string | null> => {
    const actor = humanActor(by);
    const word = missionWordOf(words);
    // "the mission is done" / "mission successful" / "it worked" end the mission as confirmed by the owner
    if (word === "done") return (await ownerConfirm(mission_id, actor))?.said ?? null;
    const named = word ? wordStep(word) : undefined;
    const w = word?.startsWith("worked:") ? judge.waitingStep(mission_id) : undefined;
    if (w?.step !== undefined && named !== undefined && named !== w.step) {
      // Only the step that waits can be confirmed by the owner's word; one they skipped stays not done
      return workedNotWaitingLine({ named, waiting: w.step, skipped: judge.skippedInRun(mission_id, named) });
    }
    return (await chat.answerWaiting(mission_id, words, actor))?.said ?? null;
  };
  const missionName = (mission_id: string): string | undefined => {
    try {
      return missionPlainName(missions.get({ mission_id }).mission) || undefined;
    } catch {
      return undefined;
    }
  };
  /** The running or claimed task of the mission's current run (the newest), and the machine it works on (as nodeOfTask). */
  const workingTask = (mission_id: string): { task_id: string; node: string } | undefined => {
    const t = taskStore
      .list({ mission_id })
      .filter((x) => (x.state === "running" || x.state === "claimed") && plan.ofCurrentRun(mission_id, x.task_id) && !plan.isWatchTask(x.task_id))
      .at(-1);
    if (!t) return undefined;
    const node = judge.nodeOfTask(t.task_id);
    return node ? { task_id: t.task_id, node } : undefined;
  };
  /** The machine the mission's current run works on, by node id and plain name (the main machine by this computer's host name). */
  const missionMachine = async (mission_id: string): Promise<{ node: string; name: string } | null> => {
    const w = workingTask(mission_id);
    if (!w) return null;
    await plan.getSelfId().catch(() => "");
    return { node: w.node, name: plan.planMachines()[w.node] || (await plan.machineName(w.node)) };
  };
  /** The missions with a running or blocked run; waiting: a step of it waits for the owner's Retry / Skip / Stop. */
  const liveMissions = (): Array<{ mission_id: string; name: string; waiting: boolean }> =>
    missions
      .list({})
      .missions.filter((m) => m.state === "running" || m.state === "blocked")
      .map((m) => ({ mission_id: m.mission_id, name: missionPlainName(m), waiting: judge.blockFor(m)?.kind === "question" }));
  /** The live mission whose current run works on `node` ("overlord" or nothing: this machine), for an approval that names no mission. */
  const missionOnNode = (node: string | undefined): string | undefined => {
    const want = !node || node === "overlord" ? plan.selfId() : node;
    if (!want) return undefined;
    return liveMissions().find((m) => workingTask(m.mission_id)?.node === want)?.mission_id;
  };
  /**
   * The missions that get a Talk to entry in Agent Chat: not achieved (done) and not archived or deleted (missions.list
   * without archived ones; a deleted one is gone). One entry per mission however many runs it had.
   */
  const openMissions = (): Array<{ mission_id: string; name: string; state: string; waiting: boolean }> =>
    missions
      .list({})
      .missions.filter((m) => isOpenMission(m))
      .map((m) => ({ mission_id: m.mission_id, name: missionPlainName(m), state: m.state, waiting: judge.blockFor(m)?.kind === "question" }));
  /**
   * How Agent Chat names a mission's lines: '<machine> · run <n>'. The machine from the line's sender ("minion:<node>", "overlord": this
   * computer, also for Ryzen's own minion n-local) by the names the fleet gave (planMachines); the run from the task (filled from the
   * ledger), a line about no task the mission's current run.
   */
  const missionLineNames = (mission_id: string): MissionLineNames => ({
    machine: (from: string) => {
      const node = from.startsWith("minion:") ? from.slice("minion:".length) : from;
      const self = plan.selfId();
      if (!node || node === "overlord" || node === "mission" || (self && node === self)) return os.hostname() || undefined;
      const known = plan.planMachines()[node];
      // names come with fleet.status (rememberNames); after a restart none is known yet: ask once, the next poll of the chat has it
      if (!known) plan.primeNames();
      return known || undefined;
    },
    run: (task_id) => plan.runOfTask(mission_id, task_id),
  });

  return { chat, ownerConfirm, missionAct, missionName, missionMachine, liveMissions, missionOnNode, openMissions, missionLineNames };
}
