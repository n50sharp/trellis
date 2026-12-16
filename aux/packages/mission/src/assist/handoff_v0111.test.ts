// The helper hands a machine ALL of its steps in ONE take_work, in the owner's order,
// clean-up last. Before: it handed one step per take_work, so the owner's 5 steps became 5 tasks and the clean-up (step 5)
// could arrive 2nd (the helper picks the order every turn and the machine runs its tasks in arrival order).
// The rules are read here; what the take_work tool does with them is tested in aux-node wire_ui_overlord.test.ts (D48).
import assert from "node:assert/strict";
import { test } from "node:test";

import { HANDOFF_HELP } from "./assist.ts";

test("D48: the hand-off rules ask for ONE take_work per machine with every step of it, in order, clean-up last", () => {
  assert.match(HANDOFF_HELP, /ONE take_work per machine/);
  assert.match(HANDOFF_HELP, /every step of that machine/);
  assert.match(HANDOFF_HELP, /clean-up step last/i);
});
