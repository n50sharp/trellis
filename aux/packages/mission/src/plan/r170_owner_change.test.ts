// R170 (Cheng 8 Dec 2026, v1.0.14, Test M2, verbatim): "Another issue, I cannot modify the plan. It revert back to the old one."
// The owner pressed Change with "Step 2: use Go to Singapore Changi Airport"; the mission text got "Owner change: ..." but the planner reads
// the mission's OBJECTIVE (set apart from the text), so it never saw the change, and the re-plan came back with the old step 2
// ("Put Singapore Changi Airport in view ... (skill: Type [place] into the app's location search box...)").
// Here: the exact case with the REAL planner code (prompt, parse, owner-change step) and a fake planner that answers the OLD step 2.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createChatApprovals } from "../assist/approvals.ts";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type MissionRecord, type MissionsPort } from "./parse.ts";
import { ownerChangesOf, stepOfChange } from "./owner_change.ts";
import { planMission, planningPrompt, type PlanStep } from "./turn.ts";

const APP = "http://127.0.0.1:42003";
const OBJECTIVE = "Identify any aircraft around Singapore Changi Airport and track the aircraft for 10 mins.";
const TYPE_SKILL = "Type [place] into the app's location search box, without submitting";

const SKILLS: AbilitySkill[] = [
  { name: TYPE_SKILL, inputs: ["place"], goal: "The search box holds the place", status: "working", way: "clicks" },
  { name: "Zoom to place", inputs: ["place"], goal: "The map zooms to the place", status: "working", way: "clicks" },
  { name: "Turn on live flights", inputs: [], goal: "Live Flights is ON", status: "working", way: "clicks" },
];

function missions(text: string, lessons = false): MissionsPort & { planned: Array<Record<string, unknown>> } {
  void lessons;
  const m: MissionRecord = { mission_id: "m-1", text, objective: OBJECTIVE, success_criteria: ["an aircraft is tracked"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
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
const status = async () => ({ nodes: [{ node_id: "n_loc", name: "n-local", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] }], health: [] });
const deps = (m: MissionsPort, extra: Record<string, unknown> = {}) => ({ missions: m, fleetStatus: status, log: () => {}, appAbilities: collectAppAbilities(async () => ({ skills: SKILLS })), ...extra });

const on = { assignee: "minion:n_loc", app_origin: APP, criterion_refs: [1] };
const typeHint = { skill: TYPE_SKILL, inputs: { place: "Singapore Changi Airport" } };
/** What the planner answers when it ignores the change: the OLD plan, step 2 with the Type skill. */
const OLD_PLAN = JSON.stringify({
  steps: [
    { ...on, instruction: "Open the God's Eye View app and wait for it to load", way_hint: "agent" },
    { ...on, instruction: "Put Singapore Changi Airport in view on the map", way_hint: typeHint },
    { ...on, instruction: "Turn the Live Flights layer on", way_hint: { skill: "Turn on live flights", inputs: {} } },
    { ...on, instruction: "Select an aircraft and track it for 10 minutes", kind: "watch", every_s: 30, for_min: 10, way_hint: "agent" },
  ],
});
const text = (change: string) => `Track flights around Changi.\n\nOwner change: ${change}`;
const plan = async (changeText: string, answer = OLD_PLAN, extra: Record<string, unknown> = {}) => {
  const m = missions(changeText);
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m, extra), runTurn: async (r: { prompt: string }) => (prompts.push(r.prompt), { text: answer }) } as never, "m-1");
  return { out, prompts, steps: (out as { steps: PlanStep[] }).steps };
};
const skillOf = (s: PlanStep): string => (s.way_hint && typeof s.way_hint === "object" ? s.way_hint.skill : "");

test("R170: the exact Test M2 case: the planner answers the old step 2 with the Type skill; the new plan has the owner's step 2 and no Type skill", async () => {
  const { out, prompts, steps } = await plan(text("Step 2: use Go to Singapore Changi Airport"));
  assert.equal(out.state, "planned");
  assert.match(steps[1]!.instruction, /Go to Singapore Changi Airport/);
  assert.doesNotMatch(steps[1]!.instruction, /in view/);
  assert.equal(skillOf(steps[1]!), "", "the Type skill the owner did not name is dropped from the step they changed");
  // the other steps are what the planner said
  assert.equal(skillOf(steps[2]!), "Turn on live flights");
  assert.equal(steps.length, 4);
  // the owner's change leads the prompt, above the objective, the skills and the lessons
  const p = prompts[0]!;
  assert.match(p, /The owner changed the plan; these override everything else/);
  assert.match(p, /Step 2: use Go to Singapore Changi Airport/);
  assert.ok(p.indexOf("The owner changed the plan") < p.indexOf("Objective:"));
  assert.ok(p.indexOf("The owner changed the plan") < p.indexOf("Apps' abilities"));
});

test("R170: a change that names a skill keeps that skill on that step", async () => {
  const { steps } = await plan(text(`Step 2: use the skill ${TYPE_SKILL} for the place`));
  assert.equal(skillOf(steps[1]!), TYPE_SKILL, "the owner named it, so the planner's hint stays");
  const second = await plan(text("use Zoom to place for step 2"), JSON.stringify({ steps: JSON.parse(OLD_PLAN).steps.map((s: { way_hint: unknown }, i: number) => (i === 1 ? { ...s, way_hint: { skill: "Zoom to place", inputs: { place: "Singapore Changi Airport" } } } : s)) }));
  assert.equal(skillOf(second.steps[1]!), "Zoom to place");
  assert.match(second.steps[1]!.instruction, /Zoom/i);
});

test("R170: a planner that already did what the owner said keeps its wording; an old hint the owner did not name is still dropped", async () => {
  const done = JSON.stringify({ steps: JSON.parse(OLD_PLAN).steps.map((s: Record<string, unknown>, i: number) => (i === 1 ? { ...s, instruction: "Go to Singapore Changi Airport" } : s)) });
  const { steps } = await plan(text("Step 2: use Go to Singapore Changi Airport"), done);
  assert.equal(steps[1]!.instruction, "Go to Singapore Changi Airport");
  assert.equal(skillOf(steps[1]!), "");
});

test("R170: planner lessons and the rerun hint do not put the old skill back on the step the owner changed", async () => {
  const lessons = () => [
    {
      app: APP,
      app_name: "God's Eye View",
      lessons: [{ id: "l1", kind: "way", goal: "Put Singapore Changi Airport in view", way: { kind: "skill", name: TYPE_SKILL, inputs: { place: "Singapore Changi Airport" } }, worked: 3, failed: 0, fails_in_row: 0, updated_at: "2026-12-07T00:00:00Z" }],
    },
  ];
  const m = missions(text("Step 2: use Go to Singapore Changi Airport"));
  const prompts: string[] = [];
  const out = await planMission({ ...deps(m, { plannerLessons: lessons, runOf: () => 2 }), runTurn: async (r: { prompt: string }) => (prompts.push(r.prompt), { text: OLD_PLAN }) } as never, "m-1");
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.match(steps[1]!.instruction, /Go to Singapore Changi Airport/);
  assert.equal(skillOf(steps[1]!), "");
  assert.ok(prompts[0]!.indexOf("The owner changed the plan") < prompts[0]!.indexOf("What earlier missions taught you"));
});

test("R170: a refused first answer and a repair that brings the old skill back (keepFirstSkills) cannot re-add it to the changed step", async () => {
  const m = missions(text("Step 2: use Go to Singapore Changi Airport"));
  const answers = ["not json at all", OLD_PLAN];
  const out = await planMission({ ...deps(m), runTurn: async () => ({ text: answers.shift()! }) } as never, "m-1");
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.match(steps[1]!.instruction, /Go to Singapore Changi Airport/);
  assert.equal(skillOf(steps[1]!), "");
});

test("R170: a change with no step number goes to the prompt, never guessed into a step in code", async () => {
  const { steps, prompts } = await plan(text("also zoom to Singapore first"));
  assert.match(prompts[0]!, /also zoom to Singapore first/);
  assert.match(prompts[0]!, /no step number/i);
  assert.equal(steps[1]!.instruction, "Put Singapore Changi Airport in view on the map");
  // R171: the skill that types without submitting never stays on a place step (the owner did not name it); before R171 it stayed here
  assert.equal(skillOf(steps[1]!), "");
});

test("R170: the owner's changes are read from the mission text, in order, and the step they name", () => {
  const t = "Track flights.\n\nOwner change: Step 2: use Go to Singapore Changi Airport\n\nOwner change: type enter after step 3";
  assert.deepEqual(ownerChangesOf(t), ["Step 2: use Go to Singapore Changi Airport", "type enter after step 3"]);
  assert.deepEqual(ownerChangesOf("no change here"), []);
  assert.deepEqual(stepOfChange("Step 2: use Go to Singapore Changi Airport"), { step: 2, words: "Go to Singapore Changi Airport" });
  assert.deepEqual(stepOfChange("use zoom for step 2"), { step: 2, words: "use zoom" });
  assert.equal(stepOfChange("type enter after step 3"), undefined, "an added step is the planner's work");
  assert.equal(stepOfChange("also zoom to Singapore first"), undefined);
});

test("R170: the plan card starts with \"Changed as you asked\" and shows the owner's words on that step", async () => {
  const m = missions(text("Step 2: use Go to Singapore Changi Airport"));
  const out = await planMission({ ...deps(m), runTurn: async () => ({ text: OLD_PLAN }) } as never, "m-1");
  const steps = (out as { steps: PlanStep[] }).steps;
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {} });
  const msg = chat.postPlan({ mission_id: "m-1", revision: 1, title: "Changi", steps, changes: ownerChangesOf(text("Step 2: use Go to Singapore Changi Airport")) });
  assert.match(msg.text, /^Changed as you asked: Step 2: use Go to Singapore Changi Airport/);
  assert.match(msg.approval.summary, /^Changed as you asked: Step 2: use Go to Singapore Changi Airport/);
  assert.match(msg.approval.summary, /Step 2: Go to Singapore Changi Airport\n/);
  assert.doesNotMatch(msg.approval.summary, /Type \[place\]/);
  // a card with no change has no such line
  const plain = chat.postPlan({ mission_id: "m-2", revision: 1, title: "Changi", steps });
  assert.doesNotMatch(plain.approval.summary, /Changed as you asked/);
});

test("R170: the planning context carries the changes, from the text even when the objective is set apart", async () => {
  const m = missions(text("Step 2: use Go to Singapore Changi Airport"));
  const ctx = await missionPlan(deps(m), { mission_id: "m-1" });
  assert.deepEqual(ctx.owner_changes, ["Step 2: use Go to Singapore Changi Airport"]);
  assert.match(planningPrompt(ctx), /The owner changed the plan; these override everything else/);
  const none = await missionPlan(deps(missions("Track flights.")), { mission_id: "m-1" });
  assert.equal(none.owner_changes, undefined);
  assert.doesNotMatch(planningPrompt(none), /The owner changed the plan/);
});
