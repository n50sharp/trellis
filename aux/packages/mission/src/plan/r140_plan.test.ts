// R140 (Cheng): "the plan must be detailed, else a lot of guessing by the agent": every step names the exact skill or app command of its
// machine (prerequisites as their own steps), one action per step, inputs filled, a done_when the skill's answer can show, the objective's
// parts covered; a plan that is not is re-planned once (checked in code: planQuality). The approval text names each step's skill.
// The app here is a FAKE skill list shaped like a map app's (commands that read aircraft, skills that move the view, turn a layer on and
// follow a thing); the planner, the abilities card, the self-check and the approval text are the real ones.
import { test } from "node:test";
import assert from "node:assert/strict";
import { formatPlanSummary } from "../assist/approvals.ts";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { parsePlanReply, planMission, planningPrompt, planQuality, skillFits, stepActions, watchedMission, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE =
  "The objectives is to identify any aircraft leaving Singapore Changi Airport and track the aircraft for 10 mins. Use God Eye View app and it skills to perform the required mission. Come out the step by step plans and execute it via God Eye View apps that is attached. Show every steps in the chat what you doing.";

/** The machine's tested skills for the app, as its learning service answers them (name, inputs, goal, way, examples, command). */
const CARD: AbilitySkill[] = [
  { name: "Search and fly to a place", inputs: ["place"], goal: "The map flies to [place] and its name shows in the place readout", status: "working", way: "address", examples: { place: "Taipei" } },
  { name: "Turn on live flight", inputs: [], goal: "The Live Flights layer switch says ON and aircraft show on the map", status: "working", way: "clicks" },
  { name: "Follow an aircraft on the map", inputs: ["callsign"], goal: "The aircraft [callsign] is selected on the map and the camera follows it", status: "working", way: "clicks", examples: { callsign: "EVA12" } },
  { name: "Aircraft in area", inputs: [], goal: "Lists the aircraft inside an area (command)", status: "working", command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon", "altitude_m", "on_ground", "vertical_rate_mps", "source", "observed_at"] } },
  { name: "Get aircraft info", inputs: [], goal: "The type, operator and route of one aircraft (command)", status: "working", command: { tool: "get_aircraft_info", inputs: ["icao24", "callsign"], reads_only: true, answers: ["aircraft", "route", "operator", "destination"] } },
  { name: "Get aircraft track", inputs: [], goal: "Recent positions of one aircraft (command)", status: "working", command: { tool: "get_aircraft_track", inputs: ["icao24"], reads_only: true, answers: ["points", "time", "lat", "lon", "altitude_m"] } },
  { name: "Clear the map", inputs: [], goal: "Removes every mark", status: "not_working", way: "clicks" },
];

function missions(): MissionsPort & { planned: Array<Record<string, unknown>> } {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked for 10 minutes"], apps: [APP], sub_objectives: ["Run it on effibit01, in the God's Eye View app that is attached there."], constraints: [], state: "draft", plan_revision: 0 };
  const self = {
    planned: [] as Array<Record<string, unknown>>,
    get: () => ({ mission: { ...m }, tasks: [] }),
    async transition(p: { to: string }) {
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      if (kind === "mission_planned") self.planned.push(p);
    },
  };
  return self;
}
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m = missions()) => ({ missions: m, fleetStatus: status, appAbilities: collectAppAbilities(async () => ({ skills: CARD })) });
const ctxOf = (): Promise<PlanContext> => missionPlan(deps(), { mission_id: "m-1" });

const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
/** A detailed plan: each step one action with its skill. */
const detailed = {
  steps: [
    { ...on, instruction: "Put Singapore Changi Airport in view in God's Eye View", goal: "the map shows Changi", done_when: "the place readout shows Singapore Changi Airport", way_hint: { skill: "Search and fly to a place", inputs: { place: "Singapore Changi Airport" } } },
    { ...on, instruction: "Turn on the Live Flights layer", goal: "aircraft show on the map", done_when: "the Live Flights switch says ON", way_hint: { skill: "Turn on live flight", inputs: {} } },
    { ...on, instruction: "Find one aircraft leaving Changi: airborne, climbing, lowest", goal: "one departing aircraft is chosen", done_when: "the answer names the chosen aircraft's callsign with on_ground false and a climbing vertical rate", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30", pick: "on_ground=false; vertical_rate_mps>0; lowest altitude_m" } } },
    { ...on, instruction: "Follow the chosen aircraft on the map", goal: "the owner sees it", done_when: "the aircraft is selected on the map and the camera follows it", way_hint: { skill: "Follow an aircraft on the map", inputs: { callsign: "@callsign" } } },
    { ...on, instruction: "Look up the chosen aircraft's operator and route", goal: "its airline and destination are known", done_when: "the answer shows its operator and route", way_hint: { skill: "command:Get aircraft info", inputs: { icao24: "@id" } } },
    { ...on, instruction: "Track the chosen aircraft for 10 minutes", goal: "its track over 10 minutes", done_when: "each answer has newer track points", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } },
    { ...on, instruction: "Post the result in the chat: callsign, airline, destination and a short track summary", goal: "the owner has the result", done_when: "the chat shows the result", way_hint: "agent" },
  ],
};
/** The v1.0.10 plan's shape: combined steps, no on-screen steps, the track read once, steps left to the agent. */
const thin = {
  steps: [
    { ...on, instruction: "On effibit01, open the God's Eye View app that is attached there and confirm it has loaded", done_when: "the page title reads God's Eye View", way_hint: "agent" },
    { ...on, instruction: "In the God's Eye View app on effibit01, run the Aircraft in area command for Singapore Changi Airport and pick one aircraft that is airborne and climbing. Post the result in chat", done_when: "the chat shows the chosen aircraft", way_hint: { skill: "command:Aircraft in area", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", pick: "on_ground=false; vertical_rate_mps>0" } } },
    { ...on, instruction: "Look up the chosen aircraft's details", done_when: "the details show", way_hint: { skill: "command:Get aircraft info", inputs: { icao24: "@id" } } },
    { ...on, instruction: "Get the aircraft track of the chosen aircraft once", done_when: "track points show", way_hint: "agent" },
  ],
};

test("the planner gets every tested skill of the machine with how it works, its inputs with an example and what a command answers", async () => {
  const ctx = await ctxOf();
  assert.ok(watchedMission(ctx), "the mission says it runs in the attached app");
  const prompt = planningPrompt(ctx);
  assert.match(prompt, /on machine n_eff \(effibit01\)/);
  assert.match(prompt, /skill "Search and fly to a place" \[moves the app's view by its address\] inputs=\[place \(e\.g\. "Taipei"\)\]: The map flies to \[place\]/);
  assert.match(prompt, /skill "Turn on live flight" \[clicks on the app's page\]/);
  assert.match(prompt, /command "Aircraft in area" \[app command, only reads\] inputs=\[area as \{lat, lon, radius_km\} \(give area\.lat, area\.lon, area\.radius_km, or area as one JSON object, never a plain name\)\] answers=\[id, callsign, .*observed_at\]/);
  assert.doesNotMatch(prompt, /Clear the map/, "a skill whose test failed is not offered");
  assert.match(prompt, /For EVERY step pick the exact skill/);
  assert.match(prompt, /One action per step/);
  assert.match(prompt, /No tested skill yet\./);
  assert.match(prompt, /The owner watches the app on their own screen/);
});

test("the Changi plan the self-check accepts: view, layer on, find, follow on the map, info, 10-minute track watch, report; each names its skill", async () => {
  const ctx = await ctxOf();
  const parsed = parsePlanReply(JSON.stringify(detailed), ctx);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  assert.equal(planQuality(parsed.steps, ctx), undefined);
  const names = parsed.steps.map((s) => (typeof s.way_hint === "object" ? s.way_hint.skill : s.way_hint));
  assert.deepEqual(names, ["Search and fly to a place", "Turn on live flight", "command:Aircraft in area", "Follow an aircraft on the map", "command:Get aircraft info", "command:Get aircraft track", "agent"]);
});

test("the v1.0.10-shaped plan is refused by the self-check with what to fix, and re-planned once", async () => {
  const ctx = await ctxOf();
  const parsed = parsePlanReply(JSON.stringify(thin), ctx);
  assert.ok(parsed.ok);
  const why = planQuality(parsed.steps, ctx)!;
  assert.match(why, /step 2 does 3 things \(run, pick, post\): one action per step; the machine posts the command's answer in the chat itself/);
  assert.match(why, /step 4 is left to the agent but the listed "Get aircraft track" fits it/);
  assert.match(why, /the objective asks for 10 mins: add a watch step with for_min 10/);
  assert.match(why, /the owner watches the app, but no step changes what it shows/);

  const m = missions();
  const prompts: string[] = [];
  const replies = [JSON.stringify(thin), JSON.stringify(detailed)];
  const out = await planMission({ ...deps(m), runTurn: async (r) => (prompts.push(r.prompt), { text: replies.shift()! }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1]!, /Your plan was refused: it is not detailed enough: step 2 does 3 things/);
  assert.equal((m.planned[0]!.steps as PlanStep[]).length, 7, "the re-planned plan is the one kept");
});

test("a repair answer that cannot be used keeps the first valid plan; a second thin plan is taken as it is", async () => {
  for (const second of ["not json at all", JSON.stringify(thin)]) {
    const m = missions();
    const replies = [JSON.stringify(thin), second];
    const out = await planMission({ ...deps(m), runTurn: async () => ({ text: replies.shift()! }) }, "m-1");
    assert.equal(out.state, "planned", second);
    assert.equal((m.planned[0]!.steps as PlanStep[]).length, 4);
  }
});

test("self-check rules one by one: a fitting skill left to the agent, May use, empty inputs, a done_when the skill cannot show, a name not covered", async () => {
  const ctx = await ctxOf();
  const plan = (steps: unknown[]): PlanStep[] => {
    const p = parsePlanReply(JSON.stringify({ steps }), ctx);
    assert.ok(p.ok, p.ok ? "" : p.error);
    return p.steps;
  };
  const watch = { ...detailed.steps[5] };
  const base = [detailed.steps[0], watch];
  const agentLayer = { ...on, instruction: "Turn on the Live Flights layer on the map", done_when: "the Live Flights switch says ON", way_hint: "agent" };
  assert.match(planQuality(plan([...base, agentLayer]), ctx)!, /step 3 is left to the agent but the listed "Turn on live flight" fits it/);
  assert.equal(planQuality(plan([...base, { ...agentLayer, instruction: `${agentLayer.instruction}. May use: Turn on live flight` }]), ctx), undefined);
  const blank = { ...detailed.steps[0], way_hint: { skill: "Search and fly to a place", inputs: { place: "<the airport>" } } };
  assert.match(planQuality(plan([blank, watch]), ctx)!, /step 1 leaves inputs of "Search and fly to a place" empty \(place\)/);
  const noArea = { ...detailed.steps[2], way_hint: { skill: "command:Aircraft in area", inputs: { pick: "on_ground=false" } } };
  assert.match(planQuality(plan([detailed.steps[0], noArea, watch]), ctx)!, /step 2 leaves inputs of "Aircraft in area" empty \(area\)/);
  const wrongCheck = { ...detailed.steps[4], done_when: "the weather panel opens" };
  assert.match(planQuality(plan([...base, wrongCheck]), ctx)!, /step 3's done_when names nothing "Get aircraft info" answers or shows \(it answers aircraft, route, operator, destination\)/);
  const elsewhere = { ...detailed.steps[0], instruction: "Put Paris in view in God's Eye View", done_when: "the place readout shows Paris", way_hint: { skill: "Search and fly to a place", inputs: { place: "Paris" } } };
  assert.match(planQuality(plan([elsewhere, watch]), ctx)!, /the objective names "Singapore Changi Airport" but no step does/);
});

test("stepActions and skillFits read words only", () => {
  assert.deepEqual(stepActions("In the app on effibit01, run the area command and pick one that climbs. Post the result in chat"), ["run", "pick", "post"]);
  assert.deepEqual(stepActions("On effibit01, turn on the Live Flights layer"), ["turn"]);
  assert.deepEqual(stepActions("Post a chat line saying you are moving the map, then show the Changi area"), ["post", "show"]);
  assert.ok(skillFits({ instruction: "Turn on the Live Flights layer" }, { name: "Turn on live flight" }));
  assert.ok(skillFits({ instruction: "Follow the chosen aircraft's track for ten minutes" }, { name: "Get aircraft track" }));
  assert.ok(!skillFits({ instruction: "Select the chosen aircraft on the map" }, { name: "Get aircraft track" }));
});

test("the plan the owner approves says which skill or app command each step uses, the machine by name, and flags agent steps", async () => {
  const ctx = await ctxOf();
  const parsed = parsePlanReply(JSON.stringify(detailed), ctx);
  assert.ok(parsed.ok);
  const text = formatPlanSummary({ mission_id: "m-1", revision: 1, title: "Changi", steps: parsed.steps.map((s) => ({ ...s, app: { name: "God's Eye View" } })), machines: { n_eff: "effibit01" } });
  // R147: every step in full, one block per step (the R140 one-line form is replaced)
  const blocks = text.split("\n\n");
  assert.equal(blocks[0], "Plan for Changi (7 steps):");
  assert.match(blocks[1]!, /^1\. Put Singapore Changi Airport in view in God's Eye View\n   Machine: effibit01, in God's Eye View\n   Skill: "Search and fly to a place" with place: Singapore Changi Airport\.\n/);
  assert.match(blocks[1]!, /\n   Done when: the place readout shows Singapore Changi Airport$/);
  assert.match(blocks[2]!, /Skill: "Turn on live flight" \(it needs no inputs\)\./);
  assert.match(blocks[3]!, /App command: "Aircraft in area" \(the app answers by itself, no clicks\) with area place: Singapore Changi Airport, area lat: 1\.35, area lon: 103\.99, area radius km: 30, choose by "on_ground=false; vertical_rate_mps>0; lowest altitude_m"\./);
  assert.match(blocks[4]!, /Skill: "Follow an aircraft on the map" with callsign: the callsign an earlier step found\./, "a value from an earlier answer is said in words");
  assert.match(blocks[6]!, /App command: "Get aircraft track" .*, run again at every check\.\n.*\n   Done when: .*\n   Repeats: checks every 30 s for 10 min$/);
  assert.match(blocks[7]!, /No skill: the machine writes this in the chat itself\./);
  // no names known: the node id, as before; an agent step says plainly why no skill
  assert.match(formatPlanSummary({ mission_id: "m", revision: 1, steps: [{ step_no: 1, instruction: "x", assignee: "minion:n_eff" }] }), /Machine: n_eff\n   No skill: the agent works the page itself, because no tested skill of this app does this step yet\./);
});
