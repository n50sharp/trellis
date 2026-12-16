// One canvas beside the chat shows the pane the agent acts in. The main machine
// keeps, per mission, the pane its agent last acted on (agent_pane): a new one becomes the main slot; the owner's own pick then holds
// until the agent acts on a different pane. The view names the agent's pane (picker label "agent is here") and Kheira's add-on version
// (the canvas tells the owner when the tab's add-on is older).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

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
  assert.equal(typeof v.ext_current, "string");
  assert.equal(v.agent_panes[0]!.ext_version, "1.0.14");
  const row = cleanRow({ pane_id: "x-2", node_id: "n-eff", ext_version: "1.0.19", ext_browser: "chrome", session_name: "Agent Chat", evil: "x" });
  assert.deepEqual(row, { pane_id: "x-2", node_id: "n-eff", ext_version: "1.0.19", ext_browser: "chrome", session_name: "Agent Chat" });
});

// V13A pin (rewritten for the new behaviour): the canvas's Kheira side is the release version, read from the same
// source as GET /mission/api/version - never the connected add-on's own version and never a hand-kept constant.
test("V13A: ext_current is the release version, never the add-on's own version", async () => {
  // a release state file (the same source /mission/api/version reads) with nothing connected
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cs-v13a-"));
  fs.mkdirSync(path.join(dir, "aux"), { recursive: true });
  fs.writeFileSync(path.join(dir, "aux", "state.json"), JSON.stringify({ current: "slot1", slots: { slot1: { version: "1.3.1" } } }));
  const s = createCanvasState({ stateDir: path.join(dir, "state"), livePanes: () => [{ pane_id: "x-9-ab", node_id: "n-ryzen", source: "browser_ext", ext_version: "9.9.9" }] });
  const v = await s.view("m1");
  assert.equal(v.ext_current, "1.3.1", "the canvas names the release version");
  assert.equal(v.agent_panes[0]!.ext_version, "9.9.9");
  fs.rmSync(dir, { recursive: true, force: true });
});
