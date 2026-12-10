// v1.1.1 D2 M7 save check (research/v1.1-memory-skills/05-v1.1.1-design.md D2): the node.db side. A memory_write op add not
// written by the background agent queues one save_check job per item (job_id per item: once ever); the ledger event
// memory_conflict {a, b, why} becomes one memory_conflicts row per pair; a pair is open while both items are; a rebuild from the
// ledger gives the same rows (ADR-004, no schema_version bump).
import assert from "node:assert/strict";
import { test } from "node:test";

import { CONFLICTS_SQL, DERIVED_TABLES, SCHEMA_VERSION, type NodeDb } from "./db.ts";
import { conflictWith, MEMORY_CONFLICT_KIND, memoryConflicts, Projector, SAVE_CHECK_JOB } from "./projection.ts";
import { recall } from "./recall.ts";
import { remember } from "./remember.ts";
import { fixture, NOW as FIXTURE_NOW } from "./testdata/helpers.ts";

const NOW = "2030-01-01T00:00:00.000Z";

function jobs(db: NodeDb): Array<{ job_id: string; kind: string; for_agent: string | null; ref: string; dedupe_key: string; state: string }> {
  // node:sqlite rows have a null prototype: copied to plain objects for deepStrictEqual
  return (db.db.prepare("SELECT job_id, kind, for_agent, ref, dedupe_key, state FROM bg_jobs WHERE kind = 'save_check' ORDER BY job_id").all() as Array<Record<string, unknown>>).map((r) => ({ ...r })) as never;
}

function add(itemId: string, text: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { item_id: itemId, op: "add", scope: "node", sensitivity: "internal", text, valid_from: "2026-12-01T00:00:00.000Z", source_event_ids: ["e0"], ...extra };
}

test("D2: a memory_write add queues one save_check job per item; the background agent's writes, closes and updates queue none", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("i1", "The owner timezone is Europe/Paris.") });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("i2", "Saved by the review.", { by: "background" }) });
  ledger.push({ kind: "memory_write", agent_id: "background", payload: add("i3", "The background agent's own note.") });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: { item_id: "i1", op: "update", subject: "owner", kind: "timezone", by: "background" } });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: { item_id: "i1", op: "close", reason: "forgotten by the owner" } });
  ledger.push({ kind: "memory_write", agent_id: "minion-1", payload: add("i4", "The deploy key lives in the vault.") });
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  assert.deepEqual(jobs(db), [
    { job_id: `${SAVE_CHECK_JOB}:i1`, kind: "save_check", for_agent: "overlord", ref: "i1", dedupe_key: "save_check:i1", state: "waiting" },
    { job_id: `${SAVE_CHECK_JOB}:i4`, kind: "save_check", for_agent: "minion-1", ref: "i4", dedupe_key: "save_check:i4", state: "waiting" },
  ]);
  // a finished check is not queued again by a rebuild of the same ledger (its bg_job_run is replayed too)
  ledger.push({ kind: "bg_job_run", agent_id: "background", payload: { job_id: "save_check:i1", kind: "save_check", status: "done", changes: ["kept"] } });
  await p.sync();
  await p.rebuild();
  assert.deepEqual(
    jobs(db).map((j) => [j.job_id, j.state]),
    [
      ["save_check:i1", "done"],
      ["save_check:i4", "waiting"],
    ],
  );
});

test("D2: memory_conflict makes one row per pair (either order); open while both items are; closing one side settles it; rebuild gives the same rows", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("ia", "The owner is vegetarian.") });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("ib", "The owner eats steak every week.") });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("ic", "The build server runs on port 8080.") });
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: add("id", "The build server runs on port 7070.") });
  const c1 = ledger.push({ kind: MEMORY_CONFLICT_KIND, agent_id: "overlord", payload: { a: "ib", b: "ia", why: "vegetarian vs eats steak", by: "background" } });
  ledger.push({ kind: MEMORY_CONFLICT_KIND, agent_id: "overlord", payload: { a: "ia", b: "ib", why: "flagged twice", by: "background" } }); // same pair: no second row
  ledger.push({ kind: MEMORY_CONFLICT_KIND, agent_id: "overlord", payload: { a: "ic", b: "id", why: "two ports", by: "background" } });
  ledger.push({ kind: MEMORY_CONFLICT_KIND, agent_id: "overlord", payload: { a: "ic", b: "ic", why: "one item" } }); // not a pair
  ledger.push({ kind: MEMORY_CONFLICT_KIND, agent_id: "overlord", payload: { a: "ic" } }); // no b
  const p = new Projector({ db, read: ledger.read });
  await p.sync();
  const rows = () => (db.db.prepare("SELECT conflict_id, agent_id, a, b, why FROM memory_conflicts ORDER BY a").all() as Array<Record<string, unknown>>).map((r) => ({ ...r }));
  const before = rows();
  assert.deepEqual(before.map((r) => [r.a, r.b, r.why, r.agent_id]), [
    ["ia", "ib", "vegetarian vs eats steak", "overlord"],
    ["ic", "id", "two ports", "overlord"],
  ]);
  assert.equal(before[0]!.conflict_id, c1.event_id, "the row is the first memory_conflict event of the pair");

  const open = memoryConflicts(db, { agent: "overlord", nowIso: NOW });
  assert.equal(open.length, 2);
  assert.ok(open.every((c) => c.a_open && c.b_open));
  assert.equal(memoryConflicts(db, { agent: "minion-1", nowIso: NOW }).length, 0, "another agent's pairs are not listed");
  assert.deepEqual(conflictWith(db, NOW).get("ia"), ["ib"]);
  assert.deepEqual(conflictWith(db, NOW).get("ib"), ["ia"]);

  // the owner keeps ib: ia is closed (a close, never a delete); the pair is no longer open, the row stays for history
  ledger.push({ kind: "memory_write", agent_id: "overlord", payload: { item_id: "ia", op: "close", reason: "the owner kept item:ib instead" } });
  await p.sync();
  assert.deepEqual(memoryConflicts(db, { agent: "overlord", nowIso: NOW }).map((c) => [c.a, c.b]), [["ic", "id"]]);
  assert.equal(memoryConflicts(db, { agent: "overlord", nowIso: NOW, open_only: false }).length, 2);
  assert.equal(conflictWith(db, NOW).has("ia"), false);
  assert.equal(db.db.prepare("SELECT COUNT(*) AS n FROM memory_items").get()!.n, 4, "no item deleted");

  const settled = rows();
  await p.rebuild();
  assert.deepEqual(rows(), settled, "rebuild from the ledger gives the same rows");
  assert.ok(DERIVED_TABLES.includes("memory_conflicts"));
  assert.equal(SCHEMA_VERSION, 1, "no schema_version bump (rollback keeps working)");
  assert.match(CONFLICTS_SQL, /CREATE TABLE IF NOT EXISTS memory_conflicts/);
});

test("D2: a node.db made before D2 gets memory_conflicts on open (IF NOT EXISTS, no migration)", async (t) => {
  const { db, open } = await fixture(t, { vectors: false });
  db.db.exec("DROP TABLE memory_conflicts");
  const again = open(false);
  assert.ok(again.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_conflicts'").get());
});

test("D2: the save check's lookup (recall abstain:false) still finds a weak match that answer-time recall (D4 floor) drops", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  const src = ledger.userMsg("office note", { agent_id: "a1" });
  await remember(db, { text: "The office has a new coffee machine", agent_id: "a1", source_event_ids: [src.event_id] }, { append: ledger.append, now: () => FIXTURE_NOW - 3_600_000 });
  const q = { text: "What is the Wi-Fi password for the Tokyo office?", agent_id: "a1", k: 5, now: FIXTURE_NOW };
  assert.equal((await recall(db, q)).length, 0, "answer-time recall keeps D4's abstain floor");
  const loose = await recall(db, { ...q, abstain: false });
  assert.equal(loose.length, 1);
  assert.equal(loose[0]!.text, "The office has a new coffee machine");
});
