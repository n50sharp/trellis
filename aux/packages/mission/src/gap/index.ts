// T148 capability gap handler (spec 011 design decision 6, scenarios 3 and 4; E36-S16).
// A planning-time gap (a plan step no minion can do) or a task-time gap (task_blocked capability_gap) raises ONE
// mission_capability_gap event (deduped per mission+task, or mission+need for planning), asks ONE agent to build
// the change (a new task: the minion that hit it, or the overlord's own agent for a planning gap) and leaves the
// waiting task blocked with reason needs_change. T149 re-issues the task after the change is decided.
import type { ChatFleetPort, ChatTasksPort } from "../chat/api.ts";
import type { AppendFn } from "../store/api.ts";

export interface GapDeps {
  append: AppendFn;
  tasks: Pick<ChatTasksPort, "create" | "get">;
  fleet: ChatFleetPort;
  now: () => number;
  /** Assignee of build tasks for planning gaps (the overlord's own agent). Default "capability:overlord" (assignees are minion:<id> or capability:<c>). */
  overlord?: string;
}

export interface TaskBlockedGap {
  task_id: string;
  mission_id: string;
  /** The need in plain words (the task.blocked detail). */
  need: string;
  run_id?: string;
  /** The minion node that hit the gap, e.g. "ryzen" or "minion:ryzen". */
  minion?: string;
}

export interface GapHandler {
  onTaskBlocked(ev: TaskBlockedGap): Promise<boolean>;
  onPlanGap(mission_id: string, gap: { step?: number; need: string }): Promise<boolean>;
}

export function buildInstruction(need: string, mission_id: string): string {
  return `build the change that closes this gap: ${need}; write the skill (an app driver skill if the gap is an app), then call change_propose with mission_id ${mission_id}`;
}

const node = (m: string): string => m.replace(/^minion:/, "");

export function createGapHandler(deps: GapDeps): GapHandler {
  const seen = new Set<string>();
  const raise = async (mission_id: string, key: string, assignee: string, need: string, extra: Record<string, unknown>): Promise<boolean> => {
    if (seen.has(key)) return false;
    seen.add(key);
    const payload: Record<string, unknown> = { mission_id, need, ...extra };
    await deps.append([{ kind: "mission_capability_gap" as never, payload, sensitivity: "internal" } as never]);
    await deps.tasks.create({
      idempotency_key: `${mission_id}/gap/${key}`,
      title: `${mission_id}: build the change that closes this gap`.slice(0, 120),
      // No mission_id and no app: the minion's mission hook needs an app and gives only pane_* tools; the build agent
      // needs its full toolset (change_propose), so this is an ordinary task and the mission id is in the text.
      body: buildInstruction(need, mission_id),
      assignee,
    });
    return true;
  };
  const overlord = deps.overlord ?? "capability:overlord";
  return {
    async onTaskBlocked(ev) {
      const t = deps.tasks.get(ev.task_id);
      const raw = ev.minion ?? t?.minion ?? (t?.assignee.startsWith("minion:") ? t.assignee : undefined);
      const m = raw ? node(raw) : undefined;
      const fresh = await raise(ev.mission_id, `${ev.mission_id}/task:${ev.task_id}`, m ? `minion:${m}` : overlord, ev.need, {
        task_id: ev.task_id,
        source: "task",
        ...(m ? { minion: m } : {}),
      });
      if (fresh) {
        // The ledger event the kanban projects (task_blocked), landing after the minion's capability_gap one.
        await deps.append([
          {
            kind: "task_blocked" as never,
            payload: { task_id: ev.task_id, run_id: ev.run_id ?? "", block_reason: "needs_change", detail: ev.need, mission_id: ev.mission_id },
            sensitivity: "internal",
          } as never,
        ]);
      }
      return fresh;
    },
    async onPlanGap(mission_id, gap) {
      return raise(mission_id, `${mission_id}/plan:${gap.need}`, overlord, gap.need, { source: "planning" });
    },
  };
}
