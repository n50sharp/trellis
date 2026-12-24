// A mission blocked by a cap or an error can Continue (same machine, from its step) or be stopped.
// Pure helpers plus the one dispatch call:
//   - blockOf():          what the mission view says about a blocked mission: kind approval | cap | error, the plain r87msg line,
//                         the task, the machine, the step it stopped on and how many steps it has.
//   - continueBlocked():  re-dispatches the blocked task to the SAME machine through the path that dispatched it (fanout.ts / work.ts:
//                         one task, TasksPort.create) with the same body plus resume_from_step; the runner (runner/run.ts
//                         turnTextFor) tells the agent "Steps 1..N-1 are done; continue from step N" and keeps the clean-up step last.
//   - stepAfterLine() / dropBodyOf() / dropText(): v1.4.7 nc3, a task that goes out again because its machine dropped out (the queue took
//                         it back, fleet/src/dispatch/reclaim.ts) goes on from the step that was running: resume_from_step as a Continue
//                         sends it, plus resume_after_drop (the agent looks first; an older minion ignores that field and starts at the step).
//   - continueText() / stopReason(): the words of the audit rows (a mission_state_change reason).

import { capText, CAP_REASONS } from "../runner/cap_text.ts";
import { missionStepCount, missionWallSeconds } from "../runner/run.ts";
import { isStoppedReason } from "../store/states.ts";
import { asRecord } from "../util/coerce.ts";
import type { TasksPort } from "./fanout.ts";
import { missionNameField } from "./work.ts";

export { isStoppedReason };

// "question" = a step waits for the owner's Retry / Skip / Stop in the chat (the task is still running on its machine)
export type BlockKind = "approval" | "cap" | "error" | "question";

/** What a blocked mission shows (GET of a mission carries it as `block`). */
export interface MissionBlock {
  kind: BlockKind;
  /** The plain line (r87msg): "Ran out of time on step 2 of 5 (...) after 10 minutes". */
  text: string;
  task_id: string;
  /** The machine (node id) the task ran on; empty when no task is behind the block. */
  node: string;
  /** The step the task stopped on (1-based) and how many steps it has. */
  step: number;
  steps: number;
}

/** What the service knows about one blocked task (the task_blocked event the minion sent). */
export interface BlockedTask {
  task_id: string;
  /** block_reason: wall_cap, turn_cap, tool_cap, token_cap, agent_crash, error, app_crash, ... */
  reason: string;
  /** The plain line the minion sent in `detail` (capDetail). */
  detail?: string;
  step?: number;
  steps?: number;
  node: string;
}

/** The block reasons that are a cap. */
const CAP_KINDS: readonly string[] = ["wall_cap", "turn_cap", "tool_cap", "token_cap"];
/** The block reasons that wait for the owner in Agent Chat (a capability the machine lacks is approved there). */
const APPROVAL_REASONS: readonly string[] = ["capability_gap"];
/** The plain line of a mission whose step waits for the owner's Retry / Skip / Stop. */
export const questionText = (step: number, steps: number): string => `Waiting for you: step ${step} of ${steps} could not be confirmed. Reply Retry (try it again), Skip (go on to the next step) or Stop (end the mission) in Agent Chat.`;

export const APPROVAL_BLOCK_TEXT = "Waiting for you: approve or deny it in Agent Chat.";
export const APPROVAL_REFUSAL = "This mission is waiting for an approval: approve or deny it in Agent Chat.";
export const QUESTION_REFUSAL = "This mission is waiting for your answer: reply Retry, Skip or Stop in Agent Chat.";
export const NOTHING_TO_CONTINUE = "Nothing to continue: no task of this mission stopped on a cap or an error.";

export interface BlockInput {
  /** The mission's state; anything but `blocked` has no block. */
  state: string;
  /** The mission's own reason for the state (a mission blocked while a machine is offline has no blocked task). */
  reason?: string;
  /** The tasks of the mission that stopped (blocked and not final), newest last. */
  blocked: BlockedTask[];
  /** A task of the mission waits for an owner approval (run approvals, or a chat approval on one of its machines). */
  approval?: { task_id?: string; node?: string; text?: string };
}

function whole(n: unknown, min = 1): number | undefined {
  return typeof n === "number" && Number.isFinite(n) && n >= min ? Math.floor(n) : undefined;
}

/** The block a mission shows; undefined unless blocked or stopped by the owner. */
export function blockOf(i: BlockInput): MissionBlock | undefined {
  const stopped = i.state === "failed" && isStoppedReason(i.reason);
  if (i.state !== "blocked" && !stopped) return undefined;
  if (!stopped && i.approval) {
    return { kind: "approval", text: i.approval.text || APPROVAL_BLOCK_TEXT, task_id: i.approval.task_id ?? "", node: i.approval.node ?? "", step: 1, steps: 1 };
  }
  const t = i.blocked[i.blocked.length - 1];
  if (!t) return { kind: "error", text: i.reason?.trim() || (stopped ? "Stopped by you." : "This mission is blocked."), task_id: "", node: "", step: 1, steps: 1 };
  const steps = whole(t.steps) ?? 1;
  const step = Math.min(steps, whole(t.step) ?? 1);
  if (!stopped && APPROVAL_REASONS.includes(t.reason)) {
    return { kind: "approval", text: t.detail?.trim() || APPROVAL_BLOCK_TEXT, task_id: t.task_id, node: t.node, step, steps };
  }
  if (!stopped && (t.reason === "owner_question" || t.reason.startsWith("owner_question@"))) {
    return { kind: "question", text: t.detail?.trim() || questionText(step, steps), task_id: t.task_id, node: t.node, step, steps };
  }
  const kind: BlockKind = CAP_KINDS.includes(t.reason) ? "cap" : "error";
  const line =
    (stopped ? i.reason?.trim() : "") ||
    t.detail?.trim() ||
    capText({ reason: CAP_REASONS.includes(t.reason) ? t.reason : "error", step, steps, ...(kind === "error" && !CAP_REASONS.includes(t.reason) ? { detail: t.reason } : {}) });
  return { kind, text: line ?? t.reason, task_id: t.task_id, node: t.node, step, steps };
}

/** The task as the queue holds it (what the first dispatch created). */
export interface ResumeTask {
  task_id: string;
  title: string;
  assignee: string;
  /** The JSON body of the first dispatch. */
  body: string;
  app?: Record<string, unknown> | null;
}

/** The body of the re-dispatched task: the same body plus the step to start from. */
export function resumeBodyOf(body: string, step: number): Record<string, unknown> {
  let parsed: Record<string, unknown> = {};
  try {
    const rec = asRecord(JSON.parse(body));
    parsed = rec ?? { instruction: body };
  } catch {
    parsed = { instruction: body };
  }
  return { ...parsed, resume_from_step: Math.max(1, Math.floor(step) || 1) };
}

/** The step a task is on, and how many it has. One past the last step: every step has ended. */
export interface StepPlace {
  step: number;
  steps: number;
}

/**
 * nc3: the step a task is on after one of the runner's own lines (runner/step_loop.ts), undefined for any other line. A step that ended
 * (confirmed, not fully checked, skipped) puts it on the next one. Only a line that STARTS so counts: an answer in the owner's talk may
 * name any step.
 */
export function stepAfterLine(text: unknown): StepPlace | undefined {
  if (typeof text !== "string") return undefined;
  const m = /^(Step|Skipping step|Going to step) (\d+) of (\d+)\b(.*)/.exec(text) ?? /^(Waiting) for the owner's approval on .*? before step (\d+) of (\d+):()/.exec(text);
  if (!m) return undefined;
  const ended = m[1] === "Skipping step" || (m[1] === "Step" && /^ (?:confirmed\b|not fully checked:)/.test(m[4]!));
  return { step: Number(m[2]) + (ended ? 1 : 0), steps: Number(m[3]) };
}

/** nc3: the ledger event of a machine that dropped out while its task goes out again (fleet/src/dispatch/types.ts BLOCK_LEASE_EXPIRED). */
export function isDropEvent(ev: { kind: string; payload?: unknown }): boolean {
  return ev.kind === "task_blocked" && asRecord(ev.payload)?.["block_reason"] === "lease_expired";
}

function jsonBody(body: string): Record<string, unknown> | undefined {
  try {
    return asRecord(JSON.parse(body));
  } catch {
    return undefined;
  }
}

/** nc3: the body of a mission task that goes out again after a drop; with no step heard, the step it was sent with. Undefined: no JSON body. */
export function dropBodyOf(body: string, at: StepPlace | undefined): string | undefined {
  const rec = jsonBody(body);
  if (!rec) return undefined;
  return JSON.stringify({ ...rec, resume_from_step: at?.step ?? (Number(rec["resume_from_step"]) || 1), resume_after_drop: true });
}

/** nc3: the owner's one line about a drop. */
export function dropText(machine: string, task: { body: string; assignee: string }, at: StepPlace | undefined): string {
  if (!task.assignee.startsWith("minion:")) return `${machine} dropped out. The next free machine takes over.`;
  const rec = jsonBody(task.body) ?? {};
  const steps = at?.steps ?? missionStepCount({ ...rec, resume_from_step: 1 });
  const step = at?.step ?? (Number(rec["resume_from_step"]) || 1);
  if (steps === 0) return `${machine} dropped out. When it is back it looks at the app first and does only what is missing.`;
  if (step > steps) return `${machine} dropped out after the last step. When it is back it only finishes up.`;
  return `${machine} dropped out. Going on from step ${step} of ${steps} when it is back.`;
}

export interface ContinueDeps {
  tasks: TasksPort;
}

export interface ContinueParams {
  mission_id: string;
  mission_name?: string;
  block: MissionBlock;
  task: ResumeTask;
  /** Makes the key of the new task unique per Continue. */
  nonce: string;
}

export interface ContinueResult {
  task_id: string;
  created: boolean;
  /** The old task this one takes over from. */
  supersedes: string;
  node: string;
  step: number;
  steps: number;
  /** The fresh time budget (seconds) for the steps left; undefined when the task has no steps list. */
  wall_s: number | undefined;
}

export class ResumeRefused extends Error {
  readonly code = "E_CONFLICT";
}

/** The machine of a block: its node id, else the node the old task was assigned to. */
function nodeOf(block: MissionBlock, task: ResumeTask): string {
  return block.node || (task.assignee.startsWith("minion:") ? task.assignee.slice("minion:".length) : "");
}

/** Continue: one new task on the same machine, the same body plus resume_from_step = the step it stopped at. */
export async function continueBlocked(deps: ContinueDeps, p: ContinueParams): Promise<ContinueResult> {
  if (p.block.kind === "approval") throw new ResumeRefused(APPROVAL_REFUSAL);
  if (p.block.kind === "question") throw new ResumeRefused(QUESTION_REFUSAL);
  if (!p.block.task_id) throw new ResumeRefused(NOTHING_TO_CONTINUE);
  const node = nodeOf(p.block, p.task);
  if (!node) throw new ResumeRefused("Cannot continue: this task has no machine to go back to.");
  const body = resumeBodyOf(p.task.body, p.block.step);
  const mn = p.mission_name ? missionNameField({ name: p.mission_name, mission_id: p.mission_id }, p.mission_id) : {};
  const steps = Math.max(1, p.block.steps);
  const left = Math.max(1, steps - (p.block.step - 1));
  const res = await deps.tasks.create({
    idempotency_key: `${p.mission_id}/resume/${p.task.task_id}/${p.block.step}/${p.nonce}`,
    title: p.task.title,
    // resume_of lets the overlord tell that the old task is taken over (it no longer holds the mission blocked)
    body: JSON.stringify({ ...mn, ...body, resume_of: p.task.task_id }),
    assignee: `minion:${node}`,
    mission_id: p.mission_id,
    ...(p.task.app ? { app: p.task.app } : {}),
  });
  return { task_id: res.task.task_id, created: res.created, supersedes: p.task.task_id, node, step: p.block.step, steps, wall_s: missionWallSeconds(left) };
}

/** The audit row of a Continue: "<login> continued the mission from step N on <machine>". */
export function continueText(login: string, step: number, machine: string): string {
  return `${login} continued the mission from step ${step} on ${machine}`;
}

/** The reason a stopped mission fails with: "stopped by <login>: <block text>". */
export function stopReason(login: string, text: string): string {
  return `stopped by ${login}: ${text}`;
}
