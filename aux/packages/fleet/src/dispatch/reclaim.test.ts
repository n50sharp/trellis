import { test } from "node:test";
import assert from "node:assert/strict";
import { reclaimStale } from "./reclaim.ts";
import { consumeTaskEvent } from "./consume.ts";
import { Dispatcher } from "./send.ts";
import { BLOCK_FAILURE_BREAKER, BLOCK_LEASE_EXPIRED, LeaseBook } from "./types.ts";
import { FakeQueue, FakeSend } from "./fake_test_util.ts";

const T0 = Date.parse("2026-11-23T10:00:00.000Z");
const iso = (ms: number) => new Date(ms).toISOString();

test("a lease is reclaimed only past lease_expires plus 30 s, and the task is requeued", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: iso(T0) });

  let out = await reclaimStale({ queue: q, now: () => new Date(T0 + 30_000) });
  assert.equal(out.reclaimed.length, 0);
  assert.equal(q.tasks.get("t1")!.state, "running");

  out = await reclaimStale({ queue: q, now: () => new Date(T0 + 30_001) });
  assert.equal(out.reclaimed.length, 1);
  assert.deepEqual(out.reclaimed[0], {
    task_id: "t1",
    run_id: "r1",
    claimed_by: "n-a",
    lease_expires: iso(T0),
    failures: 1,
    requeued: true,
    block_reason: BLOCK_LEASE_EXPIRED,
  });
  assert.deepEqual(
    q.recorded.map((r) => [r.kind, r.payload]),
    [
      ["task_blocked", { task_id: "t1", run_id: "r1", block_reason: BLOCK_LEASE_EXPIRED, failure: true }],
      ["task_assigned", { op: "assign", task_id: "t1" }],
    ],
  );
  assert.equal(q.tasks.get("t1")!.state, "ready");
  assert.equal(q.runsById.get("r1")!.state, "ended");
});

test("fresh leases, leaseless runs and inactive tasks are left alone", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "fresh", assignee: "minion:n-a", state: "claimed" });
  q.addRun({ run_id: "r1", task_id: "fresh", claimed_by: "n-a", state: "claimed", lease_expires: iso(T0 + 60_000) });
  q.add({ task_id: "nolease", assignee: "minion:n-a", state: "claimed" });
  q.addRun({ run_id: "r2", task_id: "nolease", claimed_by: "n-a", state: "claimed", lease_expires: null });
  q.add({ task_id: "review", assignee: "minion:n-a", state: "review" });
  q.addRun({ run_id: "r3", task_id: "review", claimed_by: "n-a", state: "ended", lease_expires: iso(T0 - 600_000) });
  const out = await reclaimStale({ queue: q, now: () => new Date(T0 + 60_000) });
  assert.equal(out.reclaimed.length, 0);
  assert.equal(q.recorded.length, 0);
});

test("breaker: the second failure blocks the task with failure_breaker and does not requeue", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell" });
  const minions = [{ node_id: "n-a", online: true, agents: [{ agent: "main", capabilities: ["shell"] }] }];
  let n = 0;
  let now = T0;
  const d = new Dispatcher({ queue: q, fleet: new FakeSend(), minions: () => minions, newId: () => `r${++n}`, now: () => new Date(now) });

  for (let round = 1; round <= 2; round++) {
    const sent = await d.dispatchReady();
    assert.equal(sent.sent.length, 1, `round ${round} dispatch`);
    const run_id = sent.sent[0]!.run_id;
    const claimed = await consumeTaskEvent(
      { kind: "task.claim", from: "n-a", payload: { task_id: "t1", run_id, lease_expires: iso(now + 90_000) } },
      { queue: q, dispatcher: d },
    );
    assert.equal(claimed.applied, true, claimed.reason);
    now += 90_000 + 31_000; // minion went silent: lease plus grace passed
    const out = await reclaimStale({ queue: q, now: () => new Date(now), dispatcher: d });
    assert.equal(out.reclaimed.length, 1);
    assert.equal(out.reclaimed[0]!.failures, round);
    assert.equal(out.reclaimed[0]!.requeued, round < 2);
  }
  const t = q.tasks.get("t1")!;
  assert.equal(t.state, "blocked");
  assert.equal(t.block_reason, BLOCK_FAILURE_BREAKER);
  assert.equal(t.failures, 2);
  // Blocked: nothing is dispatched again.
  assert.equal((await d.dispatchReady()).sent.length, 0);
});

test("maxFailures is configurable and a late report on a reclaimed run is refused", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running", failures: 0 });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: iso(T0) });
  const out = await reclaimStale({ queue: q, now: () => new Date(T0 + 31_000), maxFailures: 1 });
  assert.equal(out.reclaimed[0]!.block_reason, BLOCK_FAILURE_BREAKER);
  assert.equal(q.tasks.get("t1")!.state, "blocked");
  const late = await consumeTaskEvent({ kind: "task.result", from: "n-a", payload: { task_id: "t1", run_id: "r1" } }, { queue: q });
  assert.equal(late.applied, false);
  assert.match(late.reason!, /not open/);
});

test("a queue refusal during reclaim is reported, not thrown", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: iso(T0) });
  q.record = async () => {
    throw new Error("ledger unavailable");
  };
  const out = await reclaimStale({ queue: q, now: () => new Date(T0 + 31_000) });
  assert.equal(out.reclaimed.length, 0);
  assert.deepEqual(out.errors, [{ task_id: "t1", run_id: "r1", error: "ledger unavailable" }]);
});

test("a lease renewed through task.progress is not reclaimed until the renewed lease plus grace passes", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a", state: "running" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: iso(T0) });
  const leases = new LeaseBook();
  const p = await consumeTaskEvent(
    { kind: "task.progress", from: "n-a", payload: { task_id: "t1", run_id: "r1", text: "step 3", lease_expires: iso(T0 + 300_000) } },
    { queue: q, leases },
  );
  assert.equal(p.applied, true, p.reason);
  // Past the claim lease plus grace, but inside the renewed one: healthy, left alone, no failure counted.
  let out = await reclaimStale({ queue: q, leases, now: () => new Date(T0 + 120_000) });
  assert.equal(out.reclaimed.length, 0);
  assert.equal(q.tasks.get("t1")!.failures, 0);
  assert.equal(q.tasks.get("t1")!.state, "running");
  // Past the renewed lease plus grace: reclaimed.
  out = await reclaimStale({ queue: q, leases, now: () => new Date(T0 + 300_000 + 31_000) });
  assert.equal(out.reclaimed.length, 1);
  assert.equal(out.reclaimed[0]!.lease_expires, iso(T0 + 300_000));
  assert.equal(leases.get("r1"), undefined);
});
