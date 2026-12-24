import { test } from "node:test";
import assert from "node:assert/strict";
import { flowState, createFlow, finishBlocker } from "./flow.ts";

const base = { welcome_done: true, mission_id: "m1", team: { size: 2, joined: 1 }, machines_online: 3 };

test("overlord step: welcome, mission, team, then operate only once setup is complete", () => {
  assert.equal(flowState({ ...base, welcome_done: false, mission_id: null }).step, "welcome");
  assert.equal(flowState({ ...base, mission_id: null }).step, "mission");
  assert.equal(flowState({ ...base, team: { size: 2, joined: 0 } }).step, "team");
  // every step done but Finish not pressed: still the Team page (it holds the Finish button)
  assert.equal(flowState(base).step, "team");
  assert.equal(flowState({ ...base, setup_complete: true }).step, "operate");
});

test("once complete the step is always operate, whatever went offline or finished", () => {
  const done = { ...base, setup_complete: true };
  assert.equal(flowState({ ...done, machines_online: 0 }).step, "operate");
  assert.equal(flowState({ ...done, mission_id: null }).step, "operate");
  assert.equal(flowState({ ...done, team: { size: 0, joined: 0 }, welcome_done: false }).step, "operate");
  assert.equal(flowState({ ...done, role: "minion", join: { state: "none" } }).step, "operate");
});

test("minion step: welcome, join, operate; no mission or team step", () => {
  const m = { role: "minion" as const, welcome_done: true, mission_id: null, team: { size: 0, joined: 0 }, machines_online: 0 };
  assert.equal(flowState({ ...m, welcome_done: false }).step, "welcome");
  assert.equal(flowState({ ...m, join: { state: "none" } }).step, "join");
  assert.equal(flowState({ ...m, join: { state: "pending", overlord: "o" } }).step, "join");
  assert.equal(flowState({ ...m, join: { state: "joined", overlord: "o" } }).step, "join");
  assert.equal(flowState({ ...m, join: { state: "joined" }, setup_complete: true }).step, "operate");
});

test("flow shape carries role, setup_complete and join", () => {
  const f = flowState({ ...base, login: "ada" });
  assert.deepEqual(f, { login: "ada", role: "overlord", step: "team", setup_complete: false, welcome_done: true, mission_id: "m1", team: { size: 2, joined: 1 }, machines_online: 3, join: { state: "none" } });
});

test("finishBlocker names the first missing step in plain words", () => {
  assert.equal(finishBlocker(flowState(base)), null);
  assert.match(finishBlocker(flowState({ ...base, welcome_done: false })) ?? "", /welcome/i);
  assert.match(finishBlocker(flowState({ ...base, mission_id: null })) ?? "", /mission/i);
  assert.match(finishBlocker(flowState({ ...base, team: { size: 0, joined: 0 } })) ?? "", /team/i);
  // invited but nobody joined yet is enough
  assert.equal(finishBlocker(flowState({ ...base, team: { size: 2, joined: 0, invited: 1 } })), null);
  assert.match(finishBlocker(flowState({ ...base, team: { size: 2, joined: 0, invited: 0 } })) ?? "", /team/i);
  const m = { role: "minion" as const, welcome_done: true, mission_id: null, team: { size: 0, joined: 0 }, machines_online: 0 };
  assert.match(finishBlocker(flowState({ ...m, join: { state: "pending" } })) ?? "", /join/i);
  assert.equal(finishBlocker(flowState({ ...m, join: { state: "joined" } })), null);
});

test("createFlow gathers the deps", async () => {
  const f = createFlow({ welcomeDone: async () => true, missionId: async () => null, team: async () => ({ size: 0, joined: 0 }), machinesOnline: async () => 1 });
  assert.deepEqual(await f.get("ada"), flowState({ login: "ada", welcome_done: true, mission_id: null, team: { size: 0, joined: 0 }, machines_online: 1 }));
  const g = createFlow({ welcomeDone: async () => false, setupComplete: async () => true, missionId: async () => null, team: async () => ({ size: 0, joined: 0 }), machinesOnline: async () => 0 });
  assert.equal((await g.get("ada")).step, "operate");
});
