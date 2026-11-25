// T148: planner JSON `gaps` are passed to onPlanGap after the plan is stored.
import { test } from "node:test";
import assert from "node:assert/strict";
import { planGaps } from "./turn.ts";

test("planGaps reads gaps: [{step, need}] and ignores junk", () => {
  assert.deepEqual(planGaps(JSON.stringify({ steps: [], gaps: [{ step: 2, need: "drive app" }, { need: " " }, 5] })), [{ step: 2, need: "drive app" }]);
  assert.deepEqual(planGaps("{not json"), []);
  assert.deepEqual(planGaps(JSON.stringify({ steps: [] })), []);
});
