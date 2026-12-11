// C17 (Kheira v1.1.0, docs/78-v110-design.md 6.2 "The queue"): the derived bg_jobs table of node.db.
// Jobs come from records written anyway (turn_outcome with review, cron_run of the handover / background system jobs,
// the first cron_job of system:background:daily); bg_job only for an owner_change; bg_job_run moves each job's state.
// Rebuild from the ledger gives the same rows (ADR-004).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DERIVED_TABLES, type NodeDb } from "./db.ts";
import { BG_DAILY_JOB_ID, Projector, bgCounts, bgJob, bgLastDone, bgReadyJobs } from "./projection.ts";
import { fixture } from "./testdata/helpers.ts";

function outcome(turnId: string, session: string, review: string | undefined, agent = "a1"): Record<string, unknown> {
  return { turn_id: turnId, session_id: session, agent_id: agent, goal: "g", result: "done", steps: 1, tools_failed: 0, owner_signal: "none", ms: 10, ...(review ? { review } : {}) };
}

function all(db: NodeDb): Record<string, unknown>[] {
  return db.db.prepare("SELECT job_id, kind, for_agent, ref, dedupe_key, state, attempts, next_try_at FROM bg_jobs ORDER BY job_id").all() as Record<string, unknown>[];
}

test("a turn_outcome with review set makes one review job; two from one session keep only the newest", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.push({ kind: "turn_outcome", session_id: "s1", payload: outcome("t-1", "s1", "3 tool calls") });
  ledger.push({ kind: "turn_outcome", session_id: "s2", payload: outcome("t-2", "s2", undefined) }); // no review: no job
  ledger.push({ kind: "turn_outcome", session_id: "s1", payload: outcome("t-3", "s1", "owner corrected") });
  ledger.push({ kind: "turn_outcome", session_id: "s1", payload: { ...outcome("t-3", "s1", "x"), update: true } }); // late signal: no job
  ledger.push({ kind: "turn_outcome", agent_id: "background", session_id: "bg", payload: outcome("t-4", "bg", "x", "background") });
  await new Projector({ db, read: ledger.read }).sync();
  const rows = all(db);
  assert.equal(rows.length, 1, JSON.stringify(rows));
  assert.equal(rows[0]!.kind, "review");
  assert.equal(rows[0]!.ref, "t-3", "the newest turn of the session wins");
  assert.equal(rows[0]!.for_agent, "a1");
  assert.equal(rows[0]!.dedupe_key, "review:s1");
  assert.ok(DERIVED_TABLES.includes("bg_jobs"));
});

test("bg_job_run moves a job: started, stopped keeps the attempt, failed retries after 1 h and 6 h, the third failure gives up", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.push({ kind: "bg_job", agent_id: "background", payload: { job_id: "j1", kind: "owner_change", for_agent: "a1", ref: "skill:x restore", dedupe_key: "owner:1" } });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  assert.equal(bgReadyJobs(db, "2026-11-01T00:00:05.000Z")[0]?.job_id, "j1");

  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "j1", status: "started", attempt: 1 } });
  await p.sync();
  assert.equal(bgJob(db, "j1")?.state, "running");
  assert.equal(bgReadyJobs(db, "2026-11-02T00:00:00.000Z").length, 0);
  assert.deepEqual(bgCounts(db), { waiting: 0, running: 1 });

  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "j1", status: "stopped", attempt: 1 } });
  await p.sync();
  assert.equal(bgJob(db, "j1")?.state, "waiting");
  assert.equal(bgJob(db, "j1")?.attempts, 0, "stopped is not failed");

  const f1 = ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "j1", status: "failed", attempt: 1, error: "x".repeat(400) } });
  await p.sync();
  const j = bgJob(db, "j1")!;
  assert.equal(j.state, "waiting");
  assert.equal(j.attempts, 1);
  assert.equal(j.next_try_at, new Date(Date.parse(f1.ts) + 3_600_000).toISOString());
  assert.equal(j.last_error?.length, 300);
  assert.equal(bgReadyJobs(db, f1.ts).length, 0, "not handed out before the retry time");
  assert.equal(bgReadyJobs(db, j.next_try_at!).length, 1);

  const f2 = ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "j1", status: "failed", attempt: 2 } });
  await p.sync();
  assert.equal(bgJob(db, "j1")!.next_try_at, new Date(Date.parse(f2.ts) + 6 * 3_600_000).toISOString());
  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "j1", status: "gave_up", attempt: 3 } });
  await p.sync();
  assert.equal(bgJob(db, "j1")!.state, "gave_up");
  assert.equal(bgJob(db, "j1")!.attempts, 3);
});

test("handover cron runs make one handover job per agent that spoke; the daily job makes curator, health_sweep, failure_notes, workflow, share; install jobs once", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.userMsg("hi", { agent_id: "overlord" });
  ledger.userMsg("hi", { agent_id: "coder" });
  ledger.userMsg("bg text", { agent_id: "background" });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: "system:handover:day", run_id: "r1", outcome: "running" } });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: "system:handover:day", run_id: "r1", outcome: "ok" } }); // same run: no copy
  ledger.push({ kind: "cron_job", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, spec: "30 3 * * *" } });
  ledger.push({ kind: "cron_job", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, spec: "45 3 * * *" } });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r2", outcome: "ok" } });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: "user-job", run_id: "r3", outcome: "ok" } });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const rows = all(db);
  const handovers = rows.filter((r) => r.kind === "handover");
  assert.deepEqual(handovers.map((r) => r.for_agent), ["coder", "overlord"]);
  assert.ok(handovers.every((r) => r.ref === "day"));
  assert.deepEqual(rows.filter((r) => r.for_agent === null).map((r) => r.kind).sort(), ["curator", "failure_notes", "health_sweep", "migrate_profile", "migrate_skill_format", "share", "workflow"]); // v1.1.2 M12: share

  // ordering: an owner_change goes first, then reviews, then the rest (oldest first)
  ledger.push({ kind: "turn_outcome", session_id: "s9", payload: outcome("t-9", "s9", "x") });
  ledger.push({ kind: "bg_job", agent_id: "background", payload: { job_id: "own", kind: "owner_change", ref: "undo 7", dedupe_key: "own" } });
  await p.sync();
  const ready = bgReadyJobs(db, "2030-01-01T00:00:00.000Z");
  assert.equal(ready[0]!.job_id, "own");
  assert.equal(ready[1]!.kind, "review");
  assert.equal(ready[2]!.kind, "handover");

  // heartbeat: last done per kind
  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "curator:r2", status: "done", attempt: 1 } });
  await p.sync();
  assert.ok(bgLastDone(db).has("curator"));

  // rebuild from the ledger gives the same rows
  const before = all(db);
  await p.rebuild();
  assert.deepEqual(all(db), before);
});
