// R180 item 6 (Cheng 8 Dec: "Remove the second canvas"): the Operation page has ONE canvas, so the main machine's canvas state
// (oneCanvasState in wire_ui_overlord.ts) shows only the main slot, refuses to set a second one, and loads an older saved file
// that still names a second slot without error. Real createCanvasState on a real file, a real http server.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createCanvasState, handleCanvasState } from "../../mission/src/canvasstate/index.ts";
import { oneCanvasState } from "./wire_ui_overlord.ts";

const OLD_FILE = { m1: { slots: { main: "n\u0000p1", second: "n\u0000p2" }, owner_panes: [] } };

function rig() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "one-canvas-"));
  const file = path.join(dir, "canvas-state.json");
  fs.writeFileSync(file, JSON.stringify(OLD_FILE));
  const state = oneCanvasState(createCanvasState({ file }));
  return { dir, file, state, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

const row = (id: string) => ({ pane_id: id, node_id: "n", url: `https://${id}.test/`, title: id, source: "owner_open_app" });

test("an older canvas-state.json with a second slot loads; the view has the main slot only", async () => {
  const r = rig();
  try {
    const v = await r.state.view("m1");
    assert.deepEqual(v.slots, { main: "n\0p1" });
    assert.equal("second" in v.slots, false);
    assert.deepEqual((await r.state.view("never-seen")).slots, {}, "a mission with no slot has none");
  } finally { r.done(); }
});

test("setSlot and addOwnerPane for the second slot are refused with 400; main works", async () => {
  const r = rig();
  try {
    await assert.rejects(() => r.state.setSlot("m1", "second", "n\0p3"), (e: any) => e.status === 400 && e.code === "E_BAD_REQUEST");
    await assert.rejects(() => r.state.addOwnerPane("m1", row("p4"), "second"), (e: any) => e.status === 400 && e.code === "E_BAD_REQUEST");
    assert.deepEqual((await r.state.view("m1")).owner_panes, [], "a refused add_pane adds nothing");

    await r.state.setSlot("m1", "main", "n\0p5");
    assert.deepEqual((await r.state.view("m1")).slots, { main: "n\0p5" });
    await r.state.addOwnerPane("m1", row("p6"), "main");
    const v = await r.state.view("m1");
    assert.deepEqual(v.slots, { main: "n\0p6" });
    assert.deepEqual(v.owner_panes.map((p) => p.pane_id), ["p6"]);
    await r.state.addOwnerPane("m1", row("p7"));
    assert.deepEqual((await r.state.view("m1")).owner_panes.map((p) => p.pane_id), ["p6", "p7"], "an owner pane with no slot is just listed");
  } finally { r.done(); }
});

test("through handleCanvasState: POST slot second answers 400, add_pane with slot second answers 400, GET has no slots.second, POST main works", async () => {
  const r = rig();
  const server = http.createServer((req, res) => void handleCanvasState({ state: r.state, owner: () => "owner" }, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/m1/canvas-state`;
  const post = (body: unknown) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  try {
    const bad = await post({ op: "slot", slot: "second", key: "x" });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as any).error.code, "E_BAD_REQUEST");
    assert.equal((await post({ op: "add_pane", pane: row("p9"), slot: "second" })).status, 400);

    const got = await fetch(url);
    assert.equal(got.status, 200);
    const view = (await got.json()) as any;
    assert.deepEqual(view.slots, { main: "n\0p1" });
    assert.equal(view.slots.second, undefined);
    assert.deepEqual(view.owner_panes, []);

    const ok = await post({ op: "slot", slot: "main", key: "n\0p8" });
    assert.equal(ok.status, 200);
    assert.deepEqual(((await ok.json()) as any).slots, { main: "n\0p8" });
    assert.equal(((await (await fetch(url)).json()) as any).slots.second, undefined);
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    r.done();
  }
});
