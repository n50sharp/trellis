// A9 work queue store: the E31 task tables of fleet.db (overlord aux).
// Specification references:
// - docs/spec/05-design.md section 3.5 (fleet.db rows: tasks, task_links, task_runs, task_comments, task_attachments)
// - docs/spec/03-architecture.md A9 (Overlord services: work queue store with idempotency keys, parent gating)
// - specs/009-missions/spec.md design decision 1 (assignee `minion:<id>` | `capability:<c>`; mission_id on a task)
// - docs/spec/03-architecture.md ADR-004, constitution IV (every table here is a projection of task_* ledger events)
//
// The store only holds rows. It never decides a transition on its own: projection.ts applies ledger events to it,
// links.ts derives the gated todo/ready state, api.ts appends the event first and then applies it.

import { DatabaseSync, type StatementSync } from "node:sqlite";

export const QUEUE_SCHEMA_VERSION = 1;
export const QUEUE_PROJECTION = "fleet.tasks";

export const TASK_STATES = [
  "todo",
  "ready",
  "claimed",
  "running",
  "returned",
  "review",
  "accepted",
  "blocked",
  "done",
] as const;
export type TaskState = (typeof TASK_STATES)[number];

export function isTaskState(v: unknown): v is TaskState {
  return typeof v === "string" && (TASK_STATES as readonly string[]).includes(v);
}

/** `minion:<id>` (a named minion) or `capability:<c>` (any capable minion), spec 009 decision 1/4. */
export type Assignee = `minion:${string}` | `capability:${string}`;
const ASSIGNEE_RE = /^(minion|capability):[A-Za-z0-9][A-Za-z0-9._:\-]{0,127}$/;
export function isAssignee(v: unknown): v is Assignee {
  return typeof v === "string" && ASSIGNEE_RE.test(v);
}

/** A blob reference; attachments hold this, never bytes (E04 blob store). */
const BLOB_REF_RE = /^sha256:[0-9a-f]{64}$/;
export function isBlobRef(v: unknown): v is string {
  return typeof v === "string" && BLOB_REF_RE.test(v);
}

export interface Task {
  task_id: string;
  idempotency_key: string;
  title: string;
  body: string;
  assignee: Assignee;
  state: TaskState;
  priority: number;
  model: string | null;
  skills: string[];
  mission_id: string | null;
  /** The app record the task runs in (spec 009 decision 2), opaque to the queue. Never a fixed app. */
  app: Record<string, unknown> | null;
  failures: number;
  block_reason: string | null;
  last_progress: string | null;
  created_at: string;
  updated_at: string;
  created_seq: number;
}

export interface TaskRun {
  run_id: string;
  task_id: string;
  claimed_by: string;
  state: "claimed" | "running" | "ended";
  lease_expires: string | null;
  outcome: string | null;
  result_ref: string | null;
  started_at: string;
  ended_at: string | null;
}

export interface TaskComment {
  comment_id: string;
  task_id: string;
  author: string;
  text: string;
  created_at: string;
}

export interface TaskAttachment {
  attachment_id: string;
  task_id: string;
  blob_ref: string;
  name: string | null;
  media_type: string | null;
  size: number | null;
  author: string;
  created_at: string;
}

export interface ListFilter {
  state?: TaskState | TaskState[];
  mission_id?: string;
  assignee?: string;
  limit?: number;
}

/** Base tables: bookkeeping, kept across rebuild. */
const BASE_SQL = `
CREATE TABLE IF NOT EXISTS queue_migrations (
  schema_version INTEGER PRIMARY KEY,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projection_cursor (
  projection TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
`;

/** Derived tables (design 3.5): dropped and replayed by rebuild. */
const DERIVED_TABLES = [
  "task_attachments",
  "task_comments",
  "task_runs",
  "task_links",
  "tasks",
  "task_seen_events",
] as const;

const DERIVED_SQL = `
CREATE TABLE IF NOT EXISTS tasks (
  task_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  assignee TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('todo','ready','claimed','running','returned','review','accepted','blocked','done')),
  priority INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  skills TEXT NOT NULL DEFAULT '[]',
  mission_id TEXT,
  app_json TEXT,
  failures INTEGER NOT NULL DEFAULT 0,
  block_reason TEXT,
  last_progress TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_seq INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_state ON tasks(state);
CREATE INDEX IF NOT EXISTS tasks_mission ON tasks(mission_id);
CREATE INDEX IF NOT EXISTS tasks_assignee ON tasks(assignee);
CREATE TABLE IF NOT EXISTS task_links (
  parent_id TEXT NOT NULL REFERENCES tasks(task_id),
  child_id TEXT NOT NULL REFERENCES tasks(task_id),
  PRIMARY KEY (parent_id, child_id)
);
CREATE INDEX IF NOT EXISTS task_links_child ON task_links(child_id);
CREATE TABLE IF NOT EXISTS task_runs (
  run_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  claimed_by TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('claimed','running','ended')),
  lease_expires TEXT,
  outcome TEXT,
  result_ref TEXT,
  started_at TEXT NOT NULL,
  ended_at TEXT
);
CREATE INDEX IF NOT EXISTS task_runs_task ON task_runs(task_id);
CREATE TABLE IF NOT EXISTS task_comments (
  comment_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  author TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_comments_task ON task_comments(task_id);
CREATE TABLE IF NOT EXISTS task_attachments (
  attachment_id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(task_id),
  blob_ref TEXT NOT NULL CHECK (blob_ref GLOB 'sha256:*'),
  name TEXT,
  media_type TEXT,
  size INTEGER,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS task_attachments_task ON task_attachments(task_id);
CREATE TABLE IF NOT EXISTS task_seen_events (
  event_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
`;

type Row = Record<string, unknown>;

function toTask(r: Row): Task {
  return {
    task_id: String(r.task_id),
    idempotency_key: String(r.idempotency_key),
    title: String(r.title),
    body: String(r.body),
    assignee: String(r.assignee) as Assignee,
    state: String(r.state) as TaskState,
    priority: Number(r.priority),
    model: r.model == null ? null : String(r.model),
    skills: JSON.parse(String(r.skills)) as string[],
    mission_id: r.mission_id == null ? null : String(r.mission_id),
    app: r.app_json == null ? null : (JSON.parse(String(r.app_json)) as Record<string, unknown>),
    failures: Number(r.failures),
    block_reason: r.block_reason == null ? null : String(r.block_reason),
    last_progress: r.last_progress == null ? null : String(r.last_progress),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
    created_seq: Number(r.created_seq),
  };
}

export interface NewTaskRow {
  task_id: string;
  idempotency_key: string;
  title: string;
  body: string;
  assignee: Assignee;
  state: TaskState;
  priority: number;
  model: string | null;
  skills: string[];
  mission_id: string | null;
  app: Record<string, unknown> | null;
  at: string;
  seq: number;
}

/**
 * The fleet.db task tables. Open with a path (fleet.db) or an already-open DatabaseSync that other A9 stores share;
 * either way the connection gets journal_mode=WAL, synchronous=FULL and foreign_keys=ON (outside a transaction).
 * Reads are public; the write methods are for projection.ts only (callers go through api.ts so the ledger is first).
 */
export class TaskStore {
  readonly db: DatabaseSync;
  private readonly owned: boolean;
  private readonly cache = new Map<string, StatementSync>();

  constructor(target: string | DatabaseSync) {
    if (typeof target === "string") {
      this.db = new DatabaseSync(target);
      this.owned = true;
    } else {
      this.db = target;
      this.owned = false;
    }
    // Per-connection settings: applied to a shared handle too, so both paths get WAL, FULL sync and foreign keys.
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON;");
    this.db.exec(BASE_SQL);
    this.db.exec(DERIVED_SQL);
    this.stmt("INSERT OR IGNORE INTO queue_migrations(schema_version, applied_at) VALUES (?, ?)").run(
      QUEUE_SCHEMA_VERSION,
      new Date().toISOString(),
    );
  }

  close(): void {
    this.cache.clear();
    if (this.owned) this.db.close();
  }

  stmt(sql: string): StatementSync {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  /** Drop and recreate the derived tables and reset the cursor (rebuild). */
  resetDerived(): void {
    this.cache.clear();
    for (const t of DERIVED_TABLES) this.db.exec(`DROP TABLE IF EXISTS ${t}`);
    this.db.exec(DERIVED_SQL);
    this.setCursor(0);
  }

  cursor(): number {
    const r = this.stmt("SELECT last_seq FROM projection_cursor WHERE projection = ?").get(QUEUE_PROJECTION) as
      | Row
      | undefined;
    return r ? Number(r.last_seq) : 0;
  }

  setCursor(seq: number): void {
    this.stmt(
      "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) ON CONFLICT(projection) DO UPDATE SET last_seq = excluded.last_seq",
    ).run(QUEUE_PROJECTION, seq);
  }

  // --- reads -------------------------------------------------------------------------------------------------------

  get(taskId: string): Task | null {
    const r = this.stmt("SELECT * FROM tasks WHERE task_id = ?").get(taskId) as Row | undefined;
    return r ? toTask(r) : null;
  }

  getByKey(idempotencyKey: string): Task | null {
    const r = this.stmt("SELECT * FROM tasks WHERE idempotency_key = ?").get(idempotencyKey) as Row | undefined;
    return r ? toTask(r) : null;
  }

  list(filter: ListFilter = {}): Task[] {
    const where: string[] = [];
    const args: (string | number)[] = [];
    if (filter.state !== undefined) {
      const states = Array.isArray(filter.state) ? filter.state : [filter.state];
      if (states.length === 0) return [];
      where.push(`state IN (${states.map(() => "?").join(",")})`);
      args.push(...states);
    }
    if (filter.mission_id !== undefined) {
      where.push("mission_id = ?");
      args.push(filter.mission_id);
    }
    if (filter.assignee !== undefined) {
      where.push("assignee = ?");
      args.push(filter.assignee);
    }
    const limit = Math.max(1, Math.min(filter.limit ?? 500, 5000));
    const sql =
      "SELECT * FROM tasks" +
      (where.length ? ` WHERE ${where.join(" AND ")}` : "") +
      " ORDER BY priority DESC, created_seq ASC LIMIT ?";
    return (this.db.prepare(sql).all(...args, limit) as Row[]).map(toTask);
  }

  parents(taskId: string): string[] {
    return (
      this.stmt("SELECT parent_id FROM task_links WHERE child_id = ? ORDER BY parent_id").all(taskId) as Row[]
    ).map((r) => String(r.parent_id));
  }

  children(taskId: string): string[] {
    return (
      this.stmt("SELECT child_id FROM task_links WHERE parent_id = ? ORDER BY child_id").all(taskId) as Row[]
    ).map((r) => String(r.child_id));
  }

  runs(taskId: string): TaskRun[] {
    return this.stmt("SELECT * FROM task_runs WHERE task_id = ? ORDER BY started_at, run_id").all(taskId) as unknown as TaskRun[];
  }

  run(runId: string): TaskRun | null {
    return (this.stmt("SELECT * FROM task_runs WHERE run_id = ?").get(runId) as unknown as TaskRun | undefined) ?? null;
  }

  comments(taskId: string): TaskComment[] {
    return this.stmt(
      "SELECT * FROM task_comments WHERE task_id = ? ORDER BY created_at, comment_id",
    ).all(taskId) as unknown as TaskComment[];
  }

  attachments(taskId: string): TaskAttachment[] {
    return this.stmt(
      "SELECT * FROM task_attachments WHERE task_id = ? ORDER BY created_at, attachment_id",
    ).all(taskId) as unknown as TaskAttachment[];
  }

  seen(eventId: string): boolean {
    return this.stmt("SELECT 1 FROM task_seen_events WHERE event_id = ?").get(eventId) !== undefined;
  }

  /** Every derived row in a stable order (rebuild equality checks, debugging). */
  dump(): Record<string, Row[]> {
    const order: Record<string, string> = {
      tasks: "task_id",
      task_links: "parent_id, child_id",
      task_runs: "run_id",
      task_comments: "comment_id",
      task_attachments: "attachment_id",
    };
    const out: Record<string, Row[]> = {};
    for (const [t, o] of Object.entries(order)) {
      out[t] = (this.db.prepare(`SELECT * FROM ${t} ORDER BY ${o}`).all() as Row[]).map((r) => ({ ...r }));
    }
    return out;
  }

  // --- writes (projection only) ------------------------------------------------------------------------------------

  insertTask(t: NewTaskRow): void {
    this.stmt(
      `INSERT INTO tasks(task_id, idempotency_key, title, body, assignee, state, priority, model, skills, mission_id,
        app_json, created_at, updated_at, created_seq) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      t.task_id,
      t.idempotency_key,
      t.title,
      t.body,
      t.assignee,
      t.state,
      t.priority,
      t.model,
      JSON.stringify(t.skills),
      t.mission_id,
      t.app === null ? null : JSON.stringify(t.app),
      t.at,
      t.at,
      t.seq,
    );
  }

  insertLink(parentId: string, childId: string): void {
    this.stmt("INSERT OR IGNORE INTO task_links(parent_id, child_id) VALUES (?, ?)").run(parentId, childId);
  }

  setState(taskId: string, state: TaskState, at: string, blockReason: string | null = null): void {
    this.stmt("UPDATE tasks SET state = ?, block_reason = ?, updated_at = ? WHERE task_id = ?").run(
      state,
      blockReason,
      at,
      taskId,
    );
  }

  setAssignee(taskId: string, assignee: Assignee, at: string): void {
    this.stmt("UPDATE tasks SET assignee = ?, updated_at = ? WHERE task_id = ?").run(assignee, at, taskId);
  }

  setProgress(taskId: string, text: string, at: string): void {
    this.stmt("UPDATE tasks SET last_progress = ?, updated_at = ? WHERE task_id = ?").run(text, at, taskId);
  }

  addFailure(taskId: string): void {
    this.stmt("UPDATE tasks SET failures = failures + 1 WHERE task_id = ?").run(taskId);
  }

  insertRun(r: { run_id: string; task_id: string; claimed_by: string; lease_expires: string | null; at: string }): void {
    this.stmt(
      "INSERT INTO task_runs(run_id, task_id, claimed_by, state, lease_expires, started_at) VALUES (?, ?, ?, 'claimed', ?, ?)",
    ).run(r.run_id, r.task_id, r.claimed_by, r.lease_expires, r.at);
  }

  updateRun(runId: string, patch: { state?: TaskRun["state"]; lease_expires?: string | null; outcome?: string; result_ref?: string | null; ended_at?: string }): void {
    const sets: string[] = [];
    const args: (string | null)[] = [];
    for (const [k, v] of Object.entries(patch)) {
      if (v === undefined) continue;
      sets.push(`${k} = ?`);
      args.push(v as string | null);
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE task_runs SET ${sets.join(", ")} WHERE run_id = ?`).run(...args, runId);
  }

  insertComment(c: TaskComment): void {
    this.stmt(
      "INSERT OR IGNORE INTO task_comments(comment_id, task_id, author, text, created_at) VALUES (?, ?, ?, ?, ?)",
    ).run(c.comment_id, c.task_id, c.author, c.text, c.created_at);
  }

  insertAttachment(a: TaskAttachment): void {
    this.stmt(
      `INSERT OR IGNORE INTO task_attachments(attachment_id, task_id, blob_ref, name, media_type, size, author, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(a.attachment_id, a.task_id, a.blob_ref, a.name, a.media_type, a.size, a.author, a.created_at);
  }

  markSeen(eventId: string, seq: number): void {
    this.stmt("INSERT OR IGNORE INTO task_seen_events(event_id, seq) VALUES (?, ?)").run(eventId, seq);
  }
}
