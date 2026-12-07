// R112b review fix (in R112d): the planner's app card is fed. The overlord asks each online machine for its learned skills of the mission's
// apps (name, inputs, goal, test status), keeps the working ones, and hands them to the planning prompt; a plan for an app with a working
// "Go to [place]" skill then gets a way_hint naming it with its input. Fakes at the edge only (fleet.status, the ask).
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AskSkills } from "./abilities.ts";
import { missionPlan, parsePlanReply, planningPrompt, type MissionRecord } from "./index.ts";

const APP = "http://maps.test:8080";
const status = {
  nodes: [
    { node_id: "n1", role: "minion", state: "active", capabilities: ["pane"], pane_apps: [APP] },
    { node_id: "n2", role: "minion", state: "active", capabilities: ["pane"], pane_apps: [] },
  ],
};
const mission: MissionRecord = {
  mission_id: "m-1",
  objective: "track any aircraft leaving Changi airport for 10 mins",
  success_criteria: ["one aircraft followed for 10 minutes"],
  apps: [APP],
  constraints: [],
  state: "draft",
  plan_revision: 0,
};
const missions = {
  get: () => ({ mission, tasks: [] }),
  transition: async () => ({}),
  record: async () => ({}),
};

const goTo = { name: "Go to [place]", inputs: ["place"], goal: "Show a place on the map", status: "working" as const };

test("the planner's app card carries the machine's working skills with their inputs and goals", async () => {
  const ask: AskSkills = async (node) => (node === "n1" ? { skills: [goTo, { name: "Old way", inputs: [], goal: "x", status: "not_working" }, { name: "Show cloud layer", inputs: [], goal: "Clouds on", status: "untested" }], features: ["Live Flights"] } : { skills: [] });
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status, appAbilities: collectAppAbilities(ask) }, { mission_id: "m-1" });
  assert.equal(ctx.app_abilities!.length, 1, "a machine with nothing known adds no card");
  const card = ctx.app_abilities![0]!;
  assert.equal(card.app, APP);
  assert.equal(card.node_id, "n1");
  assert.deepEqual(card.skills, [{ name: "Go to [place]", inputs: ["place"], goal: "Show a place on the map" }], "only the working skill, without its status");
  assert.deepEqual(card.features, ["Live Flights"]);
  const prompt = planningPrompt(ctx);
  assert.match(prompt, /skill "Go to \[place\]" \[learned skill\] inputs=\[place\]/);
  assert.doesNotMatch(prompt, /Show cloud layer/);
  assert.doesNotMatch(prompt, /Old way/);
});

test("a plan for that app gets way_hint naming the skill with its input", async () => {
  const ctx = await missionPlan({ missions: missions as never, fleetStatus: async () => status, appAbilities: collectAppAbilities(async (n) => (n === "n1" ? { skills: [goTo] } : { skills: [] })) }, { mission_id: "m-1" });
  const hinted = parsePlanReply(
    JSON.stringify({ steps: [{ instruction: "Go to Changi Airport", assignee: "minion:n1", app_origin: APP, done_when: "the map's place readout shows Changi", way_hint: { skill: "Go to [place]", inputs: { place: "Changi" } } }] }),
    ctx,
  );
  assert.ok(hinted.ok);
  assert.deepEqual((hinted as { steps: Array<{ way_hint?: unknown }> }).steps[0]!.way_hint, { skill: "Go to [place]", inputs: { place: "Changi" } });
  const invented = parsePlanReply(
    JSON.stringify({ steps: [{ instruction: "x", assignee: "minion:n1", app_origin: APP, way_hint: { skill: "Fly to [city]", inputs: { city: "Paris" } } }] }),
    ctx,
  );
  assert.ok(invented.ok, "R172: a skill the machine does not have drops the hint, the plan is kept");
  assert.equal((invented as { steps: Array<{ way_hint?: unknown }> }).steps[0]!.way_hint, undefined);
});

test("a machine that does not answer, or answers too slowly, is left out; planning goes on", async () => {
  const ask: AskSkills = async (node) => {
    if (node === "n1") throw new Error("offline");
    return new Promise(() => undefined); // never answers
  };
  const got = await collectAppAbilities(ask, { timeoutMs: 20 })({ apps: [APP], minions: [{ node_id: "n1", capabilities: [], pane_apps: [] }, { node_id: "n2", capabilities: [], pane_apps: [] }] });
  assert.deepEqual(got, []);
});

test("an app on no machine's list is still asked about on every online machine", async () => {
  const asked: string[] = [];
  const got = await collectAppAbilities(async (n, a) => (asked.push(`${n}@${a}`), n === "n2" ? { skills: [goTo] } : { skills: [] }))({
    apps: [{ app_id: "maps", source: "web", origin: APP }],
    minions: [{ node_id: "n1", capabilities: [], pane_apps: [] }, { node_id: "n2", capabilities: [], pane_apps: [] }],
  });
  assert.deepEqual(asked.sort(), [`n1@${APP}`, `n2@${APP}`]);
  assert.equal(got.length, 1);
  assert.equal(got[0]!.node_id, "n2");
});

test("a machine that gives no answer for any app is reported once (plain note); one that answered at least once is not", async () => {
  const silent: string[] = [];
  const two = [{ app_id: "a", source: "web" as const, origin: APP }, { app_id: "b", source: "web" as const, origin: "http://other.test" }];
  const minions = [{ node_id: "n1", name: "Laptop", capabilities: [], pane_apps: [] }, { node_id: "n2", capabilities: [], pane_apps: [] }, { node_id: "n3", capabilities: [], pane_apps: [] }];
  await collectAppAbilities(
    async (n, a) => {
      if (n === "n1") throw new Error("n1 did not answer in time");
      if (n === "n3" && a === APP) throw new Error("no luck"); // one app failed, the other answered: not silent
      return { skills: [] };
    },
    { onSilent: (m) => silent.push(`${m.node_id}:${m.name ?? ""}:${m.reason}`) },
  )({ apps: two, minions });
  assert.deepEqual(silent, ["n1:Laptop:n1 did not answer in time"]);
});

test("one machine and app is asked once in a planning run", async () => {
  let n = 0;
  await collectAppAbilities(async () => (n++, { skills: [] }))({ apps: [APP, { app_id: "x", source: "web", origin: APP }], minions: [{ node_id: "n1", capabilities: [], pane_apps: [] }] });
  assert.equal(n, 1);
});
