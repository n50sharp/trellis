// Card t_9ecd4077: an assist pane action reaches the local pane controller, or a minion over the fleet.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createPaneRouter, createPaneOpMinion, paneOpCarrier, type PaneOpPanes } from "./pane_route.ts";
import { createAssist } from "../../mission/src/assist/index.ts";

function fakePanes() {
  const calls: unknown[][] = [];
  const panes: PaneOpPanes = {
    async snapshot(...a) { calls.push(["snapshot", ...a]); return { text: "[e1] button Missions" }; },
    async act(...a) { calls.push(["act", ...a]); return { ok: true, step: 3, kind: "click", summary: "clicked e1" }; },
  };
  return { panes, calls };
}

test("an assist click on an overlord pane reaches the local pane controller (not the fleet)", async () => {
  const f = fakePanes();
  const remote: unknown[] = [];
  const paneAct = createPaneRouter({ local: () => f.panes, isSelf: (n) => n === "overlord" || n === "n_ryzen", remote: async (n, o) => (remote.push([n, o]), { text: "x" }) });
  assert.match(await paneAct({ node: "n_ryzen", pane_id: "p1", kind: "click", ref: "e1", intent: "open missions" }), /step 3 click: clicked e1/);
  // the chat itself only reads the page the owner looks at, before its one agent turn
  const prompts: string[] = [];
  const a = createAssist({ runTurn: async (p) => (prompts.push(p), "Missions is open."), paneAct });
  await a.ask({ screen: "operate", text: "what is on the screen", context: { main_canvas: { node_id: "n_ryzen", pane_id: "p1", url: "https://app.example.test/" } } });
  assert.deepEqual(f.calls, [["act", "p1", "overlord", { kind: "click", ref: "e1" }, { intent: "open missions" }], ["snapshot", "p1", "overlord"]]);
  assert.deepEqual(remote, []);
  assert.match(prompts[0]!, /\[e1\] button Missions/);
});

test("a minion pane goes over the fleet; the answer or the error comes back to the owner", async () => {
  const sent: unknown[] = [];
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => false, remote: async (n, o) => (sent.push([n, o.kind]), n === "n_bad" ? { error: { code: "E_FORBIDDEN", message: "a human holds the pane" } } : { text: "ok" }) });
  assert.equal(await paneAct({ node: "n_min", pane_id: "p", kind: "snapshot" }), "ok");
  await assert.rejects(paneAct({ node: "n_bad", pane_id: "p", kind: "click" }), /E_FORBIDDEN: a human holds the pane/);
  assert.deepEqual(sent, [["n_min", "snapshot"], ["n_bad", "click"]]);
});

test("the main machine without a pane controller says so", async () => {
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => true, remote: async () => ({ text: "" }) });
  await assert.rejects(paneAct({ node: "overlord", pane_id: "p", kind: "click" }), /no browser pane controller/);
});

test("minion side: terminal.run with pane_op acts on its controller as its agent and answers terminal.out once", async () => {
  const f = fakePanes();
  const out: Array<[string, Record<string, unknown>]> = [];
  const m = createPaneOpMinion({ panes: () => f.panes, agent: async () => "worker", send: async (k, p) => void out.push([k, p]), onError: (e) => { throw e; } });
  const carrier = paneOpCarrier("r1", { node: "n_min", pane_id: "p9", kind: "type", text: "hello", submit: true });
  assert.equal(m.handles(carrier), true);
  assert.equal(m.handles({ request_id: "x", command: "ls" }), false);
  await m.handle(carrier);
  await m.handle(carrier);
  assert.deepEqual(f.calls, [["act", "p9", "worker", { kind: "type", text: "hello", submit: true }, undefined]]);
  assert.equal(out.length, 1);
  assert.equal(out[0]![0], "terminal.out");
  assert.deepEqual(out[0]![1].pane_op_result, { text: "step 3 click: clicked e1" });
  assert.equal(out[0]![1].decision, "permit");
});

test("minion side: no controller or no agent answers an error, never silence", async () => {
  const out: Array<Record<string, unknown>> = [];
  const send = async (_k: string, p: Record<string, unknown>) => void out.push(p);
  await createPaneOpMinion({ panes: () => null, agent: async () => "w", send, onError: () => {} }).handle(paneOpCarrier("a", { node: "n", pane_id: "p", kind: "click" }));
  await createPaneOpMinion({ panes: () => fakePanes().panes, agent: async () => undefined, send, onError: () => {} }).handle(paneOpCarrier("b", { node: "n", pane_id: "p", kind: "click" }));
  assert.deepEqual(out.map((o) => (o.pane_op_result as { error: { code: string } }).error.code), ["E_UNAVAILABLE", "E_UNAVAILABLE"]);
  assert.deepEqual(out.map((o) => o.decision), ["stopped", "stopped"]);
});

// R100a (v0.11.5): a desktop window started by Open app is listed as a pane and has a picture (the R51 list / screenshot ops).
import { FakeUia, fakeNotepad, FAKE_JPEG_B64 } from "../../pane/src/desktop/fake.ts";
import { createNodeDesktop } from "../../pane/src/desktop/index.ts";
import { startDesktopApp } from "../../mission/src/openapp/minion.ts";

function winDesktop() {
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  const desktop = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined });
  return { uia, desktop };
}
function minionOn(desktop: unknown, panes: PaneOpPanes | null = fakePanes().panes) {
  const out: Array<Record<string, unknown>> = [];
  const m = createPaneOpMinion({ panes: () => panes, desktop: () => desktop as never, agent: async () => "worker", send: async (_k, p) => void out.push(p), onError: (e) => { throw e; } });
  let n = 0;
  return {
    async op(kind: "list" | "screenshot", pane_id: string): Promise<{ text: string } | { error: { code?: string; message?: string } }> {
      await m.handle(paneOpCarrier(`r${++n}`, { node: "n", pane_id, kind }));
      return out[out.length - 1]!.pane_op_result as never;
    },
  };
}

test("R100a: Open app starts notepad -> the pane list has desktop:<handle> (source desktop); its screenshot is a JPEG data URL; after the window closes the row is gone", async () => {
  const { uia, desktop } = winDesktop();
  const opened = await startDesktopApp(desktop, "notepad");
  assert.equal(opened.pane_id, "desktop:200");
  const m = minionOn(desktop);
  const list = await m.op("list", "*");
  const rows = JSON.parse((list as { text: string }).text) as Array<Record<string, string>>;
  assert.deepEqual(rows.map((r) => [r.pane_id, r.source, r.app, r.title]), [["desktop:200", "desktop", "desktop:notepad", "owner-notes.txt - Notepad"]]);
  assert.ok(rows[0]!.active_at, "the freshest-first order of the picker needs a time");
  const shot = await m.op("screenshot", "desktop:200");
  assert.equal((shot as { text: string }).text, `data:image/jpeg;base64,${FAKE_JPEG_B64}`);
  // the owner closes it on the machine
  uia.wins.length = 0;
  assert.deepEqual(JSON.parse(((await m.op("list", "*")) as { text: string }).text), []);
  assert.equal((await m.op("screenshot", "desktop:200") as { error: { code: string } }).error.code, "E_NOT_FOUND");
});

test("R100a: the picture steps down until it fits what the fleet carries; a window that is not Open app's, or no desktop, is E_NOT_FOUND", async () => {
  const sizes: Array<number | undefined> = [];
  const big = "A".repeat(100_001);
  const desktop = {
    panes: async () => [],
    shot: async (_id: string, o?: { maxW?: number }) => (sizes.push(o?.maxW), { jpeg: sizes.length < 3 ? big : FAKE_JPEG_B64, w: 1, h: 1 }),
  };
  const m = minionOn(desktop);
  assert.equal(((await m.op("screenshot", "desktop:5")) as { text: string }).text, `data:image/jpeg;base64,${FAKE_JPEG_B64}`);
  assert.deepEqual(sizes, [960, 720, 560]);
  const never = { panes: async () => [], shot: async () => ({ jpeg: big, w: 1, h: 1 }) };
  assert.equal(((await minionOn(never).op("screenshot", "desktop:5")) as { error: { code: string } }).error.code, "E_UNAVAILABLE");
  // Linux: no desktop, nothing breaks and no desktop row appears; a desktop id has no pane
  const lin = minionOn(null);
  assert.deepEqual(JSON.parse(((await lin.op("list", "*")) as { text: string }).text), []);
  assert.equal(((await lin.op("screenshot", "desktop:5")) as { error: { code: string } }).error.code, "E_NOT_FOUND");
});

// v1.4.0 cu9: the desktop window's picture carries Kheira's last act (NodeDesktop.shot act) to the canvas, so the
// minion-panes frame route can poll fast and draw the ring, label and badge; no act -> the plain data URL as before.
test("cu9: a desktop screenshot with a recent act answers JSON {image, act}; without one the plain data URL; the size rule still holds", async () => {
  const act = { verb: "click", label: "Save", at: "2026-12-20T12:00:00.000Z", age_ms: 300, x: 0.5, y: 0.25, win_w: 800, win_h: 600, app: "Notepad" };
  const acting = { panes: async () => [], shot: async () => ({ jpeg: FAKE_JPEG_B64, w: 1, h: 1, act }) };
  const text = ((await minionOn(acting).op("screenshot", "desktop:5")) as { text: string }).text;
  assert.deepEqual(JSON.parse(text), { image: `data:image/jpeg;base64,${FAKE_JPEG_B64}`, act });
  const idle = { panes: async () => [], shot: async () => ({ jpeg: FAKE_JPEG_B64, w: 1, h: 1 }) };
  assert.equal(((await minionOn(idle).op("screenshot", "desktop:5")) as { text: string }).text, `data:image/jpeg;base64,${FAKE_JPEG_B64}`);
  // the main machine's own router answers the same way (the overlord's minion-panes route)
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => true, remote: async () => ({ text: "" }), desktop: () => acting });
  assert.equal(JSON.parse(await paneAct({ node: "overlord", pane_id: "desktop:5", kind: "screenshot" })).act.label, "Save");
  // a picture too large for the fleet still steps down, act or not
  const sizes: Array<number | undefined> = [];
  const big = { panes: async () => [], shot: async (_id: string, o?: { maxW?: number }) => (sizes.push(o?.maxW), { jpeg: sizes.length < 2 ? "A".repeat(100_001) : FAKE_JPEG_B64, w: 1, h: 1, act }) };
  assert.equal(JSON.parse(((await minionOn(big).op("screenshot", "desktop:5")) as { text: string }).text).act.verb, "click");
  assert.deepEqual(sizes, [960, 720]);
});

test("R100a: the desktop windows are listed and pictured even when the node has no browser pane controller; other ops still say so", async () => {
  const { desktop } = winDesktop();
  await startDesktopApp(desktop, "notepad");
  const out: Array<Record<string, unknown>> = [];
  const m = createPaneOpMinion({ panes: () => null, desktop: () => desktop, agent: async () => "w", send: async (_k, p) => void out.push(p), onError: () => {} });
  await m.handle(paneOpCarrier("a", { node: "n", pane_id: "*", kind: "list" }));
  await m.handle(paneOpCarrier("b", { node: "n", pane_id: "desktop:200", kind: "screenshot" }));
  await m.handle(paneOpCarrier("c", { node: "n", pane_id: "p", kind: "click" }));
  const res = out.map((o) => o.pane_op_result as Record<string, unknown>);
  assert.match(String(res[0]!.text), /desktop:200/);
  assert.match(String(res[1]!.text), /^data:image\/jpeg;base64,/);
  assert.equal((res[2]!.error as { code: string }).code, "E_UNAVAILABLE");
});

test("R100a: the main machine's own router lists and pictures its desktop windows too (the overlord's minion-panes route)", async () => {
  const { desktop } = winDesktop();
  await startDesktopApp(desktop, "notepad");
  const paneAct = createPaneRouter({ local: () => null, isSelf: () => true, remote: async () => ({ text: "" }), desktop: () => desktop });
  assert.match(await paneAct({ node: "overlord", pane_id: "*", kind: "list" }), /"pane_id":"desktop:200"/);
  assert.match(await paneAct({ node: "overlord", pane_id: "desktop:200", kind: "screenshot" }), /^data:image\/jpeg;base64,/);
  await assert.rejects(paneAct({ node: "overlord", pane_id: "p", kind: "click" }), /no browser pane controller/);
});
