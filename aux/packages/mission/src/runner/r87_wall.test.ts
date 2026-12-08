// R87 (v0.11.2): a mission task's turn time limit grows with its step count: about 10 minutes per step, never less than
// the agent's own limit, at most 60 minutes. A task with no steps list sends none (the agent keeps its default).
// Real mission runner on the real TaskRunner; a fake host, sender and agent at the edge.
import { test } from "node:test";
import assert from "node:assert/strict";
import { minion } from "@trellis/fleet";
import { createMissionRunner, missionStepCount, missionWallSeconds } from "./run.ts";
import type { MissionAgentPort, MissionTurnRequest } from "./types.ts";

type WithWall = MissionTurnRequest & { wall_s?: number };

async function runTask(body: Record<string, unknown>, extra: { agentWallS?: number } = {}): Promise<WithWall[]> {
  const turns: WithWall[] = [];
  const sender: minion.FleetSender = { send: async () => undefined };
  const agent: MissionAgentPort = {
    runTurn: async (req) => {
      turns.push(req as WithWall);
      return { stop_reason: "end", text: "done" };
    },
  };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    ...extra,
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const origin = "http://app.test:4173";
  await runner.assign({
    task_id: "t1",
    run_id: "run-t1",
    mission_id: "mis-1",
    app_id: "app-1",
    app: { app_id: "app-1", source: "web", origin, name: "Tracker" },
    body: JSON.stringify({ mission_id: "mis-1", app_origin: origin, instruction: "do the work", ...body }),
  } as never);
  await runner.idle();
  return turns;
}

const steps = (n: number) => Array.from({ length: n }, (_, i) => `step ${i + 1}`);

test("a 5-step task asks for 3000 s", async () => {
  const turns = await runTask({ steps: steps(5) });
  assert.equal(turns.length, 1);
  assert.equal(turns[0]!.wall_s, 3000);
});

test("a 9-step task asks for 3600 s (the 60 minute maximum)", async () => {
  const turns = await runTask({ steps: steps(9) });
  assert.equal(turns[0]!.wall_s, 3600);
});

test("a task with no steps list sends no wall_s", async () => {
  const turns = await runTask({});
  assert.equal(turns.length, 1);
  assert.equal("wall_s" in turns[0]!, false);
});

test("the owner's clean-up step (last, done by the machine) is not counted", async () => {
  const turns = await runTask({ steps: steps(5), cleanup_last: true });
  assert.equal(turns[0]!.wall_s, 2400);
});

test("a 1-step task is never given less than the agent's own limit", async () => {
  const turns = await runTask({ steps: steps(1) }, { agentWallS: 900 });
  assert.equal(turns[0]!.wall_s, 900);
});

test("missionWallSeconds: 10 minutes per step, floor = the agent's own limit, ceiling 3600", () => {
  assert.equal(missionWallSeconds(0), undefined);
  assert.equal(missionWallSeconds(1), 600);
  assert.equal(missionWallSeconds(2), 1200);
  assert.equal(missionWallSeconds(5), 3000);
  assert.equal(missionWallSeconds(6), 3600);
  assert.equal(missionWallSeconds(50), 3600);
  assert.equal(missionWallSeconds(2, 1500), 1500);
  assert.equal(missionWallSeconds(20, 7200), 7200);
  assert.equal(missionWallSeconds(Number.NaN), undefined);
});

test("missionStepCount counts the owner's steps without the clean-up step", () => {
  assert.equal(missionStepCount({}), 0);
  assert.equal(missionStepCount({ steps: ["a", "b", "c"] }), 3);
  assert.equal(missionStepCount({ steps: ["a", "b", "c"], cleanup_last: true }), 2);
  assert.equal(missionStepCount({ steps: [], cleanup_last: true }), 0);
});
