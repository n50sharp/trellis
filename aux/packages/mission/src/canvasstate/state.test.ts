import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { cleanRow, createCanvasState, createMinionCanvas, paneKey } from "./index.ts";

test("slots and owner apps are kept per mission, survive a restart, and removing an app empties its slot", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs-")), "canvas-state.json");
  const row = { pane_id: "p1", node_id: "n1", url: "http://a.test/" };
  const s = createCanvasState({ file, livePanes: () => [{ pane_id: "p9", node_id: "n1", agent_id: "helper" }, row] });
  await s.addOwnerPane("m1", row, "second");
  await s.setSlot("m1", "main", paneKey({ node_id: "n1", pane_id: "p9" }));
  const v = await s.view("m1");
  assert.deepEqual(v.slots, { second: "n1\0p1", main: "n1\0p9" });
  assert.deepEqual(v.agent_panes.map((p) => p.pane_id), ["p9"], "an owner app is not listed twice");
  assert.deepEqual((await s.view("m2")).slots, {}, "another mission is untouched");
  const again = await createCanvasState({ file }).view("m1");
  assert.deepEqual(again.slots, v.slots, "stored on the machine, read back after a restart");
  assert.notEqual((await createCanvasState({ file, livePanes: () => [] }).view("m1")).rev, v.rev, "rev follows the content");
  await s.removeOwnerPane("m1", "n1\0p1");
  assert.equal((await s.view("m1")).slots.second, "");
});

test("cleanRow keeps only known fields and needs pane_id and node_id", () => {
  assert.equal(cleanRow({ pane_id: "p" }), null);
  assert.deepEqual(cleanRow({ pane_id: "p", node_id: "n", title: "t", evil: "x" }), { pane_id: "p", node_id: "n", title: "t" });
});

test("minion canvas: nothing chosen reads empty, then the last set value", () => {
  const c = createMinionCanvas();
  assert.deepEqual(c.get(), {});
  c.setMain("n\0p");
  assert.deepEqual(c.get(), { main: "n\0p", owner_pick: true }, "R180 part A: a set pane is the owner's pick");
  c.setMain("");
  assert.deepEqual(c.get(), { main: "" });
});

test("D20: an attached browser tab shows in agent_panes and drops out (changing the rev) when it is detached", async () => {
  let live = [{ pane_id: "tab1", node_id: "n1", source: "browser_ext" }];
  const s = createCanvasState({ livePanes: () => live });
  const before = await s.view("m1");
  assert.deepEqual(before.agent_panes.map((p) => p.pane_id), ["tab1"]);
  live = [];
  const after = await s.view("m1");
  assert.deepEqual(after.agent_panes, []);
  assert.notEqual(after.rev, before.rev, "every screen's next poll sees the change");
});

test("D49: duplicate pane_id in livePanes is listed once, keeping the browser_ext entry", async () => {
  const s = createCanvasState({
    livePanes: () => [
      { pane_id: "x-1-a", node_id: "n1", title: "Tab", source: "mission_task" },
      { pane_id: "x-1-a", node_id: "n1", title: "Tab", source: "browser_ext", opened_by: "owner" },
      { pane_id: "p2", node_id: "n1", title: "Console", source: "mission_task" },
    ],
  });
  const v = await s.view("m1");
  assert.deepEqual(v.agent_panes.map((p) => [p.pane_id, p.source]), [
    ["x-1-a", "browser_ext"],
    ["p2", "mission_task"],
  ]);
});

test("R111b: slotRefs and rowRefs list what names a pane; clearSlot takes a slot back to never chosen", async () => {
  const s = createCanvasState({});
  await s.addOwnerPane("m1", { pane_id: "p1", node_id: "n1", title: "Shop" }, "main");
  await s.setSlot("m1", "second", paneKey({ node_id: "n2", pane_id: "p2" }));
  await s.setSlot("m2", "main", ""); // explicitly empty: names no pane
  assert.deepEqual(
    s.slotRefs().map((r) => [r.mission_id, r.slot, r.node_id, r.pane_id, r.key]).sort(),
    [["m1", "main", "n1", "p1", "n1\0p1"], ["m1", "second", "n2", "p2", "n2\0p2"]],
  );
  assert.deepEqual(s.rowRefs(), [{ mission_id: "m1", key: "n1\0p1", node_id: "n1", pane_id: "p1", title: "Shop" }]);
  await s.clearSlot("m1", "second");
  await s.clearSlot("nope", "main"); // unknown mission: nothing happens
  assert.deepEqual((await s.view("m1")).slots, { main: "n1\0p1" });
  assert.equal(s.slotRefs().length, 1);
  await s.clearSlot("m1", "main");
  assert.deepEqual((await s.view("m1")).slots, {}, "never chosen again, not an empty string");
  await s.removeOwnerPane("m1", "n1\0p1");
  assert.deepEqual(s.rowRefs(), []);
});

test("R111b: the minion canvas forgets its pane on clear", () => {
  const c = createMinionCanvas();
  c.setMain("n\0p");
  c.clear();
  assert.deepEqual(c.get(), {});
});
