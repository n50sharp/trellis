// R161 (Cheng 7 Dec: "The planning outputs are too restrictive ... I only want the planning to give a more general guideline so that agent can
// work it out.") changed this file on purpose: inputs that do not fit the skill, or are missing, no longer refuse or send back the plan. The
// plan is read as a guideline: the misfit way_hint is dropped (the agent works the step out), nothing is refused, no repair turn is spent.
// v1.0.12 (Changi demo): a step's way_hint inputs must fit what the chosen skill declares. The planner once gave area "Changi" (a plain
// name) to "Aircraft in area", whose tool wants area as {lat, lon, radius_km}: the app refused it at run time and the step failed. The check
// is in the plan's own refusal (parseStepExtras), so the repair turn sends it back to the planner. The skill card is a FAKE map app's;
// the parser, planner loop and failure words are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, plainPlanFailure, planMission, planningPrompt, planQuality, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft leaving Singapore Changi Airport and track it for 10 mins in the God Eye View app that is attached.";

const CARD: AbilitySkill[] = [
  { name: "Turn on live flight", inputs: [], goal: "The Live Flights layer switch says ON and aircraft show on the map", status: "working", way: "clicks" },
  // the tool's area is an object: the card says so by its dotted inputs (and its example is the JSON the skill was made with)
  { name: "Aircraft in area", inputs: ["area"], goal: "Lists the aircraft inside an area (command)", status: "working", examples: { area: '{"lat":1.3644,"lon":103.9915,"radius_km":30}' }, command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon"] } },
  // a number input, and a text input whose example only looks like a number
  { name: "Recent aircraft", inputs: ["limit", "callsign"], goal: "Lists the latest aircraft seen (command)", status: "working", examples: { limit: "5", callsign: "7" }, command: { tool: "recent_aircraft", inputs: ["limit", "callsign"], reads_only: true, answers: ["id"], numbers: ["limit"] } },
  // a command whose learned argument was the TEXT "321" (a flight number): its example is digits only, the argument is not a number
  { name: "Flight by number", inputs: ["flight"], goal: "Shows one flight (command)", status: "working", examples: { flight: "321" }, command: { tool: "flight_by_number", inputs: ["flight"], reads_only: true, answers: ["id"] } },
];

function missions(): MissionsPort & { planned: Array<Record<string, unknown>>; said: string[] } {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked for 10 minutes"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  const self = {
    planned: [] as Array<Record<string, unknown>>,
    said: [] as string[],
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind === "mission_planned") self.planned.push(p);
    },
    async say(_id: string, text: string) {
      self.said.push(text);
    },
  };
  return self;
}
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m = missions()) => ({ missions: m, fleetStatus: status, appAbilities: collectAppAbilities(async () => ({ skills: CARD })), log: () => {} });
const ctxOf = (): Promise<PlanContext> => missionPlan(deps(), { mission_id: "m-1" });

const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
const stepWith = (skill: string, inputs: Record<string, unknown>, asString = false) => ({
  ...on,
  instruction: "Find one aircraft leaving Changi: airborne, climbing, lowest",
  goal: "one departing aircraft is chosen",
  done_when: "the answer names the chosen aircraft's callsign",
  way_hint: asString ? JSON.stringify({ skill, inputs }) : { skill, inputs },
});
const reply = (...steps: Array<Record<string, unknown>>) => JSON.stringify({ steps });
const AREA = '{"lat":1.3644,"lon":103.9915,"radius_km":30}';

test("a plain name for an object input drops the hint instead of refusing the plan (R161)", async () => {
  const ctx = await ctxOf();
  const filler = { ...on, instruction: "Turn on the Live Flights layer", goal: "aircraft show", done_when: "the switch says ON", way_hint: { skill: "Turn on live flight", inputs: {} } };
  const two = parsePlanReply(reply(filler, filler, stepWith("command:Aircraft in area", { area: "Changi" })), ctx);
  assert.ok(two.ok);
  assert.equal(two.steps.length, 3);
  assert.equal(two.steps[2]!.way_hint, undefined, "the agent decides how");
  assert.deepEqual(two.steps[0]!.way_hint, { skill: "Turn on live flight", inputs: {} }, "a fitting hint is kept");
  // the same for a skill written without the command: prefix, as a JSON string, and text that is no object
  for (const r of [reply(stepWith("Aircraft in area", { area: "Changi" })), reply(stepWith("command:Aircraft in area", { area: "Changi" }, true)), reply(stepWith("command:Aircraft in area", { area: "[1.36, 103.99]" })), reply(stepWith("command:Aircraft in area", { area: '{"lat": ' }))]) {
    const p = parsePlanReply(r, ctx);
    assert.ok(p.ok);
    assert.equal(p.steps[0]!.way_hint, undefined);
  }
});

test("the owner reads the refusal as one plain line", () => {
  const line = plainPlanFailure('plan_invalid: step 3 gives area "Changi" but the skill "Aircraft in area" needs area as {lat, lon, radius_km}');
  assert.equal(line, 'I could not plan this mission: step 3 gives area "Changi" but the skill "Aircraft in area" needs area as {lat, lon, radius_km}.');
});

test("a JSON object, a JSON string of an object, dotted keys and place + lat + lon are still accepted", async () => {
  const ctx = await ctxOf();
  const ok = (inputs: Record<string, unknown>, asString = false) => {
    const p = parsePlanReply(reply(stepWith("command:Aircraft in area", inputs, asString)), ctx);
    assert.ok(p.ok, p.ok ? "" : `${JSON.stringify(inputs)}: ${p.error}`);
    return (p.steps[0]!.way_hint as { inputs: Record<string, string> }).inputs;
  };
  // the object written as JSON text; also inside a way_hint that is itself a JSON string; also escaped twice
  assert.equal(ok({ area: AREA }).area, AREA);
  // ... and the missing-inputs check does not take that object for a blank ("{place}" is one)
  const whole = parsePlanReply(reply(stepWith("command:Aircraft in area", { area: AREA })), ctx);
  assert.ok(whole.ok);
  assert.equal(planQuality(whole.steps, ctx), undefined);
  const blank = parsePlanReply(reply(stepWith("command:Aircraft in area", { area: "{place}" })), ctx);
  assert.ok(blank.ok);
  assert.equal(planQuality(blank.steps, ctx), undefined, "R161: a blank is no reason to send the plan back");
  assert.equal(ok({ area: AREA }, true).area, AREA);
  assert.ok(ok({ area: AREA.replace(/"/g, '\\"') }).area);
  // dotted keys, with the place's name as one of them
  assert.deepEqual(Object.keys(ok({ "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" })), ["area.lat", "area.lon", "area.radius_km"]);
  ok({ "area.place": "Changi", "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" });
  // the place written bare with its numbers
  ok({ place: "Changi", lat: "1.3644", lon: "103.9915", radius_km: "30" });
  // a blank the planner left stays the missing-inputs check's business, not this one
  ok({ area: "<from step 1>" });
});

test("a number input given text drops the hint; numbers, @fields and text inputs that look like numbers keep it", async () => {
  const ctx = await ctxOf();
  const run = (inputs: Record<string, string>) => parsePlanReply(reply(stepWith("command:Recent aircraft", inputs)), ctx);
  const many = run({ limit: "many" });
  assert.ok(many.ok && many.steps[0]!.way_hint === undefined, "R161: dropped, not refused");
  assert.ok(run({ limit: "10" }).ok);
  assert.ok(run({ limit: "2.5" }).ok);
  assert.ok(run({ limit: "@count" }).ok);
  assert.ok(run({ limit: "5", callsign: "SIA318" }).ok, "callsign's example is a number but it is text");
});

test("a command's text input is never a number, whatever its example looks like; a learned number argument still is", async () => {
  const ctx = await ctxOf();
  const run = (skill: string, inputs: Record<string, string>) => parsePlanReply(reply(stepWith(skill, inputs)), ctx);
  // the learned argument was the string "321": SQ321 is sent as text by the runner, so the plan check lets it through
  const flight = run("command:Flight by number", { flight: "SQ321" });
  assert.ok(flight.ok, flight.ok ? "" : flight.error);
  assert.ok(run("command:Flight by number", { flight: "321" }).ok);
  // the learned argument was the number 5: text is refused
  const many = run("command:Recent aircraft", { limit: "many" });
  assert.ok(many.ok && many.steps[0]!.way_hint === undefined, "R161: dropped, not refused");
  // the prompt calls only the learned number a number
  const prompt = planningPrompt(ctx);
  assert.match(prompt, /command "Flight by number" .*inputs=\[flight \(e\.g\. "321"\)\]/);
});

test("a missing input is no reason to send the plan back (R161)", async () => {
  const ctx = await ctxOf();
  const p = parsePlanReply(reply(stepWith("command:Aircraft in area", {})), ctx);
  assert.ok(p.ok, "not a fit problem: nothing was given");
  assert.equal(planQuality(p.steps, ctx), undefined);
});

test("a skill with no declared inputs is not affected by what the plan gives it", async () => {
  const ctx = await ctxOf();
  const p = parsePlanReply(reply({ ...on, instruction: "Turn on the Live Flights layer", goal: "aircraft show", done_when: "the switch says ON", way_hint: { skill: "Turn on live flight", inputs: { area: "Changi", limit: "many" } } }), ctx);
  assert.ok(p.ok, p.ok ? "" : p.error);
});

test("a misfit input is planned at once: no refusal, no repair turn, the hint is dropped (R161)", async () => {
  const m = missions();
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m), runTurn: async (r) => (prompts.push(r.prompt), { text: reply(stepWith("command:Aircraft in area", { area: "Changi" })) }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 1);
  assert.equal((m.planned[0]!.steps as PlanStep[])[0]!.way_hint, undefined);
});

test("the planner is shown which inputs are objects, with their fields, and which are numbers", async () => {
  const prompt = planningPrompt(await ctxOf());
  assert.match(prompt, /command "Aircraft in area" .*inputs=\[area as \{lat, lon, radius_km\} \(give area\.lat, area\.lon, area\.radius_km, or area as one JSON object, never a plain name\)/);
  assert.match(prompt, /command "Recent aircraft" .*inputs=\[limit \(a number, e\.g\. "5"\), callsign/);
});
