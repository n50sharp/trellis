import { test } from "node:test";
import assert from "node:assert/strict";
import { BLOCK_UNKNOWN_ERROR, consumeTaskEvent } from "./consume.ts";
import { Dispatcher } from "./send.ts";
import { FakeQueue, FakeSend } from "./fake_test_util.ts";
import { LeaseBook } from "./types.ts";

const minions = [{ node_id: "n-a", online: true, agents: [{ agent: "main", capabilities: ["shell"] }] }];

test("claim -> progress -> result moves the task through the queue and settles the in-flight assign", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell" });
  const d = new Dispatcher({ queue: q, fleet: new FakeSend(), minions: () => minions, newId: () => "r1" });
  await d.dispatchReady();
  assert.ok(d.inFlight("t1"));

  const lease = "2026-11-23T10:01:30.000Z";
  let r = await consumeTaskEvent({ kind: "task.claim", from: "n-a", payload: { task_id: "t1", run_id: "r1", lease_expires: lease, claimed_by: "n-evil" } }, { queue: q, dispatcher: d });
  assert.equal(r.applied, true, r.reason);
  assert.equal(d.inFlight("t1"), undefined);
  assert.equal(q.tasks.get("t1")!.state, "claimed");
  assert.deepEqual(q.recorded.at(-1), { kind: "task_claimed", payload: { task_id: "t1", run_id: "r1", claimed_by: "n-a", lease_expires: lease } });

  r = await consumeTaskEvent({ kind: "task.progress", from: "n-a", payload: { task_id: "t1", run_id: "r1", text: "half way" } }, { queue: q });
  assert.equal(r.applied, true, r.reason);
  assert.equal(q.tasks.get("t1")!.state, "running");
  assert.equal(q.recorded.at(-1)!.payload.text, "half way");

  const ref = `sha256:${"a".repeat(64)}`;
  r = await consumeTaskEvent({ kind: "task.result", from: "n-a", payload: { task_id: "t1", run_id: "r1", result_ref: ref } }, { queue: q });
  assert.equal(r.applied, true, r.reason);
  assert.equal(q.tasks.get("t1")!.state, "review");
  assert.deepEqual(q.recorded.at(-1)!.payload, { task_id: "t1", run_id: "r1", outcome: "review", result_ref: ref });
});

test("an explicit result outcome is honoured, unknown ones fall back to the default", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: null });
  q.add({ task_id: "t2", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r2", task_id: "t2", claimed_by: "n-a", state: "running", lease_expires: null });
  await consumeTaskEvent({ kind: "task.result", from: "n-a", payload: { task_id: "t1", run_id: "r1", outcome: "done" } }, { queue: q });
  await consumeTaskEvent({ kind: "task.result", from: "n-a", payload: { task_id: "t2", run_id: "r2", outcome: "accepted" } }, { queue: q, defaultOutcome: "done" });
  assert.equal(q.tasks.get("t1")!.state, "done");
  assert.equal(q.tasks.get("t2")!.state, "done");
});

test("blocked records the minion's block_reason, an empty one parks as unknown_error", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: null });
  q.add({ task_id: "t2", assignee: "minion:n-a", state: "claimed" });
  q.addRun({ run_id: "r2", task_id: "t2", claimed_by: "n-a", state: "claimed", lease_expires: null });
  assert.equal((await consumeTaskEvent({ kind: "task.blocked", from: "n-a", payload: { task_id: "t1", run_id: "r1", block_reason: "capability_gap" } }, { queue: q })).applied, true);
  assert.equal(q.tasks.get("t1")!.block_reason, "capability_gap");
  assert.equal((await consumeTaskEvent({ kind: "task.blocked", from: "n-a", payload: { task_id: "t2", run_id: "r2" } }, { queue: q })).applied, true);
  assert.equal(q.tasks.get("t2")!.block_reason, BLOCK_UNKNOWN_ERROR);
});

test("a minion cannot report on a run another minion holds", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: null });
  for (const kind of ["task.progress", "task.result", "task.blocked"]) {
    const r = await consumeTaskEvent({ kind, from: "n-b", payload: { task_id: "t1", run_id: "r1", block_reason: "x" } }, { queue: q });
    assert.equal(r.applied, false);
    assert.match(r.reason!, /held by n-a/);
  }
  assert.equal(q.tasks.get("t1")!.state, "running");
  assert.equal(q.recorded.length, 0);
});

test("claims the queue refuses (wrong named minion, not ready) and bad payloads are reported, not thrown", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a" });
  q.add({ task_id: "t2", assignee: "minion:n-a", state: "done" });
  const cases: Array<[string, unknown, RegExp]> = [
    ["n-b", { task_id: "t1", run_id: "r1" }, /assigned to/],
    ["n-a", { task_id: "t2", run_id: "r2" }, /cannot claim/],
    ["n-a", { task_id: "nope", run_id: "r3" }, /not found/],
    ["n-a", { task_id: "t1" }, /run_id is required/],
    ["n-a", [], /payload must be an object/],
    ["", { task_id: "t1", run_id: "r1" }, /sender/],
  ];
  for (const [from, payload, re] of cases) {
    const r = await consumeTaskEvent({ kind: "task.claim", from, payload }, { queue: q });
    assert.equal(r.applied, false);
    assert.match(r.reason!, re);
  }
  assert.match((await consumeTaskEvent({ kind: "task.assign", from: "n-a", payload: {} }, { queue: q })).reason!, /not a minion task kind/);
  assert.equal(q.recorded.length, 0);
});

test("progress on an ended run is refused", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "ready" });
  q.addRun({ run_id: "r0", task_id: "t1", claimed_by: "n-a", state: "ended", lease_expires: null });
  const r = await consumeTaskEvent({ kind: "task.progress", from: "n-a", payload: { task_id: "t1", run_id: "r0" } }, { queue: q });
  assert.equal(r.applied, false);
  assert.match(r.reason!, /not open/);
});

test("task.progress forwards a renewed lease to the queue and notes it in the lease book", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: "2026-11-23T10:01:30.000Z" });
  const leases = new LeaseBook();
  const renewed = "2026-11-23T10:05:00.000Z";
  const r = await consumeTaskEvent({ kind: "task.progress", from: "n-a", payload: { task_id: "t1", run_id: "r1", text: "still going", lease_expires: renewed } }, { queue: q, leases });
  assert.equal(r.applied, true, r.reason);
  assert.deepEqual(q.recorded.at(-1), { kind: "task_progress", payload: { task_id: "t1", run_id: "r1", text: "still going", lease_expires: renewed } });
  assert.equal(leases.get("r1"), Date.parse(renewed));
  // The result ends the run and drops its renewal.
  await consumeTaskEvent({ kind: "task.result", from: "n-a", payload: { task_id: "t1", run_id: "r1", result_ref: "b1" } }, { queue: q, leases });
  assert.equal(leases.get("r1"), undefined);
});
