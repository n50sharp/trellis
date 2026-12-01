// R87 (v0.11.2): capText gives the owner one plain line when a task stops on a cap or an error.
import { test } from "node:test";
import assert from "node:assert/strict";
import { capText, CAP_REASONS, stepFromSummary } from "./cap_text.ts";

const base = { step: 2, steps: 5, stepText: "Open the form and fill it in", minutes: 10 };

test("wall_cap: ran out of time, with step, step text and minutes", () => {
  assert.equal(capText({ reason: "wall_cap", ...base }), "Ran out of time on step 2 of 5 (Open the form and fill it in) after 10 minutes");
});

test("one minute reads 'after 1 minute'", () => {
  assert.equal(capText({ reason: "wall_cap", ...base, minutes: 1 }), "Ran out of time on step 2 of 5 (Open the form and fill it in) after 1 minute");
});

test("wall_cap with no minutes leaves the 'after' part out", () => {
  assert.equal(capText({ reason: "wall_cap", step: 1, steps: 1, stepText: "Look" }), "Ran out of time on step 1 of 1 (Look)");
});

test("turn_cap, tool_cap and token_cap each say their own plain thing", () => {
  assert.equal(capText({ reason: "turn_cap", ...base }), "Used all its model calls on step 2 of 5 (Open the form and fill it in)");
  assert.equal(capText({ reason: "tool_cap", ...base }), "Used all its tool calls on step 2 of 5 (Open the form and fill it in)");
  assert.equal(capText({ reason: "token_cap", ...base }), "Hit its token limit on step 2 of 5 (Open the form and fill it in)");
});

test("agent_crash and error: stopped with an error, short reason after the colon", () => {
  assert.equal(capText({ reason: "agent_crash", ...base, detail: "model unreachable\nstack line" }), "Stopped with an error on step 2 of 5: model unreachable");
  assert.equal(capText({ reason: "error", step: 3, steps: 3, detail: "boom" }), "Stopped with an error on step 3 of 3: boom");
  assert.equal(capText({ reason: "agent_crash", ...base }), "Stopped with an error on step 2 of 5");
});

test("the step text is cut at 80 characters", () => {
  const long = "x".repeat(200);
  const line = capText({ reason: "wall_cap", ...base, stepText: long })!;
  assert.match(line, /\(x{79}…\)/);
});

test("other reasons (capability_gap, app_crash...) get no cap line", () => {
  for (const r of ["capability_gap", "app_crash", "owner_denied", "cancelled", ""]) assert.equal(capText({ reason: r, ...base }), undefined);
});

test("CAP_REASONS lists the reasons that get a line", () => {
  assert.deepEqual([...CAP_REASONS].sort(), ["agent_crash", "error", "token_cap", "tool_cap", "turn_cap", "wall_cap"]);
});

test("stepFromSummary reads 'Step N:' at the start of a note, any case", () => {
  assert.equal(stepFromSummary("Step 2: opened the form"), 2);
  assert.equal(stepFromSummary("  step 12 - done"), 12);
  assert.equal(stepFromSummary("opened step 2 of the form"), undefined);
  assert.equal(stepFromSummary("Step: none"), undefined);
});
