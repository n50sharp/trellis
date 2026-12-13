// N22: the mode questions the mission runner asks (trust/policy.ts), one table for all three modes and for no mode at all.
import { test } from "node:test";
import assert from "node:assert/strict";
import { askBeforeEachStep, askOnceAtStart, askWhenUnconfirmed, reportNoAnswer } from "./policy.ts";

const MODES = ["advisor", "operator", "supervisor", undefined] as const;

test("N22 policy: Apprentice asks before each step, Operator once at the start, Supervisor never; no mode asks nothing up front", () => {
  assert.deepEqual(MODES.map(askBeforeEachStep), [true, false, false, false]);
  assert.deepEqual(MODES.map(askOnceAtStart), [false, true, false, false]);
});

test("N22 policy: an unconfirmed step asks the owner and a run that got no answer says so, in every mode but Supervisor", () => {
  assert.deepEqual(MODES.map(askWhenUnconfirmed), [true, true, false, true]);
  assert.deepEqual(MODES.map(reportNoAnswer), [true, true, false, true]);
});
