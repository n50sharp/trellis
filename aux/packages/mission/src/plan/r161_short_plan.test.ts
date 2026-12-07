// R161 (Cheng 7 Dec 2026, verbatim): "The planner output should be straight forward and let the agents work on it so the following for Changi
// mission planning output should be just; use skill if available. Step 1: Open http://127.0.0.1:42003. Wait for the loading to complete.
// Step 2: Zoom to Singapore Changi Airport, Step 3: Type show live flights over Singapore.  Step 4:  select any of the aircraft around
// Singapore and track it." Today's run (changi-run3-chat.json) had 9 long blocks and split "type" from "submit".
// Here: the Changi objective, the saved God's Eye View skills (the app command "Show in gods eye view" learned on 7 Dec, the layer skill,
// the aircraft commands), a fake planner answer, the REAL planner (prompt, parse, planQuality) and the REAL plan card in Agent Chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatApprovals } from "../assist/approvals.ts";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort, type PlanContext } from "./parse.ts";
import { formatPlanDetail, planStepLine } from "./plan_words.ts";
import { parsePlanReply, planMission, planningPrompt, planQuality, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft leaving Singapore Changi Airport and track it for 10 mins in the God Eye View app that is attached. Use the app and its skills.";

/** The skills God's Eye View had on 7 Dec (names from the Changi runs; the view command is the one run 1 used). */
const GEV: AbilitySkill[] = [
  { name: "Show in gods eye view", inputs: [], goal: "The map shows the given place in view", status: "working", command: { tool: "show_in_gods_eye_view", inputs: ["area.place", "area.lat", "area.lon", "area.radius_km"], reads_only: true } },
  { name: "Turn on live flights over the map view", inputs: [], goal: "The Live Flights layer switch says ON", status: "working", way: "clicks" },
  { name: "Aircraft in area", inputs: [], goal: "Lists the aircraft inside an area (command)", status: "working", command: { tool: "aircraft_in_area", inputs: ["area.lat", "area.lon", "area.radius_km"], reads_only: true, answers: ["id", "callsign", "lat", "lon", "altitude_m", "on_ground"] } },
  { name: "Get aircraft track", inputs: [], goal: "Recent positions of one aircraft (command)", status: "working", command: { tool: "get_aircraft_track", inputs: ["icao24"], reads_only: true, answers: ["points", "time", "lat", "lon", "altitude_m"] } },
  { name: "Clear the map", inputs: [], goal: "Removes every mark", status: "not_working", way: "clicks" },
];

function missions(): MissionsPort & { planned: Array<Record<string, unknown>> } {
  const m: MissionRecord = { mission_id: "m-1", objective: OBJECTIVE, success_criteria: ["an aircraft leaving Changi is tracked for 10 minutes"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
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
const status = async () => ({ nodes: [{ node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m = missions()) => ({ missions: m, fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills: GEV })) });
const ctxOf = (): Promise<PlanContext> => missionPlan(deps(), { mission_id: "m-1" });

const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
/** What a planner that follows the new prompt answers for the owner's four steps: one plain line each, merged, no goal, no done-when blocks. */
const CHANGI_ANSWER = JSON.stringify({
  steps: [
    { ...on, instruction: "Open God Eye View at http://127.0.0.1:42003 and wait for the loading to complete", way_hint: "agent" },
    { ...on, instruction: "Zoom to Singapore Changi Airport", way_hint: { skill: "command:Show in gods eye view", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" } } },
    { ...on, instruction: "Type show live flights over Singapore and submit", way_hint: "agent" },
    { ...on, instruction: "Select any aircraft around Singapore and track it for 10 minutes", kind: "watch", every_s: 30, for_min: 10, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "@id" } } },
  ],
});

test("R161: the Changi objective gives about 4 plain steps; the card the owner reads is short, in the owner's style, naming a skill only where one is used", async (t) => {
  const m = missions();
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m), runTurn: async (r) => (prompts.push(r.prompt), { text: CHANGI_ANSWER }) }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(prompts.length, 1, "a short plan is not sent back for missing detail (no goal, no done_when, merged steps)");
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(steps.length, 4);

  // the real plan card in Agent Chat
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {}, now: () => new Date("2026-12-07T09:00:00Z") });
  const card = chat.postPlan({ mission_id: "m-1", revision: 1, title: "Changi flights", steps, machines: { n_eff: "trellis-m-effibit01" } });
  t.diagnostic(`owner-facing Changi plan card:\n${card.text}`);
  const lines = card.text.split("\n").filter((l) => l.trim() !== "");
  assert.ok(lines.length <= 6, `${lines.length} lines: ${card.text}`);
  assert.deepEqual(lines, [
    "Plan for Changi flights (4 steps; agents use a learned skill when one fits):",
    "Step 1: Open God Eye View at http://127.0.0.1:42003 and wait for the loading to complete",
    "Step 2: Zoom to Singapore Changi Airport (skill: Show in gods eye view)",
    "Step 3: Type show live flights over Singapore and submit",
    "Step 4: Select any aircraft around Singapore and track it for 10 minutes (skill: Get aircraft track)",
    "Approve to run, Change to revise, or Cancel to stop.",
  ]);
  assert.doesNotMatch(card.text, /Machine:|Done when|Goal:|Repeats:|No skill|No tested skill|way_hint|\{|minion:|n_eff|inputs/, "no blocks, ids or JSON by default");
  // the data the runner needs is still on the steps
  assert.equal(steps[1]!.assignee, "minion:n_eff");
  assert.deepEqual(steps[1]!.way_hint, { skill: "command:Show in gods eye view", inputs: { "area.place": "Singapore Changi Airport", "area.lat": "1.35", "area.lon": "103.99", "area.radius_km": "30" } });
  assert.equal(steps[3]!.kind, "watch");
  assert.equal(steps[3]!.for_min, 10);
  assert.equal(steps[0]!.done_when, steps[0]!.instruction, "an absent done_when is the step's own words (lenient)");
  // the detail still exists for an explicit ask
  assert.match(formatPlanDetail({ mission_id: "m-1", title: "Changi flights", steps, machines: { n_eff: "trellis-m-effibit01" } }, { full: true }), /1\. Open God Eye View.*\n   Machine: effibit01/);
});

test("R161: the planning prompt asks for a short plan of plain steps and 'use skill if available', not for detailed blocks", async () => {
  const prompt = planningPrompt(await ctxOf());
  assert.match(prompt, /write a SHORT plan the agents carry out, usually 3 to 6 steps, one plain line each/);
  assert.match(prompt, /Merge small actions that belong together into ONE step: open the app and wait for it to load; type something and submit it/);
  assert.match(prompt, /Never split typing and submitting into two steps/);
  assert.match(prompt, /Use skills if available/);
  assert.match(prompt, /do NOT choose the way, the app command or its inputs for the agent/);
  assert.match(prompt, /way_hint is optional/);
  assert.match(prompt, /general guideline of what to achieve in plain words, never a prescription of how/);
  assert.match(prompt, /done_when is optional: at most one loose sentence the agent can judge/);
  assert.match(prompt, /"kind":"watch"\) and say how long/);
  // the answer shape no longer asks for a goal; done_when is optional
  const shape = prompt.split("\n").find((l) => l.startsWith('{"steps"'))!;
  assert.ok(!shape.includes('"goal"'), shape);
  assert.match(shape, /"done_when":"<optional: one loose sentence/);
  assert.doesNotMatch(prompt, /For EVERY step pick|One action per step|must be detailed|No tested skill yet\.|Every step has: goal/);
  // the skills are still listed (working ones only)
  assert.match(prompt, /command "Show in gods eye view"/);
  assert.doesNotMatch(prompt, /Clear the map/);
});

test("R161: planQuality refuses nothing: a plan is a general guideline the agent works out; only real errors fail when the answer is read", async () => {
  const ctx = await ctxOf();
  const plan = (steps: unknown[]): PlanStep[] => {
    const p = parsePlanReply(JSON.stringify({ steps }), ctx);
    assert.ok(p.ok, p.ok ? "" : p.error);
    return p.steps;
  };
  const [open, zoom, type, track] = JSON.parse(CHANGI_ANSWER).steps as Array<Record<string, unknown>>;
  assert.equal(planQuality(plan([open, zoom, type, track]), ctx), undefined);
  // no way at all, a loose done_when, combined actions, a fitting skill not named, an empty input, no duration, a place left out: all taken
  const bare = [open, { ...zoom, way_hint: undefined }, { ...type, instruction: "Type, submit, then wait", done_when: "live flights are visible" }, { ...track, kind: "once", for_min: undefined, way_hint: undefined }];
  assert.equal(planQuality(plan(bare), ctx), undefined);
  assert.equal(planQuality(plan([{ ...zoom, instruction: "Show Singapore Changi Airport in gods eye view", way_hint: "agent" }]), ctx), undefined);
  assert.equal(planQuality(plan([{ ...zoom, way_hint: { skill: "command:Show in gods eye view", inputs: { pick: "x" } } }, { ...zoom, instruction: "Zoom to Paris" }]), ctx), undefined);
  // a hint whose inputs do not fit is dropped, not refused
  const odd = plan([{ ...zoom, way_hint: { skill: "command:Get aircraft track", inputs: { icao24: "" } } }]);
  assert.ok(odd.length === 1);
  // real errors: no steps, an app that is not the mission's
  assert.ok(!parsePlanReply(JSON.stringify({ steps: [] }), ctx).ok);
  assert.ok(!parsePlanReply(JSON.stringify({ steps: [{ ...zoom, app_origin: "http://elsewhere.test" }] }), ctx).ok);
  const unknown = parsePlanReply(JSON.stringify({ steps: [{ ...zoom, way_hint: { skill: "Teleport", inputs: {} } }] }), ctx);
  assert.ok(unknown.ok && unknown.steps[0]!.way_hint === undefined, "R172: a skill that does not exist drops the hint");
  // a repair after a real error does not ask for detail back
  const repair = (await import("./turn.ts")).repairPrompt("step 1: app_origin is required", CHANGI_ANSWER, ctx);
  assert.match(repair, /Do not add detail: steps stay short plain guidelines\./);
  assert.doesNotMatch(repair, /not detailed|more detail|one action per step/i);
});

test("R161: a step line names the skill only when a learned skill will be used, drops old planner marks, says how long a watch runs", () => {
  const base = { step_no: 1, assignee: "minion:n_eff" };
  assert.equal(planStepLine({ ...base, instruction: "Zoom to Singapore Changi Airport.", way_hint: { skill: "Show in gods eye view", inputs: {} } }, 1), "Step 1: Zoom to Singapore Changi Airport (skill: Show in gods eye view)");
  assert.equal(planStepLine({ ...base, step_no: 2, instruction: "Find one aircraft", way_hint: { skill: "command:Aircraft in area", inputs: {} } }, 2), "Step 2: Find one aircraft (skill: Aircraft in area)");
  assert.equal(planStepLine({ ...base, instruction: "Open the details panel. No tested skill yet.", way_hint: "agent" }, 1), "Step 1: Open the details panel");
  assert.equal(planStepLine({ ...base, instruction: "Open the details panel. No tested skill yet. May use: Open panel.", way_hint: "agent" }, 1), "Step 1: Open the details panel");
  assert.equal(planStepLine({ ...base, instruction: "Open the app", way_hint: "direct" }, 1), "Step 1: Open the app");
  assert.equal(planStepLine({ ...base, instruction: "Open the app" }, 1), "Step 1: Open the app");
  assert.equal(planStepLine({ ...base, instruction: "Follow that aircraft", kind: "watch", every_s: 30, for_min: 10 }, 1), "Step 1: Follow that aircraft for 10 min");
  assert.equal(planStepLine({ ...base, instruction: "Follow that aircraft for ten minutes", kind: "watch", for_min: 10 }, 1), "Step 1: Follow that aircraft for ten minutes");
  assert.equal(planStepLine({ ...base, instruction: "Clean up: close the apps this mission opened", way_hint: { skill: "x", inputs: {} } }, 1), "Step 1: Clean up: close the apps this mission opened");
});
