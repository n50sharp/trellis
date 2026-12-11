// D36 (v0.10.15): the overlord picture of a browser-extension tab must fit the fleet limit like a CDP pane's does.
// Real frames: JPEGs of a real page rendered in headless Chrome at 1280x800 (browser-ext/test/fixtures, q60 = the live
// screencast quality), a real http server and a real WebSocket as the extension; no network beyond loopback.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { createBrowserExt } from "./browser_ext.ts";
import { capturePane, SHOT_MAX_CHARS } from "./fleet_panes.ts";

const fx = (q: number): Buffer => readFileSync(new URL(`../../browser-ext/test/fixtures/page-1280x800-q${q}.jpg`, import.meta.url));
const b64len = (b: Uint8Array): number => Buffer.from(b).toString("base64").length;

async function rig(requestTimeoutMs = 2000) {
  const published: Array<{ kind: string; bytes: number }> = [];
  const publisher = { publish: async (h: { kind: string }, body: Uint8Array) => (published.push({ kind: h.kind, bytes: body.length }), {}) };
  const ext = createBrowserExt({ nodeId: () => "ryzen", core: { call: async () => [{ event_id: "e1" }] as never }, publisher: publisher as never, requestTimeoutMs });
  const server = http.createServer((req, res) => {
    void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } });
  });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((res, rej) => { ws.onopen = () => res(); ws.onerror = () => rej(new Error("ws failed")); });
  return {
    ext, ws, published,
    asked: [] as number[],
    async attach(caps: string[] = ["shot"]) {
      ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140", caps }));
      ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 7, title: "Web browser - Wikipedia", url: "https://en.wikipedia.org/wiki/Web_browser" } }));
      for (let i = 0; i < 100 && ext.service.list().length === 0; i++) await new Promise((x) => setTimeout(x, 10));
      return ext.service.list()[0]!.pane_id;
    },
    async close() { ws.close(); ext.service.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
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
import { nodeBrowserExt, setNodeBrowserExt, startRealBrowser } from "./browser_ext.ts";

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
  const server = http.createServer((req, res) => { void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const opened: string[] = [];
  let ws: WebSocket | undefined;
  const connect = (): void => {
    void (async () => {
      const t = await post("/mission/api/browser/ticket");
      const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
      ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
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
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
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
  const server = http.createServer((req, res) => { void r.ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!r.ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((x) => server.listen(0, "127.0.0.1", x));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (path: string, body?: unknown) => (await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const t = await post("/mission/api/browser/ticket");
  const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
  const ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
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
    server.closeAllConnections();
    await new Promise<void>((x) => server.close(() => x()));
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
  const server = http.createServer((req, res) => { void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const asked: string[] = [];
  let ws: WebSocket | undefined;
  const connect = (): void => {
    void (async () => {
      const t = await post("/mission/api/browser/ticket");
      const paired = await post("/mission/api/browser/pair", { ticket: t.ticket });
      ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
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
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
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
  const server = http.createServer((req, res) => { void ext.http.handle(req, res).then((done) => { if (!done) { res.writeHead(404); res.end(); } }); });
  server.on("upgrade", (req, socket, head) => { if (!ext.http.upgrade(req, socket, head)) socket.destroy(); });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = async (p: string, body?: unknown) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) })).json() as Promise<any>;
  const asked: Array<{ type: string; url: string }> = [];
  const detachAsked: number[] = [];
  let ws: WebSocket | undefined;
  return {
    ext, asked, detachAsked,
    async pair() { return (await post("/mission/api/browser/pair", { ticket: (await post("/mission/api/browser/ticket")).ticket })).session_token as string; },
    async connect(token: string) {
      ws = new WebSocket(`${base.replace("http", "ws")}/mission/api/browser/session`, [`trellis-ext.${token}`]);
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
    async close() { ws?.close(); ext.service.close(); server.closeAllConnections(); await new Promise<void>((r) => server.close(() => r())); },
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
