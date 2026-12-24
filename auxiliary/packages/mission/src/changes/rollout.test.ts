import assert from "node:assert/strict";
import { test } from "node:test";
import { createRollout } from "./rollout.ts";

function setup() {
  const sent: { to: string; kind: string }[] = [];
  const events: any[] = [];
  const created: any[] = [];
  const tasks: any = {
    get: (id: string) => (id === "t1" ? { task_id: "t1", mission_id: "m1", assignee: "minion:a", instruction: "do X", state: "blocked" } : null),
    list: () => [{ task_id: "t1", mission_id: "m1", assignee: "minion:a" }, { task_id: "t2", mission_id: "m1", assignee: "capability:web", minion: "minion:b" }],
    create: async (p: any) => (created.push(p), { task: { task_id: "t9" } }),
  };
  const fleetmem: any = { store: { since: () => [], currentVersion: () => 3 }, fleet: { send: async (m: any) => void sent.push(m) } };
  const r = createRollout({ fleetmem, tasks, append: async (e: any) => (events.push(...e), []) as any, fleet: { send: async () => ({}) }, reportTimeoutMs: 5000 });
  return { r, sent, events, created };
}
const prop = { proposal_id: "p1", mission_id: "m1", task_id: "t1", tier: "T1", decided_by: "cheng", version: 3 };

test("approve: push to the mission's minions only, task re-issued once after report, one mission_change", async () => {
  const { r, sent, events, created } = setup();
  const p = r.onChangeDecided({ ...prop, decision: "approved" });
  await new Promise((x) => setTimeout(x, 10));
  assert.deepEqual(sent.map((s) => s.to).sort(), ["a", "b"]);
  assert.equal(created.length, 0);
  r.onMinionReport("a");
  r.onMinionReport("b", 3);
  await p;
  await r.onChangeDecided({ ...prop, decision: "approved" });
  assert.equal(created.length, 1);
  assert.equal(created[0].idempotency_key, "change:p1");
  // A mission task body (the minion mission runner reads mission_id and instruction from it).
  assert.deepEqual(JSON.parse(created[0].body), { mission_id: "m1", instruction: "do X" });
  assert.equal(events.length, 2);
  assert.equal(events[0].kind, "mission_change");
  assert.equal(events[0].payload.approved_by, "human:cheng");
  // The waiting task is closed by its re-issue: a final block naming the new task.
  assert.equal(events[1].kind, "task_blocked");
  assert.equal(events[1].payload.final, true);
  assert.equal(events[1].payload.reissued_as, "t9");
});

test("reject: task stays blocked, event carries the note, nothing pushed", async () => {
  const { r, sent, events, created } = setup();
  await r.onChangeDecided({ ...prop, decision: "rejected", note: "too broad" });
  assert.equal(sent.length + created.length, 0);
  assert.equal(events[0].payload.decision, "rejected");
  assert.equal(events[0].payload.note, "too broad");
});
