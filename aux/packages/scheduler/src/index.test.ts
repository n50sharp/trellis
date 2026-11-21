import { test } from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_GRACE_S,
  DEFAULT_OVERLAP_POLICY,
  next,
  PACKAGE,
  parseSchedule,
  registerProjection,
  Scheduler,
  SCHEDULER_PROJECTION_NAME,
  SCHEDULER_SCHEMA_VERSION,
} from "./index.ts";

test("public API exports expected symbols and defaults", () => {
  assert.equal(PACKAGE, "@trellis/scheduler");
  assert.equal(DEFAULT_GRACE_S, 600);
  assert.equal(DEFAULT_OVERLAP_POLICY, "skip");
  assert.equal(SCHEDULER_PROJECTION_NAME, "scheduler");
  assert.equal(SCHEDULER_SCHEMA_VERSION, 1);
  assert.equal(typeof parseSchedule, "function");
  assert.equal(typeof next, "function");
  assert.equal(typeof Scheduler, "function");
  assert.equal(typeof registerProjection, "function");
});
