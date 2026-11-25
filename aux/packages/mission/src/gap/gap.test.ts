// T148 tests: one mission_capability_gap event, one build task, task needs_change; dedupe; planning gap.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createGapHandler } from "./index.ts";

function setup(known: Record<string, unknown> = {}) {
  const events: Array<Record<string, unknown>> = [];
  const tasks: Array<Record<string, unknown>> = [];
  const sent: Array<Record<string, unknown>> = [];
  const h = createGapHandler({
    append: (async (evs: Array<Record<string, unknown>>) => {
      events.push(...evs);
      return evs.map((_e, i) => ({ seq: i + 1, event_id: `e${i}` }));
    }) as never,
    tasks: { get: (id: string) => (known[id] ?? null) as never, create: async (p) => (tasks.push(p as never), { task: { task_id: `b${tasks.length}` } }) },
    fleet: { send: async (m) => void sent.push(m as never) },
    now: () => 0,
  });
  return { h, events, tasks, sent };
}

test("task-time gap: one event, one build task to the minion, task needs_change", async () => {
  const s = setup();
  assert.equal(await s.h.onTaskBlocked({ task_id: "t1", mission_id: "m1", need: "read the pdf", run_id: "r1", minion: "ryzen" }), true);
  assert.equal(s.events[0]!.kind, "mission_capability_gap");
  assert.deepEqual(s.events[0]!.payload, { mission_id: "m1", need: "read the pdf", task_id: "t1", source: "task", minion: "ryzen" });
  assert.equal(s.tasks.length, 1);
  assert.equal(s.tasks[0]!.assignee, "minion:ryzen");
  assert.match(String(s.tasks[0]!.body), /build the change that closes this gap: read the pdf; .*change_propose with mission_id m1/);
  assert.equal(s.tasks[0]!.mission_id, undefined);
  assert.equal(s.tasks[0]!.app, undefined);
  assert.equal(s.events.length, 2);
  assert.equal(s.events[1]!.kind, "task_blocked");
  assert.equal((s.events[1]!.payload as Record<string, unknown>).block_reason, "needs_change");
  assert.equal((s.events[1]!.payload as Record<string, unknown>).run_id, "r1");
});

test("minion found from the task record when the runner did not know it", async () => {
  const s = setup({ t1: { task_id: "t1", assignee: "minion:ryzen" } });
  await s.h.onTaskBlocked({ task_id: "t1", mission_id: "m1", need: "x" });
  assert.equal(s.tasks[0]!.assignee, "minion:ryzen");
});

test("same need text in two missions raises two events", async () => {
  const s = setup();
  await s.h.onPlanGap("m1", { need: "n" });
  await s.h.onPlanGap("m2", { need: "n" });
  assert.equal(s.events.length, 2);
});

test("the same gap twice raises one event", async () => {
  const s = setup();
  await s.h.onTaskBlocked({ task_id: "t1", mission_id: "m1", need: "x", minion: "ryzen" });
  assert.equal(await s.h.onTaskBlocked({ task_id: "t1", mission_id: "m1", need: "x", minion: "ryzen" }), false);
  assert.equal(s.events.filter((e) => e.kind === "mission_capability_gap").length, 1);
  assert.equal(s.tasks.length, 1);
});

test("planning gap: event and build task on the overlord agent; deduped by need", async () => {
  const s = setup();
  await s.h.onPlanGap("m1", { step: 2, need: "drive the bill app" });
  await s.h.onPlanGap("m1", { need: "drive the bill app" });
  assert.equal(s.events.length, 1);
  assert.equal((s.events[0]!.payload as Record<string, unknown>).source, "planning");
  assert.equal(s.tasks[0]!.assignee, "capability:overlord");
});

test("no gap: nothing", async () => {
  const s = setup();
  assert.deepEqual([s.events.length, s.tasks.length], [0, 0]);
});
