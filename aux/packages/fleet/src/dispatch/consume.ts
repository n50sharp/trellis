// A9 dispatch, consume side: apply minion task.claim/progress/result/blocked events to the queue.
// Specification references:
// - docs/spec/03-architecture.md flow 6.2 (MA->>OC: claim; AG->>MA: progress; MA->>OC: result; OA->>O: review)
// - docs/spec/05-design.md section 4 row task.claim/progress/result/blocked (`m.<id>.evt.task.*`, M→O, X:
//   task_id, run_id, lease_expires, result_ref, block_reason) and section 3.5 task_runs
// - docs/spec/05-design.md error rule 1 (no silent drops: an unexplained block parks as `unknown_error`)
//
// Every change goes through the T099 queue's record() (ledger first, then the projection). The sender is the
// core-verified node id of the envelope, never a field of the payload: a claim is recorded as claimed_by = sender,
// and progress/result/blocked are refused unless the sender holds the open run.

import type { Dispatcher } from "./send.ts";
import type { DispatchQueue, LeaseBook } from "./types.ts";

/** A minion task event as the overlord core delivers it (envelope already verified; `from` = minion node id). */
export interface MinionTaskEvent {
  kind: string;
  from: string;
  payload: unknown;
}

export interface ConsumeOptions {
  queue: DispatchQueue;
  /** Settles the in-flight assign once a claim lands. */
  dispatcher?: Pick<Dispatcher, "settle">;
  /** Notes lease renewals carried by task.progress for reclaim.ts (DispatchLoop.leases). */
  leases?: LeaseBook;
  /** Outcome recorded for a task.result that names none (the T100 runner sends result_ref only). Default review. */
  defaultOutcome?: "review" | "done";
}

export interface ConsumeResult {
  applied: boolean;
  kind: string;
  task_id?: string;
  /** Why nothing changed (bad payload, not the run holder, queue refused the transition). */
  reason?: string;
  /** R203-D: true when a late report hit a run whose task ended blocked "cancelled". */
  cancelled?: boolean;
}

export const MINION_TASK_KINDS = ["task.claim", "task.progress", "task.result", "task.blocked"] as const;
const MINION_OUTCOMES = ["done", "review", "returned"];
export const BLOCK_UNKNOWN_ERROR = "unknown_error";

function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v !== "";
}

/** Apply one minion task event. Never throws: refusals come back as {applied:false, reason}. */
export async function consumeTaskEvent(ev: MinionTaskEvent, opts: ConsumeOptions): Promise<ConsumeResult> {
  const out: ConsumeResult = { applied: false, kind: ev.kind };
  if (!(MINION_TASK_KINDS as readonly string[]).includes(ev.kind)) return { ...out, reason: `not a minion task kind: ${ev.kind}` };
  if (!nonEmpty(ev.from)) return { ...out, reason: "sender node id is required" };
  const p = ev.payload;
  if (p === null || typeof p !== "object" || Array.isArray(p)) return { ...out, reason: "payload must be an object" };
  const payload = p as Record<string, unknown>;
  if (!nonEmpty(payload.task_id)) return { ...out, reason: "task_id is required" };
  const task_id = payload.task_id;
  out.task_id = task_id;
  const run_id = payload.run_id;
  if (!nonEmpty(run_id)) return { ...out, reason: "run_id is required" };

  const { queue } = opts;
  const task = queue.store.get(task_id);
  if (!task) return { ...out, reason: `task ${task_id} not found` };

  let kind: "task_claimed" | "task_progress" | "task_result" | "task_blocked";
  const rec: Record<string, unknown> = { task_id, run_id };
  if (ev.kind === "task.claim") {
    kind = "task_claimed";
    rec.claimed_by = ev.from;
    if (nonEmpty(payload.lease_expires)) rec.lease_expires = payload.lease_expires;
  } else {
    const run = queue.store.runs(task_id).find((r) => r.run_id === run_id);
    const cancelled = Boolean(run?.state === "ended" && run.outcome === "blocked" && task.state === "blocked" && task.block_reason === "cancelled");
    if (!run || run.state === "ended") return { ...out, ...(cancelled ? { cancelled: true } : {}), reason: `run ${run_id} is not open on ${task_id}` };
    if (run.claimed_by !== ev.from) return { ...out, reason: `run ${run_id} is held by ${run.claimed_by}, not ${ev.from}` };
    if (ev.kind === "task.progress") {
      kind = "task_progress";
      if (typeof payload.text === "string") rec.text = payload.text;
      if (nonEmpty(payload.lease_expires)) rec.lease_expires = payload.lease_expires;
    } else if (ev.kind === "task.result") {
      kind = "task_result";
      rec.outcome =
        typeof payload.outcome === "string" && MINION_OUTCOMES.includes(payload.outcome)
          ? payload.outcome
          : (opts.defaultOutcome ?? "review");
      if (nonEmpty(payload.result_ref)) rec.result_ref = payload.result_ref;
    } else {
      kind = "task_blocked";
      rec.block_reason = nonEmpty(payload.block_reason) ? payload.block_reason : BLOCK_UNKNOWN_ERROR;
      if (payload.failure === true) rec.failure = true;
      // The need in plain words (a capability_gap's detail): the overlord's gap handler and chat alert read it.
      if (nonEmpty(payload.detail)) rec.detail = payload.detail.slice(0, 500);
    }
  }

  try {
    await queue.record(kind, rec);
  } catch (err) {
    return { ...out, reason: err instanceof Error ? err.message : String(err) };
  }
  if (kind === "task_claimed") opts.dispatcher?.settle(task_id);
  if (kind === "task_progress" && typeof rec.lease_expires === "string") opts.leases?.renew(run_id, rec.lease_expires);
  if (kind === "task_result" || kind === "task_blocked") opts.leases?.forget(run_id);
  return { ...out, applied: true };
}
