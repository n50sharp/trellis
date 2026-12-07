// R176 (Kheira; CHANGELOG R176): Changi run on Ryzen v1.0.16 (docs/e2e-ryzen/2026-12-08/M1-chat-v116-run1.txt): step 4 "Watch the map, pick any
// aircraft that is leaving Changi, select it so its details are shown, and tell the chat its flight number" had no way (R173 took the data command
// off every find/pick step and sent the agent to pick on screen). God's Eye View draws its aircraft only on its map canvas and the machine has no
// image model, so nothing could be picked on screen. R173 keeps "no stale pick" but no longer forbids the fresh path: a find/pick/select step keeps
// the app's read command when the app also has its own show command (R165: the runner shows the pick on screen with it and posts its name); a step
// that only shows, and an app with no show command, are as R173 left them. The planner's own checks, real; skill list shaped as on Ryzen.
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planningPrompt, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft around Singapore Changi Airport and track the aircraft for 10 mins.";
const cmd = (name: string, tool: string, inputs: string[], goal: string): AbilitySkill => ({ name, inputs: [], goal, status: "working", command: { tool, inputs, reads_only: true, answers: ["id"] } });
const DATA: AbilitySkill[] = [
  cmd("Aircraft in area", "aircraft_in_area", ["area.lat", "area.lon", "area.radius_km"], "Lists the aircraft inside an area (command)"),
  cmd("Get aircraft track", "get_aircraft_track", ["icao24"], "Recent positions of one aircraft (command)"),
];
const SHOW = cmd("Show in gods eye view", "show_in_gods_eye_view", ["area.lat", "area.lon", "area.radius_km"], "Flies the map to a place (command)");
function missions(): MissionsPort {
  const m: MissionRecord = { mission_id: "m-1", text: "Track flights around Changi.", objective: OBJECTIVE, success_criteria: ["an aircraft around Changi is tracked"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  return { get: () => ({ mission: { ...m }, tasks: [] }), async transition() {}, async record() {} } as never;
}
const status = async () => ({ nodes: [{ node_id: "n_loc", name: "n-local", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const ctxOf = (skills: AbilitySkill[]): Promise<PlanContext> =>
  missionPlan({ missions: missions(), fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills })) } as never, { mission_id: "m-1" });
const on = { assignee: "minion:n_loc", app_origin: APP, criterion_refs: [1] };
const AREA = { "area.lat": "1.3644", "area.lon": "103.9915", "area.radius_km": "30" };
const skillOf = (s: PlanStep): string => (s.way_hint && typeof s.way_hint === "object" ? s.way_hint.skill : "");
const plan = async (skills: AbilitySkill[], steps: unknown[]): Promise<PlanStep[]> => {
  const p = parsePlanReply(JSON.stringify({ steps }), await ctxOf(skills));
  assert.ok(p.ok, p.ok ? "" : p.error);
  return p.steps;
};
const RUN1_STEP4 = "Watch the map, pick any aircraft that is leaving Changi, select it so its details are shown, and tell the chat its flight number or callsign, its airline and where it is heading";

test("R176: with the app's own show command, the run-1 find/pick step keeps the app's read command (fresh read, then shown on screen)", async () => {
  const [a, b] = await plan(
    [...DATA, SHOW],
    [
      { ...on, instruction: RUN1_STEP4, way_hint: { skill: "command:Aircraft in area", inputs: AREA } },
      { ...on, instruction: "Find an aircraft that is leaving Changi Airport and select it on the map so it is highlighted on screen", way_hint: { skill: "command:Aircraft in area", inputs: AREA } },
    ],
  );
  assert.equal(skillOf(a!), "command:Aircraft in area");
  assert.equal(a!.instruction, RUN1_STEP4, "the owner's words are kept");
  assert.equal(skillOf(b!), "command:Aircraft in area");
});

test("R176: without a show command a find/pick step still gets no data command (R173), and a read command is never the way to only show something", async () => {
  const [noShow] = await plan(DATA, [{ ...on, instruction: RUN1_STEP4, way_hint: { skill: "command:Aircraft in area", inputs: AREA } }]);
  assert.equal(skillOf(noShow!), "", "nothing could put the pick on the screen");
  const [onlyShow] = await plan([...DATA, SHOW], [{ ...on, instruction: "Show the live aircraft around Changi on the map", way_hint: { skill: "command:Aircraft in area", inputs: AREA } }]);
  assert.equal(skillOf(onlyShow!), "", "a show step is done with the app's visible ways");
});

test("R176: the planner is told the fresh path: the app's read command for a find/pick step only with the app's show command, never old data", async () => {
  const prompt = planningPrompt(await ctxOf([...DATA, SHOW]));
  assert.match(prompt, /A command that only reads data is never the way to find, pick or select something/, "R171/R173 rule kept");
  assert.match(prompt, /own show command/i);
  assert.match(prompt, /draws? (?:the things|its items) only on a map or canvas/i);
  assert.match(prompt, /not current/i);
  assert.doesNotMatch(prompt, /the same step also shows the pick selected/);
});
