// T114 degraded table: a minion that misses 3 heartbeats (E18-S02) shows its running tasks degraded and the
// mission blocked (orphan mode, no re-plan, spec 009 "Not in this slice"); back online the mission runs again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HEARTBEAT_INTERVAL_MS, degraded, minionOffline, type DegradedInput } from "./degraded.ts";

const NOW = 1_000_000;
const ago = (beats: number) => NOW - beats * HEARTBEAT_INTERVAL_MS;

test("offline after 3 missed heartbeats, never seen counts as offline", () => {
  assert.equal(minionOffline(ago(2.9), NOW), false);
  assert.equal(minionOffline(ago(3), NOW), false);
  assert.equal(minionOffline(ago(3.1), NOW), true);
  assert.equal(minionOffline(undefined, NOW), true);
});

const tasks: DegradedInput["tasks"] = [
  { task_id: "t1", mission_id: "M1", state: "running", minion: "minion:m-a" },
  { task_id: "t2", mission_id: "M1", state: "claimed", minion: "minion:m-a" },
  { task_id: "t3", mission_id: "M2", state: "running", minion: "m-b" },
];

const cases: { name: string; lastSeen: Record<string, number>; missions: DegradedInput["missions"]; deg: string[]; moves: string[] }[] = [
  { name: "all online", lastSeen: { "m-a": ago(1), "m-b": ago(0) },
    missions: { M1: { state: "running" }, M2: { state: "running" } }, deg: [], moves: [] },
  { name: "m-a offline: only its running task degraded, M1 blocked", lastSeen: { "m-a": ago(4), "m-b": ago(0) },
    missions: { M1: { state: "running" }, M2: { state: "running" } }, deg: ["t1"], moves: ["M1 running->blocked minion_offline"] },
  { name: "still offline: already blocked, no repeat move", lastSeen: { "m-a": ago(9), "m-b": ago(0) },
    missions: { M1: { state: "blocked", reason: "minion_offline" }, M2: { state: "running" } }, deg: ["t1"], moves: [] },
  { name: "back online: M1 runs again", lastSeen: { "m-a": ago(0), "m-b": ago(0) },
    missions: { M1: { state: "blocked", reason: "minion_offline" }, M2: { state: "running" } }, deg: [], moves: ["M1 blocked->running minion_online"] },
  { name: "blocked for another reason stays blocked when online", lastSeen: { "m-a": ago(0), "m-b": ago(0) },
    missions: { M1: { state: "blocked", reason: "capability_gap" }, M2: { state: "running" } }, deg: [], moves: [] },
  { name: "m-b never seen: M2 blocked", lastSeen: { "m-a": ago(0) },
    missions: { M1: { state: "running" }, M2: { state: "running" } }, deg: ["t3"], moves: ["M2 running->blocked minion_offline"] },
];

for (const c of cases) {
  test(`degraded: ${c.name}`, () => {
    const out = degraded({ tasks, lastSeen: c.lastSeen, missions: c.missions, now: NOW });
    assert.deepEqual(out.tasks.filter((t) => t.degraded).map((t) => t.task_id), c.deg);
    assert.deepEqual(out.missions.map((m) => `${m.mission_id} ${m.from}->${m.to} ${m.reason}`), c.moves);
  });
}
