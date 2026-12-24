// A mission keeps the machine(s) the owner picked. The planner puts every step there, even when the objective
// never writes the machine's name (before this it only read names in the text, plan/turn.ts applyNamedMachine). Fakes at the edge only
// (fleet.status, the planner's reply, the mission store port).
import { test } from "node:test";
import assert from "node:assert/strict";
import { missionPlan, planningPrompt, type MissionRecord } from "./index.ts";
import { applyPinnedMachines, planMission } from "./turn.ts";

const GEV = "https://gev.test";
const status = (online: string[] = ["n-eff", "n-ryz", "n-win"]) => ({
  nodes: [
    { node_id: "n-eff", role: "minion", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web", "desktop"], pane_apps: [GEV] },
    { node_id: "n-ryz", role: "minion", name: "ryzen", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [GEV] },
    { node_id: "n-win", role: "minion", name: "winbox", state: "active", scopes: ["work"], capabilities: ["web", "desktop"], pane_apps: [GEV] },
  ].filter((n) => online.includes(n.node_id)),
});

function harness(machines: string[] | undefined, objective = "Find any aircraft leaving the airport and track it for 10 minutes", online?: string[]) {
  const recorded: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const said: string[] = [];
  const mission: MissionRecord & { machines?: string[] } = {
    mission_id: "m-1",
    objective,
    success_criteria: ["tracking started"],
    apps: [GEV],
    constraints: [],
    state: "draft",
    plan_revision: 0,
    ...(machines ? { machines } : {}),
  };
  const api = {
    get: () => ({ mission, tasks: [] }),
    transition: async () => ({}),
    record: async (kind: string, payload: Record<string, unknown>) => void recorded.push({ kind, payload }),
    say: async (_id: string, text: string) => void said.push(text),
  };
  const prompts: string[] = [];
  const deps = (reply: string) => ({
    missions: api as never,
    fleetStatus: async () => status(online),
    runTurn: async (a: { prompt: string }) => (prompts.push(a.prompt), { text: reply }),
  });
  return { recorded, said, prompts, deps };
}

const reply = (...assignees: string[]) =>
  JSON.stringify({ steps: assignees.map((a, i) => ({ instruction: `Step ${i + 1} on the app`, assignee: a, app_origin: GEV })) });

test("a mission pinned to effibit01 plans every step there, without the objective naming it", async () => {
  const h = harness(["effibit01"]);
  // the planner picks other machines and a capability: the pin wins on every step
  const out = await planMission(h.deps(reply("minion:n-ryz", "capability:web", "minion:n-eff")) as never, "m-1");
  assert.equal(out.state, "planned");
  const planned = h.recorded.find((r) => r.kind === "mission_planned")!;
  const steps = planned.payload.steps as Array<{ assignee: string }>;
  assert.deepEqual(steps.map((s) => s.assignee), ["minion:n-eff", "minion:n-eff", "minion:n-eff"]);
  assert.doesNotMatch("Find any aircraft leaving the airport and track it for 10 minutes", /effibit01/);
  assert.match(h.prompts[0] ?? "", /effibit01/, "the planner is told the owner picked this machine");
});

test("a pin may name the machine id as well as its name", async () => {
  const h = harness(["n-eff"]);
  const out = await planMission(h.deps(reply("minion:n-ryz")) as never, "m-1");
  assert.equal(out.state, "planned");
  assert.deepEqual((out as { steps: Array<{ assignee: string }> }).steps.map((s) => s.assignee), ["minion:n-eff"]);
});

test("two pinned machines: a step on either one stays, any other step moves to the first pinned one", async () => {
  const h = harness(["effibit01", "winbox"]);
  const out = await planMission(h.deps(reply("minion:n-win", "minion:n-ryz", "capability:web")) as never, "m-1");
  assert.equal(out.state, "planned");
  assert.deepEqual((out as { steps: Array<{ assignee: string }> }).steps.map((s) => s.assignee), ["minion:n-win", "minion:n-eff", "minion:n-eff"]);
});

test("a pinned machine that is not online stops the plan with one plain line, and asks the planner nothing", async () => {
  const h = harness(["effibit01"], undefined, ["n-ryz", "n-win"]);
  const out = await planMission(h.deps(reply("minion:n-ryz")) as never, "m-1");
  assert.equal(out.state, "draft");
  assert.equal(h.prompts.length, 0, "no planning turn is spent on a machine that is not there");
  const said = (out as { said: string }).said;
  assert.match(said, /^I could not plan this mission: /);
  assert.match(said, /effibit01/);
  assert.match(said, /not online/);
  assert.ok(!said.includes("\n") && !/minion|app_origin|capabilit/i.test(said), "R69: one plain line");
  assert.deepEqual(h.said, [said], "the same line is said in the mission chat");
  assert.ok(!h.recorded.some((r) => r.kind === "mission_planned"));
});

test("a pinned machine that cannot run a desktop app leaves a gap instead of moving the step elsewhere", async () => {
  const ctx = await missionPlan({ missions: { get: () => ({ mission: { mission_id: "m-1", objective: "x", success_criteria: [], apps: [GEV, { app_id: "notepad", source: "desktop", command: "notepad" }], constraints: [], state: "draft", plan_revision: 0, machines: ["ryzen"] }, tasks: [] }) } as never, fleetStatus: async () => status() }, { mission_id: "m-1" });
  const r = applyPinnedMachines(
    [{ step_no: 1, instruction: "type", assignee: "minion:n-win", app_origin: "notepad", app_id: "notepad", criterion_refs: [] }],
    ctx,
  );
  assert.equal(r.steps[0]!.assignee, "minion:n-win", "left where it was");
  assert.equal(r.gaps.length, 1);
  assert.match(r.gaps[0]!.need, /ryzen/);
});

test("a mission with no pinned machine plans as before (no pin line in the prompt, the planner's machines kept)", async () => {
  const h = harness(undefined);
  const out = await planMission(h.deps(reply("minion:n-ryz", "minion:n-win")) as never, "m-1");
  assert.equal(out.state, "planned");
  assert.deepEqual((out as { steps: Array<{ assignee: string }> }).steps.map((s) => s.assignee), ["minion:n-ryz", "minion:n-win"]);
  const ctx = await missionPlan({ missions: { get: () => ({ mission: { mission_id: "m-1", objective: "x", success_criteria: [], apps: [GEV], constraints: [], state: "draft", plan_revision: 0 }, tasks: [] }) } as never, fleetStatus: async () => status() }, { mission_id: "m-1" });
  assert.doesNotMatch(planningPrompt(ctx), /owner picked/i);
});

test("K10: a machine named in the text that is offline stops the plan with a plain offline message", async () => {
  const h = harness(undefined, "Run it on effibit01");
  const fleetWithOffline = async () => ({
    nodes: [
      { node_id: "n-eff", host: "effibit01", state: "active", scopes: ["work"] },
      ...status(["n-ryz", "n-win"]).nodes,
    ],
    health: [{ node_id: "n-eff", state: "offline" }],
  });
  const out = await planMission({ ...h.deps(reply("minion:n-ryz")), fleetStatus: fleetWithOffline } as never, "m-1");
  assert.equal(out.state, "draft");
  assert.equal(h.prompts.length, 0, "no planning turn is spent on an offline machine");
  const said = (out as { said: string }).said;
  assert.match(said, /^I could not plan this mission: /);
  assert.match(said, /effibit01/);
  assert.match(said, /offline/);
  assert.match(said, /nothing was planned onto another machine/);
  assert.doesNotMatch(said, /you picked/);
  assert.deepEqual(h.said, [said]);
  assert.ok(!h.recorded.some((r) => r.kind === "mission_planned"));
});

test("K10: a machine named in the text that is online still moves steps; unknown or substring names plan as today", async () => {
  const hOnline = harness(undefined, "Run it on effibit01");
  const outOnline = await planMission(hOnline.deps(reply("minion:n-ryz")) as never, "m-1");
  assert.equal(outOnline.state, "planned");
  assert.deepEqual((outOnline as { steps: Array<{ assignee: string }> }).steps.map((s) => s.assignee), ["minion:n-eff"]);

  for (const obj of ["Run it on effibit02", "Run it on xeffibit01x"]) {
    const h = harness(undefined, obj);
    const fleetWithOffline = async () => ({
      ...status(["n-eff", "n-ryz", "n-win"]),
      health: [{ node_id: "n-eff", state: "offline" }],
    });
    const out = await planMission({ ...h.deps(reply("minion:n-ryz")), fleetStatus: fleetWithOffline } as never, "m-1");
    assert.equal(out.state, "planned", obj);
    assert.deepEqual((out as { steps: Array<{ assignee: string }> }).steps.map((s) => s.assignee), ["minion:n-ryz"], obj);
  }
});
