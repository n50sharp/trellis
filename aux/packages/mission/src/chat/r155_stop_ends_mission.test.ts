// R155 (Changi run on effibit01, 7 Dec 2026): "Stop" typed in the mission chat did not end the mission. A bare Stop now also ends the mission
// itself (the overlord cancels every step on every machine and the mission fails as "stopped"), whether the step runs on the main machine
// (n-local, Ryzen) or on a minion, and also when the step already stopped (a blocked task has no running run to steer).
import assert from "node:assert/strict";
import { test } from "node:test";

import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, type ChatTask } from "./api.ts";

function fixture(tasks: Record<string, ChatTask>, open: boolean | string = true) {
  const local: Record<string, unknown>[] = [];
  const sent: { kind: string; to: string; payload: Record<string, unknown> }[] = [];
  const ended: Array<{ id: string; by: string }> = [];
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map((_, i) => ({ event_id: `L${n}-${i}`, seq: 100 + n + i, hash: "h" })),
    fleet: { send: async (m) => void sent.push(m) },
    tasks: { get: (id) => tasks[id] ?? null, list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid), create: async () => ({ task: { task_id: "new" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    selfNode: () => "n-local",
    localSteer: async (p) => void local.push(p),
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

test("R155: a bare Stop in the mission chat steers the running step on the main machine AND ends the mission", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1 .. 9" } });
  await f.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(f.local.map((p) => p["task_id"]), ["t1"], "the runner hears the Stop");
  assert.deepEqual(f.ended, [{ id: "m1", by: "human:cheng" }], "the mission is ended too");
  assert.ok(lines(f).includes("I stopped the mission on every machine."), JSON.stringify(lines(f)));
});

test("R155: a bare Stop with a step on a remote minion ends the mission too", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } });
  await f.chat.post("m1", { text: "stop" }, "human:cheng");
  assert.deepEqual(f.sent.filter((m) => m.kind === "task.steer").map((m) => m.to), ["n-eff"]);
  assert.deepEqual(f.ended, [{ id: "m1", by: "human:cheng" }]);
});

test("R155: Stop sent to one agent (Talk-to picked) ends the mission as well", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "running", instruction: "steps 1 .. 7" } });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 1);
  assert.equal(f.ended.length, 1);
});

test("R155: Stop to a step that already stopped (blocked, nothing running) is not refused: it ends the mission", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "blocked", instruction: "steps 1 .. 7" } });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.equal(f.sent.filter((m) => m.kind === "task.steer").length, 0);
  assert.equal(f.ended.length, 1);
});

test("R155: a mission that is not running or blocked (nothing to end) says nothing more; other words never end the mission", async () => {
  const idle = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "done", instruction: "x" } }, false);
  await idle.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.deepEqual(lines(idle), ["Stop"]);
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps" } });
  await f.chat.post("m1", { text: "please stop clicking the layers panel" }, "human:cheng");
  await f.chat.post("m1", { text: "Retry" }, "human:cheng");
  assert.equal(f.ended.length, 0);
});
