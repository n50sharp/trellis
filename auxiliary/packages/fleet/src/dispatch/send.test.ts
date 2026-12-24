import { test } from "node:test";
import assert from "node:assert/strict";
import { Dispatcher, resolveAssignee, runningCounts } from "./send.ts";
import { FakeQueue, FakeSend, requiredFields } from "./fake_test_util.ts";
import type { MinionInfo } from "./types.ts";

const minions: MinionInfo[] = [
  { node_id: "n-b", online: true, agents: [{ agent: "main", capabilities: ["browser", "shell"] }] },
  { node_id: "n-a", online: true, agents: [{ agent: "main", capabilities: ["shell"] }, { agent: "web", capabilities: ["browser"] }] },
  { node_id: "n-c", online: false, agents: [{ agent: "main", capabilities: ["browser", "gpu"] }] },
];

test("named assignee resolves to that minion when online", () => {
  assert.deepEqual(resolveAssignee("minion:n-b", minions, new Map()), { node_id: "n-b" });
});

test("named assignee on an offline or unknown minion is skipped", () => {
  assert.equal(resolveAssignee("minion:n-c", minions, new Map()), null);
  assert.equal(resolveAssignee("minion:n-zz", minions, new Map()), null);
});

test("capability picks the online minion with the fewest running tasks, ties by node id", () => {
  // Tie at 0 running: n-a < n-b; the agent is the first one advertising the capability.
  assert.deepEqual(resolveAssignee("capability:browser", minions, new Map()), { node_id: "n-a", agent: "web" });
  // n-a busier: n-b wins.
  assert.deepEqual(resolveAssignee("capability:browser", minions, new Map([["n-a", 2], ["n-b", 1]])), {
    node_id: "n-b",
    agent: "main",
  });
});

test("capability only held by an offline minion resolves to nobody", () => {
  assert.equal(resolveAssignee("capability:gpu", minions, new Map()), null);
  assert.equal(resolveAssignee("capability:none", minions, new Map()), null);
  assert.equal(resolveAssignee("node:n-a", minions, new Map()), null);
});

test("runningCounts counts open runs of claimed and running tasks per minion", () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:shell", state: "running" });
  q.add({ task_id: "t2", assignee: "capability:shell", state: "claimed" });
  q.add({ task_id: "t3", assignee: "capability:shell", state: "done" });
  q.addRun({ run_id: "r1", task_id: "t1", claimed_by: "n-a", state: "running", lease_expires: null });
  q.addRun({ run_id: "r2", task_id: "t2", claimed_by: "n-a", state: "claimed", lease_expires: null });
  q.addRun({ run_id: "r3", task_id: "t3", claimed_by: "n-b", state: "ended", lease_expires: null });
  assert.deepEqual([...runningCounts(q)], [["n-a", 2]]);
});

test("dispatchReady sends task.assign with run_id through fleet.send to the resolved minion", async () => {
  const q = new FakeQueue();
  const app = { app_id: "shop", name: "Shop", source: "web", origin: "https://shop.example" };
  q.add({ task_id: "t1", assignee: "capability:browser", mission_id: "m1", app, skills: ["s1"], model: "fast" });
  q.add({ task_id: "t2", assignee: "minion:n-b" });
  const send = new FakeSend();
  let n = 0;
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions, newId: () => `run-${++n}` });
  const out = await d.dispatchReady();
  assert.equal(out.sent.length, 2);
  assert.equal(send.sent.length, 2);
  const [a, b] = send.sent;
  assert.equal(a!.kind, "task.assign");
  assert.equal(a!.to, "n-a");
  assert.equal(a!.payload.task_id, "t1");
  assert.equal(a!.payload.run_id, "run-1");
  assert.equal(a!.payload.agent, "web");
  assert.equal(a!.payload.body, "do t1");
  assert.equal(a!.payload.model, "fast");
  assert.deepEqual(a!.payload.skills, ["s1"]);
  assert.equal(a!.payload.mission_id, "m1");
  assert.equal(a!.payload.app_id, "shop");
  assert.deepEqual(a!.payload.app, app);
  assert.equal(typeof a!.payload.request_id, "string");
  assert.equal(b!.to, "n-b");
  assert.equal(b!.payload.agent, undefined);
  // In flight: a second pass does not re-send before the assign timeout.
  assert.equal((await d.dispatchReady()).sent.length, 0);
  assert.equal(d.inFlight("t1")?.run_id, "run-1");
});

test("in-flight assigns count toward load so capability tasks spread", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "capability:browser" });
  q.add({ task_id: "t2", assignee: "capability:browser" });
  const send = new FakeSend();
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions });
  await d.dispatchReady();
  assert.deepEqual(send.sent.map((s) => s.to), ["n-a", "n-b"]);
});

test("offline or unresolvable tasks stay ready and are reported as skipped", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-c" });
  q.add({ task_id: "t2", assignee: "capability:gpu" });
  const send = new FakeSend();
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions });
  const out = await d.dispatchReady();
  assert.equal(send.sent.length, 0);
  assert.deepEqual(out.skipped.map((s) => s.task_id).sort(), ["t1", "t2"]);
  assert.equal(q.tasks.get("t1")!.state, "ready");
});

test("a failed fleet.send leaves the task ready and not in flight", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-b" });
  const send = new FakeSend();
  send.failFor.add("n-b");
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions });
  const out = await d.dispatchReady();
  assert.equal(out.failed.length, 1);
  assert.equal(d.inFlight("t1"), undefined);
  send.failFor.clear();
  assert.equal((await d.dispatchReady()).sent.length, 1);
});

test("an unclaimed assign is re-sent with a new run_id after the assign timeout", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-b" });
  const send = new FakeSend();
  let now = 1_000_000;
  let n = 0;
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions, now: () => new Date(now), newId: () => `r${++n}`, assignTimeoutMs: 30_000 });
  await d.dispatchReady();
  now += 29_000;
  assert.equal((await d.dispatchReady()).sent.length, 0);
  now += 2_000;
  assert.equal((await d.dispatchReady()).sent.length, 1);
  assert.deepEqual(send.sent.map((s) => s.payload.run_id), ["r1", "r2"]);
});

test("higher priority ready tasks are sent first", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "low", assignee: "minion:n-b", priority: 0 });
  q.add({ task_id: "high", assignee: "minion:n-b", priority: 5 });
  const send = new FakeSend();
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions });
  await d.dispatchReady();
  assert.deepEqual(send.sent.map((s) => s.payload.task_id), ["high", "low"]);
});

test("task.assign carries every field schema/v1 marks required, caps {} by default and the task's caps as set", async () => {
  const required = requiredFields("task.assign");
  assert.ok(required.includes("caps"), "schema requires caps");
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a" });
  q.add({ task_id: "t2", assignee: "minion:n-b", caps: { wall_s: 600, tool_calls: 40 } });
  const fleet = new FakeSend();
  const d = new Dispatcher({ queue: q, fleet, minions: () => minions });
  const out = await d.dispatchReady();
  assert.equal(out.failed.length, 0, JSON.stringify(out.failed));
  assert.equal(fleet.sent.length, 2);
  for (const m of fleet.sent) for (const f of required) assert.ok(f in m.payload, `${m.payload.task_id} missing ${f}`);
  const byTask = new Map(fleet.sent.map((m) => [m.payload.task_id, m.payload]));
  assert.deepEqual(byTask.get("t1")!.caps, {});
  assert.deepEqual(byTask.get("t2")!.caps, { wall_s: 600, tool_calls: 40 });
});

test("a claim that lands while a pass waits for the minion directory is not re-dispatched with a new run", async () => {
  // The pass listed t1 ready, awaited fleet.status; meanwhile t1's claim landed and settled its in-flight
  // assign. The pass must not send t1 again (the minion would supersede its run and the overlord refuse the claim).
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-b" });
  const send = new FakeSend();
  let n = 0;
  let onMinions: (() => void) | undefined;
  const d = new Dispatcher({
    queue: q,
    fleet: send,
    minions: async () => {
      onMinions?.();
      return minions;
    },
    newId: () => `run-${++n}`,
  });
  await d.dispatchReady();
  assert.equal(send.sent.length, 1);
  onMinions = () => {
    q.tasks.get("t1")!.state = "claimed"; // consume.ts recorded task_claimed for run-1 ...
    d.settle("t1"); // ... and settled the in-flight assign
  };
  const out = await d.dispatchReady();
  assert.deepEqual(out.sent, []);
  assert.equal(send.sent.length, 1);
});

test("a minion without the work scope is never resolved, by id or capability; skip carries a plain reason", async () => {
  const ms: MinionInfo[] = [
    { node_id: "n-nowork", online: true, scopes: ["view"], agents: [{ agent: "main", capabilities: ["shell"] }] },
    { node_id: "n-work", online: true, scopes: ["view", "work"], agents: [{ agent: "main", capabilities: ["browser"] }] },
  ];
  assert.equal(resolveAssignee("minion:n-nowork", ms, new Map()), null);
  assert.equal(resolveAssignee("capability:shell", ms, new Map()), null);
  assert.deepEqual(resolveAssignee("capability:browser", ms, new Map()), { node_id: "n-work", agent: "main" });
});

// mc S4a (docs/v1.3.0/mission-cards-design.md 8.3 "from_cards is filled at send time"): the optional bodyFor hook.
test("send without bodyFor is unchanged: the stored body (or the title) goes out", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a" });
  q.add({ task_id: "t2", assignee: "minion:n-a", body: "" });
  const send = new FakeSend();
  const d = new Dispatcher({ queue: q, fleet: send, minions: () => minions, newId: () => "run-x" });
  await d.dispatchReady();
  assert.deepEqual(send.sent.map((s) => s.payload.body), ["do t1", "t2"]);
});

test("bodyFor: a string replaces the body of the assign, undefined keeps today's body, nothing is written to the queue", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a" });
  q.add({ task_id: "t2", assignee: "minion:n-a" });
  const send = new FakeSend();
  const asked: string[] = [];
  const d = new Dispatcher({
    queue: q,
    fleet: send,
    minions: () => minions,
    bodyFor: async (task) => (asked.push(task.task_id), task.task_id === "t1" ? `${task.body} with c1.callsign=QFA2` : undefined),
  });
  const out = await d.dispatchReady();
  assert.equal(out.sent.length, 2);
  assert.deepEqual(asked, ["t1", "t2"]);
  assert.deepEqual(send.sent.map((s) => s.payload.body), ["do t1 with c1.callsign=QFA2", "do t2"]);
  assert.equal(q.tasks.get("t1")!.body, "do t1");
  assert.deepEqual(q.recorded, []);
});

test("bodyFor: null keeps the task ready for a later pass (skipped with a reason); a throw is a failed send", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-a" });
  q.add({ task_id: "t2", assignee: "minion:n-a" });
  const send = new FakeSend();
  let wait = true;
  const d = new Dispatcher({
    queue: q,
    fleet: send,
    minions: () => minions,
    bodyFor: (task) => {
      if (task.task_id === "t2") throw new Error("bad card body");
      return wait ? null : undefined;
    },
  });
  const out = await d.dispatchReady();
  assert.equal(send.sent.length, 0);
  assert.deepEqual(out.skipped.map((s) => s.task_id), ["t1"]);
  assert.match(out.skipped[0]!.reason ?? "", /waits/);
  assert.deepEqual(out.failed.map((f) => [f.task_id, f.error]), [["t2", "bad card body"]]);
  assert.equal(d.inFlight("t1"), undefined);
  wait = false;
  const next = await d.dispatchReady();
  assert.deepEqual(next.sent.map((s) => s.task_id), ["t1"]);
});

test("cu43: with no ready task a pass does not ask for the minion list", async () => {
  const q = new FakeQueue();
  q.add({ task_id: "t1", assignee: "minion:n-b", state: "done" });
  let asked = 0;
  const d = new Dispatcher({ queue: q, fleet: new FakeSend(), minions: () => (asked++, minions) });
  await d.dispatchReady();
  assert.equal(asked, 0, `minions() called ${asked} times`);
});
