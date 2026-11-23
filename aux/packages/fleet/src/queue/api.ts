// fleet.tasks.* — the A9 work queue API on the overlord aux (E31-S01).
// Specification references:
// - docs/spec/03-architecture.md A9 (work queue store: idempotency keys, parent gating; provides queue.*)
// - docs/spec/05-design.md section 3.5 (fleet.db task tables), section 2.2 (ledger.append)
// - specs/009-missions/spec.md design decisions 1, 3 and 4 (assignee forms, evidence by `sha256:` ref, missions on E31)
//
// Ledger first: every write is checked against the projection, appended as a task_* event through the core
// (ledger.append) with task_id and run_id on every payload, and only then applied to fleet.db with the receipt's seq and event_id. A crash between the two
// is repaired by TaskProjection.catchUp. Writes are serialised so a repeated idempotency key never appends twice.

import {
  CoreError,
  generateUuidV7,
  type ErrorCode,
  type LedgerAppendEventInput,
  type LedgerAppendReceipt,
} from "@trellis/aux-sdk";
import {
  isTaskState,
  type ListFilter,
  type Task,
  type TaskAttachment,
  type TaskComment,
  type TaskRun,
  type TaskState,
  type TaskStore,
} from "./store.ts";
import { TaskProjection, queueRunId, type ApplyResult, type TaskEventKind } from "./projection.ts";

/** `CoreClient.ledgerAppend` fits this shape. */
export type AppendFn = (events: LedgerAppendEventInput[]) => Promise<LedgerAppendReceipt[]>;

export interface FleetTasksOptions {
  store: TaskStore;
  append: AppendFn;
  now?: () => Date;
  newId?: () => string;
}

export interface CreateParams {
  idempotency_key: string;
  title: string;
  body?: string;
  assignee: string;
  priority?: number;
  model?: string;
  skills?: string[];
  mission_id?: string;
  /** The app record the task runs in (spec 009 decision 2). */
  app?: Record<string, unknown>;
  parents?: string[];
}

export interface CreateResult {
  task: Task;
  /** False when the idempotency key already existed and the stored task is returned unchanged. */
  created: boolean;
}

export interface TaskDetail {
  task: Task;
  parents: string[];
  children: string[];
  runs: TaskRun[];
  comments: TaskComment[];
  attachments: TaskAttachment[];
}

export interface ListParams {
  state?: string | string[];
  mission_id?: string;
  assignee?: string;
  limit?: number;
}

export interface CommentParams {
  task_id: string;
  author: string;
  text: string;
}

export interface AttachParams {
  task_id: string;
  author: string;
  /** `sha256:<hex>` of a blob already in the E04 blob store. Bytes are refused. */
  blob_ref: string;
  name?: string;
  media_type?: string;
  size?: number;
}

export interface RecordResult extends ApplyResult {
  event_id: string;
  seq: number;
}

function codeFor(reason: string): ErrorCode {
  if (/not found/.test(reason)) return "E_NOT_FOUND";
  if (/^cannot |already|does not hold|is assigned to|not open|no progress/.test(reason)) return "E_CONFLICT";
  return "E_BAD_REQUEST";
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function obj(params: unknown): Record<string, unknown> {
  if (params === null || typeof params !== "object" || Array.isArray(params)) throw bad("params must be an object");
  return params as Record<string, unknown>;
}

export class FleetTasks {
  readonly store: TaskStore;
  readonly projection: TaskProjection;
  private readonly append: AppendFn;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private chain: Promise<unknown> = Promise.resolve();

  constructor(opts: FleetTasksOptions) {
    this.store = opts.store;
    this.projection = new TaskProjection(opts.store);
    this.append = opts.append;
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? generateUuidV7;
  }

  /** fleet.tasks.create: a new task, or the existing one for a repeated idempotency key. */
  create(params: CreateParams): Promise<CreateResult> {
    const p = obj(params);
    const key = p.idempotency_key;
    if (typeof key !== "string" || key === "" || key.length > 256) {
      return Promise.reject(bad("idempotency_key must be a non-empty string of at most 256 characters"));
    }
    return this.serial(async () => {
      const existing = this.store.getByKey(key);
      if (existing) return { task: existing, created: false };
      const task_id = this.newId();
      const payload: Record<string, unknown> = { op: "create", task_id };
      for (const k of ["idempotency_key", "title", "body", "assignee", "priority", "model", "skills", "mission_id", "app", "parents"]) {
        if (p[k] !== undefined) payload[k] = p[k];
      }
      const res = await this.recordLocked("task_assigned", payload);
      return { task: this.store.get(res.task_id ?? task_id)!, created: true };
    });
  }

  /** fleet.tasks.get: the task with its links, runs, comments and attachments. */
  get(params: { task_id: string }): TaskDetail {
    const id = obj(params).task_id;
    if (typeof id !== "string" || id === "") throw bad("task_id is required");
    const task = this.store.get(id);
    if (!task) throw new CoreError({ code: "E_NOT_FOUND", message: `task ${id} not found` });
    return {
      task,
      parents: this.store.parents(id),
      children: this.store.children(id),
      runs: this.store.runs(id),
      comments: this.store.comments(id),
      attachments: this.store.attachments(id),
    };
  }

  /** fleet.tasks.list: by state, mission_id and/or assignee. */
  list(params: ListParams = {}): { tasks: Task[] } {
    const p = obj(params);
    const filter: ListFilter = {};
    if (p.state !== undefined) {
      const states = Array.isArray(p.state) ? p.state : [p.state];
      if (!states.every(isTaskState)) throw bad("state must be a task state or a list of them");
      filter.state = states as TaskState[];
    }
    for (const k of ["mission_id", "assignee"] as const) {
      if (p[k] !== undefined) {
        if (typeof p[k] !== "string") throw bad(`${k} must be a string`);
        filter[k] = p[k] as string;
      }
    }
    if (p.limit !== undefined) {
      if (typeof p.limit !== "number" || !Number.isInteger(p.limit) || p.limit < 1) throw bad("limit must be a positive integer");
      filter.limit = p.limit;
    }
    return { tasks: this.store.list(filter) };
  }

  /** fleet.tasks.comment */
  comment(params: CommentParams): Promise<{ comment: TaskComment }> {
    const p = obj(params);
    const comment_id = this.newId();
    return this.record("task_progress", {
      op: "comment",
      comment_id,
      task_id: p.task_id,
      author: p.author,
      text: p.text,
    }).then(() => ({ comment: this.store.comments(String(p.task_id)).find((c) => c.comment_id === comment_id)! }));
  }

  /** fleet.tasks.attach: blob refs only; the bytes stay in the blob store. */
  attach(params: AttachParams): Promise<{ attachment: TaskAttachment }> {
    const p = obj(params);
    const attachment_id = this.newId();
    const payload: Record<string, unknown> = { op: "attach", attachment_id };
    for (const k of ["task_id", "author", "blob_ref", "name", "media_type", "size", "bytes", "data", "content", "body"]) {
      if (p[k] !== undefined) payload[k] = p[k];
    }
    return this.record("task_progress", payload).then(() => ({
      attachment: this.store.attachments(String(p.task_id)).find((a) => a.attachment_id === attachment_id)!,
    }));
  }

  /**
   * Append one task_* event and apply it. Used by the methods above and by the minion intake / dispatch cards
   * (claim, lease renewal, progress, result, blocked, re-issue). Rejected changes append nothing.
   */
  record(kind: TaskEventKind, payload: Record<string, unknown>): Promise<RecordResult> {
    return this.serial(() => this.recordLocked(kind, payload));
  }

  private async recordLocked(kind: TaskEventKind, payload: Record<string, unknown>): Promise<RecordResult> {
    const task_id = payload.task_id;
    if (typeof task_id !== "string" || task_id === "") throw bad("task_id is required");
    // run_id is required on every task_* payload (schema/v1 events.json); queue-level events use the queue run.
    const run_id = payload.run_id ?? queueRunId(task_id);
    if (typeof run_id !== "string" || run_id === "") throw bad("run_id must be a non-empty string");
    const body = { ...payload, task_id, run_id, at: this.now().toISOString() };
    const checked = this.projection.check(kind, body);
    if (!checked.applied) {
      const reason = checked.reason ?? "rejected";
      throw new CoreError({
        code: codeFor(reason),
        message: reason,
        ...(checked.existing_id ? { existing_id: checked.existing_id } : {}),
      });
    }
    const receipts = await this.append([{ kind, payload: body, sensitivity: "internal" }]);
    const r = receipts[0];
    if (!r || typeof r.event_id !== "string" || typeof r.seq !== "number") {
      throw new CoreError({ code: "E_INTERNAL", message: "ledger.append returned no receipt" });
    }
    const applied = this.projection.apply({ seq: r.seq, event_id: r.event_id, kind, ts: r.ts, payload: body });
    if (!applied.applied) {
      throw new CoreError({ code: "E_INTERNAL", message: `appended ${r.event_id} but apply failed: ${applied.reason}` });
    }
    return { ...applied, event_id: r.event_id, seq: r.seq };
  }

  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch(() => undefined);
    return run;
  }
}

export const FLEET_TASK_METHODS = [
  "fleet.tasks.create",
  "fleet.tasks.get",
  "fleet.tasks.list",
  "fleet.tasks.comment",
  "fleet.tasks.attach",
] as const;
export type FleetTaskMethod = (typeof FLEET_TASK_METHODS)[number];

/** Method name -> handler, for the aux API server (registered by the node wiring card). */
export function fleetTaskHandlers(api: FleetTasks): Record<FleetTaskMethod, (params: unknown) => Promise<unknown>> {
  return {
    "fleet.tasks.create": async (p) => api.create(p as CreateParams),
    "fleet.tasks.get": async (p) => api.get(p as { task_id: string }),
    "fleet.tasks.list": async (p) => api.list((p ?? {}) as ListParams),
    "fleet.tasks.comment": async (p) => api.comment(p as CommentParams),
    "fleet.tasks.attach": async (p) => api.attach(p as AttachParams),
  };
}
