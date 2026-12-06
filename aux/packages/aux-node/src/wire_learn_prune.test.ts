// R113g (F10): the two Watch/Learn maps that grew for the whole life of the node are now capped (oldest goes first),
// and an add-on tab's page title is forgotten once the tab is gone.
import assert from "node:assert/strict";
import { test } from "node:test";
import { setCapped, forgetClosedTitles, EXT_TITLES_CAP, ENDED_CAP } from "./wire_learn.ts";

test("setCapped keeps the newest entries and never grows past the cap", () => {
  const m = new Map<string, number>();
  for (let i = 0; i < 25; i++) setCapped(m, `k${i}`, i, 10);
  assert.equal(m.size, 10);
  assert.deepEqual([...m.keys()], Array.from({ length: 10 }, (_, i) => `k${i + 15}`));
});

test("setCapped: writing a key again makes it the newest, so it is not the next one dropped", () => {
  const m = new Map<string, number>();
  setCapped(m, "a", 1, 3);
  setCapped(m, "b", 2, 3);
  setCapped(m, "c", 3, 3);
  setCapped(m, "a", 10, 3);
  setCapped(m, "d", 4, 3);
  assert.deepEqual([...m.entries()], [["c", 3], ["a", 10], ["d", 4]]);
});

test("forgetClosedTitles drops titles of tabs that are no longer listed, keeps the open ones", () => {
  const m = new Map([["x-1", "Inbox"], ["x-2", "Docs"], ["x-3", "Chat"]]);
  forgetClosedTitles(m, [{ pane_id: "x-2" }, { pane_id: "x-9" }]);
  assert.deepEqual([...m.keys()], ["x-2"]);
});

test("the caps are real numbers big enough for a working day", () => {
  assert.ok(EXT_TITLES_CAP >= 50 && EXT_TITLES_CAP <= 1000);
  assert.ok(ENDED_CAP >= 50 && ENDED_CAP <= 1000);
});
