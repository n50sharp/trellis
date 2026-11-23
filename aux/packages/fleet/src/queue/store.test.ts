// Tests for the fleet.db task tables (design 3.5).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TaskStore, isAssignee, isBlobRef, TASK_STATES } from "./store.ts";

function tempStore(): { store: TaskStore; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "fleet-store-"));
  const store = new TaskStore(join(dir, "fleet.db"));
  return { store, done: () => { store.close(); rmSync(dir, { recursive: true, force: true }); } };
}

const base = {
  title: "t", body: "b", assignee: "minion:m1" as const, priority: 0, model: null, skills: ["web"],
  mission_id: "ms1", app: { app_id: "a1", source: "web", origin: "http://127.0.0.1:1" }, at: "2026-11-23T00:00:00.000Z",
};

test("design 3.5 tables exist with the listed columns", () => {
  const { store, done } = tempStore();
  try {
    const cols = (t: string) => (store.db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    for (const c of ["task_id", "idempotency_key", "title", "body", "assignee", "state", "priority", "model", "skills", "failures", "block_reason"]) {
      assert.ok(cols("tasks").includes(c), c);
    }
    assert.deepEqual(cols("task_links"), ["parent_id", "child_id"]);
    assert.ok(cols("task_runs").includes("lease_expires") && cols("task_runs").includes("outcome"));
    assert.ok(cols("task_comments").includes("text"));
    assert.ok(cols("task_attachments").includes("blob_ref"));
    assert.equal(TASK_STATES.length, 9);
  } finally { done(); }
});

test("idempotency_key is unique in the table", () => {
  const { store, done } = tempStore();
  try {
    store.insertTask({ ...base, task_id: "t1", idempotency_key: "k", state: "ready", seq: 1 });
    assert.throws(() => store.insertTask({ ...base, task_id: "t2", idempotency_key: "k", state: "ready", seq: 2 }));
    assert.equal(store.getByKey("k")?.task_id, "t1");
  } finally { done(); }
});

test("list filters by state, mission_id and assignee; rows round-trip", () => {
  const { store, done } = tempStore();
  try {
    store.insertTask({ ...base, task_id: "t1", idempotency_key: "k1", state: "ready", seq: 1 });
    store.insertTask({ ...base, task_id: "t2", idempotency_key: "k2", state: "todo", seq: 2, mission_id: "ms2", assignee: "capability:web" });
    assert.deepEqual(store.list({ state: "ready" }).map((t) => t.task_id), ["t1"]);
    assert.deepEqual(store.list({ state: ["ready", "todo"] }).map((t) => t.task_id), ["t1", "t2"]);
    assert.deepEqual(store.list({ mission_id: "ms2" }).map((t) => t.task_id), ["t2"]);
    assert.deepEqual(store.list({ assignee: "capability:web" }).map((t) => t.task_id), ["t2"]);
    const t1 = store.get("t1")!;
    assert.deepEqual(t1.skills, ["web"]);
    assert.deepEqual(t1.app, base.app);
    assert.equal(store.get("nope"), null);
  } finally { done(); }
});

test("assignee forms and blob refs", () => {
  assert.ok(isAssignee("minion:m-1"));
  assert.ok(isAssignee("capability:web.pane"));
  for (const bad of ["node:x", "minion:", "m1", "", 3]) assert.equal(isAssignee(bad), false, String(bad));
  assert.ok(isBlobRef("sha256:" + "a".repeat(64)));
  assert.equal(isBlobRef("sha256:xyz"), false);
});

test("resetDerived empties derived tables and the cursor", () => {
  const { store, done } = tempStore();
  try {
    store.insertTask({ ...base, task_id: "t1", idempotency_key: "k1", state: "ready", seq: 1 });
    store.setCursor(7);
    store.resetDerived();
    assert.equal(store.list().length, 0);
    assert.equal(store.cursor(), 0);
  } finally { done(); }
});

test("a shared DatabaseSync handle gets the same connection pragmas as a path-opened store", () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-store-"));
  const db = new DatabaseSync(join(dir, "fleet.db"));
  const store = new TaskStore(db);
  try {
    const one = (sql: string) => Object.values(db.prepare(sql).get() as Record<string, unknown>)[0];
    assert.equal(one("PRAGMA foreign_keys"), 1);
    assert.equal(one("PRAGMA journal_mode"), "wal");
    assert.equal(one("PRAGMA synchronous"), 2);
  } finally { store.close(); db.close(); rmSync(dir, { recursive: true, force: true }); }
});
