// A9 dispatch, reclaim: stale leases are reclaimed and the task requeued; the failure breaker parks it.
// Specification references:
// - docs/spec/03-architecture.md A9 (work queue: leases, failure breaker) and flow 6.2
// - docs/spec/05-design.md section 3.5 (task_runs.lease_expires, tasks.failures, tasks.block_reason) and
//   section 4 (task_* payloads: task_id, run_id, block_reason)
// - specs/009-missions/spec.md: nothing is silently retried past the E31 failure breaker
//
// A run whose lease_expires is more than graceMs (30 s) in the past is reclaimed with the existing ledger kinds:
// task_blocked {failure:true} ends the run and counts a failure, then task_assigned {op:"assign"} requeues it.
// When that failure would be the maxFailures-th (default 2), the task is blocked with the typed reason
// `failure_breaker` instead and stays blocked until the owner re-issues it.

import { ACTIVE_STATES, BLOCK_FAILURE_BREAKER, BLOCK_LEASE_EXPIRED, type DispatchQueue, type LeaseBook } from "./types.ts";
import type { Dispatcher } from "./send.ts";

export const DEFAULT_RECLAIM_GRACE_MS = 30_000;
export const DEFAULT_MAX_FAILURES = 2;

export interface ReclaimOptions {
  queue: DispatchQueue;
  now?: () => Date;
  graceMs?: number;
  maxFailures?: number;
  dispatcher?: Pick<Dispatcher, "settle">;
  /** Lease renewals from task.progress (consume.ts); the later of these and task_runs.lease_expires counts. */
  leases?: LeaseBook;
}

export interface Reclaimed {
  task_id: string;
  run_id: string;
  claimed_by: string;
  lease_expires: string;
  failures: number;
  /** True when the task went back to the queue; false when the breaker blocked it. */
  requeued: boolean;
  block_reason: string;
}

export interface ReclaimOutcome {
  reclaimed: Reclaimed[];
  errors: Array<{ task_id: string; run_id: string; error: string }>;
}

/** One pass over claimed/running tasks. Never throws: queue refusals land in errors. */
export async function reclaimStale(opts: ReclaimOptions): Promise<ReclaimOutcome> {
  const { queue } = opts;
  const nowMs = (opts.now ?? (() => new Date()))().getTime();
  const grace = opts.graceMs ?? DEFAULT_RECLAIM_GRACE_MS;
  const max = Math.max(1, opts.maxFailures ?? DEFAULT_MAX_FAILURES);
  const out: ReclaimOutcome = { reclaimed: [], errors: [] };
  for (const task of queue.store.list({ state: [...ACTIVE_STATES] })) {
    const run = queue.store.runs(task.task_id).find((r) => r.state !== "ended");
    if (!run) continue;
    const stored = run.lease_expires === null ? NaN : Date.parse(run.lease_expires);
    const renewed = opts.leases?.get(run.run_id);
    const expires = renewed !== undefined && !(stored >= renewed) ? renewed : stored;
    if (!Number.isFinite(expires) || nowMs <= expires + grace) continue;
    const lease_expires = new Date(expires).toISOString();
    const failures = task.failures + 1;
    const breaker = failures >= max;
    const block_reason = breaker ? BLOCK_FAILURE_BREAKER : BLOCK_LEASE_EXPIRED;
    try {
      await queue.record("task_blocked", { task_id: task.task_id, run_id: run.run_id, block_reason, failure: true });
      if (!breaker) await queue.record("task_assigned", { op: "assign", task_id: task.task_id });
    } catch (err) {
      out.errors.push({ task_id: task.task_id, run_id: run.run_id, error: err instanceof Error ? err.message : String(err) });
      continue;
    }
    opts.dispatcher?.settle(task.task_id);
    opts.leases?.forget(run.run_id);
    out.reclaimed.push({
      task_id: task.task_id,
      run_id: run.run_id,
      claimed_by: run.claimed_by,
      lease_expires,
      failures,
      requeued: !breaker,
      block_reason,
    });
  }
  return out;
}
