// R112a (Kheira v1.0.4, CHANGELOG R112): the planner works back from the objective's result into steps, each with
// a goal, a page-checkable done_when, a kind (once | watch, a watch with every_s and for_min) and a way_hint.
// The app here is a FAKE app card: nothing in the planner names a real app.
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  missionPlan,
  parsePlanReply,
  planMission,
  planningPrompt,
  type AppAbilities,
  type MissionRecord,
  type MissionsPort,
  type PlanContext,
} from "./index.ts";

const APP = "https://eye.example.test";
const OBJECTIVE = "Track any aircraft leaving Changi airport using the flight map for 10 mins";

const ABILITIES: AppAbilities[] = [
  {
    app: APP,
    node_id: "n1",
    skills: [
      { name: "Go to [place]", inputs: ["place"], goal: "The map's place readout shows [place]" },
      { name: "Live flights on", inputs: [], goal: "The Live Flights switch says ON and aircraft show" },
    ],
    features: ["Search a place", "Live Flights switch", "Pick an aircraft to see its details"],
  },
];

function fakeMissions(): MissionsPort & { recorded: Record<string, unknown>[] } {
  const m: MissionRecord = {
    mission_id: "m-1",
    objective: OBJECTIVE,
    success_criteria: ["a report of the aircraft's position every check"],
    apps: [APP],
    constraints: [],
    state: "draft",
    plan_revision: 0,
  };
  const self = {
    recorded: [] as Record<string, unknown>[],
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind === "mission_planned") self.recorded.push(p);
    },
  };
  return self;
}

const status = async () => ({
  nodes: [{ node_id: "n1", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [APP] }],
  health: [{ node_id: "n1", state: "online", info: {} }],
});

const changiReply = JSON.stringify({
  steps: [
    {
      instruction: "Go to Changi Airport on the map",
      goal: "The map is looking at Changi Airport",
      done_when: "The map's place readout shows Changi",
      kind: "once",
      way_hint: { skill: "Go to [place]", inputs: { place: "Changi Airport" } },
      assignee: "minion:n1",
      app_origin: APP,
      criterion_refs: [1],
    },
    {
      instruction: "Turn on Live Flights",
      goal: "Live aircraft show on the map",
      done_when: "The Live Flights switch says ON and aircraft show on the map",
      kind: "once",
      way_hint: { skill: "Live flights on", inputs: {} },
      assignee: "minion:n1",
      app_origin: APP,
      criterion_refs: [1],
    },
    {
      instruction: "Find one aircraft leaving Changi: moving away from the airport and climbing, and select it",
      goal: "One departing aircraft is selected",
      done_when: "One aircraft is selected and its details panel shows",
      kind: "once",
      way_hint: "agent",
      assignee: "minion:n1",
      app_origin: APP,
      criterion_refs: [1],
    },
    {
      instruction: "Follow the selected aircraft for 10 minutes, checking its position every 30 seconds",
      goal: "The aircraft is followed for the whole 10 minutes",
      done_when: "Its details panel still shows the same aircraft with a fresh position at each check",
      kind: "watch",
      every_s: 30,
      for_min: 10,
      way_hint: "direct",
      assignee: "minion:n1",
      app_origin: APP,
      criterion_refs: [1],
    },
    {
      instruction: "Report where the aircraft went and when the 10 minutes ended",
      goal: "The owner has the result",
      done_when: "A report with the aircraft and its last position is in the chat",
      kind: "once",
      way_hint: "agent",
      assignee: "minion:n1",
      app_origin: APP,
      criterion_refs: [1],
    },
  ],
});

async function ctxWithAbilities(): Promise<PlanContext> {
  return missionPlan({ missions: fakeMissions(), fleetStatus: status, appAbilities: async () => ABILITIES }, { mission_id: "m-1" });
}

test("the Changi objective plans into 5 ordered steps with goal, done_when, kind and way_hint", async () => {
  const missions = fakeMissions();
  const prompts: string[] = [];
  const out = await planMission(
    {
      missions,
      fleetStatus: status,
      appAbilities: async () => ABILITIES,
      runTurn: async (r) => {
        prompts.push(r.prompt);
        return { text: changiReply };
      },
    },
    "m-1",
  );
  assert.equal(out.state, "planned");
  // R140: step 3 "Find ... and select it" is two actions: the plan's self-check asks for ONE repair turn, then takes what comes back
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /not detailed enough: step 3 does 2 things \(find, select\): one action per step/);
  const steps = (out as { steps: Array<Record<string, unknown>> }).steps;
  assert.equal(steps.length, 5);
  assert.deepEqual(steps.map((s) => s.step_no), [1, 2, 3, 4, 5]);
  assert.match(String(steps[0]!.done_when), /place readout shows Changi/);
  assert.match(String(steps[1]!.done_when), /switch says ON/);
  assert.match(String(steps[2]!.done_when), /selected and its details/);
  assert.deepEqual(steps.map((s) => s.kind), ["once", "once", "once", "watch", "once"]);
  assert.equal(steps[3]!.every_s, 30);
  assert.equal(steps[3]!.for_min, 10);
  assert.equal(steps[0]!.every_s, undefined);
  assert.deepEqual(steps[0]!.way_hint, { skill: "Go to [place]", inputs: { place: "Changi Airport" } });
  assert.equal(steps[2]!.way_hint, "agent");
  assert.equal(steps[3]!.way_hint, "direct");
  for (const s of steps) {
    assert.equal(typeof s.goal, "string");
    assert.ok(String(s.goal).length > 0);
  }
  // The steps are what is recorded on the mission (the store keeps them as given).
  assert.equal((missions.recorded[0]!.steps as unknown[]).length, 5);
});

test("the planning prompt lists each app's skills (name, inputs, goal) and features and asks to work backwards", async () => {
  const p = planningPrompt(await ctxWithAbilities());
  assert.match(p, /Go to \[place\]/);
  assert.match(p, /inputs=\[place\]/);
  assert.match(p, /The map's place readout shows \[place\]/);
  assert.match(p, /Live Flights switch/);
  assert.match(p, /on machine n1/);
  assert.match(p, /backwards/i);
  assert.match(p, /done_when/);
  assert.match(p, /every_s/);
  assert.match(p, /for_min/);
  assert.match(p, /way_hint/);
  // The objective's place, target, duration and wanted result must reach the steps.
  assert.match(p, /place/i);
  assert.match(p, /duration/i);
  assert.match(p, /Changi airport/);
  assert.match(p, /Never name an app that is not listed/i);
});

test("without any app abilities the prompt still asks for the new fields and says no skills are known", async () => {
  const ctx = await missionPlan({ missions: fakeMissions(), fleetStatus: status }, { mission_id: "m-1" });
  const p = planningPrompt(ctx);
  assert.match(p, /no skills or features known/i);
  assert.match(p, /done_when/);
});

test("an old plan without the new fields still parses: kind once, done_when from the instruction", async () => {
  const ctx = await ctxWithAbilities();
  const r = parsePlanReply(
    JSON.stringify({ steps: [{ instruction: "Open the map", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] }] }),
    ctx,
  );
  assert.ok(r.ok);
  const s = (r as { steps: Array<Record<string, unknown>> }).steps[0]!;
  assert.equal(s.kind, "once");
  assert.equal(s.done_when, "Open the map");
  assert.equal(s.goal, "Open the map");
  assert.equal(s.way_hint, undefined);
  assert.equal(s.every_s, undefined);
  assert.equal(s.for_min, undefined);
});

test("a watch step defaults every_s to 30 and needs for_min", async () => {
  const ctx = await ctxWithAbilities();
  const base = { instruction: "Follow it", assignee: "minion:n1", app_origin: APP, kind: "watch" };
  const ok = parsePlanReply(JSON.stringify({ steps: [{ ...base, for_min: 5 }] }), ctx);
  assert.ok(ok.ok);
  assert.equal((ok as { steps: Array<{ every_s?: number }> }).steps[0]!.every_s, 30);
  const bad = parsePlanReply(JSON.stringify({ steps: [{ ...base }] }), ctx);
  assert.equal(bad.ok, false);
  assert.match((bad as { error: string }).error, /step 1: a watch step needs for_min/);
});

test("bad new fields are refused with the step number", async () => {
  const ctx = await ctxWithAbilities();
  const one = (extra: Record<string, unknown>) =>
    parsePlanReply(JSON.stringify({ steps: [{ instruction: "x", assignee: "minion:n1", app_origin: APP, ...extra }] }), ctx);
  const err = (r: ReturnType<typeof one>) => (r.ok ? "" : r.error);
  assert.match(err(one({ kind: "forever" })), /step 1: kind must be once or watch/);
  assert.match(err(one({ kind: "watch", for_min: 0 })), /step 1: for_min must be a positive number/);
  assert.match(err(one({ kind: "watch", for_min: 5, every_s: -3 })), /step 1: every_s must be a positive whole number/);
  assert.match(err(one({ done_when: 5 })), /step 1: done_when must be text/);
  assert.match(err(one({ goal: "  " })), /step 1: goal must be text/);
  assert.match(err(one({ way_hint: "teleport" })), /step 1: way_hint must be direct, agent or a skill/);
  assert.match(err(one({ way_hint: { skill: "Not a skill", inputs: {} } })), /step 1: way_hint skill "Not a skill" is not a working skill of this app/);
  assert.match(err(one({ way_hint: { skill: "Go to [place]", inputs: { place: 3 } } })), /step 1: way_hint inputs must be text values/);
  // every_s and for_min on a once step are accepted and dropped, not an error.
  const dropped = one({ every_s: 10, for_min: 2 });
  assert.ok(dropped.ok);
  assert.equal((dropped as { steps: Array<{ every_s?: number }> }).steps[0]!.every_s, undefined);
});

test("a skill way_hint is accepted without a skills list for the app (nothing to check against)", async () => {
  const ctx = await missionPlan({ missions: fakeMissions(), fleetStatus: status }, { mission_id: "m-1" });
  const r = parsePlanReply(
    JSON.stringify({ steps: [{ instruction: "x", assignee: "minion:n1", app_origin: APP, way_hint: { skill: "Anything", inputs: {} } }] }),
    ctx,
  );
  assert.ok(r.ok);
});

test("a failing appAbilities lookup does not stop planning", async () => {
  const ctx = await missionPlan(
    {
      missions: fakeMissions(),
      fleetStatus: status,
      appAbilities: async () => {
        throw new Error("skills store down");
      },
    },
    { mission_id: "m-1" },
  );
  assert.deepEqual(ctx.app_abilities, []);
});
