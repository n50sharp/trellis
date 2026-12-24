// The real service behind the overlord's /mission/ web router (list, create, plan, plan edit, start, continue, stop, archive, rerun,
// setup edits, delete, clean-up), the owner's attached tabs that follow a step of the main machine, and the overlord's leftovers
// clean-up. Specs: specs/009-missions/tasks.md sprint 10 wave 0 (API shapes); spec.md decisions 1 and 10; docs/spec/05-design.md 3.5.
// Split out of startOverlord in v1.2.0 N17 (same behaviour).

import { atomicWriteJsonSync } from "@trellis/aux-sdk";
import { randomUUID } from "node:crypto";

import type { LedgerAppendEventInput } from "@trellis/aux-sdk";
import { MissionWebError, type Mission, type MissionFields, type MissionRecord, type MissionState, type MissionWebService, type WebPlanStep } from "../../mission/src/index.ts";
import type { WorkRequest } from "../../mission/src/assist/index.ts";
import { createCleanupRemote } from "../../mission/src/cleanup/index.ts";
import type { KanbanProjection } from "../../mission/src/kanban/project.ts";
import { onlineMinions, planEdit, missionStart, takeWork as takeWorkTask } from "../../mission/src/plan/index.ts";
import { APPROVAL_REFUSAL, QUESTION_REFUSAL, continueBlocked, continueText } from "../../mission/src/plan/resume.ts";
import { setCleanupOut } from "./cleanup_hook.ts";
import { bindCleanup, type LocalMissionRunner } from "./missions.ts";
import type { OverlordBase, OverlordPlan } from "./overlord_plan.ts";
import { loginOf, type OverlordJudge } from "./overlord_judge.ts";
import type { OverlordChat } from "./overlord_chat.ts";

/** Any failure of a web call as the router answers it: a MissionWebError as it is, else its code (E_BAD_REQUEST when none) and message. */
export function webErr(err: unknown): never {
  if (err instanceof MissionWebError) throw err;
  const code = (err as { code?: unknown })?.code;
  throw new MissionWebError(typeof code === "string" ? code : "E_BAD_REQUEST", err instanceof Error ? err.message : String(err));
}

const guarded = async <T,>(fn: () => Promise<T> | T): Promise<T> => {
  try {
    return await fn();
  } catch (err) {
    return webErr(err);
  }
};

/**
 * The store's mission as the web service names it. MissionRecord (web/types.ts) types objective as text and time_window without null;
 * the store keeps null for both when none was given, and the page reads null as empty. One assertion where the two shapes meet.
 */
const record = <M extends Mission>(m: M): M & MissionRecord => m as M & MissionRecord;
const recorded = <R extends { mission: Mission }>(r: R): R & { mission: MissionRecord } => r as R & { mission: MissionRecord };
/** The page's setup edits as the store takes them (the page's time_window may be null; the store's type leaves null out). */
const storeInput = <I extends { fields?: unknown }>(input: I): Omit<I, "fields"> & { fields?: MissionFields } => input as Omit<I, "fields"> & { fields?: MissionFields };

// ---- the owner's attached tabs and the main machine's own steps ------------------------------------------------

/** The node's selected mission, which attached browser tabs join (wire_services.ts bindBrowserTabMission sets it on `web`). */
interface TabSelection {
  get(): { id: string; name: string } | null;
  select(missionId: string | null): Promise<void>;
}

/**
 * A mission's agent meets only its own mission's attached tabs. On a minion the tabs join the mission that runs there; on the main
 * machine they followed the mission picked on the Operation page, so a step of any other mission saw an empty pane_list. While a step runs
 * here the tabs join its mission (the latest step wins, as on a minion); the owner's pick is remembered and applies when the steps end.
 * A pane the owner took over stays refused: that is its lease, not this selection.
 */
export function createStepTabs(onError: (err: unknown) => void) {
  let real: TabSelection | undefined;
  let pick: string | null | undefined; // the owner's last pick on the page; undefined: the page has not said
  const steps: Array<{ mission_id: string }> = [];
  const select = async (id: string | null): Promise<void> => {
    try {
      await real?.select(id);
    } catch (err) {
      onError(err);
    }
  };
  const selection: TabSelection = {
    get: () => real?.get() ?? null,
    async select(id) {
      pick = id;
      if (steps.length === 0) await real?.select(id);
    },
  };
  return {
    /** Puts `selection` on the web service: what is assigned there later is the node's real selection, reached through the step hold. */
    guard(web: object): void {
      Object.defineProperty(web, "selection", { configurable: true, enumerable: true, get: () => (real ? selection : undefined), set: (v: TabSelection) => void (real = v) });
    },
    /** A step of `mission_id` starts here. Returns the end of that step. */
    async hold(mission_id: string): Promise<() => Promise<void>> {
      const step = { mission_id };
      steps.push(step);
      await select(mission_id);
      return async () => {
        steps.splice(steps.indexOf(step), 1);
        const next = steps.length > 0 ? steps[steps.length - 1]!.mission_id : pick;
        if (next !== undefined) await select(next);
      };
    },
  };
}

// ---- the web service -------------------------------------------------------------------------------------------

export type OverlordWeb = ReturnType<typeof createOverlordWeb>;

export function createOverlordWeb(b: OverlordBase, d: { plan: OverlordPlan; judge: OverlordJudge; chat: OverlordChat; projection: KanbanProjection; local: LocalMissionRunner | null }) {
  const { ctx, port, onError, missions, tasks, taskStore, consumer } = b;
  const { plan, judge, chat } = d;
  // Without this hook the store drops CreateParams.mode (v132-design.md f16). Only a create that names a mode records a
  // mission_mode_set; the others keep reading the configured default. `modes` is bound by missions.ts before any request.
  missions.modeInit = async (id, p) => {
    if (p.mode) await plan.planDeps.modes!.init(id, p);
  };
  /** An attached tab of the owner's own browser (the add-on names its panes x-<n>-...): a mission's stop or archive never closes one. */
  const isAttachedTabPane = (pane_id: string): boolean => /^x-\d+-/.test(pane_id);
  const web: MissionWebService & {
    missionStatus(missionId: string): { task_states: ReturnType<typeof consumer.taskStates>; findings: ReturnType<typeof consumer.findings> };
    runBusy: typeof plan.runBusy;
    planRun: typeof plan.planRun;
    missionAct: typeof chat.missionAct;
    missionName: typeof chat.missionName;
    missionMachine: typeof chat.missionMachine;
    liveMissions: typeof chat.liveMissions;
    missionOnNode: typeof chat.missionOnNode;
    openMissions: typeof chat.openMissions;
    missionLineNames: typeof chat.missionLineNames;
  } = {
    listMissions: (opts) => missions.list(opts?.includeArchived ? { includeArchived: true } : {}).missions.map((m) => record(judge.withBlock(m))),
    createMission: (input, actor) =>
      guarded(async () => {
        const created = await missions.create({ text: input.text, name: input.name, fields: storeInput(input).fields, mode: input.mode, by: actor });
        // Spec 009: create -> the overlord agent plans (mission_planned) -> owner reviews -> start. Fire and forget.
        plan.planAndPost(created.mission.mission_id).catch(onError);
        return recorded(created);
      }),
    getPlan(missionId) {
      try {
        const { mission, tasks: rows } = missions.get({ mission_id: missionId });
        const steps = [...rows].sort((x, y) => x.step_no - y.step_no) as WebPlanStep[];
        return { mission: record(judge.withBlock(mission)), plan: mission.plan_revision > 0 ? { mission_id: missionId, revision: mission.plan_revision, steps } : null };
      } catch (err) {
        if ((err as { code?: unknown })?.code === "E_NOT_FOUND") return null;
        return webErr(err);
      }
    },
    /** Task states and the latest findings, for the Mission agent's brief. */
    missionStatus: (missionId) => ({ task_states: consumer.taskStates(missionId), findings: consumer.findings(missionId).slice(-8) }),
    editPlan: (input, actor) =>
      guarded(async () => {
        // The page's step may leave app_origin out; the planner's PlanStep requires it. One assertion where the two shapes meet.
        const steps = input.steps.map(({ step_no: _n, app_id: _a, task_id: _t, ...rest }) => rest) as Parameters<typeof planEdit>[1]["steps"];
        const r = await planEdit(plan.planDeps, { mission_id: input.mission_id, steps, by: actor });
        return { revision: r.revision, plan: { mission_id: input.mission_id, revision: r.revision, steps: r.steps } };
      }),
    startMission: (missionId, actor) =>
      guarded(async () => {
        // Sequence approval rule (design 8.4, 8.5): steps ask in every mode; cards ask only in Apprentice (advisor) —
        // Operator/Supervisor start at once. With no chat to ask in, Start starts as before.
        if (plan.askPlanApproval(missionId)) return { mission_id: missionId, state: "planned" as const, task_ids: [], awaiting_plan_approval: true };
        const r = await missionStart(plan.planDeps, { mission_id: missionId, by: actor });
        return { mission_id: missionId, state: r.state as MissionState, task_ids: r.steps.map((s) => s.task_id) };
      }),
    /** A chat instruction becomes mission work: ONE task on the machine under the mission (a draft or planned mission starts running). */
    takeWork: (input: { mission_id: string; node: string; machine_name: string; request: WorkRequest; by?: string; nonce?: string }) =>
      guarded(() =>
        takeWorkTask(plan.planDeps, {
          mission_id: input.mission_id,
          assignee: `minion:${input.node}`,
          machine_name: input.machine_name,
          instruction: input.request.instruction,
          ...(input.request.steps ? { steps: input.request.steps } : {}),
          ...(input.request.watch ? { watch: input.request.watch } : {}),
          ...(input.request.report_when ? { report_when: input.request.report_when } : {}),
          by: input.by ?? "owner",
          nonce: input.nonce ?? randomUUID().slice(0, 8),
        }),
      ),
    /** A watch alert is a finding of the mission (the mission agent's brief lists it). */
    async recordFinding(input) {
      const finding_id = `f_${randomUUID().slice(0, 12)}`;
      const payload = { mission_id: input.mission_id, task_id: input.task_id, finding_id, text: input.text, evidence_refs: [] };
      const receipts = await b.append([{ kind: "mission_finding" as LedgerAppendEventInput["kind"], payload, sensitivity: "internal" }]);
      // the poll applies the ledger event too (the insert is idempotent by finding_id); apply now so the brief shows it at once
      consumer.apply({ seq: receipts?.[0]?.seq ?? 0, event_id: receipts?.[0]?.event_id ?? finding_id, kind: "mission_finding", payload });
      return { finding_id };
    },
    /** Stop a chat job's task on its machine. */
    async cancelWorkTask(task_id, node) {
      const { isSelf } = await judge.taskCanceller("the owner said stop");
      if (isSelf(node)) await d.local?.cancelTask(task_id).catch(onError);
      else await port.call("fleet.send", { kind: "task.cancel", to: node, payload: { task_id, reason: "the owner said stop" } }).catch(onError);
      // The watch is over: close its task as done so the mission can move on to judging (while it ran the task stayed running).
      const t = taskStore.get(task_id);
      const openRun = taskStore.runs(task_id).filter((r) => r.state !== "ended").pop();
      if (t && t.mission_id && t.state !== "done") {
        await tasks.record("task_result", { task_id, ...(openRun ? { run_id: openRun.run_id } : {}), mission_id: t.mission_id, outcome: "done", text: "The watch ended." }).catch(onError);
      }
    },
    /** Continue a mission blocked by a cap or an error: the same task goes back to the same machine, from the step it stopped at. */
    continueMission: (missionId, actor) =>
      guarded(async () => {
        const { mission } = missions.get({ mission_id: missionId });
        const block = judge.blockFor(mission);
        if (!block) throw new MissionWebError("E_CONFLICT", "This mission is not blocked: there is nothing to continue.");
        if (block.kind === "approval") throw new MissionWebError("E_CONFLICT", APPROVAL_REFUSAL);
        if (block.kind === "question") throw new MissionWebError("E_CONFLICT", QUESTION_REFUSAL); // R155: the step still runs; the owner answers in the chat
        const old = taskStore.get(block.task_id);
        if (!old) throw new MissionWebError("E_CONFLICT", "Nothing to continue: the task that stopped is gone.");
        const r = await continueBlocked(
          { tasks },
          { mission_id: missionId, ...(mission.name ? { mission_name: mission.name } : {}), block, task: { task_id: old.task_id, title: old.title, assignee: old.assignee, body: old.body, app: old.app }, nonce: randomUUID().slice(0, 8) },
        );
        judge.markTakenOver(old.task_id, mission.state === "failed" ? missionId : undefined);
        const machine = await plan.machineName(r.node);
        await missions.transition({ mission_id: missionId, to: "running", reason: continueText(loginOf(actor), r.step, machine), by: actor });
        return { mission_id: missionId, state: "running" as const, task_id: r.task_id, node: r.node, step: r.step, steps: r.steps };
      }),
    stopIfOpen: judge.stopIfOpen, // R155
    ownerConfirm: chat.ownerConfirm, // v1.1.1 D19 (R195)
    runBusy: plan.runBusy, // D12
    planRun: plan.planRun, // D12
    missionAct: chat.missionAct, // D14
    missionName: chat.missionName, // D14
    missionMachine: chat.missionMachine, // D14
    liveMissions: chat.liveMissions, // D14
    missionOnNode: chat.missionOnNode, // D14
    openMissions: chat.openMissions, // D18
    missionLineNames: chat.missionLineNames, // D18
    /** Stop a running or blocked mission: it ends failed with the reason; the end push closes its panes (applyEvent sees the end state). */
    stopMission: (missionId, actor) => guarded(() => judge.stopMission(missionId, actor)),
    archiveMission: (missionId, actor) =>
      guarded(async () => {
        const by = actor || "overlord";
        const { mission } = missions.get({ mission_id: missionId });
        const reason = `archived by ${by}`;
        // A mission that already ended may still have a task out (a turn that never came back, a queued one): archiving ends them for good
        const { isSelf, cancelAll } = await judge.taskCanceller(reason, by);
        await cancelAll(missionId);
        if (mission.state === "running") {
          const closedPanes = new Set<string>();
          for (const card of Object.values(d.projection.board(missionId).columns).flat()) {
            if (!card.pane_id || closedPanes.has(card.pane_id)) continue;
            closedPanes.add(card.pane_id);
            // A tab the owner attached is theirs: archiving never closes it (the mission's own windows close with the end push)
            if (isAttachedTabPane(card.pane_id)) continue;
            if (isSelf(card.minion)) {
              await ctx.localPanes?.close(card.pane_id, "mission_archived").catch(onError);
            } else {
              const close_app = { mission_id: missionId, pane_id: card.pane_id, by };
              await port
                .call("fleet.send", { kind: "terminal.run", to: card.minion!, payload: { request_id: `arch_${randomUUID().slice(0, 12)}`, command: "close_app", approved_by: by, close_app } })
                .catch(onError);
            }
          }
          await missions.transition({ mission_id: missionId, to: "failed", reason, by });
        }
        return recorded(await missions.archive({ mission_id: missionId, by, reason: "archived by user" }));
      }),
    /** Set an ended mission up again and plan it again for a new run (the owner approves the new plan once, in chat). */
    rerunMission: (missionId, actor) =>
      guarded(async () => {
        const r = await plan.startRerun(missionId, actor);
        plan.planAndPost(missionId).catch(onError);
        return recorded(r);
      }),
    // Save the setup page's edits. A planned mission goes back to draft, so the planner runs again (as after create).
    // Saving the setup of an ended mission sets it up again first (the same mission, a new run).
    updateMission: (missionId, input, actor) =>
      guarded(async () => {
        const cur = missions.get({ mission_id: missionId }).mission;
        if (cur.state === "done" || cur.state === "failed") await plan.startRerun(missionId, actor);
        const updated = await missions.update({ mission_id: missionId, ...storeInput(input), by: actor });
        if (updated.mission.state === "draft") plan.planAndPost(missionId).catch(onError);
        return recorded(updated);
      }),
    unarchiveMission: (missionId, actor) => guarded(async () => recorded(await missions.unarchive({ mission_id: missionId, by: actor || "overlord" }))),
    // The real Delete (store drops the mission, the ledger keeps a mission_deleted marker)
    deleteMission: (missionId, actor) => guarded(() => missions.delete({ mission_id: missionId, by: actor || "overlord" })),
    deleteArchivedMissions: (actor) => guarded(() => missions.deleteArchived({ by: actor || "overlord" })),
    cleanupMissions: (input, actor) =>
      guarded(async () => {
        const by = actor || "overlord";
        const keep = new Set(Array.isArray(input?.keep) ? input.keep : []);
        const mission_ids: string[] = [];
        for (const m of missions.list({}).missions) {
          if (m.state === "running" || keep.has(m.mission_id)) continue;
          await missions.archive({ mission_id: m.mission_id, by, reason: "cleanup" });
          mission_ids.push(m.mission_id);
        }
        return { archived: mission_ids.length, count: mission_ids.length, mission_ids };
      }),
  };
  return web;
}

// ---- the overlord's leftovers clean-up -------------------------------------------------------------------------

/**
 * The leftovers finder, the clean-up service behind GET /mission/api/leftovers and POST .../clean, the agent bus handlers, and the
 * sweeper (on start and every 10 minutes): a done mission card whose window is gone clears by itself. A mission is finished only when it is
 * done, failed, archived or gone: planned, running, blocked and judging ones still use their windows.
 */
export function bindOverlordCleanup(b: OverlordBase, d: { plan: OverlordPlan; projection: KanbanProjection; clearedFile: string | null }) {
  const { ctx, port, onError, missions } = b;
  const { projection } = d;
  const unfinishedMissions = (): string[] => missions.list({}).missions.filter((m) => m.state !== "done" && m.state !== "failed").map((m) => m.mission_id);
  // The other machines answer for themselves over the fleet channel the pane actions already use (mission/src/cleanup/remote.ts).
  const remote = createCleanupRemote({
    send: (node, payload) => port.call("fleet.send", { kind: "terminal.run", to: node, payload }),
    unfinished: unfinishedMissions,
    ...(ctx.cleanupTimeoutMs ? { timeoutMs: ctx.cleanupTimeoutMs } : {}),
    machines: async () => {
      const me = await d.plan.getSelfId();
      const online = onlineMinions(await port.call("fleet.status", {})).filter((m) => m.node_id !== me);
      const label = (m: { node_id: string; name?: string }, dup: boolean): string => `${(m.name || m.node_id).replace(/:/g, "-")}${dup ? ` (${m.node_id})` : ""}`;
      return online.map((m) => ({ node: m.node_id, label: label(m, online.filter((o) => (o.name || o.node_id) === (m.name || m.node_id)).length > 1) }));
    },
  });
  // wire_ui_overlord.ts owns the terminal.out subscription and hands the minions' clean-up answers over (cleanup_hook.ts).
  const unsubCleanupOut = setCleanupOut((payload, from) => remote.onOut(payload, from));
  const cleanup = bindCleanup(
    ctx,
    {
      missionRunning: (id) => (id ? unfinishedMissions().includes(id) : unfinishedMissions().length > 0),
      missionName: (id) => missions.list({ includeArchived: true }).missions.find((m) => m.mission_id === id)?.name,
      // A card's window is judged on the machine it belongs to: this machine's own list for a card of the main machine, the
      // minion's own list for a minion's card (a minion that does not answer, or a card with no machine, is never judged).
      cards: async () => {
        const refs = projection.paneRefs();
        const open = new Set(unfinishedMissions());
        const me = refs.some((r) => !open.has(r.mission_id)) ? await d.plan.getSelfId() : "";
        const lives = new Map<string, Promise<Set<string> | null>>();
        return Promise.all(
          refs.map(async (r) => {
            const base = { task_id: r.task_id, mission_id: r.mission_id, pane_id: r.pane_id };
            if (open.has(r.mission_id)) return base; // still in use: never judged (the finder ignores a card of an unfinished mission)
            if (!r.minion) return { ...base, pane_live: null };
            if (me && r.minion === me) return base;
            if (!lives.has(r.minion)) lives.set(r.minion, remote.livePanes(r.minion));
            const live = await lives.get(r.minion)!;
            return { ...base, pane_live: live ? live.has(r.pane_id) : null };
          }),
        );
      },
      liveOf: async (node) => {
        if (!node || node === "overlord" || node === (await d.plan.getSelfId())) return undefined;
        return remote.livePanes(node);
      },
      remotes: () => remote.remotes(),
      // Card window ids Kheira's clean-up dropped stay dropped after a restart (the ledger replay would bring them back).
      clearCardPane: (task_id) => {
        if (projection.clearPaneRef(task_id) && d.clearedFile) atomicWriteJsonSync(d.clearedFile, projection.clearedPaneRefs());
      },
    },
    onError,
  );
  return {
    cleanup,
    close: (): void => {
      cleanup.stop();
      unsubCleanupOut();
      remote.dispose();
    },
  };
}
