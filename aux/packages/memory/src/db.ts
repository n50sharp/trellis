// node.db: the aux memory store (A5). A projection of the ledger: every table except migrations and
// embedding_generations can be dropped and rebuilt from ledger.read (ADR-004, constitution IV).
// Specification references:
// - docs/spec/05-design.md section 3.4 (node.db tables)
// - docs/spec/03-architecture.md A5 (memory service), ADR-004 (stores)
// - docs/spikes/X2-sqlite.md (DQS=0 single quotes, extension loading locked after load, BigInt for vec0 ints)
// - docs/spec/01-prd.md E03-S01 (no committed item lost after kill -9: WAL + synchronous=FULL)

import { DatabaseSync, type StatementSync } from "node:sqlite";
import { createRequire } from "node:module";
import { EmbeddingManager } from "./embed.ts";

export const SCHEMA_VERSION = 1;

export interface OpenOptions {
  /** Load sqlite-vec and keep vector tables. When false (or the extension fails to load) recall is keyword-only. */
  vectors: boolean;
  /** Test hook: path of a loadable extension to use instead of the sqlite-vec package. */
  extensionPath?: string;
}

export interface VectorStatus {
  enabled: boolean;
  version?: string;
  reason?: string;
}

export interface NodeDbStatus {
  schema_version: number;
  sqlite_version: string;
  vectors: VectorStatus;
  generations: {
    generation: number;
    model_id: string;
    dim: number;
    quantizer: string;
    state: "building" | "complete";
    licence: string;
    embedded: number;
  }[];
  query_generation: number | null;
  chunks: number;
  items: number;
  capsules: number;
  sessions: number;
  cursor: number;
}

/** Base tables: not derived from the ledger, kept across rebuild. */
const BASE_SQL = `
CREATE TABLE IF NOT EXISTS migrations (
  schema_version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS projection_cursor (
  projection TEXT PRIMARY KEY,
  last_seq INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS embedding_generations (
  generation INTEGER PRIMARY KEY,
  model_id TEXT NOT NULL,
  dim INTEGER NOT NULL,
  quantizer TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('building', 'complete')),
  licence TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  completed_at TEXT,
  last_rid INTEGER NOT NULL DEFAULT 0
);
`;

/**
 * C4 (v1.1.0 M2, docs/78-v110-design.md section 1 M2): one row per agent turn from the `turn_outcome` ledger events
 * (projection.ts applyOutcome); an `update: true` event changes owner_signal only. Derived: rebuilt from the ledger.
 * Additive and created with IF NOT EXISTS on every open (openNodeDb), so a node.db made before C4 gets it without a
 * schema_version bump: a bump would make an older build refuse this node.db after a release rollback.
 */
export const OUTCOMES_SQL = `
CREATE TABLE IF NOT EXISTS outcomes (
  turn_id TEXT PRIMARY KEY,
  session_id TEXT,
  agent_id TEXT,
  mission_id TEXT,
  task_id TEXT,
  goal TEXT NOT NULL DEFAULT '',
  result TEXT NOT NULL,
  steps INTEGER NOT NULL DEFAULT 0,
  tools_failed INTEGER NOT NULL DEFAULT 0,
  tokens_in INTEGER NOT NULL DEFAULT 0,
  tokens_out INTEGER NOT NULL DEFAULT 0,
  cache_read INTEGER NOT NULL DEFAULT 0,
  cache_write INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0,
  cache_hit REAL NOT NULL DEFAULT 0,
  recall_ids TEXT NOT NULL DEFAULT '[]',
  skills_used TEXT NOT NULL DEFAULT '[]',
  owner_signal TEXT NOT NULL DEFAULT 'none',
  review TEXT,
  ms INTEGER NOT NULL DEFAULT 0,
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS outcomes_agent_seq ON outcomes(agent_id, seq);
CREATE INDEX IF NOT EXISTS outcomes_session ON outcomes(session_id, seq);
`;

/**
 * C17 (v1.1.0, docs/78-v110-design.md 6.2): the background job queue, derived from the ledger (projection.ts applyBg):
 * bg_job records, turn_outcome with review set, cron_run of the system handover / background jobs, and bg_job_run for
 * the state of each try. Rebuilt from the ledger like every derived table; the cursor is the ledger seq. Created with
 * IF NOT EXISTS on every open like OUTCOMES_SQL (no schema_version bump: an older build must still open this node.db).
 * state: waiting | running | done | gave_up | skipped. attempts = failed tries (a stopped try does not count).
 * One waiting job per dedupe_key (partial unique index): a newer job with the same key replaces the waiting one.
 */
export const BG_JOBS_SQL = `
CREATE TABLE IF NOT EXISTS bg_jobs (
  job_id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  for_agent TEXT,
  ref TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL,
  state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_try_at TEXT,
  last_error TEXT,
  last_status TEXT,
  last_run_at TEXT,
  created_at TEXT NOT NULL,
  created_seq INTEGER NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bg_jobs_state ON bg_jobs(state, created_seq);
CREATE UNIQUE INDEX IF NOT EXISTS bg_jobs_waiting_key ON bg_jobs(dedupe_key) WHERE state = 'waiting';
`;

/**
 * C12 (v1.1.0 M13, docs/78-v110-design.md 5.1, "node.db migration v4"): skill run history, failure groups and skill health,
 * derived from the skill_run / skill_health_review / skill_hold_lifted / skill_write ledger events (skill_runs.ts). Like
 * OUTCOMES_SQL and BG_JOBS_SQL it is additive and created with IF NOT EXISTS on every open, with no schema_version bump (C4
 * and C17 took the "v2" and "v3" slots the same way): a bump would make an older build refuse this node.db after a rollback.
 * skill_runs keeps per skill the newest 50 rows plus the last good run, the first bad run and the first run of every fp;
 * older rows only raise their group count in skill_failures (one row per skill and fp). skill_health: one row per skill.
 */
export const SKILL_RUNS_SQL = `
CREATE TABLE IF NOT EXISTS skill_runs (
  run_id TEXT PRIMARY KEY,
  skill TEXT NOT NULL,
  seq INTEGER NOT NULL,
  at TEXT NOT NULL,
  skill_kind TEXT NOT NULL DEFAULT 'learned',
  steps_version INTEGER,
  skill_hash TEXT,
  via TEXT,
  result TEXT NOT NULL,
  judged TEXT NOT NULL DEFAULT '',
  fp TEXT NOT NULL DEFAULT '',
  failed_step INTEGER,
  failed_step_text TEXT,
  error_code TEXT,
  error_text TEXT,
  page_sig TEXT,
  missing_target INTEGER NOT NULL DEFAULT 0,
  app_name TEXT,
  app_origin TEXT,
  app_version TEXT,
  kheira_version TEXT,
  machine TEXT,
  agent_id TEXT,
  turn_id TEXT,
  model TEXT,
  mission_id TEXT,
  task_id TEXT,
  inputs_hash TEXT,
  ms INTEGER,
  event_id TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS skill_runs_skill_seq ON skill_runs(skill, seq);
CREATE TABLE IF NOT EXISTS skill_failures (
  skill TEXT NOT NULL,
  fp TEXT NOT NULL,
  first_at TEXT NOT NULL,
  last_at TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  last_run_id TEXT NOT NULL,
  error_code TEXT,
  error_text TEXT,
  failed_step INTEGER,
  failed_step_text TEXT,
  skill_hash TEXT,
  PRIMARY KEY (skill, fp)
);
CREATE TABLE IF NOT EXISTS skill_health (
  skill TEXT PRIMARY KEY,
  state TEXT NOT NULL DEFAULT 'untested',
  wobbly INTEGER NOT NULL DEFAULT 0,
  runs INTEGER NOT NULL DEFAULT 0,
  good_runs INTEGER NOT NULL DEFAULT 0,
  good_test_runs INTEGER NOT NULL DEFAULT 0,
  bad_runs INTEGER NOT NULL DEFAULT 0,
  last_run_at TEXT,
  last_good_run TEXT,
  first_bad_run TEXT,
  fails_in_row INTEGER NOT NULL DEFAULT 0,
  same_fail_in_row INTEGER NOT NULL DEFAULT 0,
  held_since TEXT,
  hold_fp TEXT,
  hold_lifted_at TEXT,
  last_working_hash TEXT,
  retired INTEGER NOT NULL DEFAULT 0,
  cause TEXT,
  action TEXT,
  why TEXT,
  review_by TEXT,
  review_for TEXT,
  reviewed_at TEXT,
  needs_attention INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
`;

/**
 * D1 (v1.1.1 M8, research/v1.1-memory-skills/05-v1.1.1-design.md D1): facts with time. One row per memory item that was
 * remembered with a subject and kind (owner / timezone): the same (agent, subject, kind) has at most one open row, and a new
 * value closes the old one (remember.ts). Shape of Mnemosyne core/triples.py TripleStore (subject, predicate, valid_from,
 * valid_until), without a second store: the value is the memory item. Filled by projection.ts from the memory_write
 * payload, so it is rebuilt from the ledger. Created with IF NOT EXISTS on every open like OUTCOMES_SQL (no schema_version
 * bump: an older build must still open this node.db after a rollback).
 */
export const FACTS_SQL = `
CREATE TABLE IF NOT EXISTS memory_facts (
  item_id TEXT PRIMARY KEY,
  agent_id TEXT,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT
);
CREATE INDEX IF NOT EXISTS memory_facts_key ON memory_facts(agent_id, subject, kind, valid_from);
`;

/**
 * D2 (v1.1.1 M7, research/v1.1-memory-skills/05-v1.1.1-design.md D2): conflicts the save check flagged. One row per pair of
 * memory items (a < b, so a pair is flagged once), from the ledger event memory_conflict {a, b, why}. Both items stay open;
 * the pair is "open" while both items are (the owner resolves it in chat with memory_manage keep, which closes the other
 * side). Filled by projection.ts, so it is rebuilt from the ledger. Created with IF NOT EXISTS on every open like FACTS_SQL
 * (no schema_version bump: an older build must still open this node.db after a rollback).
 */
export const CONFLICTS_SQL = `
CREATE TABLE IF NOT EXISTS memory_conflicts (
  conflict_id TEXT PRIMARY KEY,
  agent_id TEXT,
  a TEXT NOT NULL,
  b TEXT NOT NULL,
  why TEXT NOT NULL DEFAULT '',
  flagged_at TEXT NOT NULL,
  seq INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS memory_conflicts_pair ON memory_conflicts(a, b);
CREATE INDEX IF NOT EXISTS memory_conflicts_b ON memory_conflicts(b);
`;

/**
 * M10 (v1.1.2, research/v1.1-memory-skills/06-v1.1.2-design.md decision 2): per-lesson usage and outcome counts
 * filled by projection.ts from turn_outcome.recall_ids x (result, owner_signal). Rebuilt from the ledger.
 * Created with IF NOT EXISTS on every open (no schema_version bump).
 */
export const LESSON_USE_SQL = `
CREATE TABLE IF NOT EXISTS lesson_use (
  item_id TEXT PRIMARY KEY,
  used INTEGER NOT NULL DEFAULT 0,
  helped INTEGER NOT NULL DEFAULT 0,
  hurt INTEGER NOT NULL DEFAULT 0,
  last_used TEXT NOT NULL
);
`;

/**
 * v1.1.2 M11 (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3 and 6): workflow skills from successful runs.
 * `workflow_steps` holds one row per tool call of a turn that has no outcome yet (the normalised step, never the raw args);
 * the turn's first turn_outcome folds them into `workflow_seen` and deletes them. `workflow_seen` keeps one row per step
 * fingerprint of an ok run with >= 3 steps: the first run, how many ok runs, and the second run (the one that makes a
 * candidate for the daily `workflow` job). Filled by projection.ts, so both are rebuilt from the ledger. Created with
 * IF NOT EXISTS on every open (no schema_version bump).
 */
export const WORKFLOW_SQL = `
CREATE TABLE IF NOT EXISTS workflow_steps (
  turn_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  agent_id TEXT,
  step TEXT NOT NULL,
  ts TEXT NOT NULL,
  PRIMARY KEY (turn_id, seq)
);
CREATE TABLE IF NOT EXISTS workflow_seen (
  fingerprint TEXT PRIMARY KEY,
  steps TEXT NOT NULL,
  first_turn TEXT NOT NULL,
  first_agent TEXT,
  first_at TEXT NOT NULL,
  ok_runs INTEGER NOT NULL DEFAULT 0,
  second_turn TEXT,
  second_agent TEXT,
  second_at TEXT,
  last_turn TEXT NOT NULL,
  last_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS workflow_seen_second ON workflow_seen(second_at);
`;

/** Derived tables: dropped and replayed by Projector.rebuild(). */
export const DERIVED_SQL = `
CREATE TABLE IF NOT EXISTS ledger_events (
  event_id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL,
  kind TEXT NOT NULL,
  agent_id TEXT,
  session_id TEXT,
  ts TEXT NOT NULL,
  sensitivity TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_events_seq ON ledger_events(seq);
CREATE TABLE IF NOT EXISTS memory_items (
  item_id TEXT PRIMARY KEY,
  agent_id TEXT,
  scope TEXT NOT NULL CHECK (scope IN ('node', 'project', 'fleet')),
  project TEXT,
  sensitivity TEXT NOT NULL CHECK (sensitivity IN ('public', 'internal', 'secret')),
  text TEXT NOT NULL,
  confidence REAL,
  importance REAL NOT NULL DEFAULT 0.5,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  supersedes TEXT,
  source_event_ids TEXT NOT NULL,
  fleet_version INTEGER,
  close_reason TEXT,
  event_ids TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS memory_items_agent ON memory_items(agent_id);
CREATE TABLE IF NOT EXISTS chunks (
  rid INTEGER PRIMARY KEY AUTOINCREMENT,
  chunk_id TEXT NOT NULL UNIQUE,
  source TEXT NOT NULL CHECK (source IN ('event', 'capsule', 'item', 'skill')),
  source_id TEXT NOT NULL,
  part INTEGER NOT NULL DEFAULT 0,
  text TEXT NOT NULL,
  tokens INTEGER NOT NULL,
  agent_id TEXT,
  session_id TEXT,
  seq INTEGER,
  ts TEXT,
  kind TEXT,
  sensitivity TEXT NOT NULL,
  event_id TEXT
);
CREATE INDEX IF NOT EXISTS chunks_source ON chunks(source, source_id);
CREATE INDEX IF NOT EXISTS chunks_agent_seq ON chunks(agent_id, seq);
CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks USING fts5(
  text, content='chunks', content_rowid='rid', tokenize='porter unicode61'
);
CREATE VIRTUAL TABLE IF NOT EXISTS fts_chunks_tri USING fts5(
  text, content='chunks', content_rowid='rid', tokenize='trigram'
);
CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO fts_chunks(rowid, text) VALUES (new.rid, new.text);
  INSERT INTO fts_chunks_tri(rowid, text) VALUES (new.rid, new.text);
END;
CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO fts_chunks(fts_chunks, rowid, text) VALUES ('delete', old.rid, old.text);
  INSERT INTO fts_chunks_tri(fts_chunks_tri, rowid, text) VALUES ('delete', old.rid, old.text);
END;
CREATE TABLE IF NOT EXISTS capsules (
  capsule_id TEXT PRIMARY KEY,
  level TEXT NOT NULL,
  agent_id TEXT,
  session_id TEXT,
  covers_first TEXT,
  covers_last TEXT,
  covers_first_seq INTEGER,
  covers_last_seq INTEGER,
  children TEXT NOT NULL DEFAULT '[]',
  text TEXT NOT NULL,
  fields_json TEXT NOT NULL DEFAULT '{}',
  model TEXT,
  prompt_version TEXT,
  event_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  sensitivity TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS capsules_agent ON capsules(agent_id, covers_first_seq);
CREATE TABLE IF NOT EXISTS sessions (
  session_id TEXT PRIMARY KEY,
  agent_id TEXT,
  title TEXT,
  origin TEXT NOT NULL CHECK (origin IN ('human', 'automation')),
  started_at TEXT NOT NULL,
  last_event_seq INTEGER NOT NULL
);
${OUTCOMES_SQL}
${BG_JOBS_SQL}
${SKILL_RUNS_SQL}
${FACTS_SQL}
${CONFLICTS_SQL}
${LESSON_USE_SQL}
${WORKFLOW_SQL}`;

export const DERIVED_TABLES = [
  "ledger_events",
  "memory_items",
  "fts_chunks",
  "fts_chunks_tri",
  "chunks",
  "capsules",
  "sessions",
  "outcomes",
  "bg_jobs",
  "skill_runs",
  "skill_failures",
  "skill_health",
  "memory_facts",
  "memory_conflicts",
  "lesson_use",
  "workflow_steps",
  "workflow_seen",
];

const MIGRATIONS: { version: number; name: string; up: (db: DatabaseSync) => void }[] = [
  {
    version: 1,
    name: "node.db v1: items, chunks, fts (porter + trigram), capsules, sessions, generations, cursor",
    up: (db) => db.exec(DERIVED_SQL),
  },
];

/** Opened node.db with its statement cache, vector status and embedding generations. */
export class NodeDb {
  readonly db: DatabaseSync;
  readonly path: string;
  readonly vectors: VectorStatus;
  readonly embeddings: EmbeddingManager;
  #stmts = new Map<string, StatementSync>();
  #txDepth = 0;
  #closed = false;

  constructor(db: DatabaseSync, path: string, vectors: VectorStatus) {
    this.db = db;
    this.path = path;
    this.vectors = vectors;
    this.embeddings = new EmbeddingManager(this);
  }

  get closed(): boolean {
    return this.#closed;
  }

  /** Cached prepared statement. */
  stmt(sql: string): StatementSync {
    let s = this.#stmts.get(sql);
    if (s === undefined) {
      s = this.db.prepare(sql);
      this.#stmts.set(sql, s);
    }
    return s;
  }

  /** Forget cached statements (after DROP TABLE, statements on dropped tables are stale). */
  resetStatements(): void {
    this.#stmts.clear();
  }

  /** Run fn in one IMMEDIATE transaction (nested calls join the outer one). fn must be synchronous. */
  tx<T>(fn: () => T): T {
    if (this.#txDepth > 0) {
      this.#txDepth++;
      try {
        return fn();
      } finally {
        this.#txDepth--;
      }
    }
    this.db.exec("BEGIN IMMEDIATE");
    this.#txDepth = 1;
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK");
      } catch {
        // already rolled back
      }
      throw err;
    } finally {
      this.#txDepth = 0;
    }
  }

  cursor(projection = "ledger"): number {
    const row = this.stmt("SELECT last_seq FROM projection_cursor WHERE projection = ?").get(projection) as
      | { last_seq: number }
      | undefined;
    return row?.last_seq ?? 0;
  }

  setCursor(seq: number, projection = "ledger"): void {
    this.stmt(
      "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) " +
        "ON CONFLICT(projection) DO UPDATE SET last_seq = excluded.last_seq",
    ).run(projection, seq);
  }

  schemaVersion(): number {
    const row = this.stmt("SELECT MAX(schema_version) AS v FROM migrations").get() as { v: number | null };
    return row.v ?? 0;
  }

  status(): NodeDbStatus {
    const count = (table: string): number =>
      (this.stmt(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    const sqliteVersion = (this.stmt("SELECT sqlite_version() AS v").get() as { v: string }).v;
    return {
      schema_version: this.schemaVersion(),
      sqlite_version: sqliteVersion,
      vectors: { ...this.vectors },
      generations: this.embeddings.listGenerations().map((g) => ({
        generation: g.generation,
        model_id: g.modelId,
        dim: g.dim,
        quantizer: g.quantizer,
        state: g.state,
        licence: g.licence,
        embedded: this.embeddings.countVectors(g.generation),
      })),
      query_generation: this.embeddings.queryGeneration()?.generation ?? null,
      chunks: count("chunks"),
      items: count("memory_items"),
      capsules: count("capsules"),
      sessions: count("sessions"),
      cursor: this.cursor(),
    };
  }

  /** Stop the background re-embed loops and close the file (Windows needs this before removing the dir). */
  async close(): Promise<void> {
    if (this.#closed) return;
    await this.embeddings.stop();
    this.#closed = true;
    this.#stmts.clear();
    this.db.close();
  }
}

function loadVectors(db: DatabaseSync, opts: OpenOptions): VectorStatus {
  if (!opts.vectors) return { enabled: false, reason: "vectors disabled by configuration" };
  try {
    let path = opts.extensionPath;
    if (path === undefined) {
      const require = createRequire(import.meta.url);
      const vec = require("sqlite-vec") as { getLoadablePath(): string };
      path = vec.getLoadablePath();
    }
    db.loadExtension(path);
    const row = db.prepare("SELECT vec_version() AS v").get() as { v: string };
    return { enabled: true, version: row.v };
  } catch (err) {
    return { enabled: false, reason: `sqlite-vec failed to load: ${(err as Error).message}` };
  } finally {
    // X2: lock extension loading right after the load, whatever happened.
    db.enableLoadExtension(false);
  }
}

/**
 * Open (or create) node.db at path: WAL, synchronous=FULL, foreign keys, migrations, sqlite-vec when asked.
 * With vectors off or sqlite-vec missing everything but vector search works and status() says why.
 */
export function openNodeDb(path: string, opts: OpenOptions): NodeDb {
  const db = new DatabaseSync(path, { allowExtension: true });
  let vectors: VectorStatus;
  try {
    vectors = loadVectors(db, opts);
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = FULL");
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec(BASE_SQL);
    const current = (db.prepare("SELECT MAX(schema_version) AS v FROM migrations").get() as { v: number | null })
      .v ?? 0;
    if (current > SCHEMA_VERSION) {
      throw new Error(`node.db schema_version ${current} is newer than this build (${SCHEMA_VERSION})`);
    }
    for (const m of MIGRATIONS) {
      if (m.version <= current) continue;
      db.exec("BEGIN IMMEDIATE");
      try {
        m.up(db);
        db.prepare("INSERT INTO migrations(schema_version, name, applied_at) VALUES (?, ?, ?)").run(
          m.version,
          m.name,
          new Date().toISOString(),
        );
        db.exec("COMMIT");
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      }
    }
    db.exec(OUTCOMES_SQL); // C4: additive derived table, present on a node.db made before it (see OUTCOMES_SQL)
    db.exec(BG_JOBS_SQL); // C17: the same for the background job queue
    db.exec(SKILL_RUNS_SQL); // C12: the same for skill run history, failure groups and skill health
    db.exec(FACTS_SQL); // D1: the same for facts with time (subject + kind)
    db.exec(CONFLICTS_SQL); // D2: the same for the save check's flagged conflicts
    db.exec(LESSON_USE_SQL); // M10: the same for lesson usage / helped / hurt counts
    db.exec(WORKFLOW_SQL); // M11: the same for workflow step fingerprints
  } catch (err) {
    db.close();
    throw err;
  }
  const node = new NodeDb(db, path, vectors);
  node.embeddings.init();
  return node;
}
