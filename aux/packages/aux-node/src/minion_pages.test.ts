// Minion page server tests (card T218): real sockets and files, no network beyond loopback.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { DEFAULT_MINION_PAGES_PORT, loadMinionPagesConfig, startMinionPages, type MinionPagesHandle } from "./minion_pages.ts";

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
