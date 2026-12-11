// Card t_05039a98 (R50): mission details come from Agent Chat. An agent that accepts a chat instruction as mission work
// ends up here: ONE E31 task on the named machine under the selected mission (the same task_* ledger and kanban card a
// started mission step uses). A draft or planned mission moves to running (the owner's chat instruction is the start).
import { isCleanupStep } from "./cleanup.ts";
import type { FanoutDeps } from "./fanout.ts";
import { onlineMinions } from "./parse.ts";

export interface WatchSpec {
  /** Minutes between two checks (default 5, at least 1). */
  every_minutes?: number;
  /** When the watch ends: an ISO time, or a span like "2h" / "30m" counted from now. */
  until?: string;
}

export interface TakeWorkParams {
  mission_id: string;
  /** The machine's assignee: `minion:<node id>`. */
  assignee: string;
  /** Plain name of the machine, for the card title and the task body. */
  machine_name?: string;
  /** Plain name of the mission, for the minion's Talk to list (R203-B). */
  mission_name?: string;
  instruction: string;
  steps?: string[];
  watch?: WatchSpec;
  report_when?: string;
  by?: string;
  /** Makes the task key unique per instruction. */
  nonce?: string;
}

/**
 * v1.1.1 D12 (Cheng 10 Dec "the mission auto restart again"): one run per mission. The run of the mission that is still running
 * (a claimed, running or blocked task of its current run), or undefined. The overlord's mission service (aux-node missions.ts) fills it.
 */
export type BusyRun = (mission_id: string) => number | undefined;

/** D12: the plain answer when a mission's run is still running. */
export function runStillRunningText(run: number, mission: string): string {
  return `Run ${run} of ${mission} is still running; stop it first or wait.`;
}

/** D12: the mission's plain name for the owner (its name, else its objective, else its text). */
export function missionPlainName(m: { name?: string | null; objective?: string | null; text?: string | null; mission_id?: string }): string {
  const n = [m.name, m.objective, m.text].find((v) => typeof v === "string" && v.trim() !== "");
  return (n ?? m.mission_id ?? "the mission").trim().split("\n")[0]!.slice(0, 80);
}

/** R203-B: mission_name for a task body, omitted when the plain name is only the mission id (or empty). */
export function missionNameField(m: Parameters<typeof missionPlainName>[0], mission_id: string): { mission_name?: string } {
  const name = missionPlainName({ ...m, mission_id: m.mission_id ?? mission_id });
  return name && name !== mission_id && (mission_id !== "" || name !== "the mission") ? { mission_name: name } : {};
}

export interface TakeWorkResult {
  task_id: string;
  created: boolean;
  /** The mission's state before this instruction (so the reply can say a draft moved to running). */
  was: string;
  state: string;
}

/** D48: the owner's steps for this machine end with a clean-up step (the machine closes what the mission opened when the steps end). */
export function endsWithCleanup(p: Pick<TakeWorkParams, "steps" | "instruction">): boolean {
  return !isCleanupStep(p.instruction) && !!p.steps?.length && isCleanupStep(p.steps[p.steps.length - 1]);
}

/** The task body the minion's runner reads (runner/run.ts turnTextFor): steps, watch and report_when ride along. */
export function workTaskBody(p: TakeWorkParams, mission_id: string, trust: Record<string, unknown> = {}): string {
  const name = p.mission_name?.trim();
  const missionName = name && name !== mission_id ? { mission_name: name } : {};
  return JSON.stringify({
    mission_id,
    ...missionName,
    ...trust,
    chat_work: true,
    ...(isCleanupStep(p.instruction) ? { cleanup: true } : endsWithCleanup(p) ? { cleanup_last: true } : {}),
    instruction: p.instruction,
    ...(p.steps?.length ? { steps: p.steps } : {}),
    ...(p.watch ? { watch: p.watch } : {}),
    ...(p.report_when ? { report_when: p.report_when } : {}),
  });
}

export async function takeWork(deps: FanoutDeps & { busyRun?: BusyRun }, p: TakeWorkParams): Promise<TakeWorkResult> {
  const instruction = p.instruction.trim();
  if (!instruction) throw new Error("the instruction is empty");
  const { mission } = deps.missions.get({ mission_id: p.mission_id });
  const was = mission.state;
  if (was === "done" || was === "failed" || was === "judging") throw new Error(`mission ${p.mission_id} is ${was}; it takes no new work`);
  // D12: never a second run beside the one still running (a new 8-step run went to effibit01 while run 15 ran)
  const busy = deps.busyRun?.(p.mission_id);
  if (busy !== undefined) throw new Error(runStillRunningText(busy, missionPlainName(mission as never)));
  const by = p.by ?? "owner";
  if (was === "draft") {
    // a plan of one step: the chat instruction itself (the plan form stays optional)
    await deps.missions.record("mission_planned", {
      mission_id: p.mission_id,
      revision: mission.plan_revision + 1,
      steps: [{ step_no: 1, instruction, assignee: p.assignee, criterion_refs: [] }],
      by,
    });
  }
  if (was === "draft") await deps.missions.transition({ mission_id: p.mission_id, to: "planned", reason: "chat instruction", by });
  if (was === "draft" || was === "planned") await deps.missions.transition({ mission_id: p.mission_id, to: "running", reason: "started from Agent Chat", by });
  const title = `${p.machine_name ?? p.assignee}: ${instruction.slice(0, 80)}`;
  const key = `${p.mission_id}/chat/${p.nonce ?? Date.now().toString(36)}`;
  // R73 / R197: the mission's mode rides on EVERY task (as fan-out does), so the machine's runner gates it (Apprentice per step, Operator
  // once per run, Supervisor never) from its first task; chat work passes the same gate as a planned run
  const modeOf = (assignee: string): Record<string, unknown> => (deps.modes ? { mode: deps.modes.effective(p.mission_id, assignee.startsWith("minion:") ? assignee.slice("minion:".length) : undefined) } : {});
  const mn = missionNameField(mission as never, p.mission_id);
  const res = await deps.tasks.create({
    idempotency_key: key,
    title,
    body: workTaskBody({ ...p, ...mn }, p.mission_id, modeOf(p.assignee)),
    assignee: p.assignee,
    mission_id: p.mission_id,
  });
  // R68: an owner's clean-up instruction (or steps that end with one, D48) goes to every online machine; each closes only what this mission opened there.
  if (isCleanupStep(instruction) || endsWithCleanup(p)) {
    const cleanupText = isCleanupStep(instruction) ? instruction : p.steps![p.steps!.length - 1]!;
    let others: Array<{ assignee: string; name: string }> = [];
    try {
      others = onlineMinions(await deps.fleetStatus()).map((m) => ({ assignee: `minion:${m.node_id}`, name: m.name ?? m.node_id })).filter((m) => m.assignee !== p.assignee);
    } catch {
      /* the machine named still gets it */
    }
    for (const { assignee, name } of others) {
      await deps.tasks.create({ idempotency_key: `${key}/${assignee}`, title: `${name}: ${cleanupText.slice(0, 80)}`, body: workTaskBody({ mission_id: p.mission_id, ...mn, assignee, instruction: cleanupText }, p.mission_id, modeOf(assignee)), assignee, mission_id: p.mission_id });
    }
  }
  return { task_id: res.task.task_id, created: res.created, was, state: "running" };
}
