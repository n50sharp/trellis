// v1.1.2 M11 workflow skills (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 3 and 6): the queue side.
// Every ok turn (or mission task) with >= 3 tool steps folds its step fingerprint (tool names + normalised key args) into the
// derived table workflow_seen(fingerprint, first_turn, ok_runs); the second ok run of a fingerprint is a candidate for the
// daily `workflow` job (queued by the system:background:daily run, handed out after `sleep`). One run, a failed run, a run
// with fewer steps or the background agent's own run make no candidate. Rebuild from the ledger gives the same rows (ADR-004).
import { test } from "node:test";
import assert from "node:assert/strict";
import { DERIVED_TABLES } from "./db.ts";
import {
  BG_DAILY_JOB_ID,
  BG_KIND_LAST,
  BG_KIND_ORDER,
  DAILY_KINDS,
  Projector,
  WORKFLOW_JOB,
  WORKFLOW_MIN_STEPS,
  bgReadyJobs,
  workflowCandidates,
  workflowFingerprint,
  workflowStep,
} from "./projection.ts";
import { fixture, type FakeLedger } from "./testdata/helpers.ts";

type Step = { tool: string; args: Record<string, unknown> };

/** The same 4 steps; only the values that change from run to run (paths, text, numbers) differ. */
function fourSteps(n: number): Step[] {
  return [
    { tool: "browser", args: { action: "open", url: `https://example.com/report/${n}` } },
    { tool: "read_file", args: { path: `/home/ngom/reports/march-${n}.xlsx` } },
    { tool: "shell", args: { command: `python3 convert.py --in march-${n}.xlsx --out out-${n}.csv` } },
    { tool: "send_message", args: { to: "owner", text: `Report ${n} is ready` } },
  ];
}

/** One turn of `agent`: its tool calls (with turn_id) and its first turn_outcome record. */
function run(ledger: FakeLedger, o: { turn: string; agent?: string; result?: string; steps: Step[]; task_id?: string }): void {
  const agent = o.agent ?? "overlord";
  const session = `s-${o.turn}`;
  ledger.userMsg(`do the report ${o.turn}`, { agent_id: agent, session_id: session, turn_id: o.turn });
  o.steps.forEach((s, i) => {
    ledger.push({ kind: "tool_call", agent_id: agent, session_id: session, turn_id: o.turn, payload: { tool_call_id: `${o.turn}-c${i}`, tool: s.tool, args: s.args } });
    ledger.push({ kind: "tool_result", agent_id: agent, session_id: session, turn_id: o.turn, payload: { tool_call_id: `${o.turn}-c${i}`, ok: true, content: [] } });
  });
  ledger.push({
    kind: "turn_outcome",
    agent_id: agent,
    session_id: session,
    turn_id: o.turn,
    payload: {
      turn_id: o.turn,
      session_id: session,
      agent_id: agent,
      goal: "do the report",
      result: o.result ?? "done",
      steps: o.steps.length,
      tools_failed: 0,
      owner_signal: "none",
      ms: 10,
      ...(o.task_id ? { mission_id: "m1", task_id: o.task_id } : {}),
    },
  });
}

const seen = (db: import("./db.ts").NodeDb) =>
  db.db.prepare("SELECT fingerprint, first_turn, ok_runs, second_turn FROM workflow_seen ORDER BY first_turn").all().map((r) => ({ ...r })) as Array<{ fingerprint: string; first_turn: string; ok_runs: number; second_turn: string | null }>;

test("M11 step fingerprint: tool names + key args; values that change from run to run do not count", () => {
  assert.equal(WORKFLOW_MIN_STEPS, 3);
  const a = fourSteps(1).map((s) => workflowStep(s.tool, s.args));
  const b = fourSteps(2).map((s) => workflowStep(s.tool, s.args));
  assert.deepEqual(a, b);
  assert.equal(workflowFingerprint(a), workflowFingerprint(b));
  assert.match(workflowFingerprint(a), /^[0-9a-f]{12}$/);
  // the key args: an action or the command's program changes the step; a path or a text does not
  assert.notEqual(workflowStep("browser", { action: "open", url: "x" }), workflowStep("browser", { action: "click", url: "x" }));
  assert.notEqual(workflowStep("shell", { command: "python3 a.py" }), workflowStep("shell", { command: "rm a.py" }));
  assert.equal(workflowStep("read_file", { path: "/a/b.txt" }), workflowStep("read_file", { path: "/c/d.md" }));
  // no raw value is kept: a secret in an argument never reaches the stored step
  assert.ok(!workflowStep("shell", { command: "curl -H 'Authorization: Bearer sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd' x" }).includes("ABCDEFGHIJ"));
  // the order of steps is part of the fingerprint
  assert.notEqual(workflowFingerprint([a[0]!, a[1]!, a[2]!]), workflowFingerprint([a[1]!, a[0]!, a[2]!]));
});

test("M11: two ok runs with the same 4 steps -> one workflow_seen row with ok_runs 2 and one candidate for the daily workflow job", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  assert.ok(DERIVED_TABLES.includes("workflow_seen"), "workflow_seen is derived (rebuilt from the ledger)");
  assert.ok((DAILY_KINDS as readonly string[]).includes(WORKFLOW_JOB), "workflow is a daily kind");
  assert.ok(BG_KIND_LAST.indexOf(WORKFLOW_JOB) > BG_KIND_LAST.indexOf("sleep") && !BG_KIND_ORDER.includes(WORKFLOW_JOB), "workflow is handed out after sleep");
  run(ledger, { turn: "t-1", steps: fourSteps(1) });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  assert.deepEqual(seen(db).map((r) => [r.first_turn, r.ok_runs, r.second_turn]), [["t-1", 1, null]]);
  // a mission task by another agent with the same steps is the second ok run
  run(ledger, { turn: "t-2", agent: "coder", steps: fourSteps(2), task_id: "task-7" });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } });
  await p.sync();
  const rows = seen(db);
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0]!.first_turn, rows[0]!.ok_runs, rows[0]!.second_turn], ["t-1", 2, "t-2"]);

  // the daily run queues one machine-wide workflow job; it is handed out after sleep (last)
  const job = db.db.prepare("SELECT job_id, for_agent, ref, state FROM bg_jobs WHERE kind = 'workflow'").all().map((r) => ({ ...r }));
  assert.deepEqual(job, [{ job_id: "workflow:r1", for_agent: null, ref: "r1", state: "waiting" }]);
  assert.equal(bgReadyJobs(db, "2030-01-01T00:00:00.000Z", 50).at(-1)!.kind, WORKFLOW_JOB);

  const cands = workflowCandidates(db, "workflow:r1");
  assert.equal(cands.length, 1);
  assert.equal(cands[0]!.fingerprint, rows[0]!.fingerprint);
  assert.deepEqual(cands[0]!.first, { turn_id: "t-1", agent: "overlord" });
  assert.deepEqual(cands[0]!.second, { turn_id: "t-2", agent: "coder" });
  assert.equal(cands[0]!.steps.length, 4);
  assert.equal(cands[0]!.steps[0], workflowStep("browser", { action: "open", url: "u" }));

  // a third ok run counts, but is no new candidate: the next day's job has nothing
  run(ledger, { turn: "t-3", steps: fourSteps(3) });
  ledger.clock += 24 * 3_600_000;
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r2", outcome: "ok" } });
  await p.sync();
  assert.equal(seen(db)[0]!.ok_runs, 3);
  assert.deepEqual(workflowCandidates(db, "workflow:r2"), []);
  assert.equal(workflowCandidates(db, "workflow:r1").length, 1, "each job covers the runs since the job before it");
  assert.deepEqual(workflowCandidates(db, "curator:r1"), []);

  // rebuild from the ledger gives the same rows
  const before = { seen: seen(db), jobs: db.db.prepare("SELECT job_id, kind, ref, state FROM bg_jobs ORDER BY job_id").all() };
  await p.rebuild();
  assert.deepEqual({ seen: seen(db), jobs: db.db.prepare("SELECT job_id, kind, ref, state FROM bg_jobs ORDER BY job_id").all() }, before);
  // the per-turn step buffer is emptied once a turn has its outcome
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM workflow_steps").get() as { n: number }).n, 0);
});

test("M11: one run, a failed run, fewer than 3 steps or the background agent's run make no candidate", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  run(ledger, { turn: "ok-1", steps: fourSteps(1) });
  run(ledger, { turn: "fail-1", result: "failed", steps: fourSteps(2) }); // the same steps, but it failed
  run(ledger, { turn: "capped-1", result: "capped", steps: fourSteps(3) });
  run(ledger, { turn: "short-1", steps: fourSteps(4).slice(0, 2) });
  run(ledger, { turn: "short-2", steps: fourSteps(5).slice(0, 2) });
  run(ledger, { turn: "bg-1", agent: "background", steps: fourSteps(6) });
  run(ledger, { turn: "bg-2", agent: "background", steps: fourSteps(7) });
  ledger.push({ kind: "cron_run", agent_id: null as never, payload: { job_id: BG_DAILY_JOB_ID, run_id: "r1", outcome: "ok" } });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  assert.deepEqual(seen(db).map((r) => [r.first_turn, r.ok_runs]), [["ok-1", 1]]);
  assert.deepEqual(workflowCandidates(db, "workflow:r1"), []);
  // the job is queued anyway (the daily heartbeat); with nothing to do it makes no model call
  assert.ok(db.db.prepare("SELECT 1 AS x FROM bg_jobs WHERE job_id = 'workflow:r1'").get());
});
