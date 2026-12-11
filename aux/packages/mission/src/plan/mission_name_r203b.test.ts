// v1.1.2 R203-B: the overlord sends mission_name in every task body (fanout, takeWork + clean-up, continueBlocked)
// and omits it when the plain name is only the mission id.
import assert from "node:assert/strict";
import { test } from "node:test";

import { missionStart } from "./fanout.ts";
import { continueBlocked } from "./resume.ts";
import { takeWork, workTaskBody } from "./work.ts";

function fakeDeps(mission: { mission_id: string; state: string; name?: string | null; objective?: string | null; text?: string | null; plan_revision: number; apps?: unknown[] }, tasksRows: unknown[] = [], onlineNodes: Array<{ node_id: string; name?: string }> = []) {
  const created: Array<{ idempotency_key: string; title: string; body?: string; assignee: string; mission_id?: string }> = [];
  return {
    created,
    deps: {
      missions: {
        get: () => ({ mission, tasks: tasksRows }),
        record: async () => {},
        transition: async () => {},
      },
      tasks: {
        create: async (t: { idempotency_key: string; title: string; body?: string; assignee: string; mission_id?: string }) => {
          created.push(t);
          return { task: { task_id: `T${created.length}` }, created: true };
        },
      },
      fleetStatus: async () => ({ nodes: onlineNodes.map((n) => ({ ...n, online: true })) }),
    },
  };
}

test("R203-B: fanout (1 step, many steps, clean-up) carries mission_name and omits it when plain name is only mission_id", async () => {
  // 1 step
  const one = fakeDeps(
    { mission_id: "m-1", state: "planned", name: "Mission Run 3", plan_revision: 1, apps: [] },
    [{ step_no: 1, instruction: "Open the map", assignee: "minion:n1", criterion_refs: [] }],
  );
  await missionStart(one.deps as never, { mission_id: "m-1" });
  assert.equal(one.created.length, 1);
  assert.equal(JSON.parse(one.created[0]!.body!).mission_name, "Mission Run 3");

  // many steps + clean-up on another online machine
  const many = fakeDeps(
    { mission_id: "m-2", state: "planned", name: "Mission Run 3", plan_revision: 1, apps: [] },
    [
      { step_no: 1, instruction: "Open the map", assignee: "minion:n1", criterion_refs: [] },
      { step_no: 2, instruction: "Read the count", assignee: "minion:n1", criterion_refs: [] },
      { step_no: 3, instruction: "clean up", assignee: "capability:browser", criterion_refs: [] },
    ],
    [{ node_id: "n1", name: "main" }, { node_id: "n2", name: "effibit01" }],
  );
  await missionStart(many.deps as never, { mission_id: "m-2" });
  assert.ok(many.created.length >= 2);
  for (const t of many.created) {
    assert.equal(JSON.parse(t.body!).mission_name, "Mission Run 3");
  }

  // unnamed mission (plain name is only mission_id): omit mission_name
  const unnamed = fakeDeps(
    { mission_id: "m-unnamed", state: "planned", name: "  ", objective: null, text: "", plan_revision: 1, apps: [] },
    [{ step_no: 1, instruction: "Open the map", assignee: "minion:n1", criterion_refs: [] }],
  );
  await missionStart(unnamed.deps as never, { mission_id: "m-unnamed" });
  assert.equal(unnamed.created.length, 1);
  assert.equal("mission_name" in JSON.parse(unnamed.created[0]!.body!), false);
});

test("R203-B: workTaskBody and takeWork (+ clean-up) carry mission_name and omit it when only mission_id", async () => {
  const direct = JSON.parse(workTaskBody({ mission_id: "m-1", assignee: "minion:n1", mission_name: "Mission Run 3", instruction: "check" }, "m-1"));
  assert.equal(direct.mission_name, "Mission Run 3");

  const directSameAsId = JSON.parse(workTaskBody({ mission_id: "m-1", assignee: "minion:n1", mission_name: "m-1", instruction: "check" }, "m-1"));
  assert.equal("mission_name" in directSameAsId, false);

  const w = fakeDeps(
    { mission_id: "m-3", state: "running", name: "Mission Run 3", plan_revision: 1 },
    [],
    [{ node_id: "n1", name: "main" }, { node_id: "n2", name: "effibit01" }],
  );
  await takeWork(w.deps as never, {
    mission_id: "m-3",
    assignee: "minion:n1",
    instruction: "Open the map",
    steps: ["Open the map", "clean up"],
    nonce: "r203b",
  });
  assert.equal(w.created.length, 2);
  for (const t of w.created) {
    assert.equal(JSON.parse(t.body!).mission_name, "Mission Run 3");
  }

  const wUnnamed = fakeDeps(
    { mission_id: "m-4", state: "running", name: null, objective: null, plan_revision: 1 },
    [],
  );
  await takeWork(wUnnamed.deps as never, { mission_id: "m-4", assignee: "minion:n1", instruction: "check", nonce: "u" });
  assert.equal("mission_name" in JSON.parse(wUnnamed.created[0]!.body!), false);
});

test("R203-B: continueBlocked preserves mission_name or adds it when passed, omitting when equal to mission_id", async () => {
  const created: Array<{ body?: string }> = [];
  const tasks = {
    create: async (t: { body?: string }) => {
      created.push(t);
      return { task: { task_id: `T${created.length}` }, created: true };
    },
  };
  await continueBlocked(
    { tasks: tasks as never },
    {
      mission_id: "m-5",
      mission_name: "Mission Run 3",
      block: { kind: "cap", text: "cap", task_id: "t-old", node: "n1", step: 2, steps: 3 },
      task: { task_id: "t-old", title: "step", assignee: "minion:n1", body: JSON.stringify({ mission_id: "m-5", instruction: "go" }) },
      nonce: "n1",
    },
  );
  assert.equal(JSON.parse(created[0]!.body!).mission_name, "Mission Run 3");

  await continueBlocked(
    { tasks: tasks as never },
    {
      mission_id: "m-6",
      mission_name: "m-6",
      block: { kind: "cap", text: "cap", task_id: "t-old2", node: "n1", step: 2, steps: 3 },
      task: { task_id: "t-old2", title: "step", assignee: "minion:n1", body: JSON.stringify({ mission_id: "m-6", instruction: "go" }) },
      nonce: "n2",
    },
  );
  assert.equal("mission_name" in JSON.parse(created[1]!.body!), false);
});
