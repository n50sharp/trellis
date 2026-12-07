// R147 review follow-ups: (a) keepFirstSkills by words, (b) chat approvals trim keeps pending, (c) machine names that are plain words,
// (d) the Mission page's plan steps (projectKanban), and planStepLines still printing the same lines.
// R161: the (d) steps also carry the short `line` the page shows by default; the last test reads the full form (formatPlanDetail { full: true }).
import { test } from "node:test";
import assert from "node:assert/strict";
import { collectAppAbilities, type AbilitySkill } from "./abilities.ts";
import { missionPlan, type PlanContext, type MissionRecord, type MissionsPort } from "./parse.ts";
import { keepFirstSkills, namedOnlineMinions, parsePlanReply } from "./turn.ts";
import { formatPlanDetail } from "./plan_words.ts";
import { createChatApprovals } from "../assist/approvals.ts";
import { projectKanban, type KanbanEvent } from "../kanban/project.ts";

const APP = "http://127.0.0.1:42003";
const CARD: AbilitySkill[] = [
  { name: "Search and fly to a place", inputs: ["place"], goal: "The map flies to [place]", status: "working", way: "address" },
  { name: "Turn on live flight", inputs: [], goal: "The Live Flights layer switch says ON", status: "working", way: "clicks" },
];
function ctxOf(objective: string, nodes: unknown[]): Promise<PlanContext> {
  const m: MissionRecord = { mission_id: "m-1", objective, success_criteria: ["x"], apps: [APP], constraints: [], state: "draft", plan_revision: 0 };
  const missions = { get: () => ({ mission: { ...m }, tasks: [] }), async transition() {}, async record() {}, async say() {} } as unknown as MissionsPort;
  return missionPlan({ missions, fleetStatus: async () => ({ nodes, health: [] }), appAbilities: collectAppAbilities(async () => ({ skills: CARD })) } as never, { mission_id: "m-1" });
}
const eff = { node_id: "n_eff", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] };
const on = { assignee: "minion:n_eff", app_origin: APP, criterion_refs: [1] };
const hint = (skill: string, inputs: Record<string, unknown> = {}) => JSON.stringify({ skill, inputs });
const skillOf = (s: { way_hint?: unknown }): unknown => (s.way_hint && typeof s.way_hint === "object" ? (s.way_hint as { skill: string }).skill : s.way_hint);

const FIRST = JSON.stringify({
  steps: [
    { ...on, instruction: "Fly the map to Changi", way_hint: hint("Search and fly to a place", { place: "Changi" }) },
    { ...on, instruction: "Switch the Live Flights layer on", way_hint: hint("Turn on live flight") },
  ],
});

test("(a) a repair that keeps the same words but swaps the order keeps each step's own skill", async () => {
  const ctx = await ctxOf("Track a flight", [eff]);
  const repaired = parsePlanReply(JSON.stringify({ steps: [{ ...on, instruction: "Switch the Live Flights layer on", way_hint: "direct" }, { ...on, instruction: "Fly the map to Changi", way_hint: "direct" }] }), ctx);
  assert.ok(repaired.ok);
  const kept = keepFirstSkills(repaired.steps, FIRST, ctx);
  assert.equal(skillOf(kept[0]!), "Turn on live flight");
  assert.equal(skillOf(kept[1]!), "Search and fly to a place");
  assert.deepEqual((kept[1]!.way_hint as { inputs: unknown }).inputs, { place: "Changi" });
});

test("(a) a repaired step whose words fit no first-answer skill stays direct", async () => {
  const ctx = await ctxOf("Track a flight", [eff]);
  const repaired = parsePlanReply(JSON.stringify({ steps: [{ ...on, instruction: "Write the findings into a short note", way_hint: "direct" }] }), ctx);
  assert.ok(repaired.ok);
  const kept = keepFirstSkills(repaired.steps, FIRST, ctx);
  assert.equal(skillOf(kept[0]!), "direct");
});

const pendingNotice = (id: string) => ({ request_id: id, state: "pending" as const, pane_id: "p-1", step: 1, kind: "click", label: "click", summary: `click ${id}`, wait_ms: 60000, deadline: Date.now() + 60000 });

test("(b) over max, the closed non-plan card goes; the approved plan and the new pending card stay", async () => {
  const chat = createChatApprovals({ max: 2, now: () => new Date("2026-12-07T01:00:00Z") });
  chat.notice({ ...pendingNotice("c-1"), state: "approved" });
  chat.postPlan({ mission_id: "m-1", revision: 1, title: "M1", steps: [{ step_no: 1, instruction: "Do it", assignee: "minion:n-local" }] });
  await chat.decide("plan:m-1:r1", "approve", "cheng");
  chat.notice(pendingNotice("p-new"));
  const ids = chat.messages().map((m) => m.approval.request_id);
  assert.deepEqual(ids.sort(), ["p-new", "plan:m-1:r1"].sort());
});

test("(b) all pending over max: nothing is dropped", () => {
  const chat = createChatApprovals({ max: 2, now: () => new Date("2026-12-07T01:00:00Z") });
  for (const id of ["a", "b", "c", "d"]) chat.notice(pendingNotice(id));
  assert.equal(chat.messages().length, 4);
  assert.ok(chat.messages().every((m) => m.approval.state === "pending"));
});

test("(c) a machine name that is a plain word only counts after 'on' / 'machine'; a name with a digit counts anywhere", async () => {
  const nodes = [
    { node_id: "n_a", name: "trellis-m-web", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] },
    { node_id: "n_b", name: "trellis-m-effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] },
  ];
  const ids = async (objective: string) => namedOnlineMinions(await ctxOf(objective, nodes)).map((m) => m.node_id);
  assert.deepEqual(await ids("Open the web app and read the map"), []);
  assert.deepEqual(await ids("Run it on effibit01"), ["n_b"]);
  assert.deepEqual(await ids("Open effibit01 and look"), ["n_b"]);
  assert.deepEqual(await ids("Run it on web"), ["n_a"]);
  assert.deepEqual(await ids("use machine web"), ["n_a"]);
  assert.deepEqual(await ids("Run it on the machine web"), ["n_a"]);
});

let seq = 0;
const ev = (kind: string, payload: Record<string, unknown>): KanbanEvent => ({ seq: ++seq, event_id: `e${seq}`, kind, ts: "2026-12-07T01:00:00Z", payload });
const app = { app_id: "app-a", name: "Example app", source: "web", origin: "https://app.example" };
const STEPS_META = [
  { step_no: 1, instruction: "Put Changi in view", goal: "the map shows Changi", done_when: "The map shows Changi", kind: "once", way_hint: { skill: "Search and fly to a place", inputs: { place: "Changi" } } },
  { step_no: 2, instruction: "Read the callsign", done_when: "The callsign is written down", kind: "once", way_hint: "direct" },
];
const cards = (events: KanbanEvent[]) => Object.values(projectKanban(events, "M1", { now: () => Date.parse("2026-12-07T01:00:05Z") }).columns).flat();

test("(d) a task_assigned body with steps_meta (JSON string or object) gives the card its plan steps", () => {
  for (const body of [JSON.stringify({ steps_meta: STEPS_META }), { steps_meta: STEPS_META }]) {
    const [card] = cards([ev("task_assigned", { task_id: "t1", title: "plan", assignee: "minion:m1", mission_id: "M1", app, body })]);
    const steps = (card as { steps?: Array<{ step_no: number; way: string; done_when: string; instruction: string }> }).steps;
    assert.ok(steps && steps.length === 2, JSON.stringify(steps));
    assert.equal(steps[0]!.step_no, 1);
    assert.match(steps[0]!.way, /Search and fly to a place/);
    assert.match(steps[0]!.way, /place: Changi/);
    assert.equal(steps[0]!.done_when, "The map shows Changi");
    assert.match(steps[1]!.way, /^No skill/);
    assert.equal(steps[1]!.instruction, "Read the callsign");
    // R161: the short line the Mission page shows by default
    assert.deepEqual(steps.map((x) => (x as { line?: string }).line), ["Step 1: Put Changi in view (skill: Search and fly to a place)", "Step 2: Read the callsign"]);
  }
});

test("(d) a task_assigned without steps_meta has no steps", () => {
  for (const body of [undefined, JSON.stringify({ note: "x" }), "not json"]) {
    const [card] = cards([ev("task_assigned", { task_id: "t1", title: "plan", assignee: "minion:m1", mission_id: "M1", app, ...(body === undefined ? {} : { body }) })]);
    assert.equal((card as { steps?: unknown }).steps, undefined);
  }
});

// R161: formatPlanDetail is short by default now (one line per step); this R147 check reads the full form, asked for with { full: true }
test("planStepLines output is unchanged: Skill line and Done when still print (full form)", () => {
  const text = formatPlanDetail({ mission_id: "m-1", title: "T", steps: [{ step_no: 1, instruction: "Put Changi in view", assignee: "minion:n_eff", app_origin: APP, done_when: "the map shows Changi", kind: "once", way_hint: { skill: "Search and fly to a place", inputs: { place: "Changi" } } }] }, { full: true });
  assert.match(text, /1\. Put Changi in view\n   Machine: .*\n   Skill: "Search and fly to a place" with place: Changi\.\n   Done when: the map shows Changi$/);
});
