// D36 (v0.10.15): the overlord picture of a browser-extension tab must fit the fleet limit like a CDP pane's does.
// Real frames: JPEGs of a real page rendered in headless Chrome at 1280x800 (browser-ext/test/fixtures, q60 = the live
// screencast quality), a real http server and a real WebSocket as the extension; no network beyond loopback.
import assert from "node:assert/strict";
import fs, { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { scopePanesToMission } from "../../mission/src/browserext/index.ts";
import type { WsConn } from "../../mission/src/browserext/ws.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { evidenceNote } from "../../mission/src/assist/index.ts";
import { OwnerTurns } from "../../pane/src/controller/owner_turns.ts";
import { fakeCore as makeFakePaneCore } from "../../pane/src/controller/fake.ts";
import { SerialPublisher } from "../../pane/src/live/publish.ts";
import { createBrowserExt, edgeNotRunningText, extOwnerApprove, nodeBrowserExt, setNodeBrowserExt, setPaneOpenGuard, startRealBrowser, wrapExtAct, type ExtActCall } from "./browser_ext.ts";
import { capturePane, SHOT_MAX_CHARS } from "./fleet_panes.ts";
import { LivePaneController, withDesktopPanes } from "./panes.ts";
import { PageViews, paneTools, Registry } from "../../tools/src/index.ts";
import { makeCtx, rmrf, tempDir, text as toolText } from "../../tools/src/testutil.ts";
import { createLearnWiring, nodeExploreSession, type LearnPaneController } from "./wire_learn.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";
import { BrowserSessionClient, DebuggerTabDriver, openRealTab } from "../../browser-ext/src/index.ts";

// ---- shared rig: a loopback server for the wiring, and the add-on's side of it ----
type Ext = ReturnType<typeof createBrowserExt>;
const quietCore = { call: async () => [{ event_id: "e1" }] as never };
const okPublisher = { publish: async () => ({}) } as never;
const JPEG_B64 = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
const GEV_TAB = { title: "God's Eye View", url: "http://127.0.0.1:42003/" };

async function serve(ext: Ext) {
  const server = http.createServer((req, res) => { void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, async stop() { server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); } };
}

/** Takes a ticket from the page server and pairs with it; the add-on's session token. */
async function pairToken(base: string): Promise<string> {
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  return (await post("/mission/api/browser/pair", { ticket: t.ticket })).session_token;
}

const addonSocket = (base: string, token: string): WebSocket => new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${token}`]);
const wsOpen = (ws: WebSocket): Promise<void> => new Promise((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });

/** A served wiring with a paired add-on whose socket is open. */
async function pairedAddon(ext: Ext) {
  const { base, stop } = await serve(ext);
  const ws = addonSocket(base, await pairToken(base));
  await wsOpen(ws);
  return { ext, ws, async close() { ws.close(); ext.service.close(); await stop(); } };
}

/** hello and tab 7 from the add-on, then waits until the tab is listed; its pane id. */
async function attachTab(ext: Ext, ws: WebSocket, o: { caps?: string[]; ext_version?: string; browser?: string; tab?: { title: string; url: string } } = {}): Promise<string> {
  ws.send(JSON.stringify({ type: "hello", ext_version: o.ext_version ?? "0.1.0", browser: o.browser ?? "Chrome 140", caps: o.caps ?? [] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, ...(o.tab ?? GEV_TAB) } }));
  for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
  return ext.service.list()[0]!.pane_id;
}

const until = async (cond: () => boolean, ms: number): Promise<boolean> => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (cond()) return true; await new Promise((x) => setTimeout(x, 10)); }
  return cond();
};

const fx = (q: number): Buffer => readFileSync(new URL(`../../browser-ext/test/fixtures/page-1280x800-q${q}.jpg`, import.meta.url));
const b64len = (b: Uint8Array): number => Buffer.from(b).toString("base64").length;

async function rig(requestTimeoutMs = 2000) {
  const published: Array<{ kind: string; bytes: number }> = [];
  const publisher = { publish: async (h: { kind: string }, body: Uint8Array) => (published.push({ kind: h.kind, bytes: body.length }), {}) };
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [{ event_id: "e1" }] as never }, publisher: publisher as never, requestTimeoutMs });
  const addon = await pairedAddon(ext);
  const { ws } = addon;
  return {
    ext, ws, published,
    asked: [] as number[],
    async attach(caps: string[] = ["shot"]) {
      return attachTab(ext, ws, { caps, tab: { title: "Web browser - Wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser" } });
    },
    close: addon.close,
  };
}

test("D36: the live screencast frame of a real page is over the fleet limit (why the picture never came)", () => {
  assert.ok(b64len(fx(60)) > SHOT_MAX_CHARS, `q60 real frame is ${b64len(fx(60))} chars`);
  assert.ok(b64len(fx(40)) > SHOT_MAX_CHARS, `q40 real frame is ${b64len(fx(40))} chars`);
  assert.ok(b64len(fx(25)) <= SHOT_MAX_CHARS && b64len(fx(12)) <= SHOT_MAX_CHARS);
});

test("D36: capturePane of an extension tab steps the extension's picture down (40, 25) until it fits; the live frame stays q60", async () => {
  const r = await rig();
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type !== "shot") return;
      r.asked.push(m.quality);
      r.ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: fx(m.quality).toString("base64"), w: 1280, h: 800 } }));
    };
    const paneId = await r.attach();
    // the extension keeps sending its real-size live frame (JPEG q60, > 100k chars)
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    assert.equal(r.published.find((p) => p.kind === "live.frame")?.bytes, fx(60).length, "the minion's own live frame is published untouched at q60");

    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.match(url, /^data:image\/jpeg;base64,/);
    const data = url.slice("data:image/jpeg;base64,".length);
    assert.ok(data.length <= SHOT_MAX_CHARS, `picture is ${data.length} chars`);
    assert.ok(url.length > 1000, "a real-size picture, not a stub");
    assert.deepEqual(r.asked, [40, 25], "stepped 40 (too big: 110k) then 25 (fits)");
    assert.deepEqual(Buffer.from(data, "base64"), fx(25));
  } finally { await r.close(); }
});

test("D36: a picture is sent even before the first live frame arrived (no more 'waiting forever')", async () => {
  const r = await rig();
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "shot") r.ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: fx(12).toString("base64"), w: 1280, h: 800 } }));
    };
    const paneId = await r.attach();
    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.ok(url.length - "data:image/jpeg;base64,".length <= SHOT_MAX_CHARS);
  } finally { await r.close(); }
});

test("D36: an older extension (no shot in its hello) is not asked: a fitting live frame, else waiting, as in D34", async () => {
  const r = await rig(150);
  try {
    r.ws.onmessage = (e) => { assert.notEqual(JSON.parse(String(e.data)).type, "shot", "an older extension must not be sent a shot request"); };
    const paneId = await r.attach([]);
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    // only a big frame is known: no picture can be sent, and capturePane never sends an oversize one
    await assert.rejects(capturePane({ extShot: (id) => r.ext.shot(id) }, paneId), /waiting for the first picture/);
    // a small live frame is then good enough
    await new Promise((x) => setTimeout(x, 520)); // past the service's 500 ms gap between frames
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(12).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && r.published.filter((p) => p.kind === "live.frame").length < 2; i++) await new Promise((x) => setTimeout(x, 10));
    const url = await capturePane({ extShot: (id) => r.ext.shot(id) }, paneId);
    assert.deepEqual(Buffer.from(url.slice("data:image/jpeg;base64,".length), "base64"), fx(12));
  } finally { await r.close(); }
});

test("D36: an extension that says it can shot but does not answer in time: error, and an oversize live frame is still never sent", async () => {
  const r = await rig(150);
  try {
    r.ws.onmessage = () => {};
    const paneId = await r.attach();
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: fx(60).toString("base64"), w: 1280, h: 800 }));
    for (let i = 0; i < 100 && !r.published.some((p) => p.kind === "live.frame"); i++) await new Promise((x) => setTimeout(x, 10));
    await assert.rejects(capturePane({ extShot: (id) => r.ext.shot(id) }, paneId), /too large/);
  } finally { await r.close(); }
});

// ---- R99a (v0.11.4): openTab on the node: the machine's real browser is started through the desktop launcher ----
const uiaErr = (code: string, message: string) => Object.assign(new Error(message), { name: "UiaError", code });

test("R99a: startRealBrowser tries Microsoft Edge, then Google Chrome; a started browser with a slow window counts", async () => {
  const asked: string[] = [];
  await startRealBrowser({ launch: async (n: string) => { asked.push(n); if (n === "Microsoft Edge") throw uiaErr("uia_failed", "No app called Microsoft Edge"); return {}; } });
  assert.deepEqual(asked, ["Microsoft Edge", "Google Chrome"]);

  const one: string[] = [];
  await startRealBrowser({ launch: async (n: string) => { one.push(n); return {}; } });
  assert.deepEqual(one, ["Microsoft Edge"], "Edge started: Chrome is not touched");

  const slow: string[] = [];
  await startRealBrowser({ launch: async (n: string) => { slow.push(n); throw uiaErr("uia_no_window", "started but no window showed"); } });
  assert.deepEqual(slow, ["Microsoft Edge"], "started, window slow: not a failure and not a second browser");
});

test("R99a: no desktop on this machine (a Linux minion container) or no browser found: 'No desktop browser on this machine'", async () => {
  await assert.rejects(startRealBrowser(null), /^Error: No desktop browser on this machine/);
  await assert.rejects(startRealBrowser({}), /^Error: No desktop browser on this machine/);
  await assert.rejects(
    startRealBrowser({ launch: async () => { throw uiaErr("uia_failed", "No app called that"); } }),
    /^Error: No desktop browser on this machine/,
  );
  // another reason (no signed-in desktop session) keeps the launcher's own plain message
  await assert.rejects(
    startRealBrowser({ launch: async () => { throw uiaErr("uia_unavailable", "this node has no Windows desktop session to start an app in"); } }),
    /no Windows desktop session/,
  );
});

test("R99a: wiring.openTab starts the browser through the desktop, waits for the add-on, and returns the x-<tab>-<session> pane", async () => {
  const published: Array<{ kind: string }> = [];
  const publisher = { publish: async (h: { kind: string }) => (published.push(h), {}) };
  const launched: string[] = [];
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
    requestTimeoutMs: 2000,
    desktop: () => ({ launch: async (n: string) => { launched.push(n); setTimeout(() => connect(), 30); return {}; } }),
    openTabWaitMs: 3000,
  });
  const { base, stop } = await serve(ext);
  const opened: string[] = [];
  let ws: WebSocket | undefined;
  const connect = (): void => {
    void (async () => {
      ws = addonSocket(base, await pairToken(base));
      ws.onopen = () => ws!.send(JSON.stringify({ type: "hello", ext_version: "0.11.4", browser: "Chrome 140", caps: ["open_tab"] }));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type !== "open_tab") return;
        opened.push(m.url);
        const tab = { tab_id: 77, title: "Sign in", url: m.url };
        ws!.send(JSON.stringify({ type: "tab_attached", tab }));
        ws!.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
      };
    })();
  };
  try {
    setNodeBrowserExt(ext);
    assert.equal(nodeBrowserExt(), ext, "the same wiring object is what both page servers read (overlord and minion)");
    const pane = await nodeBrowserExt()!.openTab("https://accounts.google.com/");
    assert.deepEqual(launched, ["Microsoft Edge"]);
    assert.deepEqual(opened, ["https://accounts.google.com/"]);
    assert.match(pane.pane_id, /^x-77-[0-9a-f]{6}$/);
    assert.ok(ext.service.list().some((p) => p.pane_id === pane.pane_id), "it shows with the other attached tabs");
    // the nav item reached the canvas like any attached tab
    assert.ok(published.some((p) => p.kind === "live.overlay"));
  } finally {
    setNodeBrowserExt(null);
    ws?.close();
    ext.service.close();
    await stop();
  }
});

test("R99a: wiring.openTab on a machine with no desktop says so plainly and does not wait", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, openTabWaitMs: 5000 });
  const t0 = Date.now();
  await assert.rejects(ext.openTab("https://accounts.google.com/"), /No desktop browser on this machine/);
  assert.ok(Date.now() - t0 < 1000);
  await assert.rejects(ext.openTab("ftp://x.example.com/"), /http/);
  ext.service.close();
});

test("R101a: wiring.paired() follows the service's own pairing (what Open app's auto choice reads)", async () => {
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null });
  try {
    assert.equal(ext.paired(), false);
    const t = ext.service.issueTicket();
    ext.service.pair(t.ticket);
    assert.equal(ext.paired(), true);
  } finally {
    ext.service.close();
  }
});

// ---- R101a (D62, v0.11.5): the agent's pane_open gets the same auto rule (no new argument) ----
function agentRig(o: { openTabWaitMs?: number } = {}) {
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, requestTimeoutMs: 2000, ...(o.openTabWaitMs ? { openTabWaitMs: o.openTabWaitMs } : {}) });
  const opened: Array<Record<string, unknown>> = [];
  const base = { open: async (p: Record<string, unknown>) => { opened.push(p); return { pane: { pane_id: "p-1", app: "https://example.com/", url: "https://example.com/", lease: { state: "agent", holder: "ag" } }, snapshot: "[e1] link Home" }; }, list: () => [] };
  return { ext, base, opened, panes: ext.panes<any>(base as never) };
}

test("R103: agent pane_open defaults to Kheira's own browser (no note); real_browser true when not set up falls back with note", async () => {
  const r = agentRig();
  try {
    const def = await r.panes.open({ agentId: "ag", url: "https://example.com/" });
    assert.equal(r.opened.length, 1);
    assert.equal(def.pane.pane_id, "p-1");
    assert.equal(def.snapshot, "[e1] link Home", "default open has no add-on note");
    const askedReal = await r.panes.open({ agentId: "ag", url: "https://example.com/", real_browser: true });
    assert.equal(r.opened.length, 2);
    assert.match(askedReal.snapshot, /^The Kheira browser add-on is not set up on .+, so this opened in Kheira's own browser\.\n\n\[e1\] link Home$/);
  } finally {
    r.ext.service.close();
  }
});

test("R103: agent pane_open with real_browser true and a paired add-on that does not answer falls back to Kheira's own browser with the 'did not answer' note", async () => {
  const r = agentRig({ openTabWaitMs: 50 });
  try {
    r.ext.service.pair(r.ext.service.issueTicket().ticket);
    const out = await r.panes.open({ agentId: "ag", url: "https://example.com/", real_browser: true });
    assert.equal(r.opened.length, 1);
    assert.match(out.snapshot, /^The Kheira browser add-on did not answer on .+, so this opened in Kheira's own browser\./);
  } finally {
    r.ext.service.close();
  }
});

test("R103 (D104: paired default is now the real tab): agent pane_open with a paired, connected add-on opens the real browser tab; real_browser false opens Kheira's own browser", async () => {
  const r = agentRig();
  const { base, stop } = await serve(r.ext);
  const ws = addonSocket(base, await pairToken(base));
  const asked: string[] = [];
  ws.onopen = () => ws.send(JSON.stringify({ type: "hello", ext_version: "0.11.4", browser: "Chrome 140", caps: ["open_tab"] }));
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "open_tab") {
      asked.push(m.url);
      const tab = { tab_id: 88, title: "Example", url: m.url };
      ws.send(JSON.stringify({ type: "tab_attached", tab }));
      ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
    } else if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] link Home", url: "https://example.com/", title: "Example" } }));
  };
  try {
    for (let i = 0; i < 100 && !r.ext.service.isPaired(); i++) await new Promise((x) => setTimeout(x, 10));
    await new Promise((x) => setTimeout(x, 100)); // the hello with open_tab arrives
    const defOut = await r.panes.open({ agentId: "ag", url: "https://example.com/", canvas: "main", real_browser: false });
    assert.deepEqual(asked, []);
    assert.equal(r.opened.length, 1, "real_browser false goes to base.open even when paired");
    assert.equal(defOut.pane.pane_id, "p-1");
    const out = await r.panes.open({ agentId: "ag", url: "https://example.com/", canvas: "main", real_browser: true });
    assert.deepEqual(asked, ["https://example.com/"]);
    assert.equal(r.opened.length, 1, "the hidden browser is not touched when real_browser is true");
    assert.match(out.pane.pane_id, /^x-88-[0-9a-f]{6}$/);
    assert.equal(out.pane.in_canvas, "main");
    assert.match(out.snapshot, /link Home/);
    // a non-web address is not an add-on job: it goes to the pane controller even if real_browser is true
    await r.panes.open({ agentId: "ag", url: "about:blank", real_browser: true });
    assert.equal(r.opened.length, 2);
  } finally {
    ws.close();
    r.ext.service.close();
    await stop();
  }
});

test("R101a rework: openTab(url, { waitMs }) gives up on an add-on that never connects after that wait, not the long default", async () => {
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => ({ launch: async () => ({}) }), openTabWaitMs: 5000 });
  try {
    const t0 = Date.now();
    await assert.rejects(ext.openTab("https://example.com/", { waitMs: 80 }), /add-on|browser/i);
    assert.ok(Date.now() - t0 < 2000, "ended by the short wait, not the 5 s one");
  } finally {
    ext.service.close();
  }
});

// ---- D65 (v0.11.6): an explicit Trellis-browser open skips the R101a auto rule, even with the add-on paired ----
test("D65: pane open with trellisOnly goes straight to the Trellis browser on a paired add-on even if real_browser is true", async () => {
  const r = agentRig({ openTabWaitMs: 60 });
  try {
    r.ext.service.pair(r.ext.service.issueTicket().ticket);
    const out = await r.panes.open({ agentId: "ag", url: "https://example.org/", trellisOnly: true, real_browser: true });
    assert.equal(r.opened.length, 1);
    assert.equal(out.pane.pane_id, "p-1");
    assert.equal(out.snapshot, "[e1] link Home", "no add-on note: trellisOnly wins");
    assert.equal(Object.prototype.hasOwnProperty.call(r.opened[0], "trellisOnly"), false, "the marker is not handed on to the controller");
    assert.equal(r.opened[0]!.url, "https://example.org/");
    // with real_browser true (and no trellisOnly) the add-on is tried (and falls back with note)
    const askedReal = await r.panes.open({ agentId: "ag", url: "https://example.org/", real_browser: true });
    assert.match(askedReal.snapshot, /^The Kheira browser add-on did not answer on /);
  } finally {
    r.ext.service.close();
  }
});

// ---- D67 (Kheira v1.0.1): the browser is started ON the requested address, then that tab is attached ----
const WIN = { platform: "win32", env: { "ProgramFiles(x86)": "C:\\Program Files (x86)", ProgramFiles: "C:\\Program Files", LOCALAPPDATA: "C:\\Users\\o\\AppData\\Local" } } as const;
const EDGE_EXE = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
const CHROME_EXE = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";

test("D67: startRealBrowser with an address starts Edge with its program path and the address as the start argument (no empty page)", async () => {
  const calls: Array<{ name: string; args?: string[] }> = [];
  const r = await startRealBrowser(
    { launch: async (name: string, opts?: { args?: string[] }) => { calls.push({ name, ...(opts?.args ? { args: opts.args } : {}) }); return {}; } },
    { url: "https://accounts.example.com/signin?a=1", ...WIN, exists: (p) => p === EDGE_EXE || p === CHROME_EXE },
  );
  assert.deepEqual(calls, [{ name: `"${EDGE_EXE}"`, args: ["https://accounts.example.com/signin?a=1"] }]);
  assert.deepEqual(r, { onAddress: true });
});

test("D67: no Edge program file: Chrome is started on the address; a window that shows late still counts as started", async () => {
  const calls: string[] = [];
  const r = await startRealBrowser(
    { launch: async (name: string) => { calls.push(name); throw uiaErr("uia_no_window", "started but no window showed"); } },
    { url: "https://a.example.com/", ...WIN, exists: (p) => p === CHROME_EXE },
  );
  assert.deepEqual(calls, [`"${CHROME_EXE}"`]);
  assert.deepEqual(r, { onAddress: true });
});

test("D67: a program line that fails to start moves on to the next browser; none works -> the old start by name (onAddress false)", async () => {
  const calls: string[] = [];
  const r = await startRealBrowser(
    { launch: async (name: string) => { calls.push(name); if (name.startsWith('"')) throw uiaErr("uia_failed", "could not start"); return {}; } },
    { url: "https://a.example.com/", ...WIN, exists: () => true },
  );
  assert.equal(r.onAddress, false);
  assert.deepEqual(calls.slice(-1), ["Microsoft Edge"], "last resort: the Start-menu name, as before");
  assert.ok(calls.some((c) => c === `"${EDGE_EXE}"`) && calls.some((c) => c === `"${CHROME_EXE}"`));
});

test("D67: not Windows, or no browser file found: it starts by name exactly as before (no address argument)", async () => {
  const calls: Array<{ name: string; args?: unknown }> = [];
  const desk = { launch: async (name: string, opts?: unknown) => { calls.push({ name, args: opts }); return {}; } };
  assert.deepEqual(await startRealBrowser(desk, { url: "https://a.example.com/", platform: "linux", exists: () => true }), { onAddress: false });
  assert.deepEqual(await startRealBrowser(desk, { url: "https://a.example.com/", ...WIN, exists: () => false }), { onAddress: false });
  assert.deepEqual(await startRealBrowser(desk, { ...WIN, exists: () => true }), { onAddress: false }, "no address given: by name");
  assert.deepEqual(calls.map((c) => c.name), ["Microsoft Edge", "Microsoft Edge", "Microsoft Edge"]);
  assert.ok(calls.every((c) => c.args === undefined));
});

test("D67: an address with a quote or a control character is never put on a command line", async () => {
  const calls: string[] = [];
  const desk = { launch: async (name: string) => { calls.push(name); return {}; } };
  for (const url of ['https://a.example.com/"x', "https://a.example.com/\u0001"]) {
    assert.deepEqual(await startRealBrowser(desk, { url, ...WIN, exists: () => true }), { onAddress: false });
  }
  assert.ok(calls.every((c) => !c.startsWith('"')));
});

test("D67: wiring.openTab on Windows with no add-on: the browser is started on the address and the add-on attaches that tab (no open_tab)", async () => {
  const launched: Array<{ name: string; args?: string[] }> = [];
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: { publish: async () => ({}) } as never,
    requestTimeoutMs: 2000,
    stateDir: mkdtempSync(path.join(tmpdir(), "d67-")),
    desktop: () => ({ launch: async (name: string, opts?: { args?: string[] }) => { launched.push({ name, ...(opts?.args ? { args: opts.args } : {}) }); setTimeout(() => connect(), 30); return {}; } }),
    launchEnv: { ...WIN, exists: (p: string) => p === EDGE_EXE },
    openTabWaitMs: 3000,
  } as never);
  const { base, stop } = await serve(ext);
  const asked: string[] = [];
  let ws: WebSocket | undefined;
  const connect = (): void => {
    void (async () => {
      ws = addonSocket(base, await pairToken(base));
      ws.onopen = () => ws!.send(JSON.stringify({ type: "hello", ext_version: "0.11.5", browser: "Edge", caps: ["open_tab", "attach_tab"] }));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type !== "attach_tab" && m.type !== "open_tab") return;
        asked.push(`${m.type} ${m.url}`);
        if (m.type === "open_tab") return;
        const tab = { tab_id: 12, title: "Sign in", url: m.url };
        ws!.send(JSON.stringify({ type: "tab_attached", tab }));
        ws!.send(JSON.stringify({ type: "attach_tab_result", req_id: m.req_id, ok: true, tab }));
      };
    })();
  };
  try {
    const pane = await ext.openTab("https://accounts.google.com/");
    assert.deepEqual(launched, [{ name: `"${EDGE_EXE}"`, args: ["https://accounts.google.com/"] }]);
    assert.deepEqual(asked, ["attach_tab https://accounts.google.com/"], "the tab the browser started on is attached; none is opened");
    assert.match(pane.pane_id, /^x-12-[0-9a-f]{6}$/);
  } finally {
    ws?.close();
    ext.service.close();
    await stop();
  }
});

test("D67: wiring.openTab on Windows when the add-on never connects: the page stays open and the answer says the add-on did not connect", async () => {
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: { call: async () => [] as never },
    publisher: { publish: async () => ({}) } as never,
    stateDir: mkdtempSync(path.join(tmpdir(), "d67-")),
    desktop: () => ({ launch: async () => ({}) }),
    launchEnv: { ...WIN, exists: (p: string) => p === EDGE_EXE },
  } as never);
  try {
    await assert.rejects(ext.openTab("https://example.com/", { waitMs: 80 }), /page is open.*add-on did not connect/is);
  } finally {
    ext.service.close();
  }
});

// ---- D64 (Kheira v1.0.1): the add-on's pairing survives a Kheira restart or update (kept in the node's state folder) ----
test("D64: wiring.paired() is still true after the node restarts on the same state folder; the old session token is accepted again", () => {
  const stateDir = mkdtempSync(path.join(tmpdir(), "d64-"));
  const mk = () => createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, stateDir });
  const a = mk();
  const paired = a.service.pair(a.service.issueTicket().ticket);
  a.service.close(); // Kheira stops
  const file = path.join(stateDir, "browser-pairing.json");
  assert.ok(!readFileSync(file, "utf8").includes(paired.session_token), "only a hash of the secret is on disk");
  const b = mk(); // Kheira starts again
  try {
    assert.equal(b.paired(), true);
    assert.equal(b.service.canConnect(paired.session_token), true);
  } finally {
    b.service.close();
  }
});

test("D64: a different state folder is a different pairing (nothing leaks between nodes)", () => {
  const mk = (stateDir: string) => createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, stateDir });
  const one = mkdtempSync(path.join(tmpdir(), "d64-"));
  const a = mk(one);
  a.service.pair(a.service.issueTicket().ticket);
  a.service.close();
  const other = mk(mkdtempSync(path.join(tmpdir(), "d64-")));
  assert.equal(other.paired(), false);
  other.service.close();
});

test("D64: a state folder that cannot be written does not stop pairing (reported through onError, kept in memory)", () => {
  const errors: unknown[] = [];
  const file = path.join(mkdtempSync(path.join(tmpdir(), "d64-")), "not-a-folder");
  writeFileSync(file, "x");
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null, stateDir: file, onError: (e) => errors.push(e) });
  ext.service.pair(ext.service.issueTicket().ticket);
  assert.equal(ext.paired(), true);
  assert.ok(errors.length >= 1);
  ext.service.close();
});

// ---- R107 (Kheira v1.0.1): attachApp asks the add-on to attach the app window opened since the launch ----
async function appExtRig(o: { caps: string[]; reply?: (m: any) => { tab?: Record<string, unknown>; error?: { code: string; message: string } } }) {
  const ext = createBrowserExt({ nodeId: () => "minion", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => { throw new Error("attachApp must not start a browser"); }, requestTimeoutMs: 2000, openTabWaitMs: 400 });
  const { base, stop } = await serve(ext);
  const asked: Array<{ type: string; url: string }> = [];
  const detachAsked: number[] = [];
  let ws: WebSocket | undefined;
  return {
    ext, asked, detachAsked,
    pair: () => pairToken(base),
    async connect(token: string) {
      ws = addonSocket(base, token);
      ws.onopen = () => ws!.send(JSON.stringify({ type: "hello", ext_version: "1.0.1", browser: "Edge", caps: o.caps }));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data));
        if (m.type === "detach_tab") detachAsked.push(m.tab_id);
        if (m.type !== "open_tab" && m.type !== "attach_tab") return;
        asked.push({ type: m.type, url: m.url });
        const r = o.reply ? o.reply(m) : { tab: { tab_id: 55, title: "Gods Eye", url: "https://gods-eye.example/" } };
        if (r.tab) ws!.send(JSON.stringify({ type: "tab_attached", tab: r.tab }));
        ws!.send(JSON.stringify({ type: `${m.type}_result`, req_id: m.req_id, ok: !r.error, ...(r.tab ? { tab: r.tab } : {}), ...(r.error ? { error: r.error } : {}) }));
      };
      await new Promise((x) => setTimeout(x, 120));
    },
    async close() { ws?.close(); ext.service.close(); await stop(); },
  };
}

test("R107: attachApp with the add-on connected asks it for the app window (marker address, since the launch) and returns that tab as a pane; it starts no browser", async () => {
  const r = await appExtRig({ caps: ["open_tab", "attach_tab"] });
  try {
    await r.connect(await r.pair());
    const since = Date.now() - 50;
    const pane = await r.ext.attachApp({ since, appId: "abc", waitMs: 1000 });
    assert.equal(r.asked.length, 1);
    const u = new URL(r.asked[0]!.url);
    assert.equal(u.hostname, "kheira-app-window.invalid");
    assert.equal(u.searchParams.get("since"), String(since));
    assert.equal(u.searchParams.get("app"), "abc");
    assert.equal(u.searchParams.get("start"), null, "no start address given, none in the marker");
    assert.match(pane.pane_id, /^x-55-[0-9a-f]{6}$/);
    assert.ok(r.ext.service.list().some((p) => p.pane_id === pane.pane_id), "the app shows with the other attached tabs");
  } finally { await r.close(); }
});

test("D72: attachApp puts the app's start address into the marker (start=...)", async () => {
  const r = await appExtRig({ caps: ["open_tab", "attach_tab"] });
  try {
    await r.connect(await r.pair());
    await r.ext.attachApp({ since: Date.now() - 50, appId: "abc", startUrl: "https://app.example/start?a=1", waitMs: 1000 });
    const u = new URL(r.asked[0]!.url);
    assert.equal(u.searchParams.get("start"), "https://app.example/start?a=1");
    assert.equal(u.searchParams.get("app"), "abc");
  } finally { await r.close(); }
});

test("D72: releasePane tells the add-on to detach the tab and drops the pane; an unknown pane is harmless", async () => {
  const r = await appExtRig({ caps: ["open_tab", "attach_tab"] });
  try {
    await r.connect(await r.pair());
    const pane = await r.ext.attachApp({ since: Date.now() - 50, waitMs: 1000 });
    assert.ok(r.ext.service.list().some((p) => p.pane_id === pane.pane_id));
    await r.ext.releasePane(pane.pane_id);
    await new Promise((x) => setTimeout(x, 100));
    assert.deepEqual(r.detachAsked, [55]);
    assert.equal(r.ext.service.list().some((p) => p.pane_id === pane.pane_id), false);
    await r.ext.releasePane("x-1-nope");
  } finally { await r.close(); }
});

test("D72: the E_NOT_FOUND from the add-on keeps its code through attachApp (openBrowserApp reads it)", async () => {
  const r = await appExtRig({ caps: ["open_tab"], reply: () => ({ error: { code: "E_NOT_FOUND", message: "the browser has no app window of that app to attach" } }) });
  try {
    await r.connect(await r.pair());
    await assert.rejects(r.ext.attachApp({ since: Date.now(), startUrl: "https://app.example/", waitMs: 500 }), (e: Error & { code?: string }) => e.code === "E_NOT_FOUND");
  } finally { await r.close(); }
});

test("R107: attachApp when the add-on is paired but never connects gives up after the short wait with a plain message", async () => {
  const r = await appExtRig({ caps: ["open_tab"] });
  try {
    await r.pair();
    const t0 = Date.now();
    await assert.rejects(r.ext.attachApp({ since: Date.now(), waitMs: 120 }), /Edge is not running on .+: open Edge and the app tab, then ask again/);
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(r.asked.length, 0);
  } finally { await r.close(); }
});

test("R107: an older add-on that opened the marker address as a real tab (no app-window support) is reported as not able to attach", async () => {
  const r = await appExtRig({ caps: ["open_tab"], reply: (m) => ({ tab: { tab_id: 56, title: "This site can't be reached", url: m.url } }) });
  try {
    await r.connect(await r.pair());
    await assert.rejects(r.ext.attachApp({ since: Date.now(), waitMs: 500 }), /older|update/i);
  } finally { await r.close(); }
});

test("R107: attachApp when the add-on finds no app window passes its answer on (E_NOT_FOUND)", async () => {
  const r = await appExtRig({ caps: ["open_tab"], reply: () => ({ error: { code: "E_NOT_FOUND", message: "the browser has no app window to attach" } }) });
  try {
    await r.connect(await r.pair());
    await assert.rejects(r.ext.attachApp({ since: Date.now(), waitMs: 500 }), /no app window/);
  } finally { await r.close(); }
});

// ---- D103 (Kheira v1.0.4): a big add-on screen picture is shrunk, so the overlord still gets it ----
// The node's last resort for a picture that still arrives too big: ask the add-on for a small one-off picture and send THAT to the core.
const CORE_MAX = 480 * 1024;
const SMALL_B64 = Buffer.alloc(20 * 1024, 5).toString("base64");

async function bigFrameRig(opts: { caps: string[]; shotReply?: (quality: number) => { jpeg_b64: string; w: number; h: number } | "fail" }) {
  const calls: Array<{ kind: string; w?: number; bytes: number }> = [];
  const tapped: Array<{ w: number; bytes: number }> = [];
  const shotsAsked: number[] = [];
  const tap = (h: { kind: string; w?: number }, body: Uint8Array): void => { if (h.kind === "live.frame") tapped.push({ w: h.w ?? 0, bytes: body.length }); };
  const publisher = {
    tap,
    publish: async (h: { kind: string; w?: number }, body: Uint8Array) => {
      tap(h, body);
      if (h.kind === "live.frame") calls.push({ kind: h.kind, ...(h.w !== undefined ? { w: h.w } : {}), bytes: body.length });
      return { dropped: false };
    },
  };
  let skew = 0;
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
  });
  const { ws, close } = await pairedAddon(ext);
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { type: string; req_id?: string; quality?: number };
    if (m.type !== "shot") return;
    shotsAsked.push(m.quality ?? 0);
    const r = opts.shotReply?.(m.quality ?? 0) ?? "fail";
    ws.send(JSON.stringify(r === "fail"
      ? { type: "shot_result", req_id: m.req_id, ok: false, error: { code: "E_INTERNAL", message: "no picture" } }
      : { type: "shot_result", req_id: m.req_id, ok: true, result: r }));
  };
  await attachTab(ext, ws, { caps: opts.caps, ext_version: "1.0.4", browser: "Edge" });
  // one picture; the service's clock moves 600 ms first (it lets one picture of a tab through per 500 ms); waits until the page has it
  const frame = async (w: number, b64: string): Promise<void> => {
    skew += 600;
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: b64, w, h: 80 }));
    await until(() => tapped.some((t) => t.w === w), 3000);
  };
  return { calls, tapped, shotsAsked, frame, until, close };
}

test("D103: a 1.2 MB add-on picture that still arrives too big is re-asked small and PUBLISHED under 480 KiB: the overlord picture updates", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await bigFrameRig({ caps: ["shot"], shotReply: () => ({ jpeg_b64: SMALL_B64, w: 1252, h: 846 }) });
  try {
    await r.frame(100, SMALL_B64);
    r.frame(200, big);
    assert.ok(await r.until(() => r.calls.some((c) => c.w === 1252), 3000), `core got ${JSON.stringify(r.calls)}`);
    assert.ok(r.shotsAsked.length >= 1, "the add-on was asked for a small picture");
    assert.ok(r.calls.every((c) => c.bytes <= CORE_MAX), "nothing over 480 KiB went to the core");
    assert.ok(r.tapped.some((t) => t.w === 1252), "the page shows it too");
    assert.ok(!r.tapped.some((t) => t.bytes > CORE_MAX), "the big original is not shown (the small one replaces it)");
  } finally { await r.close(); }
});

test("D103: small pictures are unchanged: sent as they are, no extra ask of the add-on", async () => {
  const r = await bigFrameRig({ caps: ["shot"], shotReply: () => ({ jpeg_b64: SMALL_B64, w: 1, h: 1 }) });
  try {
    await r.frame(11, SMALL_B64); await r.frame(12, SMALL_B64);
    assert.ok(await r.until(() => r.calls.length >= 2, 3000));
    assert.deepEqual(r.calls.map((c) => c.w), [11, 12]);
    assert.deepEqual(r.calls.map((c) => c.bytes), [20 * 1024, 20 * 1024]);
    assert.deepEqual(r.shotsAsked, []);
  } finally { await r.close(); }
});

test("D103: if the add-on cannot give a small picture either, the page still gets the big one (and nothing over the cap goes to the core)", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await bigFrameRig({ caps: ["shot"], shotReply: () => "fail" });
  try {
    await r.frame(300, big);
    assert.ok(await r.until(() => r.tapped.some((t) => t.w === 300), 3000), "the page got the picture");
    assert.ok(r.calls.every((c) => c.bytes <= CORE_MAX));
  } finally { await r.close(); }
});

test("D103: an older add-on (no shot in its hello) cannot be asked: the big picture stays on the page, as in D98", async () => {
  const big = Buffer.alloc(1_200_000, 7).toString("base64");
  const r = await bigFrameRig({ caps: [] });
  try {
    await r.frame(400, big);
    assert.ok(await r.until(() => r.tapped.some((t) => t.w === 400), 3000));
    assert.deepEqual(r.calls, []);
    assert.deepEqual(r.shotsAsked, []);
  } finally { await r.close(); }
});

// ---- D104 (Kheira v1.0.4, B9): "open <url>" while the add-on is paired opens a NEW tab through it, never moves an attached tab ----
// Real wiring and BrowserExtService; only the add-on's socket is a fake that answers like the add-on.
const OWNER_URL = "https://owner.example/inbox";

function fakeSocketRig(caps: string[], o: { openAnswer?: "ok" | "error"; offline?: boolean } = {}) {
  const launched: Array<{ name: string; args?: string[] }> = [];
  // offline: paired, but the add-on's socket never connects; Windows with Edge present, so the browser starts ON the address (D67)
  const offlineOpts = o.offline
    ? { desktop: () => ({ launch: async (name: string, opts?: { args?: string[] }) => (launched.push({ name, ...(opts?.args ? { args: opts.args } : {}) }), {}) }) as never, launchEnv: { platform: "win32", env: { ProgramFiles: "C:\\Program Files" }, exists: () => true } }
    : { desktop: () => null };
  const ext = createBrowserExt({ nodeId: () => "effibit01", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, ...offlineOpts, requestTimeoutMs: 1500, openTabWaitMs: 100, agentOpenWaitMs: 100 });
  const { ticket } = ext.service.issueTicket();
  const { session_token } = ext.service.pair(ticket);
  const sent: Array<Record<string, unknown>> = [];
  let onMsg: (text: string) => void = () => {};
  let closed = false;
  const ws: WsConn = {
    send(text: string) {
      if (closed) return false;
      const m = JSON.parse(text) as Record<string, unknown>;
      sent.push(m);
      setImmediate(() => {
        if (m["type"] === "open_tab") {
          if (o.openAnswer === "error") return onMsg(JSON.stringify({ type: "open_tab_result", req_id: m["req_id"], ok: false, error: { code: "E_INTERNAL", message: "the browser did not open the tab" } }));
          const tab = { tab_id: 88, title: "Example Domain", url: String(m["url"]) };
          onMsg(JSON.stringify({ type: "tab_attached", tab }));
          onMsg(JSON.stringify({ type: "open_tab_result", req_id: m["req_id"], ok: true, tab }));
        } else if (m["type"] === "snapshot") {
          onMsg(JSON.stringify({ type: "snapshot_result", req_id: m["req_id"], ok: true, result: { text: "Page: Example Domain\n[e1] link More information", url: "https://example.org/", title: "Example Domain" } }));
        }
      });
      return true;
    },
    close() {
      closed = true;
    },
    get closed() {
      return closed;
    },
    onMessage(fn) {
      onMsg = fn;
    },
    onClose() {},
  };
  const opened: Array<Record<string, unknown>> = [];
  if (o.offline) return { ext, sent, opened, launched, panes: ext.panes<any>({ open: async (p: Record<string, unknown>) => { opened.push(p); return { pane: { pane_id: "p-own", ...p } }; }, list: () => [] } as never), close: () => ext.service.close() };
  ext.service.connect(session_token, ws);
  onMsg(JSON.stringify({ type: "hello", ext_version: "1.0.4", browser: "Edge 140", caps }));
  onMsg(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Inbox", url: OWNER_URL } }));
  const base = { open: async (p: Record<string, unknown>) => (opened.push(p), { pane: { pane_id: "p-1", app: "example.org", url: String(p["url"]), lease: { state: "agent", holder: "ag" } } }), list: () => [] };
  return { ext, sent, opened, launched, panes: ext.panes<any>(base as never), close: () => ext.service.close() };
}

test("D104 (B9): open <url> while paired opens ONE new tab through the add-on and attaches it; the owner's attached tab keeps its address", async () => {
  const r = fakeSocketRig(["open_tab", "shot"]);
  try {
    const before = r.ext.service.list().map((p) => p.pane_id);
    assert.equal(before.length, 1);
    const out = await r.panes.open({ agentId: "ag", url: "https://example.org/" });
    const asked = r.sent.filter((m) => m["type"] === "open_tab");
    assert.equal(asked.length, 1, "the add-on was asked to open one tab");
    assert.equal(asked[0]!["url"], "https://example.org/");
    assert.equal(r.opened.length, 0, "no hidden Trellis pane instead");
    assert.match(out.pane.pane_id, /^x-88-/);
    const listed = r.panes.list("ag").map((p: { pane_id: string }) => p.pane_id);
    assert.ok(listed.includes(out.pane.pane_id), "the new tab is listed");
    assert.equal(r.ext.service.list().length, 2, "exactly one new tab");
    const owner = r.ext.service.list().find((p) => p.pane_id === before[0])!;
    assert.equal(owner.url, OWNER_URL, "the owner's attached tab was not navigated away");
    assert.equal(r.sent.filter((m) => m["type"] === "act").length, 0, "nothing was done on any tab");
  } finally {
    r.close();
  }
});

test("D104 (B9): real_browser false still means Kheira's own browser", async () => {
  const r = fakeSocketRig(["open_tab"]);
  try {
    const out = await r.panes.open({ agentId: "ag", url: "https://example.org/", real_browser: false });
    assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
    assert.equal(r.opened.length, 1);
    assert.equal(out.pane.pane_id, "p-1");
    assert.equal(r.opened[0]!["real_browser"], undefined, "the marker is not handed on");
  } finally {
    r.close();
  }
});

test("D104 (B9): an add-on that cannot open tabs -> a plain refusal that says nothing was opened (no pane, no success)", async () => {
  const r = fakeSocketRig(["shot"]); // an older add-on: no open_tab in its hello
  try {
    await assert.rejects(
      r.panes.open({ agentId: "ag", url: "https://example.org/" }),
      (e: Error) => /could not open|cannot open|nothing was opened/i.test(e.message) && /add-on/i.test(e.message) && !/\bdone\b/i.test(e.message),
    );
    assert.equal(r.opened.length, 0, "no Trellis pane was opened in its place");
    assert.equal(r.ext.service.list().length, 1, "no new tab");
  } finally {
    r.close();
  }
});

test("D104 (B9): an add-on that answers the open with an error -> refusal in plain words, nothing listed", async () => {
  const r = fakeSocketRig(["open_tab"], { openAnswer: "error" });
  try {
    await assert.rejects(r.panes.open({ agentId: "ag", url: "https://example.org/" }), /nothing was opened/i);
    assert.equal(r.opened.length, 0);
    assert.equal(r.ext.service.list().length, 1);
  } finally {
    r.close();
  }
});

test("D104 (B9): a page that is not a web address is not an add-on job (goes to the pane controller as before)", async () => {
  const r = fakeSocketRig(["open_tab"]);
  try {
    await r.panes.open({ agentId: "ag", url: "about:blank" });
    assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
    assert.equal(r.opened.length, 1);
  } finally {
    r.close();
  }
});

test("D104 (B9): the open the pane.open RPC sends (canvas as stamp.in_canvas) still opens a new Edge tab and shows it in that slot", async () => {
  for (const [slot, want] of [["main", "main"], ["second", "second"]] as const) {
    const r = fakeSocketRig(["open_tab", "shot"]);
    try {
      // exactly what auxiliary/packages/aux-node/src/panes.ts pane.open hands the controller
      const out = await r.panes.open({ agentId: "ag", sessionId: "s1", url: "https://example.org/", stamp: { in_canvas: slot } });
      assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 1, "the add-on was asked to open one tab");
      assert.equal(r.opened.length, 0, "no Trellis pane instead");
      assert.match(out.pane.pane_id, /^x-88-/);
      assert.equal(out.pane.in_canvas, want);
      assert.equal(r.ext.service.list().find((p) => p.pane_id === out.pane.pane_id)?.in_canvas, want, "the tab is really in that canvas slot");
    } finally {
      r.close();
    }
  }
});

test("K12: a mission-stamped pane_open with the add-on paired opens a new real-browser tab and keeps its mission stamp; not paired, paired-but-silent, or real_browser:false opens own pane", async () => {
  // 1. Paired add-on: opens a new real-browser tab (never reuses an attached owner tab) and keeps mission stamp
  {
    const r = fakeSocketRig(["open_tab", "shot"]);
    try {
      const missionStamp = { mission_id: "m1", task_id: "t1", in_canvas: "main" };
      const out = await r.panes.open({ agentId: "ag", url: "https://example.org/", stamp: missionStamp });
      assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 1, "opens a new real-browser tab");
      assert.equal(r.opened.length, 0, "does not open own pane");
      assert.match(out.pane.pane_id, /^x-88-/);
      assert.deepEqual((out.pane as { stamp?: unknown }).stamp, missionStamp, "keeps mission stamp on pane");
    } finally {
      r.close();
    }
  }
  // 2. Add-on paired but not connected (does not answer): falls back to own pane
  {
    const r = fakeSocketRig(["open_tab"], { offline: true });
    try {
      const missionStamp = { mission_id: "m1", task_id: "t1" };
      await r.panes.open({ agentId: "ag", url: "https://example.org/", stamp: missionStamp });
      assert.equal(r.opened.length, 1, "falls back to own pane when add-on does not answer");
    } finally {
      r.close();
    }
  }
  // 3. Add-on not paired: opens own pane as today
  {
    const r = fakeSocketRig(["open_tab"]);
    try {
      r.ext.service.unpair();
      await r.panes.open({ agentId: "ag", url: "https://example.org/", stamp: { mission_id: "m1", task_id: "t1" } });
      assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
      assert.equal(r.opened.length, 1);
    } finally {
      r.close();
    }
  }
  // 4. real_browser: false: opens own pane
  {
    const r = fakeSocketRig(["open_tab"]);
    try {
      await r.panes.open({ agentId: "ag", url: "https://example.org/", real_browser: false, stamp: { mission_id: "m1", task_id: "t1" } });
      assert.equal(r.sent.filter((m) => m["type"] === "open_tab").length, 0);
      assert.equal(r.opened.length, 1);
    } finally {
      r.close();
    }
  }
});

test("D104 (B9): Edge started on the address but the add-on never connected -> says the page IS open and Kheira cannot use it; never 'nothing was opened'", async () => {
  const r = fakeSocketRig(["open_tab"], { offline: true });
  try {
    await assert.rejects(
      r.panes.open({ agentId: "ag", url: "https://example.org/" }),
      (e: Error) => /Edge is not running on .+: open Edge and the app tab, then ask again/.test(e.message) && !/nothing was opened|no page to show|\bdone\b/i.test(e.message),
    );
    assert.equal(r.launched.length, 1, "Edge was started once, on the address");
    assert.deepEqual(r.launched[0]!.args, ["https://example.org/"]);
  } finally {
    r.close();
  }
});

// ---- D78 (Kheira v1.0.3): the pane proxy refuses an exploring agent's pane_open and wraps an attached tab's pane_act ----
// The explore guard also hears the page text the agent reads.
const plainExt = () => createBrowserExt({ nodeId: () => "minion", core: { call: async () => [] as never }, publisher: { publish: async () => ({}) } as never, desktop: () => null });

test("D78: the pane-open guard refuses an agent's pane_open (also trellisOnly) before base.open; null removes it", async () => {
  const ext = plainExt();
  const opened: unknown[] = [];
  const base = { open: async (p: unknown) => (opened.push(p), { pane: { pane_id: "p-1" } }) };
  const panes = ext.panes(base) as typeof base;
  try {
    setPaneOpenGuard((a) => (a === "a" ? "no" : undefined));
    await assert.rejects(panes.open({ agentId: "a", url: "http://x" }), (e: { code?: string; message?: string }) => e.code === "E_FORBIDDEN" && e.message === "no");
    await assert.rejects(panes.open({ agentId: "a", url: "http://x", trellisOnly: true }), (e: { code?: string }) => e.code === "E_FORBIDDEN");
    assert.equal(opened.length, 0);
    await panes.open({ agentId: "b", url: "http://x" });
    assert.equal(opened.length, 1);
    setPaneOpenGuard(null);
    await panes.open({ agentId: "a", url: "http://x" });
    assert.equal(opened.length, 2);
  } finally {
    setPaneOpenGuard(null);
    ext.service.close();
  }
});

test("D78: wrapExtAct wraps an attached tab's pane_act until disposed", async () => {
  const ext = plainExt();
  const panes = ext.panes(null) as { act(paneId: string, agentId: string, request: Record<string, unknown>, opts?: unknown): Promise<any> };
  const calls: ExtActCall[] = [];
  const off = wrapExtAct("x-1-abcdef", async (c) => {
    calls.push(c);
    return { ok: false, step: 0, kind: "click", summary: "refused by wrap", error: { code: "E_EXPLORE_REFUSED", message: "x" } };
  });
  try {
    const out = await panes.act("x-1-abcdef", "agent", { kind: "click", ref: "e1" });
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.paneId, "x-1-abcdef");
    assert.equal(calls[0]!.agentId, "agent");
    assert.deepEqual(calls[0]!.request, { kind: "click", ref: "e1" });
    assert.equal(typeof calls[0]!.run, "function");
    assert.equal(out.summary, "refused by wrap");
    assert.equal(out.error.code, "E_EXPLORE_REFUSED");
  } finally {
    off();
  }
  // after the disposer: no wrap; the act goes to the (missing) tab and fails as before
  await assert.rejects(panes.act("x-1-abcdef", "agent", { kind: "click", ref: "e1" }));
  assert.equal(calls.length, 1);
  ext.service.close();
});

test("D78: the snapshot tap hears the page text of an attached tab's pane_snapshot", async () => {
  const ext = plainExt();
  const { ws, close } = await pairedAddon(ext);
  ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: '[e1] link "Machines"', url: "http://127.0.0.1:42003/", title: "God's Eye View" } }));
  };
  let off: (() => void) | undefined;
  try {
    const paneId = await attachTab(ext, ws);
    const heard: Array<[string, string]> = [];
    off = wrapExtAct(paneId, async (c) => c.run(), (text, url) => heard.push([text, url]));
    const panes = ext.panes(null) as { snapshot(paneId: string, agentId: string, opts?: unknown): Promise<{ text: string; url: string }> };
    const snap = await panes.snapshot(paneId, "agent");
    assert.match(snap.text, /Machines/);
    assert.deepEqual(heard, [['[e1] link "Machines"', "http://127.0.0.1:42003/"]]);
  } finally {
    off?.();
    await close();
  }
});

// ---- D80 D83 D86 (Kheira v1.0.4): opening a page never loops (D80); a failing add-on call ends the step plainly (D83); ----
// the link to the core logs one line when it goes down and one when it is back, never one per failed frame (D86).
type OpenFn = (p: Record<string, unknown>) => Promise<unknown>;

test("D80: wire_learn's guard (ctl.open = guarded(rawOpen)) set on the merged pane object opens exactly one pane and never recurses", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  // the same stack panes.ts builds for the node: extension proxy, then mission scope, then the desktop list
  const ctl = withDesktopPanes(scopePanesToMission(ext.panes(base), { missionOfAgent: () => undefined, isExtId: () => false }), { known: () => [] } as never) as unknown as { open: OpenFn };
  try {
    const rawOpen = ctl.open;
    let guarded = 0;
    ctl.open = async function guardedOpen(params) {
      guarded++;
      return rawOpen.call(ctl, params);
    };
    const r = (await ctl.open({ agentId: "a", url: "https://example.com/" })) as { pane: { pane_id: string } };
    assert.equal(r.pane.pane_id, "p-1");
    assert.equal(opened, 1, "the real opener ran once");
    assert.equal(guarded, 1, "the guard ran once");
    // taking the guard off puts the plain open back
    delete (ctl as { open?: unknown }).open;
    await ctl.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 2);
    assert.equal(guarded, 1);
  } finally {
    ext.service.close();
  }
});

test("D80: even if something puts a function that calls the proxy's open straight on the base, one open opens one pane", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base: { open: OpenFn; list: () => unknown[] } = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  const panes = ext.panes(base);
  try {
    const mine = (panes as unknown as { open: OpenFn }).open;
    base.open = async (p) => mine(p); // the old bug: the base's open points back at the proxy's open
    await panes.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 1, "the opener the base had when it was wrapped ran once; the loop is cut");
  } catch (err) {
    assert.fail(`must not loop or throw: ${String(err)}`);
  } finally {
    ext.service.close();
  }
});

test("D80: wrapping the pane object twice still opens one pane", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: `p-${opened}` } }), list: () => [] };
  try {
    const twice = ext.panes(ext.panes(base));
    await twice.open({ agentId: "a", url: "https://example.com/" });
    assert.equal(opened, 1);
  } finally {
    ext.service.close();
  }
});

test("D80: pane_open of a real browser with the add-on paired but gone falls back to the Trellis pane within 10 s", async () => {
  const ext = createBrowserExt({
    nodeId: () => "minion",
    core: quietCore,
    publisher: okPublisher,
    desktop: () => ({ launch: async () => ({}) }),
    openTabWaitMs: 60_000, // the owner's Open app may wait long; the agent's open must not
    requestTimeoutMs: 1000,
  });
  ext.service.pair(ext.service.issueTicket().ticket);
  assert.equal(ext.paired(), true);
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: "p-1" }, snapshot: "[e1] link Home" }), list: () => [] };
  const panes = ext.panes(base);
  try {
    const t0 = Date.now();
    const r = (await panes.open({ agentId: "a", url: "https://example.com/", real_browser: true })) as { snapshot?: string };
    assert.ok(Date.now() - t0 < 10_000, `took ${Date.now() - t0} ms`);
    assert.equal(opened, 1);
    assert.match(r.snapshot ?? "", /Home/);
  } finally {
    ext.service.close();
  }
});

test("D80: pane_open with no add-on at all returns at once (also through a doubled wrap)", async () => {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null });
  let opened = 0;
  const base = { open: async () => (opened++, { pane: { pane_id: "p-1" } }), list: () => [] };
  try {
    const t0 = Date.now();
    await ext.panes(ext.panes(base)).open({ agentId: "a", url: "https://example.com/", real_browser: true });
    assert.ok(Date.now() - t0 < 10_000);
    assert.equal(opened, 1);
  } finally {
    ext.service.close();
  }
});

// ---- D83: an add-on that closes in the middle of a call ----
async function addonRig(over: Partial<Parameters<typeof createBrowserExt>[0]> = {}) {
  const ext = createBrowserExt({ nodeId: () => "minion", core: quietCore, publisher: okPublisher, desktop: () => null, requestTimeoutMs: 3000, ...over });
  const addon = await pairedAddon(ext);
  return { ...addon, paneId: await attachTab(ext, addon.ws) };
}

test("D83: an add-on that closes in the middle of an act: the act ends at once with a plain error, never a raw socket message", async () => {
  const r = await addonRig();
  try {
    r.ws.onmessage = (e) => {
      if (JSON.parse(String(e.data)).type === "act") r.ws.close();
    };
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { message: string } }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2500, `ended in ${Date.now() - t0} ms, well inside the 3 s timeout`);
    assert.equal(out.ok, false);
    assert.ok(out.error && !/EPIPE|ECONNRESET/.test(out.error.message), out.error?.message);
    assert.match(out.error!.message, /browser|tab|detached/i);
  } finally {
    await r.close();
  }
});

test("D83: an add-on that never answers: the act ends with a plain timeout inside the request timeout", async () => {
  const r = await addonRig({ requestTimeoutMs: 400 });
  try {
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { code: string; message: string } }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2000);
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "timeout");
  } finally {
    await r.close();
  }
});

test("D83: a core that never answers the act's ledger row does not hold the act: it still returns, inside the ledger timeout", async () => {
  const r = await addonRig({ core: { call: () => new Promise(() => {}) } as never, ledgerTimeoutMs: 300 });
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "clicked" }));
      // the read after the click (K27)
      if (m.type === "snapshot") r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] button Go", url: "https://example.com/", title: "Example" } }));
    };
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean }> };
    const t0 = Date.now();
    const out = await panes.act(r.paneId, "agent", { kind: "click", ref: "e1" });
    assert.ok(Date.now() - t0 < 2000, `took ${Date.now() - t0} ms`);
    assert.equal(out.ok, true);
  } finally {
    await r.close();
  }
});

// ---- D86: the link to the core logs once when it goes down and once when it is back ----
test("D86: 30 failed frames and nav/action items log one line (link down), and the first good one logs one line (link back)", async () => {
  const lines: string[] = [];
  let down = true;
  let calls = 0;
  const publisher = {
    publish: async () => {
      calls++;
      if (down) throw Object.assign(new Error("read EPIPE"), { code: "EPIPE" });
      return {};
    },
  };
  // D98: the service lets one picture of a tab through per 500 ms of its clock, and the link is down after 3 failures in a row
  let skew = 0;
  const r = await addonRig({ publisher: publisher as never, linkProbeMs: 50, now: () => Date.now() + skew, onError: (e: unknown) => { const m = e instanceof Error ? e.message : String(e); if (m.startsWith("browser extension:")) lines.push(m); } });
  try {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]).toString("base64");
    for (let i = 0; i < 30; i++) {
      skew += 600;
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    for (let i = 0; i < 100 && calls < 3; i++) await new Promise((x) => setTimeout(x, 10));
    await new Promise((x) => setTimeout(x, 100));
    const downLines = lines.filter((l) => /link/i.test(l));
    assert.equal(downLines.length, 1, lines.join(" | "));
    assert.ok(!lines.some((l) => /frame: read EPIPE/.test(l) && !/link to Kheira/.test(l)), "no line per frame (the one link line may name the part that failed)");
    assert.ok(!/EPIPE/.test(downLines[0]!) || /link/i.test(downLines[0]!));
    down = false;
    await new Promise((x) => setTimeout(x, 60)); // past the probe wait
    skew += 600;
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
    for (let i = 0; i < 100 && !lines.some((l) => /back/i.test(l)); i++) await new Promise((x) => setTimeout(x, 10));
    assert.equal(lines.filter((l) => /back/i.test(l)).length, 1, lines.join(" | "));
    skew += 600;
    r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: jpeg, w: 100, h: 100 }));
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(lines.filter((l) => /back/i.test(l)).length, 1, "back is said once");
    assert.equal(lines.length, 2, lines.join(" | "));
  } finally {
    await r.close();
  }
});

// ---- D88: panes.close detaches an attached add-on tab via releasePane and forwards non-ext panes to base ----
test("D88: panes.close releases an attached browser_ext tab (sends detach_tab and drops it) and forwards non-ext ids to base.close", async () => {
  const r = await addonRig();
  try {
    const sent: Array<{ type?: string; tab_id?: unknown }> = [];
    r.ws.onmessage = (e) => {
      sent.push(JSON.parse(String(e.data)));
    };
    const baseClosed: Array<{ paneId: string; reason?: string }> = [];
    const base = {
      list: () => [],
      close: async (paneId: string, reason?: string) => {
        baseClosed.push({ paneId, reason });
      },
    };
    const panes = r.ext.panes(base) as {
      list(): unknown[];
      close(paneId: string, reason?: string): Promise<void>;
    };
    assert.equal(panes.list().length, 1);

    await panes.close(r.paneId, "owner_close");
    assert.equal(panes.list().length, 0, "attached tab is dropped from panes.list()");
    assert.equal(r.ext.service.list().length, 0, "attached tab is dropped from BrowserExtService");
    assert.equal(baseClosed.length, 0, "base.close is not called for ext id");
    for (let i = 0; i < 50 && !sent.some((m) => m.type === "detach_tab"); i++) {
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(sent.some((m) => m.type === "detach_tab" && m.tab_id === 7), `expected detach_tab for tab 7, got ${JSON.stringify(sent)}`);

    await panes.close("p-cdp-1", "owner_close");
    assert.deepEqual(baseClosed, [{ paneId: "p-cdp-1", reason: "owner_close" }]);
  } finally {
    await r.close();
  }
});

// ---- V13C: Kheira closes a tab it opened itself, never one the owner attached ----
test("V13C: panes.close closes a tab Kheira opened itself, leaves an owner-attached tab open, and handles unknown/already-closed tabs", async () => {
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: quietCore, publisher: okPublisher, desktop: () => null, requestTimeoutMs: 3000 });
  const { base, stop } = await serve(ext);
  const sessionToken = await pairToken(base);

  let nextTabId = 100;
  const tabs = new Map<number, { id: number; title: string; url: string; status: string }>([
    [7, { id: 7, title: GEV_TAB.title, url: GEV_TAB.url, status: "complete" }],
  ]);
  const dbgAttached = new Set<number>();
  const created: number[] = [];
  const detached: number[] = [];
  const removed: number[] = [];
  const onRemovedListeners: Array<(tabId: number) => void> = [];
  let removeShouldReject = false;

  const fireRemoved = (tabId: number): void => {
    tabs.delete(tabId);
    dbgAttached.delete(tabId);
    for (const fn of onRemovedListeners) fn(tabId);
  };

  const chrome = {
    debugger: {
      async attach(target: { tabId: number }) {
        if (!tabs.has(target.tabId)) throw new Error(`No tab with id: ${target.tabId}`);
        dbgAttached.add(target.tabId);
      },
      async detach(target: { tabId: number }) {
        dbgAttached.delete(target.tabId);
        detached.push(target.tabId);
      },
      async sendCommand(target: { tabId: number }, method: string) {
        if (!dbgAttached.has(target.tabId)) throw new Error("Debugger is not attached to the tab");
        if (method === "Accessibility.getFullAXTree") return { nodes: [] };
        if (method === "Runtime.evaluate") {
          const t = tabs.get(target.tabId);
          return {
            result: {
              value: {
                url: t?.url ?? "https://example.com/",
                title: t?.title ?? "Example",
                text: "",
                viewport: { w: 800, h: 600 },
                headings: [],
              },
            },
          };
        }
        return {};
      },
      onDetach: { addListener() {} },
      onEvent: { addListener() {} },
    },
    tabs: {
      async get(tabId: number) {
        const t = tabs.get(tabId);
        if (!t) throw new Error(`No tab with id: ${tabId}`);
        return { ...t };
      },
      async create(props: { url: string; active?: boolean }) {
        const id = ++nextTabId;
        const row = { id, title: "Example", url: props.url, status: "complete" };
        tabs.set(id, row);
        created.push(id);
        return { ...row };
      },
      async remove(tabId: number) {
        if (removeShouldReject || !tabs.has(tabId)) {
          throw new Error(`No tab with id: ${tabId}`);
        }
        removed.push(tabId);
        fireRemoved(tabId);
      },
      onRemoved: {
        addListener(fn: (tabId: number) => void) {
          onRemovedListeners.push(fn);
        },
      },
      onUpdated: { addListener() {} },
    },
  };

  let client!: BrowserSessionClient;
  const driver = new DebuggerTabDriver({
    chrome: chrome as never,
    recompress: async (b) => b,
    onFrame: (frame) => client.send({ type: "frame", ...frame }),
    onTabAttached: (tab) => client.send({ type: "tab_attached", tab }),
    onTabUpdated: (tab) => client.send({ type: "tab_attached", tab }),
    onTabDetached: (tabId) => client.send({ type: "tab_detached", tab_id: tabId }),
  });

  client = new BrowserSessionClient({
    nodeOrigin: base,
    sessionToken,
    extVersion: "0.1.0",
    getAttachedTabs: () => driver.getAttachedTabs(),
    onSnapshot: (req) => driver.snapshot(req.tab_id, req.budget),
    onAct: (req) => driver.act(req.tab_id, req.action),
    onOpenTab: (req) => openRealTab(chrome as never, driver, req.url),
    onDetachTab: (req) => driver.releaseTab(req.tab_id, "node_released"),
  });

  try {
    client.connect();
    assert.equal(await until(() => ext.service.status().connected && ext.service.status().ext_version === "0.1.0", 2000), true);

    const panes = ext.panes(null) as {
      open(p: { url: string }): Promise<{ pane: { pane_id: string } }>;
      list(): Array<{ pane_id: string }>;
      close(paneId: string, reason?: string): Promise<void>;
    };

    // 1. Tab opened by Kheira -> panes.close detaches and calls chrome.tabs.remove
    const opened = await panes.open({ url: "https://example.com/" });
    const openedTabId = created[created.length - 1]!;
    assert.equal(driver.isAttached(openedTabId), true);
    assert.equal(panes.list().some((p) => p.pane_id === opened.pane.pane_id), true);

    await panes.close(opened.pane.pane_id, "owner_close");
    assert.equal(panes.list().some((p) => p.pane_id === opened.pane.pane_id), false, "opened pane is dropped from panes.list()");
    await until(() => removed.includes(openedTabId) && detached.includes(openedTabId), 500);
    assert.ok(detached.includes(openedTabId), `expected debugger.detach for tab ${openedTabId}`);
    assert.ok(removed.includes(openedTabId), `expected chrome.tabs.remove for tab ${openedTabId}, got ${JSON.stringify(removed)}`);

    // 2. Owner-attached tab 7 -> panes.close detaches only, never closes the tab
    await driver.attachTab(7);
    assert.equal(await until(() => panes.list().length === 1, 2000), true);
    const ownerPane = panes.list()[0]!;
    await panes.close(ownerPane.pane_id, "owner_close");
    assert.equal(panes.list().length, 0, "owner-attached pane is dropped from panes.list()");
    assert.equal(await until(() => detached.includes(7) && !driver.isAttached(7), 2000), true);
    await new Promise((x) => setTimeout(x, 30));
    assert.ok(detached.includes(7), "expected chrome.debugger.detach for tab 7");
    assert.equal(removed.includes(7), false, "chrome.tabs.remove must NOT be called for owner-attached tab 7");

    // 3. Unknown pane and already-closed tab -> no throw
    await panes.close("x-999-000000", "owner_close");

    const opened2 = await panes.open({ url: "https://example.com/reject-remove" });
    const tab2 = created[created.length - 1]!;
    removeShouldReject = true;
    await panes.close(opened2.pane.pane_id, "owner_close");
    assert.equal(await until(() => detached.includes(tab2) && !driver.isAttached(tab2), 2000), true);
    assert.equal(panes.list().some((p) => p.pane_id === opened2.pane.pane_id), false);

    removeShouldReject = false;
    const opened3 = await panes.open({ url: "https://example.com/already-removed" });
    const tab3 = created[created.length - 1]!;
    fireRemoved(tab3);
    assert.equal(await until(() => !driver.isAttached(tab3), 2000), true);
    await panes.close(opened3.pane.pane_id, "owner_close");
    assert.equal(panes.list().some((p) => p.pane_id === opened3.pane.pane_id), false);
  } finally {
    await driver.detachAll("test_done").catch(() => {});
    client.disconnect();
    ext.service.close();
    await stop();
  }
});

// ---- D98 (Kheira v1.0.4): one lost picture is not a link drop (3 in a row are); a picture over the core's cap, or ----
// one the core answered with a 4xx, never counts.
interface Core {
  calls: Array<{ kind: string; w?: number; bytes: number }>;
  /** return an error to fail this publish (call number n, 1-based), nothing to accept it */
  fail: (n: number, kind: string, bytes: number) => Error | undefined;
}

async function linkRig(core: Partial<Core>, opts: { linkProbeMs?: number } = {}) {
  const lines: string[] = [];
  const calls: Core["calls"] = [];
  const tapped: number[] = [];
  let n = 0;
  const tap = (h: { kind: string; w?: number }): void => { if (h.kind === "live.frame") tapped.push(h.w ?? 0); };
  const publisher = {
    tap,
    publish: async (h: { kind: string; w?: number }, body: Uint8Array) => {
      tap(h); // the real SerialPublisher shows every message to its tap (the page's canvas) right before it goes to the core
      calls.push({ kind: h.kind, ...(h.w !== undefined ? { w: h.w } : {}), bytes: body.length });
      const e = core.fail?.(++n, h.kind, body.length);
      if (e) throw e;
      return { dropped: false };
    },
  };
  let skew = 0; // the service's clock: it lets one picture of a tab through per 500 ms, so the test moves its clock, not the wall clock
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
    onError: (e: unknown) => lines.push(e instanceof Error ? e.message : String(e)),
    ...opts,
  });
  const { ws, close } = await pairedAddon(ext);
  await attachTab(ext, ws, { browser: "Edge" });
  // one picture, then wait until it has been shown to the page (every picture ends at the tap, from the core's publish or locally)
  const frame = async (w: number, b64 = JPEG_B64): Promise<void> => {
    skew += 600;
    const before = tapped.length;
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: b64, w, h: 80 }));
    await until(() => tapped.length > before, 2000);
  };
  return {
    lines, calls, tapped, frame, until,
    downLines: () => lines.filter((l) => l.includes("is down")),
    backLines: () => lines.filter((l) => l.includes("is back")),
    close,
  };
}

const epipe = (): Error => Object.assign(new Error("read EPIPE"), { code: "EPIPE" });

test("D98: a steady tab streams a long run (30 simulated minutes of pictures) while the core drops single pictures: no link drop, every picture reaches the page", async () => {
  // 3000 pictures = 30 minutes at one picture per 600 ms; the core closes every 7th connection (a single lost picture, like effibit01's)
  const r = await linkRig({ fail: (n, kind) => (kind === "live.frame" && n % 7 === 0 ? epipe() : undefined) });
  try {
    const N = 3000;
    for (let i = 1; i <= N; i++) {
      await r.frame(i);
    }
    assert.ok(await r.until(() => r.calls.length >= N / 2, 15000), `core got ${r.calls.length}`);
    await new Promise((x) => setTimeout(x, 100));
    assert.deepEqual(r.downLines(), [], "no 'link is down' line");
    assert.deepEqual(r.backLines(), [], "no 'link is back' line");
    assert.ok(r.tapped.includes(N), "the page got the newest picture");
  } finally { await r.close(); }
});

test("D98: a picture over the core's 512 KiB cap never goes to the core (the core would answer early and close mid-body = EPIPE) and is no link drop; the page still gets it", async () => {
  const CAP = 512 * 1024;
  const big = Buffer.alloc(CAP + 4096, 7).toString("base64");
  const r = await linkRig({ fail: (_n, _k, bytes) => (bytes > CAP ? epipe() : undefined) });
  try {
    await r.frame(1); await r.frame(2, big); await r.frame(3);
    assert.ok(await r.until(() => r.tapped.includes(2) && r.tapped.includes(3), 3000), `page got ${r.tapped}`);
    await new Promise((x) => setTimeout(x, 150));
    assert.ok(r.calls.every((c) => c.bytes <= CAP), "nothing over the cap was sent to the core");
    assert.deepEqual(r.downLines(), []);
  } finally { await r.close(); }
});

test("D98: a core that ANSWERS with a 4xx is an answer, not a dead link", async () => {
  const r = await linkRig({ fail: () => Object.assign(new Error("live.publish failed (400): body read failed"), { code: "E_UNAVAILABLE" }) });
  try {
    for (let i = 1; i <= 12; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.calls.length >= 6, 3000));
    assert.deepEqual(r.downLines(), []);
  } finally { await r.close(); }
});

test("D98: a REAL drop (every publish fails) still says 'down' once, the page keeps its pictures, and 'back' once when the core answers again", async () => {
  let dead = true;
  const r = await linkRig({ fail: () => (dead ? epipe() : undefined) }, { linkProbeMs: 40 });
  try {
    for (let i = 1; i <= 30; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.downLines().length === 1, 3000), `lines: ${r.lines.join(" | ")}`);
    assert.match(r.downLines()[0]!, /the link to Kheira on this machine is down/);
    assert.ok(r.tapped.includes(30), "the page still gets the pictures while the link is down");
    dead = false;
    for (let i = 31; i <= 60; i++) { await r.frame(i); }
    assert.ok(await r.until(() => r.backLines().length === 1, 3000), `lines: ${r.lines.join(" | ")}`);
    await new Promise((x) => setTimeout(x, 100));
    assert.equal(r.downLines().length, 1);
    assert.equal(r.backLines().length, 1);
  } finally { await r.close(); }
});

// ---- R113j: a navigate the tab did not follow fails; the link down/back lines say Kheira, never Trellis ----
async function inboxRig(opts: {
  requestTimeoutMs?: number;
  linkProbeMs?: number;
  failPublish?: () => Error | undefined;
  onError?: (e: unknown) => void;
} = {}) {
  let skew = 0;
  const publisher = {
    tap: () => {},
    publish: async () => {
      const err = opts.failPublish?.();
      if (err) throw err;
      return { dropped: false };
    },
  };
  const ext = createBrowserExt({
    now: () => Date.now() + skew,
    nodeId: () => "ryzen",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher: publisher as never,
    desktop: () => null,
    requestTimeoutMs: opts.requestTimeoutMs ?? 250,
    ...(opts.linkProbeMs !== undefined ? { linkProbeMs: opts.linkProbeMs } : {}),
    ...(opts.onError ? { onError: opts.onError } : {}),
  });
  const { ws, close } = await pairedAddon(ext);
  const paneId = await attachTab(ext, ws, { tab: { title: "Inbox", url: "https://mail.example.com/inbox" } });
  return {
    ext,
    ws,
    paneId,
    advanceClock(ms: number) {
      skew += ms;
    },
    close,
  };
}

test("R113j A: ctl.act navigate fails when fake add-on acks without changing tab URL", async () => {
  const r = await inboxRig({ requestTimeoutMs: 250 });
  try {
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") {
        r.ws.send(
          JSON.stringify({
            type: "act_result",
            req_id: m.req_id,
            ok: true,
            result: { ok: true, kind: "navigate", url: "https://news.example/home" },
          }),
        );
      }
    };
    const ctl = r.ext.panes(null) as {
      act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; error?: { message: string } }>;
    };
    const res = await ctl.act(r.paneId, "agent", { kind: "navigate", url: "https://news.example/home" });
    assert.equal(res.ok, false);
    assert.match(res.error?.message ?? "", /did not open/i);
  } finally {
    await r.close();
  }
});

test("R113j B: link down/back messages say Kheira and never Trellis", async () => {
  const lines: string[] = [];
  let dead = true;
  const r = await inboxRig({
    linkProbeMs: 40,
    failPublish: () => (dead ? Object.assign(new Error("read EPIPE"), { code: "EPIPE" }) : undefined),
    onError: (e: unknown) => {
      lines.push(e instanceof Error ? e.message : String(e));
    },
  });
  try {
    for (let i = 0; i < 6; i++) {
      r.advanceClock(600);
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100 + i, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(await until(() => lines.some((l) => /is down/.test(l)), 3000), `expected link down message, got: ${lines.join(" | ")}`);
    dead = false;
    await new Promise((x) => setTimeout(x, 60));
    for (let i = 0; i < 6; i++) {
      r.advanceClock(600);
      r.ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 200 + i, h: 100 }));
      await new Promise((x) => setTimeout(x, 10));
    }
    assert.ok(await until(() => lines.some((l) => /is back/.test(l)), 3000), `expected link back message, got: ${lines.join(" | ")}`);

    const downLine = lines.find((l) => /is down/.test(l))!;
    const backLine = lines.find((l) => /is back/.test(l))!;
    assert.match(downLine, /link to Kheira on this machine is down/);
    assert.match(backLine, /link to Kheira on this machine is back/);
    for (const l of lines) {
      assert.doesNotMatch(l, /Trellis/);
    }
  } finally {
    await r.close();
  }
});

// ---- D105 (Kheira v1.0.6): after a node restart an attached add-on tab gets live pictures again within 5 s ----
// Real minion page server started twice on one state folder; the add-on sends no new frame, only the one-off "shot" works.
/** One run of the node on `dir` (its state folder keeps the add-on's pairing, so a second run is a restart). */
async function startNode(dir: string, ctl: { publishes: number }, liveQuietMs = 300) {
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const port = {
    role: "minion",
    hello: async () => ({ role: "minion" }),
    call: async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {}),
    subscribe: () => () => {},
    ledgerAppend: async () => [],
    ledgerRead: async () => [],
  };
  const liveCore = {
    call: async () => ({}),
    subscribe: () => () => {},
    publish: async () => {
      ctl.publishes++;
      return { dropped: false };
    },
  };
  const publisher = new SerialPublisher(liveCore as never);
  const controller = new LivePaneController({ api: makeFakePaneCore().api, minion: "n-1" }, liveCore as never, publisher as never);
  const ext = createBrowserExt({
    nodeId: () => "n-1",
    core: { call: async () => [{ event_id: "e1" }] as never },
    publisher,
    stateDir: path.join(dir, "state"),
    desktop: () => null,
    liveQuietMs,
    liveCheckMs: 100,
  });
  const w = await wireMinionPages({
    port: port as never,
    runner: null,
    turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"),
    configDir,
    panes: ext.panes(controller) as never,
    browserExt: ext.http,
    onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  return {
    base,
    ext,
    async stop() {
      ext.service.close();
      await controller.closeAll("stop");
      await w.close();
    },
  };
}

/** The add-on: connects with `token`, says hello with the picture cap, lists tab 7, answers a picture request, sends NO frame by itself. */
async function connectAddon(base: string, token: string, shots: { n: number }): Promise<WebSocket> {
  const ws = addonSocket(base, token);
  await wsOpen(ws);
  ws.onmessage = (ev) => {
    const m = JSON.parse(String(ev.data)) as { type?: string; req_id?: string };
    if (m.type === "shot") {
      shots.n++;
      ws.send(JSON.stringify({ type: "shot_result", req_id: m.req_id, ok: true, result: { jpeg_b64: JPEG_B64, w: 100, h: 80 } }));
    }
  };
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge", caps: ["shot"] }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, ...GEV_TAB } }));
  return ws;
}

test("D105: after a node restart an attached add-on tab gets new frames within 5 s (page stream and core), without the owner doing anything", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d105-"));
  const ctl = { publishes: 0 };
  const shots = { n: 0 };
  let node = await startNode(dir, ctl);
  const aborts: AbortController[] = [];
  let ws: WebSocket | undefined;
  try {
    // first run: pair, attach, one frame arrives
    const token = await pairToken(node.base);
    ws = await connectAddon(node.base, token, shots);
    assert.ok(await until(() => node.ext.service.list().length === 1, 2000), "tab listed on the first run");
    ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 }));
    assert.ok(await until(() => ctl.publishes >= 1, 2000), "first frame reached the core");

    // the node restarts: the add-on's socket closes, the node starts again on the same state folder, the add-on comes back
    ws.close();
    await node.stop();
    node = await startNode(dir, ctl);
    ws = await connectAddon(node.base, token, shots);
    assert.ok(await until(() => node.ext.service.list().length === 1, 2000), "tab listed again after the restart");
    const paneId = node.ext.service.list()[0]!.pane_id;

    // the page of the new node opens its stream and counts frames; the add-on sends nothing by itself
    const ac = new AbortController();
    aborts.push(ac);
    const res = await fetch(`${node.base}/canvas/n-1/${paneId}/stream?profile=full`, { signal: ac.signal });
    let got = "";
    void (async () => {
      const reader = res.body!.getReader();
      try {
        for (;;) {
          const n = await reader.read();
          if (n.done) break;
          got += Buffer.from(n.value).toString("latin1");
        }
      } catch {
        /* aborted */
      }
    })();
    const frames = (): number => (got.match(/live\.frame/g) ?? []).length;
    const before = ctl.publishes;
    assert.ok(await until(() => frames() >= 2, 5000), `page frames within 5 s: ${frames()}`);
    assert.ok(ctl.publishes - before >= 2, `core publishes within 5 s: ${ctl.publishes - before}`);
    assert.ok(shots.n >= 1, "the add-on was asked for a one-off picture (no redraw of the owner's tab)");
  } finally {
    for (const a of aborts) a.abort();
    ws?.close();
    await node.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D105: a tab whose screencast keeps sending is never asked for a one-off picture", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d105b-"));
  const ctl = { publishes: 0 };
  const shots = { n: 0 };
  // the service lets a tab's picture through every 500 ms, so "quiet" has to be longer than that
  const node = await startNode(dir, ctl, 1500);
  let ws: WebSocket | undefined;
  const pump = setInterval(() => ws?.readyState === 1 && ws.send(JSON.stringify({ type: "frame", tab_id: 7, jpeg_b64: JPEG_B64, w: 100, h: 80 })), 100);
  try {
    const token = await pairToken(node.base);
    ws = await connectAddon(node.base, token, shots);
    await new Promise((x) => setTimeout(x, 3000));
    assert.ok(ctl.publishes >= 2, `frames flow: ${ctl.publishes}`);
    assert.equal(shots.n, 0, "no one-off picture was asked while frames arrive");
  } finally {
    clearInterval(pump);
    ws?.close();
    await node.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- X6 (Edge gone): paired but not connected -> open, attachApp and explore.start fail plainly with E_UNAVAILABLE ----
// and edgeNotRunningText(...); never-paired still falls back with "not set up".
function makeDisconnectedExt(paired: boolean) {
  const ext = createBrowserExt({
    nodeId: () => "effibit01",
    core: { call: async () => [] as never },
    publisher: { publish: async () => ({}) } as never,
    desktop: () => null,
    openTabWaitMs: 40,
    agentOpenWaitMs: 40,
    requestTimeoutMs: 40,
  });
  if (paired) {
    const { ticket } = ext.service.issueTicket();
    ext.service.pair(ticket);
  }
  return ext;
}

test("x6: edgeNotRunningText formats with and without app", () => {
  assert.equal(
    edgeNotRunningText("effibit01", "God's Eye View"),
    "Edge is not running on effibit01: open Edge and the God's Eye View tab, then ask again",
  );
  assert.equal(
    edgeNotRunningText("effibit01"),
    "Edge is not running on effibit01: open Edge and the app tab, then ask again",
  );
});

test("x6: paired add-on with no CDP base and no add-on connected -> panes.open rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  try {
    const panes = ext.panes<{ open(p: Record<string, unknown>): Promise<unknown> }>(null);
    await assert.rejects(
      panes.open({ agentId: "ag", url: "https://example.com/" }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the app tab, then ask again$/.test(e.message),
    );
  } finally {
    ext.service.close();
  }
});

test("x6: paired add-on with no add-on connected -> attachApp rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  try {
    await assert.rejects(
      ext.attachApp({ since: Date.now(), waitMs: 60 }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the app tab, then ask again$/.test(e.message),
    );
  } finally {
    ext.service.close();
  }
});

test("x6: never-paired add-on with a CDP base -> panes.open(real_browser: true) still falls back with not set up", async () => {
  const ext = makeDisconnectedExt(false);
  try {
    const base = {
      open: async (p: Record<string, unknown>) => ({
        pane: { pane_id: "p-1", app: "example.com", url: String(p["url"]) },
        snapshot: "ok",
      }),
      list: () => [],
    };
    const panes = ext.panes(base);
    const res = (await panes.open({ agentId: "ag", url: "https://example.com/", real_browser: true })) as { snapshot?: string };
    assert.match(res.snapshot ?? "", /^The Kheira browser add-on is not set up on /);
  } finally {
    ext.service.close();
  }
});

test("x6: createLearnWiring + nodeExploreSession().start with paired browserExt and no add-on connected -> rejects with E_UNAVAILABLE Edge-not-running text", async () => {
  const ext = makeDisconnectedExt(true);
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "x6-edgegone-"));
  const ctl: LearnPaneController = {
    list: () => [],
    get: () => undefined,
  };
  const approvals = createRunApprovals();
  approvals.setMissionMode("m1", "advisor");
  const wiring = createLearnWiring({
    controller: ctl,
    browserExt: ext.service,
    stateDir,
    approvals,
    mode: () => "advisor",
    append: async () => {},
    settleMs: 0,
  })!;
  try {
    assert.ok(wiring);
    const explore = nodeExploreSession();
    assert.ok(explore);
    await assert.rejects(
      explore.start({ pane_id: "x-1-1", agent: "ag" }),
      (e: Error & { code?: string }) =>
        e.code === "E_UNAVAILABLE" &&
        /^Edge is not running on .+: open Edge and the .+ tab, then ask again$/.test(e.message),
    );
  } finally {
    wiring.close();
    ext.service.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  }
});

test("wrapPanes applyLease routes ext- panes to BrowserExtService and forwards others", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ext-wrap-lease-"));
  const ext = createBrowserExt({ stateDir: dir, publisher: { publish: async () => {} } as never });
  let baseCalled = 0;
  try {
    const { session_token: token } = ext.service.pair(ext.service.issueTicket().ticket);
    let onMsg: ((text: string) => void) | undefined;
    ext.service.connect(
      token,
      {
        send() {},
        close() {},
        onMessage(cb) { onMsg = cb; },
        onClose() {},
      },
    );
    onMsg?.(JSON.stringify({ type: "hello", ext_version: "1.0.0", browser: "Edge" }));
    onMsg?.(JSON.stringify({ type: "tab_attached", tab: { tab_id: 3, url: "https://app.example/", title: "App" } }));
    const paneId = ext.service.list()[0]!.pane_id;

    const wrapped = ext.panes({
      applyLease: async () => {
        baseCalled++;
        return { ok: false, error: "E_NOT_FOUND" };
      },
    } as { applyLease: (req: unknown) => Promise<unknown> });

    const r = (await wrapped.applyLease({ pane_id: paneId, op: "take_over", login: "cheng", role: "owner" })) as { ok: boolean; state?: string };
    assert.equal(r.ok, true);
    assert.equal(r.state, "human");
    assert.equal(baseCalled, 0);

    await wrapped.applyLease({ pane_id: "p-other", op: "take_over", login: "cheng", role: "owner" });
    assert.equal(baseCalled, 1);
  } finally {
    ext.service.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- K27: an add-on pane_act says what changed on the page, like every other pane (the add-on answers an act without a snapshot) ----
const COLLAPSED = '[e222] button "Search" (collapsed)';
const EXPANDED = '[e222] button "Search" (expanded)';

/** An add-on whose act answers the real debugger_driver shape ({ok, kind, ref, point}, no snapshot) and whose page toggles on a click. */
async function changeRig(o: { clicksChange?: boolean } = {}) {
  const r = await addonRig({ approve: async () => ({ approved: true }) });
  const fake = { expanded: false, reads: 0, acts: 0, failRead: false, failAct: false };
  r.ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "act") {
      fake.acts++;
      if (fake.failAct) return void r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: false, error: { code: "E_INTERNAL", message: "no element e222" } }));
      if (o.clicksChange !== false && m.action?.kind === "click") fake.expanded = true;
      r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: { ok: true, kind: m.action?.kind, ref: "e222", point: { x: 10, y: 20 } } }));
    } else if (m.type === "snapshot") {
      fake.reads++;
      if (fake.failRead) return void r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: false, error: { code: "E_INTERNAL", message: "page gone" } }));
      r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: `Page: Shop\n${fake.expanded ? EXPANDED : COLLAPSED}`, url: "https://shop.example/", title: "Shop" } }));
    }
  };
  const panes = r.ext.panes(null) as never;
  const reg = new Registry();
  for (const t of paneTools(() => panes, { settleMs: [0, 0, 0] })) reg.register(t);
  const ws = tempDir();
  const ctx = makeCtx(ws, { pageViews: new PageViews() });
  let n = 0;
  return {
    ...r,
    fake,
    host: panes as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean; snapshot?: { text: string; url?: string; title?: string }; error?: { code: string } }> },
    async tool(name: string, args: Record<string, unknown>): Promise<string> {
      const res = await reg.runTool(name, { pane_id: r.paneId, ...args }, { ...ctx, toolCallId: `tc-${++n}` });
      return toolText(res);
    },
    async close() {
      rmrf(ws);
      await r.close();
    },
  };
}

test("K27: an add-on click result carries the page change line, as a non-add-on pane result does", async () => {
  const r = await changeRig();
  try {
    await r.tool("pane_snapshot", {}); // the agent has looked at the page once
    const out = await r.tool("pane_act", { kind: "click", ref: "e222" });
    assert.match(out, /^step 1 click: click e222 \(result ok\)$/m);
    assert.ok(out.includes(`~ ${EXPANDED} (was: ${COLLAPSED})`), out);
    assert.ok(!/nothing happened/.test(out), out);
  } finally {
    await r.close();
  }
});

test("K27: the host act of an add-on tab returns the page as a fenced snapshot with its address", async () => {
  const r = await changeRig();
  try {
    const res = await r.host.act(r.paneId, "agent", { kind: "click", ref: "e222" });
    assert.equal(res.ok, true);
    assert.ok(res.snapshot, "the act result has the page after it");
    assert.match(res.snapshot!.text, /^<untrusted source="pane">/);
    assert.ok(res.snapshot!.text.includes(EXPANDED));
    assert.equal(res.snapshot!.url, "https://shop.example/");
    assert.equal(res.snapshot!.title, "Shop");
    assert.equal(r.fake.reads, 1);
  } finally {
    await r.close();
  }
});

test("K27: an add-on click that changes nothing says nothing happened", async () => {
  const r = await changeRig({ clicksChange: false });
  try {
    await r.tool("pane_snapshot", {});
    const out = await r.tool("pane_act", { kind: "click", ref: "e222" });
    assert.match(out, /^step 1 click: click e222 \(result ok\)$/m);
    assert.match(out, /nothing happened: the page of \S+ looks the same as before this click/);
  } finally {
    await r.close();
  }
});

test("K27: type, key, scroll, select and navigate each get one read; wait and screenshot get none", async () => {
  const r = await changeRig({ clicksChange: false });
  try {
    // navigate first: the tab is still on its attached address, so the service sees the asked site reached
    for (const q of [{ kind: "navigate", url: `${GEV_TAB.url}next` }, { kind: "type", ref: "e1", text: "Japan" }, { kind: "key", key: "Enter" }, { kind: "scroll", direction: "down" }, { kind: "select", ref: "e2", value: "a" }]) {
      const before = r.fake.reads;
      const res = await r.host.act(r.paneId, "agent", q);
      assert.ok(res.snapshot, `${q.kind} has a snapshot (${JSON.stringify(res)})`);
      assert.equal(r.fake.reads - before, 1, `${q.kind}: one read`);
    }
    const before = r.fake.reads;
    for (const q of [{ kind: "wait", ms: 1 }, { kind: "screenshot" }]) {
      const res = await r.host.act(r.paneId, "agent", q);
      assert.equal(res.snapshot, undefined, `${q.kind} has no snapshot`);
    }
    assert.equal(r.fake.reads, before, "wait and screenshot make no read");
  } finally {
    await r.close();
  }
});

test("K27: a batch is read once, at its end", async () => {
  const r = await changeRig();
  try {
    const res = await r.host.act(r.paneId, "agent", { kind: "batch", actions: [{ kind: "click", ref: "e222" }, { kind: "key", key: "Enter" }] });
    assert.equal(res.ok, true);
    assert.equal(r.fake.acts, 2);
    assert.equal(r.fake.reads, 1, "one read for the whole batch");
    assert.ok(res.snapshot!.text.includes(EXPANDED));
  } finally {
    await r.close();
  }
});

test("K27: a read that fails leaves the ok act as it was", async () => {
  const r = await changeRig();
  try {
    r.fake.failRead = true;
    const res = await r.host.act(r.paneId, "agent", { kind: "click", ref: "e222" });
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, undefined);
    assert.equal(r.fake.reads, 1, "it did try to read");
  } finally {
    await r.close();
  }
});

test("K27: a failed act on a tab that is still attached shows the page as it is", async () => {
  const r = await changeRig();
  try {
    r.fake.failAct = true;
    const res = await r.host.act(r.paneId, "agent", { kind: "click", ref: "e222" });
    assert.equal(res.ok, false);
    assert.equal(res.error?.code, "E_INTERNAL");
    assert.ok(res.snapshot?.text.includes(COLLAPSED), "the page is shown");
  } finally {
    await r.close();
  }
});

test("K27: a refused placeholder address makes no read", async () => {
  const r = await changeRig();
  try {
    const res = await r.host.act(r.paneId, "agent", { kind: "navigate", url: "https://placeholder.invalid/" });
    assert.equal(res.ok, false);
    assert.equal(res.snapshot, undefined);
    assert.equal(r.fake.reads, 0);
  } finally {
    await r.close();
  }
});

test("K27: learned-skill runs and recording call service.act and get no extra read", async () => {
  const r = await changeRig();
  try {
    const res = await r.ext.service.act(r.paneId, "agent", { kind: "click", ref: "e222" });
    assert.equal(res.ok, true);
    assert.equal(res.snapshot, undefined);
    assert.equal(r.fake.reads, 0);
  } finally {
    await r.close();
  }
});

// K31 (c): an add-on act is an action of the owner's chat turn (it reported nothing before, so every add-on turn ended with "no action was run")
const NO_ACTION = /no action was run on the screen/i;
const typedFake = (r: Awaited<ReturnType<typeof addonRig>>): void => {
  r.ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "act") r.ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: { ok: true, kind: m.action?.kind, ref: m.action?.ref } }));
    if (m.type === "snapshot") r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: '[e344] textbox "Where"', url: "https://example.com/", title: "Example" } }));
  };
};
const evidenceOf = (turn: { reports: Array<{ ok: boolean; summary: string }> }): string =>
  evidenceNote('type e344 "Japan" in the search box', "I typed Japan in the search box.", turn.reports.map((x) => ({ ok: x.ok, kind: /^\W*(snapshot|read)\b/i.test(x.summary) ? "snapshot" : "act" })));

test("K31 (c): an add-on act that worked, in an owner turn, is reported to that turn: the turn's reply gets no 'no action' note", async () => {
  const ownerTurns = new OwnerTurns();
  const r = await addonRig({ ownerTurns });
  try {
    typedFake(r);
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean }> };
    const turn = ownerTurns.begin("missioner");
    const out = await panes.act(r.paneId, "missioner", { kind: "type", ref: "e344", text: "Japan" });
    turn.end();
    assert.equal(out.ok, true);
    assert.equal(turn.reports.length, 1);
    assert.deepEqual({ ...turn.reports[0]!, summary: undefined }, { pane_id: r.paneId, step: turn.reports[0]!.step, kind: "type", ok: true, summary: undefined });
    assert.match(turn.reports[0]!.summary, /e344/);
    assert.doesNotMatch(evidenceOf(turn), NO_ACTION);
  } finally {
    await r.close();
  }
});

test("K31 (c): a batch reports one step per step; a failed step is reported with its error", async () => {
  const ownerTurns = new OwnerTurns();
  const r = await addonRig({ ownerTurns });
  try {
    let n = 0;
    r.ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      if (m.type === "act") r.ws.send(JSON.stringify(++n === 2 ? { type: "act_result", req_id: m.req_id, ok: false, error: { code: "E_INTERNAL", message: "no element e9" } } : { type: "act_result", req_id: m.req_id, ok: true, result: { ok: true } }));
      if (m.type === "snapshot") r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "[e1] button Go", url: "https://example.com/", title: "Example" } }));
    };
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean }> };
    const turn = ownerTurns.begin("missioner");
    await panes.act(r.paneId, "missioner", { kind: "batch", actions: [{ kind: "click", ref: "e1" }, { kind: "click", ref: "e9" }] });
    turn.end();
    assert.deepEqual(turn.reports.map((x) => [x.kind, x.ok]), [["click", true], ["click", false]]);
    assert.equal(turn.reports[1]!.error?.code, "E_INTERNAL");
  } finally {
    await r.close();
  }
});

test("K31 (c): a turn with no act still gets the 'no action' note, and an act outside any owner turn reports nowhere", async () => {
  const ownerTurns = new OwnerTurns();
  const r = await addonRig({ ownerTurns });
  try {
    typedFake(r);
    const quiet = ownerTurns.begin("missioner");
    quiet.end();
    assert.match(evidenceOf(quiet), NO_ACTION);
    const panes = r.ext.panes(null) as { act(p: string, a: string, q: Record<string, unknown>): Promise<{ ok: boolean }> };
    const after = ownerTurns.begin("someone-else");
    await panes.act(r.paneId, "missioner", { kind: "click", ref: "e1" });
    after.end();
    assert.deepEqual(after.reports, []);
  } finally {
    await r.close();
  }
});

test("V13B: add-on reconnecting, comes back after 5 s -> pane_open succeeds", async () => {
  let clock = 1_000_000;
  const stateDir = tempDir("v13b-back-");
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: quietCore,
    publisher: okPublisher,
    stateDir,
    now: () => clock,
    openTabWaitMs: 500,
    agentOpenWaitMs: 30,
    isReconnecting: () => clock - 1_000_000 < 60_000,
    desktop: () => ({ launch: async () => ({ pid: 1 }) }),
  });
  const srv = await serve(ext);
  try {
    const token = await pairToken(srv.base);
    const panes = ext.panes(null) as { open(p: Record<string, unknown>): Promise<{ pane: { pane_id: string } }> };
    const opening = panes.open({ url: "https://example.com/" });
    await new Promise((r) => setTimeout(r, 60));
    clock += 5_000;
    const ws = addonSocket(srv.base, token);
    await wsOpen(ws);
    ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as { type: string; req_id?: string };
      if (m.type === "open_tab") {
        ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab: { tab_id: 9, title: "Example", url: "https://example.com/" } }));
      }
      if (m.type === "snapshot") {
        ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "ok", url: "https://example.com/", title: "Example" } }));
      }
    };
    ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Edge 140", caps: ["shot", "open_tab"] }));
    const res = await opening;
    assert.match(res.pane.pane_id, /^x-9-/);
    ws.close();
  } finally {
    ext.service.close();
    await srv.stop();
    rmrf(stateDir);
  }
});

test("V13B: add-on reconnecting, stays away 50 s -> reconnecting sentence, never Edge is not running", async () => {
  let clock = 1_000_000;
  const stateDir = tempDir("v13b-away-");
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: quietCore,
    publisher: okPublisher,
    stateDir,
    now: () => clock,
    openTabWaitMs: 40,
    isReconnecting: () => clock - 1_000_000 < 60_000,
    desktop: () => ({}),
  });
  const srv = await serve(ext);
  try {
    await pairToken(srv.base);
    const panes = ext.panes(null) as { open(p: Record<string, unknown>): Promise<unknown> };
    clock += 50_000;
    await assert.rejects(
      () => panes.open({ url: "https://example.com/" }),
      (err: Error) => {
        assert.equal(err.message, "The Kheira add-on is reconnecting (it was just updated). Try again in a minute.");
        assert.doesNotMatch(err.message, /Edge is not running/);
        return true;
      },
    );
  } finally {
    ext.service.close();
    await srv.stop();
    rmrf(stateDir);
  }
});

test("V13B: no add-on for 70 s -> Edge is not running", async () => {
  let clock = 1_000_000;
  const stateDir = tempDir("v13b-70s-");
  const ext = createBrowserExt({
    nodeId: () => "ryzen",
    core: quietCore,
    publisher: okPublisher,
    stateDir,
    now: () => clock,
    openTabWaitMs: 40,
    isReconnecting: () => clock - 1_000_000 < 60_000,
    desktop: () => ({}),
  });
  const srv = await serve(ext);
  try {
    const token = await pairToken(srv.base);
    const ws = addonSocket(srv.base, token);
    await wsOpen(ws);
    await attachTab(ext, ws);
    ws.close();
    await until(() => !ext.service.status().connected, 2000);
    const panes = ext.panes(null) as { list(): unknown[]; open(p: Record<string, unknown>): Promise<unknown> };
    panes.list();
    clock += 70_000;
    await assert.rejects(() => panes.open({ url: "https://example.com/" }), /Edge is not running/);
  } finally {
    ext.service.close();
    await srv.stop();
    rmrf(stateDir);
  }
});

test("V13B: add-on present -> unchanged", async () => {
  const r = await rig();
  try {
    await attachTab(r.ext, r.ws, { caps: ["shot", "open_tab"] });
    r.ws.onmessage = (ev) => {
      const m = JSON.parse(String(ev.data)) as { type: string; req_id?: string };
      if (m.type === "open_tab") {
        r.ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab: { tab_id: 11, title: "Example", url: "https://example.com/" } }));
      }
      if (m.type === "snapshot") {
        r.ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: "ok", url: "https://example.com/", title: "Example" } }));
      }
    };
    const panes = r.ext.panes(null) as { open(p: Record<string, unknown>): Promise<{ pane: { pane_id: string } }> };
    const res = await panes.open({ url: "https://example.com/" });
    assert.match(res.pane.pane_id, /^x-11-/);
  } finally {
    await r.close();
  }
});

// ---- sf2: a Delete, Buy, Send, Save or Upload on an add-on tab asks the owner on the same wire as the terminal and the pane ----
test("sf2: the add-on approval notice carries the tab's pane id, and a decision made on this node ends the wait", async () => {
  const notices: Array<[string, Record<string, unknown>]> = [];
  const escalated: Array<Record<string, unknown>> = [];
  let decide!: (d: "approve" | "deny") => void;
  const watched: string[] = [];
  const approve = extOwnerApprove({
    call: async <R>(m: string, p: Record<string, unknown>): Promise<R> => {
      if (m === "escalate") {
        escalated.push(p);
        return { escalation_id: "esc-1", request_id: "req-1", state: "pending" } as R;
      }
      if (m === "escalation.status") return (await new Promise((r) => setTimeout(r, 30)), { state: "pending" }) as R;
      return {} as R;
    },
    agentControl: {
      onApprovalNotice: (agentId: string, n: unknown) => void notices.push([agentId, n as Record<string, unknown>]),
      localDecisions: { watch: (id: string) => (watched.push(id), { done: new Promise<"approve" | "deny">((r) => (decide = r)), stop() {} }) } as never,
    },
  });
  const p = approve({ pane_id: "x-7-abc", agent_id: "supervisor", kind: "click", label: 'button "Delete"', class: "delete", origin: "https://mail.example", summary: 'Click button "Delete" on mail.example' });
  setTimeout(() => decide("approve"), 20);
  assert.deepEqual(await p, { approved: true });
  assert.deepEqual(watched, ["req-1"]);
  const args = escalated[0]!.args as Record<string, unknown>;
  assert.equal(args.pane_id, "x-7-abc");
  assert.equal(args.class, "delete");
  assert.equal(args.origin, "https://mail.example");
  assert.deepEqual(notices.map(([a, n]) => [a, n.state, n.pane_id, n.kind]), [
    ["supervisor", "pending", "x-7-abc", "click"],
    ["supervisor", "approved", "x-7-abc", "click"],
  ]);
  const denyP = extOwnerApprove({
    call: async <R>(m: string): Promise<R> => (m === "escalate" ? { escalation_id: "esc-2", request_id: "req-2", state: "pending" } : (await new Promise((r) => setTimeout(r, 30)), { state: "pending" })) as R,
    agentControl: { onApprovalNotice: () => {}, localDecisions: { watch: () => ({ done: Promise.resolve("deny" as const), stop() {} }) } as never },
  })({ pane_id: "x-7-abc", agent_id: "supervisor", kind: "click", label: 'button "Delete"', class: "delete", origin: "https://mail.example", summary: "s" });
  assert.equal((await denyP).approved, false);
});

test("sf2: createBrowserExt hands its approve to the add-on service: a deny keeps a Delete from the add-on", async () => {
  const asked: string[] = [];
  const ext = createBrowserExt({
    nodeId: () => "minion",
    core: quietCore,
    publisher: okPublisher,
    desktop: () => null,
    approve: async (req) => (asked.push(`${req.pane_id}:${req.class}`), { approved: false }),
  });
  try {
    const { session_token: token } = ext.service.pair(ext.service.issueTicket().ticket);
    const sent: Array<Record<string, unknown>> = [];
    let onMsg: ((t: string) => void) | undefined;
    ext.service.connect(token, {
      closed: false,
      send(t: string) {
        const m = JSON.parse(t) as Record<string, unknown>;
        sent.push(m);
        if (m.type === "snapshot") queueMicrotask(() => onMsg?.(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: '[e1] button "Delete"', url: "https://mail.example/", title: "Mail" } })));
        if (m.type === "act") queueMicrotask(() => onMsg?.(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: "done" })));
        return true;
      },
      close() {},
      onMessage(cb: (t: string) => void) {
        onMsg = cb;
      },
      onClose() {},
    } as never);
    onMsg?.(JSON.stringify({ type: "hello", ext_version: "1.0.0", browser: "Chrome" }));
    onMsg?.(JSON.stringify({ type: "tab_attached", tab: { tab_id: 5, url: "https://mail.example/", title: "Mail" } }));
    const paneId = ext.service.list()[0]!.pane_id;
    await ext.service.snapshot(paneId);
    const res = await ext.service.act(paneId, "supervisor", { kind: "click", ref: "e1" });
    assert.equal(res.ok, false);
    assert.equal(res.error?.code, "approval_denied");
    assert.deepEqual(asked, [`${paneId}:delete`]);
    assert.equal(sent.filter((m) => m.type === "act").length, 0);
  } finally {
    ext.service.close();
  }
});
