// REVIEW t_99bb8177 (v1013-e, ChiefEngineer, clean context): WHEN the runner asks the port to uncover. The brief's claim: "once per task and pane,
// a dialog an earlier step opened is never closed". These cases put page work (a skill replay) before the first agent page step of the task;
// the SAFE behaviour is that the cover check does not run after the task's own work already touched the page. Same rig as r154_uncover.test.ts.
import assert from "node:assert/strict";
import { test } from "node:test";
import { minion } from "@trellis/fleet";

import { APP, APP_NAME, LIVE, LIVE_PAGE_69, LIVE_PAGE_76 } from "../learn/r158_changi.test-util.ts";
import { createMissionRunner } from "./run.ts";
import type { StepPort } from "./steps.ts";
import type { MissionAgentPort, MissionTurnOutcome } from "./types.ts";

function rig(o: { agent: () => Promise<MissionTurnOutcome>; steps: StepPort }) {
  const sender: minion.FleetSender = { send: async () => undefined };
  const agent: MissionAgentPort = { runTurn: async () => o.agent() };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] },
    agent,
    allowOrigin: () => true,
    storeBlob: async () => "sha256:x",
    sender,
    steps: o.steps,
    pauseWaitMs: 30,
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(sender),
    agents: mr.agents({ listAgents: async () => [{ agent: "m1" }], runTurn: async () => ({ stop_reason: "end", text: "plain" }), cancelTurn: async () => undefined }),
    defaultAgent: "m1",
    storeResult: mr.storeResult(async () => "sha256:plain"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  const assign = (steps_meta: unknown[]) =>
    runner.assign({ task_id: "t1", run_id: "run-t1", mission_id: "mis-1", app_id: "app-1", app: { app_id: "app-1", source: "web", origin: APP, name: APP_NAME }, body: JSON.stringify({ mission_id: "mis-1", app_origin: APP, instruction: "do the steps", steps: steps_meta.map((s) => (s as { instruction: string }).instruction), steps_meta }) } as never);
  return { runner, assign };
}

const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";
const PAGE = ['page "God\'s Eye View"', 'heading "Data layers"', ...LIVE_PAGE_69];
const LEARNED = [{ want: LIVE.done_when, shows: LIVE_PAGE_76 }];
const step = (extra: Record<string, unknown> = {}) => ({ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, kind: "once", way_hint: "agent", done_shows: LEARNED, ...extra });

test("REVIEW uncover-when-a: step 1 ran a skill on the page (it may have opened a dialog step 2 works in): step 2's agent turn is not preceded by a cover check", async () => {
  const order: string[] = [];
  const r = rig({
    agent: async () => (order.push("agent"), { stop_reason: "end", text: SAID }),
    steps: {
      look: async () => [...PAGE],
      runSkill: async () => (order.push("skill"), { status: "done", message: "opened the compose dialog" }),
      uncover: async () => (order.push("uncover"), { cleared: [] }),
    },
  });
  await r.assign([step({ way_hint: { skill: "Open compose", inputs: {} } }), step()]);
  await r.runner.idle();
  assert.equal(order[0], "skill", order.join(","));
  assert.ok(order.includes("agent"), order.join(","));
  assert.ok(!order.includes("uncover"), `cover check ran after the task's own skill worked the page: ${order.join(",")}`);
});

test("REVIEW uncover-when-b: the step's own skill ran and fell short: the agent takes over the same step without a cover check first", async () => {
  const order: string[] = [];
  const r = rig({
    agent: async () => (order.push("agent"), { stop_reason: "end", text: SAID }),
    steps: {
      look: async () => [...PAGE],
      runSkill: async () => (order.push("skill"), { status: "needs_agent", message: "the Name field was not found" }),
      uncover: async () => (order.push("uncover"), { cleared: [] }),
    },
  });
  await r.assign([step({ way_hint: { skill: "Rename file", inputs: {} } })]);
  await r.runner.idle();
  assert.deepEqual(order.slice(0, 1), ["skill"], order.join(","));
  assert.ok(!order.includes("uncover"), `cover check ran right after this step's skill opened the page state: ${order.join(",")}`);
});
