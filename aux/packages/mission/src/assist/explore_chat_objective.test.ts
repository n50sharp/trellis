// R115: the closing message of exploring says which skills were updated (same objective found again) instead of added, next to what was saved and skipped.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exploreClosing } from "./explore_chat.ts";

const end = { saved: [{ id: "learned-a", title: "Fake shop: List orders", name: "List orders", steps: 1 }], refused: 0 };

test("R115: the closing message names the skills that were updated, not added, and what was not reached", () => {
  const msg = exploreClosing("Fake shop", end as never, "", undefined, {
    skipped: [{ name: "Export report", why: "it would change something, so it needs your approval, and I found no safe control on the screen for it" }],
    timeUp: false,
    updated: ["Change the panel setting"],
  });
  assert.match(msg, /I updated one skill I already had.*Change the panel setting/);
  assert.match(msg, /Export report \(it would change something/);
  assert.ok(!/nothing skipped/.test(msg));
});

test("R115: with nothing updated and nothing skipped the closing message is the one it was", () => {
  const msg = exploreClosing("Fake shop", end as never, "", undefined, { skipped: [], timeUp: false, updated: [] });
  assert.ok(!/updated/.test(msg));
  assert.match(msg, /nothing skipped/);
});
