// R143 (7 Dec, Ryzen overnight Changi loop): the planner wrote every skill's way_hint as a JSON *string*
// ("way_hint":"{\"skill\":\"Search and fly to a place\",\"inputs\":{...}}") because the answer shape in the prompt showed it quoted; the plan
// was refused ("way_hint must be direct, agent or a skill with its inputs"), the repair turn dropped every skill or failed again, and the
// owner only read "one of the steps was not usable". The answers below are that real shape: the R140 Changi plan with every object hint
// turned into a string. The skill card is a FAKE map app's; the parser, planner loop, runner step reader and failure words are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { commandOf } from "./command_step.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, plainPlanFailure, planMission, planningPrompt, repairPrompt, type PlanStep } from "./turn.ts";
import { specsOf } from "../runner/steps.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft leaving Singapore Changi Airport and track it for 10 mins in the God Eye View app that is attached.";

const CARD: AbilitySkill[] = [
  { name: "Search and fly to a place", inputs: ["place"], goal: "The map flies to [place] and its name shows in the place readout", status: "working", way: "address", examples: { place: "Taipei" } },
  { name: "Turn on live flight", inputs: [], goal: "The Live Flights layer switch says ON and aircraft show on the map", status: "working", way: "clicks" },
  { name: "Follow an aircraft on the map", inputs: ["callsign"], goal: "The aircraft [callsign] is selected on the map and the camera follows it", status: "working", way: "clicks" },
  { name: "Aircraft in area", inputs: [], goal: "Lists the aircraft inside an area (command)", status: "working", command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon", "altitude_m", "on_ground", "vertical_rate_mps"] } },
  { name: "Get aircraft track", inputs: [], goal: "Recent positions of one aircraft (command)", status: "working", command: { tool: "get_aircraft_track", inputs: ["icao24"], reads_only: true, answers: ["points", "time", "lat", "lon", "altitude_m"] } },
];

function missions(): MissionsPort & { planned: Array<Record<string, unknown>>; updated: Array<Record<string, unknown>>; said: string[] } {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked for 10 minutes"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  const self = {
    planned: [] as Array<Record<string, unknown>>,
    updated: [] as Array<Record<string, unknown>>,
    said: [] as string[],
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      (kind === "mission_planned" ? self.planned : self.updated).push(p);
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
const detailed = [
  { ...on, instruction: "Put Singapore Changi Airport in view in God's Eye View", goal: "the map shows Changi", done_when: "the place readout shows Singapore Changi Airport", way_hint: { skill: "Search and fly to a place", inputs: { place: "Singapore Changi Airport" } } },
  { ...on, instruction: "Turn on the Live Flights layer", goal: "aircraft show on the map", done_when: "the Live Flights switch says ON", way_hint: { skill: "Turn on live flight", inputs: {} } },
  { ...on, instruction: "Find one aircraft leaving Changi: airborne, climbing, lowest", goal: "one departing aircraft is chosen", done_when: "the answer names the chosen aircraft's callsign with on_ground false and a climbing vertical rate", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30", pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } } },
  { ...on, instruction: "Select the chosen aircraft on the map", goal: "the owner sees it", done_when: "the aircraft is selected on the map and the camera follows it", way_hint: { skill: "Follow an aircraft on the map", inputs: { callsign: "@callsign" } } },
  { ...on, instruction: "Track the chosen aircraft for 10 minutes", goal: "its track over 10 minutes", done_when: "each answer has newer track points", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } },
];
/** The real failing answer: every object way_hint written as a JSON string, as the quoted answer shape showed it. */
const stringified = (steps: Array<Record<string, unknown>>) => steps.map((s) => (typeof s.way_hint === "object" ? { ...s, way_hint: JSON.stringify(s.way_hint) } : s));
const realAnswer = JSON.stringify({ steps: stringified(detailed) });
const hints = (steps: PlanStep[]) => steps.map((s) => (typeof s.way_hint === "object" ? s.way_hint.skill : s.way_hint));
const SKILLS = ["Search and fly to a place", "Turn on live flight", "command:Aircraft in area", "Follow an aircraft on the map", "command:Get aircraft track"];

test("R143: the real answer shape (way_hint as a JSON string) is read as the skill it holds, inputs and all", async () => {
  assert.match(realAnswer, /"way_hint":"\{\\"skill\\":\\"Search and fly to a place\\",\\"inputs\\":\{\\"place\\":\\"Singapore Changi Airport\\"\}\}"/);
  const ctx = await ctxOf();
  const parsed = parsePlanReply(realAnswer, ctx);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  const direct = parsePlanReply(JSON.stringify({ steps: detailed }), ctx);
  assert.ok(direct.ok);
  assert.deepEqual(parsed.steps, direct.steps, "the same plan as when the hints are objects");
  assert.deepEqual(hints(parsed.steps), SKILLS);
  assert.deepEqual((parsed.steps[2]!.way_hint as { inputs: Record<string, string> }).inputs["area.lat"], "1.35");
  // escaped twice, and the words in another case, read the same
  const twice = JSON.stringify({ steps: [{ ...detailed[0], way_hint: JSON.stringify(detailed[0]!.way_hint).replace(/"/g, '\\"') }, { ...detailed[1], way_hint: " Agent " }] });
  const p2 = parsePlanReply(twice, ctx);
  assert.ok(p2.ok, p2.ok ? "" : p2.error);
  assert.deepEqual(hints(p2.steps), ["Search and fly to a place", "agent"]);
  // a string that is no skill is still refused, and a skill the app does not have too
  const junk = parsePlanReply(JSON.stringify({ steps: [{ ...detailed[0], way_hint: "use the search box" }] }), ctx);
  assert.equal(junk.ok, false);
  const unknown = parsePlanReply(JSON.stringify({ steps: [{ ...detailed[0], way_hint: JSON.stringify({ skill: "Teleport", inputs: {} }) }] }), ctx);
  assert.deepEqual(unknown, { ok: false, error: 'step 1: way_hint skill "Teleport" is not a working skill of this app' });
});

test("R143: the plan is planned on the first turn from the real answer, every skill kept (no repair turn)", async () => {
  const m = missions();
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m), runTurn: async (r) => (prompts.push(r.prompt), { text: realAnswer }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 1);
  assert.deepEqual(hints(m.planned[0]!.steps as PlanStep[]), SKILLS);
});

test("R143: the prompt shows way_hint as an object, never quoted, and the repair prompt says to keep skills and machines", async () => {
  const ctx = await ctxOf();
  const prompt = planningPrompt(ctx);
  // R161: way_hint is optional and sits last in the shape; still an object, never quoted
  assert.match(prompt, /"way_hint":\{"skill":"<optional: a listed skill that may help>","inputs":\{"<blank>":"<value>"\}\}/);
  assert.doesNotMatch(prompt, /"way_hint":"/, "no quoted way_hint in the shape");
  assert.match(prompt, /never as a quoted string/);
  const repair = repairPrompt("step 2: criterion_refs must be integers", realAnswer, ctx);
  assert.match(repair, /Keep every step's skill or command and its inputs, and keep every step on the machine it had/);
  assert.doesNotMatch(repair, /"way_hint":"direct\|agent/);
});

test("R143: a repair turn that answers every step with \"direct\" keeps the skills of the refused first answer", async () => {
  const m = missions();
  // refused for something else (step 2's criteria), skills written as strings as the planner does
  const first = JSON.stringify({ steps: stringified(detailed).map((s, i) => (i === 1 ? { ...s, criterion_refs: ["one"] } : s)) });
  // the 01:07 repair: all steps "direct"
  const repaired = JSON.stringify({ steps: detailed.map((s) => ({ ...s, way_hint: "direct" })) });
  const replies = [first, repaired];
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m), runTurn: async (r) => (prompts.push(r.prompt), { text: replies.shift()! }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /Your plan was refused: step 2: criterion_refs must be integers/);
  assert.deepEqual(hints(m.planned[0]!.steps as PlanStep[]), SKILLS);
  // a repaired step whose words changed and whose count differs keeps what the repair said
  const m2 = missions();
  const replies2 = [first, JSON.stringify({ steps: [{ ...detailed[0], instruction: "Show Changi", way_hint: "agent" }] })];
  const out2 = await planMission({ ...deps(m2), runTurn: async () => ({ text: replies2.shift()! }) }, "m-1");
  assert.equal(out2.state, "planned");
  assert.deepEqual(hints(m2.planned[0]!.steps as PlanStep[]), ["agent"]);
});

test("R143: a refused plan says which step and what was wrong, and the reason is kept on the event and in the aux log", async () => {
  const m = missions();
  const bad = JSON.stringify({ steps: [detailed[0], { ...detailed[1], way_hint: JSON.stringify({ skill: "Teleport", inputs: {} }) }] });
  const replies = [bad, bad];
  const logged: Array<Record<string, unknown>> = [];
  const out = await planMission({ ...deps(m), log: (e) => void logged.push(e), runTurn: async () => ({ text: replies.shift()! }) }, "m-1");
  assert.equal(out.state, "draft");
  const reason = 'plan_invalid: step 2: way_hint skill "Teleport" is not a working skill of this app';
  assert.equal((out as { reason: string }).reason, reason);
  assert.equal(m.said.at(-1), 'I could not plan this mission: step 2 names the skill "Teleport", which this app has not learned.');
  assert.equal(m.updated.at(-1)!.plan_reason, reason, "the technical reason is on the mission_updated event");
  assert.equal(m.updated.at(-1)!.plan_error, m.said.at(-1));
  assert.deepEqual(logged, [{ level: "warn", msg: "mission plan failed", mission_id: "m-1", reason, said: m.said.at(-1) }]);
});

test("R143: every step refusal reads as one short plain line naming the step (R69 rule)", () => {
  const cases: Array<[string, RegExp]> = [
    ["plan_invalid: step 2: way_hint must be direct, agent or a skill with its inputs", /^I could not plan this mission: step 2 names its skill in a form I cannot read\.$/],
    ["plan_invalid: step 3: way_hint inputs must be text values", /step 3 gives its skill's inputs in a form I cannot read\.$/],
    ['plan_invalid: step 4: way_hint command "Fly. Now" is not a command of this app', /step 4 names the app command "Fly Now", which this app does not have\.$/],
    ['plan_invalid: step 5: a watch only repeats a command that reads, and "Delete marks" changes something', /step 5 watches with "Delete marks", which changes something in the app\.$/],
    ["plan_invalid: step 1: instruction is required", /step 1 says nothing to do\.$/],
    ["plan_invalid: step 3: assignee must be minion:<id> or capability:<c>", /step 3 does not say which machine does it\.$/],
    ["plan_invalid: step 4: criterion_refs must be integers", /step 4 points at the success criteria/],
    ["plan_invalid: step 6: a watch step needs for_min (how many minutes to watch)", /step 6 is a watch that does not say how long to watch\.$/],
    ["plan_invalid: step 6: every_s must be a positive whole number", /step 6 gives a watch time I cannot use\.$/],
    ["plan_invalid: step 7: something new", /step 7 was not usable\.$/],
  ];
  for (const [reason, want] of cases) {
    const line = plainPlanFailure(reason);
    assert.match(line, want, reason);
    assert.ok(line.length <= 140, `${reason}: ${line.length}`);
    assert.equal(line.split(/\. /).length, 1, line);
    assert.ok(!/plan_invalid|way_hint|app_origin|assignee|criterion_refs|for_min|every_s|minion:/.test(line), line);
  }
});

test("R143: the runner reads a stored string way_hint too (commandOf and the step list)", () => {
  const cmd = commandOf(JSON.stringify({ skill: "command:Aircraft in area", inputs: { "area.lat": "1.35", radius: 30 } }));
  assert.deepEqual(cmd, { name: "Aircraft in area", inputs: { "area.lat": "1.35", radius: "30" } });
  const specs = specsOf({
    steps_meta: [
      { instruction: "Show Changi", way_hint: JSON.stringify({ skill: "Search and fly to a place", inputs: { place: "Changi" } }) },
      { instruction: "Find one", way_hint: JSON.stringify({ skill: "command:Aircraft in area", inputs: {} }) },
    ],
  });
  assert.deepEqual(specs[0]!.way_hint, { skill: "Search and fly to a place", inputs: { place: "Changi" } });
  assert.deepEqual(specs[1]!.command, { name: "Aircraft in area", inputs: {} });
});
