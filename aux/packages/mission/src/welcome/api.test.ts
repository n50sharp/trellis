import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createWelcome } from "./welcome.ts";
import { createFlow } from "./flow.ts";
import { handleWelcome } from "./api.ts";
import { createIsolationController } from "./isolation.ts";

test("GET/PUT welcome and GET flow over http", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => (await welcome.get()).done,
    setupComplete: () => welcome.setupComplete(),
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = { welcome, flow, owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const h = { "trellis-login": "ada", "content-type": "application/json" };
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "welcome");
    const body = JSON.stringify({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" });
    assert.equal((await fetch(`${base}/mission/api/welcome`, { method: "PUT", body })).status, 401);
    const un = await fetch(`${base}/mission/api/welcome`, { method: "PUT", body });
    assert.equal(((await un.json()) as { error: { code: string } }).error.code, "E_UNAUTHENTICATED");
    const put = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body });
    assert.equal(put.status, 200);
    const g = (await (await fetch(`${base}/mission/api/welcome`, { headers: h })).json()) as { done: boolean; name: string; providers: unknown[] };
    assert.deepEqual([g.done, g.name, g.providers.length], [true, "Ada", 5]);
    assert.equal((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json() as { step: string }).step, "mission");
    const bad = await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body: JSON.stringify({ name: "A", provider: "zz", model: "m" }) });
    assert.equal(bad.status, 400);
    assert.equal(((await bad.json()) as { error: { code: string } }).error.code, "E_BAD_REQUEST");
  } finally {
    srv.close();
  }
});

test("finish answers 409 until every step is done, then 200 and operate; reset needs the confirm word and keeps missions", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-finish-"));
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const world = { mission: null as string | null, team: { size: 0, joined: 0, invited: 0 }, online: 0 };
  const flow = createFlow({
    welcomeDone: async () => (await welcome.get()).done,
    setupComplete: () => welcome.setupComplete(),
    missionId: async () => world.mission,
    team: async () => world.team,
    machinesOnline: async () => world.online,
  });
  const deps = { welcome, flow, owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null) };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  const h = { "trellis-login": "ada", "content-type": "application/json" };
  const post = (p: string, body?: unknown, headers = h) => fetch(`${base}/mission/api/flow/${p}`, { method: "POST", headers, body: body === undefined ? undefined : JSON.stringify(body) });
  try {
    assert.equal((await post("finish", undefined, { "content-type": "application/json" })).status, 401);
    let r = await post("finish");
    assert.equal(r.status, 409);
    const err = (await r.json()) as { error: { code: string; message: string } };
    assert.equal(err.error.code, "E_CONFLICT");
    assert.match(err.error.message, /welcome/i);
    await fetch(`${base}/mission/api/welcome`, { method: "PUT", headers: h, body: JSON.stringify({ name: "Ada", provider: "nous", model: "deepseek/deepseek-v4-flash-0731" }) });
    assert.match(((await (await post("finish")).json()) as { error: { message: string } }).error.message, /mission/i);
    world.mission = "m1";
    assert.match(((await (await post("finish")).json()) as { error: { message: string } }).error.message, /team/i);
    world.team = { size: 2, joined: 0, invited: 1 };
    r = await post("finish");
    assert.equal(r.status, 200);
    const f = (await r.json()) as { step: string; setup_complete: boolean };
    assert.deepEqual([f.step, f.setup_complete], ["operate", true]);
    // finishing twice is fine; offline machines never send the owner back
    assert.equal((await post("finish")).status, 200);
    world.team = { size: 0, joined: 0, invited: 0 };
    assert.equal(((await (await fetch(`${base}/mission/api/flow`, { headers: h })).json()) as { step: string }).step, "operate");

    assert.equal((await post("reset", {})).status, 400);
    assert.equal((await post("reset", { confirm: "yes" })).status, 400);
    assert.equal((await post("reset", { confirm: "reset" }, { "content-type": "application/json" })).status, 401);
    r = await post("reset", { confirm: "reset" });
    assert.equal(r.status, 200);
    const g = (await r.json()) as { step: string; setup_complete: boolean; mission_id: string | null };
    assert.deepEqual([g.step, g.setup_complete, g.mission_id], ["welcome", false, "m1"]);
    assert.equal((await fetch(`${base}/mission/api/flow/finish`, { headers: h })).status, 404);
  } finally {
    srv.close();
  }
});

test("D7: GET /mission/api/welcome/models reconciles stale agent model when live list loads", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-api-d7-"));
  fs.mkdirSync(path.join(dir, "agents"), { recursive: true });
  fs.writeFileSync(path.join(dir, "agents", "overlord.toml"), `persona = "p"\nmodel = "Deepseek v4.1 flash"\n`);
  const welcome = createWelcome({ configDir: dir, stateDir: dir, agents: ["overlord"] });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = {
    welcome,
    flow,
    owner: () => "ada",
    models: {
      list: async () => ({
        provider: "nous",
        source: "live",
        fetched_at: "2026-11-28T00:00:00Z",
        message: "",
        models: [{ id: "deepseek/deepseek-v4-flash-0731", label: "DeepSeek V4 Flash", context_window: 1_000_000 }],
      }),
    },
  };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const res = await fetch(`${base}/mission/api/welcome/models?provider=nous`);
    assert.equal(res.status, 200);
    assert.match(fs.readFileSync(path.join(dir, "agents", "overlord.toml"), "utf8"), /deepseek\/deepseek-v4-flash-0731/);
  } finally {
    srv.close();
  }
});

test("R33 card 5: GET /mission/api/welcome reports isolation state and PUT /mission/api/welcome/isolation writes file + ledger", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "welcome-iso-"));
  const isoFile = path.join(dir, "trellis", "isolation");
  const ledgerEvents: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  let coreIsolation = "on";
  const isolation = createIsolationController({
    filePath: isoFile,
    coreCall: async (method, params) => {
      if (method === "core.hello") return { isolation: coreIsolation } as never;
      if (method === "ledger.append") {
        const evs = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
        ledgerEvents.push(...evs);
        return [{ event_id: "ev-1" }] as never;
      }
      throw new Error(`unexpected ${method}`);
    },
  });
  const welcome = createWelcome({ configDir: dir, stateDir: dir });
  const flow = createFlow({
    welcomeDone: async () => false,
    setupComplete: async () => false,
    missionId: async () => null,
    team: async () => ({ size: 0, joined: 0 }),
    machinesOnline: async () => 0,
  });
  const deps = {
    welcome,
    flow,
    isolation,
    owner: (r: http.IncomingMessage) => (typeof r.headers["trellis-login"] === "string" ? r.headers["trellis-login"] : null),
  };
  const srv = http.createServer(async (req, res) => {
    if (!(await handleWelcome(deps, req, res))) { res.writeHead(404); res.end(); }
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as { port: number }).port}`;
  try {
    const g1 = await (await fetch(`${base}/mission/api/welcome`)).json() as { isolation: { state: string; configured: string } };
    assert.deepEqual(g1.isolation, { state: "on", configured: "auto" });

    const unauth = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(unauth.status, 401);

    const put = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "trellis-login": "ada", "content-type": "application/json" },
      body: JSON.stringify({ mode: "off" }),
    });
    assert.equal(put.status, 200);
    const body = await put.json() as { state: string; configured: string; restart_required: boolean };
    assert.deepEqual(body, { state: "on", configured: "off", restart_required: true });
    assert.equal(fs.readFileSync(isoFile, "utf8").trim(), "off");
    assert.equal(ledgerEvents.length, 1);
    assert.equal(ledgerEvents[0]?.kind, "isolation.mode");
    assert.equal(ledgerEvents[0]?.payload.mode, "off");
    assert.equal(ledgerEvents[0]?.payload.by, "human:ada");

    coreIsolation = "unavailable";
    const conflict = await fetch(`${base}/mission/api/welcome/isolation`, {
      method: "PUT",
      headers: { "trellis-login": "ada", "content-type": "application/json" },
      body: JSON.stringify({ mode: "on" }),
    });
    assert.equal(conflict.status, 409);
  } finally {
    srv.close();
  }
});
