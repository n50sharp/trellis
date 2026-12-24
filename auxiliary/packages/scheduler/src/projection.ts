// SQLite projection of cron_job and cron_run ledger events into node.db (cron_jobs, cron_runs).
// Specification references:
// - docs/spec/05-design.md section 3.4 (node.db tables: cron_jobs, projection_cursor)
// - docs/spec/03-architecture.md ADR-004 (node.db is a rebuildable projection of the ledger)
// - docs/spec/01-prd.md E06-S02 (run history and output per job)

import { DatabaseSync, type StatementSync } from "node:sqlite";
import type { LedgerEvent } from "@trellis/aux-sdk";
import {
  DEFAULT_GRACE_S,
  DEFAULT_OVERLAP_POLICY,
  type CronJob,
  type CronRun,
  type OverlapPolicy,
  type RunOutcome,
  type RunTrigger,
} from "./scheduler.ts";

export const SCHEDULER_SCHEMA_VERSION = 1;
export const SCHEDULER_PROJECTION_NAME = "scheduler";

export type ReadFn = (
  fromSeq: number,
  limit: number,
) => Promise<LedgerEvent[] | { events: LedgerEvent[] }>;

/** Minimal structural interface matching @trellis/memory's NodeDb or a raw DatabaseSync. */
export interface NodeDbLike {
  readonly db: DatabaseSync;
  stmt?(sql: string): StatementSync;
  tx?<T>(fn: () => T): T;
  cursor?(projection?: string): number;
  setCursor?(seq: number, projection?: string): void;
}

export type DbTarget = DatabaseSync | NodeDbLike;

const BASE_SCHEDULER_SQL = `
CREATE TABLE IF NOT EXISTS projection_cursor (
  projection TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS scheduler_migrations (
  schema_version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
`;

const DERIVED_SCHEDULER_SQL = `
CREATE TABLE IF NOT EXISTS scheduler_seen_events (
  event_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS cron_jobs (
  job_id TEXT PRIMARY KEY,
  agent_id TEXT,
  spec TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'UTC',
  model TEXT,
  skills TEXT NOT NULL DEFAULT '[]',
  prompt TEXT,
  next_run_at TEXT,
  grace_s INTEGER NOT NULL DEFAULT 600,
  catch_up INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  overlap TEXT NOT NULL DEFAULT 'skip',
  one_shot INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT,
  last_outcome TEXT,
  updated_at TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS cron_jobs_agent ON cron_jobs(agent_id);
CREATE INDEX IF NOT EXISTS cron_jobs_due ON cron_jobs(enabled, next_run_at);
CREATE TABLE IF NOT EXISTS cron_runs (
  run_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL,
  spec TEXT NOT NULL,
  next_run_at TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  started_at TEXT NOT NULL,
  finished_at TEXT,
  agent_id TEXT,
  session_id TEXT,
  model TEXT,
  trigger TEXT NOT NULL DEFAULT 'schedule',
  output_ref TEXT,
  error TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS cron_runs_job ON cron_runs(job_id, started_at DESC, last_seq DESC);
`;

const SCHEDULER_DERIVED_TABLES = ["scheduler_seen_events", "cron_jobs", "cron_runs"];

const SCHEDULER_MIGRATIONS: { version: number; name: string; up: (db: DatabaseSync) => void }[] = [
  {
    version: 1,
    name: "scheduler v1: cron_jobs, cron_runs, scheduler_seen_events",
    up: (db) => db.exec(DERIVED_SCHEDULER_SQL),
  },
];

function unwrapDb(target: DbTarget): DatabaseSync {
  return target instanceof DatabaseSync ? target : target.db;
}

function runTx<T>(target: DbTarget, fn: () => T): T {
  if (!(target instanceof DatabaseSync) && typeof target.tx === "function") {
    return target.tx(fn);
  }
  const db = unwrapDb(target);
  db.exec("BEGIN IMMEDIATE");
  try {
    const out = fn();
    db.exec("COMMIT");
    return out;
  } catch (err) {
    try {
      db.exec("ROLLBACK");
    } catch {
      // already rolled back
    }
    throw err;
  }
}

function getCursor(target: DbTarget, projection: string): number {
  if (!(target instanceof DatabaseSync) && typeof target.cursor === "function") {
    return target.cursor(projection);
  }
  const db = unwrapDb(target);
  const row = db
    .prepare("SELECT last_seq FROM projection_cursor WHERE projection = ?")
    .get(projection) as { last_seq: number } | undefined;
  return row?.last_seq ?? 0;
}

function setCursor(target: DbTarget, seq: number, projection: string): void {
  if (!(target instanceof DatabaseSync) && typeof target.setCursor === "function") {
    target.setCursor(seq, projection);
    return;
  }
  const db = unwrapDb(target);
  db.prepare(
    "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) " +
      "ON CONFLICT(projection) DO UPDATE SET last_seq = excluded.last_seq",
  ).run(projection, seq);
}

/**
 * Ensure `cron_jobs`, `cron_runs`, `scheduler_seen_events`, and `scheduler_migrations` exist on `node.db`.
 * Compatible with `@trellis/memory`'s `migrations` table (does not bump `@trellis/memory`'s schema_version).
 */
export function ensureSchedulerSchema(target: DbTarget): void {
  const db = unwrapDb(target);
  db.exec(BASE_SCHEDULER_SQL);
  const row = db
    .prepare("SELECT MAX(schema_version) AS v FROM scheduler_migrations")
    .get() as { v: number | null };
  const current = row.v ?? 0;
  if (current > SCHEDULER_SCHEMA_VERSION) {
    throw new Error(
      `scheduler schema_version ${current} is newer than this build (${SCHEDULER_SCHEMA_VERSION})`,
    );
  }
  for (const m of SCHEDULER_MIGRATIONS) {
    if (m.version <= current) continue;
    runTx(target, () => {
      m.up(db);
      db.prepare("INSERT INTO scheduler_migrations(schema_version, name, applied_at) VALUES (?, ?, ?)").run(
        m.version,
        m.name,
        new Date().toISOString(),
      );
    });
  }
}

function payloadOf(ev: LedgerEvent): Record<string, unknown> {
  return ev.payload !== null && typeof ev.payload === "object"
    ? (ev.payload as Record<string, unknown>)
    : {};
}

function str(v: unknown): string | null {
  return typeof v === "string" && v.length > 0 ? v : null;
}

function boolVal(v: unknown): boolean | null {
  return typeof v === "boolean" ? v : null;
}

function numVal(v: unknown): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function strArray(v: unknown): string[] | null {
  if (!Array.isArray(v)) return null;
  return v.filter((x): x is string => typeof x === "string");
}

interface JobRow {
  job_id: string;
  agent_id: string | null;
  spec: string;
  tz: string;
  model: string | null;
  skills: string;
  prompt: string | null;
  next_run_at: string | null;
  grace_s: number;
  catch_up: number;
  enabled: number;
  overlap: string;
  one_shot: number;
  last_run_id: string | null;
  last_outcome: string | null;
  updated_at: string | null;
  last_seq: number;
}

interface RunRow {
  run_id: string;
  job_id: string;
  spec: string;
  next_run_at: string;
  outcome: string;
  started_at: string;
  finished_at: string | null;
  agent_id: string | null;
  session_id: string | null;
  model: string | null;
  trigger: string;
  output_ref: string | null;
  error: string | null;
  last_seq: number;
}

function rowToJob(row: JobRow): CronJob {
  let skills: string[] = [];
  try {
    const parsed = JSON.parse(row.skills) as unknown;
    if (Array.isArray(parsed)) skills = parsed.filter((x): x is string => typeof x === "string");
  } catch {
    skills = [];
  }
  return {
    job_id: row.job_id,
    agent_id: row.agent_id,
    spec: row.spec,
    tz: row.tz,
    model: row.model,
    skills,
    prompt: row.prompt,
    next_run_at: row.next_run_at,
    grace_s: row.grace_s,
    catch_up: row.catch_up !== 0,
    enabled: row.enabled !== 0,
    overlap: row.overlap === "allow" ? "allow" : "skip",
    one_shot: row.one_shot !== 0,
    last_run_id: row.last_run_id,
    last_outcome: row.last_outcome,
    updated_at: row.updated_at,
  };
}

function rowToRun(row: RunRow): CronRun {
  const trigger: RunTrigger =
    row.trigger === "manual" || row.trigger === "catchup" ? row.trigger : "schedule";
  return {
    run_id: row.run_id,
    job_id: row.job_id,
    spec: row.spec,
    next_run_at: row.next_run_at,
    outcome: row.outcome as RunOutcome,
    started_at: row.started_at,
    finished_at: row.finished_at,
    agent_id: row.agent_id,
    session_id: row.session_id,
    model: row.model,
    trigger,
    output_ref: row.output_ref,
    error: row.error,
  };
}

function applyCronJob(db: DatabaseSync, ev: LedgerEvent): boolean {
  const p = payloadOf(ev);
  const jobId = str(p.job_id);
  const spec = str(p.spec);
  if (jobId === null || spec === null) return false;

  const old = db.prepare("SELECT * FROM cron_jobs WHERE job_id = ?").get(jobId) as JobRow | undefined;
  const outcome = str(p.outcome) ?? "scheduled";
  const nextRunRaw = typeof p.next_run_at === "string" ? p.next_run_at : null;
  const nextRunAt = nextRunRaw === "" ? null : (nextRunRaw ?? old?.next_run_at ?? null);
  const explicitEnabled = boolVal(p.enabled);
  const enabled =
    explicitEnabled !== null
      ? explicitEnabled
      : outcome === "closed" || outcome === "disabled"
        ? false
        : old !== undefined
          ? old.enabled !== 0
          : true;

  const overlapIn = str(p.overlap);
  const overlap: OverlapPolicy =
    overlapIn === "allow" || overlapIn === "skip"
      ? overlapIn
      : old?.overlap === "allow"
        ? "allow"
        : DEFAULT_OVERLAP_POLICY;

  const skills = strArray(p.skills);
  const graceIn = numVal(p.grace_s);
  const catchUpIn = boolVal(p.catch_up);
  const oneShotIn = boolVal(p.one_shot);

  db.prepare(
    "INSERT INTO cron_jobs(job_id, agent_id, spec, tz, model, skills, prompt, next_run_at, grace_s, catch_up, " +
      "enabled, overlap, one_shot, last_run_id, last_outcome, updated_at, last_seq) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(job_id) DO UPDATE SET " +
      "agent_id = excluded.agent_id, spec = excluded.spec, tz = excluded.tz, model = excluded.model, " +
      "skills = excluded.skills, prompt = excluded.prompt, next_run_at = excluded.next_run_at, " +
      "grace_s = excluded.grace_s, catch_up = excluded.catch_up, enabled = excluded.enabled, " +
      "overlap = excluded.overlap, one_shot = excluded.one_shot, " +
      "last_run_id = COALESCE(excluded.last_run_id, cron_jobs.last_run_id), " +
      "last_outcome = COALESCE(excluded.last_outcome, cron_jobs.last_outcome), " +
      "updated_at = excluded.updated_at, last_seq = excluded.last_seq",
  ).run(
    jobId,
    str(p.agent_id) ?? str(ev.agent_id) ?? old?.agent_id ?? null,
    spec,
    str(p.tz) ?? old?.tz ?? "UTC",
    str(p.model) ?? old?.model ?? null,
    skills !== null ? JSON.stringify(skills) : (old?.skills ?? "[]"),
    str(p.prompt) ?? old?.prompt ?? null,
    nextRunAt,
    graceIn !== null ? Math.max(0, Math.floor(graceIn)) : (old?.grace_s ?? DEFAULT_GRACE_S),
    catchUpIn !== null ? (catchUpIn ? 1 : 0) : (old?.catch_up ?? 1),
    enabled ? 1 : 0,
    overlap,
    oneShotIn !== null ? (oneShotIn ? 1 : 0) : (old?.one_shot ?? 0),
    str(p.run_id) ?? old?.last_run_id ?? null,
    outcome,
    str(p.finished_at) ?? str(p.started_at) ?? ev.ts,
    ev.seq,
  );
  return true;
}

function applyCronRun(db: DatabaseSync, ev: LedgerEvent): boolean {
  const p = payloadOf(ev);
  const jobId = str(p.job_id);
  const spec = str(p.spec);
  const outcome = str(p.outcome);
  if (jobId === null || spec === null || outcome === null) return false;

  const runId = str(p.run_id) ?? ev.event_id;
  const nextRunAt = typeof p.next_run_at === "string" ? p.next_run_at : "";
  const startedAt = str(p.started_at) ?? ev.ts;
  const finishedAt = str(p.finished_at);
  const agentId = str(p.agent_id) ?? str(ev.agent_id);
  const sessionId = str(p.session_id) ?? str(ev.session_id);
  const model = str(p.model);
  const trigger = str(p.trigger) ?? "schedule";
  const outputRef = str(ev.blob_ref) ?? str(p.output_ref) ?? str(p.blob_ref);
  const errMsg = str(p.error);

  db.prepare(
    "INSERT INTO cron_runs(run_id, job_id, spec, next_run_at, outcome, started_at, finished_at, " +
      "agent_id, session_id, model, trigger, output_ref, error, last_seq) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
      "ON CONFLICT(run_id) DO UPDATE SET " +
      "outcome = excluded.outcome, " +
      "finished_at = COALESCE(excluded.finished_at, cron_runs.finished_at), " +
      "agent_id = COALESCE(excluded.agent_id, cron_runs.agent_id), " +
      "session_id = COALESCE(excluded.session_id, cron_runs.session_id), " +
      "model = COALESCE(excluded.model, cron_runs.model), " +
      "output_ref = COALESCE(excluded.output_ref, cron_runs.output_ref), " +
      "error = COALESCE(excluded.error, cron_runs.error), " +
      "last_seq = MAX(cron_runs.last_seq, excluded.last_seq)",
  ).run(
    runId,
    jobId,
    spec,
    nextRunAt,
    outcome,
    startedAt,
    finishedAt,
    agentId,
    sessionId,
    model,
    trigger,
    outputRef,
    errMsg,
    ev.seq,
  );

  db.prepare(
    "UPDATE cron_jobs SET last_run_id = ?, last_outcome = ?, updated_at = COALESCE(?, updated_at) WHERE job_id = ?",
  ).run(runId, outcome, finishedAt ?? startedAt, jobId);

  return true;
}

/** Apply one ledger event into `cron_jobs` / `cron_runs` idempotently. Call inside a transaction. */
export function applyCronEvent(target: DbTarget, ev: LedgerEvent): boolean {
  if (ev.kind !== "cron_job" && ev.kind !== "cron_run") return false;
  if (typeof ev.event_id !== "string" || ev.event_id === "" || !Number.isSafeInteger(ev.seq)) {
    return false;
  }
  const db = unwrapDb(target);
  const seen = db.prepare("SELECT 1 AS x FROM scheduler_seen_events WHERE event_id = ?").get(ev.event_id);
  if (seen !== undefined) return false;

  db.prepare("INSERT INTO scheduler_seen_events(event_id, seq) VALUES (?, ?)").run(ev.event_id, ev.seq);
  if (ev.kind === "cron_job") return applyCronJob(db, ev);
  return applyCronRun(db, ev);
}

/** Apply events in seq order in one transaction; returns how many cron events were newly applied. */
export function applyCronEvents(target: DbTarget, events: ReadonlyArray<LedgerEvent>): number {
  const sorted = [...events].sort((a, b) => a.seq - b.seq);
  return runTx(target, () => sorted.reduce((n, ev) => n + (applyCronEvent(target, ev) ? 1 : 0), 0));
}

export interface ListJobsFilter {
  agent_id?: string;
  enabled?: boolean;
}

/** List projected cron jobs from `node.db`. */
export function listJobs(target: DbTarget, filter: ListJobsFilter = {}): CronJob[] {
  const db = unwrapDb(target);
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (filter.agent_id !== undefined) {
    clauses.push("agent_id = ?");
    params.push(filter.agent_id);
  }
  if (filter.enabled !== undefined) {
    clauses.push("enabled = ?");
    params.push(filter.enabled ? 1 : 0);
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
  const rows = db
    .prepare(`SELECT * FROM cron_jobs ${where} ORDER BY job_id ASC`)
    .all(...params) as unknown as JobRow[];
  return rows.map(rowToJob);
}

/** Get a single projected cron job by `job_id`. */
export function getJob(target: DbTarget, jobId: string): CronJob | undefined {
  const db = unwrapDb(target);
  const row = db.prepare("SELECT * FROM cron_jobs WHERE job_id = ?").get(jobId) as JobRow | undefined;
  return row ? rowToJob(row) : undefined;
}

/** List runs for `job_id`, newest first, capped to `limit` (default 50). */
export function listRuns(target: DbTarget, jobId: string, limit = 50): CronRun[] {
  const db = unwrapDb(target);
  const cap = Number.isFinite(limit) && limit >= 1 ? Math.floor(limit) : 50;
  const rows = db
    .prepare(
      "SELECT * FROM cron_runs WHERE job_id = ? ORDER BY started_at DESC, last_seq DESC LIMIT ?",
    )
    .all(jobId, cap) as unknown as RunRow[];
  return rows.map(rowToRun);
}

/** Return the output blob ref (`blob_ref` / `output_ref`) for a cron run, or `null`. */
export function runOutput(target: DbTarget, runId: string): string | null {
  const db = unwrapDb(target);
  const row = db
    .prepare("SELECT output_ref FROM cron_runs WHERE run_id = ?")
    .get(runId) as { output_ref: string | null } | undefined;
  return row?.output_ref ?? null;
}

export interface RegisterProjectionOptions {
  read?: ReadFn;
  batch?: number;
  projectionName?: string;
}

export interface SyncResult {
  applied: number;
  cursor: number;
}

export interface SchedulerProjection {
  readonly projectionName: string;
  applyEvent(ev: LedgerEvent): boolean;
  applyEvents(events: ReadonlyArray<LedgerEvent>): number;
  sync(): Promise<SyncResult>;
  rebuild(): Promise<SyncResult>;
  cursor(): number;
  listJobs(filter?: ListJobsFilter): CronJob[];
  getJob(jobId: string): CronJob | undefined;
  listRuns(jobId: string, limit?: number): CronRun[];
  runOutput(runId: string): string | null;
}

/**
 * Register the scheduler projection on an existing `NodeDb` (from `@trellis/memory`) or `DatabaseSync`.
 * Ensures `cron_jobs` and `cron_runs` tables exist without altering `@trellis/memory`'s `migrations`,
 * tracks its own cursor in `projection_cursor`, and exposes query + sync/rebuild helpers.
 */
export function registerProjection(
  target: DbTarget,
  opts: RegisterProjectionOptions = {},
): SchedulerProjection {
  ensureSchedulerSchema(target);
  const projectionName = opts.projectionName ?? SCHEDULER_PROJECTION_NAME;
  const batch = Math.max(1, Math.min(500, opts.batch ?? 500));
  let chain: Promise<unknown> = Promise.resolve();

  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const nextP = chain.then(fn, fn);
    chain = nextP.catch(() => undefined);
    return nextP;
  };

  const syncLocked = async (): Promise<SyncResult> => {
    if (!opts.read) {
      throw new Error("scheduler projection sync() requires opts.read");
    }
    let applied = 0;
    for (;;) {
      const cur = getCursor(target, projectionName);
      const res = await opts.read(cur + 1, batch);
      const raw = Array.isArray(res) ? res : (res?.events ?? []);
      const events = raw.filter((e) => e.seq > cur);
      if (events.length === 0) break;
      const maxSeq = events.reduce((m, e) => Math.max(m, e.seq), cur);
      applied += runTx(target, () => {
        const sorted = [...events].sort((a, b) => a.seq - b.seq);
        const n = sorted.reduce((acc, ev) => acc + (applyCronEvent(target, ev) ? 1 : 0), 0);
        setCursor(target, maxSeq, projectionName);
        return n;
      });
    }
    return { applied, cursor: getCursor(target, projectionName) };
  };

  return {
    projectionName,
    applyEvent: (ev) => runTx(target, () => applyCronEvent(target, ev)),
    applyEvents: (events) => applyCronEvents(target, events),
    sync: () => serial(syncLocked),
    rebuild: () =>
      serial(async () => {
        const db = unwrapDb(target);
        runTx(target, () => {
          for (const t of SCHEDULER_DERIVED_TABLES) {
            db.exec(`DROP TABLE IF EXISTS ${t}`);
          }
          db.exec(DERIVED_SCHEDULER_SQL);
          setCursor(target, 0, projectionName);
        });
        return syncLocked();
      }),
    cursor: () => getCursor(target, projectionName),
    listJobs: (filter) => listJobs(target, filter),
    getJob: (jobId) => getJob(target, jobId),
    listRuns: (jobId, limit) => listRuns(target, jobId, limit),
    runOutput: (runId) => runOutput(target, runId),
  };
}
