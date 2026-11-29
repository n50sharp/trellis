// Card t_9ecd4077: planner assignment to the main machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withOverlordRow, planningFleetStatus } from "./plan_self.ts";
import { onlineMinions } from "../../mission/src/plan/parse.ts";
import { parsePlanReply, planningPrompt } from "../../mission/src/plan/turn.ts";

const status = { node_id: "n_ryzen", nodes: [{ node_id: "n_min", state: "active", scopes: ["work"] }] };
const ctxFor = (minions: ReturnType<typeof onlineMinions>) =>
  ({ mission: { mission_id: "m1", objective: "o", success_criteria: ["c"], scope: null, apps: ["https://app.test"], time_window: null, constraints: [], interests: [], state: "draft", plan_revision: 0 }, allowed_apps: ["https://app.test"], minions }) as never;
const plan = (assignee: string) => JSON.stringify({ steps: [{ instruction: "do", assignee, app_origin: "https://app.test", criterion_refs: [1] }] });

test("the overlord is an online planning target when it has panes", () => {
  const ms = onlineMinions(withOverlordRow(status, { hasPanes: true, host: "ryzen" }));
  assert.deepEqual(ms.map((m) => m.node_id), ["n_min", "n_ryzen"]);
  assert.deepEqual(ms[1]!.capabilities, ["main-machine", "pane", "host:ryzen"]);
  assert.match(planningPrompt(ctxFor(ms)), /minion:n_ryzen (name=ryzen )?capabilities=\[main-machine, pane, host:ryzen\]/);
});

test("a plan assigned to the main machine is accepted; before, it was refused", () => {
  const withSelf = ctxFor(onlineMinions(withOverlordRow(status, { hasPanes: true, host: "ryzen" })));
  const r = parsePlanReply(plan("minion:n_ryzen"), withSelf);
  assert.equal(r.ok, true);
  const without = ctxFor(onlineMinions(status));
  assert.equal(parsePlanReply(plan("minion:n_ryzen"), without).ok, false);
});

test("no panes, no id, or already listed: the status is untouched", () => {
  assert.equal(withOverlordRow(status, { hasPanes: false }), status);
  const listed = { node_id: "n_ryzen", nodes: [{ node_id: "n_ryzen", state: "active" }] };
  assert.equal(withOverlordRow(listed, { hasPanes: true }), listed);
});

test("planningFleetStatus takes the id from core.hello when fleet.status has none", async () => {
  const f = planningFleetStatus({ fleetStatus: async () => ({ nodes: [] }), hello: async () => ({ node_id: "n_h" }), hasPanes: () => true, host: "ryzen" });
  assert.deepEqual(onlineMinions(await f()).map((m) => m.node_id), ["n_h"]);
  const g = planningFleetStatus({ fleetStatus: async () => ({ nodes: [] }), hello: async () => ({ node_id: "n_h" }), hasPanes: () => false });
  assert.deepEqual(onlineMinions(await g()), []);
});
