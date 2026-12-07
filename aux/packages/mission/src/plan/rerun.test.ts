// R122 (Kheira v1.0.6; CHANGELOG R122): an ended mission set up again is planned again, preferring the skills the last run saved
// (R112 order: skill, the app's direct way, agent on the page), and its rerun starts NEW tasks (its own run), never the first run's.
// The app and the skills here are FAKE: nothing in the planner names a real app.
import assert from "node:assert/strict";
import { test } from "node:test";

import { missionStart, planMission, type AppAbilities, type MissionRecord, type MissionsPort, type TasksPort } from "./index.ts";

const APP = "https://eye.example.test";

function fakeMissions(): MissionsPort & { m: MissionRecord; rows: Array<Record<string, unknown>> } {
  const m: MissionRecord = { mission_id: "m-1", text: "t", objective: "Open the harbour map and show ships", success_criteria: ["ships show"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 } as MissionRecord;
  const self = {
    m,
    rows: [] as Array<Record<string, unknown>>,
    get: () => ({ mission: { ...m }, tasks: self.rows.map((r) => ({ ...r })) }),
    async transition(p: { to: string }) {
      m.state = p.to as MissionRecord["state"];
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind !== "mission_planned") return;
      m.plan_revision = p.revision as number;
      self.rows = (p.steps as Record<string, unknown>[]).map((s) => ({ ...s, task_id: (s.task_id as string) ?? null, app_id: (s.app_id as string) ?? null, app_origin: (s.app_origin as string) ?? null, criterion_refs: (s.criterion_refs as number[]) ?? [] }));
    },
  };
  return self as never;
}

function fakeTasks(): TasksPort & { created: Array<Record<string, unknown>> } {
  const byKey = new Map<string, string>();
  const self = {
    created: [] as Array<Record<string, unknown>>,
    async create(p: Parameters<TasksPort["create"]>[0]) {
      const had = byKey.get(p.idempotency_key);
      if (had) return { task: { task_id: had }, created: false };
      const id = `t-${byKey.size + 1}`;
      byKey.set(p.idempotency_key, id);
      self.created.push({ ...p, task_id: id });
      return { task: { task_id: id }, created: true };
    },
  };
  return self as never;
}

const status = async () => ({
  nodes: [{ node_id: "n1", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [APP] }],
  health: [{ node_id: "n1", state: "online", info: {} }],
});

const stepOf = (way: unknown) => ({ instruction: "Show the ships layer", goal: "Ships show on the map", done_when: "The Ships switch says ON", kind: "once", way_hint: way, assignee: "minion:n1", app_origin: APP, criterion_refs: [1] });

test("the rerun is planned again with the skills the first run saved, and starts new tasks", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  const saved: AppAbilities[] = []; // what the machine's learning service holds (empty before the first run)
  const prompts: string[] = [];
  let reply = JSON.stringify({ steps: [stepOf("agent")] });
  let run = 1;
  const deps = {
    missions,
    fleetStatus: status,
    tasks,
    runOf: () => run,
    appAbilities: async () => saved,
    runTurn: async (r: { prompt: string }) => {
      prompts.push(r.prompt);
      return { text: reply };
    },
  };

  // run 1: no skills yet, so the agent works the step out live
  assert.equal((await planMission(deps as never, "m-1")).state, "planned");
  assert.doesNotMatch(prompts[0]!, /skill "Show ships"/);
  const first = await missionStart(deps as never, { mission_id: "m-1" });
  assert.deepEqual(first.steps.map((s) => s.task_id), ["t-1"]);
  assert.equal(tasks.created[0]!.idempotency_key, "m-1/1");

  // the run ended, the step became a skill, the mission is set up again (R122)
  saved.push({ app: APP, node_id: "n1", skills: [{ name: "Show ships", inputs: [], goal: "The Ships switch says ON" }], features: [] });
  missions.m.state = "draft";
  run = 2;
  reply = JSON.stringify({ steps: [stepOf({ skill: "Show ships", inputs: {} })] });
  const again = await planMission(deps as never, "m-1");
  assert.equal(again.state, "planned");
  assert.match(prompts[1]!, /skill "Show ships" \[learned skill\]/);
  assert.match(prompts[1]!, /ran before and is being run again. The working skills listed above were learned from the last run/); // R161: guidance, not "prefer one for every step"
  assert.doesNotMatch(prompts[0]!, /ran before/);
  assert.equal(missions.m.plan_revision, 3, "run 1 planned (1) and started (2); the rerun plans again (3)");
  assert.deepEqual(missions.rows[0]!.way_hint, { skill: "Show ships", inputs: {} });

  const second = await missionStart(deps as never, { mission_id: "m-1" });
  assert.deepEqual(second.steps.map((s) => s.task_id), ["t-2"], "a new task, not the first run's");
  assert.ok(second.steps.every((s) => s.created));
  assert.equal(tasks.created[1]!.idempotency_key, "m-1/r2/1");
  // a second start of the same run is still idempotent
  const retry = await missionStart(deps as never, { mission_id: "m-1" });
  assert.deepEqual(retry.steps.map((s) => s.task_id), ["t-2"]);
  assert.equal(tasks.created.length, 2);
});
