// REVIEW REPRO (card t_5778eaf0, ChiefEngineer, commit 4f8bfd09) turned into the fix's tests: probes of the v1.0.12 inputMisfit check
// (plan/turn.ts). The reviewer's "FINDING" tests asserted the problem; here each asserts the fixed behaviour (they failed before the fix).
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planMission, planQuality } from "./turn.ts";
import { commandArgs } from "./command_step.ts";

const APP = "http://127.0.0.1:42003";
const CARD: AbilitySkill[] = [
  { name: "Aircraft in area", inputs: ["area"], goal: "Lists the aircraft inside an area (command)", status: "working", examples: { area: '{"lat":1.3644,"lon":103.9915,"radius_km":30}' }, command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon"] } },
  // a command whose text input had a digits-only example, and one whose number input did
  { name: "Find a postcode area", inputs: ["postcode"], goal: "Lists the aircraft over a postcode (command)", status: "working", examples: { postcode: "018956" }, command: { tool: "over_postcode", inputs: ["postcode"], reads_only: true, answers: ["id"] } },
  { name: "Recent aircraft", inputs: ["limit"], goal: "Lists the latest aircraft seen (command)", status: "working", examples: { limit: "5" }, command: { tool: "recent_aircraft", inputs: ["limit"], reads_only: true, answers: ["id"], numbers: ["limit"] } },
  // learned by WATCHING (no command, no tool schema): the owner typed a flight number "321" into the search box
  { name: "Search a flight", inputs: ["flight"], goal: "The map shows the flight searched for", status: "working", way: "clicks", examples: { flight: "321" } },
  { name: "Find a postcode", inputs: ["postcode"], goal: "The map shows the postcode searched for", status: "working", way: "clicks", examples: { postcode: "018956" } },
];
function missions(): MissionsPort & { said: string[] } {
  const m: MissionRecord = { mission_id: "m-1", objective: "Identify any aircraft leaving Singapore Changi Airport and track it", success_criteria: ["an aircraft leaving Changi is found"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  const self = { said: [] as string[], get: () => ({ mission: { ...m }, tasks: [] }), async transition(p: { to: string }) { m.state = p.to; }, async record() {}, async say(_id: string, t: string) { self.said.push(t); } };
  return self as never;
}
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "m", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m = missions()) => ({ missions: m, fleetStatus: status, appAbilities: collectAppAbilities(async () => ({ skills: CARD })), log: () => {} });
const ctxOf = (): Promise<PlanContext> => missionPlan(deps(), { mission_id: "m-1" });
const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
const step = (skill: string, inputs: Record<string, unknown>) => ({ ...on, instruction: "List the aircraft leaving Changi", goal: "one departing aircraft is chosen", done_when: "the answer names the chosen aircraft's callsign", way_hint: { skill, inputs } });
const reply = (...steps: unknown[]) => JSON.stringify({ steps });
const AREA = { lat: 1.3644, lon: 103.9915, radius_km: 30 };

test("MAJOR 1: area given as a raw JSON object is kept as JSON text, reaches the runner as the object, and is not reported empty", async () => {
  const ctx = await ctxOf();
  const p = parsePlanReply(reply(step("command:Aircraft in area", { area: AREA })), ctx);
  assert.ok(p.ok, p.ok ? "" : p.error);
  const kept = (p.steps[0]!.way_hint as { inputs: Record<string, string> }).inputs;
  assert.equal(kept["area"], JSON.stringify(AREA));
  assert.equal(planQuality(p.steps, ctx), undefined);
  const out = commandArgs({ area: { lat: 1.3, lon: 103.9, radius_km: 30 } }, kept, new Map());
  assert.deepEqual(out.args["area"], AREA, "the runner sends the object the planner gave, not the learned area");
  // a skill without a command takes a raw object too (it was refused as 'inputs must be text values')
  const w = parsePlanReply(reply({ ...step("Search a flight", { flight: { number: "SQ321" } }), instruction: "Search the flight SQ321" }), ctx);
  assert.ok(w.ok, w.ok ? "" : w.error);
  assert.equal((w.steps[0]!.way_hint as { inputs: Record<string, string> }).inputs["flight"], '{"number":"SQ321"}');
  // a list or null is still not a text value
  assert.equal(parsePlanReply(reply({ ...step("Search a flight", { flight: [1, 2] }), instruction: "Search the flight SQ321" }), ctx).ok, false);
});

test("MAJOR 1b: a planner that answers with a raw-object area gets a plan with no 'empty' repair", async () => {
  const m = missions();
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m), runTurn: async (r: { prompt: string }) => (prompts.push(r.prompt), { text: reply(step("command:Aircraft in area", { area: AREA })) }) } as never, "m-1");
  assert.equal(out.state, "planned");
  assert.ok(!prompts.some((t) => /empty \(area\)/.test(t)));
});

test("MINOR 3: an escaped-quote area that the plan check accepts reaches the runner as an object", async () => {
  const ctx = await ctxOf();
  const escaped = JSON.stringify(AREA).replace(/"/g, '\\"');
  const p = parsePlanReply(reply(step("command:Aircraft in area", { area: escaped })), ctx);
  assert.ok(p.ok, "plan check accepts the escaped form");
  const inputs = (p.steps[0]!.way_hint as { inputs: Record<string, string> }).inputs;
  const out = commandArgs({ area: { lat: 1.3, lon: 103.9, radius_km: 30 } }, inputs, new Map());
  assert.deepEqual(out.args["area"], AREA, "what the check accepts is what the runner parses");
  // the plain JSON form is parsed too, and a learned text argument stays text
  assert.deepEqual(commandArgs({ area: { lat: 1 } }, { area: JSON.stringify(AREA) }, new Map()).args["area"], AREA);
  assert.equal(commandArgs({ area: "x" }, { area: escaped }, new Map()).args["area"], escaped);
});

test("MAJOR 2: a skill learned by watching (no command) never refuses text because its typed example looked like a number", async () => {
  const ctx = await ctxOf();
  const r1 = parsePlanReply(reply({ ...step("Search a flight", { flight: "SQ321" }), instruction: "Search the flight SQ321" }), ctx);
  const r2 = parsePlanReply(reply({ ...step("Find a postcode", { postcode: "S018956" }), instruction: "Find the postcode S018956" }), ctx);
  assert.ok(r1.ok, r1.ok ? "" : r1.error);
  assert.ok(r2.ok, r2.ok ? "" : r2.error);
});

test("MAJOR 2b: a command's number input is still checked (R161: the hint is dropped when it fails); a digits-only text example with a leading zero is not a number", async () => {
  const ctx = await ctxOf();
  const run = (skill: string, inputs: Record<string, string>) => parsePlanReply(reply(step(skill, inputs)), ctx);
  // R161: a misfit input drops the hint instead of refusing the plan
  const many = run("command:Recent aircraft", { limit: "many" });
  assert.ok(many.ok && many.steps[0]!.way_hint === undefined);
  assert.ok(run("command:Recent aircraft", { limit: "10" }).ok);
  assert.ok(run("command:Find a postcode area", { postcode: "S018956" }).ok);
});

test("OK: no false refusal for dotted keys, place+lat+lon, @field, blanks, {place}, {{area}}, {}, JSON text, JSON-string way_hint", async () => {
  const ctx = await ctxOf();
  const cases: Array<Record<string, unknown>> = [
    { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" },
    { place: "Changi", lat: "1.3644", lon: "103.9915", radius_km: "30" },
    { area: "@area" }, { area: "" }, { area: "<from step 1>" }, { area: "{place}" }, { area: "{{area}}" }, { area: "{}" },
    { area: JSON.stringify(AREA) }, { area: ` ${JSON.stringify(AREA)} ` },
  ];
  for (const c of cases) {
    const p = parsePlanReply(reply(step("command:Aircraft in area", c)), ctx);
    assert.ok(p.ok, `${JSON.stringify(c)}: ${p.ok ? "" : p.error}`);
  }
  const s = parsePlanReply(JSON.stringify({ steps: [{ ...step("x", {}), way_hint: JSON.stringify({ skill: "command:Aircraft in area", inputs: { area: JSON.stringify(AREA) } }) }] }), ctx);
  assert.ok(s.ok, s.ok ? "" : s.error);
  // a JS-style object (unquoted keys): the runner cannot parse it, so (R161) the hint is dropped and the agent works the step out
  const js = parsePlanReply(reply(step("command:Aircraft in area", { area: "{lat: 1.36, lon: 103.99}" })), ctx);
  assert.ok(js.ok && js.steps[0]!.way_hint === undefined);
  assert.equal(typeof commandArgs({ area: { lat: 1 } }, { area: "{lat: 1.36, lon: 103.99}" }, new Map()).args["area"], "string");
});
