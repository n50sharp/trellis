// T104 step 3: edit the plan and fan it out (specs/009-missions/spec.md design decisions 1 and 4, scenarios 1
// and 2; plan.md D2). `mission_planned` holds the plan; while the mission is `planned` the owner may replace its
// steps (mission.plan_edit, a new mission_planned revision, same checks as the planner's reply). mission.start
// creates one E31 task per step (idempotency key `<mission_id>/<step_no>`, body carries mission_id, app_origin and
// instruction), records the step -> task links as a final plan revision and moves the mission to `running`.
// No approval step beyond pressing start. Starting again returns the same task ids (the E31 key dedupes).

import { appFor, missionPlan, type AppRecord, type PlanToolDeps } from "./parse.ts";
import { parsePlanReply, type PlanStep } from "./turn.ts";

/** The E31 queue create call (`FleetTasks.create` from @trellis/fleet/queue fits). */
export interface TasksPort {
  create(p: {
    idempotency_key: string;
    title: string;
    body?: string;
    assignee: string;
    mission_id?: string;
    app?: Record<string, unknown>;
  }): Promise<{ task: { task_id: string }; created: boolean }>;
}

/** What fan-out reads from trust/modes.ts: the assignee's effective mode and resolved allow entries. */
export interface ModesPort {
  effective(mission_id: string, minion?: string): string;
  allow(mission_id: string, minion?: string): unknown[];
}

export interface FanoutDeps extends PlanToolDeps {
  tasks: TasksPort;
  modes?: ModesPort;
}

export interface PlanEditParams {
  mission_id: string;
  steps: Omit<PlanStep, "step_no" | "app_id">[];
  by?: string;
}

export interface StartParams {
  mission_id: string;
  by?: string;
}

export interface StartedStep {
  step_no: number;
  task_id: string;
  created: boolean;
}

/** The idempotency key of a mission step's E31 task. */
export function stepKey(mission_id: string, step_no: number): string {
  return `${mission_id}/${step_no}`;
}

/** mission.plan_edit: replace the steps of a planned mission (a new mission_planned revision). */
export async function planEdit(deps: FanoutDeps, params: PlanEditParams): Promise<{ revision: number; steps: PlanStep[] }> {
  const ctx = await missionPlan(deps, { mission_id: params.mission_id });
  if (ctx.mission.state !== "planned") throw new Error(`mission ${params.mission_id} is ${ctx.mission.state}; only a planned mission can be edited`);
  const parsed = parsePlanReply(JSON.stringify({ steps: params.steps }), ctx);
  if (!parsed.ok) throw new Error(parsed.error);
  const revision = ctx.mission.plan_revision + 1;
  await deps.missions.record("mission_planned", {
    mission_id: params.mission_id,
    revision,
    steps: parsed.steps,
    by: params.by ?? "overlord",
  });
  return { revision, steps: parsed.steps };
}

function appRecord(app: AppRecord | undefined, app_origin: string): Record<string, unknown> {
  if (app && typeof app === "object") return { ...app };
  return { app_id: app_origin, source: "web", origin: app_origin };
}

/** mission.start: one E31 task per planned step, then the mission moves to running. */
export async function missionStart(deps: FanoutDeps, params: StartParams): Promise<{ state: string; steps: StartedStep[] }> {
  const mission_id = params.mission_id;
  const { mission, tasks: rows } = deps.missions.get({ mission_id });
  if (mission.state !== "planned" && mission.state !== "running") {
    throw new Error(`mission ${mission_id} is ${mission.state}; only a planned mission can start`);
  }
  if (rows.length === 0) throw new Error(`mission ${mission_id} has no planned steps`);
  const started: StartedStep[] = [];
  for (const row of [...rows].sort((a, b) => a.step_no - b.step_no)) {
    const app_origin = row.app_origin ?? row.app_id ?? "";
    const minion = row.assignee.startsWith("minion:") ? row.assignee.slice("minion:".length) : undefined;
    const trust = deps.modes
      ? { mode: deps.modes.effective(mission_id, minion), sop_allow: deps.modes.allow(mission_id, minion) }
      : {};
    const res = await deps.tasks.create({
      idempotency_key: stepKey(mission_id, row.step_no),
      title: `${mission_id} step ${row.step_no}: ${row.instruction.slice(0, 80)}`,
      body: JSON.stringify({ mission_id, app_origin, instruction: row.instruction, ...trust }),
      assignee: row.assignee,
      mission_id,
      app: appRecord(appFor(mission.apps, app_origin), app_origin),
    });
    started.push({ step_no: row.step_no, task_id: res.task.task_id, created: res.created });
  }
  if (mission.state === "planned") {
    const ids = new Map(started.map((s) => [s.step_no, s.task_id]));
    await deps.missions.record("mission_planned", {
      mission_id,
      revision: mission.plan_revision + 1,
      steps: rows.map((r) => ({
        step_no: r.step_no,
        instruction: r.instruction,
        assignee: r.assignee,
        ...(r.app_origin ? { app_origin: r.app_origin } : {}),
        ...(r.app_id ? { app_id: r.app_id } : {}),
        criterion_refs: r.criterion_refs ?? [],
        task_id: ids.get(r.step_no),
      })),
      by: params.by ?? "overlord",
    });
    await deps.missions.transition({ mission_id, to: "running", reason: "started", by: params.by ?? "overlord" });
  }
  return { state: "running", steps: started };
}

export const PLAN_METHODS = ["mission.plan_edit", "mission.start"] as const;

export function fanoutHandlers(deps: FanoutDeps): Record<(typeof PLAN_METHODS)[number], (p: unknown) => Promise<unknown>> {
  return {
    "mission.plan_edit": (p) => planEdit(deps, p as PlanEditParams),
    "mission.start": (p) => missionStart(deps, p as StartParams),
  };
}
