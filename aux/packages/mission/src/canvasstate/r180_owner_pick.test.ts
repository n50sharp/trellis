// R180 part A (Cheng 8 Dec: "Never; your pick stays until you change it"): the owner's pick of the Main canvas pane holds across a new
// step and across the agent moving to another pane. Picking the agent's own pane, "No pane" (""), clearing the slot or closing the picked
// pane makes the canvas follow the agent again. The same rule for the minion page's one canvas. A canvas-state.json from an older Kheira
// (no owner_pick, a stale `second` slot) loads and follows the agent.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createCanvasState, createMinionCanvas } from "./index.ts";

const A = "n-ryzen\0p-a";
const B = "n-ryzen\0p-b";
const C = "n-ryzen\0p-c";
const OWN = "n-eff\0p-own";

test("R180 part A: the owner's pick holds across a new step (same pane again) and across the agent moving to another pane", async () => {
  const s = createCanvasState({ livePanes: () => [] });
  assert.equal((await s.view("m1")).owner_pick, undefined, "no pick: no owner_pick");
  assert.equal(await s.agentUsesPane("m1", A), true);
  assert.equal((await s.view("m1")).slots.main, A, "no pick: the canvas follows the agent");
  assert.equal(await s.agentUsesPane("m1", B), true);
  assert.equal((await s.view("m1")).slots.main, B);

  await s.setSlot("m1", "main", OWN);
  let v = await s.view("m1");
  assert.equal(v.owner_pick, true);
  assert.equal(v.slots.main, OWN);
  // a new step: the agent acts on the same pane again
  assert.equal(await s.agentUsesPane("m1", B), false, "nothing changed");
  assert.equal((await s.view("m1")).slots.main, OWN);
  // the agent moves to another pane: only its pane is remembered
  assert.equal(await s.agentUsesPane("m1", C), true, "the view changed (agent_pane)");
  v = await s.view("m1");
  assert.equal(v.slots.main, OWN, "never; the pick stays until the owner changes it");
  assert.equal(v.agent_pane, C);
  assert.equal(v.owner_pick, true);
  assert.equal((await s.view("m2")).owner_pick, undefined, "another mission is untouched");
});

test("R180 part A: picking the agent's pane, \"No pane\", clearing the slot or closing the picked pane makes the canvas follow the agent again", async () => {
  const s = createCanvasState({ livePanes: () => [] });
  await s.agentUsesPane("m1", A);

  // the agent's own pane
  await s.setSlot("m1", "main", OWN);
  assert.equal((await s.view("m1")).owner_pick, true);
  await s.setSlot("m1", "main", A);
  assert.equal((await s.view("m1")).owner_pick, undefined);
  assert.equal(await s.agentUsesPane("m1", B), true);
  assert.equal((await s.view("m1")).slots.main, B, "following again");

  // "No pane"
  await s.setSlot("m1", "main", OWN);
  await s.setSlot("m1", "main", "");
  let v = await s.view("m1");
  assert.equal(v.owner_pick, undefined);
  assert.equal(v.slots.main, "");
  assert.equal(await s.agentUsesPane("m1", C), true);
  assert.equal((await s.view("m1")).slots.main, C);

  // clearing the slot (the clean-up forgetting it)
  await s.setSlot("m1", "main", OWN);
  await s.clearSlot("m1", "main");
  v = await s.view("m1");
  assert.equal(v.owner_pick, undefined);
  assert.equal(v.slots.main, undefined);
  assert.equal(await s.agentUsesPane("m1", A), true);
  assert.equal((await s.view("m1")).slots.main, A);

  // closing the picked owner pane
  const row = { pane_id: "p-own", node_id: "n-eff", app: "https://own.test", url: "https://own.test/", title: "own.test", source: "owner_open_app" };
  await s.addOwnerPane("m1", row, "main");
  assert.equal((await s.view("m1")).owner_pick, true, "Open app is the owner's pick");
  await s.removeOwnerPane("m1", OWN);
  assert.equal((await s.view("m1")).owner_pick, undefined);
  assert.equal(await s.agentUsesPane("m1", B), true);
  assert.equal((await s.view("m1")).slots.main, B);
});

test("R180 part A: a canvas-state.json from an older Kheira (no owner_pick, a stale second slot) loads and follows the agent; a pick survives a restart", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs180p-"));
  const file = path.join(dir, "canvas-state.json");
  fs.writeFileSync(file, JSON.stringify({ m1: { slots: { main: OWN, second: A }, owner_panes: [], agent_pane: A } }));
  try {
    const s = createCanvasState({ file, livePanes: () => [] });
    let v = await s.view("m1");
    assert.equal(v.owner_pick, undefined);
    assert.equal(v.slots.main, OWN);
    assert.equal(v.agent_pane, A);
    assert.equal(await s.agentUsesPane("m1", B), true);
    assert.equal((await s.view("m1")).slots.main, B, "an older file follows the agent");
    await s.setSlot("m1", "main", OWN);
    const again = createCanvasState({ file, livePanes: () => [] });
    v = await again.view("m1");
    assert.equal(v.owner_pick, true, "the pick is kept on the machine");
    assert.equal(await again.agentUsesPane("m1", C), true);
    assert.equal((await again.view("m1")).slots.main, OWN);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R180 part A (minion page canvas): the owner's pick holds across a new step and the agent moving; the agent's pane, \"\" or clear() follow again", () => {
  const c = createMinionCanvas();
  assert.deepEqual(c.get(), {});
  c.agentUses(A);
  assert.deepEqual(c.get(), { main: A }, "no pick: follows the agent");
  c.agentUses(B);
  assert.deepEqual(c.get(), { main: B });

  c.setMain(OWN);
  assert.deepEqual(c.get(), { main: OWN, owner_pick: true });
  c.agentUses(B); // a new step in the same pane
  assert.deepEqual(c.get(), { main: OWN, owner_pick: true });
  c.agentUses(C); // the agent moves
  assert.deepEqual(c.get(), { main: OWN, owner_pick: true }, "the pick stays until the owner changes it");

  // picking the agent's own pane (the pane id decides, the node part may be missing)
  c.setMain("\0p-c");
  assert.deepEqual(c.get(), { main: "\0p-c" });
  c.agentUses(A);
  assert.deepEqual(c.get(), { main: A }, "following again");

  // "No pane"
  c.setMain(OWN);
  c.setMain("");
  assert.deepEqual(c.get(), { main: "" });
  c.agentUses(B);
  assert.deepEqual(c.get(), { main: B });

  // clear()
  c.setMain(OWN);
  c.clear();
  assert.deepEqual(c.get(), {});
  c.agentUses(C);
  assert.deepEqual(c.get(), { main: C });

  // a key with no pane id is ignored
  c.agentUses("n-ryzen\0");
  assert.deepEqual(c.get(), { main: C });
});
