// The A9 work queue as a ledger projection (E31-S01, constitution IV, ADR-004).
// Specification references:
// - docs/spec/05-design.md section 3.5 (fleet.db task tables) and section 4 (task.* fleet payloads:
//   task_id, run_id, lease_expires, result_ref, block_reason)
// - docs/spec/03-architecture.md A9 (work queue: idempotency keys, parent gating, leases, review states)
// - specs/009-missions/spec.md design decisions 1 and 5 (the board is a projection rebuilt from the ledger)
//
// Every change to the queue is one of the existing task_* ledger kinds, appended first; this module turns those
// events into rows. The same apply() runs live and in rebuild(), so rebuild(events) gives the same tables.
// Comments and attachments ride task_progress (op "comment" / "attach"): no new event kinds this sprint.
//
//   task_assigned  {op:"create", task_id, run_id, idempotency_key, title, body?, assignee, priority?, model?, skills?,
//                   mission_id?, app?, parents?, at}           -> new task, todo|ready by parent gating
//                  {op:"assign", task_id, run_id, assignee?, at} -> re-issue (returned|blocked|todo|ready -> gated)
//   task_claimed   {task_id, run_id, claimed_by, lease_expires?, at}  ready -> claimed; same run renews the lease
//   task_progress  {task_id, run_id, text?, at}                 claimed|running -> running, last progress line
//                  {task_id, run_id, op:"comment", comment_id, author, text, at}
//                  {task_id, run_id, op:"attach", attachment_id, blob_ref, name?, media_type?, size?, author, at}
//   task_result    {task_id, run_id, outcome, result_ref?, at}  claimed|running -> done|review|returned;
//                                                               review -> accepted|returned|done; accepted -> done
//   task_blocked   {task_id, run_id, block_reason, failure?, at}   any open state -> blocked
//
// run_id is required on every task_* payload (schema/v1 events.json, design section 4). Events that no worker run
// produces (create, re-issue, comment, attach, review decisions, a block from the queue) carry the task's queue run
// id `queue:<task_id>` (queueRunId); api.ts fills it in. A queue run is never a task_runs row and cannot claim.

import {
  isAssignee,
  isBlobRef,
  isTaskState,
  type Assignee,
  type TaskState,
  type TaskStore,
} from "./store.ts";
import { checkParents, gatedState, linkParents, promoteChildren } from "./links.ts";

export const TASK_EVENT_KINDS = [
  "task_assigned",
  "task_claimed",
  "task_progress",
  "task_result",
  "task_blocked",
] as const;
export type TaskEventKind = (typeof TASK_EVENT_KINDS)[number];

/** Prefix of a queue run id: the run_id of task_* events that no worker run produces. */
export const QUEUE_RUN_PREFIX = "queue:";

/** The queue run id of a task (`queue:<task_id>`). */
export function queueRunId(taskId: string): string {
  return QUEUE_RUN_PREFIX + taskId;
}

export function isTaskEventKind(k: unknown): k is TaskEventKind {
  return typeof k === "string" && (TASK_EVENT_KINDS as readonly string[]).includes(k);
}

/** The part of a ledger event the projection reads (a LedgerEvent from @trellis/aux-sdk fits). */
export interface QueueEvent {
  seq: number;
  event_id: string;
  kind: string;
  ts?: string;
  payload?: unknown;
}

export interface ApplyResult {
  applied: boolean;
  /** Why the event changed nothing (unknown task, illegal transition, duplicate, not a task kind, seen). */
  reason?: string;
  /** R203-D: true when a late report hit a run whose task ended blocked "cancelled". */
  cancelled?: boolean;
  task_id?: string;
  /** For a create whose idempotency key already exists: the task that holds it. */
  existing_id?: string;
  /** Children moved todo -> ready by this event. */
  promoted?: string[];
}

export type ReadFn = (fromSeq: number, limit: number) => Promise<QueueEvent[]>;

export const RESULT_OUTCOMES = ["done", "review", "returned", "accepted"] as const;
export type ResultOutcome = (typeof RESULT_OUTCOMES)[number];

/** States a task leaves only through a result, a block or a re-issue. */
const OPEN_FOR_BLOCK: readonly TaskState[] = ["todo", "ready", "claimed", "running", "returned", "review", "accepted"];
const REISSUABLE: readonly TaskState[] = ["todo", "ready", "returned", "blocked"];

type P = Record<string, unknown>;

class Reject extends Error {
  readonly reason: string;
  readonly existing_id: string | undefined;
  readonly cancelled: boolean;
  constructor(reason: string, existingId?: string, cancelled = false) {
    super(reason);
    this.reason = reason;
    this.existing_id = existingId;
    this.cancelled = cancelled;
  }
}

function str(p: P, k: string, required = true): string | null {
  const v = p[k];
  if (v === undefined || v === null) {
    if (required) throw new Reject(`${k} is required`);
    return null;
  }
  if (typeof v !== "string" || (required && v === "")) throw new Reject(`${k} must be a non-empty string`);
  return v;
}

function strList(p: P, k: string): string[] {
  const v = p[k];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((x) => typeof x === "string")) throw new Reject(`${k} must be a list of strings`);
  return v as string[];
}

export class TaskProjection {
  readonly store: TaskStore;
  constructor(store: TaskStore) {
    this.store = store;
  }

  /** Apply one ledger event. Non-task kinds and seen events only move the cursor. Never throws on bad payloads. */
  apply(ev: QueueEvent): ApplyResult {
    if (this.store.seen(ev.event_id)) return { applied: false, reason: "event already applied" };
    return this.store.tx(() => {
      const res = this.applyInner(ev);
      this.store.markSeen(ev.event_id, ev.seq);
      if (ev.seq > this.store.cursor()) this.store.setCursor(ev.seq);
      return res;
    });
  }

  /** What apply() would do with this kind and payload, without changing anything (api.ts checks before append). */
  check(kind: string, payload: unknown, at = ""): ApplyResult {
    this.store.db.exec("BEGIN IMMEDIATE");
    try {
      return this.applyInner({ seq: 0, event_id: "", kind, ts: at, payload });
    } finally {
      this.store.db.exec("ROLLBACK");
    }
  }

  /** Drop the derived tables and replay `events` in seq order. */
  rebuild(events: Iterable<QueueEvent>): { applied: number; skipped: number } {
    this.store.resetDerived();
    const sorted = [...events].sort((a, b) => a.seq - b.seq);
    let applied = 0;
    for (const ev of sorted) if (this.apply(ev).applied) applied++;
    return { applied, skipped: sorted.length - applied };
  }

  /** Replay ledger events after the stored cursor (restart after a crash between append and apply). */
  async catchUp(read: ReadFn, batch = 500): Promise<number> {
    let n = 0;
    for (;;) {
      const from = this.store.cursor() + 1;
      const events = await read(from, batch);
      if (events.length === 0) return n;
      let maxSeq = from - 1;
      for (const ev of events) {
        this.apply(ev);
        n++;
        if (ev.seq > maxSeq) maxSeq = ev.seq;
      }
      if (maxSeq > this.store.cursor()) this.store.setCursor(maxSeq);
      if (events.length < batch) return n;
    }
  }

  private applyInner(ev: QueueEvent): ApplyResult {
    if (!isTaskEventKind(ev.kind)) return { applied: false, reason: `not a task kind: ${ev.kind}` };
    const p = ev.payload;
    if (p === null || typeof p !== "object" || Array.isArray(p)) return { applied: false, reason: "payload must be an object" };
    const payload = p as P;
    const at = typeof payload.at === "string" && payload.at !== "" ? payload.at : (ev.ts ?? "");
    try {
      switch (ev.kind) {
        case "task_assigned":
          return payload.op === "assign" ? this.reassign(payload, at) : this.create(payload, at, ev.seq);
        case "task_claimed":
          return this.claim(payload, at);
        case "task_progress":
          if (payload.op === "comment") return this.comment(payload, at);
          if (payload.op === "attach") return this.attach(payload, at);
          return this.progress(payload, at);
        case "task_result":
          return this.result(payload, at);
        case "task_blocked":
          return this.block(payload, at);
      }
    } catch (err) {
      if (err instanceof Reject) {
        const out: ApplyResult = { applied: false, reason: err.reason };
        if (err.cancelled) out.cancelled = true;
        if (err.existing_id) out.existing_id = err.existing_id;
        if (typeof payload.task_id === "string") out.task_id = payload.task_id;
        return out;
      }
      throw err;
    }
    return { applied: false, reason: `not a task kind: ${ev.kind}` };
  }

  private task(p: P) {
    const id = str(p, "task_id")!;
    const t = this.store.get(id);
    if (!t) throw new Reject(`task ${id} not found`);
    return t;
  }

  private create(p: P, at: string, seq: number): ApplyResult {
    if (p.op !== undefined && p.op !== "create") throw new Reject(`unknown task_assigned op: ${String(p.op)}`);
    const task_id = str(p, "task_id")!;
    const key = str(p, "idempotency_key")!;
    const existing = this.store.getByKey(key);
    if (existing) throw new Reject("idempotency_key already used", existing.task_id);
    if (this.store.get(task_id)) throw new Reject(`task ${task_id} already exists`);
    const title = str(p, "title")!;
    const assignee = p.assignee;
    if (!isAssignee(assignee)) throw new Reject("assignee must be minion:<id> or capability:<c>");
    const priority = p.priority ?? 0;
    if (typeof priority !== "number" || !Number.isInteger(priority)) throw new Reject("priority must be an integer");
    const app = p.app ?? null;
    if (app !== null && (typeof app !== "object" || Array.isArray(app))) throw new Reject("app must be an object");
    const parents = strList(p, "parents");
    const bad = checkParents(this.store, parents, task_id);
    if (bad) throw new Reject(bad);
    this.store.insertTask({
      task_id,
      idempotency_key: key,
      title,
      body: str(p, "body", false) ?? "",
      assignee,
      state: gatedState(this.store, parents),
      priority,
      model: str(p, "model", false),
      skills: strList(p, "skills"),
      mission_id: str(p, "mission_id", false),
      app: app as Record<string, unknown> | null,
      at,
      seq,
    });
    linkParents(this.store, task_id, parents);
    return { applied: true, task_id };
  }

  private reassign(p: P, at: string): ApplyResult {
    const t = this.task(p);
    if (!REISSUABLE.includes(t.state)) throw new Reject(`cannot re-issue a ${t.state} task`);
    if (p.assignee !== undefined) {
      if (!isAssignee(p.assignee)) throw new Reject("assignee must be minion:<id> or capability:<c>");
      this.store.setAssignee(t.task_id, p.assignee as Assignee, at);
    }
    this.store.setState(t.task_id, gatedState(this.store, this.store.parents(t.task_id)), at);
    return { applied: true, task_id: t.task_id };
  }

  private claim(p: P, at: string): ApplyResult {
    const t = this.task(p);
    const run_id = str(p, "run_id")!;
    if (run_id.startsWith(QUEUE_RUN_PREFIX)) throw new Reject("run_id of a claim must be a worker run, not a queue run");
    const claimed_by = str(p, "claimed_by")!;
    const lease = str(p, "lease_expires", false);
    const run = this.store.run(run_id);
    if (run) {
      // Lease renewal by the run that holds the claim.
      if (run.task_id !== t.task_id || run.state === "ended" || run.claimed_by !== claimed_by) {
        throw new Reject(`run ${run_id} does not hold task ${t.task_id}`);
      }
      this.store.updateRun(run_id, { lease_expires: lease });
      return { applied: true, task_id: t.task_id };
    }
    if (t.state !== "ready") throw new Reject(`cannot claim a ${t.state} task`);
    if (t.assignee.startsWith("minion:") && t.assignee !== `minion:${claimed_by}`) {
      throw new Reject(`task ${t.task_id} is assigned to ${t.assignee}`);
    }
    this.store.insertRun({ run_id, task_id: t.task_id, claimed_by, lease_expires: lease, at });
    this.store.setState(t.task_id, "claimed", at);
    return { applied: true, task_id: t.task_id };
  }

  private openRun(p: P, taskId: string, required: boolean) {
    const run_id = str(p, "run_id", false);
    if (run_id === null || run_id === queueRunId(taskId)) {
      if (required) throw new Reject(`run ${run_id ?? "(none)"} is not open on ${taskId}`);
      return null;
    }
    const run = this.store.run(run_id);
    if (!run || run.task_id !== taskId || run.state === "ended") {
      const task = run?.state === "ended" && run.outcome === "blocked" ? this.store.get(taskId) : null;
      const cancelled = Boolean(task && task.state === "blocked" && task.block_reason === "cancelled");
      throw new Reject(`run ${run_id} is not open on ${taskId}`, undefined, cancelled);
    }
    return run;
  }

  private progress(p: P, at: string): ApplyResult {
    if (p.op !== undefined && p.op !== "progress") throw new Reject(`unknown task_progress op: ${String(p.op)}`);
    const t = this.task(p);
    if (t.state !== "claimed" && t.state !== "running") {
      const runId = str(p, "run_id", false);
      const run = runId ? this.store.run(runId) : null;
      const cancelled = Boolean(t.state === "blocked" && t.block_reason === "cancelled" && run?.task_id === t.task_id && run.state === "ended" && run.outcome === "blocked");
      throw new Reject(`no progress on a ${t.state} task`, undefined, cancelled);
    }
    const run = this.openRun(p, t.task_id, true)!;
    this.store.updateRun(run.run_id, { state: "running" });
    if (t.state !== "running") this.store.setState(t.task_id, "running", at);
    const text = str(p, "text", false);
    if (text !== null) this.store.setProgress(t.task_id, text, at);
    return { applied: true, task_id: t.task_id };
  }

  private comment(p: P, at: string): ApplyResult {
    const t = this.task(p);
    this.store.insertComment({
      comment_id: str(p, "comment_id")!,
      task_id: t.task_id,
      author: str(p, "author")!,
      text: str(p, "text")!,
      created_at: at,
    });
    return { applied: true, task_id: t.task_id };
  }

  private attach(p: P, at: string): ApplyResult {
    const t = this.task(p);
    for (const k of ["bytes", "data", "content", "body"]) {
      if (p[k] !== undefined) throw new Reject(`attachments hold blob refs, not ${k}`);
    }
    if (!isBlobRef(p.blob_ref)) throw new Reject("blob_ref must be sha256:<64 hex>");
    const size = p.size ?? null;
    if (size !== null && (typeof size !== "number" || !Number.isInteger(size) || size < 0)) {
      throw new Reject("size must be a non-negative integer");
    }
    this.store.insertAttachment({
      attachment_id: str(p, "attachment_id")!,
      task_id: t.task_id,
      blob_ref: p.blob_ref,
      name: str(p, "name", false),
      media_type: str(p, "media_type", false),
      size: size as number | null,
      author: str(p, "author")!,
      created_at: at,
    });
    return { applied: true, task_id: t.task_id };
  }

  private result(p: P, at: string): ApplyResult {
    const t = this.task(p);
    const outcome = p.outcome;
    if (typeof outcome !== "string" || !(RESULT_OUTCOMES as readonly string[]).includes(outcome)) {
      throw new Reject(`outcome must be one of ${RESULT_OUTCOMES.join(", ")}`);
    }
    const allowed: Partial<Record<TaskState, readonly ResultOutcome[]>> = {
      claimed: ["done", "review", "returned"],
      running: ["done", "review", "returned"],
      review: ["accepted", "returned", "done"],
      accepted: ["done"],
    };
    if (!(allowed[t.state] ?? []).includes(outcome as ResultOutcome)) {
      throw new Reject(`cannot record ${outcome} on a ${t.state} task`);
    }
    const run = this.openRun(p, t.task_id, t.state === "claimed" || t.state === "running");
    const result_ref = str(p, "result_ref", false);
    if (result_ref !== null && !isBlobRef(result_ref)) throw new Reject("result_ref must be sha256:<64 hex>");
    if (run) this.store.updateRun(run.run_id, { state: "ended", outcome, result_ref, ended_at: at });
    const next = outcome as TaskState;
    if (!isTaskState(next)) throw new Reject(`bad outcome ${outcome}`);
    this.store.setState(t.task_id, next, at);
    const out: ApplyResult = { applied: true, task_id: t.task_id };
    if (next === "done") out.promoted = promoteChildren(this.store, t.task_id, at);
    return out;
  }

  private block(p: P, at: string): ApplyResult {
    const t = this.task(p);
    if (!OPEN_FOR_BLOCK.includes(t.state)) throw new Reject(`cannot block a ${t.state} task`);
    const reason = str(p, "block_reason")!;
    const run = this.openRun(p, t.task_id, false);
    if (run) this.store.updateRun(run.run_id, { state: "ended", outcome: "blocked", ended_at: at });
    if (p.failure === true) this.store.addFailure(t.task_id);
    this.store.setState(t.task_id, "blocked", at, reason);
    return { applied: true, task_id: t.task_id };
  }
}
