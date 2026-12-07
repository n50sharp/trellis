// Review t_8abcdbbb (independent reviewer, rx-chiefengineer F3), copied from review-repros-v1012 and turned round by card t_13f3b8df
// item 6: a skill saved by exploring with no goal was "working" whenever its steps were sent, even when the page never changed
// (Ryzen: clicks are ignored, overnight-7dec.md), so empty "God's Eye View" skills were kept as working. Now: never "working".
import assert from "node:assert/strict";
import { test } from "node:test";
import { outcomeOfReplay, testWords } from "./skilltest.ts";

test("a replay whose clicks changed nothing is NOT 'working' when the skill has no goal", () => {
  // what a Ryzen replay of the explore-saved skill returns: every click was dispatched, nothing confirmed, no goal kept
  const t = outcomeOfReplay({ status: "done", confirmed: false, message: "Ran 1 step of God's Eye View: God's Eye View." } as never, { goal: undefined } as never, "2026-12-07T00:49:49.812Z");
  assert.notEqual(t.status, "working", testWords(t));
  assert.equal(t.status, "untested");
  assert.match(testWords(t), /no goal/);
});

test("a skill with a goal in words and no end state still tests as before (working when every step ran)", () => {
  const t = outcomeOfReplay({ status: "done", message: "Ran 2 steps of Open reports." } as never, { goal: { text: "Open reports" } } as never, "2026-12-07T00:49:49.812Z");
  assert.equal(t.status, "working");
});
