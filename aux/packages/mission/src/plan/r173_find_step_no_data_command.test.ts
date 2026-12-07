// R173 (Kheira; CHANGELOG R173): Changi run 3 (docs/e2e-ryzen/2026-12-08/M1-chat-v115-run3.txt): step 3 "Find an aircraft that is leaving Changi
// Airport and select it on the map so it is highlighted on screen (skill: Aircraft in area)" ran a background data command. A find / select / pick
// step never gets a read-only data command as its way (R171 kept it with "show it selected"); the data commands stay for reading the details or the
// track of an aircraft already chosen, and a command the owner named stays (R170). The planner's own checks, real; skill list shaped as on Ryzen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planningPrompt, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft around Singapore Changi Airport and track the aircraft for 10 mins.";
const cmd = (name: string, tool: string, inputs: string[], goal: string): AbilitySkill => ({ name, inputs: [], goal, status: "working", command: { tool, inputs, reads_only: true, answers: ["id"] } });
const SKILLS: AbilitySkill[] = [
  cmd("Aircraft in area", "aircraft_in_area", ["area.lat", "area.lon", "area.radius_km"], "Lists the aircraft inside an area (command)"),
  cmd("Get aircraft info", "get_aircraft_info", ["icao24", "callsign"], "The type, operator and route of one aircraft (command)"),
  cmd("Get aircraft track", "get_aircraft_track", ["icao24"], "Recent positions of one aircraft (command)"),
];
function missions(): MissionsPort {
  const m: MissionRecord = { mission_id: "m-1", text: "Track flights around Changi.", objective: OBJECTIVE, success_criteria: ["an aircraft around Changi is tracked"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  return { get: () => ({ mission: { ...m }, tasks: [] }), async transition() {}, async record() {} } as never;
}
const status = async () => ({ nodes: [{ node_id: "n_loc", name: "n-local", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const ctxOf = (extra: Partial<PlanContext> = {}): Promise<PlanContext> =>
  missionPlan({ missions: missions(), fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills: SKILLS })) } as never, { mission_id: "m-1" }).then((c) => ({ ...c, ...extra }));
const on = { assignee: "minion:n_loc", app_origin: APP, criterion_refs: [1] };
const AREA = { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" };
const skillOf = (s: PlanStep): string => (s.way_hint && typeof s.way_hint === "object" ? s.way_hint.skill : "");
const plan = async (steps: unknown[], extra: Partial<PlanContext> = {}): Promise<PlanStep[]> => {
  const p = parsePlanReply(JSON.stringify({ steps }), await ctxOf(extra));
  assert.ok(p.ok, p.ok ? "" : p.error);
  return p.steps;
};

test("R173: the run-3 find step (find + select on the map, hinted Aircraft in area) loses the data command and keeps the owner's words", async () => {
  const text = "Find an aircraft that is leaving Changi Airport and select it on the map so it is highlighted on screen";
  const [s] = await plan([{ ...on, instruction: text, way_hint: { skill: "command:Aircraft in area", inputs: AREA } }]);
  assert.equal(skillOf(s!), "", "no data command on a find/select step");
  assert.equal(s!.instruction, text, "the step is not reworded");
});

test("R173: a find step without a select word (R171 used to add 'show it selected') gets no data command either, and no added words", async () => {
  const [a, b] = await plan([
    { ...on, instruction: "Find any aircraft around Changi", way_hint: { skill: "command:Aircraft in area", inputs: AREA } },
    { ...on, instruction: "Pick one aircraft near the airport", way_hint: { skill: "command:Aircraft in area", inputs: AREA } },
  ]);
  for (const s of [a!, b!]) {
    assert.equal(skillOf(s), "");
    assert.doesNotMatch(s.instruction, /show it selected/);
  }
});

test("R173: data commands stay for reading the details and the track of an aircraft already chosen", async () => {
  const [info, track, findInfo] = await plan([
    { ...on, instruction: "Look up that aircraft's callsign, airline and where it is flying to", way_hint: { skill: "command:Get aircraft info", inputs: { icao24: "76cd71" } } },
    { ...on, instruction: "Follow that same aircraft for ten minutes", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "76cd71" } } },
    { ...on, instruction: "Find the airline of the selected aircraft", way_hint: { skill: "command:Get aircraft info", inputs: { icao24: "76cd71" } } },
  ]);
  assert.equal(skillOf(info!), "command:Get aircraft info");
  assert.equal(skillOf(track!), "command:Get aircraft track");
  assert.equal(skillOf(findInfo!), "command:Get aircraft info", "'find' about the chosen aircraft is a read of its details");
});

test("R173: a command the owner named stays on its step (R170)", async () => {
  const [s] = await plan(
    [{ ...on, instruction: "Find an aircraft leaving Changi", way_hint: { skill: "command:Aircraft in area", inputs: AREA } }],
    { owner_notes: ["use the Aircraft in area command to find the aircraft"] },
  );
  assert.equal(skillOf(s!), "command:Aircraft in area");
});

test("R173: the planner is told a find/select step never uses a data command", async () => {
  const prompt = planningPrompt(await ctxOf());
  assert.match(prompt, /find, pick or select/i);
  assert.doesNotMatch(prompt, /the same step also shows the pick selected/);
});
