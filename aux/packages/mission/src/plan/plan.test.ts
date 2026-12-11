// T104 tests: plan from a fake agent reply, repair then blocked, cap hit -> blocked, edit then start creates
// tasks once (twice = same ids), foreign app_origin refused. Fake mission store, fake E31 queue, fake agent.
import assert from "node:assert/strict";
import { test } from "node:test";

import { onlineMinions } from "./parse.ts";
import {
  missionPlan,
  missionStart,
  planEdit,
  planMission,
  type MissionRecord,
  type MissionStepRow,
  type MissionsPort,
  type TasksPort,
  type TurnReply,
} from "./index.ts";

const APP = "https://app.example.test";

function fakeMissions(): MissionsPort & { m: MissionRecord; rows: MissionStepRow[]; kinds: string[] } {
  const m: MissionRecord = {
    mission_id: "m-1",
    text: "watch the area",
    objective: "Watch the harbour for new ships",
    success_criteria: ["report each new ship", "no false alarms"],
    scope: "harbour only",
    apps: [APP, { app_id: "notes", source: "desktop", command: "notes-app" }],
    time_window: null,
    constraints: ["read only"],
    interests: [],
    state: "draft",
    plan_revision: 0,
  };
  const self = {
    m,
    rows: [] as MissionStepRow[],
    kinds: [] as string[],
    get: () => ({ mission: { ...m }, tasks: self.rows.map((r) => ({ ...r })) }),
    async transition(p: { to: string }) {
      self.kinds.push(`state:${m.state}->${p.to}`);
      m.state = p.to;
    },
    async record(kind: string, p: Record<string, unknown>) {
      self.kinds.push(kind);
      if (kind !== "mission_planned") return;
      m.plan_revision = p.revision as number;
      self.rows = (p.steps as Record<string, unknown>[]).map((s) => ({
        step_no: s.step_no as number,
        task_id: (s.task_id as string) ?? null,
        assignee: s.assignee as string,
        app_origin: (s.app_origin as string) ?? null,
        app_id: (s.app_id as string) ?? null,
        instruction: s.instruction as string,
        criterion_refs: s.criterion_refs as number[],
      }));
    },
  };
  return self;
}

function fakeTasks(): TasksPort & { created: Record<string, unknown>[] } {
  const byKey = new Map<string, string>();
  const self = {
    created: [] as Record<string, unknown>[],
    async create(p: Parameters<TasksPort["create"]>[0]) {
      const had = byKey.get(p.idempotency_key);
      if (had) return { task: { task_id: had }, created: false };
      const id = `t-${byKey.size + 1}`;
      byKey.set(p.idempotency_key, id);
      self.created.push({ ...p, task_id: id });
      return { task: { task_id: id }, created: true };
    },
  };
  return self;
}

const status = async () => ({
  nodes: [
    { node_id: "n1", state: "active", scopes: ["view", "work"], capabilities: ["web"], pane_apps: [APP] },
    { node_id: "n3", state: "active", scopes: ["view"], capabilities: ["web"], pane_apps: [APP] },
    { node_id: "n2", state: "revoked" },
  ],
  health: [{ node_id: "n1", state: "online", info: {} }],
});

const goodPlan = JSON.stringify({
  steps: [
    { instruction: "Open the map and list ships", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] },
    { instruction: "Write the notes", assignee: "capability:desktop", app_origin: "notes", criterion_refs: [2] },
  ],
});

function agent(replies: (TurnReply | Error)[]) {
  const prompts: string[] = [];
  return {
    prompts,
    runTurn: async (r: { prompt: string }) => {
      prompts.push(r.prompt);
      const next = replies.shift();
      if (!next) throw new Error("unexpected extra turn");
      if (next instanceof Error) throw next;
      return next;
    },
  };
}

test("mission.plan returns the mission fields and the online minions", async () => {
  const missions = fakeMissions();
  const ctx = await missionPlan({ missions, fleetStatus: status }, { mission_id: "m-1" });
  assert.equal(ctx.mission.objective, "Watch the harbour for new ships");
  assert.deepEqual(ctx.allowed_apps, [APP, "notes"]);
  assert.deepEqual(ctx.minions, [{ node_id: "n1", capabilities: ["web"], pane_apps: [APP] }]);
});

test("plan from a fake agent reply: mission_planned then planned", async () => {
  const missions = fakeMissions();
  const a = agent([{ text: "Here is the plan:\n```json\n" + goodPlan + "\n```" }]);
  const out = await planMission({ missions, fleetStatus: status, runTurn: a.runTurn, planned_by: "agent:ov" }, "m-1");
  assert.equal(out.state, "planned");
  assert.equal(a.prompts.length, 1);
  assert.match(a.prompts[0]!, /Watch the harbour/);
  assert.match(a.prompts[0]!, /minion:n1/);
  assert.match(a.prompts[0]!, new RegExp(`Allowed apps.*${APP.replace(/[.]/g, "\\.")}`));
  assert.deepEqual(missions.kinds, ["mission_planned", "state:draft->planned"]);
  assert.equal(missions.rows.length, 2);
  assert.equal(missions.rows[1]!.app_id, "notes");
});

test("invalid JSON gets one repair turn, then blocked", async () => {
  const missions = fakeMissions();
  const a = agent([{ text: "I think we should look at ships" }, { text: "{not json" }]);
  const out = await planMission({ missions, fleetStatus: status, runTurn: a.runTurn }, "m-1");
  assert.equal(out.state, "draft");
  assert.match((out as { reason: string }).reason, /^plan_invalid: invalid JSON/);
  assert.equal(a.prompts.length, 2);
  assert.match(a.prompts[1]!, /refused/);
  assert.deepEqual(missions.kinds, ["mission_updated"]);
});

test("foreign app_origin is refused; the repair turn fixes it", async () => {
  const missions = fakeMissions();
  const foreign = JSON.stringify({ steps: [{ instruction: "x", assignee: "minion:n1", app_origin: "https://other.test" }] });
  const a = agent([{ text: foreign }, { text: goodPlan }]);
  const out = await planMission({ missions, fleetStatus: status, runTurn: a.runTurn }, "m-1");
  assert.equal(out.state, "planned");
  assert.match(a.prompts[1]!, /https:\/\/other\.test is not one of the mission's apps/);
});

test("an E20 cap hit blocks the mission with the reason, no retry", async () => {
  const missions = fakeMissions();
  const capErr = Object.assign(new Error("E_CAP_REACHED tool_calls cap (20) reached"), { code: "E_CAP_REACHED" });
  const a = agent([capErr]);
  const out = await planMission({ missions, fleetStatus: status, runTurn: a.runTurn }, "m-1");
  assert.equal(out.state, "draft");
  assert.equal((out as { reason: string }).reason, "cap_reached: E_CAP_REACHED tool_calls cap (20) reached");
  assert.equal(a.prompts.length, 1);
});

test("edit then start creates the tasks once; start twice returns the same ids", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  const a = agent([{ text: goodPlan }]);
  const deps = { missions, fleetStatus: status, runTurn: a.runTurn, tasks };
  await planMission(deps, "m-1");

  await assert.rejects(
    planEdit(deps, { mission_id: "m-1", steps: [{ instruction: "y", assignee: "capability:web", app_origin: "https://evil.test", criterion_refs: [] }] }),
    /not one of the mission's apps/,
  );
  const edited = await planEdit(deps, {
    mission_id: "m-1",
    by: "human:owner",
    steps: [
      { instruction: "List ships", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] },
      { instruction: "Check alarms", assignee: "capability:web", app_origin: APP, criterion_refs: [2] },
      { instruction: "Write notes", assignee: "capability:desktop", app_origin: "notes", criterion_refs: [1, 2] },
    ],
  });
  assert.equal(edited.revision, 2);

  const first = await missionStart(deps, { mission_id: "m-1", by: "human:owner" });
  assert.equal(missions.m.state, "running");
  assert.deepEqual(first.steps.map((s) => s.task_id), ["t-1", "t-2", "t-3"]);
  assert.equal(tasks.created.length, 3);
  const t1 = tasks.created[0]!;
  assert.equal(t1.idempotency_key, "m-1/1");
  assert.equal(t1.mission_id, "m-1");
  assert.equal(t1.assignee, "minion:n1");
  assert.deepEqual(JSON.parse(t1.body as string), { mission_id: "m-1", mission_name: "Watch the harbour for new ships", app_origin: APP, instruction: "List ships" });
  assert.deepEqual(missions.rows.map((r) => r.task_id), ["t-1", "t-2", "t-3"]);

  const second = await missionStart(deps, { mission_id: "m-1" });
  assert.deepEqual(second.steps.map((s) => s.task_id), ["t-1", "t-2", "t-3"]);
  assert.ok(second.steps.every((s) => !s.created));
  assert.equal(tasks.created.length, 3);
  assert.equal(missions.kinds.filter((k) => k === "state:planned->running").length, 1);
  await assert.rejects(planEdit(deps, { mission_id: "m-1", steps: [] }), /only a planned mission/);
});

test("fan-out body carries the assignee's mode and sop_allow", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  const a = agent([{ text: goodPlan }]);
  const allow = [{ kinds: ["click"] }];
  const modes = { effective: (_id: string, minion?: string) => (minion === "n1" ? "supervisor" : "operator"), allow: (_id: string, minion?: string) => (minion === "n1" ? allow : []) };
  const deps = { missions, fleetStatus: status, runTurn: a.runTurn, tasks, modes };
  await planMission(deps, "m-1");
  await planEdit(deps, {
    mission_id: "m-1",
    steps: [
      { instruction: "List ships", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] },
      { instruction: "Check", assignee: "capability:web", app_origin: APP, criterion_refs: [2] },
    ],
  });
  await missionStart(deps, { mission_id: "m-1" });
  const b0 = JSON.parse(String(tasks.created[0]!.body));
  assert.equal(b0.mode, "supervisor");
  assert.deepEqual(b0.sop_allow, allow);
  assert.equal(JSON.parse(String(tasks.created[1]!.body)).mode, "operator");
});

test("onlineMinions drops active nodes whose scopes lack work (no scopes field = older shape, kept)", () => {
  const got = onlineMinions({ nodes: [
    { node_id: "a", state: "active", scopes: ["work"] },
    { node_id: "b", state: "active", scopes: ["view"] },
    { node_id: "c", state: "active" },
    { node_id: "d", state: "revoked", scopes: ["work"] },
  ] });
  assert.deepEqual(got.map((m) => m.node_id), ["a", "c"]);
});

test("R48: planner prompt includes machine names and post-check moves steps to the named online machine", async () => {
  const missions = fakeMissions();
  missions.m.objective = "Check the harbour dashboard on effibit01";
  const fleet = async () => ({
    nodes: [
      { node_id: "n-ryzen", host: "ryzen", state: "active", scopes: ["work"], capabilities: ["main-machine", "pane", "host:ryzen"], pane_apps: [] },
      { node_id: "n-effi", host: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [APP] },
    ],
    health: [
      { node_id: "n-ryzen", state: "online" },
      { node_id: "n-effi", state: "online" },
    ],
  });
  // Planner wrongly assigns step 1 to capability:web and step 2 to minion:n-ryzen
  const reply = JSON.stringify({
    steps: [
      { instruction: "Open dashboard", assignee: "capability:web", app_origin: APP, criterion_refs: [1] },
      { instruction: "Check status", assignee: "minion:n-ryzen", app_origin: APP, criterion_refs: [2] },
    ],
  });
  const a = agent([{ text: reply }]);
  const gaps: Array<{ step?: number; need: string }> = [];
  const out = await planMission(
    { missions, fleetStatus: fleet, runTurn: a.runTurn, onPlanGap: (_id, g) => gaps.push(g) },
    "m-1",
  );
  assert.equal(out.state, "planned");
  assert.match(a.prompts[0]!, /effibit01/);
  assert.match(a.prompts[0]!, /name an online machine/i);
  assert.equal(missions.rows[0]!.assignee, "minion:n-effi");
  assert.equal(missions.rows[1]!.assignee, "minion:n-effi");
  assert.deepEqual(gaps, []);
});

test("R48: post-check keeps step and records plan gap when the named machine lacks the capability or desktop app", async () => {
  const missions = fakeMissions();
  missions.m.sub_objectives = ["Run desktop notes on effibit01"];
  const fleet = async () => ({
    nodes: [
      { node_id: "n-effi", host: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [] },
    ],
    health: [{ node_id: "n-effi", state: "online" }],
  });
  const reply = JSON.stringify({
    steps: [
      { instruction: "Write notes", assignee: "capability:desktop", app_origin: "notes", criterion_refs: [2] },
    ],
  });
  const a = agent([{ text: reply }]);
  const gaps: Array<{ step?: number; need: string }> = [];
  const out = await planMission(
    { missions, fleetStatus: fleet, runTurn: a.runTurn, onPlanGap: (_id, g) => gaps.push(g) },
    "m-1",
  );
  assert.equal(out.state, "planned");
  assert.equal(missions.rows[0]!.assignee, "capability:desktop");
  assert.equal(gaps.length, 1);
  assert.equal(gaps[0]!.step, 1);
  assert.match(gaps[0]!.need, /effibit01/);
  assert.match(gaps[0]!.need, /desktop/);
});

test("R48: post-check does not force-move steps when multiple online machines are named", async () => {
  const missions = fakeMissions();
  missions.m.objective = "Compare ryzen and effibit01";
  const fleet = async () => ({
    nodes: [
      { node_id: "n-ryzen", host: "ryzen", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [] },
      { node_id: "n-effi", host: "effibit01", state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [] },
    ],
    health: [],
  });
  const reply = JSON.stringify({
    steps: [
      { instruction: "Check ryzen", assignee: "minion:n-ryzen", app_origin: APP, criterion_refs: [1] },
      { instruction: "Check effibit01", assignee: "minion:n-effi", app_origin: APP, criterion_refs: [1] },
    ],
  });
  const a = agent([{ text: reply }]);
  await planMission({ missions, fleetStatus: fleet, runTurn: a.runTurn }, "m-1");
  assert.equal(missions.rows[0]!.assignee, "minion:n-ryzen");
  assert.equal(missions.rows[1]!.assignee, "minion:n-effi");
});

// card t_05039a98 (R50): a chat instruction makes ONE task on the named machine; a draft mission moves to running
test("takeWork: a draft mission gets a one-step plan and moves to running; the task is on the machine and carries steps, watch and report_when", async () => {
  const { takeWork } = await import("./index.ts");
  const missions = fakeMissions();
  const tasks = fakeTasks();
  const r = await takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n1", machine_name: "effibit01", instruction: "Monitor the load", steps: ["Open VAOS"], watch: { every_minutes: 5 }, report_when: "load above 8", nonce: "a" });
  assert.equal(r.was, "draft");
  assert.deepEqual(missions.kinds, ["mission_planned", "state:draft->planned", "state:planned->running"]);
  assert.equal(missions.m.state, "running");
  assert.equal(tasks.created.length, 1);
  const t = tasks.created[0] as { assignee: string; mission_id: string; title: string; body: string };
  assert.equal(t.assignee, "minion:n1");
  assert.equal(t.mission_id, "m-1");
  assert.match(t.title, /^effibit01: Monitor the load/);
  assert.deepEqual(JSON.parse(t.body), { mission_id: "m-1", mission_name: "Watch the harbour for new ships", chat_work: true, instruction: "Monitor the load", steps: ["Open VAOS"], watch: { every_minutes: 5 }, report_when: "load above 8" });
  // a second job on the running mission adds a task and changes no state
  const r2 = await takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n1", instruction: "Also check the disk", nonce: "b" });
  assert.equal(r2.was, "running");
  assert.equal(tasks.created.length, 2);
  assert.deepEqual(missions.kinds, ["mission_planned", "state:draft->planned", "state:planned->running"]);
  // an ended mission takes no work
  missions.m.state = "done";
  await assert.rejects(() => takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n1", instruction: "x" }), /takes no new work/);
});

// R68 (v0.10.15): a clean-up step the owner wrote; nothing closes the mission's apps without one.
test("R68: isCleanupStep recognises the owner's clean-up step, not a step that merely mentions closing", async () => {
  const { isCleanupStep } = await import("./index.ts");
  for (const yes of ["Step 5: clean up", "Clean up", "clean-up the apps", "Cleanup: close the apps", "Close the apps", "close all apps you opened", "Close every tab", "Step 5. Close all the tabs", "clean up after the run"]) {
    assert.equal(isCleanupStep(yes), true, yes);
  }
  for (const no of ["Open the map and list ships", "Close the popup and continue", "Clean up the form data in the database", "Log in then close the app", "", "Watch the load"]) {
    assert.equal(isCleanupStep(no), false, no);
  }
});

test("R68: the planner's cleanup:true step reads as a clean-up step and needs no app of its own", async () => {
  const missions = fakeMissions();
  const a = agent([{ text: JSON.stringify({ steps: [
    { instruction: "Open the map", assignee: "minion:n1", app_origin: APP, criterion_refs: [1] },
    { instruction: "close what was opened", assignee: "minion:n1", cleanup: true, criterion_refs: [] },
  ] }) }]);
  const out = await planMission({ missions, fleetStatus: status, runTurn: a.runTurn }, "m-1");
  assert.equal(out.state, "planned");
  const steps = (out as { steps: Array<{ instruction: string; app_origin: string }> }).steps;
  assert.match(steps[1]!.instruction, /^Clean up: close what was opened/);
  assert.equal(steps[1]!.app_origin, APP);
  assert.match(a.prompts[0]!, /clean-up step/);
});

test("R68 (D48: one task per machine): a clean-up step is the last step of its machine's task and a task of its own for every other machine of the plan", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  const deps = { missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks };
  missions.m.state = "planned";
  missions.rows = [
    { step_no: 1, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Open the map" },
    { step_no: 2, task_id: null, assignee: "minion:n9", app_origin: APP, instruction: "Check the ships" },
    { step_no: 3, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Step 3: clean up" },
  ];
  const out = await missionStart(deps, { mission_id: "m-1" });
  assert.deepEqual(out.steps.map((s) => s.step_no), [1, 2, 3]);
  const made = tasks.created as Array<{ assignee: string; body: string; idempotency_key: string }>;
  assert.deepEqual(made.map((t) => [t.assignee, JSON.parse(t.body).cleanup === true]), [["minion:n1", false], ["minion:n9", false], ["minion:n9", true]]);
  assert.deepEqual(JSON.parse(made[0]!.body).steps, ["Open the map", "Step 3: clean up"]);
  assert.equal(JSON.parse(made[0]!.body).cleanup_last, true);
  assert.equal(made[2]!.idempotency_key, "m-1/3/minion:n9");
  // starting again creates nothing new
  const again = await missionStart(deps, { mission_id: "m-1" });
  assert.equal(tasks.created.length, 3);
  assert.deepEqual(again.steps.map((s) => s.task_id), out.steps.map((s) => s.task_id));
});

test("R68: a clean-up step with a capability step in the plan goes to every online machine", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "planned";
  missions.rows = [
    { step_no: 1, task_id: null, assignee: "capability:web", app_origin: APP, instruction: "Open the map" },
    { step_no: 2, task_id: null, assignee: "capability:web", app_origin: APP, instruction: "close the apps" },
  ];
  await missionStart({ missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks }, { mission_id: "m-1" });
  const made = tasks.created as Array<{ assignee: string; body: string }>;
  assert.deepEqual(made.map((t) => t.assignee), ["capability:web", "minion:n1"]);
  assert.deepEqual(JSON.parse(made[0]!.body).steps, ["Open the map", "close the apps"]);
  assert.equal(JSON.parse(made[1]!.body).cleanup, true);
});

test("R68: takeWork on a clean-up instruction goes to every online machine with cleanup set; any other instruction to one", async () => {
  const { takeWork } = await import("./index.ts");
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "running";
  await takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n7", instruction: "clean up", nonce: "c" });
  const made = tasks.created as Array<{ assignee: string; body: string }>;
  assert.deepEqual(made.map((t) => t.assignee), ["minion:n7", "minion:n1"]);
  for (const t of made) assert.equal(JSON.parse(t.body).cleanup, true);
  await takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n1", instruction: "check the disk", nonce: "d" });
  assert.equal(tasks.created.length, 3);
  assert.equal("cleanup" in JSON.parse(String((tasks.created[2] as { body: string }).body)), false);
});

// ---- v0.11.1 D48 (Cheng 30 Nov, testrun 6): a machine's steps are ONE ordered task, clean-up last -------------------
const TESTRUN6 = ["Open the console", "Open the Agents page", "Read the #scribe model", "Report to the overlord", "Step 5: clean up"];
function testrun6Rows(assignee = "minion:n1"): MissionStepRow[] {
  return TESTRUN6.map((instruction, i) => ({ step_no: i + 1, task_id: null, assignee, app_origin: APP, instruction }));
}

test("D48 repro (planned start): the owner's 5 steps for one machine make ONE task, steps in order, clean-up last", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "planned";
  missions.rows = testrun6Rows();
  const out = await missionStart({ missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks }, { mission_id: "m-1" });
  assert.equal(tasks.created.length, 1, "before the fix this made 5 tasks, one per step, and the machine ran them in arrival order");
  const made = tasks.created[0] as { assignee: string; body: string; idempotency_key: string };
  assert.equal(made.assignee, "minion:n1");
  const body = JSON.parse(made.body);
  assert.deepEqual(body.steps, TESTRUN6);
  assert.equal(body.cleanup_last, true);
  assert.equal(body.cleanup, undefined, "it is not a pure clean-up task: the machine's work runs first");
  assert.equal(body.app_origin, APP);
  // every step -> task link points at the one task
  assert.deepEqual(out.steps.map((s) => [s.step_no, s.task_id]), [[1, "t-1"], [2, "t-1"], [3, "t-1"], [4, "t-1"], [5, "t-1"]]);
  assert.deepEqual(missions.rows.map((r) => r.task_id), ["t-1", "t-1", "t-1", "t-1", "t-1"]);
  // starting again creates nothing new
  await missionStart({ missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks }, { mission_id: "m-1" });
  assert.equal(tasks.created.length, 1);
});

test("D48: the steps are ordered by step number even when the plan rows come unsorted; clean-up is last even if written earlier", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "planned";
  const rows = testrun6Rows();
  missions.rows = [rows[4]!, rows[2]!, rows[0]!, rows[3]!, rows[1]!];
  await missionStart({ missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks }, { mission_id: "m-1" });
  assert.deepEqual(JSON.parse(String(tasks.created[0]!.body)).steps, TESTRUN6);
  // a clean-up written as step 2 still runs last
  const m2 = fakeMissions();
  const t2 = fakeTasks();
  m2.m.state = "planned";
  m2.rows = [
    { step_no: 1, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Open the map" },
    { step_no: 2, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "close the apps" },
    { step_no: 3, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Check the ships" },
  ];
  await missionStart({ missions: m2, fleetStatus: status, runTurn: agent([]).runTurn, tasks: t2 }, { mission_id: "m-1" });
  assert.deepEqual(JSON.parse(String(t2.created[0]!.body)).steps, ["Open the map", "Check the ships", "close the apps"]);
});

test("D48: two machines get one task each; a machine with no clean-up step of its own still gets the clean-up (R68), after its work", async () => {
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "planned";
  missions.rows = [
    { step_no: 1, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Open the map" },
    { step_no: 2, task_id: null, assignee: "minion:n9", app_origin: APP, instruction: "Check the ships" },
    { step_no: 3, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "List the alarms" },
    { step_no: 4, task_id: null, assignee: "minion:n9", app_origin: APP, instruction: "Read the log" },
    { step_no: 5, task_id: null, assignee: "minion:n1", app_origin: APP, instruction: "Step 5: clean up" },
  ];
  const out = await missionStart({ missions, fleetStatus: status, runTurn: agent([]).runTurn, tasks }, { mission_id: "m-1" });
  const made = tasks.created as Array<{ assignee: string; body: string; idempotency_key: string }>;
  assert.deepEqual(made.map((t) => t.assignee), ["minion:n1", "minion:n9", "minion:n9"]);
  assert.deepEqual(JSON.parse(made[0]!.body).steps, ["Open the map", "List the alarms", "Step 5: clean up"]);
  assert.equal(JSON.parse(made[0]!.body).cleanup_last, true);
  assert.deepEqual(JSON.parse(made[1]!.body).steps, ["Check the ships", "Read the log"]);
  assert.equal(JSON.parse(made[1]!.body).cleanup_last, undefined);
  assert.equal(JSON.parse(made[2]!.body).cleanup, true, "n9's own clean-up task runs last in its queue");
  assert.equal(made[2]!.idempotency_key, "m-1/5/minion:n9");
  assert.deepEqual(out.steps.map((s) => [s.step_no, s.task_id]), [[1, "t-1"], [2, "t-2"], [3, "t-1"], [4, "t-2"], [5, "t-1"]]);
});

test("D48: takeWork with steps whose last step is a clean-up carries them in one body and sends the clean-up to the other online machines", async () => {
  const { takeWork } = await import("./index.ts");
  const missions = fakeMissions();
  const tasks = fakeTasks();
  missions.m.state = "running";
  const steps = ["Open the console", "Read the model", "clean up"];
  await takeWork({ missions, tasks, fleetStatus: status } as never, { mission_id: "m-1", assignee: "minion:n7", instruction: "the owner's steps", steps, nonce: "x" });
  const made = tasks.created as Array<{ assignee: string; body: string }>;
  assert.deepEqual(made.map((t) => t.assignee), ["minion:n7", "minion:n1"]);
  const b0 = JSON.parse(made[0]!.body);
  assert.deepEqual(b0.steps, steps);
  assert.equal(b0.cleanup_last, true);
  assert.equal(b0.cleanup, undefined);
  assert.equal(JSON.parse(made[1]!.body).cleanup, true);
});
