// Review t99bb8177 (R161): parseStepExtras now DROPS a command way_hint whose inputs do not fit (was: refusal + repair turn). When that
// dropped step was the one whose answer a later command step reads ("@id", or an identity input the runner takes from an earlier answer,
// plan/command_step.ts commandArgs), the later step keeps its command but nothing will ever fill it: every check of the watch answers
// "needs icao24 and no earlier answer gave it" and the step never reads. Safe behaviour asserted here: no step is left with a command whose
// "@field" input has no earlier step that still runs a command (either the plan goes back for repair, or the dependent hint goes too).
// Setup copied from r161_short_plan.test.ts / input_fit.test.ts (FAKE app card, REAL parser).
import assert from "node:assert/strict";
import { test } from "node:test";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft leaving Singapore Changi Airport and track it for 10 mins in the God Eye View app that is attached.";

const CARD: AbilitySkill[] = [
  { name: "Aircraft in area", inputs: ["area"], goal: "Lists the aircraft inside an area (command)", status: "working", command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon"] } },
  { name: "Get aircraft track", inputs: ["icao24"], goal: "Recent positions of one aircraft (command)", status: "working", command: { tool: "get_aircraft_track", inputs: ["icao24"], reads_only: true, answers: ["points", "time", "lat", "lon"] } },
];

function missions(): MissionsPort {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked for 10 minutes"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  return {
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record() {},
  } as unknown as MissionsPort;
}
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const ctxOf = (): Promise<PlanContext> => missionPlan({ missions: missions(), fleetStatus: status, appAbilities: collectAppAbilities(async () => ({ skills: CARD })), log: () => {} } as never, { mission_id: "m-1" });

const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
const reply = (...steps: Array<Record<string, unknown>>) => JSON.stringify({ steps });

const isCommand = (s: PlanStep): boolean => !!s.way_hint && typeof s.way_hint === "object" && s.way_hint.skill.startsWith("command:");
const atRefs = (s: PlanStep): string[] => (s.way_hint && typeof s.way_hint === "object" ? Object.values(s.way_hint.inputs ?? {}).filter((v) => v.startsWith("@")) : []);

test("review t99bb8177: a dropped find-command never leaves the next step's command reading '@id' from an answer no step gives", async () => {
  const ctx = await ctxOf();
  // the Changi planner mistake input_fit.test.ts records: area as a plain name for an object input
  const find = { ...on, instruction: "Find one aircraft leaving Changi", way_hint: { skill: "command:Aircraft in area", inputs: { area: "Changi" } } };
  const track = { ...on, instruction: "Track it for 10 min", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } };
  const p = parsePlanReply(reply(find, track), ctx);
  if (!p.ok) return; // refused for the repair turn: safe
  for (const [i, s] of p.steps.entries()) {
    if (!isCommand(s) || atRefs(s).length === 0) continue;
    const fed = p.steps.slice(0, i).some(isCommand);
    assert.ok(fed, `step ${s.step_no} keeps command ${JSON.stringify(s.way_hint)} reading ${atRefs(s).join(", ")} but no earlier step runs a command any more (step 1's hint was dropped): every check fails "no earlier answer gave it"`);
  }
});
