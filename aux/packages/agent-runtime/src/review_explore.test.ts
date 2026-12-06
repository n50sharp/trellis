// D110a: an exploring run is reviewed like a turn: a run that tried nothing is trivial, a run that wasted presses always has a reason.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exploreReviewReason } from "./review.ts";

test("D110a: exploreReviewReason: nothing tried is trivial; wasted presses and mixed results give a reason", () => {
  assert.equal(exploreReviewReason({ tried: 0, covered: 0, failed: 0, wasted: 0 }), null);
  assert.match(exploreReviewReason({ tried: 4, covered: 0, failed: 4, wasted: 9 })!, /9 presses got nothing/);
  assert.match(exploreReviewReason({ tried: 4, covered: 2, failed: 2, wasted: 1 })!, /some items worked/);
  assert.match(exploreReviewReason({ tried: 1, covered: 1, failed: 0, wasted: 0 })!, /1 item tried/);
  assert.notEqual(exploreReviewReason({ tried: 0, covered: 0, failed: 0, wasted: 0, timed: 1 }), null, "a learned timeout is worth a review");
});
