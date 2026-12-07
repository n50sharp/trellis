// Review repro for card t_f4f692b4: does the owner's bare "Stop" reach a running task when the chat post carries no `to`
// (mission/static/chat.mjs sends { text } alone when the Talk-to picker is empty)?
import assert from "node:assert/strict";
import { test } from "node:test";

import { Alerts, memoryNotifications } from "./alerts.ts";
import { MissionChat, type ChatTask } from "./api.ts";

function fixture(tasks: Record<string, ChatTask>) {
  const local: Record<string, unknown>[] = [];
  const sent: { kind: string; to: string; payload: Record<string, unknown> }[] = [];
  const stops: string[] = [];
  let n = 0;
  const chat = new MissionChat({
    append: async (evs) => evs.map((_, i) => ({ event_id: `L${n}-${i}`, seq: 100 + n + i, hash: "h" })),
    fleet: { send: async (m) => void sent.push(m) },
    tasks: { get: (id) => tasks[id] ?? null, list: (mid) => Object.values(tasks).filter((t) => t.mission_id === mid), create: async () => ({ task: { task_id: "new" } }) },
    approvals: { decide: async () => undefined },
    alerts: new Alerts({ notifications: memoryNotifications(), interests: () => [] }),
    selfNode: () => "n-local",
    localSteer: async (p) => void local.push(p),
    stopMission: async (id) => (stops.push(id), { said: "stopped" }),
    newMsgId: () => `c${++n}`,
  });
  return { chat, local, sent, stops };
}

test("REVIEW fixed: a bare 'Stop' posted with no `to` reaches every running or claimed task of the mission", async () => {
  const f = fixture({
    t1: { task_id: "t1", mission_id: "m1", assignee: "minion:n-local", state: "running", instruction: "steps 1, 2, ... 8" },
    t2: { task_id: "t2", mission_id: "m1", assignee: "minion:n-eff", state: "claimed", instruction: "steps 1 .. 7" },
  });
  await f.chat.post("m1", { text: "Stop" }, "human:cheng");
  assert.equal(f.local.length, 1, JSON.stringify(f.local));
  assert.equal(f.local[0]!["task_id"], "t1");
  assert.equal(f.local[0]!["text"], "Stop");
  const steer = f.sent.filter((m) => m.kind === "task.steer");
  assert.equal(steer.length, 1, JSON.stringify(f.sent));
  assert.equal(steer[0]!.to, "n-eff");
  assert.equal(steer[0]!.payload["task_id"], "t2");
  assert.equal(f.stops.length, 0, "stopMission not called");
});
