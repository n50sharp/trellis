// Mode store (projection of mission and minion scope, set, defaults, SOP resolution).
import assert from "node:assert/strict";
import { test } from "node:test";
import { CoreError } from "@trellis/aux-sdk";
import { createMissionRunner } from "../runner/index.ts";
import type { MissionAgentPort } from "../runner/types.ts";
import { missionStart, type MissionRecord, type MissionStepRow, type MissionsPort, type TasksPort } from "../plan/index.ts";
import { MissionStore } from "../store/store.ts";
import { Missions } from "../store/api.ts";
import { createModes, MODE_RULES, MODES, needsRunApproval, type ResolvedSop } from "./modes.ts";
import { createRunApprovals, runApprovals } from "./run_approvals.ts";

const SOP: ResolvedSop = { name: "sop-a", version: "1", allow: [{ kinds: ["click"] }] };

async function rig(fn: (r: { missions: Missions; modes: ReturnType<typeof createModes>; events: Array<{ kind: string; payload: Record<string, unknown> }>; pushed: Array<[string, Record<string, unknown>]> }) => Promise<void>) {
  const events: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const pushed: Array<[string, Record<string, unknown>]> = [];
  let i = 0;
  const missions = new Missions({
    store: new MissionStore(":memory:"),
    append: async (e) => e.map((x) => (events.push({ kind: x.kind, payload: x.payload as Record<string, unknown> }), { seq: events.length, event_id: `e${events.length}`, hash: "h", ts: "2026-11-25T00:00:00Z" })),
    newId: () => `m-${++i}`,
  });
  const modes = createModes({
    append: async () => undefined,
    missions,
    resolveSops: (names) => names.filter((n) => n === "sop-a").map(() => SOP),
    push: (minion, payload) => void pushed.push([minion, payload]),
    defaults: { default_mode: "operator", default_sops: ["sop-a"] },
    now: () => new Date("2026-11-25T00:00:00Z"),
  });
  missions.modeInit = (id, p) => modes.init(id, p);
  await fn({ missions, modes, events, pushed });
  missions.store.close();
}

function plan(missions: Missions, id: string) {
  return missions.record("mission_planned", {
    mission_id: id,
    revision: 1,
    steps: [
      { step_no: 1, instruction: "a", assignee: "minion:n1" },
      { step_no: 2, instruction: "b", assignee: "minion:n2" },
    ],
  });
}

test("create without a mode records the default right after mission_created", async () => {
  await rig(async ({ missions, modes, events }) => {
    await missions.create({ text: "x" });
    assert.deepEqual(events.map((e) => e.kind), ["mission_created", "mission_mode_set"]);
    assert.equal(events[1]!.payload.from, null);
    assert.equal(events[1]!.payload.to, "operator");
    assert.equal(modes.effective("m-1"), "operator");
    await missions.create({ text: "y", mode: "supervisor" });
    // Supervisor is fully automatic with one approval to start: it adds no SOP allow-list of its own.
    assert.deepEqual((events[3]!.payload.sops as ResolvedSop[]).map((s) => s.name), []);
  });
});

test("set appends one event with from and to and pushes to the mission's minions only", async () => {
  await rig(async ({ missions, modes, events, pushed }) => {
    await missions.create({ text: "x" });
    await plan(missions, "m-1");
    const n = events.length;
    const r = await modes.set({ mission_id: "m-1", mode: "supervisor", sops: ["sop-a"], by: "human:o" });
    assert.equal(events.length, n + 1);
    assert.equal(events[n]!.payload.from, "operator");
    assert.equal(events[n]!.payload.to, "supervisor");
    assert.equal(r.to, "supervisor");
    assert.deepEqual(pushed.map((p) => p[0]), ["n1", "n2"]);
    assert.equal(pushed[0]![1].mode, "supervisor");
    assert.deepEqual(pushed[0]![1].sop_names, ["sop-a"]);
    // each entry names its SOP so the minion rules a hit "sop:<name>"
    assert.deepEqual(pushed[0]![1].sop_allow, SOP.allow.map((e) => ({ ...e, sop: "sop-a" })));
  });
});

test("minion override wins, removal restores the mission mode", async () => {
  await rig(async ({ missions, modes, pushed }) => {
    await missions.create({ text: "x" });
    await plan(missions, "m-1");
    await modes.set({ mission_id: "m-1", scope: "minion", minion: "n1", mode: "advisor" });
    assert.equal(modes.effective("m-1", "n1"), "advisor");
    assert.equal(modes.effective("m-1", "n2"), "operator");
    assert.deepEqual(pushed.map((p) => p[0]), ["n1"]);
    const v = modes.get("m-1");
    assert.deepEqual(v.minions.map((x) => [x.minion, x.mode, x.override]), [["n1", "advisor", true], ["n2", "operator", false]]);
    await modes.set({ mission_id: "m-1", scope: "minion", minion: "n1", mode: null });
    assert.equal(modes.effective("m-1", "n1"), "operator");
    assert.equal(pushed.at(-1)![1].mode, "operator");
  });
});

test("an unknown SOP name is refused and appends nothing", async () => {
  await rig(async ({ missions, modes, events }) => {
    await missions.create({ text: "x" });
    const n = events.length;
    await assert.rejects(modes.set({ mission_id: "m-1", mode: "supervisor", sops: ["nope"] }), (e: unknown) => e instanceof CoreError && /no SOP skill named nope/.test(e.message));
    assert.equal(events.length, n);
  });
});

// ---- R73: the three modes and run approvals (merged from modes_r73.test.ts) ----

const APP = "http://app.test:4173";

test("MODE_RULES: Apprentice = per run, Operator = start + oversee, Supervisor = start only", () => {
  assert.deepEqual(MODES, ["advisor", "operator", "supervisor"]);
  assert.deepEqual(MODES.map((m) => MODE_RULES[m].label), ["Apprentice", "Operator", "Supervisor"]);
  assert.deepEqual(MODES.map((m) => MODE_RULES[m].start_approvals), [1, 1, 1], "every mode: one approval to start");
  assert.deepEqual(MODES.map((m) => MODE_RULES[m].run_approval), [true, false, false], "only Apprentice asks per run");
  assert.deepEqual(MODES.map((m) => MODE_RULES[m].oversees_requests), [true, true, false], "Supervisor gets feedback only");
  assert.match(MODE_RULES.advisor.overlord, /Every run needs your approval, in Agent Chat or the approval panel/);
  assert.match(MODE_RULES.advisor.minion, /waits for your approval on this machine before it is carried out/);
  assert.match(MODE_RULES.operator.overlord, /approve running the mission and oversee any approval requests/);
  assert.match(MODE_RULES.operator.minion, /No approval here/);
  assert.match(MODE_RULES.supervisor.overlord, /one approval to start/);
  assert.deepEqual(["advisor", "operator", "supervisor", null, undefined, "x"].map(needsRunApproval), [true, false, false, false, false, false]);
});

test("run approvals: a request waits without a timeout, decide settles it once, a cancelled task is denied", async () => {
  const ra = createRunApprovals();
  const a = ra.request({ mission_id: "m", task_id: "t1", minion: "n1", what: "do it" });
  const b = ra.request({ mission_id: "m", task_id: "t2", minion: "n1", what: "do it too" });
  assert.deepEqual(ra.pending("m").map((x) => x.id), [a.approval.id, b.approval.id]);
  assert.equal(ra.decide(a.approval.id, "approve", "owner"), true);
  assert.equal(ra.decide(a.approval.id, "deny"), false, "single use");
  assert.equal(await a.decision, "approve");
  ra.cancelTask("t2");
  assert.equal(await b.decision, "deny");
  assert.equal(ra.get(b.approval.id)?.state, "cancelled");
  assert.deepEqual(ra.pending(), []);
  assert.equal(ra.decide("run:nope", "approve"), false);
  ra.setMissionMode("m", "operator");
  assert.deepEqual(ra.currentMode(), { mission_id: "m", mode: "operator" });
});

function plannedMission(): MissionsPort {
  const m: MissionRecord = {
    mission_id: "m-3",
    text: "three steps",
    objective: "do three things on two machines",
    success_criteria: ["all done"],
    scope: "",
    apps: [APP],
    time_window: null,
    constraints: [],
    interests: [],
    state: "planned",
    plan_revision: 1,
  };
  const rows: MissionStepRow[] = [
    { step_no: 1, task_id: null, assignee: "minion:n1", app_origin: APP, app_id: null, instruction: "step one on n1", criterion_refs: [1] },
    { step_no: 2, task_id: null, assignee: "minion:n2", app_origin: APP, app_id: null, instruction: "step two on n2", criterion_refs: [1] },
    { step_no: 3, task_id: null, assignee: "minion:n1", app_origin: APP, app_id: null, instruction: "step three on n1", criterion_refs: [1] },
  ];
  return {
    get: () => ({ mission: { ...m }, tasks: rows.map((r) => ({ ...r })) }),
    async transition(p: { to: string }) {
      m.state = p.to as MissionRecord["state"];
    },
    async record() {},
  } as unknown as MissionsPort;
}

function machine(node: string) {
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const agent: MissionAgentPort = { runTurn: async () => ({ stop_reason: "end", text: "ok" }) };
  const mr = createMissionRunner({
    stepPauseMs: 0, // R183: no 3 s pause between steps in tests
    host: { open: async () => ({ pane_id: `pane-${node}` }), close: async () => {} },
    agent,
    allowOrigin: () => true,
    storeBlob: async (t) => `sha256:${t.length}`,
    sender: { send: async (kind, payload) => void sent.push({ kind, payload }) },
    node,
  });
  return { mr, sent, node };
}
const ctxOf = (node: string, task_id: string) => ({ agent: `agent-${node}`, session_id: `s-${task_id}` }) as never;

async function run3(mode: string) {
  const mission = plannedMission();
  const created: Array<Record<string, unknown>> = [];
  let startApprovals = 0;
  const tasks: TasksPort = {
    async create(p) {
      created.push({ ...p });
      return { task: { task_id: `t-${created.length}` }, created: true };
    },
  };
  const modes = { effective: () => mode, allow: () => [] };
  startApprovals += 1; // the owner presses Start: the ONE approval
  await missionStart({ missions: mission, tasks, modes } as never, { mission_id: "m-3", by: "human:owner" });
  const machines = new Map([["n1", machine("n1")], ["n2", machine("n2")]]);
  const results: Array<{ step: number; node: string; started: boolean }> = [];
  const waiting: Array<Promise<void>> = [];
  for (const [i, c] of created.entries()) {
    const node = String(c.assignee).slice("minion:".length);
    const mc = machines.get(node)!;
    const task = { task_id: `t-${i + 1}`, run_id: `r-${i + 1}`, mission_id: "m-3", app_id: APP, app: c.app as never, body: c.body as string };
    const p = Promise.resolve(mc.mr.hook(task as never, ctxOf(node, task.task_id))).then((out) => {
      results.push({ step: i + 1, node, started: !!out && !("block" in out) });
    });
    waiting.push(p);
  }
  return { created, startApprovals, results, waiting, machines };
}

const tick = () => new Promise((r) => setTimeout(r, 5));

test("Supervisor: a 3-step mission on 2 machines runs with exactly ONE approval (the start), nothing else asked", async () => {
  const before = runApprovals.list().length;
  const r = await run3("supervisor");
  await Promise.all(r.waiting);
  assert.equal(r.created.length, 2, "D48: one task per machine (n1 has steps 1 and 3, n2 has step 2)");
  assert.deepEqual(r.created.map((c) => JSON.parse(c.body as string).mode), ["supervisor", "supervisor"], "the overlord stamps the mode on each task");
  assert.deepEqual(r.results.map((x) => x.started), [true, true], "every machine carried out its steps without waiting");
  assert.deepEqual([...new Set(r.results.map((x) => x.node))].sort(), ["n1", "n2"]);
  assert.equal(runApprovals.list().length - before, 0, "no run approval was asked on any machine");
  const asked = r.startApprovals + runApprovals.list().length - before;
  assert.equal(asked, 1, "exactly one approval in the whole run: the start");
  for (const m of r.machines.values()) assert.equal(m.sent.filter((s) => /waiting for the owner/i.test(String(s.payload.text ?? ""))).length, 0, `${m.node}: no 'waiting for approval' line`);
});

test("Operator (R197): each working machine asks ONCE at the start of its run, then its agent carries out the commands", async () => {
  const before = new Set(runApprovals.list().map((x) => x.id));
  const r = await run3("operator");
  await tick();
  const mine = runApprovals.pending("m-3").filter((x) => !before.has(x.id));
  assert.deepEqual(mine.map((x) => [x.task_id, x.minion, x.kind]).sort(), [["t-1", "n1", "start"], ["t-2", "n2", "start"]], "one start ask per run, on the machine that carries it out");
  for (const a of mine) runApprovals.decide(a.id, "approve", "owner");
  await Promise.all(r.waiting);
  assert.deepEqual(r.results.map((x) => x.started), [true, true]);
  assert.equal(r.startApprovals, 1);
});

test("Apprentice: every task waits for the owner on ITS machine, and the overlord chat is told it is waiting", async () => {
  const before = new Set(runApprovals.list().map((x) => x.id));
  const r = await run3("advisor");
  await tick();
  assert.deepEqual(r.results, [], "nothing is carried out before the owner approves");
  const mine = runApprovals.pending("m-3").filter((x) => !before.has(x.id));
  assert.deepEqual(mine.map((x) => [x.task_id, x.minion]).sort(), [["t-1", "n1"], ["t-2", "n2"]], "D48: one approval per mission run, on the machine that carries it out");
  for (const m of r.machines.values()) {
    const lines = m.sent.filter((s) => s.kind === "task.progress").map((s) => String(s.payload.text));
    assert.ok(lines.length > 0 && lines.every((l) => l.includes(`on ${m.node}`) && /Waiting for the owner's approval/.test(l)), `${m.node}: the overlord chat says it is waiting for this machine: ${lines.join(" | ")}`);
  }
  // approve one machine, deny the other: only the approved one starts
  runApprovals.decide(mine.find((x) => x.task_id === "t-1")!.id, "approve");
  runApprovals.decide(mine.find((x) => x.task_id === "t-2")!.id, "deny");
  await Promise.all(r.waiting);
  assert.deepEqual(r.results.map((x) => [x.step, x.started]).sort(), [[1, true], [2, false]]);
});
