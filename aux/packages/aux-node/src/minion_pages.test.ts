// Minion page server tests (card T218): real sockets and files, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { DEFAULT_MINION_PAGES_PORT, loadMinionPagesConfig, startMinionPages, type MinionPagesHandle } from "./minion_pages.ts";
import { BrowserExtService, createBrowserExtHttp } from "../../mission/src/browserext/index.ts";
import { createChatApprovals } from "../../mission/src/assist/index.ts";
import { MISSION_STATIC_DIR } from "../../mission/src/index.ts";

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
        Self: { DNSName: "minion-a.taile6e66b.ts.net.", TailscaleIPs: ["100.88.1.2"] },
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

  assert.equal((await req(`minion-a.taile6e66b.ts.net:${h.port}`)).status, 302);
  assert.equal((await req("minion-a.taile6e66b.ts.net")).status, 302);
  assert.equal((await req(`100.88.1.2:${h.port}`)).status, 302);
  assert.equal((await req("100.88.1.2")).status, 302);
  assert.equal((await req(`minion-a.taile6e66b.ts.net:${h.port}`, `https://minion-a.taile6e66b.ts.net:${h.port}`)).status, 302);
  assert.equal((await req(`minion-a.taile6e66b.ts.net:${h.port}`, "https://evil.example.com")).status, 403);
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

test("D41: every file the minion Operation page loads (html, scripts, styles, modules they import) is served by the minion page server", async () => {
  const { get } = await operatePage();
  const dir = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../mission/static");
  const wanted = new Set<string>(["learn.mjs", "learn.css", "memory.mjs", "memory.css"]);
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
  assert.ok(wanted.has("learn.mjs") && wanted.has("memory.mjs") && wanted.has("minion-operate.css"), [...wanted].join(","));
  const missing: string[] = [];
  for (const f of wanted) {
    if (f === "version-label.mjs" && !fs.existsSync(path.join(dir, f))) continue;
    const r = await get(`/mission/static/${f}`);
    if (r.status !== 200) missing.push(`${f}: ${r.status}`);
  }
  assert.deepEqual(missing, [], "files the page needs are not served");
  const js = await get("/mission/static/learn.mjs");
  assert.equal(js.headers.get("content-type"), "text/javascript; charset=utf-8");
  assert.equal((await get("/mission/static/learn.css")).headers.get("content-type"), "text/css; charset=utf-8");
  const memJs = await get("/mission/static/memory.mjs");
  assert.equal(memJs.status, 200);
  assert.equal(memJs.headers.get("content-type"), "text/javascript; charset=utf-8");
  const memCss = await get("/mission/static/memory.css");
  assert.equal(memCss.status, 200);
  assert.equal(memCss.headers.get("content-type"), "text/css; charset=utf-8");
  const op = await (await get("/mission/static/operate.html")).text();
  assert.match(op, /id="learn-slot-main"/, "the minion Operation page has the Watch me slot");
  assert.match(op, /id="memory-slot-main"/, "the minion Operation page has the Memory slot");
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
      res.writeHead(req.method === "POST" && req.headers["x-fail"] ? 500 : 200, { "Content-Type": "application/json" });
      res.end("{}");
      return true;
    },
  });
  open.push(h);
  const base = `http://127.0.0.1:${h.port}`;
  await fetch(`${base}/ops/stop`, { method: "POST", headers: { "x-fail": "1" } });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(approvals.messages()[0]!.approval.state, "pending", "a Stop that failed closes nothing");
  assert.equal((await fetch(`${base}/ops/stop`, { method: "POST" })).status, 200);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(approvals.messages()[0]!.approval.state, "cancelled");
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

test("R103: POST /mission/api/minion/open-app defaults to Kheira's own browser when real_browser is absent or false; real_browser true opens the real browser", async () => {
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

  // 1. Absent real_browser + paired -> Kheira's own browser, no note, no openTab
  const r1 = await post({ url: "https://example.com/" });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.opened_in, "trellis_browser");
  assert.equal("note" in j1, false);
  assert.equal(tabCalls.length, 0);

  // 2. R107: an Edge --app line is a browser app: on a minion it opens in the real browser even with real_browser absent
  const r2 = await post({ desktop_app: '"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" --app=https://gods-eye.example/' });
  assert.equal(r2.status, 200);
  const j2 = await r2.json();
  assert.equal(j2.opened_in, "real_browser");
  assert.equal(hostCalls.length, 1, "Kheira's own browser was not asked for the Edge line");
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

test("R198-0: every module the minion pages import is served", async () => {
  const { get } = await up();
  // Two script tags of minion-operate.html are broken already and stay out of scope: minion-terminal.mjs (no such file)
  // and context-meter.mjs (the file exists but is not in the whitelist; serving it would change what the page shows).
  const knownBroken = new Set(["minion-terminal.mjs", "context-meter.mjs"]);
  const base = "http://minion/mission/static/";
  const queue: Array<{ path: string; from: string }> = [];
  for (const page of ["minion-operate.html", "welcome.html", "join.html"]) {
    const html = fs.readFileSync(path.join(MISSION_STATIC_DIR, page), "utf8");
    const entries = [...html.matchAll(/<script type="module" src="([^"]+)"/g)].map((m) => m[1]!);
    assert.ok(entries.length > 0, `${page} has module scripts`);
    for (const src of entries) {
      const url = new URL(src, base);
      if (!knownBroken.has(path.posix.basename(url.pathname))) queue.push({ path: url.pathname, from: page });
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
    const code = body.replace(/^\s*(\/\/|\/\*|\*).*$/gm, ""); // an import named in a comment is not an import
    for (const m of code.matchAll(/(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["'](\.{1,2}\/[^"']+\.mjs)["']/g)) {
      queue.push({ path: new URL(m[1]!, new URL(next.path, base)).pathname, from: next.path });
    }
  }
  assert.deepEqual(notServed, []);
  for (const name of ["assist-panel.mjs", "talk-to.mjs", "chat-cards.mjs"]) {
    assert.ok(seen.has(`/mission/static/${name}`), `the pages import ${name}`);
  }
});
