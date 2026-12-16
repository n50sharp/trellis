// The overlord's runs and plans, built first by startOverlord (missions.ts): this machine's node id and the machine names, which run
// each mission is on, the planner's journal, planning with its one plan card, a rerun the owner or an agent asked for, and a capability
// gap's build task. Specs: specs/009-missions/spec.md decisions 1 and 7 (plan, approve, start, rerun); specs/011 decision 6 (capability
// gap -> one build task -> rollout); docs/spec/05-design.md 3.5; docs/v1.3.0/mission-cards-design.md 8.4, 8.5 (item MC6: cards
// ask sequence approval once only in Apprentice/advisor; Operator and Supervisor start at once). Split out of startOverlord in v1.2.0 N17.

import os from "node:os";
import path from "node:path";

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import type { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import type { AskSkills, ChatTasksPort, MissionStore, Missions, Modes, PlanTurnDeps, StepResult, TaskBlockedGap } from "../../mission/src/index.ts";
import type { FindingsConsumer } from "../../mission/src/findings/index.ts";
import { createGapHandler } from "../../mission/src/gap/index.ts";
import { createRollout } from "../../mission/src/changes/rollout.ts";
import { PlanJournalStore, stepTriesFromResults, stepTryFrom } from "../../mission/src/learn/plan_journal.ts";
import { collectAppAbilities, isCleanupStep, missionPlainName, missionStart, ownerChangesOf, ownerChatNotes, planMission, runStillRunningText } from "../../mission/src/plan/index.ts";
import { postMissionChatLine } from "../../mission/src/assist/index.ts";
import { readAssistChatsSync } from "../../mission/src/assist/assist.ts";
import { nodeLearnSkillCard } from "./wire_learn.ts";
import { planningFleetStatus } from "./plan_self.ts";
import { wireChangesOverlord } from "./wire_changes_overlord.ts";
import { overlordAskSkills, type MissionLedgerEvent, type MissionsContext, type MissionsCorePort } from "./missions.ts";
import type { KanbanProjection } from "../../mission/src/kanban/project.ts";

/** What every overlord part is built on (startOverlord makes it once). */
export interface OverlordBase {
  ctx: MissionsContext;
  port: MissionsCorePort;
  onError: (err: unknown) => void;
  /** The ledger append that also wakes the poll for a mission event. */
  append: MissionsCorePort["ledgerAppend"];
  missions: Missions;
  missionStore: MissionStore;
  tasks: FleetTasks;
  taskStore: TaskStore;
  consumer: FindingsConsumer;
}

/** `human:<login>` as the store records the owner (a bare login gets the prefix). */
export const humanActor = (by: string): string => (by.startsWith("human:") ? by : `human:${by}`);

export type OverlordPlan = ReturnType<typeof createOverlordPlan>;

export function createOverlordPlan(b: OverlordBase) {
  const { ctx, port, onError, missions, tasks, taskStore, consumer } = b;

  // ---- this machine and the machine names ----
  let selfId = "";
  const getSelfId = async (): Promise<string> => {
    if (selfId) return selfId;
    const st = (await port.call<{ node_id?: unknown }>("fleet.status", {}).catch(() => ({}))) as { node_id?: unknown } | null;
    const hello = (await port.hello().catch(() => undefined)) as { node_id?: string } | undefined;
    selfId = (typeof st?.node_id === "string" && st.node_id) || hello?.node_id || "";
    return selfId;
  };
  void getSelfId(); // primes the id MissionChat.selfNode reads
  /** Machine names by node id, as the fleet last said (the plan's approval text names machines, not ids). */
  const nodeNames = new Map<string, string>();
  const rememberNames = <T,>(st: T): T => {
    const nodes = (st as { nodes?: Array<{ node_id?: unknown; name?: unknown; host?: unknown }> } | null)?.nodes;
    if (Array.isArray(nodes)) for (const n of nodes) {
      const name = typeof n?.name === "string" && n.name ? n.name : typeof n?.host === "string" && n.host ? n.host : undefined;
      if (typeof n?.node_id === "string" && name) nodeNames.set(n.node_id, name);
    }
    return st;
  };
  const fleetStatus = () => port.call("fleet.status", {}).then(rememberNames);
  const machineName = async (node: string): Promise<string> => {
    try {
      const st = (await fleetStatus()) as { nodes?: Array<{ node_id?: string; name?: string }> } | null;
      return st?.nodes?.find((n) => n.node_id === node)?.name || node;
    } catch {
      return node;
    }
  };
  /**
   * The machine names a plan card shows, by node id. The main machine's own node (Ryzen's n-local, fleet.ts
   * selfRunner) is often not a row of fleet.status, so it is named by this computer's host name, never by its id.
   */
  const planMachines = (): Record<string, string> => {
    const names: Record<string, string> = Object.fromEntries(nodeNames);
    const host = os.hostname();
    if (selfId && !names[selfId] && host) names[selfId] = host;
    return names;
  };
  /** After a restart no name is known yet: ask the fleet once (at most every 30 s); the next poll of the chat has them. */
  let namesAskedAt = 0;
  const primeNames = (): void => {
    if (Date.now() - namesAskedAt < 30_000) return;
    namesAskedAt = Date.now();
    void fleetStatus().catch(() => undefined);
  };

  // ---- runs ----
  // Which run of each mission this is (1 = the first; each set-up-again adds one), counted from the ledger's done|failed -> draft moves, so a
  // restart that replays the ledger gets the same numbers. The tasks of a run and the step results they send carry their run, so a rerun's
  // report holds only its own steps and its tasks never reuse the first run's keys.
  const runsOf = new Map<string, number>();
  const runNow = (mission_id: string): number => runsOf.get(mission_id) ?? 1;
  const taskRun = new Map<string, number>();
  const preCounted = new Map<string, number>(); // reruns counted by startRerun whose ledger move the poll has not seen yet
  /** The run a task belongs to (taskRun is filled from the ledger; a task not seen yet counts as the mission's current run). */
  const runOfTask = (mission_id: string, task_id: string | undefined): number => (task_id ? taskRun.get(task_id) : undefined) ?? runNow(mission_id);
  const ofCurrentRun = (mission_id: string, task_id: string): boolean => runOfTask(mission_id, task_id) === runNow(mission_id);
  /** A chat watch job (body.watch) runs until the owner stops it: a monitor beside the run, not a run of steps. */
  const isWatchTask = (task_id: string): boolean => {
    try {
      return !!(JSON.parse(taskStore.get(task_id)?.body ?? "{}") as { watch?: unknown }).watch;
    } catch {
      return false;
    }
  };
  /**
   * The run of the mission still running (a claimed, running or blocked task of its current run), else undefined. A watch job that
   * is only watching does not count (the owner may still add work beside it); one blocked on the owner does.
   */
  const busyRun = (mission_id: string): number | undefined =>
    consumer
      .taskStates(mission_id)
      .some((r) => !r.final && (r.state === "blocked" || ((r.state === "claimed" || r.state === "running") && !isWatchTask(r.task_id))) && ofCurrentRun(mission_id, r.task_id))
      ? runNow(mission_id)
      : undefined;
  /** The plain words while the mission's run is still running, else null (the chat helper hands nothing out then). */
  const runBusy = (mission_id: string): string | null => {
    const run = busyRun(mission_id);
    return run === undefined ? null : runStillRunningText(run, missionPlainName(missions.get({ mission_id }).mission));
  };

  // ---- the planner's journal ----
  // The planner learns from every mission step (learn/plan_journal.ts): one planner skill per app on this machine, the one that
  // plans, kept outside the skills folder (deleting all learned skills never touches it). Steps of this machine's own minion come through
  // selfProgress, a remote minion's (effibit01) through the fleet bus; a machine that sends no step_try is read from its step results.
  const plannerJournal = ctx.stateDir ? new PlanJournalStore(path.join(ctx.stateDir, "planner")) : null;
  const stepTryHeard = new Set<string>(); // `<task>/<step>` a step_try brought: that task's step results then add nothing for it
  const appOfTask = (task_id: string): { app?: string; app_name?: string; mission_id?: string } => {
    const t = task_id ? taskStore.get(task_id) : null;
    const a = t?.app ?? null;
    const app = typeof a?.["origin"] === "string" ? a["origin"] : typeof a?.["app_id"] === "string" ? a["app_id"] : undefined;
    return { ...(app ? { app } : {}), ...(typeof a?.["name"] === "string" ? { app_name: a["name"] } : {}), ...(t?.mission_id ? { mission_id: t.mission_id } : {}) };
  };
  const recordStepTry = (payload: Record<string, unknown>): void => {
    if (!plannerJournal) return;
    try {
      const t = stepTryFrom(payload, { ...appOfTask(typeof payload["task_id"] === "string" ? payload["task_id"] : ""), nowIso: new Date().toISOString() });
      if (!t) return;
      stepTryHeard.add(`${t.task_id}/${t.step}`);
      plannerJournal.record(t);
    } catch (err) {
      onError(err);
    }
  };
  /** A task's step results into the journal: `heard` steps a step_try already brought are skipped (the owner's confirm passes an empty set). */
  const journalStepResults = (missionId: string, taskId: string, stepResults: StepResult[], heard: Set<string> = stepTryHeard): void => {
    if (!plannerJournal) return;
    try {
      const known = appOfTask(taskId);
      if (!known.app) return;
      const rows = missions.get({ mission_id: missionId }).tasks;
      const p = { mission_id: missionId, task_id: taskId, app: known.app, ...(known.app_name ? { app_name: known.app_name } : {}), nowIso: new Date().toISOString(), heard };
      for (const t of stepTriesFromResults(p, rows, stepResults, isCleanupStep)) plannerJournal.record(t);
    } catch (err) {
      onError(err);
    }
  };

  // ---- planning ----
  // The trust wiring (wireTrustOverlord) owns the modes; fan-out and chat work read them through this late binding so EVERY task body
  // carries the mission's effective mode (the minion cannot learn a mode chosen before any task existed otherwise).
  let modes: Modes | undefined;
  // another machine's learned skills come over the fleet channel (plan/skills_remote.ts; wire_ui_overlord.ts owns the ask, wire_ui_minion.ts the answer).
  // ctx.minionSkills overrides it (tests). The handle is bound late: wireUiOverlord runs after this is built.
  let uiAskSkills: AskSkills | null = null;
  const askSkills: AskSkills = ctx.minionSkills ?? ((node, app) => (uiAskSkills ? uiAskSkills(node, app) : Promise.reject(new Error("the fleet is not ready"))));
  // The planner may assign a step to the main machine: fleet.status plus the overlord's own row
  const planDeps = {
    runOf: runNow,
    busyRun,
    missions,
    get modes() {
      return modes;
    },
    fleetStatus: planningFleetStatus({ fleetStatus, hello: () => port.call("core.hello", {}), hasPanes: () => !!ctx.localPanes }),
    tasks,
    // The planner sees each machine's working skills (name, inputs, goal) for the mission's apps
    // a machine that does not answer is left out and the owner is told so once, in plain words (the plan goes on without its skills)
    appAbilities: (p: Parameters<NonNullable<PlanTurnDeps["appAbilities"]>>[0]) =>
      collectAppAbilities(
        overlordAskSkills({ isSelf: async (node: string) => node === "overlord" || node === (await getSelfId()), local: (app) => nodeLearnSkillCard(app), remote: askSkills }),
        {
          ...(ctx.abilitiesTimeoutMs ? { timeoutMs: ctx.abilitiesTimeoutMs } : {}),
          onSilent: (m) => {
            if (p.mission_id && ctx.stateDir) void postMissionChatLine(ctx.stateDir, p.mission_id, `I could not ask ${m.name || m.node_id} what it has learned (it did not answer), so I planned this without its saved skills.`).catch(() => {});
          },
        },
      )(p),
    // A failed plan's reason goes into the mission's chat history, once
    say: async (mission_id: string, text: string) => {
      if (ctx.stateDir) await postMissionChatLine(ctx.stateDir, mission_id, text);
    },
    // The planner reads its own lessons for the mission's apps, and a started step carries how its app showed it done before
    plannerLessons: (apps: string[]) => plannerJournal?.lessonsFor(apps) ?? [],
    // The owner's Agent Chat instructions for the mission reach the planner, and are kept as owner lessons.
    // Every chat is its own file under <state>/assist-chats/; the one reader also reads an assist.json not moved yet.
    ownerNotes: (mission_id: string) => {
      if (!ctx.stateDir) return [];
      try {
        return ownerChatNotes(readAssistChatsSync(ctx.stateDir), mission_id);
      } catch {
        return [];
      }
    },
    rememberOwner: (apps: string[], said: { changes: string[]; notes: string[] }) => {
      const items = [...said.changes.map((text) => ({ text, from: "change" as const })), ...said.notes.map((text) => ({ text, from: "chat" as const }))];
      for (const app of apps) plannerJournal?.rememberOwner(app, items);
    },
    learnedShows: (app: string, step: { instruction: string; goal?: string; done_when?: string }) => plannerJournal?.learnedShows(app, step) ?? [],
  };
  /** True when every planned row carries a card (a version-gate fallback strips card/after, so those run as steps). */
  const isCardsPlan = (missionId: string): boolean => {
    const { tasks: rows } = missions.get({ mission_id: missionId });
    return rows.length > 0 && rows.every((r) => Boolean((r as { card?: unknown }).card));
  };
  /** Effective mode for sequence approval: cards ask only in Apprentice (advisor); steps ask in every mode. */
  const needsPlanApproval = (missionId: string): boolean => {
    if (!isCardsPlan(missionId)) return true;
    const { mission } = missions.get({ mission_id: missionId });
    const mode = modes?.effective(missionId) ?? (mission as { mode?: string | null }).mode;
    return mode === "advisor";
  };
  /** The chat's one plan card of the mission's current plan revision (machines by name: planning read the fleet just before). */
  const postPlanCard = (missionId: string): void => {
    const { mission, tasks: rows } = missions.get({ mission_id: missionId });
    const machines = planMachines();
    ctx.chatApprovals?.postPlan?.({
      mission_id: missionId,
      revision: mission.plan_revision,
      title: mission.name || mission.objective || mission.text,
      steps: [...rows].sort((a, b) => a.step_no - b.step_no),
      changes: ownerChangesOf(mission.text),
      ...(Object.keys(machines).length > 0 ? { machines } : {}),
    });
  };
  const planAndPost = async (missionId: string): Promise<void> => {
    const runTurn = ctx.runTurn;
    if (!runTurn) return;
    const out = await planMission({ ...planDeps, runTurn, planned_by: "overlord" }, missionId);
    if (out.state !== "planned") return;
    if (!needsPlanApproval(missionId)) {
      await missionStart(planDeps, { mission_id: missionId, by: "overlord" });
      return;
    }
    if (ctx.chatApprovals?.postPlan) {
      await getSelfId().catch(() => "");
      postPlanCard(missionId); // the re-plan card names machines too (not "Machine: n-local" on Ryzen)
    }
  };
  /**
   * Start on a planned mission shows the plan as the chat's one plan card (kept if one for this revision already waits, else posted)
   * and waits for its Approve. False when nothing was asked: not planned, Operator/Supervisor cards mission, or no chat to ask in.
   */
  const askPlanApproval = (missionId: string): boolean => {
    const { mission } = missions.get({ mission_id: missionId });
    if (mission.state !== "planned") return false;
    if (!needsPlanApproval(missionId)) return false;
    const chat = ctx.chatApprovals;
    if (!chat?.postPlan) return false;
    const waiting = chat.messages().some((m) => m.approval.kind === "plan" && m.approval.mission_id === missionId && m.approval.revision === mission.plan_revision && m.approval.state === "pending");
    if (!waiting) postPlanCard(missionId);
    return true;
  };
  /**
   * Set an ended mission (done, or stopped) up again: the SAME mission goes back to draft (no copy), keeping its objective, apps and
   * earlier reports. The run is counted at once, so the next plan and its task keys already know it.
   */
  const startRerun = async (missionId: string, by: string | undefined) => {
    const r = await missions.rerun({ mission_id: missionId, by });
    // counted now (the next plan and its task keys need the new run at once); the poll will see the same move on the ledger and must not count it again
    runsOf.set(missionId, runNow(missionId) + 1);
    preCounted.set(missionId, (preCounted.get(missionId) ?? 0) + 1);
    return r;
  };
  ctx.chatApprovals?.setPlanHandler?.(async ({ mission_id, decision, by, note }) => {
    const actor = by ? humanActor(by) : "owner";
    if (decision === "approve") {
      await missionStart(planDeps, { mission_id, by: actor, plan_approved: true });
      return;
    }
    if (decision === "change") {
      const cur = missions.get({ mission_id }).mission;
      await missions.update({ mission_id, text: `${cur.text}\n\nOwner change: ${note ?? ""}`.trim(), by: actor });
      await planAndPost(mission_id);
      return;
    }
    await missions.archive({ mission_id, by: actor, reason: "cancelled by owner" });
  });
  const planningRun = new Set<string>(); // missions whose new run is being planned now: one plan card, however often it is asked
  /**
   * The owner asked in the mission's chat for a (new) run: never a direct assign. A run still running is refused in plain words;
   * an ended mission is set up again and planned, a draft is planned, a planned one shows its plan card: the run starts when the owner
   * approves that card in the mission's chat (setPlanHandler -> missionStart).
   */
  const planRun = async (mission_id: string, by?: string): Promise<{ said: string }> => {
    const actor = by ? humanActor(by) : "owner";
    const { mission } = missions.get({ mission_id });
    const name = missionPlainName(mission);
    const busy = runBusy(mission_id);
    if (busy) return { said: busy };
    if (mission.state === "running" || mission.state === "blocked") return { said: runStillRunningText(runNow(mission_id), name) };
    if (mission.state === "judging") return { said: `Run ${runNow(mission_id)} of ${name} is being judged now; ask again when it has ended.` };
    const autoCards = (mission as { plan_style?: string }).plan_style === "cards" && (modes?.effective(mission_id) ?? (mission as { mode?: string | null }).mode) !== "advisor";
    const planning = (): { said: string } => ({
      said: autoCards
        ? `I am planning run ${runNow(mission_id)} of ${name}; it will start once the plan is ready.`
        : `I am planning run ${runNow(mission_id)} of ${name}; its plan card will be in this chat. The run starts when you approve it.`,
    });
    if (planningRun.has(mission_id)) return planning();
    if (mission.state === "planned") {
      if (!needsPlanApproval(mission_id)) {
        await missionStart(planDeps, { mission_id, by: actor });
        return { said: `Run ${runNow(mission_id)} of ${name} started.` };
      }
      askPlanApproval(mission_id); // the plan card of this revision, posted once
      return { said: `The plan of ${name} is in this chat. The run starts when you approve it.` };
    }
    if (mission.state === "done" || mission.state === "failed") await startRerun(mission_id, actor);
    planningRun.add(mission_id);
    planAndPost(mission_id).catch(onError).finally(() => planningRun.delete(mission_id));
    return planning();
  };

  // ---- "run mission X again" asked by an agent (its tool puts mission_rerun_requested on the ledger) ----
  let rerunRequests: Array<{ request_id: string; mission: string; in_mission?: string }> = [];
  const rerunHandled = new Map<string, number>(); // request_id -> when it was handled (ms); an answer older than a day is forgotten (M10)
  /**
   * Each request is answered once (mission_rerun_done goes on the ledger first, so a restart that replays it does not set the mission up
   * twice). The mission is found by id, else by name or objective (exactly, else when only one contains the words).
   */
  const handleRerunRequests = async (): Promise<void> => {
    const requests = rerunRequests;
    rerunRequests = [];
    const say = async (mission_id: string | undefined, text: string): Promise<void> => {
      if (mission_id && ctx.stateDir) await postMissionChatLine(ctx.stateDir, mission_id, text).catch(onError);
    };
    const label = (m: { name?: string; objective?: string | null; text?: string }): string => (m.name || m.objective || m.text || "this mission").slice(0, 80);
    for (const r of requests) {
      if (rerunHandled.has(r.request_id)) continue;
      rerunHandled.set(r.request_id, Date.now());
      await b.append([{ kind: "mission_rerun_done" as LedgerAppendEventInput["kind"], payload: { request_id: r.request_id }, sensitivity: "internal" }]).catch(onError);
      const want = r.mission.trim().toLowerCase();
      const all = missions.list({}).missions;
      const same = (v: string | null | undefined): boolean => !!v && v.trim().toLowerCase() === want;
      let hits = all.filter((m) => m.mission_id === r.mission.trim() || same(m.name));
      if (hits.length === 0) hits = all.filter((m) => same(m.objective) || same(m.text));
      if (hits.length === 0) hits = all.filter((m) => want.length >= 3 && [m.name, m.objective].some((v) => !!v && v.toLowerCase().includes(want)));
      if (hits.length > 1) {
        // an ended one wins when only one of them has ended; otherwise the owner is asked to name it
        const ended = hits.filter((m) => m.state === "done" || m.state === "failed");
        if (ended.length === 1) hits = ended;
      }
      if (hits.length !== 1) {
        await say(r.in_mission, hits.length === 0 ? `I could not find a mission called "${r.mission}" to run again.` : `More than one mission fits "${r.mission}", so I did not run any again. Tell me which one by its full name.`);
        continue;
      }
      const m = hits[0]!;
      if (m.state !== "done" && m.state !== "failed") {
        await say(m.mission_id, `I cannot run "${label(m)}" again: it is not finished (it is ${m.state === "blocked" ? "waiting" : m.state}). Only a finished or stopped mission can be run again.`);
        continue;
      }
      try {
        await startRerun(m.mission_id, "overlord");
        const autoCards = (m as { plan_style?: string }).plan_style === "cards" && (modes?.effective(m.mission_id) ?? (m as { mode?: string | null }).mode) !== "advisor";
        await say(
          m.mission_id,
          autoCards
            ? `Setting "${label(m)}" up again for a new run. I plan it with the skills learned last time and start it once ready.`
            : `Setting "${label(m)}" up again for a new run. I plan it with the skills learned last time and ask you to approve the plan once.`,
        );
        planAndPost(m.mission_id).catch(onError);
      } catch (err) {
        onError(err);
        await say(m.mission_id, `I could not set "${label(m)}" up again: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };

  /** A ledger event (own or a minion's): run counts, the run of each new task, rerun requests and their answers. */
  const apply = (ev: MissionLedgerEvent): void => {
    const q = (ev.payload ?? {}) as Record<string, unknown>;
    const mid = typeof q.mission_id === "string" ? q.mission_id : "";
    // An ended mission set up again starts its next run
    if (ev.kind === "mission_state_change" && mid && q.to === "draft" && (q.from === "done" || q.from === "failed")) {
      const pre = preCounted.get(mid) ?? 0;
      if (pre > 0) preCounted.set(mid, pre - 1);
      else runsOf.set(mid, runNow(mid) + 1);
    }
    if ((ev.kind === "task_assigned" || ev.kind === "task_created") && mid && typeof q.task_id === "string" && !taskRun.has(q.task_id)) taskRun.set(q.task_id, runNow(mid));
    if (ev.kind === "mission_rerun_requested" && typeof q.request_id === "string" && typeof q.mission === "string") {
      rerunRequests.push({ request_id: q.request_id, mission: q.mission, ...(typeof q.in_mission === "string" ? { in_mission: q.in_mission } : {}) });
    }
    if (ev.kind === "mission_rerun_done" && typeof q.request_id === "string") rerunHandled.set(q.request_id, Date.now());
  };
  /** M10: a rerun answer older than a day is forgotten. */
  const trim = (): void => {
    const dayAgo = Date.now() - 24 * 3600 * 1000;
    for (const [id, at] of [...rerunHandled]) if (at < dayAgo) rerunHandled.delete(id);
  };

  return {
    getSelfId,
    selfId: (): string => selfId,
    rememberNames,
    machineName,
    planMachines,
    primeNames,
    runNow,
    runOfTask,
    ofCurrentRun,
    isWatchTask,
    busyRun,
    runBusy,
    plannerJournal,
    appOfTask,
    recordStepTry,
    journalStepResults,
    planDeps,
    setModes: (m: Modes | undefined): void => void (modes = m),
    setAskSkills: (a: AskSkills): void => void (uiAskSkills = a),
    planAndPost,
    askPlanApproval,
    startRerun,
    planRun,
    handleRerunRequests,
    apply,
    trim,
  };
}

/**
 * Scenario 6 / spec 011 decision 6: a capability gap -> ONE build task for the minion that hit it (gap handler), its change.propose -> the
 * changes service (fleet.db, shared with the fleet memory), the owner's approve -> change_decided -> rollout (mission_change, push to the
 * mission's minions, re-issue the waiting task).
 */
export function createOverlordGaps(b: OverlordBase, d: { chatTasks: ChatTasksPort; projection: KanbanProjection }) {
  const { ctx, port, onError, taskStore } = b;
  const fleet = { send: (msg: { kind: string; to: string; payload: unknown }) => port.call("fleet.send", msg) };
  const openGaps = new Map<string, { mission_id: string; task_id: string }>(); // minion node id -> gap it builds for
  const changes = wireChangesOverlord({
    port,
    append: b.append,
    onError,
    ...(ctx.stateDir ? { stateDir: ctx.stateDir } : {}),
    gapOf: (minion) => openGaps.get(minion.replace(/^minion:/, "")),
  });
  const gap = createGapHandler({ append: b.append, tasks: d.chatTasks, fleet, now: Date.now });
  const gapsRaised = new Set<string>(); // task ids that already have their mission_capability_gap
  let candidates: TaskBlockedGap[] = [];
  const rollout = createRollout({ fleetmem: { store: changes.memory, fleet }, tasks: d.chatTasks, append: b.append, fleet });

  /** One of the overlord's own ledger events (a minion's replicated copy never raises a gap or rolls a change out). */
  const apply = (ev: MissionLedgerEvent): void => {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (ev.kind === "mission_capability_gap" && typeof p.task_id === "string") {
      gapsRaised.add(p.task_id);
      if (typeof p.minion === "string" && typeof p.mission_id === "string") openGaps.set(p.minion, { mission_id: p.mission_id, task_id: p.task_id });
    }
    if (ev.kind === "task_blocked" && p.block_reason === "capability_gap" && typeof p.task_id === "string") {
      const t = taskStore.get(p.task_id);
      const mission_id = typeof p.mission_id === "string" ? p.mission_id : t?.mission_id;
      if (mission_id) {
        const run = taskStore.runs(p.task_id).find((r) => r.run_id === p.run_id);
        const card = Object.values(d.projection.board(mission_id).columns).flat().find((c) => c.task_id === p.task_id);
        const minion = run?.claimed_by ?? (t?.assignee.startsWith("minion:") ? t.assignee.slice("minion:".length) : undefined) ?? card?.minion ?? undefined;
        candidates.push({ task_id: p.task_id, mission_id, need: typeof p.detail === "string" ? p.detail : "", ...(typeof p.run_id === "string" ? { run_id: p.run_id } : {}), ...(minion ? { minion } : {}) });
      }
    }
    if (ev.kind === "change_decided" && typeof p.proposal_id === "string") {
      // Not awaited: the rollout waits for the minions' reports (up to 60 s) before it re-issues the task.
      void rollout
        .onChangeDecided({
          proposal_id: p.proposal_id,
          tier: typeof p.tier === "string" ? p.tier : "T1",
          decision: p.decision === "approved" ? "approved" : "rejected",
          decided_by: typeof p.decided_by === "string" ? p.decided_by : "owner",
          ...(typeof p.mission_id === "string" ? { mission_id: p.mission_id } : {}),
          ...(typeof p.task_id === "string" ? { task_id: p.task_id } : {}),
          ...(typeof p.note === "string" ? { note: p.note } : {}),
          ...(typeof p.version === "number" ? { version: p.version } : {}),
        })
        .catch(onError);
    }
  };
  /** After a batch (a replay has seen the mission_capability_gap that followed an old block): one gap per task. */
  const raise = async (): Promise<void> => {
    const found = candidates;
    candidates = [];
    for (const c of found) {
      if (gapsRaised.has(c.task_id)) continue;
      gapsRaised.add(c.task_id);
      if (c.minion) openGaps.set(c.minion, { mission_id: c.mission_id, task_id: c.task_id });
      await gap.onTaskBlocked(c).catch(onError);
    }
  };
  /** M10: only the gaps of missions still in memory stay known. */
  const trim = (held: Set<string>): void => {
    for (const t of [...gapsRaised]) {
      const m = taskStore.get(t)?.mission_id;
      if (!m || !held.has(m)) gapsRaised.delete(t);
    }
  };
  return { changes, rollout, fleet, apply, raise, trim };
}
