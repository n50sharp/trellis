// R117 review 2: the explore closing message about kept read operations matches what really happened to the save.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exploreClosing } from "./explore_chat.ts";

const base = { saved: [], steps: 0, refused: 0 };

test("kept read operations: the closing says they were kept and repeats the save's own words, and does not offer the already-saved ops review", () => {
  const end = { ...base, ops: { kept: [{ name: "quakes", title: "Earthquakes feed" }], review_id: "r1", total: 1, savedMessage: "Sent for your OK in the change review" } };
  const msg = exploreClosing("Fake map", end as never, "", undefined, undefined);
  assert.match(msg, /I also kept one read operation \(Earthquakes feed\) for plans and watches\. Sent for your OK in the change review\./);
  assert.doesNotMatch(msg, /keep, drop, or rename/);
});

test("a save that failed is not reported as kept; the owner is pointed to the ops review where the calls still are", () => {
  const end = { ...base, ops: { kept: [], review_id: "r1", total: 1, saveFailed: true } };
  const msg = exploreClosing("Fake map", end as never, "", undefined, undefined);
  assert.doesNotMatch(msg, /I also kept/);
  assert.match(msg, /could not save them; you can keep, drop, or rename them in the ops review/);
});
