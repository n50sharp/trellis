// Minion page server tests (card T218): real sockets and files, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { DEFAULT_MINION_PAGES_PORT, MINION_STATIC_NAMES, loadMinionPagesConfig, startMinionPages, type MinionPagesHandle } from "./minion_pages.ts";
import { fileConsentStore, type AllowedApp } from "../../pane/src/desktop/consent.ts";
import { setNodeDesktopApps } from "./desktop_apps_http.ts";
import { BrowserExtService, createBrowserExtHttp } from "../../mission/src/browserext/index.ts";
import { createChatApprovals } from "../../mission/src/assist/index.ts";
import { MISSION_STATIC_DIR } from "../../mission/src/index.ts";
import { VOICE_SUBPROTOCOL } from "../../mission/src/voice/protocol.ts";
import { createVoiceServer } from "../../mission/src/voice/server.ts";

const dirs: string[] = [];
const open: MinionPagesHandle[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "minionpages-"));
  dirs.push(d);
  return d;
}
after(async () => {
  await Promise.all(open.map((h) => h.close()));
  dirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true }));
});

async function up(stateDir = tmp(), join: { state: "none" | "pending" | "joined" } = { state: "none" }) {
  const h = await startMinionPages({ stateDir, port: 0, join: async () => join, login: () => "sam" });
  open.push(h);
  const get = (p: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${h.port}${p}`, { redirect: "manual", ...init });
  return { h, get, join, stateDir };
}

test("binds 127.0.0.1 only, never a tailnet or LAN address", async () => {
  const { h } = await up();
  assert.equal(h.address.address, "127.0.0.1");
  assert.equal(h.host, "127.0.0.1");
  // every other IPv4 address of this machine refuses the port
  for (const list of Object.values(os.networkInterfaces())) {
    for (const ni of list ?? []) {
      if (ni.family !== "IPv4" || ni.address === "127.0.0.1") continue;
      const code = await new Promise<string>((resolve) => {
        const s = net.createConnection({ host: ni.address, port: h.port });
        s.once("connect", () => (s.destroy(), resolve("connected")));
        s.once("error", (e: NodeJS.ErrnoException) => resolve(e.code ?? "error"));
      });
      assert.equal(code, "ECONNREFUSED", `${ni.address} must not answer`);
    }
  }
});

test("the default port is 4480 and aux.toml [minion_pages] overrides it", () => {
  assert.equal(DEFAULT_MINION_PAGES_PORT, 4480);
  assert.deepEqual(loadMinionPagesConfig(undefined), { enabled: true, port: 4480 });
  const dir = tmp();
  assert.deepEqual(loadMinionPagesConfig(dir), { enabled: true, port: 4480 });
  fs.writeFileSync(path.join(dir, "aux.toml"), "[minion_pages]\nport = 4999\nenabled = false\n");
  assert.deepEqual(loadMinionPagesConfig(dir), { enabled: false, port: 4999 });
  fs.writeFileSync(path.join(dir, "aux.toml"), "[minion_pages]\nport = 99999\n");
  assert.equal(loadMinionPagesConfig(dir).port, 4480);
});

test("/mission/ forwards to the current step page", async () => {
  const { get, join } = await up();
  let r = await get("/mission/");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/mission/static/welcome.html");
  assert.equal((await get("/")).headers.get("location"), "/mission/static/welcome.html");

  await get("/mission/api/welcome", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name: "Sam", provider: "nous", model: "hermes-4-70b" }),
  });
  r = await get("/mission/");
  assert.equal(r.headers.get("location"), "/mission/static/join.html");
  // before setup_complete the Operation page forwards to the current step
  r = await get("/mission/static/operate.html");
  assert.equal(r.status, 302);
  assert.equal(r.headers.get("location"), "/mission/static/join.html");

  join.state = "joined";
  assert.equal((await get("/mission/api/flow/finish", { method: "POST" })).status, 200);
  assert.equal((await get("/mission/")).headers.get("location"), "/mission/static/operate.html");
  assert.equal((await get("/mission/static/operate.html")).status, 200);
  // settings pages stay reachable after setup
  assert.equal((await get("/mission/static/welcome.html")).status, 200);
  assert.equal((await get("/mission/static/join.html")).status, 200);
});

test("pages are served with the right types; operate.html is the minion view", async () => {
  const { get, join } = await up();
  await get("/mission/api/welcome", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Sam", provider: "nous", model: "hermes-4-70b" }) });
  join.state = "joined";
  await get("/mission/api/flow/finish", { method: "POST" });

  const types: Record<string, string> = {
    "/mission/static/welcome.html": "text/html; charset=utf-8",
    "/mission/static/join.html": "text/html; charset=utf-8",
    "/mission/static/join.mjs": "text/javascript; charset=utf-8",
    "/mission/static/join.css": "text/css; charset=utf-8",
    "/mission/static/operate.html": "text/html; charset=utf-8",
    "/mission/static/operate.mjs": "text/javascript; charset=utf-8",
    "/mission/static/assist-panel.css": "text/css; charset=utf-8",
    "/mission/static/assist-panel.mjs": "text/javascript; charset=utf-8",
    "/mission/static/voice.mjs": "text/javascript; charset=utf-8",
    "/mission/static/voice-player.mjs": "text/javascript; charset=utf-8",
    "/mission/static/voice-echo.mjs": "text/javascript; charset=utf-8",
    "/mission/static/voice.css": "text/css; charset=utf-8",
    "/mission/static/flow-nav.mjs": "text/javascript; charset=utf-8",
    "/mission/static/theme/ember.css": "text/css; charset=utf-8",
  };
  for (const [p, type] of Object.entries(types)) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("content-type"), type, p);
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
  }
  const op = await (await get("/mission/static/operate.html")).text();
  assert.match(op, /Agent Chat/);
  assert.doesNotMatch(op, /Mission Plan|new-mission-btn/);
  assert.match(op, /assist-panel\.css/);
  assert.match(op, /theme\/ember\.css/);
});

test("overlord pages and stray files are not served; no traversal", async () => {
  const { get } = await up();
  for (const p of ["/mission/static/mission-setup.html", "/mission/static/team.html"]) {
    const r = await get(p);
    assert.equal(r.status, 302, p);
    assert.equal(r.headers.get("location"), "/mission/");
  }
  assert.equal((await get("/mission/static/welcome.test.mjs")).status, 404);
  assert.equal((await get("/mission/static/kanban.mjs")).status, 404);
  assert.equal((await get("/mission/static/theme/..%2F..%2Fpackage.json")).status, 404);
  assert.equal((await get("/elsewhere")).status, 404);
});

test("a foreign Host or Origin is refused (DNS rebinding, CSRF)", async () => {
  const { h } = await up();
  const raw = (headers: Record<string, string>, method = "GET", p = "/mission/api/flow") =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: h.port, path: p, method, headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(method === "POST" ? "{}" : undefined);
    });
  assert.equal(await raw({ Host: "evil.example" }), 403);
  assert.equal(await raw({ Host: `127.0.0.1:${h.port}` }), 200);
  assert.equal(await raw({ Host: `localhost:${h.port}` }), 200);
  assert.equal(await raw({ Host: `127.0.0.1:${h.port}`, Origin: "https://evil.example", "Content-Type": "application/json" }, "POST", "/mission/api/flow/reset"), 403);
  assert.equal(await raw({ Host: `127.0.0.1:${h.port}`, Origin: `http://127.0.0.1:${h.port}`, "Content-Type": "application/json" }, "POST", "/mission/api/flow/reset"), 400);
});

test("the setup file survives a restart: the next start goes straight to operate", async () => {
  const stateDir = tmp();
  let a = await up(stateDir, { state: "joined" });
  await a.get("/mission/api/welcome", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Sam", provider: "nous", model: "hermes-4-70b" }) });
  await a.get("/mission/api/flow/finish", { method: "POST" });
  await a.h.close();
  open.splice(open.indexOf(a.h), 1);

  const b = await up(stateDir, { state: "none" }); // even with the overlord away
  const r = await b.get("/mission/");
  assert.equal(r.headers.get("location"), "/mission/static/operate.html");
  assert.equal((await (await b.get("/mission/api/flow")).json()).setup_complete, true);
});

test("the minion serves open-app.mjs for the Main Canvas, and no canvas or pane API when the node has no pane controller", async () => {
  const { get } = await up();
  const js = await get("/mission/static/open-app.mjs");
  assert.equal(js.status, 200);
  assert.match(await js.text(), /mountOpenApp/);
  assert.equal((await get("/mission/api/minion/panes")).status, 404);
  assert.equal((await get("/canvas/api/panes")).status, 404);
});

test("chrome-extension origin passes for pair/session/assist and 403s elsewhere; evil origin 403s everywhere", async () => {
  const stateDir = tmp();
  const svc = new BrowserExtService({ nodeId: "minion-1" });
  const browserExt = createBrowserExtHttp(svc);
  const approvals = createChatApprovals({ decide: async () => true });
  const h = await startMinionPages({
    stateDir,
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    browserExt,
    approvals,
    chat: {
      history: () => [{ msg_id: "c0", role: "agent", text: "hi from minion", at: "2026-11-27T00:00:00Z" }],
      ask: async (text) => `minion echo: ${text}`,
    },
  });
  open.push(h);
  const extOrigin = "chrome-extension://abcdefghijklmnop";
  const base = `http://127.0.0.1:${h.port}`;

  // Allowed paths for chrome-extension://
  const ticketRes = await fetch(`${base}/mission/api/browser/ticket`, { method: "POST" });
  assert.equal(ticketRes.status, 200);
  const ticket = ((await ticketRes.json()) as { ticket: string }).ticket;

  const pairRes = await fetch(`${base}/mission/api/browser/pair`, {
    method: "POST",
    headers: { Origin: extOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ ticket }),
  });
  assert.equal(pairRes.status, 200);

  const assistGet = await fetch(`${base}/mission/api/assist?screen=browser`, {
    headers: { Origin: extOrigin },
  });
  assert.equal(assistGet.status, 200);
  assert.equal(((await assistGet.json()) as { messages: Array<{ text: string }> }).messages[0]?.text, "hi from minion");

  const assistPost = await fetch(`${base}/mission/api/assist`, {
    method: "POST",
    headers: { Origin: extOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ screen: "browser", text: "check tab" }),
  });
  assert.equal(assistPost.status, 200);
  assert.equal(((await assistPost.json()) as { say: string }).say, "minion echo: check tab");

  const approvalPost = await fetch(`${base}/mission/api/assist/approval`, {
    method: "POST",
    headers: { Origin: extOrigin, "Content-Type": "application/json" },
    body: JSON.stringify({ request_id: "missing", decision: "approve" }),
  });
  assert.notEqual(approvalPost.status, 403);

  // V13E: after pairing, a foreign chrome-extension:// origin is refused 403 on add-on paths; node's own origin works.
  const foreignExt = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  assert.equal((await fetch(`${base}/mission/api/assist?screen=browser`, { headers: { Origin: foreignExt } })).status, 403);
  assert.equal(
    (
      await fetch(`${base}/mission/api/assist`, {
        method: "POST",
        headers: { Origin: foreignExt, "Content-Type": "application/json" },
        body: JSON.stringify({ screen: "browser", text: "hi" }),
      })
    ).status,
    403,
  );
  assert.equal((await fetch(`${base}/mission/api/browser/status`, { headers: { Origin: foreignExt } })).status, 403);
  assert.equal((await fetch(`${base}/mission/api/assist?screen=browser`, { headers: { Origin: base } })).status, 200);

  // Disallowed paths for chrome-extension:// must 403
  for (const [method, p] of [
    ["GET", "/mission/api/flow"],
    ["POST", "/mission/api/flow/reset"],
    ["GET", "/mission/api/minion/tasks"],
    ["GET", "/mission/api/minion/panes"],
    ["GET", "/mission/api/welcome"],
  ] as const) {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: { Origin: extOrigin, "Content-Type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    assert.equal(r.status, 403, `${method} ${p} should 403 for chrome-extension`);
  }

  // Non-extension cross-origin must 403 even on pair and assist
  for (const [method, p] of [
    ["POST", "/mission/api/browser/pair"],
    ["GET", "/mission/api/assist?screen=browser"],
    ["POST", "/mission/api/assist"],
  ] as const) {
    const r = await fetch(`${base}${p}`, {
      method,
      headers: { Origin: "https://evil.example", "Content-Type": "application/json" },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    assert.equal(r.status, 403, `${method} ${p} should 403 for evil.example`);
  }
  svc.close();
});

test("the paired chrome-extension origin opens the voice socket and reads voice status, and no other voice path", async () => {
  const stateDir = tmp();
  const svc = new BrowserExtService({ nodeId: "minion-1" });
  const h = await startMinionPages({
    stateDir,
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    browserExt: createBrowserExtHttp(svc),
    voice: createVoiceServer({ dir: tmp() }),
  });
  open.push(h);
  const extOrigin = "chrome-extension://abcdefghijklmnop";
  const foreignExt = "chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const base = `http://127.0.0.1:${h.port}`;
  const status = async (origin: string, p = "/mission/api/voice/status") => {
    const r = await fetch(`${base}${p}`, { headers: { Origin: origin } });
    await r.arrayBuffer();
    return r.status;
  };
  // A refused upgrade is a destroyed socket with no response: that resolves 0.
  const upgrade = (origin: string) =>
    new Promise<number>((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: h.port,
        path: "/mission/api/voice",
        agent: false,
        headers: {
          Origin: origin,
          Connection: "Upgrade",
          Upgrade: "websocket",
          "Sec-WebSocket-Version": "13",
          "Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
          "Sec-WebSocket-Protocol": VOICE_SUBPROTOCOL,
        },
      });
      const timer = setTimeout(() => (req.destroy(), resolve(-1)), 5000);
      const done = (code: number) => (clearTimeout(timer), resolve(code));
      req.on("upgrade", (res, socket) => {
        socket.on("error", () => {});
        socket.destroy();
        done(res.statusCode ?? 0);
      });
      req.on("response", (res) => {
        res.resume();
        req.destroy();
        done(res.statusCode ?? 0);
      });
      req.on("error", () => done(0));
      req.on("close", () => done(0));
      req.end();
    });

  try {
    const ticketRes = await fetch(`${base}/mission/api/browser/ticket`, { method: "POST" });
    assert.equal(ticketRes.status, 200);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    const pairRes = await fetch(`${base}/mission/api/browser/pair`, {
      method: "POST",
      headers: { Origin: extOrigin, "Content-Type": "application/json" },
      body: JSON.stringify({ ticket }),
    });
    assert.equal(pairRes.status, 200);

    // pins first, so they are checked on a node that does not allow the add-on yet
    assert.equal(await status(foreignExt), 403, "foreign add-on id, status");
    assert.equal(await upgrade(foreignExt), 0, "foreign add-on id, socket");
    assert.equal(await status(extOrigin, "/mission/api/voice/assets/x"), 403, "paired add-on, assets");
    assert.equal(await status(extOrigin, "/mission/api/voice/other"), 403, "paired add-on, other voice path");
    assert.equal(await upgrade(base), 101, "own origin, socket");
    assert.equal(await status(base), 200, "own origin, status");
    assert.notEqual(await status(base, "/mission/api/voice/assets/x"), 403, "own origin, assets");
    assert.equal(await status("https://evil.example"), 403, "web origin, status");
    assert.equal(await upgrade("https://evil.example"), 0, "web origin, socket");

    assert.equal(await upgrade(extOrigin), 101, "paired add-on, socket");
    assert.equal(await status(extOrigin), 200, "paired add-on, status");
  } finally {
    svc.close();
  }
});

test("fake extension pairs with minion over WS and attached tab appears in minion pane list; zip is served", async () => {
  const stateDir = tmp();
  const svc = new BrowserExtService({ nodeId: "minion-1" });
  const browserExt = createBrowserExtHttp(svc);
  const builtZip = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../browser-ext/dist/trellis-browser-ext.zip");
  const fallbackZip = path.join(stateDir, "trellis-browser-ext.zip");
  if (!fs.existsSync(builtZip)) fs.writeFileSync(fallbackZip, Buffer.alloc(600, 0x50));
  const h = await startMinionPages({
    stateDir,
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    browserExt,
    ...(fs.existsSync(builtZip) ? {} : { extZipPath: fallbackZip }),
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;

  // Extension zip download
  const zipRes = await fetch(`${base}/get/trellis-browser-ext.zip`);
  assert.equal(zipRes.status, 200);
  assert.equal(zipRes.headers.get("content-type"), "application/zip");
  assert.equal(zipRes.headers.get("x-content-type-options"), "nosniff");
  assert.ok((await zipRes.arrayBuffer()).byteLength > 500);

  // Pair with ticket
  const ticketRes = await fetch(`${base}/mission/api/browser/ticket`, { method: "POST" });
  const t = (await ticketRes.json()) as { ticket: string; address: string; download: string };
  assert.equal(t.address, base);
  assert.equal(t.download, "/get/trellis-browser-ext.zip");

  const pairRes = await fetch(`${base}/mission/api/browser/pair`, {
    method: "POST",
    headers: { Origin: "chrome-extension://ext123", "Content-Type": "application/json" },
    body: JSON.stringify({ ticket: t.ticket }),
  });
  assert.equal(pairRes.status, 200);
  const paired = (await pairRes.json()) as { session_token: string };

  // Connect WebSocket session and attach a tab
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((resolve, reject) => {
    ws.onopen = () => resolve();
    ws.onerror = () => reject(new Error("ws connect failed"));
  });
  ws.send(JSON.stringify({ type: "hello", ext_version: "0.1.0", browser: "Chrome 140" }));
  ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 99, title: "Minion Docs", url: "https://docs.example.com/" } }));

  for (let i = 0; i < 50 && svc.list().length === 0; i++) {
    await new Promise((r) => setTimeout(r, 10));
  }

  const panesRes = await fetch(`${base}/mission/api/minion/panes`);
  assert.equal(panesRes.status, 200);
  const panesData = (await panesRes.json()) as { panes: Array<{ pane_id: string; source: string; title: string; url: string }> };
  assert.equal(panesData.panes.length, 1);
  assert.equal(panesData.panes[0]?.source, "browser_ext");
  assert.equal(panesData.panes[0]?.title, "Minion Docs");
  assert.equal(panesData.panes[0]?.url, "https://docs.example.com/");

  ws.close();
  svc.close();
});

test("minion pages serve GET /mission/api/version and /mission/static/version-label.mjs", async () => {
  const releaseRoot = tmp();
  const stateDir = path.join(releaseRoot, "state");
  fs.mkdirSync(path.join(releaseRoot, "aux"), { recursive: true });
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(
    path.join(releaseRoot, "aux", "state.json"),
    JSON.stringify({
      current: "a",
      slots: { a: { version: "0.10.1", status: "active" }, b: { version: "", status: "idle" } },
    }),
  );

  const { get } = await up(stateDir);
  const verRes = await get("/mission/api/version");
  assert.equal(verRes.status, 200);
  assert.match(verRes.headers.get("content-type") ?? "", /application\/json/);
  const verBody = (await verRes.json()) as { version: string; build: { source: string } };
  assert.equal(verBody.version, "0.10.1");

  const jsRes = await get("/mission/static/version-label.mjs");
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");
});

test("R52: hostOk accepts node tailnet MagicDNS name and IP (with or without port), keeps cross-origin check, refuses others", async () => {
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "none" }),
    login: () => "sam",
    tailnetStatus: async () =>
      JSON.stringify({
        Self: { DNSName: "minion-a.tail0abc12.ts.net.", TailscaleIPs: ["100.88.1.2"] },
      }),
  });
  open.push(h);

  const req = (host: string, origin?: string) =>
    new Promise<{ status: number }>((resolve, reject) => {
      const r = http.request(
        {
          host: "127.0.0.1",
          port: h.port,
          path: "/mission/",
          method: "GET",
          headers: { Host: host, ...(origin ? { Origin: origin } : {}) },
        },
        (res) => {
          res.resume();
          res.on("end", () => resolve({ status: res.statusCode ?? 0 }));
        },
      );
      r.on("error", reject);
      r.end();
    });

  assert.equal((await req(`minion-a.tail0abc12.ts.net:${h.port}`)).status, 302);
  assert.equal((await req("minion-a.tail0abc12.ts.net")).status, 302);
  assert.equal((await req(`100.88.1.2:${h.port}`)).status, 302);
  assert.equal((await req("100.88.1.2")).status, 302);
  assert.equal((await req(`minion-a.tail0abc12.ts.net:${h.port}`, `https://minion-a.tail0abc12.ts.net:${h.port}`)).status, 302);
  assert.equal((await req(`minion-a.tail0abc12.ts.net:${h.port}`, "https://evil.example.com")).status, 403);
  assert.equal((await req(`evil.example.com:${h.port}`)).status, 403);
  assert.equal((await req("192.168.1.50:4480")).status, 403);
});

test("R56: minion_pages serves startup.mjs, startup.css, and img/startup.jpg with right content types", async () => {
  const { get } = await up();
  const imgRes = await get("/mission/static/img/startup.jpg");
  assert.equal(imgRes.status, 200);
  assert.equal(imgRes.headers.get("content-type"), "image/jpeg");
  const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
  assert.ok(imgBytes.byteLength > 1000 && imgBytes.byteLength < 300 * 1024);

  const jsRes = await get("/mission/static/startup.mjs");
  assert.equal(jsRes.status, 200);
  assert.equal(jsRes.headers.get("content-type"), "text/javascript; charset=utf-8");

  const cssRes = await get("/mission/static/startup.css");
  assert.equal(cssRes.status, 200);
  assert.equal(cssRes.headers.get("content-type"), "text/css; charset=utf-8");

  const bgRes = await get("/mission/static/background.css");
  assert.equal(bgRes.status, 200);
  assert.equal(bgRes.headers.get("content-type"), "text/css; charset=utf-8");
});

// D41: "Watch me" on the minion page. Lesson v0.10.14: a new static file the page needs must be on the whitelist, or the page loads half.
async function operatePage() {
  const r = await up();
  await r.get("/mission/api/welcome", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "Sam", provider: "nous", model: "hermes-4-70b" }) });
  r.join.state = "joined";
  await r.get("/mission/api/flow/finish", { method: "POST" });
  return r;
}

test("D41/R198-E: every file the minion Operation page loads is served, and it no longer loads Watch/Learn, Memory, Open app, card-size or the Terminal", async () => {
  const { get } = await operatePage();
  const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../mission/static");
  const wanted = new Set<string>();
  const html = fs.readFileSync(path.join(dir, "minion-operate.html"), "utf8");
  for (const m of html.matchAll(/(?:src|href)="\.\/([^"#?]+)"/g)) wanted.add(m[1]!);
  const queue = [...wanted].filter((f) => f.endsWith(".mjs"));
  const seen = new Set<string>();
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    let src: string;
    try {
      src = fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      continue; // served from elsewhere (flow-nav, theme)
    }
    for (const m of src.matchAll(/(?:from\s+|import\(\s*)["']\.\/([^"']+\.mjs)["']/g)) {
      wanted.add(m[1]!);
      queue.push(m[1]!);
    }
    // a module that loads its own stylesheet next to itself: new URL("./x.css", import.meta.url)
    for (const m of src.matchAll(/new URL\(\s*["']\.\/([^"']+\.css)["']\s*,\s*import\.meta\.url/g)) wanted.add(m[1]!);
  }
  assert.ok(wanted.has("minion-operate.css") && wanted.has("stop.mjs") && wanted.has("stop.css") && wanted.has("mode.css"), [...wanted].join(","));
  for (const gone of ["memory.mjs", "memory.css", "card-size.mjs", "open-app.mjs", "minion-terminal.mjs"]) { // K15: learn.mjs is back on the minion page (the skills list opens from the chat)
    assert.ok(!wanted.has(gone), `the minion page must not load ${gone}`);
  }
  const missing: string[] = [];
  for (const f of wanted) {
    const r = await get(`/mission/static/${f}`);
    if (r.status !== 200) missing.push(`${f}: ${r.status}`);
  }
  assert.deepEqual(missing, [], "files the page needs are not served");
  const op = await (await get("/mission/static/operate.html")).text();
  for (const id of ["learn-slot-main", "memory-slot-main", "open-app-slot", "card-size-slot-main"]) assert.doesNotMatch(op, new RegExp(`id="${id}"`), `${id} is gone from the served page`);
});

test("D41: /mission/api/learn/* is the node's learn service on the minion page (Host and Origin checked like every route)", async () => {
  const calls: string[] = [];
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    learn: {
      async handle(req, res) {
        calls.push(`${req.method} ${req.url}`);
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ skills: [{ id: "learned-x" }] }));
        return true;
      },
    },
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  const ok = await fetch(`${base}/mission/api/learn/skills`);
  assert.equal(ok.status, 200);
  assert.deepEqual(await ok.json(), { skills: [{ id: "learned-x" }] });
  const foreign = await fetch(`${base}/mission/api/learn/start`, { method: "POST", headers: { Origin: "http://evil.example" }, body: "{}" });
  assert.equal(foreign.status, 403);
  assert.deepEqual(calls, ["GET /mission/api/learn/skills"], "a foreign page never reaches the learn service");
  // no learn service on this node: the routes fall through to the normal not-found
  const none = await startMinionPages({ stateDir: tmp(), port: 0, join: async () => ({ state: "joined" }), login: () => "sam", learn: null });
  open.push(none);
  assert.equal((await fetch(`http://127.0.0.1:${none.port}/mission/api/learn/skills`)).status, 404);
});

test("D41: a Stop that reaches this node closes every approval request still open in the chat", async () => {
  const approvals = createChatApprovals({ decide: async () => true });
  approvals.notice({ request_id: "r1", state: "pending", pane_id: "p", step: 1, kind: "click", label: "x", summary: "Click x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    approvals,
    restart: async (req, res) => {
      if (new URL(req.url ?? "/", "http://x").pathname !== "/ops/stop") return false;
      if (req.method !== "POST") return false; // GET and DELETE are the page server's own
      res.writeHead(req.headers["x-fail"] ? 500 : 200, { "Content-Type": "application/json" });
      res.end("{}");
      return true;
    },
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  await fetch(`${base}/ops/stop`, { method: "POST", headers: { "x-fail": "1" } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(approvals.messages()[0]!.approval.state, "pending", "a Stop that failed closes nothing");
  assert.equal(((await (await fetch(`${base}/ops/stop`)).json()) as { stopped: boolean }).stopped, false, "a failed Stop is not recorded");
  assert.equal((await fetch(`${base}/ops/stop`, { method: "POST" })).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(approvals.messages()[0]!.approval.state, "cancelled");
  // R198-E: restart's 2xx answer counts: the machine is now stopped
  const after = (await (await fetch(`${base}/ops/stop`)).json()) as { stopped: boolean; local: boolean; scope: string };
  assert.equal(after.stopped, true);
  assert.equal(after.local, true);
  assert.equal(after.scope, "machine");
});

test("R198-E: POST /ops/stop stops this machine only: closes the open approval, answers who and when, GET agrees, DELETE resumes", async () => {
  const approvals = createChatApprovals({ decide: async () => true });
  approvals.notice({ request_id: "r1", state: "pending", pane_id: "p", step: 1, kind: "click", label: "x", summary: "Click x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  const h = await startMinionPages({ stateDir: tmp(), port: 0, join: async () => ({ state: "joined" }), login: () => "sam", approvals });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  const before = await (await fetch(`${base}/ops/stop`)).json();
  assert.equal(before.stopped, false);
  assert.equal(before.local, true);
  assert.equal(before.scope, "machine");

  const t0 = Date.now();
  const post = await fetch(`${base}/ops/stop`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kill_inflight: true }) });
  assert.equal(post.status, 200);
  const body = await post.json();
  assert.equal(body.stopped, true);
  assert.equal(body.local, true);
  assert.equal(body.scope, "machine");
  assert.equal(body.by, "sam");
  assert.equal(body.closed, 1);
  assert.match(body.at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/);
  assert.ok(Date.parse(body.at) >= t0 - 1000 && Date.parse(body.at) <= Date.now() + 1000, "at is now");
  assert.equal(approvals.messages()[0]!.approval.state, "cancelled");

  const got = await (await fetch(`${base}/ops/stop`)).json();
  assert.equal(got.stopped, true);
  assert.equal(got.by, "sam");
  assert.equal(got.at, body.at);

  const del = await fetch(`${base}/ops/stop`, { method: "DELETE" });
  assert.equal(del.status, 200);
  assert.deepEqual(await del.json(), { stopped: false, local: true, scope: "machine" });
  assert.equal((await (await fetch(`${base}/ops/stop`)).json()).stopped, false);
});

test("R198-E: a Stop from a foreign Origin is 403 and closes nothing, records nothing", async () => {
  const approvals = createChatApprovals({ decide: async () => true });
  approvals.notice({ request_id: "r1", state: "pending", pane_id: "p", step: 1, kind: "click", label: "x", summary: "Click x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  const h = await startMinionPages({ stateDir: tmp(), port: 0, join: async () => ({ state: "joined" }), login: () => "sam", approvals });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  const evil = await fetch(`${base}/ops/stop`, { method: "POST", headers: { Origin: "http://evil.example", "Content-Type": "application/json" }, body: JSON.stringify({ kill_inflight: true }) });
  assert.equal(evil.status, 403);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(approvals.messages()[0]!.approval.state, "pending", "the approval stays open");
  assert.equal((await (await fetch(`${base}/ops/stop`)).json()).stopped, false);
  const evilDelete = await fetch(`${base}/ops/stop`, { method: "DELETE", headers: { Origin: "http://evil.example" } });
  assert.equal(evilDelete.status, 403);
});

test("R99b: POST /mission/api/minion/open-app with real_browser true calls openTab and returns its pane", async () => {
  const opened: string[] = [];
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    nodeId: async () => "minion-9",
    openTab: async (url) => {
      opened.push(url);
      if (url.includes("fail")) throw Object.assign(new Error("No desktop browser on this machine"), { code: "E_UNAVAILABLE" });
      return { pane_id: "x-4-s1", url, title: "Google", source: "browser_ext", opened_by: "sam" };
    },
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  const ok = await fetch(`${base}/mission/api/minion/open-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://accounts.google.com/", real_browser: true }),
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(opened, ["https://accounts.google.com/"]);
  assert.deepEqual(await ok.json(), {
    pane_id: "x-4-s1",
    url: "https://accounts.google.com/",
    title: "Google",
    node_id: "minion-9",
    source: "browser_ext",
    opened_by: "sam",
    opened_in: "real_browser",
  });

  const bad = await fetch(`${base}/mission/api/minion/open-app`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://fail.example/", real_browser: true }),
  });
  assert.equal(bad.status, 502);
  assert.deepEqual(await bad.json(), { error: { code: "E_UNAVAILABLE", message: "No desktop browser on this machine" } });
});

test("K7: POST /mission/api/minion/open-app defaults to the real browser when paired; real_browser false opens Kheira's own", async () => {
  let paired = true;
  let shouldFail = false;
  const tabCalls: string[] = [];
  const hostCalls: Array<Record<string, unknown>> = [];
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    nodeId: async () => "minion-9",
    machineName: () => "win-box",
    isPaired: () => paired,
    openTab: async (url) => {
      tabCalls.push(url);
      if (shouldFail) throw Object.assign(new Error("timed out"), { code: "E_UNAVAILABLE" });
      return { pane_id: "x-9-s1", url, title: "Tab", source: "browser_ext", opened_by: "sam" };
    },
    panesHost: {
      list: () => [],
      open: async (input) => {
        hostCalls.push(input as Record<string, unknown>);
        return { pane_id: "p-local-1", url: String(input.url ?? ""), title: "Local" };
      },
      close: async () => {},
      lease: async () => ({ ok: true }),
      input: async () => ({ ok: true, events: 0 }),
    },
    canvas: { cache: { listPanes: () => [] }, handle: async () => false } as never,
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  const post = (body: Record<string, unknown>) =>
    fetch(`${base}/mission/api/minion/open-app`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

  // 1. Absent real_browser + paired -> the real browser, no note, the pane host is not asked
  const r1 = await post({ url: "https://example.com/" });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.opened_in, "real_browser");
  assert.equal("note" in j1, false);
  assert.deepEqual(tabCalls.splice(0), ["https://example.com/"]);
  assert.equal(hostCalls.length, 0);

  // 2. R107: an Edge --app line is a browser app: on a minion it opens in the real browser even with real_browser absent
  const r2 = await post({ desktop_app: '"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" --app=https://gods-eye.example/' });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.opened_in, "real_browser");
  assert.equal(hostCalls.length, 0, "Kheira's own browser was not asked for the Edge line");
  assert.deepEqual(tabCalls, ["https://gods-eye.example/"]);

  // 3. real_browser: true + paired -> real browser
  const r3 = await post({ url: "https://example.com/", real_browser: true });
  assert.equal(r3.status, 200);
  assert.equal((await r3.json()).opened_in, "real_browser");
  assert.deepEqual(tabCalls, ["https://gods-eye.example/", "https://example.com/"]);

  // 4. real_browser: true + paired + openTab fails -> errors plainly (no silent fallback)
  shouldFail = true;
  const r4 = await post({ url: "https://example.com/", real_browser: true });
  assert.equal(r4.status, 502);

  // 5. real_browser: false -> skips openTab, opens in Trellis browser with no note
  shouldFail = false;
  const beforeTabs = tabCalls.length;
  const r5 = await post({ url: "https://example.com/", real_browser: false });
  assert.equal(r5.status, 200);
  const j5 = await r5.json();
  assert.equal(j5.opened_in, "trellis_browser");
  assert.equal("note" in j5, false);
  assert.equal(tabCalls.length, beforeTabs);
});

// ---- R107 (Kheira v1.0.1): an installed browser app (--app-id) on the minion page always opens in the real browser ----
async function appPage(o: { paired: boolean; attach?: (a: Record<string, unknown>) => Promise<any> }) {
  const released: string[] = [];
  const started: Array<Record<string, unknown>> = [];
  const attached: Array<Record<string, unknown>> = [];
  const h = await startMinionPages({
    stateDir: tmp(), port: 0, join: async () => ({ state: "joined" }), login: () => "sam", nodeId: async () => "minion-9", machineName: () => "win-box", isPaired: () => o.paired,
    releasePane: async (id) => void released.push(id),
    attachApp: async (a) => { attached.push(a as never); if (o.attach) return o.attach(a as never); return { pane_id: "x-7-s1", url: "https://gods-eye.example/", title: "Gods Eye", source: "browser_ext" }; },
    panesHost: {
      list: () => [],
      open: async (input) => { started.push(input as Record<string, unknown>); return { pane_id: "desktop:0x9", title: "Gods Eye", desktop_app: String(input.desktop_app), window: { title: "Gods Eye", process: "msedge", pid: 3 } }; },
      close: async () => {}, lease: async () => ({ ok: true }), input: async () => ({ ok: true, events: 0 }),
    },
    canvas: { cache: { listPanes: () => [] }, handle: async () => false } as never,
  });
  open.push(h);
  const post = (body: Record<string, unknown>) => fetch(`http://127.0.0.1:${h.port}/mission/api/minion/open-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return { post, started, attached, released };
}
const EDGE_APP_LINE = "msedge.exe --profile-directory=Default --app-id=abc";

test("R107: POST open-app with an --app-id line (box unticked) starts the line as given, then attaches the add-on to the app window", async () => {
  const r = await appPage({ paired: true });
  const res = await r.post({ desktop_app: EDGE_APP_LINE, real_browser: false });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(r.started[0]!.desktop_app, EDGE_APP_LINE);
  assert.equal(r.attached.length, 1);
  assert.equal(r.attached[0]!.appId, "abc");
  assert.equal(j.pane_id, "x-7-s1");
  assert.equal(j.opened_in, "real_browser");
  assert.equal(j.source, "browser_ext");
  assert.equal(j.node_id, "minion-9");
  assert.equal("note" in j, false);
});

test("D72: --app-id line with a start address: the other app's pane is let go, nothing attached, plain note", async () => {
  const r = await appPage({ paired: true, attach: async () => ({ pane_id: "x-9-s1", url: "https://other.example/", title: "Other", source: "browser_ext" }) });
  const res = await r.post({ desktop_app: EDGE_APP_LINE, url: "https://app.example/start" });
  assert.equal(res.status, 200);
  const j = await res.json();
  assert.equal(r.attached[0]!.startUrl, "https://app.example/start");
  assert.deepEqual(r.released, ["x-9-s1"]);
  assert.notEqual(j.pane_id, "x-9-s1");
  assert.equal(j.opened_in, undefined);
  assert.match(j.note, /could not tell which window is this app's/);
});

test("D72: --app-id line with a start address and the right-site pane -> attached, releasePane not called", async () => {
  const r = await appPage({ paired: true, attach: async () => ({ pane_id: "x-8-s1", url: "https://app.example/home", title: "App", source: "browser_ext" }) });
  const j = await (await r.post({ desktop_app: EDGE_APP_LINE, url: "https://app.example/start" })).json();
  assert.equal(r.attached[0]!.startUrl, "https://app.example/start");
  assert.deepEqual(r.released, []);
  assert.equal(j.pane_id, "x-8-s1");
  assert.equal(j.opened_in, "real_browser");
  assert.equal("note" in j, false);
});

test("R107: --app-id line with the add-on not set up: the app opened and the answer says Kheira cannot reach it until the add-on is set up", async () => {
  const r = await appPage({ paired: false });
  const j = await (await r.post({ desktop_app: EDGE_APP_LINE })).json();
  assert.equal(r.attached.length, 0);
  assert.equal(j.pane_id, "desktop:0x9");
  assert.equal(j.note, "This app opened on win-box, but Kheira cannot reach it until the Kheira browser add-on is set up there.");
});

test("R107: --app-id line with a paired add-on that does not answer: opened, with the 'did not answer in time' note", async () => {
  const r = await appPage({ paired: true, attach: async () => { throw new Error("The Kheira browser add-on did not connect"); } });
  const res = await r.post({ desktop_app: EDGE_APP_LINE });
  assert.equal(res.status, 200);
  assert.match((await res.json()).note, /did not answer in time, so Kheira cannot reach it/);
});

test("R198-0: talk-to.mjs and chat-cards.mjs are served as JavaScript", async () => {
  const { get } = await up();
  for (const p of ["/mission/static/talk-to.mjs", "/mission/static/chat-cards.mjs"]) {
    const r = await get(p);
    assert.equal(r.status, 200, p);
    assert.equal(r.headers.get("content-type"), "text/javascript; charset=utf-8", p);
  }
});

test("R198-E: every file the minion pages load (scripts, stylesheets, and what those import) is served; nothing is exempt", async () => {
  const { get } = await operatePage();
  const base = "http://minion/mission/static/";
  const queue: Array<{ path: string; from: string }> = [];
  for (const page of ["operate.html", "welcome.html", "join.html"]) {
    const res = await get(`/mission/static/${page}`);
    assert.equal(res.status, 200, `${page} is served (not redirected)`);
    const html = await res.text();
    const scripts = [...html.matchAll(/<script\b[^>]*\btype="module"[^>]*\bsrc="([^"]+)"/g)].map((m) => m[1]!);
    const sheets = [...html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*\bhref="([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(scripts.length > 0, `${page} has module scripts`);
    assert.ok(sheets.length > 0, `${page} has stylesheets`);
    for (const ref of [...scripts, ...sheets]) {
      const url = new URL(ref, `${base}${page}`);
      if (url.origin !== "http://minion") continue;
      queue.push({ path: url.pathname, from: page });
    }
  }
  const seen = new Set<string>();
  const notServed: string[] = [];
  while (queue.length > 0) {
    const next = queue.shift()!;
    if (seen.has(next.path)) continue;
    seen.add(next.path);
    const r = await get(next.path);
    const body = await r.text();
    if (r.status !== 200) {
      notServed.push(`${next.path} (${r.status}, wanted by ${next.from})`);
      continue;
    }
    if (!next.path.endsWith(".mjs")) continue;
    const code = body.replace(/^\s*(\/\/|\/\*|\*).*$/gm, ""); // an import named in a comment is not an import
    const refs = [
      // static import / re-export, side-effect import, dynamic import("./x.mjs")
      ...[...code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+\.mjs)["']/g)].map((m) => m[1]!),
      // a module that loads a file next to itself: new URL("./x.css", import.meta.url)
      ...[...code.matchAll(/new URL\(\s*["'](\.{1,2}\/[^"']+\.(?:css|mjs))["']\s*,\s*import\.meta\.url/g)].map((m) => m[1]!),
      // a module that loads a stylesheet by plain name, resolved next to itself: ensureCss(doc, "chat.css", ...)
      ...[...code.matchAll(/ensureCss\(\s*doc\s*,\s*["']([^"']+\.css)["']/g)].map((m) => `./${m[1]}`),
    ];
    for (const ref of refs) queue.push({ path: new URL(ref, new URL(next.path, base)).pathname, from: next.path });
  }
  assert.deepEqual(notServed, []);
  for (const name of ["assist-panel.mjs", "talk-to.mjs", "chat-cards.mjs", "stop.mjs", "context-meter.mjs"]) {
    assert.ok(seen.has(`/mission/static/${name}`), `the pages import ${name}`);
  }
  for (const name of ["stop.css", "mode.css", "minion-operate.css", "chat.css"]) assert.ok(seen.has(`/mission/static/${name}`), `the pages link ${name}`);
  for (const gone of ["card-size.mjs", "minion-terminal.mjs", "memory.mjs", "open-app.mjs"]) { // K15: learn.mjs is loaded again (the skills list opens from the chat)
    assert.ok(!seen.has(`/mission/static/${gone}`), `no minion page loads ${gone} any more`);
  }
});

test("R198-E: MINION_STATIC_NAMES lists what the minion serves; stop and mode files are served with their types, card-size.mjs is not", async () => {
  for (const name of ["stop.mjs", "stop.css", "mode.mjs", "mode.css", "chat.mjs", "shared-es.mjs", "terminal.mjs", "floating.mjs", "floating.css", "chat.css", "context-meter.mjs", "talk-to.mjs", "chat-cards.mjs"]) {
    assert.ok(MINION_STATIC_NAMES.includes(name), `${name} is in MINION_STATIC_NAMES`);
  }
  assert.ok(!MINION_STATIC_NAMES.includes("card-size.mjs"), "card-size.mjs left the minion page");
  const { get } = await up();
  assert.equal((await get("/mission/static/card-size.mjs")).status, 404);
  const types: Record<string, string> = {
    "stop.mjs": "text/javascript; charset=utf-8",
    "stop.css": "text/css; charset=utf-8",
    "mode.mjs": "text/javascript; charset=utf-8",
    "mode.css": "text/css; charset=utf-8",
    "terminal.mjs": "text/javascript; charset=utf-8",
  };
  for (const [name, type] of Object.entries(types)) {
    const r = await get(`/mission/static/${name}`);
    assert.equal(r.status, 200, name);
    assert.equal(r.headers.get("content-type"), type, name);
  }
});

test("R198-E: the served operate.html has no Terminal panel and no minion-terminal.mjs, and a stopped-machine banner and chip are in it", async () => {
  const { get } = await operatePage();
  const op = await (await get("/mission/static/operate.html")).text();
  assert.doesNotMatch(op, /id="terminal-slot"/);
  assert.doesNotMatch(op, /id="terminal-panel"/);
  assert.doesNotMatch(op, /minion-terminal\.mjs/);
  assert.match(op, /id="minion-stop-slot"/);
  assert.match(op, /id="stop-banner"/);
  assert.match(op, /<span id="mode-chip"[^>]*aria-readonly="true"/);
  // before setup the page still forwards to the current step
  const fresh = await up();
  assert.equal((await fresh.get("/mission/static/operate.html")).status, 302);
});

// ---- v1.2.0 N14: one handler per route. These cases were written against the code that had two copies of open-app and panes. ----

type Json = unknown;
const PIN_LEASE = { state: "agent", holder: "x" };
const pinLocal = { pane_id: "loc-1", title: "Local", url: "https://l.example/", opened_by: "owner", opened_at: "2026-01-01T00:00:00.000Z", lease: PIN_LEASE };
const pinExt = { pane_id: "ext-1", app: "chrome", title: "Ext", url: "https://e.example/", source: "browser_ext", opened_by: "owner", opened_at: "2026-01-02T00:00:00.000Z", in_canvas: "none", lease: { state: "agent", holder: "ext" } };

function pinHost(): NonNullable<Parameters<typeof startMinionPages>[0]["panesHost"]> {
  return {
    list: () => [pinLocal as never],
    open: async (input) => {
      if (input.url?.includes("boom")) throw Object.assign(new Error("host broke"), { paneId: "p9" });
      if (input.url?.includes("bad")) throw Object.assign(new Error("not a page"), { code: "E_BAD_REQUEST" });
      return { pane_id: "loc-2", url: input.url, title: input.title ?? "Opened" };
    },
    close: async () => {},
    lease: async () => ({ ok: true }),
    input: async () => ({ ok: true, events: 0 }),
  };
}
const pinCanvas = (): NonNullable<Parameters<typeof startMinionPages>[0]["canvas"]> =>
  ({ cache: { listPanes: () => [] }, handle: async (_req: unknown, res: http.ServerResponse) => (res.writeHead(200).end("canvas"), true), close() {} }) as never;
const pinBrowserExt = (): NonNullable<Parameters<typeof startMinionPages>[0]["browserExt"]> => ({ handle: async () => false, upgrade: () => false, list: () => [pinExt as never] });

async function pinSetup(kind: "canvas" | "ext" | "both" | "none" | "host-only" | "host-ext") {
  const withHost = kind === "canvas" || kind === "both" || kind === "host-only" || kind === "host-ext";
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    nodeId: async () => "n1",
    machineName: () => "box",
    ...(withHost ? { panesHost: pinHost() } : {}),
    ...(kind === "canvas" || kind === "both" ? { canvas: pinCanvas() } : {}),
    ...(kind === "ext" || kind === "both" || kind === "host-ext" ? { browserExt: pinBrowserExt() } : {}),
    openTab: async (url) => {
      if (url.includes("nosupport")) throw Object.assign(new Error("not here"), { code: "E_NOT_SUPPORTED" });
      if (url.includes("broken")) throw new Error("tab failed");
      return { pane_id: "t-1", url, title: "Tab" };
    },
  });
  open.push(h);
  return h;
}

/** status and JSON (or text) of one request, as the old code answered it */
async function pinCall(h: MinionPagesHandle, method: string, p: string, body?: unknown): Promise<{ status: number; body: Json }> {
  const r = await fetch(`http://127.0.0.1:${h.port}${p}`, { method, redirect: "manual", ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const text = await r.text();
  try {
    return { status: r.status, body: JSON.parse(text) };
  } catch {
    return { status: r.status, body: text };
  }
}

const OPEN = "/mission/api/minion/open-app";
const PANES = "/mission/api/minion/panes";
const noAgentPane = (r: { status: number; body: Json }): { status: number; body: Json } => {
  const b = r.body as Record<string, unknown> | null;
  if (b && typeof b === "object") {
    delete b.agent_pane; // where the agent works depends on the test process
    delete b.ext_current; // the add-on version moves with every release
  }
  return r;
};
const realTab = { pane_id: "t-1", url: "https://a.example/", title: "Tab", node_id: "n1", source: "browser_ext", opened_by: "sam", opened_in: "real_browser" };
const ownTab = { pane_id: "loc-2", url: "https://a.example/", title: "Opened", node_id: "n1", source: "owner_open_app", opened_by: "owner", opened_in: "trellis_browser" };
const notFound = { status: 404, body: { error: { code: "E_NOT_FOUND", message: "not found" } } };
const noMethod = { status: 405, body: { error: { code: "E_BAD_REQUEST", message: "method not allowed" } } };

test("N14: GET panes and POST open-app answer the same in each setup (panes host + canvas, add-on only, both, none, host without canvas)", async () => {
  const bad = { status: 400, body: { error: { code: "E_BAD_REQUEST", message: "bad request body" } } };
  const run = async (kind: Parameters<typeof pinSetup>[0]) => {
    const h = await pinSetup(kind);
    const open = (b: unknown) => pinCall(h, "POST", OPEN, b);
    const badUrl = await open({ url: "ftp://x.example/", real_browser: true });
    return {
      panes: noAgentPane(await pinCall(h, "GET", PANES)),
      realBrowser: await open({ url: "https://a.example/", real_browser: true }),
      ownBrowser: await open({ url: "https://a.example/" }),
      badAddress: { status: badUrl.status, code: (badUrl.body as { error: { code: string } }).error.code },
      notSupported: await open({ url: "https://nosupport.example/", real_browser: true }),
      tabFailed: await open({ url: "https://broken.example/", real_browser: true }),
      hostBad: await open({ url: "https://bad.example/" }),
      hostFailed: await open({ url: "https://boom.example/" }),
      noBody: await pinCall(h, "POST", OPEN, [1]),
      closeApp: await pinCall(h, "POST", "/mission/api/minion/close-app", { pane_id: "loc-1" }),
      bad,
    };
  };
  const localRow = { ...pinLocal, node_id: "n1" };
  const extRow = { ...pinExt, node_id: "n1" };
  const hostErr = (code: string, message: string, extra: object = {}) => ({ status: code === "E_BAD_REQUEST" ? 400 : code === "E_NOT_SUPPORTED" ? 501 : 502, body: { error: { code, message, ...extra } } });
  const withHost = {
    ownBrowser: { status: 200, body: ownTab },
    hostBad: hostErr("E_BAD_REQUEST", "not a page"),
    hostFailed: hostErr("E_OPEN_FAILED", "host broke", { pane_id: "p9" }),
    closeApp: { status: 200, body: { pane_id: "loc-1" } },
  };
  const noHost = {
    ownBrowser: notFound, // no pane host: the request is not ours, and the page server answers it like any other unknown route
    hostBad: notFound,
    hostFailed: notFound,
    closeApp: notFound,
  };
  const common = {
    realBrowser: { status: 200, body: realTab },
    badAddress: { status: 400, code: "E_BAD_REQUEST" },
    notSupported: hostErr("E_NOT_SUPPORTED", "not here"),
    tabFailed: hostErr("E_OPEN_FAILED", "tab failed"),
    noBody: bad,
    bad,
  };
  assert.deepEqual(await run("canvas"), { ...common, ...withHost, panes: { status: 200, body: { node_id: "n1", node_name: "box", panes: [localRow] } } });
  assert.deepEqual(await run("both"), { ...common, ...withHost, panes: { status: 200, body: { node_id: "n1", node_name: "box", panes: [extRow, localRow] } } });
  assert.deepEqual(await run("ext"), { ...common, ...noHost, panes: { status: 200, body: { node_id: "n1", node_name: "box", panes: [extRow] } } });
  // a pane host without the canvas box is not used: only the add-on's panes are listed, and open-app has no host
  assert.deepEqual(await run("host-ext"), { ...common, ...noHost, panes: { status: 200, body: { node_id: "n1", node_name: "box", panes: [extRow] } } });
  assert.deepEqual(await run("host-only"), { ...common, ...noHost, panes: notFound });
  assert.deepEqual(await run("none"), { ...common, ...noHost, panes: notFound });
});

test("N14: GET /canvas/api/panes lists the add-on's panes before this machine's own, with the same row fields", async () => {
  const row = { step: 0, pending_approval: null, node_id: "n1", node_name: "This machine" };
  const expectBoth = {
    login: "owner",
    panes: [
      { ...row, updated_at: pinExt.opened_at, pane_id: "ext-1", source: "browser_ext", lease: pinExt.lease, title: "Ext", origin: "https://e.example/" },
      { ...row, updated_at: pinLocal.opened_at, pane_id: "loc-1", lease: PIN_LEASE, title: "Local", origin: "https://l.example/" },
    ],
  };
  assert.deepEqual(await pinCall(await pinSetup("both"), "GET", "/canvas/api/panes"), { status: 200, body: expectBoth });
  assert.deepEqual(await pinCall(await pinSetup("canvas"), "GET", "/canvas/api/panes"), { status: 200, body: { login: "owner", panes: [expectBoth.panes[1]] } });
});

async function stopSetup(restart: ((req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean>) | undefined, withStop: "stopAll" | "approvals" | "none") {
  const counts = { stopAll: 0 };
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => ({ state: "joined" }),
    login: () => "sam",
    ...(restart ? { restart } : {}),
    ...(withStop === "stopAll" ? { stopAll: () => (counts.stopAll++, 3) } : {}),
    ...(withStop === "approvals" ? { approvals: createChatApprovals({ decide: async () => true }) } : {}),
  });
  open.push(h);
  return { h, counts };
}
const answerWith = (status: number) => async (req: http.IncomingMessage, res: http.ServerResponse): Promise<boolean> => {
  if (new URL(req.url ?? "/", "http://x").pathname !== "/ops/stop" || req.method !== "POST") return false;
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end("{}");
  return true;
};

test("N14: POST /ops/stop: the hook answers first and its 2xx counts; otherwise this server answers; a failed or absent stop source stops nothing", async () => {
  const settle = () => new Promise((r) => setTimeout(r, 30));
  const state = async (h: MinionPagesHandle) => {
    const s = (await pinCall(h, "GET", "/ops/stop")).body as { stopped: boolean; closed?: number; by?: string };
    return { stopped: s.stopped, closed: s.closed, by: s.by };
  };
  // nothing else answers: this server does, with the closed count
  let { h, counts } = await stopSetup(undefined, "stopAll");
  let r = await pinCall(h, "POST", "/ops/stop", {});
  assert.equal(r.status, 200);
  assert.deepEqual({ ...(r.body as object), at: "t" }, { stopped: true, local: true, scope: "machine", at: "t", by: "sam", closed: 3 });
  assert.equal(counts.stopAll, 1, "stopped once");
  assert.deepEqual(await state(h), { stopped: true, closed: 3, by: "sam" });
  // the hook declines: this server answers, once
  ({ h, counts } = await stopSetup(async () => false, "stopAll"));
  assert.equal((await pinCall(h, "POST", "/ops/stop", {})).status, 200);
  await settle();
  assert.equal(counts.stopAll, 1);
  // the hook answers 2xx (any 2xx): its answer goes out as is, the stop happens once
  ({ h, counts } = await stopSetup(answerWith(204), "stopAll"));
  assert.equal((await pinCall(h, "POST", "/ops/stop", {})).status, 204);
  await settle();
  assert.equal(counts.stopAll, 1);
  assert.deepEqual(await state(h), { stopped: true, closed: 3, by: "sam" });
  // the hook answers with an error: nothing stops, nothing is recorded
  ({ h, counts } = await stopSetup(answerWith(500), "stopAll"));
  assert.equal((await pinCall(h, "POST", "/ops/stop", {})).status, 500);
  await settle();
  assert.equal(counts.stopAll, 0);
  assert.deepEqual(await state(h), { stopped: false, closed: undefined, by: undefined });
  // no stop source (neither stopAll nor approvals): the hook's 2xx stops nothing; with no hook either, POST is not ours
  ({ h, counts } = await stopSetup(answerWith(200), "none"));
  assert.equal((await pinCall(h, "POST", "/ops/stop", {})).status, 200);
  await settle();
  assert.equal((await state(h)).stopped, false);
  ({ h } = await stopSetup(undefined, "none"));
  assert.deepEqual(await pinCall(h, "POST", "/ops/stop", {}), noMethod);
  // the hook leaves GET and DELETE to this server; DELETE clears the stop
  ({ h } = await stopSetup(answerWith(200), "approvals"));
  await pinCall(h, "POST", "/ops/stop", {});
  await settle();
  assert.equal((await state(h)).stopped, true);
  assert.equal((await pinCall(h, "DELETE", "/ops/stop")).status, 200);
  assert.equal((await state(h)).stopped, false);
});

/** The names the minion page needs, found the way a browser finds them: scripts and styles of the page, what each module imports, the stylesheet it loads next to itself. */
function pagesNeededBy(startPage: string, dir: string): string[] {
  const wanted = new Set<string>();
  const html = fs.readFileSync(path.join(dir, startPage), "utf8");
  for (const m of html.matchAll(/(?:src|href)="\.\/([^"#?]+)"/g)) wanted.add(m[1]!);
  const queue = [...wanted].filter((f) => f.endsWith(".mjs"));
  const seen = new Set<string>();
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    let src: string;
    try {
      src = fs.readFileSync(path.join(dir, f), "utf8");
    } catch {
      continue; // not in the shared static dir (the minion bar comes from minionui)
    }
    src = src.replace(/^\s*(\/\/|\/\*|\*).*$/gm, ""); // an import named in a comment is not an import
    for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']\.\/([^"']+\.mjs)["']/g)) (wanted.add(m[1]!), queue.push(m[1]!));
    for (const m of src.matchAll(/new URL\(\s*["']\.\/([^"']+\.(?:css|mjs))["']\s*,\s*import\.meta\.url/g)) wanted.add(m[1]!);
    for (const m of src.matchAll(/ensureCss\(\s*doc\s*,\s*["']([^"']+\.css)["']/g)) wanted.add(m[1]!);
  }
  return [...wanted].filter((n) => !n.startsWith("theme/")).sort(); // the theme folder is served by its own route
}

test("N14: every file minion-operate.html loads, imports or ensureCss-es is in MINION_STATIC_NAMES (a forgotten file would be a 404 on the page)", () => {
  const dir = MISSION_STATIC_DIR;
  const needed = pagesNeededBy("minion-operate.html", dir);
  for (const known of ["minion-operate.mjs", "stop.mjs", "chat.css", "mode.css", "chat-cards.mjs"]) assert.ok(needed.includes(known), `the walk finds ${known}`);
  const listed = new Set(MINION_STATIC_NAMES);
  assert.deepEqual(needed.filter((n) => !listed.has(n)), [], "listed in PAGES of minion_pages.ts");
  // the check has teeth: with one entry taken out of the list, it names that file
  const without = new Set(MINION_STATIC_NAMES.filter((n) => n !== "chat.css"));
  assert.deepEqual(needed.filter((n) => !without.has(n)), ["chat.css"]);
});

test("v1.4.0 cu8e: the Always apps of this machine are listed and forgotten on the minion; a cross-origin POST is refused (403)", async () => {
  const { h, get } = await up();
  const dir = tmp();
  const store = fileConsentStore(path.join(dir, "desktop-apps.json"));
  const notepad: AllowedApp = { app_id: "exe:c:\\windows\\notepad.exe", name: "Notepad", kind: "exe", since: "2026-12-20T09:00:00.000Z", by: "mission:m1" };
  store.allow(notepad);
  setNodeDesktopApps(store);
  try {
    const list = await get("/mission/api/desktop/apps");
    assert.equal(list.status, 200);
    assert.deepEqual(await list.json(), { apps: [{ app_id: notepad.app_id, name: "Notepad", kind: "exe", since: notepad.since }] });

    const post = (headers: Record<string, string>) =>
      get("/mission/api/desktop/apps/forget", { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify({ app_id: notepad.app_id }) });
    // a page of another site, a foreign Host (DNS rebinding) and an add-on origin never reach the store
    assert.equal((await post({ Origin: "https://evil.example" })).status, 403);
    assert.equal((await post({ Origin: "chrome-extension://abcdefghijklmnop" })).status, 403);
    const foreignHost = await new Promise<number>((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: h.port, path: "/mission/api/desktop/apps/forget", method: "POST", headers: { Host: "evil.example", "Content-Type": "application/json" } }, (res) => (res.resume(), resolve(res.statusCode ?? 0)));
      req.on("error", reject);
      req.end(JSON.stringify({ app_id: notepad.app_id }));
    });
    assert.equal(foreignHost, 403);
    assert.equal(store.has(notepad.app_id), true, "refused requests changed nothing");

    const ok = await post({ Origin: `http://127.0.0.1:${h.port}` });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { apps: [] });
    assert.equal(store.has(notepad.app_id), false);
    assert.equal((await post({ Origin: `http://127.0.0.1:${h.port}` })).status, 404, "forgotten already");
  } finally {
    setNodeDesktopApps(null);
  }
  assert.equal((await get("/mission/api/desktop/apps")).status, 404, "no desktop on this node: 404, the page hides the section");
});

// ---- ax30: the refusal of a foreign Host, by the kind of the group ---------------------------------------------

/** A page server whose join is `info`, counting how often it asks tailscale who this node is. */
async function upKind(info: { state: "joined"; network?: string }) {
  const asked = { tailnet: 0 };
  const h = await startMinionPages({
    stateDir: tmp(),
    port: 0,
    join: async () => info,
    login: () => "sam",
    tailnetStatus: async () => {
      asked.tailnet++;
      return JSON.stringify({ Self: { DNSName: "minion-a.tail0abc12.ts.net.", TailscaleIPs: ["100.88.1.2"] } });
    },
  });
  open.push(h);
  const req = (host: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = http.request({ host: "127.0.0.1", port: h.port, path: "/mission/", method: "GET", headers: { Host: host } }, (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }));
      });
      r.on("error", reject);
      r.end();
    });
  return { h, req, asked };
}

const refusal = (body: string): string => (JSON.parse(body) as { error: { message: string } }).error.message;

test("ax30: in a local group a foreign Host is refused with 'this machine only' and tailscale is never asked", async () => {
  const { h, req, asked } = await upKind({ state: "joined", network: "local" });
  for (const host of [`minion-a.tail0abc12.ts.net:${h.port}`, "minion-a.tail0abc12.ts.net", `100.88.1.2:${h.port}`, "192.168.1.50:4480"]) {
    const r = await req(host);
    assert.equal(r.status, 403, host);
    assert.equal(refusal(r.body), "this page opens on this machine only (127.0.0.1)", host);
  }
  assert.equal((await req(`127.0.0.1:${h.port}`)).status, 302);
  assert.equal((await req(`localhost:${h.port}`)).status, 302);
  assert.equal(asked.tailnet, 0, "tailscale status must not be read in a local group");
});

test("ax30 guard: in a Tailscale group a foreign Host is refused with the words of today", async () => {
  const { h, req } = await upKind({ state: "joined" });
  for (const host of [`evil.example.com:${h.port}`, "192.168.1.50:4480"]) {
    const r = await req(host);
    assert.equal(r.status, 403, host);
    assert.equal(refusal(r.body), "this page answers on 127.0.0.1 or this node's tailnet host only", host);
  }
  assert.equal((await req(`minion-a.tail0abc12.ts.net:${h.port}`)).status, 302);
});
