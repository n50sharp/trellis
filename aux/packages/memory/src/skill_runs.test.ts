// Skill run record -> skill_runs, skill_failures and
// skill_health in node.db; healthOf and whatChanged; the 6-skill fixture (evalset/skill_runs_fixture.jsonl). Prints
// MEMEVAL m13_groups=... m13_flag_tp=.../3 m13_flag_fp=... m13_changed_ok=.../3 for the report.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { failureFingerprint, skillHash } from "../../aux-sdk/src/fingerprint.ts";
import { DERIVED_TABLES, type NodeDb } from "./db.ts";
import { Projector } from "./projection.ts";
import {
  healthOf,
  NOTHING_CHANGED,
  RUNS_KEPT,
  skillFailures,
  skillHealth,
  skillRuns,
  whatChanged,
  whatChangedFor,
  type SkillRunLike,
  type SkillWrite,
} from "./skill_runs.ts";
import { fixture, type FakeLedger } from "./testdata/helpers.ts";

type FixtureLine = { kind?: string; ts?: string; payload?: Record<string, unknown>; expect?: { skill: string; state: string; change?: string; wobbly?: boolean } };

const FIXTURE: FixtureLine[] = readFileSync(fileURLToPath(new URL("./evalset/skill_runs_fixture.jsonl", import.meta.url)), "utf8")
  .split("\n")
  .filter((l) => l.trim() !== "")
  .map((l) => JSON.parse(l) as FixtureLine);
const EVENTS = FIXTURE.filter((l) => l.kind !== undefined);
const EXPECT = FIXTURE.filter((l) => l.expect !== undefined).map((l) => l.expect!);

function seedFixture(ledger: FakeLedger): void {
  for (const e of EVENTS) ledger.push({ kind: e.kind!, ts: e.ts, payload: e.payload, principal: "aux" });
}

/** skill_write events of a skill as whatChanged takes them (the health review reads them from the ledger the same way). */
function writesOf(ledger: FakeLedger, skill: string): SkillWrite[] {
  return ledger.events
    .filter((e) => e.kind === "skill_write" && (e.payload as Record<string, unknown>).skill === skill)
    .map((e) => ({ op: String((e.payload as Record<string, unknown>).op), at: e.ts, version: (e.payload as Record<string, unknown>).version as number }));
}

function failRun(skill: string, i: number, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    run_id: `${skill}-r${i}`,
    skill,
    skill_kind: "learned",
    via: "agent",
    result: "failed",
    skill_hash: "h0h0h0h0h0h0",
    steps_version: 1,
    failed_step: { index: 3, text: "Cloud layer" },
    error_code: "target_missing",
    error_text: `Step 3 "Cloud layer" not found after ${1000 + i * 37} ms (request ${i}f9a${i}c2e7)`,
    ...over,
  };
}

function snapshot(db: NodeDb): Record<string, unknown[]> {
  return {
    skill_runs: db.db.prepare("SELECT * FROM skill_runs ORDER BY skill, seq").all(),
    skill_failures: db.db.prepare("SELECT * FROM skill_failures ORDER BY skill, fp").all(),
    skill_health: db.db.prepare("SELECT * FROM skill_health ORDER BY skill").all(),
  };
}

test("C12 skill_run, skill_health_review and skill_hold_lifted land in the ledger and in the projection", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  // the same append aux uses (core ledger.append); the runtime writes skill_run this way after the run, never awaited
  await ledger.append([
    { kind: "skill_run", sensitivity: "internal", payload: failRun("s1", 1) },
    { kind: "skill_run", sensitivity: "internal", payload: failRun("s1", 2) },
  ]);
  await new Projector({ db, read: ledger.read }).sync();
  const h = skillHealth(db, "s1")!;
  assert.equal(h.first_bad_run, "s1-r1");
  assert.ok(h.held_since, "two same failures with nothing changed between them: held (the fact C14's guard reads)");
  await ledger.append([
    { kind: "skill_health_review", sensitivity: "internal", payload: { skill: "s1", first_bad_run: "s1-r1", cause: "It never worked.", action: "needs_attention", why: "no good run", by: "rules" } },
    { kind: "skill_hold_lifted", sensitivity: "internal", payload: { skill: "s1", fp: h.hold_fp, reason: "owner_try_again", by: "owner" } },
  ]);
  await new Projector({ db, read: ledger.read }).sync();
  const kinds = (db.db.prepare("SELECT kind FROM ledger_events ORDER BY seq").all() as { kind: string }[]).map((r) => r.kind);
  assert.deepEqual(kinds, ["skill_run", "skill_run", "skill_health_review", "skill_hold_lifted"]);
  const h2 = skillHealth(db, "s1")!;
  assert.equal(h2.cause, "It never worked.");
  assert.equal(h2.action, "needs_attention");
  assert.equal(h2.needs_attention, 1);
  assert.equal(h2.review_by, "rules");
  assert.equal(h2.held_since, null, "the owner's try again lifts the hold");
  // one more identical failure after the lift holds it again
  await ledger.append([{ kind: "skill_run", sensitivity: "internal", payload: failRun("s1", 3) }]);
  await new Projector({ db, read: ledger.read }).sync();
  assert.ok(skillHealth(db, "s1")!.held_since);
  // a review of an older streak is ignored; a working run drops the review of the streak it ended
  await ledger.append([
    { kind: "skill_run", sensitivity: "internal", payload: { run_id: "s1-ok", skill: "s1", via: "test", result: "worked", skill_hash: "h0h0h0h0h0h0" } },
    { kind: "skill_health_review", sensitivity: "internal", payload: { skill: "s1", first_bad_run: "s1-r1", cause: "late", action: "wait", by: "rules" } },
  ]);
  await new Projector({ db, read: ledger.read }).sync();
  const h3 = skillHealth(db, "s1")!;
  assert.equal(h3.state, "working");
  assert.equal(h3.cause, null);
  assert.equal(h3.needs_attention, 0);
  assert.equal(h3.held_since, null);
});

test("jv3 an old skill_run record that carries via fast_route still loads, counts and reads as \"a quick route\"", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  // the quick route (JEV) is gone from v1.3.2, but ledgers on disk still hold runs written with it: they must keep loading
  await ledger.append([
    { kind: "skill_run", sensitivity: "internal", payload: { run_id: "old-ok", skill: "s9", via: "fast_route", result: "worked", skill_hash: "h9h9h9h9h9h9" } },
    { kind: "skill_run", sensitivity: "internal", payload: failRun("s9", 1, { skill_hash: "h9h9h9h9h9h9", via: "agent" }) },
  ]);
  await new Projector({ db, read: ledger.read }).sync();
  const row = db.db.prepare("SELECT via, result FROM skill_runs WHERE run_id = 'old-ok'").get() as { via: string; result: string };
  assert.deepEqual({ ...row }, { via: "fast_route", result: "worked" });
  assert.equal(skillHealth(db, "s9")!.first_bad_run, "s9-r1");
  const lines = whatChanged(
    { run_id: "g", at: "2026-12-01", result: "worked", skill_hash: "x", via: "fast_route" },
    { run_id: "b", at: "2026-12-02", result: "failed", skill_hash: "x", via: "agent" },
  );
  assert.deepEqual(lines, [{ kind: "who_ran", text: "It worked when run by a quick route and failed when run by an agent." }]);
});

test("C12 30 identical failures -> 1 group with count 30; a changed number keeps the same fp", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  for (let i = 1; i <= 30; i++) ledger.push({ kind: "skill_run", payload: failRun("weather.app:cloud-layer", i), principal: "aux" });
  await new Projector({ db, read: ledger.read }).sync();
  const groups = skillFailures(db, "weather.app:cloud-layer");
  assert.equal(groups.length, 1);
  assert.equal(groups[0]!.count, 30);
  assert.equal(groups[0]!.failed_step, 3);
  assert.equal(
    groups[0]!.fp,
    failureFingerprint({ skill: "weather.app:cloud-layer", error_code: "target_missing", step_index: 3, error_text: 'Step 3 "Cloud layer" not found after 9 ms (request 1f9a1c2e7)' }),
    "the projection fills fp with the one aux-sdk fingerprint when the record has none",
  );
  // a record that carries its fp keeps it; a different failure is its own group
  ledger.push({ kind: "skill_run", payload: failRun("weather.app:cloud-layer", 31, { fp: "feedfeedfeed" }), principal: "aux" });
  ledger.push({ kind: "skill_run", payload: failRun("weather.app:cloud-layer", 32, { error_text: "The page did not load", error_code: "timeout" }), principal: "aux" });
  await new Projector({ db, read: ledger.read }).sync();
  assert.deepEqual(
    skillFailures(db, "weather.app:cloud-layer").map((g) => g.count),
    [30, 1, 1],
  );
  const h = skillHealth(db, "weather.app:cloud-layer")!;
  assert.equal(h.state, "never_worked");
  assert.equal(h.bad_runs, 32);
  assert.equal(h.same_fail_in_row, 1);
});

test("C12 the 6-skill fixture: 3 broken after working flagged, 1 never worked, the single failure not flagged", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seedFixture(ledger);
  await new Projector({ db, read: ledger.read }).sync();
  for (const e of EXPECT) {
    const h = skillHealth(db, e.skill)!;
    assert.ok(h, e.skill);
    assert.equal(h.state, e.state, e.skill);
    if (e.wobbly !== undefined) assert.equal(h.wobbly, e.wobbly ? 1 : 0, e.skill);
  }
  assert.equal(skillHealth(db, "notes.app:tidy")!.fails_in_row, 1);
  assert.equal(skillHealth(db, "calendar.app:add")!.good_runs, 3, "needs_input counts as neither good nor bad");
  assert.equal(skillHealth(db, "crm.app:export")!.good_test_runs, 1);
  assert.equal(skillHealth(db, "weather.app:cloud-layer")!.last_working_hash, "a1a1a1a1a1a1");
  // the never-worked skill has two different failures in a row: flagged, not held
  assert.equal(skillHealth(db, "mail.app:sort")!.held_since, null);
  assert.equal(skillFailures(db, "mail.app:sort").length, 2);
});

test("C12 whatChanged names the right change in all 3 broken skills, and says when nothing visible changed", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seedFixture(ledger);
  await new Projector({ db, read: ledger.read }).sync();
  for (const e of EXPECT.filter((x) => x.change !== undefined)) {
    const lines = whatChangedFor(db, e.skill, writesOf(ledger, e.skill))!;
    assert.ok(lines, e.skill);
    assert.equal(lines[0]!.kind, e.change, `${e.skill}: ${JSON.stringify(lines)}`);
  }
  const edit = whatChangedFor(db, "weather.app:cloud-layer", writesOf(ledger, "weather.app:cloud-layer"))!;
  assert.match(edit[0]!.text, /steps version 1 to 2\): patch on 2026-12-04/);
  assert.equal(edit.length, 1, "nothing else differs");
  const page = whatChangedFor(db, "bank.app:balance")!;
  assert.match(page[0]!.text, /step 3 "Balance" is no longer there/);
  assert.match(whatChangedFor(db, "crm.app:export")![0]!.text, /version 4\.1 to 5\.0/);
  // pure: same skill, app, model, machine -> the one plain line; an unknown value says nothing
  const G: SkillRunLike = { run_id: "g", at: "2026-12-01", result: "worked", skill_hash: "x", app_version: "1", model: "m", machine: "n" };
  const B: SkillRunLike = { run_id: "b", at: "2026-12-02", result: "failed", skill_hash: "x", app_version: null, model: "m", machine: "n" };
  assert.deepEqual(whatChanged(G, B), [{ kind: "nothing", text: NOTHING_CHANGED }]);
  const kinds = whatChanged({ ...G, via: "owner", kheira_version: "1.0.9" }, { ...B, via: "agent", kheira_version: "1.1.0", model: "m2", machine: "n2", inputs_hash: "i" }).map((c) => c.kind);
  assert.deepEqual(kinds, ["model", "kheira_version", "machine", "who_ran"]);
});

test("C12 a new test result does not change skill_hash, so a failed test run still counts as the same failure", async (t) => {
  const fence = "```json trellis-learned";
  const data = { name: "cloud-layer", steps: [{ act: "click", role: "button", name: "Cloud layer" }] };
  const file = (d: Record<string, unknown>, line?: string): string =>
    ["# Cloud layer", "", ...(line ? [line, ""] : []), "## Steps", "", "1. Click Cloud layer", "", "## Machine steps", "", fence, JSON.stringify(d), "```", ""].join("\n");
  const before = file(data);
  const after = file({ ...data, test: { status: "failed", reason: "step 3", at: "2026-12-09T10:00:00Z" } }, "Test run: failed on 9 Dec (step 3).");
  assert.equal(skillHash(after), skillHash(before));
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.push({ kind: "skill_run", payload: failRun("s2", 1, { skill_hash: skillHash(before) }) });
  ledger.push({ kind: "skill_run", payload: failRun("s2", 2, { via: "test", skill_hash: skillHash(after) }) });
  await new Projector({ db, read: ledger.read }).sync();
  assert.ok(skillHealth(db, "s2")!.held_since, "same hash, same fp: the test result line did not count as a skill change");
  // a changed app version between the two failures is a change: no hold
  ledger.push({ kind: "skill_run", payload: failRun("s3", 1, { app_version: "1" }) });
  ledger.push({ kind: "skill_run", payload: failRun("s3", 2, { app_version: "2" }) });
  await new Projector({ db, read: ledger.read }).sync();
  assert.equal(skillHealth(db, "s3")!.held_since, null);
});

test("C12 healthOf: untested, wobbly, one good agent run is not enough to call it broken, retired wins", () => {
  const run = (id: string, result: string, over: Partial<SkillRunLike> = {}): SkillRunLike => ({ run_id: id, at: `2026-12-0${id.slice(1)}`, result, ...over });
  assert.equal(healthOf([]).state, "untested");
  assert.equal(healthOf([run("r1", "untested"), run("r2", "already_past")]).state, "untested");
  const wobbly = healthOf([run("r1", "worked"), run("r2", "worked"), run("r3", "failed")]);
  assert.deepEqual([wobbly.state, wobbly.wobbly, wobbly.flagged], ["working", true, false]);
  assert.equal(healthOf([run("r1", "worked", { via: "agent" }), run("r2", "failed"), run("r3", "failed")]).state, "working");
  assert.equal(healthOf([run("r1", "worked", { via: "test" }), run("r2", "failed"), run("r3", "needs_agent")]).state, "broken_after_working");
  const broken = healthOf([run("r1", "worked"), run("r2", "worked", { skill_hash: "k" }), run("r3", "failed"), run("r4", "held"), run("r5", "failed")]);
  assert.deepEqual([broken.state, broken.last_good_run, broken.first_bad_run, broken.fails_in_row, broken.last_working_hash], ["broken_after_working", "r2", "r3", 2, "k"]);
  assert.deepEqual([healthOf([run("r1", "failed")]).state, healthOf([run("r1", "failed")]).flagged], ["working", false], "one failure is never a flag");
  assert.equal(healthOf([run("r1", "failed"), run("r2", "failed")]).state, "never_worked");
  assert.equal(healthOf([run("r1", "failed"), run("r2", "failed")], { retired: true }).state, "retired");
  // pruned rows: the counters kept in skill_health still count
  assert.equal(healthOf([run("r2", "worked"), run("r3", "failed"), run("r4", "failed")], { goodRuns: 5 }).state, "broken_after_working");
});

test("C12 old rows are pruned per skill (newest 50 + last good + first bad + first of every fp); the counts stay; archive retires", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const S = "big.app:job";
  for (let i = 1; i <= 10; i++) ledger.push({ kind: "skill_run", payload: { run_id: `g${i}`, skill: S, via: "agent", result: "worked", skill_hash: "k1" } });
  for (let i = 1; i <= 60; i++) {
    const kind = i % 3; // three different failures
    ledger.push({ kind: "skill_run", payload: failRun(S, i, { error_code: `e${kind}`, error_text: `failure kind ${["one", "two", "three"][kind]} at ${i}` }) });
  }
  await new Projector({ db, read: ledger.read }).sync();
  const rows = skillRuns(db, S);
  const ids = new Set(rows.map((r) => r.run_id));
  assert.ok(rows.length <= RUNS_KEPT + 4, `kept ${rows.length}`);
  assert.ok(ids.has("g10"), "the last good run is kept");
  assert.ok(ids.has(`${S}-r1`) && ids.has(`${S}-r2`) && ids.has(`${S}-r3`), "the first bad run and the first run of every fp are kept");
  assert.ok(ids.has(`${S}-r60`) && !ids.has("g1"));
  assert.deepEqual(skillFailures(db, S).map((g) => g.count), [20, 20, 20]);
  const h = skillHealth(db, S)!;
  assert.deepEqual([h.state, h.runs, h.good_runs, h.bad_runs, h.last_good_run, h.first_bad_run], ["broken_after_working", 70, 10, 60, "g10", `${S}-r1`]);
  ledger.push({ kind: "skill_write", payload: { skill: S, op: "archive", version: 3 } });
  await new Projector({ db, read: ledger.read }).sync();
  assert.equal(skillHealth(db, S)!.state, "retired");
});

test("C12 the projection rebuilds skill_runs, skill_failures and skill_health from the ledger; prints MEMEVAL", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  assert.ok(["skill_runs", "skill_failures", "skill_health"].every((x) => DERIVED_TABLES.includes(x)));
  seedFixture(ledger);
  for (let i = 1; i <= 30; i++) ledger.push({ kind: "skill_run", payload: failRun("weather.app:radar", i) });
  for (let i = 1; i <= 60; i++) ledger.push({ kind: "skill_run", payload: failRun("big.app:job", i, { error_text: `kind ${i % 2 ? "odd" : "even"}` }) });
  ledger.push({ kind: "skill_health_review", payload: { skill: "bank.app:balance", first_bad_run: "c3", cause: "The app's page changed: Balance is no longer there.", action: "repair", by: "rules" } });
  ledger.push({ kind: "skill_hold_lifted", payload: { skill: "crm.app:export", reason: "owner_try_again", by: "owner" } });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const before = snapshot(db);
  assert.ok(before.skill_runs.length > 0 && before.skill_failures.length > 0 && before.skill_health.length >= 8);
  assert.equal(skillHealth(db, "bank.app:balance")!.action, "repair");
  await p.rebuild();
  assert.deepEqual(snapshot(db), before);
  // a deleted node.db (fresh projector on an empty file) gives the same rows too
  const again = await fixture(t, { vectors: false });
  await new Projector({ db: again.db, read: ledger.read }).sync();
  assert.deepEqual(snapshot(again.db), before);

  // MEMEVAL for the report: groups of the 30 identical failures, flags on the 6-skill fixture, whatChanged hits
  const groups = skillFailures(db, "weather.app:radar").length;
  const broken = EXPECT.filter((e) => e.state === "broken_after_working");
  const notFlagged = EXPECT.filter((e) => e.state === "working");
  const flagged = (s: string): boolean => ["broken_after_working", "never_worked"].includes(skillHealth(db, s)!.state);
  const tp = broken.filter((e) => skillHealth(db, e.skill)!.state === "broken_after_working").length;
  const fp = notFlagged.filter((e) => flagged(e.skill)).length;
  const changedOk = broken.filter((e) => whatChangedFor(db, e.skill, writesOf(ledger, e.skill))?.[0]?.kind === e.change).length;
  console.log(`MEMEVAL m13_groups=${groups} m13_flag_tp=${tp}/${broken.length} m13_flag_fp=${fp} m13_changed_ok=${changedOk}/${broken.length}`);
  assert.deepEqual([groups, tp, fp, changedOk], [1, 3, 0, 3]);
});
