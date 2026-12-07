// Review t_8abcdbbb (independent reviewer) repro, turned around by card t_13f3b8df (v1.0.12 item 2): which app an Agent Chat explore picks
// when the owner's tab and Kheira's pane show the same app. Kheira's own pane, from both pages, and the owner's "my tab" is still honoured.
import assert from "node:assert/strict";
import { test } from "node:test";
import { chooseExplorePane, matchExplore, type ExplorePaneRow } from "./explore_chat.ts";

const rows: ExplorePaneRow[] = [
  { pane_id: "p-01M963AWM4JSC6NDTKE9X6N9QX", app: "God's Eye View", title: "God's Eye View", owner_opened: true, in_canvas: true },
  { pane_id: "x-128650742-b85548", app: "God's Eye View", title: "God's Eye View", owner_opened: true, via_addon: true },
];
// overnight-7dec.md pass #6 (verbatim ask from rx-eff-chat.json 18:30:18Z)
const ask = "explore God's Eye View for 15 minutes in Kheira's own God's Eye View pane (not my attached browser tab), focus on turning the Live Flights layer on and selecting and following one aircraft on the map (if the page shows Clean View or a Welcome screen, close it first), and save what you find as skills";

test("the owner says 'Kheira's own pane (not my attached browser tab)': Kheira's pane is picked, from both pages", () => {
  assert.ok(matchExplore(ask));
  // minion page (wire_ui_minion.ts:589) passes addonPane and never a canvasPane
  const minion = chooseExplorePane(rows, undefined, ask, "x-128650742-b85548");
  console.log("minion page picks:", JSON.stringify(minion));
  assert.equal("pane" in minion && minion.pane.pane_id, "p-01M963AWM4JSC6NDTKE9X6N9QX");
  // with the canvas pane given too
  const both = chooseExplorePane(rows, "p-01M963AWM4JSC6NDTKE9X6N9QX", ask, "x-128650742-b85548");
  console.log("with canvas pane too:", JSON.stringify(both));
  assert.equal("pane" in both && both.pane.pane_id, "p-01M963AWM4JSC6NDTKE9X6N9QX");
  // no words about where: the same app in Kheira's pane and in the owner's tab -> Kheira's pane
  const plain = chooseExplorePane(rows, undefined, "explore God's Eye View for 5 minutes", "x-128650742-b85548");
  assert.equal("pane" in plain && plain.pane.pane_id, "p-01M963AWM4JSC6NDTKE9X6N9QX");
  // the owner asks for their own tab: the tab
  const mine = chooseExplorePane(rows, "p-01M963AWM4JSC6NDTKE9X6N9QX", "explore God's Eye View in my browser tab", "x-128650742-b85548");
  assert.equal("pane" in mine && mine.pane.pane_id, "x-128650742-b85548");
  // asked for Kheira's pane when only the tab is open: a plain line, no start
  const none = chooseExplorePane([rows[1]!], undefined, ask, "x-128650742-b85548");
  assert.ok("say" in none && /Kheira's own pane/.test(none.say), JSON.stringify(none));
});
