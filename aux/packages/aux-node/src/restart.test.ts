import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRestartHttpHandler, createToolRestartBridge } from "./restart.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";
import { wireMinionPages } from "./wire_ui_minion.ts";
import { DEFAULT_AGENT_TOOLSETS } from "./skills_home.ts";

test("aux-node restart HTTP handler handles GET, POST, bad target, and probation 409", async (t) => {
  const calls: Array<{ method: string; params?: Record<string, unknown> }> = [];
  let probation = false;

  const handler = createRestartHttpHandler({
    role: "minion",
    coreCall: async (method, params) => {
      calls.push({ method, params });
      if (probation) {
        throw Object.assign(new Error("restart refused: upgrade probation is active"), { code: "E_CONFLICT" });
      }
      return { ok: true, target: params?.target, message: `Restarting ${params?.target}.` } as never;
    },
  });

  const srv = http.createServer((req, res) => {
    void handler(req, res).then((handled) => {
      if (!handled) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  t.Cleanup?.(() => srv.close());
  t.after(() => srv.close());
  const addr = srv.address() as { port: number };
  const base = `http://127.0.0.1:${addr.port}`;

  const g = await fetch(`${base}/ops/restart`);
  assert.equal(g.status, 200);
  assert.deepEqual(await g.json(), { ok: true, role: "minion" });

  const bad = await fetch(`${base}/ops/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "nope" }),
  });
  assert.equal(bad.status, 400);

  const ok = await fetch(`${base}/ops/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "aux" }),
  });
  assert.equal(ok.status, 200);
  assert.equal((await ok.json()).target, "aux");

  probation = true;
  const conf = await fetch(`${base}/ops/restart`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ target: "all" }),
  });
  assert.equal(conf.status, 409);
  assert.match((await conf.json()).message, /probation/);
  assert.equal(calls.length, 2);
});

test("createToolRestartBridge forwards to core node.restart", async () => {
  let seen: Record<string, unknown> | undefined;
  const bridge = createToolRestartBridge(async (_m, p) => {
    seen = p;
    return { ok: true, target: "all", message: "ok" } as never;
  });
  const res = await bridge({ target: "all", node: "m-1" });
  assert.equal(res.ok, true);
  assert.equal(seen?.target, "all");
  assert.equal(seen?.node, "m-1");
});

test("real wiring: wireUiOverlord, wireMinionPages, and DEFAULT_AGENT_TOOLSETS", async () => {
  assert.ok(DEFAULT_AGENT_TOOLSETS.includes("restart"));

  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const fakePort = {
    async call<T = unknown>(method: string, params?: Record<string, unknown>): Promise<T> {
      calls.push({ method, params: params ?? {} });
      if (method === "node.restart") {
        return { ok: true, target: String(params?.target ?? "aux"), message: "Restarting." } as T;
      }
      if (method === "fleet.status") {
        return { state: "connected", node_id: "mn-1", overlord: "ov-1" } as T;
      }
      return {} as T;
    },
    subscribe: () => () => {},
  };

  // 1. Overlord wireUiOverlord handles POST /ops/restart
  const tmpOv = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-r34-ov-"));
  const ovUi = wireUiOverlord({
    port: fakePort as never,
    append: async () => ({}),
    router: {},
    ledger: {},
    fleetStatus: async () => ({ node_id: "ov-1", nodes: [] }),
    config: {},
    stateDir: tmpOv,
    configDir: tmpOv,
    onError: () => {},
  });
  const ovSrv = http.createServer((req, res) => {
    void ovUi.http(req, res).then((handled) => {
      if (!handled) {
        res.statusCode = 404;
        res.end();
      }
    });
  });
  await new Promise<void>((r) => ovSrv.listen(0, "127.0.0.1", () => r()));
  try {
    const ovAddr = ovSrv.address() as { port: number };
    const ovRes = await fetch(`http://127.0.0.1:${ovAddr.port}/ops/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "aux", node: "mn-1" }),
    });
    assert.equal(ovRes.status, 200);
    assert.equal(calls.some((c) => c.method === "node.restart" && c.params.node === "mn-1"), true);
  } finally {
    await new Promise<void>((r) => ovSrv.close(() => r()));
    await ovUi();
    fs.rmSync(tmpOv, { recursive: true, force: true });
  }

  // 2. Minion wireMinionPages mounts POST /ops/restart and serves restart.mjs
  const tmpMn = fs.mkdtempSync(path.join(os.tmpdir(), "trellis-r34-mn-"));
  const cfgDir = path.join(tmpMn, "config");
  const stDir = path.join(tmpMn, "state");
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.mkdirSync(stDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const mn = await wireMinionPages({
    port: fakePort as never,
    configDir: cfgDir,
    stateDir: stDir,
    turns: async () => ({ listAgents: async () => [], turn: async () => ({ text: "", stop_reason: "end" }), cancel: async () => {}, steer: async () => {}, close: async () => {} }),
    onError: () => {},
  });
  assert.ok(mn, "wireMinionPages should start");
  try {
    const base = `http://${mn!.handle.host}:${mn!.handle.port}`;
    const jsRes = await fetch(`${base}/mission/static/restart.mjs`);
    assert.equal(jsRes.status, 200);
    const postRes = await fetch(`${base}/ops/restart`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target: "all" }),
    });
    assert.equal(postRes.status, 200);
    assert.equal(calls.some((c) => c.method === "node.restart" && c.params.target === "all"), true);
  } finally {
    await mn!.close();
    fs.rmSync(tmpMn, { recursive: true, force: true });
  }
});
