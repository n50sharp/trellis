// R205-B wiring (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md section 2.2): words typed in a mission's chat on the
// minion page (the real routes of wireMinionPages, POST /mission/api/assist {text, mission_id} over a real socket) reach that mission's
// runner and its agent session. The runner is wired as the live minion path does it: setLocalSteer(runner.steer) (missions.ts), both
// senders through workNoteSender (missions.ts / fleet.ts), machineWork.assign at intake (fleet.ts). Rig from r196_minion_missions.test.ts
// and r197_modes_wiring.test.ts; fakes only for the core port, the pane and the agent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import * as minion from "../../fleet/src/minion/index.ts";
import { createMissionRunner } from "../../mission/src/runner/index.ts";
import { runApprovals, type RunApproval } from "../../mission/src/trust/run_approvals.ts";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { machineWork } from "../../mission/src/chat/task_context.ts";
import { setLocalSteer } from "../../mission/src/chat/minion_agents.ts";
import { workNoteSender, type FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";

const ORIGIN = "http://app.test:4173";
const TALK = "The owner is talking to you in this mission's chat";
const STEPS = ["Show the arrivals board", "Show the departures board"];

class FakeCore implements MissionsCorePort {
  role = "minion";
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, _params?: unknown): Promise<T> {
    return (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {}) as T;
  }
  subscribe(_kinds: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
  }
  async ledgerRead() {
    return [];
  }
  async reply() {}
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function until(f: () => boolean | Promise<boolean>, what: string | (() => string), ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await f())) {
    if (Date.now() > end) assert.fail(`timed out waiting for ${typeof what === "string" ? what : what()}`);
    await sleep(10);
  }
}

/** A turn held open until the test opens it. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((r) => (open = r));
  return { wait, open };
}

/** `hold`: awaited inside every step turn (not a talk turn) before it ends. */
async function setup(t: TestContext, o: { hold?: (text: string) => Promise<void> } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r205b-wmp-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");

  const turns: Array<{ session_id: string; mission_id: string; text: string }> = [];
  const pageTurns: unknown[] = [];
  const steered: Array<{ agent: string; session_id: string; text: string }> = [];
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const base = { send: async (kind: string, payload: Record<string, unknown>) => void sent.push({ kind, payload }) };
  const mr = createMissionRunner({
    stepPauseMs: 0,
    host: { open: async (p) => ({ pane_id: `pane-${p.mission_id}` }), close: async () => undefined, closeMission: async () => [] },
    agent: {
      runTurn: async (req) => {
        turns.push(req);
        if (!req.text.includes(TALK)) await o.hold?.(req.text);
        return { stop_reason: "end", text: req.text.includes(TALK) ? "The departures board comes after this." : "Done. Step done: yes" };
      },
    },
    allowOrigin: () => true,
    storeBlob: async () => "sha256:w",
    sender: workNoteSender(base),
    steps: { look: async () => ['page "App"', 'text "ready"'] },
  });
  const runner = new minion.TaskRunner({
    sender: mr.sender(workNoteSender(base)),
    agents: mr.agents({
      listAgents: async () => [{ agent: "worker" }],
      runTurn: async () => ({ stop_reason: "end", text: "plain" }),
      cancelTurn: async () => undefined,
      steerTurn: async (agent: string, session_id: string, text: string) => void steered.push({ agent, session_id, text }),
    }),
    defaultAgent: "worker",
    storeResult: mr.storeResult(async () => "sha256:p"),
    scheduleEvery: () => () => undefined,
  });
  mr.install(runner);
  setLocalSteer((p) => mr.steer(p as never));

  const w = await wireMinionPages({
    port: new FakeCore(),
    runner,
    turns: async () => ({
      turn: async (...a: unknown[]) => (pageTurns.push(a), { stop_reason: "end", text: "page chat" }),
      listAgents: async () => ["worker"],
    }),
    control: { ownerTurns: { begin: () => () => undefined }, approvals: createChatApprovals({ decide: async () => undefined, timer: () => () => undefined }) },
    stateDir: path.join(dir, "state"),
    configDir,
    onError: () => undefined,
  } as never);
  assert.ok(w);
  const url = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;

  const assigned: string[] = [];
  t.after(async () => {
    for (const id of assigned) {
      mr.stopTask(id);
      runApprovals.cancelTask(id);
    }
    await Promise.race([runner.idle(), sleep(1500)]);
    setLocalSteer(null);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const meta = STEPS.map((instruction, i) => ({ step_no: i + 1, instruction, goal: instruction, done_when: "the page is ready", kind: "once", way_hint: "agent" }));
  const assign = async (task_id: string, mission_id: string, mode: string): Promise<void> => {
    assigned.push(task_id);
    const payload = {
      task_id,
      run_id: `run-${task_id}`,
      mission_id,
      app_id: "app-1",
      app: { app_id: "app-1", source: "web", origin: ORIGIN, name: "Map" },
      body: JSON.stringify({ mission_id, mission_name: `Mission ${mission_id}`, app_origin: ORIGIN, mode, instruction: "2 steps", steps: STEPS, steps_meta: meta }),
    };
    machineWork.assign(payload);
    await runner.assign(payload as never);
  };
  const post = async (mission_id: string, text: string): Promise<{ status: number; body: string }> => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ screen: "operate", mission_id, text }), signal: AbortSignal.timeout(5000) });
    return { status: res.status, body: await res.text() };
  };
  const chat = async (mission_id: string): Promise<string> => {
    const res = await fetch(`${url}?screen=operate&mission_id=${mission_id}`, { signal: AbortSignal.timeout(5000) });
    assert.equal(res.status, 200);
    return ((await res.json()) as { messages: Array<{ text: string }> }).messages.map((m) => m.text).join("\n");
  };
  const card = async (mission_id: string, n: number): Promise<RunApproval> => {
    const find = () => runApprovals.pending(mission_id).find((a) => a.step === n);
    await until(() => find() !== undefined, `the ask of step ${n} of ${mission_id}`);
    return find()!;
  };
  const taskState = (task_id: string): string | undefined => machineWork.tasks().find((x) => x.task_id === task_id)?.state;
  return { turns, pageTurns, steered, sent, runner, assign, post, chat, card, taskState, talks: () => turns.filter((x) => x.text.includes(TALK)) };
}

test("R205-B wiring: words typed in a mission's chat while its step ask waits run a talk turn in mission:<id>; the answer shows there and the ask still waits", async (t) => {
  const r = await setup(t);
  const m = "m-r205b-w1";
  await r.assign("t-w1", m, "advisor");
  const a = await r.card(m, 1);
  const res = await r.post(m, "what comes after this one?");
  assert.equal(res.status, 200, res.body);
  await until(() => r.talks().length === 1, "a talk turn for the owner's words");
  assert.equal(r.talks()[0]!.session_id, `mission:${m}`);
  assert.match(r.talks()[0]!.text, /said: what comes after this one\?/);
  let shown = "";
  await until(async () => (shown = await r.chat(m)).includes("The departures board comes after this."), () => `the answer in the mission's chat, which shows:\n${shown}`);
  assert.equal(r.pageTurns.length, 0, "this machine's own page chat ran no turn");
  assert.equal(runApprovals.get(a.id)?.state, "pending", "the ask still waits");
  assert.equal(r.turns.length, 1, "no step has run");
});

test("R205-B wiring: 'approved' typed in the mission's chat answers the waiting card with no agent turn", async (t) => {
  const r = await setup(t);
  const m = "m-r205b-w2";
  await r.assign("t-w2", m, "advisor");
  const a = await r.card(m, 1);
  const res = await r.post(m, "approved");
  assert.equal(res.status, 200, res.body);
  await until(() => runApprovals.get(a.id)?.state === "approved", "the card to be approved");
  await r.card(m, 2); // step 1 ran, step 2 asks
  assert.equal(r.talks().length, 0);
  assert.equal(r.turns.length, 1, "only step 1's own turn");
  assert.equal(r.pageTurns.length, 0);
});

// A mission whose task has ended here still has its agent: the page takes the words, a talk turn answers in the mission's chat.
test("R205-B wiring: words typed in the chat of a mission whose task has ended here are answered there", async (t) => {
  const r = await setup(t);
  const m = "m-r205b-w3";
  await r.assign("t-w3", m, "supervisor");
  await Promise.race([r.runner.idle(), sleep(1500)]);
  await until(() => r.taskState("t-w3") === "done", "the task to be done");
  const res = await r.post(m, "what did you see?");
  assert.equal(res.status, 200, res.body);
  await until(() => r.talks().length === 1, "a talk turn for the ended mission");
  assert.equal(r.talks()[0]!.session_id, `mission:${m}`);
  let shown = "";
  await until(async () => (shown = await r.chat(m)).includes("The departures board comes after this."), () => `the answer in the mission's chat, which shows:\n${shown}`);
  assert.equal(r.talks().length, 1);
  assert.equal(r.pageTurns.length, 0);
  const unknown = await r.post("m-r205b-nope", "what did you see?");
  assert.equal(unknown.status, 404, unknown.body);
});

test("R205-B wiring: words to a mission whose start was denied are answered", async (t) => {
  const r = await setup(t);
  const m = "m-r205b-w4";
  await r.assign("t-w4", m, "operator");
  const start = () => runApprovals.pending(m).find((a) => a.kind === "start");
  await until(() => start() !== undefined, "the start ask");
  runApprovals.decide(start()!.id, "deny", "cheng");
  await until(() => r.taskState("t-w4") === "blocked", () => `the task to be blocked, it is ${r.taskState("t-w4")}`);
  const res = await r.post(m, "why did you stop?");
  assert.equal(res.status, 200, res.body);
  await until(() => r.talks().length === 1, "a talk turn for the denied mission");
  assert.equal(r.talks()[0]!.session_id, `mission:${m}`);
  let shown = "";
  await until(async () => (shown = await r.chat(m)).includes("The departures board comes after this."), () => `the answer in the mission's chat, which shows:\n${shown}`);
  assert.equal(r.talks().length, 1);
  assert.equal(r.pageTurns.length, 0);
});

test("R205-B wiring (R204): help typed mid-step on the minion reaches that mission's running turn, which has the whole step list; the page chat runs nothing", async (t) => {
  const g = gate();
  const r = await setup(t, { hold: async (text) => void (text.includes(`Do ONLY this step now: ${STEPS[0]}`) && (await g.wait)) });
  try {
    const m = "m-r205b-w5";
    await r.assign("t-w5", m, "supervisor");
    await until(() => r.turns.length === 1, "step 1's turn");
    const res = await r.post(m, "use the search box at the top");
    assert.equal(res.status, 200, res.body);
    await until(() => r.steered.length === 1, "the words to reach the running turn");
    assert.equal(r.steered[0]!.session_id, `mission:${m}`);
    assert.match(r.steered[0]!.text, /use the search box at the top/);
    assert.equal(r.turns[0]!.session_id, `mission:${m}`);
    for (const step of STEPS) assert.ok(r.turns[0]!.text.includes(step), `step 1's turn lists "${step}":\n${r.turns[0]!.text}`);
    assert.equal(r.talks().length, 0);
    assert.equal(r.pageTurns.length, 0, "this machine's own page chat ran no turn");
    g.open();
    await until(() => r.turns.length === 2, "step 2's turn");
    assert.ok(r.turns[1]!.text.includes(`Do ONLY this step now: ${STEPS[1]}`), r.turns[1]!.text);
    await until(() => r.taskState("t-w5") === "done", "the task to be done");
    assert.equal(r.talks().length, 0);
    assert.equal(r.pageTurns.length, 0);
  } finally {
    g.open();
  }
});
