// v1.1.2 M10 strategy lessons (research/v1.1-memory-skills/06-v1.1.2-design.md decisions 1 and 6): the queue side.
// Every finished task queues one `lesson` job (a turn_outcome with steps >= 2, or a mission task end), for ok AND failed
// results; a trivial, background, stopped or asked turn and the late owner_signal update queue nothing. bg_jobs only (no new
// table); rebuild from the ledger gives the same rows (ADR-004).
import { test } from "node:test";
import assert from "node:assert/strict";
import { BG_AGENT, LESSON_JOB, LESSON_MIN_STEPS, Projector, bgReadyJobs, lessonAgent } from "./projection.ts";
import { fixture } from "./testdata/helpers.ts";

function outcome(turnId: string, result: string, steps: number, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { turn_id: turnId, session_id: `s-${turnId}`, agent_id: "overlord", goal: `goal of ${turnId}`, result, steps, tools_failed: 0, owner_signal: "none", ms: 10, ...extra };
}

test("M10: 6 finished tasks (3 ok, 2 failed, 1 trivial) queue 5 lesson jobs; background, stopped, asked and updates queue none", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  assert.equal(LESSON_JOB, "lesson");
  assert.equal(LESSON_MIN_STEPS, 2);
  const push = (p: Record<string, unknown>, agent = "overlord") => ledger.push({ kind: "turn_outcome", agent_id: agent, session_id: String(p.session_id), payload: p });
  push(outcome("ok-1", "done", 3, { review: "3 tool calls" }));
  push(outcome("ok-2", "done", 2));
  push(outcome("ok-3", "done", 0, { mission_id: "m1", task_id: "task-7" })); // a mission task end: no step count needed
  push(outcome("fail-1", "failed", 4, { tools_failed: 2 }));
  push(outcome("fail-2", "capped", 9));
  push(outcome("trivial", "done", 1)); // one tool call, no mission task: trivial
  // never a lesson:
  push({ ...outcome("bg-1", "done", 5), agent_id: BG_AGENT }, BG_AGENT); // the background agent's own work (K5)
  push(outcome("stop-1", "stopped", 5)); // the owner stopped it: the task did not finish
  push(outcome("ask-1", "asked", 3)); // waiting on the owner's answer
  push({ ...outcome("ok-1", "done", 3), owner_signal: "thanks", update: true }); // the late owner_signal record
  push(outcome("ok-1", "done", 3)); // the same turn projected again: still one job
  const p = new Projector({ db, read: ledger.read });
  await p.sync();

  const rows = () =>
    db.db.prepare("SELECT job_id, kind, for_agent, ref, dedupe_key, state FROM bg_jobs WHERE kind = 'lesson' ORDER BY created_seq").all().map((r) => ({ ...r })) as Record<string, unknown>[];
  assert.deepEqual(
    rows().map((r) => r.ref),
    ["ok-1", "ok-2", "ok-3", "fail-1", "fail-2"],
  );
  for (const r of rows()) {
    assert.equal(r.job_id, `lesson:${r.ref}`);
    assert.equal(r.dedupe_key, `lesson:${r.ref}`, "one job per task: a newer task never replaces an older one");
    assert.equal(r.for_agent, "overlord");
    assert.equal(r.state, "waiting");
  }
  // the review job of ok-1 is still queued as before
  assert.equal((db.db.prepare("SELECT COUNT(*) AS n FROM bg_jobs WHERE kind = 'review'").get() as { n: number }).n, 1);
  // hand-out: lessons after the reviews, before sleep (the default place)
  const ready = bgReadyJobs(db, "2030-01-01T00:00:00.000Z", 50).map((j) => j.kind);
  assert.equal(ready[0], "review");
  assert.deepEqual(ready.filter((k) => k === "lesson").length, 5);

  // rebuild from the ledger gives the same rows
  const before = rows();
  await p.rebuild();
  assert.deepEqual(rows(), before);
});

test("M10: lessonAgent is the one rule (the job re-checks the turn with it)", () => {
  const base = outcome("x", "done", 2);
  assert.equal(lessonAgent(base, null), "overlord");
  assert.equal(lessonAgent({ ...base, agent_id: undefined }, "coder"), "coder");
  assert.equal(lessonAgent({ ...base, steps: 1 }, null), null);
  assert.equal(lessonAgent({ ...base, steps: 1, task_id: "t1" }, null), "overlord");
  assert.equal(lessonAgent({ ...base, result: "failed" }, null), "overlord");
  assert.equal(lessonAgent({ ...base, result: "capped" }, null), "overlord");
  assert.equal(lessonAgent({ ...base, result: "stopped" }, null), null);
  assert.equal(lessonAgent({ ...base, result: "asked" }, null), null);
  assert.equal(lessonAgent({ ...base, agent_id: BG_AGENT }, null), null);
  assert.equal(lessonAgent({ ...base, update: true }, null), null);
  assert.equal(lessonAgent({ ...base, turn_id: undefined }, null), null);
});
