// The @trellis/fleet package surface: the queue store, gating, projection and fleet.tasks API.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as fleet from "./index.ts";

test("exports the A9 work queue", () => {
  for (const name of ["TaskStore", "TaskProjection", "FleetTasks", "fleetTaskHandlers", "gatedState", "promoteChildren", "isAssignee"]) {
    assert.equal(typeof (fleet as Record<string, unknown>)[name], "function", name);
  }
  assert.deepEqual([...fleet.TASK_EVENT_KINDS], ["task_assigned", "task_claimed", "task_progress", "task_result", "task_blocked"]);
  assert.deepEqual([...fleet.FLEET_TASK_METHODS], ["fleet.tasks.create", "fleet.tasks.get", "fleet.tasks.list", "fleet.tasks.comment", "fleet.tasks.attach"]);
  assert.deepEqual([...fleet.TASK_STATES], ["todo", "ready", "claimed", "running", "returned", "review", "accepted", "blocked", "done"]);
});
