import { test } from "node:test";
import assert from "node:assert/strict";
import { DispatchLoop, consumeTaskEvent } from "./index.ts";
import { FakeQueue, FakeSend } from "./fake_test_util.ts";

test("one tick reclaims a stale lease and re-sends the requeued task to an online capable minion", async () => {
  const T0 = Date.parse("2026-11-23T10:00:00.000Z");
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell", state: "running" });
  q.addRun({ run_id: "r0", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: new Date(T0).toISOString() });
  // n-a went offline with the lease; n-b can take it.
  const minions = [
    { node_id: "n-a", online: false, agents: [{ agent: "main", capabilities: ["shell"] }] },
    { node_id: "n-b", online: true, agents: [{ agent: "main", capabilities: ["shell"] }] },
  ];
  const send = new FakeSend();
  const loop = new DispatchLoop({ queue: q, fleet: send, minions: () => minions, now: () => new Date(T0 + 45_000), newId: () => "r1" });
  const { reclaim, dispatch } = await loop.tick();
  assert.equal(reclaim.reclaimed.length, 1);
  assert.deepEqual(dispatch.sent, [{ task_id: "t1", run_id: "r1", node_id: "n-b", agent: "main" }]);
  assert.equal(send.sent[0]!.to, "n-b");
  const r = await consumeTaskEvent({ kind: "task.claim", from: "n-b", payload: { task_id: "t1", run_id: "r1" } }, { queue: q, dispatcher: loop.dispatcher });
  assert.equal(r.applied, true, r.reason);
  assert.equal(q.tasks.get("t1")!.state, "claimed");
});
