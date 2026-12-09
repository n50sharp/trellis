// v1.1.0 C15b (docs/78-v110-design.md 5.3, 6.2, 6.9 'C15'; CHANGELOG R186): a skill_run that leaves a skill worked-then-failed
// queues one skill_health bg_job through the projection (projection.ts queueSkillHealth), and only then.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { NodeDb } from "./db.ts";
import { Projector, SKILL_HEALTH_JOB } from "./projection.ts";
import { skillHealth } from "./skill_runs.ts";
import { fixture, type FakeLedger } from "./testdata/helpers.ts";

interface JobRow {
  job_id: string;
  kind: string;
  for_agent: string | null;
  ref: string;
  dedupe_key: string;
  state: string;
  created_seq: number;
}

function jobs(db: NodeDb, skill?: string): JobRow[] {
  const rows = db.stmt("SELECT job_id, kind, for_agent, ref, dedupe_key, state, created_seq FROM bg_jobs WHERE kind = ? ORDER BY job_id").all(SKILL_HEALTH_JOB) as unknown as JobRow[];
  return skill === undefined ? rows : rows.filter((r) => r.ref === `skill:${skill}`);
}

let n = 0;

function good(ledger: FakeLedger, skill: string, via = "agent"): string {
  const run_id = `${skill}-ok${++n}`;
  ledger.push({ kind: "skill_run", agent_id: "overlord", payload: { skill, run_id, result: "worked", via, skill_hash: "h1", steps_version: 1, machine: "pc1" } });
  return run_id;
}

function bad(ledger: FakeLedger, skill: string): string {
  const run_id = `${skill}-bad${++n}`;
  ledger.push({
    kind: "skill_run",
    agent_id: "overlord",
    payload: {
      skill,
      run_id,
      result: "failed",
      via: "agent",
      skill_hash: "h1",
      steps_version: 1,
      failed_step: { index: 2, text: "Click Publish" },
      error_code: "target_missing",
      error_text: 'Step 2 "Click Publish" not found',
      missing_target: true,
      machine: "pc1",
    },
  });
  return run_id;
}

function review(ledger: FakeLedger, skill: string, firstBad: string): void {
  ledger.push({ kind: "skill_health_review", agent_id: "background", payload: { skill, first_bad_run: firstBad, cause: "page changed", action: "repair", by: "rules" } });
}

test("C15b worked-then-failed queues exactly one skill_health job named after the first bad run; more failures of the streak add none", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const proj = new Projector({ db, read: ledger.read });
  good(ledger, "deploy");
  good(ledger, "deploy");
  const b1 = bad(ledger, "deploy");
  await proj.sync();
  assert.deepEqual(jobs(db, "deploy"), [], "one failure after good runs is wobbly: no job");
  bad(ledger, "deploy");
  await proj.sync();
  assert.equal(skillHealth(db, "deploy")?.state, "broken_after_working");
  const rows = jobs(db, "deploy");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.job_id, `skill_health:deploy:${b1}`);
  assert.equal(rows[0]!.kind, "skill_health");
  assert.equal(rows[0]!.ref, "skill:deploy");
  assert.equal(rows[0]!.dedupe_key, "skill_health:deploy");
  assert.equal(rows[0]!.for_agent, null);
  assert.equal(rows[0]!.state, "waiting");
  bad(ledger, "deploy");
  await proj.sync();
  assert.deepEqual(jobs(db, "deploy"), rows, "a third failure of the same streak adds nothing");

  // one good test run is enough to have worked
  good(ledger, "probe", "test");
  const p1 = bad(ledger, "probe");
  bad(ledger, "probe");
  await proj.sync();
  assert.deepEqual(
    jobs(db, "probe").map((r) => [r.job_id, r.state]),
    [[`skill_health:probe:${p1}`, "waiting"]],
  );
});

test("C15b no skill_health job for a wobbly skill, a never_worked skill or a retired skill", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const proj = new Projector({ db, read: ledger.read });
  // wobbly: one failure after good runs
  good(ledger, "wob");
  good(ledger, "wob");
  bad(ledger, "wob");
  // never worked: failures only
  bad(ledger, "nev");
  bad(ledger, "nev");
  bad(ledger, "nev");
  // retired before the failures make it broken
  good(ledger, "old");
  good(ledger, "old");
  ledger.push({ kind: "skill_write", agent_id: "overlord", payload: { skill: "old", op: "archive" } });
  bad(ledger, "old");
  bad(ledger, "old");
  await proj.sync();
  assert.equal(skillHealth(db, "wob")?.state, "working");
  assert.equal(skillHealth(db, "wob")?.wobbly, 1);
  assert.equal(skillHealth(db, "nev")?.state, "never_worked");
  assert.equal(skillHealth(db, "old")?.state, "retired");
  assert.deepEqual(jobs(db), [], "no skill_health job at all");
});

/** deploy: streak 1 (job), review of it, one more failure; sync2: reviewed before it broke; deploy streak 2. */
function seedReviewed(ledger: FakeLedger): { b1: string; b2: string } {
  good(ledger, "deploy");
  good(ledger, "deploy");
  const b1 = bad(ledger, "deploy");
  bad(ledger, "deploy");
  review(ledger, "deploy", b1);
  bad(ledger, "deploy");
  // reviewed while still wobbly (first_bad_run already set): the failure that makes it broken queues nothing
  good(ledger, "sync2");
  good(ledger, "sync2");
  const s1 = bad(ledger, "sync2");
  review(ledger, "sync2", s1);
  bad(ledger, "sync2");
  // a new streak of deploy
  good(ledger, "deploy");
  const b2 = bad(ledger, "deploy");
  bad(ledger, "deploy");
  return { b1, b2 };
}

test("C15b a review of the first bad run stops new jobs for that streak; a new streak gets a new job that replaces the waiting one", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const proj = new Projector({ db, read: ledger.read });
  good(ledger, "deploy");
  good(ledger, "deploy");
  const b1 = bad(ledger, "deploy");
  bad(ledger, "deploy");
  await proj.sync();
  const first = jobs(db, "deploy");
  assert.deepEqual(first.map((r) => r.job_id), [`skill_health:deploy:${b1}`]);
  review(ledger, "deploy", b1);
  bad(ledger, "deploy");
  await proj.sync();
  const h = skillHealth(db, "deploy")!;
  assert.equal(h.review_for, b1);
  assert.equal(h.action, "repair");
  assert.deepEqual(jobs(db, "deploy"), first, "a failure after the review adds no job");

  good(ledger, "sync2");
  good(ledger, "sync2");
  const s1 = bad(ledger, "sync2");
  review(ledger, "sync2", s1);
  bad(ledger, "sync2");
  await proj.sync();
  assert.equal(skillHealth(db, "sync2")?.state, "broken_after_working");
  assert.equal(skillHealth(db, "sync2")?.review_for, s1);
  assert.deepEqual(jobs(db, "sync2"), [], "the first bad run was already reviewed: no job");

  good(ledger, "deploy");
  const b2 = bad(ledger, "deploy");
  bad(ledger, "deploy");
  await proj.sync();
  assert.notEqual(b2, b1);
  const now = jobs(db, "deploy");
  assert.deepEqual(
    now.map((r) => [r.job_id, r.state]),
    [[`skill_health:deploy:${b2}`, "waiting"]],
    "one job for the new first bad run; the old waiting one is replaced, not duplicated",
  );
  assert.equal(now[0]!.created_seq, first[0]!.created_seq, "the replacement keeps its place in the queue");
  assert.equal(skillHealth(db, "deploy")?.review_for, null, "the old review is dropped for the new streak");
});

test("C15b rebuild: a fresh node.db projected from the same events has the same skill_health jobs", async (t) => {
  const a = await fixture(t, { vectors: false });
  const { b2 } = seedReviewed(a.ledger);
  await new Projector({ db: a.db, read: a.ledger.read }).sync();
  const before = jobs(a.db);
  assert.deepEqual(before.map((r) => r.job_id), [`skill_health:deploy:${b2}`]);

  const b = await fixture(t, { vectors: false });
  await new Projector({ db: b.db, read: a.ledger.read }).sync();
  assert.deepEqual(jobs(b.db), before);

  // and Projector.rebuild on the first db gives the same rows again
  await new Projector({ db: a.db, read: a.ledger.read }).rebuild();
  assert.deepEqual(jobs(a.db), before);
});
