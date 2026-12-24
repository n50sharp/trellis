// Tests for the A8 minion task runner (docs/spec/03-architecture.md flow 6.2; design section 4 task.* rows).
// Fake core: a recording FleetSender, a controllable AgentsPort and a manual timer for lease renewal.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BLOCK_CANCELLED,
  BLOCK_UNKNOWN_AGENT,
  LeaseKeeper,
  TaskRunner,
  onTask,
  sha256Ref,
  type AgentsPort,
  type FleetSender,
  type ScheduleEvery,
  type TaskAssign,
  type TurnOutcome,
  type TurnRequest,
} from "./index.ts";

interface Sent {
  kind: string;
  payload: Record<string, unknown>;
}

function fakeSender() {
  const sent: Sent[] = [];
  let down = false;
  const sender: FleetSender = {
    async send(kind, payload) {
      if (down) throw new Error("link down");
      sent.push({ kind, payload });
      return { msg_id: String(sent.length) };
    },
  };
  return { sender, sent, setDown: (d: boolean) => (down = d) };
}

interface PendingTurn {
  req: TurnRequest;
  resolve: (o: TurnOutcome) => void;
}

function fakeAgents(names: string[]) {
  const turns: PendingTurn[] = [];
  const cancels: Array<{ agent: string; session_id: string }> = [];
  const steers: Array<{ agent: string; session_id: string; text: string; by: string }> = [];
  const agents: AgentsPort = {
    async steerTurn(agent, session_id, text, by) {
      steers.push({ agent, session_id, text, by });
    },
    async listAgents() {
      return names.map((agent) => ({ agent }));
    },
    runTurn(req) {
      return new Promise((resolve) => turns.push({ req, resolve }));
    },
    async cancelTurn(agent, session_id) {
      cancels.push({ agent, session_id });
      const t = turns.find((x) => x.req.session_id === session_id);
      t?.resolve({ stop_reason: "cancelled" });
    },
  };
  return { agents, turns, cancels, steers };
}

function manualTimer() {
  const timers = new Set<{ fn: () => void; every: number }>();
  const schedule: ScheduleEvery = (fn, every) => {
    const t = { fn, every };
    timers.add(t);
    return () => timers.delete(t);
  };
  return { schedule, fire: () => [...timers].forEach((t) => t.fn()), count: () => timers.size, timers };
}

const tick = () => new Promise<void>((r) => setImmediate(r));

function task(id: string, extra: Partial<TaskAssign> = {}): TaskAssign {
  return { task_id: id, run_id: `run-${id}`, agent: "alice", body: `do ${id}`, request_id: `req-${id}`, ...extra };
}

function setup(names = ["alice", "bob"], leaseMs = 30_000) {
  const s = fakeSender();
  const a = fakeAgents(names);
  const t = manualTimer();
  let now = Date.parse("2026-11-23T00:00:00Z");
  const runner = new TaskRunner({
    sender: s.sender,
    agents: a.agents,
    leaseMs,
    now: () => now,
    scheduleEvery: t.schedule,
  });
  return { ...s, ...a, timer: t, runner, advance: (ms: number) => (now += ms) };
}

test("claim at once with lease_expires, start the turn with the body, renew every lease/3, then result", async () => {
  const f = setup();
  assert.equal(await f.runner.assign(task("t1")), "claimed");
  await tick();
  assert.deepEqual(f.sent[0], {
    kind: "task.claim",
    payload: { task_id: "t1", run_id: "run-t1", lease_expires: "2026-11-23T00:00:30.000Z" },
  });
  assert.equal(f.turns.length, 1);
  assert.equal(f.turns[0]!.req.agent, "alice");
  assert.equal(f.turns[0]!.req.text, "do t1");
  assert.equal(f.turns[0]!.req.trigger, "fleet");
  assert.equal(f.runner.state("t1"), "running");
  assert.equal([...f.timer.timers][0]!.every, 10_000, "renews every lease/3");

  f.advance(10_000);
  f.timer.fire();
  await tick();
  assert.deepEqual(f.sent[1], {
    kind: "task.claim",
    payload: { task_id: "t1", run_id: "run-t1", lease_expires: "2026-11-23T00:00:40.000Z" },
  });

  await f.runner.report.progress("t1", "halfway");
  assert.deepEqual(f.sent[2], { kind: "task.progress", payload: { task_id: "t1", run_id: "run-t1", text: "halfway" } });

  f.turns[0]!.resolve({ stop_reason: "end", text: "found it" });
  await f.runner.idle();
  await tick();
  assert.deepEqual(f.sent.at(-1), {
    kind: "task.result",
    payload: { task_id: "t1", run_id: "run-t1", result_ref: sha256Ref("found it") },
  });
  assert.equal(f.runner.state("t1"), "done");
  assert.equal(f.timer.count(), 0, "lease released after result");
});

test("unknown agent is refused with task.blocked unknown_agent and never claimed", async () => {
  const f = setup(["alice"]);
  assert.equal(await f.runner.assign(task("t2", { agent: "mallory" })), "refused");
  assert.deepEqual(f.sent, [
    { kind: "task.blocked", payload: { task_id: "t2", run_id: "run-t2", block_reason: BLOCK_UNKNOWN_AGENT } },
  ]);
  assert.equal(f.turns.length, 0);
  assert.equal(f.runner.state("t2"), undefined);
  // A task naming no agent with no default agent is refused too.
  assert.equal(await f.runner.assign(task("t3", { agent: undefined })), "refused");
});

test("at most one running task per agent; more are claimed and queued locally", async () => {
  const f = setup();
  await f.runner.assign(task("a1"));
  await f.runner.assign(task("a2"));
  await f.runner.assign(task("b1", { agent: "bob" }));
  await tick();
  assert.deepEqual(
    f.sent.filter((s) => s.kind === "task.claim").map((s) => s.payload["task_id"]),
    ["a1", "a2", "b1"],
  );
  assert.deepEqual(f.turns.map((t) => t.req.text), ["do a1", "do b1"]);
  assert.equal(f.runner.state("a2"), "queued");
  assert.equal(await f.runner.assign(task("a1")), "duplicate", "redelivery is idempotent");

  f.turns[0]!.resolve({ stop_reason: "end", text: "ok" });
  await tick();
  await tick();
  assert.deepEqual(f.turns.map((t) => t.req.text), ["do a1", "do b1", "do a2"]);
  assert.equal(f.runner.state("a2"), "running");
  f.turns[1]!.resolve({ stop_reason: "end" });
  f.turns[2]!.resolve({ stop_reason: "turn_cap" });
  await f.runner.idle();
  await tick();
  assert.deepEqual(f.sent.find((x) => x.kind === "task.blocked")?.payload, {
    task_id: "a2",
    run_id: "run-a2",
    block_reason: "turn_cap",
  });
});

test("task.cancel stops the running turn and reports blocked cancelled; a queued task is dropped", async () => {
  const f = setup();
  await f.runner.handle("task.assign", task("c1"));
  await f.runner.handle("task.assign", task("c2"));
  await tick();
  await f.runner.handle("task.cancel", { task_id: "c2", reason: "owner" });
  assert.equal(f.runner.state("c2"), "blocked");
  assert.deepEqual(f.sent.at(-1), {
    kind: "task.blocked",
    payload: { task_id: "c2", run_id: "run-c2", block_reason: BLOCK_CANCELLED },
  });

  await f.runner.handle("task.cancel", { task_id: "c1", reason: "owner" });
  assert.equal(f.cancels.length, 1);
  assert.equal(f.cancels[0]!.agent, "alice");
  assert.equal(f.cancels[0]!.session_id, f.turns[0]!.req.session_id);
  await f.runner.idle();
  await tick();
  assert.equal(f.runner.state("c1"), "blocked");
  assert.deepEqual(f.sent.at(-1)?.payload, { task_id: "c1", run_id: "run-c1", block_reason: BLOCK_CANCELLED });
  assert.equal(f.turns.length, 1, "the cancelled queued task never ran");
  assert.equal(f.timer.count(), 0);
  assert.equal(await f.runner.cancel({ task_id: "c1" }), false, "second cancel is a no-op");
});

test("cut link: the turn keeps running (orphan mode) and the lease renews on reconnect", async () => {
  const f = setup();
  await f.runner.assign(task("o1"));
  await tick();
  const claims = () => f.sent.filter((s) => s.kind === "task.claim").length;
  assert.equal(claims(), 1);

  f.setDown(true);
  f.advance(10_000);
  f.timer.fire(); // send fails
  await tick();
  assert.deepEqual(f.runner.lease.missed(), ["o1"]);
  f.runner.setOnline(false);
  f.timer.fire(); // skipped while offline
  await tick();
  assert.equal(f.runner.state("o1"), "running", "turn is not stopped by the cut link");

  f.setDown(false);
  f.advance(5_000);
  f.runner.setOnline(true);
  await tick();
  assert.equal(claims(), 2);
  assert.equal(f.sent.at(-1)?.payload["lease_expires"], "2026-11-23T00:00:45.000Z");
  assert.deepEqual(f.runner.lease.missed(), []);

  f.turns[0]!.resolve({ stop_reason: "end", text: "done offline" });
  await f.runner.idle();
  await tick();
  assert.equal(f.sent.at(-1)?.kind, "task.result");
});

test("onTask hook is called with the task (mission_id) before the turn and can rewrite the text", async () => {
  const f = setup();
  const seen: Array<{ mission_id?: string; agent: string }> = [];
  const off = onTask((t, ctx) => {
    seen.push({ ...(t.mission_id ? { mission_id: t.mission_id } : {}), agent: ctx.agent });
    if (t.mission_id) return { text: `[mission ${t.mission_id}] ${t.body}` };
  });
  try {
    await f.runner.assign(task("m1", { mission_id: "mis-1", app_id: "app-x" }));
    await tick();
    assert.deepEqual(seen, [{ mission_id: "mis-1", agent: "alice" }]);
    assert.equal(f.turns[0]!.req.text, "[mission mis-1] do m1");
  } finally {
    off();
  }
  const g = setup();
  g.runner.onTask((t) => (t.app_id === "missing" ? { block: "app_unavailable" } : undefined));
  await g.runner.assign(task("m2", { app_id: "missing" }));
  await g.runner.idle();
  await tick();
  assert.equal(g.turns.length, 0);
  assert.deepEqual(g.sent.at(-1)?.payload, { task_id: "m2", run_id: "run-m2", block_reason: "app_unavailable" });
  assert.equal(seen.length, 1, "unregistered global hook is not called again");
});

test("default agent runs a task that names none; invalid payloads are ignored", async () => {
  const s = fakeSender();
  const a = fakeAgents(["alice"]);
  const runner = new TaskRunner({ sender: s.sender, agents: a.agents, defaultAgent: "alice", scheduleEvery: manualTimer().schedule });
  assert.equal(await runner.assign({ task_id: "d1", run_id: "r", body: "x" }), "claimed");
  await tick();
  assert.equal(a.turns[0]!.req.agent, "alice");
  assert.equal(await runner.assign({ task_id: "", run_id: "r", body: "x" }), "invalid");
  assert.equal(await runner.assign(null), "invalid");
  await runner.handle("task.unknown", {});
  runner.close();
});

test("LeaseKeeper rejects a non-positive lease and renew errors count as missed", async () => {
  assert.throws(() => new LeaseKeeper({ leaseMs: 0, renew: async () => true }));
  const t = manualTimer();
  const k = new LeaseKeeper({ leaseMs: 3, renew: async () => { throw new Error("x"); }, scheduleEvery: t.schedule });
  k.hold("x");
  k.hold("x");
  assert.equal(t.count(), 1, "hold is idempotent");
  t.fire();
  await tick();
  assert.deepEqual(k.missed(), ["x"]);
  k.release("x");
  assert.deepEqual(k.held(), []);
});

test("a reclaim (same task_id, new run_id) is accepted and supersedes the stale run; same run is a duplicate", async () => {
  const f = setup();
  assert.equal(await f.runner.assign(task("r1")), "claimed");
  await tick();
  assert.equal(await f.runner.assign(task("r1")), "duplicate", "redelivery of the same run");
  // Overlord reclaimed the stale lease and redispatched: new run_id while the old turn still runs.
  assert.equal(await f.runner.assign(task("r1", { run_id: "run-r1-b" })), "claimed");
  await tick();
  assert.deepEqual(f.cancels.map((c) => c.agent), ["alice"], "the stale turn is stopped");
  await tick();
  const forOld = f.sent.filter((x) => x.payload["run_id"] === "run-r1" && x.kind !== "task.claim");
  assert.deepEqual(forOld, [], "the superseded run reports nothing");
  assert.equal(f.turns.length, 2, "the new run starts its own turn");
  f.turns[1]!.resolve({ stop_reason: "end", text: "ok" });
  await f.runner.idle();
  await tick();
  assert.deepEqual(f.sent.at(-1), { kind: "task.result", payload: { task_id: "r1", run_id: "run-r1-b", result_ref: sha256Ref("ok") } });
  // A finished task_id is still accepted again under a fresh run.
  assert.equal(await f.runner.assign(task("r1", { run_id: "run-r1-c" })), "claimed");
  f.timer.fire();
  await tick();
  const claims = f.sent.filter((x) => x.kind === "task.claim").map((x) => x.payload["run_id"]);
  assert.equal(claims.at(-1), "run-r1-c");
  assert.ok(!claims.slice(claims.lastIndexOf("run-r1-c")).includes("run-r1"), "no renewal for the stale run");
  f.runner.close();
});

test("an object body (mission task form) is accepted; its turn text is the serialized object", async () => {
  const f = setup();
  const body = { mission_id: "mis-9", app: { id: "app-1", source: "web", origin: "https://app.test" }, instruction: "check it" };
  assert.equal(await f.runner.assign(task("o1", { body, mission_id: "mis-9" })), "claimed");
  await tick();
  assert.deepEqual(JSON.parse(f.turns[0]!.req.text), body);
  f.runner.close();
});

test("a malformed body with valid ids is reported as task.blocked invalid_task, never silently dropped", async () => {
  const f = setup();
  assert.equal(await f.runner.assign({ task_id: "b1", run_id: "rb", agent: "alice", body: 42 }), "invalid");
  assert.deepEqual(f.sent, [{ kind: "task.blocked", payload: { task_id: "b1", run_id: "rb", block_reason: "invalid_task" } }]);
  f.runner.close();
});

test("task.steer passes the owner text to the agent session of the task, running or queued; ended tasks and mission tasks are skipped", async () => {
  const f = setup();
  await f.runner.handle("task.assign", task("s1"));
  await f.runner.handle("task.assign", task("s2"));
  await tick();
  await f.runner.handle("task.steer", { task_id: "s1", text: "use the blue one", by: "owner" });
  assert.deepEqual(f.steers, [{ agent: "alice", session_id: f.turns[0]!.req.session_id, text: "use the blue one", by: "owner" }]);
  // queued: same path, the agent keeps it as a follow-up for the task's first turn
  assert.equal(await f.runner.steer({ task_id: "s2", text: "also this", by: "owner" }), true);
  assert.equal(f.steers.length, 2);
  assert.equal(await f.runner.steer({ task_id: "nope", text: "x", by: "owner" }), false);
  f.turns[0]!.resolve({ stop_reason: "end", text: "done" });
  await tick();
  f.turns[1]!.resolve({ stop_reason: "end", text: "done" });
  await f.runner.idle();
  await tick();
  assert.equal(await f.runner.steer({ task_id: "s1", text: "late", by: "owner" }), false, "ended task");
  await f.runner.handle("task.assign", { ...task("m1"), mission_id: "mis-1" });
  await tick();
  assert.equal(await f.runner.steer({ task_id: "m1", text: "x", by: "owner" }), false, "mission tasks are the mission runner's");
});

test("T176 pause stops new starts, resume restarts them, running counts and cancelRunning cancels", async () => {
  const f = setup(["alice"]);
  await f.runner.assign(task("p1"));
  await tick();
  assert.equal(f.runner.running(), 1);
  f.runner.pause();
  assert.equal(await f.runner.assign(task("p2")), "refused", "paused: no claim");
  f.turns[0]!.resolve({ stop_reason: "end", text: "ok" });
  await tick();
  await tick();
  assert.equal(f.runner.running(), 0);
  assert.equal(f.turns.length, 1, "paused: p2 not started");
  f.runner.resume();
  assert.equal(await f.runner.assign(task("p2")), "claimed");
  await tick();
  assert.equal(f.turns.length, 2);
  assert.equal(f.runner.running(), 1);
  assert.equal(await f.runner.cancelRunning(), 1);
  await tick();
  assert.equal(f.runner.running(), 0);
});
