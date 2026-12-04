// R116: the closing message of exploring names the skills that use the app's own tools, and says a change asks first every time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exploreClosing } from "./explore_chat.ts";

const end = { saved: [{ id: "learned-a", title: "Fake shop: Show orders", name: "Show orders", steps: 0 }], refused: 0 };
const read = { name: "Show orders", words: "uses the app's own tool \"list_orders\" (read): only looks, so it runs without asking" };
const change = { name: "Clear cache", words: "uses the app's own tool \"clear_cache\" (change): changes something, so it asks the owner first every time" };

test("R116: the closing message names both tool skills, says reads run without asking and one will ask first every time", () => {
  const msg = exploreClosing("Fake shop", end as never, "", undefined, { skipped: [], timeUp: false, viaTool: [read, change] });
  assert.match(msg, /Show orders/);
  assert.match(msg, /Clear cache/);
  assert.match(msg, /2 skills use the app's own tools/);
  assert.match(msg, /only look run without asking/);
  assert.match(msg, /one that changes something will ask you first, every time/);
});

test("R116: only reads: nothing about asking first", () => {
  const msg = exploreClosing("Fake shop", end as never, "", undefined, { skipped: [], timeUp: false, viaTool: [read] });
  assert.match(msg, /One skill uses the app's own tools instead of clicks: Show orders/);
  assert.ok(!/ask you first/.test(msg));
});

test("R116: with no viaTool nothing about tools appears", () => {
  for (const sweep of [{ skipped: [], timeUp: false }, { skipped: [], timeUp: false, viaTool: [] }]) {
    const msg = exploreClosing("Fake shop", end as never, "", undefined, sweep as never);
    assert.ok(!/own tools/.test(msg));
    assert.ok(!/ask you first/.test(msg));
  }
});
