// "Stop" typed in the mission's Agent Chat (Talk to the machine, or to the Mission agent) was handed to the
// agent's model, which answered "Stopped - nothing was changed on screen" while the mission kept running until it was archived. A bare Stop in a
// mission's chat now ends the mission in code (stopMission), on the main machine and on a minion, and says what happened.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Alerts, memoryNotifications } from "../chat/alerts.ts";
import { MissionChat, type ChatTask } from "../chat/api.ts";
import { createAssist as createAssistReal } from "./assist.ts";

const createAssist = (d: Parameters<typeof createAssistReal>[0]) =>
  createAssistReal({ agentName: () => "", stateDir: fs.mkdtempSync(path.join(os.tmpdir(), "r155-assist-")), ...d });

const MACHINES = [
  { node: "n_eff", name: "effibit01 (Windows)", online: true },
  { node: "n-local", name: "main machine", online: true },
];
const NO_WORK = { take: async () => ({ task_id: "t", moved_to_running: false }), stop: async () => 0, status: () => "" };

function fixture(stop: (mission: string, by: string) => Promise<string | null>) {
  const turns: string[] = [];
  const stops: Array<[string, string]> = [];
  const assist = createAssist({
    runTurn: async (p: string) => (turns.push(p), JSON.stringify({ say: "Stopped - nothing was changed on screen.", patch: null })),
    machines: () => MACHINES,
    machineTurn: async (_node: string, text: string) => (turns.push(text), "Stopped - nothing was changed on screen."),
    work: NO_WORK as never,
    missionBrief: () => "brief",
    stopMission: async (mission: string, by: string) => (stops.push([mission, by]), stop(mission, by)),
  } as never);
  return { assist, turns, stops };
}

test("R155: Stop to a minion in a mission's chat ends the mission and the machine's agent is not asked", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", to: "machine:n_eff", by: "human:cheng" });
  assert.deepEqual(f.stops, [["m1", "human:cheng"]]);
  assert.match(r.say, /stopped the mission/i);
  assert.doesNotMatch(r.say, /nothing was changed on screen/i);
  assert.deepEqual(f.turns, [], "no model turn ran");
});

test("R155: Stop to the main machine (n-local, Ryzen) ends the mission", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "stop", to: "machine:n-local", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
  assert.deepEqual(f.turns, []);
});

test("R155: Stop to the Mission agent ends the mission", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop.", to: "mission", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
  assert.deepEqual(f.turns, []);
});

test("R155: Stop in the chat helper's own chat (no `to`) of a running mission ends it too", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", by: "human:cheng" });
  assert.equal(f.stops.length, 1);
  assert.match(r.say, /stopped the mission/i);
});

test("R155: a mission with nothing to stop (not running or blocked) leaves Stop to the agent as before; other words never stop it", async () => {
  const f = fixture(async () => null);
  const r = await f.assist.ask({ screen: "operate", mission_id: "m1", text: "Stop", to: "machine:n_eff", by: "human:cheng" });
  assert.equal(f.stops.length, 1, "asked once");
  assert.match(r.say, /nothing was changed on screen/i, "the agent answered");
  const g = fixture(async () => "I stopped the mission on every machine.");
  await g.assist.ask({ screen: "operate", mission_id: "m1", text: "how is it going", to: "machine:n_eff", by: "human:cheng" });
  await g.assist.ask({ screen: "operate", mission_id: "m1", text: "stop clicking the layers panel and read it", to: "machine:n_eff", by: "human:cheng" });
  assert.equal(g.stops.length, 0);
});

test("R155: a Stop with no mission selected is never a mission stop", async () => {
  const f = fixture(async () => "I stopped the mission on every machine.");
  await f.assist.ask({ screen: "operate", text: "Stop", by: "human:cheng" }).catch(() => undefined);
  assert.equal(f.stops.length, 0);
});

// ---- R155 in MissionChat (merged from chat/r155_stop_ends_mission.test.ts) ----

function chatFixture(tasks: Record<string, ChatTask>, open: boolean | string = true, opts: { failSteer?: boolean } = {}) {
  const local: Record<string, unknown>[] = [];
  const sent: { kind: string; to: string; payload: Record<string, unknown> }[] = [];
  const ended: Array<{ id: string; by: string }> = [];
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map((_, i) => ({ event_id: `L${n}-${i}`, seq: 100 + n + i, hash: "h" })),
    fleet: {
      send: async (m) => {
        if (opts.failSteer) throw new Error(`${m.to} is offline`);
        sent.push(m);
      },
    },
    tasks: { get: (id) => tasks[id] ?? null, list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid), create: async () => ({ task: { task_id: "new" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    selfNode: () => "n-local",
    localSteer: async (p) => {
      if (opts.failSteer) throw new Error("the main machine has no runner for this task");
      local.push(p);
    },
    stopIfOpen: async (id, by) => {
      if (!open) return null;
      ended.push({ id, by });
      return { said: typeof open === "string" ? open : "I stopped the mission on every machine." };
    },
    newMsgId: () => `c${++n}`,
  });
  return { chat, local, sent, ended };
}

const chatLines = (f: ReturnType<typeof chatFixture>): string[] => f.chat.list("m1").map((m) => m.text);

test("R155: a bare Stop that reaches the running step on the main machine leaves ending the run to the runner (owner_stopped), as before", async () => {
  const f = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1 .. 9" } });
  await f.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(f.local.map((p) => p["task_id"]), ["t1"], "the runner hears the Stop");
  assert.deepEqual(f.ended, [], "the runner ends its own run: the mission is not cancelled over its head");
});

test("R155: a bare Stop that no running step could hear (the main machine's runner, or a minion, did not answer) ends the mission", async () => {
  const local = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1 .. 9" } }, true, { failSteer: true });
  await local.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(local.ended, [{ id: "m1", by: "human:cheng" }]);
  assert.ok(chatLines(local).includes("I stopped the mission on every machine."), JSON.stringify(chatLines(local)));
  const remote = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } }, true, { failSteer: true });
  await remote.chat.post("m1", { text: "stop" }, "human:cheng");
  assert.deepEqual(remote.ended, [{ id: "m1", by: "human:cheng" }]);
});

test("R155: a bare Stop with nothing running (every step blocked on a cap or an error) ends the mission, on the main machine and on a minion", async () => {
  for (const assignee of ["minion:n-local", "minion:n-eff"]) {
    const f = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee, state: "blocked", instruction: "steps 1 .. 7" } });
    await f.chat.post("m1", { text: "Stop" }, "human:cheng");
    assert.equal(f.ended.length, 1, assignee);
    assert.equal(f.sent.filter((m) => m.kind === "task.steer").length + f.local.length, 0);
  }
});

test("R155: Stop sent to one agent whose step already stopped (blocked, nothing running) is not refused: it ends the mission", async () => {
  const f = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "blocked", instruction: "steps 1 .. 7" } });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 0);
  assert.equal(f.ended.length, 1);
  const running = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } });
  await running.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(running.sent.filter((m) => m.kind === "task.steer").length, 1, "a running step hears it");
  assert.equal(running.ended.length, 0);
});

test("R155: a mission that is not running or blocked (nothing to end) says nothing more; other words never end the mission", async () => {
  const idle = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "done", instruction: "x" } }, false);
  await idle.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(chatLines(idle), ["Stop"]);
  const f = chatFixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "blocked", instruction: "steps" } });
  await f.chat.post("m1", { text: "please stop clicking the layers panel" }, "human:cheng");
  await f.chat.post("m1", { text: "Retry" }, "human:cheng");
  assert.equal(f.ended.length, 0);
});
