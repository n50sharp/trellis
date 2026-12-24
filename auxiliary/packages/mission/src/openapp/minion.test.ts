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
  const m = createOpenAppMinion({ panes: () => panes, isPaired: () => false, machine: () => "build-box", agent: async () => ("agent" in over ? over.agent : "ag1"), send: async (kind, payload) => { sent.push({ kind, payload }); }, onError: (e) => { throw e; } });
  return { m, sent, opened, closed };
}

test("open_app opens a pane on the node's controller with title, url, source, opened_by stamp and answers terminal.out", async () => {
  const r = rig();
  const msg = { request_id: "r1", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/x", by: "alice", title: "Team Wiki", real_browser: false } };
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
    opened_in: "trellis_browser",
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
    opened_in: "real_browser",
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

// ---- auto choice on a machine: real browser when its add-on is paired, else Kheira's own browser + note ----
function autoMinion(o: { paired?: boolean; tab?: "ok" | "fail" }) {
  const sent: Array<{ kind: string; payload: any }> = [];
  const tabs: string[] = [];
  const opened: any[] = [];
  const m = createOpenAppMinion({
    panes: () => ({ open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-9", title: "Wiki" } }; }, close: async () => {} }),
    openTab: async (url) => {
      tabs.push(url);
      if (o.tab === "fail") throw Object.assign(new Error("The Kheira browser add-on did not connect"), { code: "E_UNAVAILABLE" });
      return { pane_id: "x-9-s1", url, title: "Sign in", source: "browser_ext", opened_by: "alice" };
    },
    isPaired: () => o.paired === true,
    machine: () => "build-box",
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  return { m, sent, tabs, opened };
}

test("K7: absent real_browser with a paired add-on opens in the real browser, not in Kheira's own", async () => {
  const r = autoMinion({ paired: true });
  await r.m.handle({ request_id: "a1", open_app: { mission_id: "mis1", url: "https://example.com/", by: "alice" } });
  assert.deepEqual(r.tabs, ["https://example.com/"]);
  assert.equal(r.opened.length, 0);
  assertSchema(r.sent[0]!.payload);
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { pane_id: "x-9-s1", url: "https://example.com/", title: "Sign in", source: "browser_ext", opened_by: "alice", opened_in: "real_browser" });
});

test("K7: absent real_browser with the add-on never set up opens in Kheira's own browser with the note", async () => {
  const r = autoMinion({ paired: false });
  await r.m.handle({ request_id: "a2", open_app: { mission_id: "mis1", url: "https://example.com/", by: "alice" } });
  assert.equal(r.tabs.length, 0);
  assert.equal(r.opened[0].url, "https://example.com/");
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "trellis_browser");
  assert.equal(r.sent[0]!.payload.open_app_result.note, "The Kheira browser add-on is not set up on build-box, so this opened in Kheira's own browser.");
  assert.equal(r.sent[0]!.payload.open_app_result.source, "owner_open_app");
  assertSchema(r.sent[0]!.payload);
});

const NO_ANSWER = "The Kheira browser add-on did not answer on build-box, so this opened in Kheira's own browser.";

test("K7: absent real_browser with a failing add-on opens in Kheira's own browser with the no-answer note", async () => {
  const r = autoMinion({ paired: true, tab: "fail" });
  await r.m.handle({ request_id: "a6", open_app: { url: "https://example.com/", by: "alice" } });
  assert.equal(r.tabs.length, 1);
  assert.equal(r.opened.length, 1);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "trellis_browser");
  assert.equal(r.sent[0]!.payload.open_app_result.note, NO_ANSWER);
});

test("K7: absent real_browser with a silent add-on gives up after autoTotalMs and opens Kheira's own browser with the note", async () => {
  const sent: Array<{ kind: string; payload: any }> = [];
  const m = createOpenAppMinion({
    panes: () => ({ open: async () => ({ pane: { pane_id: "p-9" } }), close: async () => {} }),
    openTab: () => new Promise<never>(() => {}),
    isPaired: () => true,
    autoTotalMs: 40,
    machine: () => "build-box",
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  const hold = setTimeout(() => {}, 3000);
  const done = await Promise.race([m.handle({ request_id: "a7", open_app: { url: "https://example.com/" } }).then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), 2000))]);
  clearTimeout(hold);
  assert.equal(done, true, "gave up on the silent add-on");
  assert.equal(sent[0]!.payload.open_app_result.pane_id, "p-9");
  assert.equal(sent[0]!.payload.open_app_result.note, NO_ANSWER);
});

test("K7: a desktop .exe still starts as a program with a paired add-on", async () => {
  const r = appRig({ paired: true });
  await r.m.handle({ request_id: "a8", open_app: { desktop_app: "C:\\Tools\\thing.exe" } });
  assert.deepEqual(r.launched, ["C:\\Tools\\thing.exe"]);
  assert.equal(r.tabs.length, 0);
  assert.equal(r.opened.length, 0);
});

test("R103: real_browser true with a paired add-on opens in the real browser and answers opened_in real_browser", async () => {
  const r = autoMinion({ paired: true });
  await r.m.handle({ request_id: "a3", open_app: { mission_id: "mis1", url: "https://example.com/", by: "alice", real_browser: true } });
  assert.deepEqual(r.tabs, ["https://example.com/"]);
  assert.equal(r.opened.length, 0);
  assert.deepEqual(r.sent[0]!.payload.open_app_result, { pane_id: "x-9-s1", url: "https://example.com/", title: "Sign in", source: "browser_ext", opened_by: "alice", opened_in: "real_browser" });
});

test("R103: real_browser false is Kheira's own browser even when paired (no note); real_browser true still errors when the add-on fails", async () => {
  const r = autoMinion({ paired: true });
  await r.m.handle({ request_id: "a4", open_app: { url: "https://example.com/", by: "alice", real_browser: false } });
  assert.equal(r.tabs.length, 0);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "trellis_browser");
  assert.equal(r.sent[0]!.payload.open_app_result.note, undefined);
  const f = autoMinion({ paired: true, tab: "fail" });
  await f.m.handle({ request_id: "a5", open_app: { url: "https://example.com/", real_browser: true } });
  assert.deepEqual(f.sent[0]!.payload.open_app_result, { error: { code: "E_UNAVAILABLE", message: "The Kheira browser add-on did not connect" } });
  assert.equal(f.opened.length, 0);
});

// ---- the Trellis-browser open carries an explicit marker so a wrapped node controller does not turn it into a real tab ----
test("D65: real_browser false and absent real_browser both ask the pane controller for Kheira's own browser explicitly (trellisOnly)", async () => {
  const r = autoMinion({ paired: true });
  await r.m.handle({ request_id: "d1", open_app: { url: "https://example.org/", by: "alice", real_browser: false } });
  assert.equal(r.opened.length, 1);
  assert.equal(r.opened[0].trellisOnly, true);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "trellis_browser");
  const f = autoMinion({ paired: true, tab: "fail" });
  await f.m.handle({ request_id: "d2", open_app: { url: "https://example.org/" } });
  assert.equal(f.opened[0].trellisOnly, true);
});

test("D65: if the controller still hands back a real-browser tab, the answer says real_browser (what really happened)", async () => {
  const sent: Array<{ kind: string; payload: any }> = [];
  const m = createOpenAppMinion({
    panes: () => ({ open: async () => ({ pane: { pane_id: "x-5-abc123", title: "Example" } }), close: async () => {} }),
    isPaired: () => false,
    machine: () => "build-box",
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  await m.handle({ request_id: "d3", open_app: { url: "https://example.org/", real_browser: false } });
  assert.equal(sent[0]!.payload.open_app_result.opened_in, "real_browser");
});

// The window Open app starts is kept by the node's desktop as a pane, and the answer's pane id is its id.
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

test("R103: a machine with no browser extension service answers as before (no opened_in, no note)", async () => {
  const sent: Array<{ kind: string; payload: any }> = [];
  const m = createOpenAppMinion({ panes: () => ({ open: async () => ({ pane: { pane_id: "p-9" } }), close: async () => {} }), agent: async () => "ag1", send: async (kind, payload) => { sent.push({ kind, payload }); }, onError: (e) => { throw e; } });
  await m.handle({ request_id: "n1", open_app: { url: "https://example.com/", by: "alice" } });
  assert.equal("opened_in" in sent[0]!.payload.open_app_result, false);
  assert.equal("note" in sent[0]!.payload.open_app_result, false);
});

test("R103: real_browser true keeps the full wait on openTab (absent real_browser waits only the short time)", async () => {
  const waits: Array<number | undefined> = [];
  const mk = () => createOpenAppMinion({
    panes: () => ({ open: async () => ({ pane: { pane_id: "p-9" } }), close: async () => {} }),
    openTab: async (url, opts) => { waits.push(opts?.waitMs); return { pane_id: "x-1-s1", url }; },
    isPaired: () => true,
    machine: () => "build-box",
    agent: async () => "ag1",
    send: async () => {},
    onError: (e) => { throw e; },
  });
  await mk().handle({ request_id: "w1", open_app: { url: "https://example.com/" } });
  await mk().handle({ request_id: "w2", open_app: { url: "https://example.com/", real_browser: true } });
  assert.equal(waits.length, 2);
  assert.equal(waits[0], 15_000, "auto: the short wait, inside the overlord's 30 s");
  assert.equal(waits[1], undefined, "the owner insisted on the real browser: the default (long) wait");
});

// ---- a browser app on a minion always opens in the real browser with the add-on ----
const EDGE_APP = '"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --profile-directory=Default --app-id=abc';

function appRig(o: { paired: boolean; attach?: (a: { since: number; appId?: string; startUrl?: string; waitMs?: number }) => Promise<any> }) {
  const released: string[] = [];
  const sent: Array<{ kind: string; payload: any }> = [];
  const launched: string[] = [];
  const tabs: string[] = [];
  const attached: Array<{ since: number; appId?: string; startUrl?: string; waitMs?: number }> = [];
  const opened: any[] = [];
  const m = createOpenAppMinion({
    releasePane: async (id) => void released.push(id),
    panes: () => ({ open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-own" } }; }, close: async () => {} }),
    desktop: () => ({
      launch: async (line: string) => {
        launched.push(line);
        return { app: "Edge app", window: { handle: "0x1", title: "Gods Eye", pid: 5, process: "msedge" } };
      },
    }),
    openTab: async (url) => { tabs.push(url); return { pane_id: "x-1-s1", url, title: "Gods Eye", source: "browser_ext" }; },
    attachApp: o.attach ?? (async (a) => { attached.push(a); return { pane_id: "x-5-s1", url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext" }; }),
    isPaired: () => o.paired,
    machine: () => "build-box",
    agent: async () => "ag1",
    send: async (kind, payload) => { sent.push({ kind, payload }); },
    onError: (e) => { throw e; },
  });
  return { m, sent, launched, tabs, attached, opened, released };
}

test("R107: an --app-id line with real_browser unticked starts as given, then attaches the add-on to the new app window (real browser)", async () => {
  const r = appRig({ paired: true });
  const before = Date.now();
  await r.m.handle({ request_id: "b1", open_app: { mission_id: "mis1", desktop_app: EDGE_APP, by: "alice", real_browser: false } });
  assert.deepEqual(r.launched, [EDGE_APP], "the line is started as given");
  assert.equal(r.attached.length, 1, "the add-on is asked to attach the app window");
  assert.equal(r.attached[0]!.appId, "abc");
  assert.ok(r.attached[0]!.since >= before - 5 && r.attached[0]!.since <= Date.now(), "only a window opened after the launch counts");
  assert.ok((r.attached[0]!.waitMs ?? 0) > 0 && (r.attached[0]!.waitMs ?? 0) <= 15_000, "stays inside the overlord's 30 s");
  assert.equal(r.tabs.length, 0);
  assert.equal(r.opened.length, 0, "never Kheira's own browser");
  assertSchema(r.sent[0]!.payload);
  const out = r.sent[0]!.payload.open_app_result;
  assert.equal(out.pane_id, "x-5-s1");
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.source, "browser_ext");
  assert.equal(out.opened_by, "alice");
  assert.equal(out.note, undefined);
});

test("D72: an --app-id line with a start address: the add-on is told it; another app's pane is let go, nothing attached, plain note", async () => {
  const r = appRig({ paired: true, attach: async (a) => { r.attached.push(a); return { pane_id: "x-9-s1", url: "https://other.example/", title: "Other", source: "browser_ext" }; } });
  await r.m.handle({ request_id: "d1", open_app: { desktop_app: EDGE_APP, url: "https://app.example/start", by: "alice" } });
  assert.equal(r.attached[0]!.startUrl, "https://app.example/start");
  assert.equal(r.attached[0]!.appId, "abc");
  assert.deepEqual(r.released, ["x-9-s1"]);
  assertSchema(r.sent[0]!.payload);
  const out = r.sent[0]!.payload.open_app_result;
  assert.equal(out.pane_id === undefined || String(out.pane_id).startsWith("desktop:"), true, "the wrong add-on pane is not the answer's pane");
  assert.notEqual(out.pane_id, "x-9-s1");
  assert.equal(out.opened_in, undefined);
  assert.match(out.note, /could not tell which window is this app's/);
});

test("D72: an --app-id line with a start address and the right-site pane -> attached, releasePane not called", async () => {
  const r = appRig({ paired: true, attach: async (a) => { r.attached.push(a); return { pane_id: "x-8-s1", url: "https://app.example/home", title: "App", source: "browser_ext" }; } });
  await r.m.handle({ request_id: "d2", open_app: { desktop_app: EDGE_APP, url: "https://app.example/start", by: "alice" } });
  assert.equal(r.attached[0]!.startUrl, "https://app.example/start");
  assert.deepEqual(r.released, []);
  const out = r.sent[0]!.payload.open_app_result;
  assert.equal(out.pane_id, "x-8-s1");
  assert.equal(out.opened_in, "real_browser");
  assert.equal(out.note, undefined);
});

test("D72: a url that is not an http(s) address is not passed as the start address", async () => {
  const r = appRig({ paired: true });
  await r.m.handle({ request_id: "d3", open_app: { desktop_app: EDGE_APP, url: "file:///C:/x/index.html" } });
  assert.equal(r.attached.length, 1);
  assert.equal(r.attached[0]!.startUrl, undefined);
});

test("R107: the same line with real_browser absent behaves the same (the box does not matter for a browser app)", async () => {
  const r = appRig({ paired: true });
  await r.m.handle({ request_id: "b2", open_app: { desktop_app: "msedge --profile-directory=Default --app-id=abc" } });
  assert.equal(r.attached.length, 1);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "real_browser");
});

test("R107: add-on not paired -> the app still opens (a plain window) and the answer says Kheira cannot reach it until the add-on is set up", async () => {
  const r = appRig({ paired: false });
  await r.m.handle({ request_id: "b3", open_app: { desktop_app: EDGE_APP, by: "alice", real_browser: false } });
  assert.deepEqual(r.launched, [EDGE_APP]);
  assert.equal(r.attached.length, 0, "no wait for an add-on that was never set up");
  assertSchema(r.sent[0]!.payload);
  const out = r.sent[0]!.payload.open_app_result;
  assert.equal(out.error, undefined, "the app opened: not an error");
  assert.match(out.pane_id, /^desktop:/);
  assert.equal(out.note, "This app opened on build-box, but Kheira cannot reach it until the Kheira browser add-on is set up there.");
});

test("R107: add-on paired but not connecting (or finding no window) -> opened, with the 'did not answer in time' note", async () => {
  const r = appRig({ paired: true, attach: async () => { throw Object.assign(new Error("The Kheira browser add-on did not connect"), { code: "E_UNAVAILABLE" }); } });
  await r.m.handle({ request_id: "b4", open_app: { desktop_app: EDGE_APP, real_browser: false } });
  const out = r.sent[0]!.payload.open_app_result;
  assert.equal(out.error, undefined);
  assert.match(out.pane_id, /^desktop:/);
  assert.match(out.note, /^This app opened on build-box, but the Kheira browser add-on did not answer in time, so Kheira cannot reach it/);
});

test("R107: an --app=URL line with the box unticked goes to the real browser through openTab (not Kheira's own browser)", async () => {
  const r = appRig({ paired: true });
  await r.m.handle({ request_id: "b5", open_app: { desktop_app: "msedge --app=https://gods-eye.example/", by: "alice", real_browser: false } });
  assert.deepEqual(r.tabs, ["https://gods-eye.example/"]);
  assert.equal(r.opened.length, 0);
  assert.equal(r.launched.length, 0);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "real_browser");
});

test("R107: a plain address with the box unticked stays in Kheira's own browser (R103 kept); a program is still a program", async () => {
  const r = appRig({ paired: true });
  await r.m.handle({ request_id: "b6", open_app: { url: "https://example.com/", real_browser: false } });
  assert.equal(r.tabs.length, 0);
  assert.equal(r.opened.length, 1);
  assert.equal(r.sent[0]!.payload.open_app_result.opened_in, "trellis_browser");
  await r.m.handle({ request_id: "b7", open_app: { desktop_app: "notepad" } });
  assert.deepEqual(r.launched, ["notepad"]);
  assert.equal(r.attached.length, 0);
});
