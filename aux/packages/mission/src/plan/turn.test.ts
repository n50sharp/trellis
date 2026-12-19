// Planner JSON `gaps` are passed to onPlanGap after the plan is stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planGaps } from "./turn.ts";

test("planGaps reads gaps: [{step, need}] and ignores junk", () => {
  assert.deepEqual(planGaps(JSON.stringify({ steps: [], gaps: [{ step: 2, need: "drive app" }, { need: " " }, 5] })), [{ step: 2, need: "drive app" }]);
  assert.deepEqual(planGaps("{not json"), []);
  assert.deepEqual(planGaps(JSON.stringify({ steps: [] })), []);
});

// v1.3.2 k62f (docs/v1.3.2/k62a-reply-compare.md V8): a plain question with no app is planned as ONE chat-only answer step.
// M-A4-r1 and M-A4-r2 (objective below, apps []) stayed draft: the planner put an OSIRIS step in, then the plan was refused with
// "step 1 uses http://127.0.0.1:3000 which is not in the mission's apps". The test double below is the mission record of M-A4-r1
// (docs/v1.3.2/k62a/run-20261217T220638Z/M-A4-r1.mission.json: objective, apps [], machines ["NGOM-RYZEN5800X"]).
import { chatOnlyStep } from "../runner/steps.ts";
import { planMission, planningPrompt, type PlanStep, type RunTurnFn } from "./turn.ts";
import { missionPlan, type MissionRecord, type MissionsPort } from "./parse.ts";

const QUESTION = "Compare driving, cycling and walking for a 5 km trip in a city: time, cost and effort.";
const OSIRIS = "http://127.0.0.1:3000";

function missions(apps: string[], objective = QUESTION, machines = ["NGOM-RYZEN5800X"]): MissionsPort & { planned: Array<Record<string, unknown>>; state: () => string } {
  const m: MissionRecord = { mission_id: "m-1", objective, success_criteria: [], apps, machines, constraints: [], state: "draft", plan_revision: 0 };
  const self = {
    planned: [] as Array<Record<string, unknown>>,
    state: () => m.state,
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
// The Ryzen machine the mission was pinned to. Its open OSIRIS tab in pane_apps is a GUESS about the live state (the mission record
// does not hold the fleet status): it is the only place a machine's app address can reach the prompt of a mission with no app.
const status = async (): Promise<unknown> => ({
  nodes: [{ node_id: "n_ryzen", name: "NGOM-RYZEN5800X", state: "active", scopes: ["work"], capabilities: ["web", "pane"], pane_apps: [OSIRIS] }],
  health: [],
});
const deps = (m: ReturnType<typeof missions>, runTurn: RunTurnFn) => ({ missions: m, fleetStatus: status, log: () => {}, runTurn });
const noTurn: RunTurnFn = async () => {
  throw new Error("no planner turn expected");
};

test("k62f step 2: the prompt of M-A4-r1 rebuilt: the only line with an app address is the machine's pane_apps", async (t) => {
  const prompt = planningPrompt(await missionPlan(deps(missions([]), noTurn), { mission_id: "m-1" }));
  t.diagnostic(`planner prompt rebuilt for M-A4-r1:\n${prompt}`);
  const withAddress = prompt.split("\n").filter((l) => l.includes("127.0.0.1"));
  assert.equal(withAddress.length, 1, withAddress.join("\n"));
  assert.match(withAddress[0]!, /^ {2}minion:n_ryzen .*pane_apps=\[http:\/\/127\.0\.0\.1:3000\]/);
  assert.match(prompt, /Allowed apps \(app_origin must be one of these\): \(none\)/);
});

test("k62f: a no-app question plans ONE chat-only answer step even when the planner answers with an app step (red on main: draft)", async () => {
  const m = missions([]);
  const turns: string[] = [];
  const osirisAnswer = JSON.stringify({ steps: [{ instruction: "Open OSIRIS and wait for the map to load", assignee: "minion:n_ryzen", app_origin: OSIRIS, criterion_refs: [] }] });
  const out = await planMission(deps(m, async (r) => (turns.push(r.prompt), { text: osirisAnswer })), "m-1");
  assert.equal(out.state, "planned", JSON.stringify(out));
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(steps.length, 1);
  const s = steps[0]!;
  assert.equal(s.instruction, QUESTION, "the wording is the objective as written");
  assert.equal(s.assignee, "minion:n_ryzen");
  assert.equal(s.app_origin, "", "no app address");
  assert.equal(s.kind, "once");
  assert.ok(chatOnlyStep({ instruction: s.instruction, goal: s.goal ?? s.instruction, done_when: s.done_when ?? s.instruction, kind: s.kind ?? "once" }), "the runner reads it as a chat-only step");
  assert.doesNotMatch(JSON.stringify(m.planned), /127\.0\.0\.1|OSIRIS/i);
  assert.equal(m.state(), "planned");
  assert.equal(turns.length, 1, "one planner turn, then the answer step is made in code (no second turn)");
});

test("k62f: the planning turn of a no-app question names no app address and asks for one answer step", async () => {
  const m = missions([]);
  const prompts: string[] = [];
  const answer = JSON.stringify({ steps: [{ instruction: QUESTION, assignee: "minion:n_ryzen", done_when: "the answer is posted in the chat" }] });
  const out = await planMission(deps(m, async (r) => (prompts.push(r.prompt), { text: answer })), "m-1");
  assert.equal(out.state, "planned", JSON.stringify(out));
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0]!, /127\.0\.0\.1|pane_apps/);
  assert.match(prompts[0]!, new RegExp(QUESTION.slice(0, 40)));
  assert.match(prompts[0]!, /exactly ONE step/);
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.app_origin, "");
});

test("k62f: a planner that answers a no-app question with several steps still gets one answer step, never a draft", async () => {
  const text = JSON.stringify({ steps: [{ instruction: "Look up driving times", assignee: "minion:n_ryzen" }, { instruction: "Look up cycling times", assignee: "minion:n_ryzen" }] });
  const out = await planMission(deps(missions([]), async () => ({ text })), "m-1");
  assert.equal(out.state, "planned", JSON.stringify(out));
  assert.deepEqual((out as { steps: PlanStep[] }).steps.map((s) => s.instruction), [QUESTION]);
});

test("k62f: a planner that answers a no-app question with garbage still gets ONE stricter retry, then fails with the invalid-JSON line (D32)", async () => {
  const m = missions([]);
  const prompts: string[] = [];
  const out = await planMission(deps(m, async (r) => (prompts.push(r.prompt), { text: "Sorry, I cannot plan that right now." })), "m-1");
  assert.equal(prompts.length, 2, "one planning turn and one stricter retry");
  assert.match(prompts[1]!, /refused: invalid JSON: no JSON object in the answer/);
  assert.doesNotMatch(prompts[1]!, /app_origin|127\.0\.0\.1/, "the retry names no app either");
  assert.equal(out.state, "draft", JSON.stringify(out));
  assert.equal((out as { said: string }).said, "I could not plan this mission: invalid JSON: no JSON object in the answer.");
  assert.equal(m.planned.length, 0);
  assert.equal(m.state(), "draft");
});

test("k62f: junk first, a good answer on the retry: the answer step is planned", async () => {
  const answers = ["not json", JSON.stringify({ steps: [{ instruction: QUESTION, assignee: "minion:n_ryzen" }] })];
  const out = await planMission(deps(missions([]), async () => ({ text: answers.shift()! })), "m-1");
  assert.equal(out.state, "planned", JSON.stringify(out));
  assert.deepEqual((out as { steps: PlanStep[] }).steps.map((s) => s.instruction), [QUESTION]);
});

test("k62f: a no-app question with no machine online is a plain draft, not an answer step nobody can run", async () => {
  const d = { ...deps(missions([], QUESTION, []), async () => ({ text: JSON.stringify({ steps: [{ instruction: QUESTION, assignee: "minion:none" }] }) })), fleetStatus: async () => ({ nodes: [], health: [] }) };
  const out = await planMission(d, "m-1");
  assert.equal(out.state, "draft");
  assert.equal((out as { said: string }).said, "I could not plan this mission: a step needs a machine that is not online.");
});

test("k62f unchanged: a mission whose apps hold OSIRIS still gets its app steps and its full prompt", async () => {
  const m = missions([OSIRIS], "Open OSIRIS and show the map");
  const prompts: string[] = [];
  const answer = JSON.stringify({ steps: [{ instruction: "Open OSIRIS and wait for the map to load", assignee: "minion:n_ryzen", app_origin: OSIRIS, criterion_refs: [] }] });
  const out = await planMission(deps(m, async (r) => (prompts.push(r.prompt), { text: answer })), "m-1");
  assert.equal(out.state, "planned", JSON.stringify(out));
  const steps = (out as { steps: PlanStep[] }).steps;
  assert.equal(steps.length, 1);
  assert.equal(steps[0]!.app_origin, OSIRIS);
  assert.match(prompts[0]!, /Plan style: write a SHORT plan/);
  assert.match(prompts[0]!, /pane_apps=\[http:\/\/127\.0\.0\.1:3000\]/);
});
