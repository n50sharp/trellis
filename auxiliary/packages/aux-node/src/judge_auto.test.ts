// v0.11.1 D45/D48: a mission left in judging (all goals met, or no goals) ends done by itself when the overlord starts.
// Real mission store and queue in a temp dir; only the fleet core is a fake ledger that survives the "restart".
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { Missions } from "../../mission/src/store/api.ts";
import { MissionStore } from "../../mission/src/store/store.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  readonly role = "overlord";
  ledger: Ev[] = [];
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") return { msg_id: "msg-1" } as T;
    if (method === "fleet.status") return { nodes: [] } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }
  async reply() {}
}

const row = (criterion: number, verdict: string) => ({ criterion, text: `goal ${criterion}`, verdict, evidence_refs: [], reason: "" });

/** A mission that sits in judging with the given judgement on the ledger, then the overlord restarts on the same state. */
async function restartWith(criteria: unknown[]): Promise<{ state: string; core: FakeCore; h2: MissionsHandle; id: string }> {
  const core = new FakeCore();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-auto-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-auto-cfg-"));
  const h1 = (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000 })) as MissionsHandle;
  const web1 = h1.web as any;
  let id = "";
  try {
    id = ((await web1.createMission({ text: "Watch the load" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    const r = await web1.takeWork({ mission_id: id, node: "n1", machine_name: "box", request: { instruction: "Monitor the load", watch: { every_minutes: 5 } } });
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    await q.record("task_claimed", { task_id: r.task_id, run_id: "run-1", mission_id: id, claimed_by: "n1" });
    await q.record("task_progress", { task_id: r.task_id, run_id: "run-1", mission_id: id, text: "First look done; watching." });
    await h1.poll();
    await web1.cancelWorkTask(r.task_id, "n1");
    await h1.poll();
    assert.equal(web1.getPlan(id).mission.state, "judging", "no agent turn runs here, so the mission is left judging");
    await core.ledgerAppend([{ kind: "mission_goal_judgement", payload: { mission_id: id, judgement_id: "j-1", criteria, by: "overlord" } }]);
    await h1.poll();
    assert.equal(web1.getPlan(id).mission.state, "judging", "still stuck: the first handle already ran its start check");
  } finally {
    await h1.close();
  }
  const h2 = (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000 })) as MissionsHandle;
  await h2.poll();
  await h2.poll(); // the end report goes out on the poll after the mission ended
  return { state: (h2.web as any).getPlan(id).mission.state, core, h2, id };
}

/** The mission's one end report (chat and ledger) says this verdict; the mission is still done and met. */
function assertVerdict(h: MissionsHandle, core: FakeCore, id: string, verdict: string) {
  const msgs = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
  assert.equal(msgs.length, 1, "one end report in chat");
  const lines = msgs[0]!.text.split("\n");
  assert.equal(lines[0], `Mission report (done): ${verdict}`);
  assert.ok(lines.includes(`Result: ${verdict}`), msgs[0]!.text);
  const report = core.ledger.find((e) => e.kind === "mission_msg" && e.payload.msg_id === `report:${id}`)!.payload.report as { verdict: string; met: boolean; state: string; steps: Array<{ step: number; confirmed: boolean }> };
  assert.deepEqual([report.verdict, report.met, report.state], [verdict, true, "done"]);
  return report;
}

const NOT_CHECKED = "Finished, but not checked: the mission had no goals.";

test("a stuck mission whose latest judgement is all met ends done on start (actor overlord, 'all goals met')", async () => {
  const { state, core, h2, id } = await restartWith([row(1, "met"), row(2, "met")]);
  try {
    assert.equal(state, "done");
    const c = core.ledger.find((e) => e.kind === "mission_goal_confirmed")!;
    assert.deepEqual([c.payload.mission_id, c.payload.by, c.payload.note, c.payload.outcome], [id, "overlord", "all goals met", "done"]);
    const change = core.ledger.filter((e) => e.kind === "mission_state_change").at(-1)!;
    assert.deepEqual([change.payload.to, change.payload.by], ["done", "overlord"]);
    assertVerdict(h2, core, id, "Objective met.");
  } finally {
    await h2.close();
  }
});

test("a stuck mission whose latest judgement has 0 rows (Testrun 5) ends done on start", async () => {
  const { state, core, h2, id } = await restartWith([]);
  try {
    assert.equal(state, "done");
    assert.equal(core.ledger.find((e) => e.kind === "mission_goal_confirmed")!.payload.note, "no success goals");
    assertVerdict(h2, core, id, NOT_CHECKED);
  } finally {
    await h2.close();
  }
});

test("a stuck mission with one unmet goal keeps waiting for the owner; a second start does nothing more", async () => {
  const { state, core, h2 } = await restartWith([row(1, "met"), row(2, "unmet")]);
  try {
    assert.equal(state, "judging");
    assert.ok(!core.ledger.some((e) => e.kind === "mission_goal_confirmed"));
    await h2.poll();
    assert.equal((h2.web as any).getPlan(Object.values((h2.web as any).listMissions()).map((m: any) => m.mission_id)[0]).mission.state, "judging");
  } finally {
    await h2.close();
  }
});

const GATE = "The price is shown on the page";
const cardBody = (mission_id: string, returns: Record<string, string> = {}) => ({
  mission_id,
  card: {
    card_version: 1, card_id: `${mission_id}/c1`, mission_id, mission_name: "Price", card_no: 1, cards: 1, title: "Read the price", objective: "Read the price.",
    apps: [], constraints: [], limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
    information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
    gates: [{ id: "G1", says: GATE, check: "page", expect: ["$"], required: true }],
    returns, watch: null, mode: "operator", plan_approved: true, after: [],
  },
});

interface Work {
  id: string;
  h: MissionsHandle;
  q: FleetTasks;
  core: FakeCore;
  /** Polls until the ledger has an event of this kind whose payload matches. */
  seen(kind: string, match: (p: Record<string, unknown>) => boolean, what: string): Promise<void>;
}

/** A card task: each report is one run of it, reviewed by the overlord's own lane. */
async function addCard(w: Work, returns: Record<string, string> = {}): Promise<(run_id: string, report: { status?: string; gate?: "yes" | "no" | "unsure"; result?: Record<string, unknown> }) => Promise<void>> {
  const task = { task_id: "t-card", mission_id: w.id };
  await w.q.record("task_assigned", { op: "create", ...task, idempotency_key: `${w.id}/c1`, title: "Read the price", assignee: "minion:n1", body: JSON.stringify(cardBody(w.id, returns)) });
  return async (run_id, { status = "done", gate, result = {} }) => {
    const gates = gate ? [{ id: "G1", met: gate, by: "runner", evidence: "page text read" }] : [];
    await w.q.record("task_claimed", { ...task, run_id, claimed_by: "n1" });
    await w.q.record("task_result", { ...task, run_id, outcome: "review", report: { card_id: `${w.id}/c1`, status, summary: "Read it", result, gates } });
  };
}
const accepted = (w: Work, by: string) => w.seen("task_result", (p) => p.outcome === "accepted" && p.by === by, `the card is accepted by ${by}`);

const oneCard = (report: { status?: string; gate?: "yes" | "unsure" }) => async (w: Work) => {
  await (await addCard(w))("run-1", report);
  await accepted(w, "overlord");
};

/** The card misses its gate twice, the overlord asks, the owner says Accept in the mission's chat. */
const takenAsItIs = async (w: Work) => {
  const review = await addCard(w);
  await review("run-1", { gate: "no" });
  await w.seen("task_assigned", (p) => p.op === "assign", "the card is sent once more");
  await review("run-2", { gate: "no" });
  await w.seen("mission_msg", (p) => String(p.msg_id).startsWith("card-ask:"), "the owner is asked");
  await w.h.chat!.post(w.id, { text: "Accept" }, "human:owner");
  await accepted(w, "human:owner");
};

const step = (n: number, instruction: string, over: { confirmed?: boolean; doubt?: boolean; lenient?: boolean; skipped?: boolean; evidence?: string } = {}) => ({
  step: n, instruction, way: "agent", tried: ["agent"], confirmed: true, evidence: "seen", ...over,
});
async function stepTask(w: Work, task_id: string, body: Record<string, unknown> = {}) {
  const task = { task_id, run_id: `run-${task_id}`, mission_id: w.id };
  await w.q.record("task_assigned", { op: "create", ...task, idempotency_key: `${w.id}/${task_id}`, title: "Run steps", assignee: "minion:n1", body: JSON.stringify({ mission_id: w.id, instruction: "Run steps", ...body }) });
  await w.q.record("task_claimed", { ...task, claimed_by: "n1" });
  return task;
}

/** Step 2 is not confirmed and blocks; a Continue's task takes over and confirms it. */
const continued = async (w: Work) => {
  const old = await stepTask(w, "t-old");
  await w.q.record("task_blocked", { ...old, block_reason: "step_failed", step_results: [step(1, "Open the map"), step(2, "Zoom in", { confirmed: false })] });
  await w.h.poll();
  const next = await stepTask(w, "t-new", { resume_of: old.task_id });
  await w.q.record("task_result", { ...next, outcome: "done", step_results: [step(2, "Zoom in")] });
};

const doubtAndSkip = async (w: Work) => {
  const task = await stepTask(w, "t-steps");
  const step_results = [step(1, "Open the map"), step(2, "Turn on Live Flights", { doubt: true }), step(3, "Zoom in", { confirmed: false, skipped: true })];
  await w.q.record("task_result", { ...task, outcome: "done", step_results });
};

const open = (items: string) => `Finished, but not fully checked: ${items}. The mission had no goals.`;
const CARD = "card 1 of 1 (Read the price)";

interface Case {
  name: string;
  work(w: Work): Promise<void>;
  goals?: string[];
  by?: "human:owner";
  verdict: string;
  /** The report's steps as [step, confirmed]: proof that the step results were read. */
  steps?: Array<[number, boolean]>;
}
const CASES: Case[] = [
  { name: "no goals, everything checked", work: oneCard({ gate: "yes" }), verdict: NOT_CHECKED },
  { name: "no goals, one card not fully checked", work: oneCard({ gate: "unsure" }), verdict: open(`${CARD} could not check "${GATE}"`) },
  { name: "goals all met, with an unsure card", work: oneCard({ gate: "unsure" }), goals: ["goal 1", "goal 2"], verdict: "Objective met." },
  { name: "owner confirmed, with an unsure card", work: oneCard({ gate: "unsure" }), goals: ["goal 1"], by: "human:owner", verdict: "Objective met (confirmed by the owner)." },
  { name: "no goals, a failed gate taken as it is", work: takenAsItIs, verdict: open(`${CARD} did not pass its check "${GATE}" and was taken as it is`) },
  { name: "no goals, a card that reports failed", work: oneCard({ status: "failed" }), verdict: open(`${CARD} ended without its result`) },
  { name: "no goals, a Continue confirms the open step", work: continued, verdict: NOT_CHECKED, steps: [[1, true], [2, false], [2, true]] },
  {
    name: "no goals, a doubted and a skipped step",
    work: doubtAndSkip,
    verdict: open("step 2 (Turn on Live Flights) was not fully checked; step 3 (Zoom in) was skipped"),
    steps: [[1, true], [2, true], [3, false]],
  },
];

/**
 * A real mission: its tasks run through the queue, the overlord reads them from the ledger, then the mission ends. Live, the running handle
 * ends it (its own goal check, or ownerConfirm). With `restart`, the end events are written while no handle runs and a new one reads the ledger.
 */
async function runMission(c: Case, restart: boolean): Promise<void> {
  const core = new FakeCore();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-verdict-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-verdict-cfg-"));
  const goals = c.goals ?? [];
  const by = c.by ?? "overlord";
  // The goal check's model turn: every goal met, citing the recorded finding (nc1: met needs proof; a mission with no goals never asks it)
  const runTurn = async () => ({ text: JSON.stringify({ rows: goals.map((_, i) => ({ criterion: i + 1, verdict: "met", evidence_refs: ["f-1"], reason: "" })) }) });
  const start = async (judging: boolean) =>
    (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000, ...(judging ? { runTurn } : {}) })) as MissionsHandle;
  const missions = new Missions({ store: new MissionStore(path.join(stateDir, "mission.db")), append: (evs) => core.ledgerAppend(evs) });
  const pollUntil = async (h: MissionsHandle, ready: () => boolean, what: string) => {
    for (let i = 0; i < 40 && !ready(); i++) {
      await h.poll();
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(ready(), what);
  };
  const live = !restart && by === "overlord";
  let h = await start(live);
  try {
    const web = h.web as any;
    const created = (await web.createMission({ text: "Read the price", fields: { success_criteria: goals } }, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    const state = () => web.getPlan(id).mission.state as string;
    await missions.record("mission_planned", { mission_id: id, revision: 1, steps: [{ step_no: 1, instruction: "Read the price", assignee: "minion:n1", criterion_refs: [] }], by: "owner" });
    await missions.transition({ mission_id: id, to: "planned", reason: "test", by: "owner" });
    await missions.transition({ mission_id: id, to: "running", reason: "test", by: "owner" });
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    const seen: Work["seen"] = (kind, match, what) => pollUntil(h, () => core.ledger.some((e) => e.kind === kind && match(e.payload)), what);
    if (goals.length > 0) await core.ledgerAppend([{ kind: "mission_finding", payload: { mission_id: id, task_id: "t-card", finding_id: "f-1", text: "The price is $5", evidence_refs: [] } }]);
    await c.work({ id, h, q, core, seen });
    const posted = () => h.chat!.list(id).some((m) => m.msg_id === `report:${id}`);
    if (live) {
      await pollUntil(h, () => state() === "done" && posted(), "the goal check ends the mission and the report is posted");
    } else {
      await pollUntil(h, () => state() === "judging", "the mission waits in judging");
      if (!restart) await web.ownerConfirm(id, by);
      else {
        await h.close();
        const note = goals.length === 0 ? "no success goals" : "all goals met";
        const owner = by !== "overlord";
        await core.ledgerAppend([
          { kind: "mission_goal_confirmed", payload: { mission_id: id, judgement_id: "j-1", ...(owner ? { verdict: "met", way: "owner" } : { note }), outcome: "done", by } },
        ]);
        await missions.transition({ mission_id: id, to: "done", reason: owner ? "goal confirmed by the owner" : `goal check: ${note}, finished by itself`, by });
        h = await start(false);
      }
      await pollUntil(h, posted, "the report is posted");
    }
    assert.equal(core.ledger.find((e) => e.kind === "mission_goal_confirmed")!.payload.by, by);
    const report = assertVerdict(h, core, id, c.verdict);
    if (c.steps) assert.deepEqual(report.steps.map((s) => [s.step, s.confirmed]), c.steps);
  } finally {
    await h.close();
  }
}

for (const c of CASES) {
  for (const restart of [false, true]) {
    test(`end report verdict: ${c.name}${restart ? " (after a restart)" : ""}`, () => runMission(c, restart));
  }
}

// --- v1.4.7 nc6: confirmed steps and accepted cards are proof for the goal check (no mission_finding here) ---

const GOALS = ["the price is read", "the map is open"];
/** The proof lines a judge prompt lists, as ids. */
const listed = (prompt: string) => [...prompt.matchAll(/^ {2}((?:step|card):\S+?)( \[not fully checked\])?: /gm)].map((m) => ({ id: m[1]!, checked: !m[2] }));
const ids = (prompt: string) => listed(prompt).map((p) => p.id).sort();

interface Judged extends Work {
  missions: Missions;
  prompts: string[];
  state(): string;
  /** The rows of the nth judgement (from 1), once it is on the ledger. */
  judgement(n?: number): Promise<Array<{ verdict: string; reason: string }>>;
  /** Closes the running handle, lets `offline` write to the ledger, then starts a new one. */
  restart(offline: () => Promise<void>): Promise<void>;
}

/** A running mission with goals and a judge that says every goal is met, citing what the prompt lists (or what `cite` says). */
async function judged(body: (w: Judged) => Promise<void>, cite?: (listedIds: string[], prompt: string) => string[]): Promise<void> {
  const core = new FakeCore();
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-proof-"));
  const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "judge-proof-cfg-"));
  const prompts: string[] = [];
  const runTurn = async ({ prompt }: { prompt: string }) => {
    // The overlord's planner uses the same turn when the mission is made: only the goal check's prompts are the judge's
    if (!prompt.includes("You are the overlord judge")) return { text: "no plan here" };
    prompts.push(prompt);
    const refs = cite ? cite(ids(prompt), prompt) : ids(prompt);
    return { text: JSON.stringify({ rows: GOALS.map((_, i) => ({ criterion: i + 1, verdict: refs.length ? "met" : "unknown", evidence_refs: refs, reason: "" })) }) };
  };
  const start = async () => (await startMissions({ core: null, missionsCore: core, stateDir, configDir, pollMs: 60_000, runTurn })) as MissionsHandle;
  const missions = new Missions({ store: new MissionStore(path.join(stateDir, "mission.db")), append: (evs) => core.ledgerAppend(evs) });
  const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
  const pollUntil = async (ready: () => boolean, what: string) => {
    for (let i = 0; i < 40 && !ready(); i++) {
      await w.h.poll();
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.ok(ready(), what);
  };
  const judgements = () => core.ledger.filter((e) => e.kind === "mission_goal_judgement");
  const w: Judged = {
    id: "",
    h: await start(),
    q,
    core,
    missions,
    prompts,
    seen: (kind, match, what) => pollUntil(() => core.ledger.some((e) => e.kind === kind && match(e.payload)), what),
    state: () => (w.h.web as any).getPlan(w.id).mission.state as string,
    judgement: async (n = 1) => {
      await pollUntil(() => judgements().length >= n, `goal judgement ${n}`);
      for (let i = 0; i < 3; i++) await w.h.poll();
      return judgements()[n - 1]!.payload.criteria as Array<{ verdict: string; reason: string }>;
    },
    restart: async (offline) => {
      await w.h.close();
      await offline();
      w.h = await start();
    },
  };
  try {
    const created = (await (w.h.web as any).createMission({ text: "Read the price", fields: { success_criteria: GOALS } }, "human:owner")) as { mission: { mission_id: string } };
    w.id = created.mission.mission_id;
    await runIt(w, 1);
    await body(w);
  } finally {
    await w.h.close();
  }
}

/** Plan and start one run of the mission. */
async function runIt(w: Judged, revision: number): Promise<void> {
  await w.missions.record("mission_planned", { mission_id: w.id, revision, steps: [{ step_no: 1, instruction: "Read the price", assignee: "minion:n1", criterion_refs: [] }], by: "owner" });
  await w.missions.transition({ mission_id: w.id, to: "planned", reason: "test", by: "owner" });
  await w.missions.transition({ mission_id: w.id, to: "running", reason: "test", by: "owner" });
}

type Task = Awaited<ReturnType<typeof stepTask>>;
const finish = (w: Work, task: Task, step_results: unknown[]) => w.q.record("task_result", { ...task, outcome: "done", step_results });
const verdicts = (rows: Array<{ verdict: string }>) => rows.map((r) => r.verdict);
const UNKNOWN = ["unknown", "unknown"];

test("goals with confirmed steps and no finding: the steps are the proof and the mission ends done", () =>
  judged(async (w) => {
    await finish(w, await stepTask(w, "t-a"), [step(1, "Open the map", { evidence: "Map: shown" }), step(2, "Zoom in", { evidence: "Zoom: 12" })]);
    assert.deepEqual(verdicts(await w.judgement()), ["met", "met"]);
    assert.equal(w.state(), "done");
    assert.equal(w.prompts.length, 1);
    assert.deepEqual(ids(w.prompts[0]!), ["step:t-a:1", "step:t-a:2"]);
    for (const want of ["Open the map", "Map: shown", "Zoom: 12"]) assert.ok(w.prompts[0]!.includes(want), want);
  }));

test("an accepted card and no finding: the card, its answer and its gate are the proof", () =>
  judged(async (w) => {
    await (await addCard(w, { price: "string" }))("run-1", { gate: "yes", result: { price: "$5" } });
    await accepted(w, "overlord");
    assert.deepEqual(verdicts(await w.judgement()), ["met", "met"]);
    assert.equal(w.state(), "done");
    assert.deepEqual(listed(w.prompts[0]!), [{ id: "card:t-card", checked: true }]);
    for (const want of ["$5", GATE, "page text read"]) assert.ok(w.prompts[0]!.includes(want), want);
  }));

const oneStep = (over: Parameters<typeof step>[2]) => async (w: Work) => void (await finish(w, await stepTask(w, "t-a"), [step(1, "Open the map", over)]));
const NOT_FULLY: Array<[string, (w: Work) => Promise<void>, string]> = [
  ["a doubted step", oneStep({ doubt: true }), "step:t-a:1"],
  ["a lenient step", oneStep({ lenient: true }), "step:t-a:1"],
  ["a card with an unsure gate", oneCard({ gate: "unsure" }), "card:t-card"],
  ["a card taken as it is", takenAsItIs, "card:t-card"],
];
for (const [name, work, id] of NOT_FULLY) {
  test(`${name} alone proves no goal: it is listed as not fully checked and the mission waits`, () =>
    judged(async (w) => {
      await work(w);
      const rows = await w.judgement();
      assert.deepEqual(listed(w.prompts[0]!), [{ id, checked: false }]);
      assert.deepEqual(verdicts(rows), UNKNOWN);
      for (const r of rows) assert.match(r.reason, /not fully checked/i);
      assert.equal(w.state(), "judging");
    }));
}

const EXCLUDED = ["step:t-a:2", "step:t-a:3", "card:t-card"];
test("a skipped step, an unconfirmed step and a failed card are not listed and prove nothing", () =>
  judged(
    async (w) => {
      const card = await addCard(w);
      const task = await stepTask(w, "t-a");
      await card("run-1", { status: "failed" });
      await accepted(w, "overlord");
      await finish(w, task, [step(1, "Open the map"), step(2, "Zoom in", { confirmed: false, skipped: true }), step(3, "Pan left", { confirmed: false })]);
      assert.deepEqual(verdicts(await w.judgement()), UNKNOWN);
      assert.deepEqual(ids(w.prompts[0]!), ["step:t-a:1"]);
      assert.equal(w.state(), "judging");
    },
    () => EXCLUDED,
  ));

test("after a Continue the redone step is the new task's, and steps not redone stay", () =>
  judged(async (w) => {
    const old = await stepTask(w, "t-old");
    await w.q.record("task_blocked", { ...old, block_reason: "step_failed", step_results: [step(1, "Open the map"), step(2, "Zoom in"), step(3, "Pan left", { confirmed: false })] });
    await w.h.poll();
    await finish(w, await stepTask(w, "t-new", { resume_of: old.task_id }), [step(2, "Zoom in"), step(3, "Pan left")]);
    await w.judgement();
    assert.deepEqual(ids(w.prompts[0]!), ["step:t-new:2", "step:t-new:3", "step:t-old:1"]);
    assert.equal(w.state(), "done");
  }));

test("a step of an earlier run cannot be cited after a rerun", () => {
  let again = false;
  return judged(
    async (w) => {
      await finish(w, await stepTask(w, "t-one"), [step(1, "Open the map")]);
      await w.judgement();
      assert.equal(w.state(), "done");
      again = true;
      await w.missions.rerun({ mission_id: w.id, by: "owner" });
      await w.h.poll();
      await runIt(w, 2);
      await w.h.poll();
      await finish(w, await stepTask(w, "t-two"), [step(1, "Open the map", { confirmed: false, skipped: true })]);
      assert.deepEqual(verdicts(await w.judgement(2)), UNKNOWN);
      assert.deepEqual(ids(w.prompts[1]!), []);
      assert.equal(w.state(), "judging");
    },
    (listedIds) => (again ? ["step:t-one:1"] : listedIds),
  );
});

test("after a restart the judge lists the work done before it and after it", () =>
  judged(async (w) => {
    const card = await addCard(w);
    const a = await stepTask(w, "t-a");
    const b = await stepTask(w, "t-b");
    await card("run-1", { gate: "yes" });
    await accepted(w, "overlord");
    await finish(w, a, [step(1, "Open the map")]);
    await w.h.poll();
    assert.equal(w.state(), "running");
    await w.restart(async () => {
      await w.core.ledgerAppend([{ kind: "mission_step_results", payload: { mission_id: w.id, task_id: "t-b", step_results: [step(1, "Zoom in")] } }]);
      await w.q.record("task_result", { ...b, outcome: "done" });
    });
    assert.deepEqual(verdicts(await w.judgement()), ["met", "met"]);
    assert.deepEqual(ids(w.prompts[0]!), ["card:t-card", "step:t-a:1", "step:t-b:1"]);
    assert.equal(w.state(), "done");
  }));
