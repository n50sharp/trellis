// R205-A (Cheng 11 Dec: "In the minion there should only be a single session and single agent ... each mission is a separate session"):
// the A8 TaskRunner gives every task of one mission the same session, mission:<mission_id>; other tasks keep a fresh session each.
// Two missions run at once on one machine; two tasks of ONE mission still run one after the other (one agent turn at a time in a session).
// Real TaskRunner; a fake sender and agents port at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { TaskRunner } from "./intake.ts";
import type { AgentsPort, FleetSender, TaskAssign, TurnRequest } from "./types.ts";

function rig(opts: { hold?: (req: TurnRequest) => Promise<void>; sessionFor?: (task: Readonly<TaskAssign>) => string | undefined } = {}) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const turns: TurnRequest[] = [];
  const running = new Set<string>();
  let most = 0;
  const cancelled: Array<{ agent: string; session_id: string }> = [];
  const sender: FleetSender = { send: async (kind, payload) => void sent.push({ kind, payload: payload as Record<string, unknown> }) };
  const agents: AgentsPort = {
    listAgents: async () => [{ agent: "a1" }],
    runTurn: async (req) => {
      turns.push(req);
      running.add(req.session_id);
      most = Math.max(most, running.size);
      try {
        await opts.hold?.(req);
      } finally {
        running.delete(req.session_id);
      }
      return { stop_reason: "end", text: `done ${req.session_id}` };
    },
    cancelTurn: async (agent, session_id) => void cancelled.push({ agent, session_id }),
  };
  const runner = new TaskRunner({ sender, agents, defaultAgent: "a1", scheduleEvery: () => () => undefined, ...(opts.sessionFor ? { sessionFor: opts.sessionFor } : {}) });
  return { runner, sent, turns, cancelled, most: () => most };
}

const task = (task_id: string, mission_id?: string): TaskAssign => ({ task_id, run_id: `run-${task_id}`, body: "do it", ...(mission_id ? { mission_id } : {}) }) as TaskAssign;

test("R205-A: a mission task runs in session mission:<mission_id>; every run of that mission uses the same one", async () => {
  const r = rig();
  await r.runner.assign(task("t1", "m1"));
  await r.runner.idle();
  await r.runner.assign(task("t2", "m1"));
  await r.runner.idle();
  assert.deepEqual(r.turns.map((t) => t.session_id), ["mission:m1", "mission:m1"]);
  assert.equal(TaskRunner.missionSessionId("m1"), "mission:m1");
});

test("R205-A: a task with no mission keeps a fresh session of its own", async () => {
  const r = rig();
  await r.runner.assign(task("p1"));
  await r.runner.assign(task("p2"));
  await r.runner.idle();
  const [a, b] = r.turns.map((t) => t.session_id);
  assert.ok(a && b && a !== b, "two plain tasks, two sessions");
  assert.ok(!a.startsWith("mission:") && !b.startsWith("mission:"));
});

test("R205-A: the sessionFor option decides the session; undefined keeps the default", async () => {
  const r = rig({ sessionFor: (t) => (t.task_id === "t9" ? "custom-9" : undefined) });
  await r.runner.assign(task("t9", "m1"));
  await r.runner.assign(task("t8", "m2"));
  await r.runner.idle();
  assert.deepEqual(r.turns.map((t) => t.session_id).sort(), ["custom-9", "mission:m2"]);
});

test("R205-A: two missions run at once on one machine (one agent), each in its own session", async () => {
  let release!: () => void;
  const both = new Promise<void>((res) => (release = res));
  let started = 0;
  const r = rig({
    hold: async () => {
      started++;
      if (started === 2) release();
      // each turn waits until the other mission's turn has started too: with one task at a time per agent this never happens
      await Promise.race([both, new Promise<void>((res) => setTimeout(res, 1500))]);
    },
  });
  await r.runner.assign(task("t1", "m1"));
  await r.runner.assign(task("t2", "m2"));
  await r.runner.idle();
  assert.equal(r.most(), 2, "both missions' turns ran at the same time");
  assert.deepEqual(r.turns.map((t) => t.session_id), ["mission:m1", "mission:m2"]);
  assert.equal(r.sent.filter((s) => s.kind === "task.result").length, 2);
});

test("R205-A: two tasks of ONE mission run one after the other (one turn at a time in the mission's session)", async () => {
  const r = rig({ hold: () => new Promise((res) => setTimeout(res, 20)) });
  await r.runner.assign(task("t1", "m1"));
  await r.runner.assign(task("t2", "m1"));
  assert.equal(r.runner.state("t2"), "queued");
  await r.runner.idle();
  assert.equal(r.most(), 1);
  assert.deepEqual(r.turns.map((t) => t.session_id), ["mission:m1", "mission:m1"]);
});

test("R205-A: plain tasks of one agent still run one at a time", async () => {
  const r = rig({ hold: () => new Promise((res) => setTimeout(res, 20)) });
  await r.runner.assign(task("p1"));
  await r.runner.assign(task("p2"));
  assert.equal(r.runner.state("p2"), "queued");
  await r.runner.idle();
  assert.equal(r.most(), 1);
});

test("R205-A: task.cancel of a running mission task cancels the turn in the mission's session", async () => {
  let go!: () => void;
  const r = rig({ hold: () => new Promise<void>((res) => (go = res)) });
  await r.runner.assign(task("t1", "m1"));
  await new Promise((res) => setImmediate(res));
  assert.equal(r.runner.state("t1"), "running");
  assert.equal(await r.runner.cancel({ task_id: "t1" }), true);
  assert.deepEqual(r.cancelled, [{ agent: "a1", session_id: "mission:m1" }]);
  go();
  await r.runner.idle();
  assert.equal(r.sent.find((s) => s.kind === "task.blocked")?.payload["block_reason"], "cancelled");
});

test("R205-A: a queued task of a mission is dropped by task.cancel while its mission's other task runs", async () => {
  let go!: () => void;
  const r = rig({ hold: () => new Promise<void>((res) => (go = res)) });
  await r.runner.assign(task("t1", "m1"));
  await r.runner.assign(task("t2", "m1"));
  await new Promise((res) => setImmediate(res));
  assert.equal(await r.runner.cancel({ task_id: "t2" }), true);
  assert.deepEqual(r.cancelled, [], "nothing to cancel in the agent: t2 never started");
  go();
  await r.runner.idle();
  assert.equal(r.turns.length, 1);
});
