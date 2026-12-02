import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import { createOpenAppMinion } from "./minion.ts";

// the core rejects a terminal.out without these (found live: Open app timed out because the minion's answer was refused)
const OUT_SCHEMA = JSON.parse(fs.readFileSync(new URL("../../../../../core/internal/fleet/schema/payloads/terminal.out.json", import.meta.url), "utf8")) as { required: string[]; properties: { decision: { enum: string[] } } };
function assertSchema(p: any): void {
  for (const r of OUT_SCHEMA.required) assert.ok(p[r] !== undefined, `terminal.out payload lacks required ${r}`);
  assert.ok(OUT_SCHEMA.properties.decision.enum.includes(p.decision), `decision ${p.decision} not in the schema enum`);
  assert.equal(Number.isInteger(p.exit_code), true);
}

function rig(over: { panes?: any; agent?: string | undefined } = {}) {
  const sent: Array<{ kind: string; payload: any }> = [];
  const opened: any[] = [];
  const closed: any[] = [];
  const panes = over.panes === undefined ? {
    open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-9" } }; },
    close: async (id: string, why: string) => { closed.push([id, why]); },
  } : over.panes;
  const m = createOpenAppMinion({ panes: () => panes, agent: async () => ("agent" in over ? over.agent : "ag1"), send: async (kind, payload) => { sent.push({ kind, payload }); }, onError: (e) => { throw e; } });
  return { m, sent, opened, closed };
}

test("open_app opens a pane on the node's controller with title, url, source, opened_by stamp and answers terminal.out", async () => {
  const r = rig();
  const msg = { request_id: "r1", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice", title: "Team Wiki" } };
  assert.equal(r.m.handles(msg), true);
  assert.equal(r.m.handles({ request_id: "r", command: "ls" }), false);
  await r.m.handle(msg);
  assert.equal(r.opened[0].agentId, "ag1");
  assert.equal(r.opened[0].url, "http://wiki.lan:3000/x");
  assert.deepEqual(r.opened[0].stamp, {
    source: "owner_open_app",
    mission_id: "mis1",
    opened_by: "alice",
    url: "http://wiki.lan:3000/x",
    title: "Team Wiki",
  });
  assert.equal(r.sent.length, 1);
  assert.equal(r.sent[0]!.kind, "terminal.out");
  assertSchema(r.sent[0]!.payload);
  assert.deepEqual([r.sent[0]!.payload.request_id, r.sent[0]!.payload.exit_code, r.sent[0]!.payload.decision], ["r1", 0, "permit"]);
  assert.deepEqual(r.sent[0]!.payload.open_app_result, {
    pane_id: "p-9",
    url: "http://wiki.lan:3000/x",
    title: "Team Wiki",
    source: "owner_open_app",
    opened_by: "alice",
  });
  await r.m.handle(msg); // redelivery
  assert.equal(r.opened.length, 1);
});

test("open_app carries the canvas slot into the stamp (in_canvas) so pane_list can say which pane is on screen", async () => {
  const r = rig();
  await r.m.handle({ request_id: "r1c", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice", canvas: "second" } });
  assert.equal(r.opened[0].stamp.in_canvas, "second");
  const r2 = rig();
  await r2.m.handle({ request_id: "r1d", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice", canvas: "bogus" } });
  assert.equal(r2.opened[0].stamp.in_canvas, undefined);
});

test("open_app defaults title to host when not provided", async () => {
  const r = rig();
  await r.m.handle({ request_id: "r1b", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice" } });
  assert.equal(r.opened[0].stamp.title, "wiki.lan");
  assert.equal(r.opened[0].stamp.url, "http://wiki.lan:3000/x");
  assert.equal(r.opened[0].stamp.source, "owner_open_app");
  assert.equal(r.sent[0]!.payload.open_app_result.title, "wiki.lan");
});

test("a controller failure is answered with its own text; a bad url never reaches the controller", async () => {
  const bad = Object.assign(new Error("spawn chrome.exe ENOENT"), { code: "E_PANE_LAUNCH" });
  const r = rig({ panes: { open: async () => { throw bad; }, close: async () => {} } });
  await r.m.handle({ request_id: "r2", open_app: { url: "http://h:1/" } });
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { error: { code: "E_PANE_LAUNCH", message: "spawn chrome.exe ENOENT" } });
  assertSchema(r.sent[0]!.payload);
  assert.deepEqual([r.sent[0]!.payload.exit_code, r.sent[0]!.payload.decision, r.sent[0]!.payload.error], [1, "stopped", "spawn chrome.exe ENOENT"]);
  const r2 = rig();
  await r2.m.handle({ request_id: "r3", open_app: { url: "file:///etc/passwd" } });
  assert.equal(r2.opened.length, 0);
  assert.equal(r2.sent[0]!.payload.open_app_result.error.code, "E_BAD_REQUEST");
  const r3 = rig({ panes: null });
  await r3.m.handle({ request_id: "r4", open_app: { url: "http://h:1/" } });
  assert.match(r3.sent[0]!.payload.open_app_result.error.message, /no browser pane controller/);
  const r4 = rig({ agent: undefined });
  await r4.m.handle({ request_id: "r5", open_app: { url: "http://h:1/" } });
  assert.match(r4.sent[0]!.payload.open_app_result.error.message, /no agent/);
});

test("close_app closes the pane", async () => {
  const r = rig();
  await r.m.handle({ request_id: "r6", close_app: { pane_id: "p-9" } });
  assert.deepEqual(r.closed, [["p-9", "owner_close"]]);
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { pane_id: "p-9" });
});

test("an unreachable address keeps the pane: the answer carries the controller's message and the kept pane_id", async () => {
  const msg = "trellis-m-demo could not reach wiki.lan:3000 (the name does not resolve on that machine)";
  const err = Object.assign(new Error(msg), { code: "E_UNREACHABLE", paneId: "p-kept" });
  const r = rig({ panes: { open: async () => { throw err; }, close: async () => {} } });
  await r.m.handle({ request_id: "r9", open_app: { url: "http://wiki.lan:3000/" } });
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { error: { code: "E_UNREACHABLE", message: msg, pane_id: "p-kept" } });
  assertSchema(r.sent[0]!.payload);
});

test("R99b: open_app with real_browser true calls openTab (without needing panes) and returns its pane", async () => {
  const sent: Array<{ kind: string; payload: any }> = [];
  const tabs: string[] = [];
  const m = createOpenAppMinion({
    panes: () => null,
    openTab: async (url) => {
      tabs.push(url);
      return { pane_id: "x-9-s1", url, title: "Sign in", source: "browser_ext", opened_by: "alice" };
    },
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  await m.handle({ request_id: "r10", open_app: { mission_id: "mis1", url: "https://accounts.google.com/", by: "alice", real_browser: true } });
  assert.deepEqual(tabs, ["https://accounts.google.com/"]);
  assertSchema(sent[0]!.payload);
  assert.deepEqual(sent[0]!.payload.open_app_result, {
    pane_id: "x-9-s1",
    url: "https://accounts.google.com/",
    title: "Sign in",
    source: "browser_ext",
    opened_by: "alice",
  });

  const mErr = createOpenAppMinion({
    panes: () => null,
    openTab: async () => { throw Object.assign(new Error("No desktop browser on this machine"), { code: "E_UNAVAILABLE" }); },
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  await mErr.handle({ request_id: "r11", open_app: { url: "https://accounts.google.com/", real_browser: true } });
  assert.deepEqual(sent[1]!.payload.open_app_result, { error: { code: "E_UNAVAILABLE", message: "No desktop browser on this machine" } });
});

// R100a (v0.11.5): the window Open app starts is kept by the node's desktop as a pane, and the answer's pane id is its id.
import { FakeUia, fakeNotepad } from "../../../pane/src/desktop/fake.ts";
import { createNodeDesktop } from "../../../pane/src/desktop/index.ts";
import { startDesktopApp } from "./minion.ts";

test("R100a: Open app for a desktop app answers desktop:<handle> and the node lists that same id as a pane (source desktop) with the window query", async () => {
  const uia = new FakeUia();
  uia.launchable["notepad.exe"] = () => fakeNotepad();
  const desktop = createNodeDesktop({ layer: () => uia, platform: "win32", sleep: async () => undefined });
  const a = await startDesktopApp(desktop, "notepad");
  const rows = await desktop.panes();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.pane_id, a.pane_id);
  assert.equal(rows[0]!.source, "desktop");
  assert.equal(rows[0]!.app, `desktop:${a.desktop_app.toLowerCase()}`);
  assert.deepEqual(rows[0]!.window_query, a.window_query, "the agent gets the same window query from the answer and from the list");
  // a machine that is not Windows: nothing started, nothing listed
  const lin = createNodeDesktop({ layer: () => uia, platform: "linux" });
  await assert.rejects(startDesktopApp(lin, "notepad"), /Windows only/);
  assert.deepEqual(await lin.panes(), []);
});
