// v1.1.1 D3 M9 nightly sleep pass (research/v1.1-memory-skills/05-v1.1.1-design.md D3, decision 4): the queue side.
// The daily cron run of system:background:daily queues one `sleep` job per agent that spoke in the last 24 h (never the
// background agent), next to curator / health_sweep / failure_notes; sleep is handed out after everything else (after the
// day's reviews, save checks and the 03:00 handover). Rebuild from the ledger gives the same rows (ADR-004).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BG_DAILY_JOB_ID, BG_KIND_LAST, BG_KIND_ORDER, DAILY_KINDS, Projector, bgReadyJobs, bgFirstQueued } from "./projection.ts";
import { fixture } from "./testdata/helpers.ts";

function outcome(turnId: string, session: string, agent = "overlord"): Record<string, unknown> {
  return { turn_id: turnId, session_id: session, agent_id: agent, goal: "g", result: "done", steps: 2, tools_failed: 0, owner_signal: "none", ms: 10, review: "x" };
}

test("D3: the daily run queues one sleep job per agent that spoke (never background); sleep is handed out last", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  assert.ok((DAILY_KINDS as readonly string[]).includes("sleep"), "sleep is a daily kind");
  assert.ok(BG_KIND_LAST.includes("sleep") && !BG_KIND_ORDER.includes("sleep"), "sleep goes after the rest, not before");
  ledger.userMsg("my timezone is Asia/Bangkok", { agent_id: "overlord", session_id: "s1" });
  ledger.userMsg("fix the build", { agent_id: "coder", session_id: "s2" });
  ledger.userMsg("bg text", { agent_id: "background", session_id: "bg" });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: "system:handover:day", run_id: "h1", outcome: "ok" } });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } }); // same run: no copy
  ledger.push({ kind: "turn_outcome", agent_id: "overlord", session_id: "s9", payload: outcome("t-9", "s9") }); // a later review
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const sleep = db.db.prepare("SELECT job_id, for_agent, ref, dedupe_key, state FROM bg_jobs WHERE kind = 'sleep' ORDER BY job_id").all().map((r) => ({ ...r })) as Record<string, unknown>[];
  assert.deepEqual(sleep, [
    { job_id: "sleep:r1:coder", for_agent: "coder", ref: "r1", dedupe_key: "sleep:coder", state: "waiting" },
    { job_id: "sleep:r1:overlord", for_agent: "overlord", ref: "r1", dedupe_key: "sleep:overlord", state: "waiting" },
  ]);
  // the machine-wide daily kinds stay as they were
  const machine = db.db.prepare("SELECT kind FROM bg_jobs WHERE for_agent IS NULL ORDER BY kind").all().map((r) => (r as { kind: string }).kind);
  assert.deepEqual(machine, ["curator", "failure_notes", "health_sweep", "share", "workflow"]); // v1.1.2 M11: workflow is machine-wide; M12: share too
  // hand-out order: review first, ..., the sleep jobs after the handover and the curator; M11's workflow job after sleep
  const ready = bgReadyJobs(db, "2030-01-01T00:00:00.000Z", 50).map((j) => j.kind);
  assert.equal(ready[0], "review");
  // v1.1.2 M12: share is handed out after workflow, and only once no workflow job waits (a skill kept today is shared today)
  assert.deepEqual(ready.slice(-3), ["sleep", "sleep", "workflow"]);
  assert.ok(!ready.includes("share"), "share waits for the workflow job");
  db.db.prepare("UPDATE bg_jobs SET state = 'done' WHERE kind = 'workflow'").run();
  assert.equal(bgReadyJobs(db, "2030-01-01T00:00:00.000Z", 50).at(-1)!.kind, "share");
  db.db.prepare("UPDATE bg_jobs SET state = 'waiting' WHERE kind = 'workflow'").run(); // back as the ledger says (rebuild check below)
  assert.ok(ready.indexOf("handover") < ready.indexOf("sleep") && ready.indexOf("curator") < ready.indexOf("sleep"));
  // the heartbeat's seed: when the first sleep job was queued
  assert.match(bgFirstQueued(db, "sleep") ?? "", /^2026-11-01T/);

  // a quiet day: nobody spoke in the 24 h before the next run -> no sleep job
  ledger.clock += 2 * 24 * 3_600_000;
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r2", outcome: "ok" } });
  await p.sync();
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM bg_jobs WHERE kind = 'sleep'").get() as { n: number }).n, 2);

  // rebuild from the ledger gives the same rows
  const all = () => db.db.prepare("SELECT job_id, kind, for_agent, ref, dedupe_key, state FROM bg_jobs ORDER BY job_id").all();
  const before = all();
  await p.rebuild();
  assert.deepEqual(all(), before);
});

test("D3: no sleep job ever queued -> no heartbeat seed", async (t) => {
  const { db } = await fixture(t, { vectors: false });
  assert.equal(bgFirstQueued(db, "sleep"), null);
});
