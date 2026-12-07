// R172 (Ryzen v1.0.15 Changi run, 8 Dec): the planner wrote step 2's way_hint as the skill "Go to a place" (echoing the owner's "use Go to
// Singapore Changi Airport"), the app has no such skill, and the whole plan was refused. An unknown skill or command name drops the hint
// (the agent picks from the app's working skills at run time); real structure errors are still refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlanContext } from "./parse.ts";
import { parsePlanReply, planningPrompt } from "./turn.ts";

const origin = "http://127.0.0.1:42003";
const cmd = (tool: string, reads_only = true) => ({ tool, inputs: ["a"], reads_only });
// shaped like the Ryzen app's learned skills: a command 'Show in gods eye view', no 'Go to a place'
const skills = [
  { name: "Show in gods eye view", inputs: [], goal: "Shows a place", command: cmd("show_in_gods_eye_view", false) },
  { name: "Search and fly to a place", inputs: ["place"], goal: "The map flies to [place]" },
  { name: "Turn on live flight", inputs: [], goal: "Live Flights switch says ON" },
  { name: "Aircraft in area", inputs: [], goal: "Lists aircraft", command: cmd("aircraft_in_area") },
];
const ctx: PlanContext = {
  mission: { mission_id: "m", objective: "Track a plane leaving Changi", success_criteria: ["c"], scope: null, apps: [origin], time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 },
  allowed_apps: [origin],
  minions: [{ node_id: "n1", name: "ryzen", capabilities: [], pane_apps: [] }],
  app_abilities: [{ app: origin, node_id: "n1", skills, features: [] }],
};
const step = (n: number, extra: Record<string, unknown> = {}) => ({ assignee: "minion:n1", app_origin: origin, criterion_refs: [1], instruction: `do ${n}`, ...extra });
const reply = (steps: unknown[]) => parsePlanReply(JSON.stringify({ steps }), ctx);

test("R172: the exact Changi case: step 2 hints the skill 'Go to a place' the app never learned: plan accepted, step 2 has no hint", () => {
  const r = reply([
    step(1, { way_hint: { skill: "Search and fly to a place", inputs: { place: "Singapore Changi Airport" } } }),
    step(2, { instruction: "Go to Singapore Changi Airport", way_hint: { skill: "Go to a place", inputs: { place: "Singapore Changi Airport" } } }),
    step(3, { way_hint: { skill: "Turn on live flight", inputs: {} } }),
  ]);
  assert.ok(r.ok, r.ok ? "" : r.error);
  assert.equal(r.steps.length, 3);
  assert.equal(r.steps[1]!.way_hint, undefined);
  assert.equal(r.steps[1]!.instruction, "Go to Singapore Changi Airport");
  assert.deepEqual(r.steps[0]!.way_hint, { skill: "Search and fly to a place", inputs: { place: "Singapore Changi Airport" } });
  assert.deepEqual(r.steps[2]!.way_hint, { skill: "Turn on live flight", inputs: {} });
});

test("R172: an unknown command (every written form) and an unknown skill with odd inputs drop the hint, never refuse", () => {
  for (const hint of ["command:Nope", { command: "Nope", inputs: { a: "1" } }, { skill: "command:Nope", inputs: {} }, JSON.stringify({ skill: "Go to a place", inputs: { place: "x" } }), { skill: "Go to a place", inputs: { place: 3 } }]) {
    const r = reply([step(1, { way_hint: hint })]);
    assert.ok(r.ok, `${JSON.stringify(hint)}: ${r.ok ? "" : r.error}`);
    assert.equal(r.steps[0]!.way_hint, undefined, JSON.stringify(hint));
  }
});

test("R172: structure errors are still refused, and a known skill with bad inputs too", () => {
  assert.ok(!reply([step(1, { way_hint: "teleport" })]).ok);
  assert.ok(!reply([step(1, { way_hint: { skill: "Search and fly to a place", inputs: { place: 3 } } })]).ok);
  assert.ok(!reply([step(1, { app_origin: "http://elsewhere.test" })]).ok);
  assert.ok(!reply([]).ok);
});

test("R172: an owner change reaches the planner as plain words, not a skill name", () => {
  const p = planningPrompt({ ...ctx, owner_changes: ["Step 2: use Go to Singapore Changi Airport"] });
  assert.match(p, /Step 2: use Go to Singapore Changi Airport/);
  assert.match(p, /owner's words, not a skill name unless it matches a listed skill exactly/);
});
