// One canvas beside the chat shows the pane the agent acts in. The main machine
// keeps, per mission, the pane its agent last acted on (agent_pane): a new one becomes the main slot; the owner's own pick then holds
// until the agent acts on a different pane. The view names the agent's pane (picker label "agent is here") and Kheira's add-on version
// (the canvas tells the owner when the tab's add-on is older).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { CURRENT_EXT_VERSION } from "../browserext/service.ts";
import { cleanRow, createCanvasState } from "./index.ts";

test("R180: the agent's pane becomes the main slot while no owner pick holds; the owner's pick then holds even when the agent moves", async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cs180-")), "canvas-state.json");
  const s = createCanvasState({ file, livePanes: () => [] });
  // no pick yet: a new pane of the agent moves the canvas
  assert.equal(await s.agentUsesPane("m1", "n-ryzen\0x-225253689-cc5072"), true, "a new pane of the agent moves the canvas");
  let v = await s.view("m1");
  assert.equal(v.slots.main, "n-ryzen\0x-225253689-cc5072");
  assert.equal(v.agent_pane, "n-ryzen\0x-225253689-cc5072", "the view names the agent's pane");
  assert.equal(v.owner_pick, undefined);

  // the owner picks another pane: the agent acting again on the SAME pane does not take it back
  await s.setSlot("m1", "main", "n-eff\0x-128651180-b85548");
  assert.equal(await s.agentUsesPane("m1", "n-ryzen\0x-225253689-cc5072"), false);
  assert.equal((await s.view("m1")).slots.main, "n-eff\0x-128651180-b85548", "the owner's pick holds");

  // the agent acts on a different pane: the owner's pick still holds, the agent's pane is only remembered
  assert.equal(await s.agentUsesPane("m1", "n-ryzen\0p-hidden"), true, "the view changed (agent_pane)");
  v = await s.view("m1");
  assert.equal(v.slots.main, "n-eff\0x-128651180-b85548", "never; the pick stays until the owner changes it");
  assert.equal(v.agent_pane, "n-ryzen\0p-hidden");
  assert.equal(v.owner_pick, true);
  assert.equal((await s.view("m2")).agent_pane, undefined, "another mission is untouched");

  // kept on the machine: a restart remembers the agent's pane and the owner's pick
  const again = createCanvasState({ file, livePanes: () => [] });
  const w = await again.view("m1");
  assert.equal(w.agent_pane, "n-ryzen\0p-hidden");
  assert.equal(w.owner_pick, true);
  assert.equal(await again.agentUsesPane("m1", "n-ryzen\0p-hidden"), false);
});

test("R180 item 4: the view says Kheira's add-on version, and rows keep the tab's add-on version and session", async () => {
  const s = createCanvasState({ livePanes: () => [{ pane_id: "x-1-ab", node_id: "n-ryzen", source: "browser_ext", ext_version: "1.0.14", session_name: "Changi" }] });
  const v = await s.view("m1");
  assert.equal(v.ext_current, CURRENT_EXT_VERSION);
  assert.equal(v.agent_panes[0]!.ext_version, "1.0.14");
  const row = cleanRow({ pane_id: "x-2", node_id: "n-eff", ext_version: "1.0.19", ext_browser: "chrome", session_name: "Agent Chat", evil: "x" });
  assert.deepEqual(row, { pane_id: "x-2", node_id: "n-eff", ext_version: "1.0.19", ext_browser: "chrome", session_name: "Agent Chat" });
});

// V13A pinning test: PASSES on the current code and must be rewritten when the notice moves to the release version.
// Today the canvas's Kheira side of the add-on comparison is the hand-kept CURRENT_EXT_VERSION constant
// (mission/src/canvasstate/state.ts L148, imported at L14) - it is NOT taken from the connected add-on and NOT taken
// from the release version. So even a NEWER add-on (1.9.0 > 1.2.0) leaves ext_current at the constant, which is why
// the canvas offers the update for any difference at all, not only when the add-on is older.
test("V13A: ext_current is the hand-kept CURRENT_EXT_VERSION constant, never the add-on's own version and never a release version", async () => {
  assert.match(CURRENT_EXT_VERSION, /^\d+\.\d+\.\d+$/, "a hand-kept x.y.z constant in mission/src/browserext/service.ts");
  // nothing connected: the state still names Kheira's add-on version (it comes from the constant alone)
  const idle = await createCanvasState({ livePanes: () => [] }).view("m1");
  assert.equal(idle.ext_current, CURRENT_EXT_VERSION);
  // a newer add-on attached: Kheira's side stays the constant (the pane's own version is kept beside it for the canvas)
  const s = createCanvasState({ livePanes: () => [{ pane_id: "x-9-ab", node_id: "n-ryzen", source: "browser_ext", ext_version: "1.9.0" }] });
  const v = await s.view("m1");
  assert.equal(v.ext_current, CURRENT_EXT_VERSION, "the constant is not copied from the add-on it is compared against");
  assert.equal(v.agent_panes[0]!.ext_version, "1.9.0");
  assert.notEqual(v.ext_current, v.agent_panes[0]!.ext_version, "1.9.0 is newer than the constant, and still differs from it");
});
