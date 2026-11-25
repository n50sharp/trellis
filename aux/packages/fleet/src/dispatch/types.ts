// A9 dispatch (overlord aux), shared ports and types.
// Specification references:
// - docs/spec/03-architecture.md flow 6.2 (task dispatch: OA sends assign, MA claims, progress, result)
// - docs/spec/05-design.md section 4 rows task.assign (O→M, X) and task.claim/progress/result/blocked (M→O, X)
// - docs/spec/05-design.md section 3.5 tasks / task_runs columns (failures, block_reason, lease_expires)
// - specs/009-missions/spec.md design decision 4 (assignee `minion:<id>` or `capability:<c>`)
//
// Dispatch never talks to a socket or to SQLite itself: the queue (T099 FleetTasks), the core `fleet.send`
// call and the online-minion directory are injected ports, so the node wiring card adapts them and tests use
// fakes. The shapes below are the structural subset of the T099 queue API that dispatch reads.

/** Queue task row (subset of the T099 `Task`). `app` is the task's app record; never a fixed app. */
export interface DispatchTask {
  task_id: string;
  title: string;
  body: string;
  assignee: string;
  state: string;
  priority: number;
  model: string | null;
  skills: string[];
  mission_id: string | null;
  app: Record<string, unknown> | null;
  /** E20 per-task caps (tokens, cost, wall time, tool calls); task.assign requires the field, `{}` when unset. */
  caps?: Record<string, unknown> | null;
  failures: number;
  block_reason: string | null;
  created_seq: number;
}

/** Queue run row (subset of the T099 `TaskRun`). */
export interface DispatchRun {
  run_id: string;
  task_id: string;
  claimed_by: string;
  state: "claimed" | "running" | "ended";
  lease_expires: string | null;
}

/** Ledger task kinds the queue records (T099 `TaskEventKind`). */
export type QueueKind = "task_assigned" | "task_claimed" | "task_progress" | "task_result" | "task_blocked";

/** The T099 `FleetTasks` fits this: reads from its store, writes ledger-first through record(). */
export interface DispatchQueue {
  store: {
    list(filter?: { state?: string | string[]; limit?: number }): DispatchTask[];
    get(taskId: string): DispatchTask | null;
    runs(taskId: string): DispatchRun[];
  };
  /** Appends one task_* event and applies it; rejects (CoreError) when the projection refuses it. */
  record(kind: QueueKind, payload: Record<string, unknown>): Promise<unknown>;
}

/** Port to core `fleet.send {kind, to, payload}` (K8 signs it, origin aux). Rejects when the core refuses. */
export interface FleetSendPort {
  send(msg: { kind: string; to: string; payload: Record<string, unknown> }): Promise<unknown>;
}

/** One agent from a minion's `hello.agents[]`. */
export interface MinionAgent {
  agent: string;
  capabilities?: string[];
}

/** A minion as the overlord sees it: registry/heartbeat online state plus its last hello. */
export interface MinionInfo {
  node_id: string;
  online: boolean;
  /** Registry scopes when known; when present and lacking `work` the minion is never sent a task. */
  scopes?: string[];
  agents: MinionAgent[];
}

/** Port to the online-minion directory (fleet.status nodes/health joined with the last hello per node). */
export type MinionsFn = () => MinionInfo[] | Promise<MinionInfo[]>;

/** Typed block reasons dispatch writes (block_reason is a free string in schema/v1; these are the fixed ones). */
export const BLOCK_LEASE_EXPIRED = "lease_expired";
export const BLOCK_FAILURE_BREAKER = "failure_breaker";

/**
 * Lease renewals seen on task.progress (design section 4: progress "may carry a renewed lease"), per run_id.
 * consume.ts forwards the renewal to the queue and notes it here; reclaim.ts takes the later of this and
 * task_runs.lease_expires, so a minion that renews through progress is never reclaimed on its first lease.
 */
export class LeaseBook {
  private readonly leases = new Map<string, number>();
  /** Note a renewed lease (RFC 3339); an unparsable or earlier time is ignored. */
  renew(runId: string, leaseExpires: string): void {
    const ms = Date.parse(leaseExpires);
    if (!Number.isFinite(ms)) return;
    const cur = this.leases.get(runId);
    if (cur === undefined || ms > cur) this.leases.set(runId, ms);
  }
  /** The latest renewal for a run, in ms since the epoch. */
  get(runId: string): number | undefined {
    return this.leases.get(runId);
  }
  forget(runId: string): void {
    this.leases.delete(runId);
  }
}

/** Task states that hold a live run. */
export const ACTIVE_STATES = ["claimed", "running"] as const;
