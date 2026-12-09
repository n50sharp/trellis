// C4 (Kheira v1.1.0, M2, docs/78-v110-design.md section 1 M2 "Projection"): the derived `outcomes` table of node.db.
// One row per turn_id from the turn_outcome ledger events; a later `update: true` event changes owner_signal only;
// rebuild from the ledger gives the same rows (ADR-004); an existing node.db made before C4 gets the table on open.
import { test } from "node:test";
import assert from "node:assert/strict";
import { DERIVED_TABLES } from "./db.ts";
import { Projector } from "./projection.ts";
import { fixture, type FakeLedger } from "./testdata/helpers.ts";
import type { NodeDb } from "./db.ts";

function outcome(turnId: string, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    turn_id: turnId,
    session_id: "s1",
    agent_id: "a1",
    goal: `goal of ${turnId}`,
    result: "done",
    steps: 3,
    tools_failed: 1,
    tokens_in: 1000,
    tokens_out: 50,
    cache_read: 400,
    cache_write: 10,
    cost_usd: 0.0123,
    cache_hit: 400 / 1400,
    recall_ids: ["item:1"],
    skills_used: ["backup"],
    owner_signal: "none",
    review: "3 tool calls",
    ms: 4200,
    ...over,
  };
}

function seed(ledger: FakeLedger): void {
  ledger.userMsg("tidy the notes folder");
  ledger.push({ kind: "turn_outcome", payload: outcome("t-1") });
  ledger.userMsg("no, the other folder");
  ledger.push({ kind: "turn_outcome", payload: outcome("t-2", { result: "capped", mission_id: "m-1", task_id: "k-1", review: undefined, skills_used: [] }) });
  // the late owner signal for t-1 (written by the background job, C18)
  ledger.push({ kind: "turn_outcome", payload: { ...outcome("t-1", { owner_signal: "correction", goal: "changed?", review: undefined }), update: true } });
  // an update for a turn with no first record still lands (the row is made from it)
  ledger.push({ kind: "turn_outcome", agent_id: "a2", payload: { ...outcome("t-3", { owner_signal: "thanks", agent_id: undefined }), update: true } });
  // junk: no turn_id is ignored
  ledger.push({ kind: "turn_outcome", payload: { result: "done" } });
}

function rows(db: NodeDb): Record<string, unknown>[] {
  return db.db.prepare("SELECT * FROM outcomes ORDER BY turn_id").all() as Record<string, unknown>[];
}

test("the projection turns turn_outcome events into outcomes rows; update changes owner_signal only", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seed(ledger);
  await new Projector({ db, read: ledger.read }).sync();
  const r = rows(db);
  assert.deepEqual(r.map((x) => x.turn_id), ["t-1", "t-2", "t-3"]);
  const t1 = r[0]!;
  assert.equal(t1.owner_signal, "correction");
  assert.equal(t1.goal, "goal of t-1", "an update keeps the first record's fields");
  assert.equal(t1.review, "3 tool calls");
  assert.equal(t1.result, "done");
  assert.equal(t1.cost_usd, 0.0123);
  assert.equal(t1.tokens_in, 1000);
  assert.equal(t1.cache_hit, 400 / 1400);
  assert.deepEqual(JSON.parse(String(t1.recall_ids)), ["item:1"]);
  assert.deepEqual(JSON.parse(String(t1.skills_used)), ["backup"]);
  const t2 = r[1]!;
  assert.equal(t2.result, "capped");
  assert.equal(t2.mission_id, "m-1");
  assert.equal(t2.task_id, "k-1");
  assert.equal(t2.review, null);
  assert.equal(t2.owner_signal, "none");
  const t3 = r[2]!;
  assert.equal(t3.owner_signal, "thanks");
  assert.equal(t3.agent_id, "a2", "agent from the event when the payload has none");
});

test("rebuild drops outcomes and replays it from the ledger with identical rows", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  seed(ledger);
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const before = rows(db);
  assert.equal(before.length, 3);
  assert.ok(DERIVED_TABLES.includes("outcomes"), "outcomes is a derived table");
  db.db.exec("UPDATE outcomes SET owner_signal = 'tampered'");
  await p.rebuild();
  assert.deepEqual(rows(db), before);
});

test("a node.db made before C4 gets the outcomes table when opened", async (t) => {
  const f = await fixture(t, { vectors: false });
  f.db.db.exec("DROP TABLE outcomes");
  await f.db.close();
  const db2 = f.open(false);
  assert.deepEqual(rows(db2), []);
  f.ledger.push({ kind: "turn_outcome", payload: outcome("t-9") });
  await new Projector({ db: db2, read: f.ledger.read }).sync();
  assert.deepEqual(rows(db2).map((x) => x.turn_id), ["t-9"]);
});
