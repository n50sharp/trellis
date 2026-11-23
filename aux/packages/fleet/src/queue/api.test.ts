// fleet.tasks.* against a fake core ledger: idempotency, gating, rebuild equals live state, refs not bytes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreError, type LedgerAppendEventInput, type LedgerAppendReceipt } from "@trellis/aux-sdk";
import { TaskStore } from "./store.ts";
import { TaskProjection, queueRunId, type QueueEvent } from "./projection.ts";
import { FleetTasks, fleetTaskHandlers, FLEET_TASK_METHODS } from "./api.ts";

const REF = "sha256:" + "c".repeat(64);

/** Fake core: an in-memory append-only ledger with ledger.append receipts and ledger.read. */
class FakeCore {
  events: QueueEvent[] = [];
  fail = false;
  async append(input: LedgerAppendEventInput[]): Promise<LedgerAppendReceipt[]> {
    if (this.fail) throw new CoreError({ code: "E_UNAVAILABLE", message: "core down" });
    await new Promise((r) => setImmediate(r));
    return input.map((e) => {
      const seq = this.events.length + 1;
      const rec = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date(0).toISOString(), payload: structuredClone(e.payload) };
      this.events.push(rec);
      return { seq, event_id: rec.event_id, hash: `h${seq}`, ts: rec.ts };
    });
  }
  async read(from: number, limit: number): Promise<QueueEvent[]> {
    return this.events.filter((e) => e.seq >= from).slice(0, limit);
  }
}

async function withApi(fn: (api: FleetTasks, core: FakeCore, dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "fleet-api-"));
  const core = new FakeCore();
  let i = 0;
  let t = Date.parse("2026-11-23T10:00:00Z");
  const api = new FleetTasks({
    store: new TaskStore(join(dir, "fleet.db")),
    append: (e) => core.append(e),
    newId: () => `id-${++i}`,
    now: () => new Date((t += 1000)),
  });
  try { await fn(api, core, dir); } finally { api.store.close(); rmSync(dir, { recursive: true, force: true }); }
}

const app = { app_id: "app-1", name: "Test app", source: "web", origin: "http://127.0.0.1:4173" };

test("create appends task_assigned first and a repeated key returns the existing task", () => withApi(async (api, core) => {
  const a = await api.create({ idempotency_key: "plan-1/step-1", title: "Track", assignee: "minion:m1", mission_id: "ms1", app, skills: ["pane"] });
  assert.equal(a.created, true);
  assert.equal(a.task.state, "ready");
  assert.deepEqual(a.task.app, app);
  assert.equal(core.events.length, 1);
  assert.equal(core.events[0]!.kind, "task_assigned");
  const again = await api.create({ idempotency_key: "plan-1/step-1", title: "Different", assignee: "capability:x" });
  assert.equal(again.created, false);
  assert.deepEqual(again.task, a.task);
  assert.equal(core.events.length, 1);
  // Concurrent creates with one key append once.
  const [x, y] = await Promise.all([
    api.create({ idempotency_key: "k2", title: "X", assignee: "capability:web" }),
    api.create({ idempotency_key: "k2", title: "Y", assignee: "capability:web" }),
  ]);
  assert.equal(x.task.task_id, y.task.task_id);
  assert.deepEqual([x.created, y.created], [true, false]);
  assert.equal(core.events.length, 2);
}));

test("rejected writes append nothing; a failed append leaves the store unchanged", () => withApi(async (api, core) => {
  await assert.rejects(api.create({ idempotency_key: "k", title: "T", assignee: "node:x" }), (e: CoreError) => e.code === "E_BAD_REQUEST");
  await assert.rejects(api.create({ idempotency_key: "k", title: "T", assignee: "minion:m1", parents: ["nope"] }), (e: CoreError) => e.code === "E_NOT_FOUND");
  await assert.rejects(api.create({ idempotency_key: "", title: "T", assignee: "minion:m1" } as never), (e: CoreError) => e.code === "E_BAD_REQUEST");
  assert.equal(core.events.length, 0);
  core.fail = true;
  await assert.rejects(api.create({ idempotency_key: "k", title: "T", assignee: "minion:m1" }), (e: CoreError) => e.code === "E_UNAVAILABLE");
  assert.equal(api.list().tasks.length, 0);
}));

test("parent gating through the API: child todo until every parent is done", () => withApi(async (api) => {
  const p1 = (await api.create({ idempotency_key: "p1", title: "P1", assignee: "minion:m1" })).task;
  const p2 = (await api.create({ idempotency_key: "p2", title: "P2", assignee: "minion:m2" })).task;
  const c = (await api.create({ idempotency_key: "c", title: "C", assignee: "capability:web", parents: [p1.task_id, p2.task_id] })).task;
  assert.equal(c.state, "todo");
  const finish = async (id: string, minion: string) => {
    await api.record("task_claimed", { task_id: id, run_id: `run-${id}`, claimed_by: minion });
    await api.record("task_progress", { task_id: id, run_id: `run-${id}`, text: "working" });
    return api.record("task_result", { task_id: id, run_id: `run-${id}`, outcome: "done" });
  };
  assert.deepEqual((await finish(p1.task_id, "m1")).promoted, []);
  assert.equal(api.get({ task_id: c.task_id }).task.state, "todo");
  await assert.rejects(api.record("task_claimed", { task_id: c.task_id, run_id: "r", claimed_by: "m3" }), (e: CoreError) => e.code === "E_CONFLICT");
  assert.deepEqual((await finish(p2.task_id, "m2")).promoted, [c.task_id]);
  const d = api.get({ task_id: c.task_id });
  assert.equal(d.task.state, "ready");
  assert.deepEqual(d.parents, [p1.task_id, p2.task_id].sort());
}));

test("list by state, mission_id and assignee", () => withApi(async (api) => {
  await api.create({ idempotency_key: "a", title: "A", assignee: "minion:m1", mission_id: "ms1" });
  const b = (await api.create({ idempotency_key: "b", title: "B", assignee: "capability:web", mission_id: "ms2" })).task;
  await api.create({ idempotency_key: "c", title: "C", assignee: "minion:m1", mission_id: "ms2", parents: [b.task_id] });
  const titles = (r: { tasks: { title: string }[] }) => r.tasks.map((t) => t.title);
  assert.deepEqual(titles(api.list({ state: "todo" })), ["C"]);
  assert.deepEqual(titles(api.list({ state: ["ready"] })), ["A", "B"]);
  assert.deepEqual(titles(api.list({ mission_id: "ms2" })), ["B", "C"]);
  assert.deepEqual(titles(api.list({ assignee: "minion:m1", mission_id: "ms2" })), ["C"]);
  assert.throws(() => api.list({ state: "bogus" }), (e: CoreError) => e.code === "E_BAD_REQUEST");
  assert.throws(() => api.get({ task_id: "missing" }), (e: CoreError) => e.code === "E_NOT_FOUND");
}));

test("attachments hold blob refs, never bytes", () => withApi(async (api, core) => {
  const t = (await api.create({ idempotency_key: "a", title: "A", assignee: "minion:m1" })).task;
  const { attachment } = await api.attach({ task_id: t.task_id, author: "minion:m1", blob_ref: REF, name: "frame.png", media_type: "image/png", size: 2048 });
  assert.equal(attachment.blob_ref, REF);
  assert.equal(attachment.size, 2048);
  const before = core.events.length;
  await assert.rejects(api.attach({ task_id: t.task_id, author: "m", blob_ref: REF, data: "iVBORw0KGgo=" } as never), (e: CoreError) => /blob refs, not data/.test(e.message));
  await assert.rejects(api.attach({ task_id: t.task_id, author: "m", blob_ref: "iVBORw0KGgo=" }), (e: CoreError) => e.code === "E_BAD_REQUEST");
  assert.equal(core.events.length, before);
  const cols = (api.store.db.prepare("PRAGMA table_info(task_attachments)").all() as { name: string; type: string }[]);
  assert.ok(cols.every((c) => c.type !== "BLOB"), "no blob column");
  assert.deepEqual(Object.keys(core.events.at(-1)!.payload as object).sort(), ["at", "attachment_id", "author", "blob_ref", "media_type", "name", "op", "run_id", "size", "task_id"]);
}));

test("rebuild(ledger events) equals the live tables", () => withApi(async (api, core, dir) => {
  const a = (await api.create({ idempotency_key: "a", title: "A", assignee: "minion:m1", mission_id: "ms", app })).task;
  const b = (await api.create({ idempotency_key: "b", title: "B", assignee: "capability:web", parents: [a.task_id] })).task;
  await api.comment({ task_id: a.task_id, author: "human:owner", text: "go" });
  await api.attach({ task_id: a.task_id, author: "minion:m1", blob_ref: REF });
  await api.record("task_claimed", { task_id: a.task_id, run_id: "r1", claimed_by: "m1", lease_expires: "2026-11-23T10:05:00Z" });
  await api.record("task_progress", { task_id: a.task_id, run_id: "r1", text: "opened app" });
  await api.record("task_result", { task_id: a.task_id, run_id: "r1", outcome: "review", result_ref: REF });
  await api.record("task_result", { task_id: a.task_id, outcome: "returned" });
  await api.record("task_assigned", { op: "assign", task_id: a.task_id });
  await api.record("task_claimed", { task_id: a.task_id, run_id: "r2", claimed_by: "m1" });
  await api.record("task_result", { task_id: a.task_id, run_id: "r2", outcome: "done" });
  await api.record("task_claimed", { task_id: b.task_id, run_id: "r3", claimed_by: "m2" });
  await api.record("task_blocked", { task_id: b.task_id, run_id: "r3", block_reason: "capability_gap", failure: true });
  const live = api.store.dump();
  assert.equal(api.get({ task_id: b.task_id }).task.failures, 1);

  const fresh = new TaskProjection(new TaskStore(join(dir, "rebuilt.db")));
  try {
    fresh.rebuild(core.events);
    assert.deepEqual(fresh.store.dump(), live);
  } finally { fresh.store.close(); }

  // Crash between append and apply: the next start catches up from the ledger.
  const restarted = new TaskProjection(new TaskStore(join(dir, "restart.db")));
  try {
    for (const e of core.events.slice(0, 5)) restarted.apply(e);
    await restarted.catchUp((f, l) => core.read(f, l), 4);
    assert.deepEqual(restarted.store.dump(), live);
  } finally { restarted.store.close(); }
}));

test("handlers cover the fleet.tasks methods", () => withApi(async (api) => {
  const h = fleetTaskHandlers(api);
  assert.deepEqual(Object.keys(h).sort(), [...FLEET_TASK_METHODS].sort());
  const { task } = (await h["fleet.tasks.create"]({ idempotency_key: "z", title: "Z", assignee: "minion:m9" })) as { task: { task_id: string } };
  await h["fleet.tasks.comment"]({ task_id: task.task_id, author: "agent:overlord", text: "hi" });
  const got = (await h["fleet.tasks.get"]({ task_id: task.task_id })) as { comments: { text: string }[] };
  assert.equal(got.comments[0]!.text, "hi");
  assert.equal(((await h["fleet.tasks.list"](undefined)) as { tasks: unknown[] }).tasks.length, 1);
}));

test("every appended task_* payload carries task_id and run_id (schema/v1 events.json required)", () => withApi(async (api, core) => {
  const a = (await api.create({ idempotency_key: "r/1", title: "A", assignee: "minion:m1" })).task;
  await api.comment({ task_id: a.task_id, author: "agent:overlord", text: "note" });
  await api.attach({ task_id: a.task_id, author: "agent:overlord", blob_ref: REF });
  await api.record("task_claimed", { task_id: a.task_id, run_id: "w1", claimed_by: "m1" });
  await api.record("task_progress", { task_id: a.task_id, run_id: "w1", text: "go" });
  await api.record("task_result", { task_id: a.task_id, run_id: "w1", outcome: "review", result_ref: REF });
  await api.record("task_result", { task_id: a.task_id, outcome: "accepted" });
  await api.record("task_result", { task_id: a.task_id, outcome: "done" });
  const b = (await api.create({ idempotency_key: "r/2", title: "B", assignee: "capability:web" })).task;
  await api.record("task_blocked", { task_id: b.task_id, block_reason: "capability_gap" });
  await api.record("task_assigned", { op: "assign", task_id: b.task_id });
  assert.equal(core.events.length, 11);
  for (const e of core.events) {
    const p = e.payload as Record<string, unknown>;
    assert.ok(typeof p.task_id === "string" && p.task_id !== "", `${e.kind} task_id`);
    assert.ok(typeof p.run_id === "string" && p.run_id !== "", `${e.kind} run_id`);
  }
  // Queue-level events name the task's queue run; worker events keep the worker's run.
  assert.equal((core.events[0]!.payload as { run_id: string }).run_id, queueRunId(a.task_id));
  assert.equal((core.events[3]!.payload as { run_id: string }).run_id, "w1");
  assert.equal(api.get({ task_id: a.task_id }).task.state, "done");
  // A worker cannot claim under a queue run id, and progress needs a worker run.
  await assert.rejects(api.record("task_claimed", { task_id: b.task_id, run_id: queueRunId(b.task_id), claimed_by: "m2" }), (e: CoreError) => e.code === "E_BAD_REQUEST");
  await api.record("task_claimed", { task_id: b.task_id, run_id: "w2", claimed_by: "m2" });
  await assert.rejects(api.record("task_progress", { task_id: b.task_id, text: "x" }), (e: CoreError) => e.code === "E_CONFLICT");
  await assert.rejects(api.record("task_result", { task_id: b.task_id, run_id: queueRunId(a.task_id), outcome: "done" }), (e: CoreError) => e.code === "E_CONFLICT");
  assert.equal(core.events.length, 12);
}));
