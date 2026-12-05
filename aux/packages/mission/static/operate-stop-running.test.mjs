// R113m: the owner can stop a RUNNING mission: the Operation page offers Stop (and hides Start) while a mission runs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { startAvailability } from "./operate.mjs";

test("a running mission can be stopped, not continued or started", () => {
  const a = startAvailability({ mission_id: "m1", state: "running" });
  assert.equal(a.canStop, true);
  assert.equal(a.canContinue, false);
  assert.equal(a.canStart, false);
  assert.match(a.reason, /already running/);
});

test("a planned or finished mission has no Stop", () => {
  for (const state of ["draft", "planned", "done", "failed"]) {
    assert.ok(!startAvailability({ mission_id: "m1", state }).canStop, state);
  }
});
