import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LedgerAppendEventInput, LedgerAppendReceipt, LedgerEvent } from "@trellis/aux-sdk";
import { Scheduler } from "./scheduler.ts";
import { registerProjection, type NodeDbLike } from "./projection.ts";
import { generateUuidV7 } from "@trellis/aux-sdk";

class FakeLedger {
  readonly events: LedgerEvent[] = [];
  reads = 0;

  append = async (inputs: ReadonlyArray<LedgerAppendEventInput>): Promise<LedgerAppendReceipt[]> => {
    return inputs.map((inp) => {
      const seq = this.events.length + 1;
      const ev: LedgerEvent = {
        seq,
        event_id: generateUuidV7(),
        node_id: "node-test",
        ts: new Date(Date.parse("2026-11-21T10:00:00.000Z") + seq * 1000).toISOString(),
        agent_id: inp.agent_id ?? null,
        session_id: inp.session_id ?? null,
        turn_id: null,
        kind: inp.kind,
        principal: "aux:scheduler",
        sensitivity: inp.sensitivity,
        payload: inp.payload,
        blob_ref: inp.blob_ref ?? null,
        payload_hash: "sha256:" + "0".repeat(64),
        prev_hash: "sha256:" + "0".repeat(64),
        hash: "sha256:" + String(seq).padStart(64, "0"),
      };
      this.events.push(ev);
      return { event_id: ev.event_id, seq: ev.seq, hash: ev.hash, ts: ev.ts };
    });
  };

  read = async (fromSeq: number, limit: number): Promise<{ events: LedgerEvent[] }> => {
    this.reads++;
    return { events: this.events.filter((e) => e.seq >= fromSeq).slice(0, limit) };
  };
}

/** Mimics @trellis/memory's openNodeDb base tables (migrations v1 + projection_cursor). */
function openFakeNodeDb(dbPath: string): NodeDbLike & { close(): void } {
  const db = new DatabaseSync(dbPath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA synchronous = FULL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec(`
    CREATE TABLE IF NOT EXISTS migrations (
      schema_version INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      applied_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS projection_cursor (
      projection TEXT PRIMARY KEY,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
  `);
  const existing = db.prepare("SELECT MAX(schema_version) AS v FROM migrations").get() as { v: number | null };
  if ((existing.v ?? 0) === 0) {
    db.prepare("INSERT INTO migrations(schema_version, name, applied_at) VALUES (1, 'memory v1', ?)").run(
      new Date().toISOString(),
    );
  }
  return {
    db,
    tx<T>(fn: () => T): T {
      db.exec("BEGIN IMMEDIATE");
      try {
        const out = fn();
        db.exec("COMMIT");
        return out;
      } catch (err) {
        try {
          db.exec("ROLLBACK");
        } catch {
          // ignore
        }
        throw err;
      }
    },
    cursor(projection = "ledger"): number {
      const row = db
        .prepare("SELECT last_seq FROM projection_cursor WHERE projection = ?")
        .get(projection) as { last_seq: number } | undefined;
      return row?.last_seq ?? 0;
    },
    setCursor(seq: number, projection = "ledger"): void {
      db.prepare(
        "INSERT INTO projection_cursor(projection, last_seq) VALUES (?, ?) " +
          "ON CONFLICT(projection) DO UPDATE SET last_seq = excluded.last_seq",
      ).run(projection, seq);
    },
    close() {
      db.close();
    },
  };
}

test("projection projects cron_jobs and cron_runs, queries, and stays compatible with memory schema_version", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "trellis-sched-"));
  const dbPath = join(dir, "node.db");
  const nodeDb = openFakeNodeDb(dbPath);
  t.after(async () => {
    nodeDb.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const ledger = new FakeLedger();
  const proj = registerProjection(nodeDb, { read: ledger.read, batch: 2 });

  // Memory's migrations.schema_version stays 1 so openNodeDb() never rejects it
  const memVersion = (nodeDb.db.prepare("SELECT MAX(schema_version) AS v FROM migrations").get() as { v: number }).v;
  assert.equal(memVersion, 1);

  let now = Date.parse("2026-11-21T10:00:00.000Z");
  const clock = { now: () => now };
  let runSeq = 0;
  const scheduler = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async (job) => {
      runSeq++;
      if (job.job_id === "job-err") {
        throw new Error("agent offline");
      }
      return {
        ok: true,
        outputRef: `sha256:blob-${runSeq}`,
        sessionId: `sess-${runSeq}`,
      };
    },
  });

  await scheduler.upsertJob({
    job_id: "job-ok",
    agent_id: "a1",
    spec: "every 5m",
    model: "gpt-5",
    skills: ["daily-note"],
    prompt: "Run check",
  });
  await scheduler.upsertJob({
    job_id: "job-err",
    agent_id: "a2",
    spec: "2026-11-21T10:05:00Z",
  });

  // Unrelated ledger event should advance cursor without failing
  await ledger.append([{ kind: "user_msg", agent_id: "a1", sensitivity: "internal", payload: { content: "hi" } }]);

  now += 5 * 60_000;
  await scheduler.tick();
  now += 5 * 60_000;
  await scheduler.tick();

  const res = await proj.sync();
  assert.equal(res.cursor, ledger.events.length);
  assert.ok(res.applied > 0);
  // Idempotent second sync
  assert.equal((await proj.sync()).applied, 0);

  const jobs = proj.listJobs();
  assert.equal(jobs.length, 2);
  const jobOk = proj.getJob("job-ok");
  assert.equal(jobOk?.model, "gpt-5");
  assert.deepEqual(jobOk?.skills, ["daily-note"]);
  assert.equal(jobOk?.enabled, true);
  assert.equal(jobOk?.next_run_at, "2026-11-21T10:15:00.000Z");

  const jobErr = proj.getJob("job-err");
  assert.equal(jobErr?.enabled, false);
  assert.equal(jobErr?.next_run_at, null);
  assert.equal(jobErr?.one_shot, true);
  assert.equal(jobErr?.last_outcome, "error");

  const okRuns = proj.listRuns("job-ok", 10);
  assert.equal(okRuns.length, 2);
  assert.equal(okRuns[0]!.outcome, "ok");
  assert.equal(okRuns[0]!.model, "gpt-5");
  assert.equal(proj.runOutput(okRuns[0]!.run_id), okRuns[0]!.output_ref);
  assert.ok(proj.runOutput(okRuns[0]!.run_id)?.startsWith("sha256:blob-"));
  assert.equal(proj.listRuns("job-ok", 1).length, 1);

  const errRuns = proj.listRuns("job-err", 10);
  assert.equal(errRuns.length, 1);
  assert.equal(errRuns[0]!.outcome, "error");
  assert.equal(errRuns[0]!.error, "agent offline");
  assert.equal(proj.runOutput(errRuns[0]!.run_id), null);
  assert.equal(proj.runOutput("non-existent-run"), null);

  // Filter by agent_id
  assert.equal(proj.listJobs({ agent_id: "a1" }).length, 1);
  assert.equal(proj.listJobs({ enabled: false }).length, 1);
});

test("rebuilds identical cron_jobs and cron_runs after node.db deletion and via rebuild()", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "trellis-sched-rebuild-"));
  const dbPath = join(dir, "node.db");
  let nodeDb = openFakeNodeDb(dbPath);
  t.after(async () => {
    try {
      nodeDb.close();
    } catch {
      // may already be closed
    }
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const ledger = new FakeLedger();
  let now = Date.parse("2026-11-21T10:00:00.000Z");
  const scheduler = new Scheduler({
    clock: { now: () => now },
    ledger: ledger.append,
    dispatch: async () => ({ ok: true, outputRef: "sha256:report-1", sessionId: "s-1" }),
  });
  await scheduler.upsertJob({ job_id: "j1", agent_id: "a1", spec: "every 10m", tz: "America/New_York" });
  now += 10 * 60_000;
  await scheduler.tick();

  const proj1 = registerProjection(nodeDb, { read: ledger.read });
  await proj1.sync();

  const jobsBefore = proj1.listJobs();
  const runsBefore = proj1.listRuns("j1", 10);
  const outBefore = proj1.runOutput(runsBefore[0]!.run_id);

  // In-place rebuild()
  await proj1.rebuild();
  assert.deepEqual(proj1.listJobs(), jobsBefore);
  assert.deepEqual(proj1.listRuns("j1", 10), runsBefore);
  assert.equal(proj1.runOutput(runsBefore[0]!.run_id), outBefore);

  // Delete node.db completely and reopen from scratch
  nodeDb.close();
  for (const suffix of ["", "-wal", "-shm"]) {
    await rm(dbPath + suffix, { force: true });
  }
  nodeDb = openFakeNodeDb(dbPath);
  const proj2 = registerProjection(nodeDb, { read: ledger.read });
  assert.equal(proj2.cursor(), 0);
  await proj2.sync();

  assert.deepEqual(proj2.listJobs(), jobsBefore);
  assert.deepEqual(proj2.listRuns("j1", 10), runsBefore);
  assert.equal(proj2.runOutput(runsBefore[0]!.run_id), outBefore);
});
