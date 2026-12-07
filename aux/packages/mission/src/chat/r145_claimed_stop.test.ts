// R145 (Ryzen v1.0.11, mission m-01M966Y9DYFVBVE8RGV06FW520): the chat "Stop" to minion:n-local was refused with E_CONFLICT
// "minion:n-local has no running task ... (its task ... is claimed)". A claimed task is on its machine already: it takes the words.
import assert from "node:assert/strict";
import { test } from "node:test";

import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, type ChatTask } from "./api.ts";

function fixture(tasks: Record<string, ChatTask>) {
  const local: Record<string, unknown>[] = [];
  const sent: { kind: string; to: string; payload: Record<string, unknown> }[] = [];
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map((_, i) => ({ event_id: `L${n}-${i}`, seq: 100 + n + i, hash: "h" })),
    fleet: { send: async (m) => void sent.push(m) },
    tasks: { get: (id) => tasks[id] ?? null, list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid), create: async () => ({ task: { task_id: "new" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    selfNode: () => "n-local",
    localSteer: async (p) => void local.push(p),
    newMsgId: () => `c${++n}`,
  });
  return { chat, local, sent };
}

test("R145: Stop to the main machine's claimed task reaches its own runner (no E_CONFLICT)", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "claimed", instruction: "steps 1, 2, ... 8" } });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-local" }, "human:cheng");
  assert.deepEqual(f.local, [{ task_id: "t1", text: "Stop", by: "human:cheng" }]);
  await f.chat.post("m1", { text: "Stop", to: "main" }, "human:cheng");
  assert.equal(f.local.length, 2);
});

test("R145: a minion's claimed task gets the steer too; a claimed task is picked over an older ended one", async () => {
  const f = fixture({
    t0: { task_id: "t0", mission_id: "m1", assignee: "minion:n-eff", state: "done" },
    t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "claimed" },
    t2: { task_id: "t2", mission_id: "m1", assignee: "minion:n-eff", state: "done" },
  });
  await f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng");
  assert.deepEqual(f.sent, [{ kind: "task.steer", to: "n-eff", payload: { task_id: "t1", text: "Stop", by: "human:cheng" } }]);
});

test("R145: a task that is only ready (on no machine yet) is still refused plainly", async () => {
  const f = fixture({ t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-eff", state: "ready" } });
  await assert.rejects(f.chat.post("m1", { text: "Stop", to: "minion:n-eff" }, "human:cheng"), (e: Error) => /has no running task.*is ready/.test(e.message));
});
