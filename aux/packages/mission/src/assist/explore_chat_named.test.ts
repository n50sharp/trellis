// The owner's words pick the app to explore even when an add-on tab has only its app name (no title).
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseExplorePane } from "./explore_chat.ts";

const ask = "explore the God's Eye View app for 8 minutes and save what you learn as skills";

test("an app named in the ask is picked when the rows carry only the app name (add-on tabs)", () => {
  const rows = [
    { pane_id: "x-1", app: "God's Eye View", owner_opened: true, via_addon: true },
    { pane_id: "x-2", app: "Example Domain", owner_opened: true, via_addon: true },
  ];
  const r = chooseExplorePane(rows as never, undefined, ask);
  assert.ok("pane" in r, JSON.stringify(r));
  assert.equal(r.pane.pane_id, "x-1");
});

test("a title still wins, and an address-like app name never matches", () => {
  const rows = [
    { pane_id: "x-1", title: "God's Eye View", app: "127.0.0.1:42003", owner_opened: true },
    { pane_id: "x-2", app: "127.0.0.1:47811", owner_opened: true },
  ];
  const r = chooseExplorePane(rows as never, undefined, ask);
  assert.ok("pane" in r && r.pane.pane_id === "x-1");
  const r2 = chooseExplorePane(rows as never, undefined, "explore 127.0.0.1 for 2 minutes");
  assert.ok("say" in r2);
});
