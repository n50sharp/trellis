// R157 (Changi run on Ryzen, 7 Dec 2026): a mission pinned to Ryzen only was shown "blocked: A machine is offline" every few seconds because a machine
// the mission does not use (the Linux test minion) was offline. Only the machines a mission's steps use may block it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { HEARTBEAT_INTERVAL_MS, degraded, type DegradedInput } from "./degraded.ts";

const NOW = 1_000_000;
const ago = (beats: number) => NOW - beats * HEARTBEAT_INTERVAL_MS;

// M1 is pinned to Ryzen (its step runs there); the Linux minion only holds a clean-up task of M1 that waits for the steps to end
const tasks: DegradedInput["tasks"] = [
  { task_id: "step", mission_id: "M1", state: "running", minion: "minion:ryzen" },
  { task_id: "cleanup", mission_id: "M1", state: "running", minion: "minion:linux" },
];

test("R157: an offline machine the mission's steps do not use does not block the mission", () => {
  const out = degraded({
    tasks,
    lastSeen: { ryzen: ago(0) }, // the Linux minion never said hello: offline
    missions: { M1: { state: "running" } },
    used: { M1: ["ryzen"] },
    now: NOW,
  });
  assert.deepEqual(out.missions, []);
  assert.deepEqual(out.tasks.filter((t) => t.degraded).map((t) => t.task_id), [], "its clean-up task on the unused machine is not shown degraded either");
});

test("R157: a mission blocked only by an unused machine goes back to running", () => {
  const out = degraded({
    tasks,
    lastSeen: { ryzen: ago(0) },
    missions: { M1: { state: "blocked", reason: "minion_offline" } },
    used: { M1: ["ryzen"] },
    now: NOW,
  });
  assert.deepEqual(out.missions.map((m) => `${m.mission_id} ${m.from}->${m.to} ${m.reason}`), ["M1 blocked->running minion_online"]);
});

test("R157: a machine the mission's steps use still blocks it when it is offline", () => {
  const out = degraded({
    tasks,
    lastSeen: { linux: ago(0) }, // Ryzen, which runs the step, is the one that went silent
    missions: { M1: { state: "running" } },
    used: { M1: ["ryzen"] },
    now: NOW,
  });
  assert.deepEqual(out.tasks.filter((t) => t.degraded).map((t) => t.task_id), ["step"]);
  assert.deepEqual(out.missions.map((m) => `${m.mission_id} ${m.from}->${m.to} ${m.reason}`), ["M1 running->blocked minion_offline"]);
});

test("R157: both machines used and one offline: blocked; a mission without a `used` list behaves as before", () => {
  const both = degraded({ tasks, lastSeen: { ryzen: ago(0) }, missions: { M1: { state: "running" } }, used: { M1: ["ryzen", "linux"] }, now: NOW });
  assert.deepEqual(both.missions.map((m) => `${m.mission_id} ${m.to}`), ["M1 blocked"]);
  const old = degraded({ tasks, lastSeen: { ryzen: ago(0) }, missions: { M1: { state: "running" } }, now: NOW });
  assert.deepEqual(old.missions.map((m) => `${m.mission_id} ${m.to}`), ["M1 blocked"]);
});
