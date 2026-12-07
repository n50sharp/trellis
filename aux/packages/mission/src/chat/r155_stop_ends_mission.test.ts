// R155 (Changi run on effibit01, 7 Dec 2026): "Stop" typed in the mission chat did not end the mission. A running step that hears the Stop ends its own
// run (owner_stopped) and the mission follows; but when no running step heard it (its machine did not answer, or the step already stopped, blocked on
// a cap or an error and with no run to steer) the overlord ends the mission itself (every step cancelled, the mission fails as "stopped").
import assert from "node:assert/strict";
import { test } from "node:test";

import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, type ChatTask } from "./api.ts";

function fixture(tasks: Record<string, ChatTask>, open: boolean | string = true, opts: { failSteer?: boolean } = {}) {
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

const lines = (f: ReturnType<typeof fixture>): string[] => f.chat.list("m1").map((m) => m.text);

test("R155: a bare Stop that reaches the running step on the main machine leaves ending the run to the runner (owner_stopped), as before", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1 .. 9" } });
  await f.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(f.local.map((p) => p["task_id"]), ["t1"], "the runner hears the Stop");
  assert.deepEqual(f.ended, [], "the runner ends its own run: the mission is not cancelled over its head");
});

test("R155: a bare Stop that no running step could hear (the main machine's runner, or a minion, did not answer) ends the mission", async () => {
  const local = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1 .. 9" } }, true, { failSteer: true });
  await local.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(local.ended, [{ id: "m1", by: "human:cheng" }]);
  assert.ok(lines(local).includes("I stopped the mission on every machine."), JSON.stringify(lines(local)));
  const remote = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } }, true, { failSteer: true });
  await remote.chat.post("m1", { text: "stop" }, "human:cheng");
  assert.deepEqual(remote.ended, [{ id: "m1", by: "human:cheng" }]);
});

test("R155: a bare Stop with nothing running (every step blocked on a cap or an error) ends the mission, on the main machine and on a minion", async () => {
  for (const assignee of ["minion:n-local", "minion:n-eff"]) {
    const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee, state: "blocked", instruction: "steps 1 .. 7" } });
    await f.chat.post("m1", { text: "Stop" }, "human:cheng");
    assert.equal(f.ended.length, 1, assignee);
    assert.equal(f.sent.filter((m) => m.kind === "task.steer").length + f.local.length, 0);
  }
});

test("R155: Stop sent to one agent whose step already stopped (blocked, nothing running) is not refused: it ends the mission", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "blocked", instruction: "steps 1 .. 7" } });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 0);
  assert.equal(f.ended.length, 1);
  const running = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } });
  await running.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(running.sent.filter((m) => m.kind === "task.steer").length, 1, "a running step hears it");
  assert.equal(running.ended.length, 0);
});

test("R155: a mission that is not running or blocked (nothing to end) says nothing more; other words never end the mission", async () => {
  const idle = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "done", instruction: "x" } }, false);
  await idle.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(lines(idle), ["Stop"]);
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "blocked", instruction: "steps" } });
  await f.chat.post("m1", { text: "please stop clicking the layers panel" }, "human:cheng");
  await f.chat.post("m1", { text: "Retry" }, "human:cheng");
  assert.equal(f.ended.length, 0);
});
