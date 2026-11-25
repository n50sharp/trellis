import { test } from "node:test";
import assert from "node:assert/strict";
import { flowState, createFlow } from "./flow.ts";

const base = { welcome_done: true, mission_id: "m1", team: { size: 2, joined: 1 }, machines_online: 3 };

test("flow step for the five states", () => {
  assert.equal(flowState({ ...base, welcome_done: false, mission_id: null }).step, "welcome");
  assert.equal(flowState({ ...base, mission_id: null }).step, "mission");
  assert.equal(flowState({ ...base, team: { size: 2, joined: 0 } }).step, "team");
  assert.equal(flowState(base).step, "operate");
  assert.equal(flowState({ ...base, welcome_done: false }).step, "welcome");
});

test("createFlow gathers the deps", async () => {
  const f = createFlow({ welcomeDone: async () => true, missionId: async () => null, team: async () => ({ size: 0, joined: 0 }), machinesOnline: async () => 1 });
  assert.deepEqual(await f.get("ada"), { login: "ada", step: "mission", welcome_done: true, mission_id: null, team: { size: 0, joined: 0 }, machines_online: 1 });
});
