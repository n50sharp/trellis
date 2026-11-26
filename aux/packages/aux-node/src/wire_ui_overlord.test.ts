// T211 entry test: startMissions (overlord) with a fake core, a scripted turn and an in-memory fleet port drives the
// spec 015 welcome, flow, assist, team and terminal routes through wireUiOverlord.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { wireUiOverlord } from "./wire_ui_overlord.ts";

class Core implements MissionsCorePort {
  calls: Array<{ method: string; params: any }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  async hello() { return { role: "overlord" }; }
  async call<T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    switch (method) {
      case "core.hello": return { node_id: "ov.example.test" } as T;
      case "fleet.status": return { nodes: [{ node_id: "m1.example.test", role: "minion", state: "active" }], health: [] } as T;
      case "fleet.invites": return { invites: [] } as T;
      case "ledger.read": return { events: [] } as T;
      default: return {} as T;
    }
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) { this.subs.push({ kinds, cb }); return () => {}; }
  async ledgerAppend(events: Array<{ kind: string }>) { return events.map((_, i) => ({ event_id: `e${i}`, seq: i + 1, hash: "h" })); }
  async ledgerRead() { return []; }
  async ledgerReadImported() { return []; }
  async reply() {}
}

test("ui routes answer through startMissions (overlord)", async () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "t211-cfg-"));
  fs.mkdirSync(path.join(cfg, "agents"));
  fs.writeFileSync(path.join(cfg, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m-old"\ntoolsets = []\n');
  const core = new Core();
  const turn = async () => ({ text: '{"say":"hello","patch":null}' });
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, configDir: cfg, stateDir: cfg, runTurn: turn } as never)) as MissionsHandle;
  const server = http.createServer((req, res) => void h.http!(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    // the assistant profile exists, with the planner's model
    const prof = fs.readFileSync(path.join(cfg, "agents", "overlord-assist.toml"), "utf8");
    assert.ok(/model = "m-old"/.test(prof) && /toolsets = \[\]/.test(prof), prof);

    const flow = (await (await fetch(`${base}/flow`, { headers: H })).json()) as any;
    assert.equal(flow.step, "welcome", JSON.stringify(flow));
    assert.equal(flow.machines_online, 1);

    const w = await fetch(`${base}/welcome`, { headers: H });
    assert.equal(w.status, 200);
    const wb = (await w.json()) as any;
    assert.ok(wb.providers.length > 0);
    const pr = wb.providers[0];
    const put = await fetch(`${base}/welcome`, { method: "PUT", headers: H, body: JSON.stringify({ name: "Alice", provider: pr.id, model: pr.models[0].id }) });
    assert.equal(put.status, 200, await put.clone().text());
    assert.equal(((await (await fetch(`${base}/flow`, { headers: H })).json()) as any).welcome_done, true);

    const as = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "team", text: "hi" }) });
    assert.equal(as.status, 200, await as.clone().text());
    assert.equal(((await as.json()) as any).say, "hello");

    const tp = await fetch(`${base}/team`, { method: "PUT", headers: H, body: JSON.stringify({ members: [{ name: "a" }] }) });
    assert.equal(tp.status, 200);
    assert.equal(((await (await fetch(`${base}/team`, { headers: H })).json()) as any).size, 1);

    const q = (await (await fetch(`${base}/terminal`, { method: "POST", headers: H, body: JSON.stringify({ node: "m1.example.test", command: "ls" }) })).json()) as any;
    assert.equal(q.state, "awaiting_approval");
    const d = (await (await fetch(`${base}/terminal/${q.request_id}/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) })).json()) as any;
    assert.equal(d.state, "running");
    assert.ok(core.calls.some((c) => c.method === "fleet.send" && c.params.kind === "terminal.run" && c.params.to === "m1.example.test" && c.params.payload.request_id === q.request_id));
    const sub = core.subs.find((s) => s.kinds.includes("terminal.out"));
    assert.ok(sub, "subscribed to terminal.out");
    sub!.cb({ from: "m1.example.test", envelope: { kind: "terminal.out", payload: { request_id: q.request_id, exit_code: 0, output: "ok", decision: "allow" } } });
    const rows = (await (await fetch(`${base}/terminal`, { headers: H })).json()) as any;
    assert.equal(rows.rows[0].state, "done");
  } finally {
    server.close();
    await h.close();
  }
});

test("a service that throws at start leaves the others answering", async () => {
  const core = new Core();
  const errors: unknown[] = [];
  const bad = fs.mkdtempSync(path.join(os.tmpdir(), "t211-bad-"));
  const stateFile = path.join(bad, "not-a-dir");
  fs.writeFileSync(stateFile, "x"); // a file where the state dir should be: welcome's profile/state paths fail, team still mounts
  const ui = wireUiOverlord({ port: core, append: async () => [], router: {}, ledger: core, fleetStatus: async () => ({ nodes: [] }), config: {}, onError: (e) => errors.push(e), configDir: stateFile, stateDir: stateFile });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  try {
    const r = await fetch(`${base}/terminal`, { headers: { "Trellis-Login": "alice" } });
    assert.equal(r.status, 200);
    assert.ok(errors.length >= 1);
  } finally {
    server.close();
    await ui();
  }
});

test("finish and reset through the wired chain; setup_complete survives a restart; router carries the page gate port", async () => {
  const core = new Core();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t216-"));
  fs.mkdirSync(path.join(dir, "agents"));
  fs.writeFileSync(path.join(dir, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m-old"\ntoolsets = []\n');
  const missions = [{ mission_id: "m1" }];
  const router: { listMissions: () => unknown; welcome?: { flow: { get(l: string): Promise<{ step: string }> } } } = { listMissions: () => missions };
  const boot = () => {
    const errors: unknown[] = [];
    const ui = wireUiOverlord({ port: core, append: async () => [], router, ledger: core, fleetStatus: async () => ({ nodes: [{ node_id: "n_abcdefghij1", role: "minion", state: "active" }] }), config: {}, onError: (e) => errors.push(e), configDir: dir, stateDir: dir });
    const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
    return { ui, server, errors };
  };
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  let { ui, server, errors } = boot();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  let base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  try {
    assert.deepEqual(errors, []);
    assert.ok(router.welcome, "service.welcome is set so routes.ts can gate the pages");
    assert.equal((await router.welcome!.flow.get("alice")).step, "welcome");
    const post = (p: string, body?: unknown) => fetch(`${base}/flow/${p}`, { method: "POST", headers: H, body: body === undefined ? undefined : JSON.stringify(body) });
    assert.equal((await post("finish")).status, 409);
    const wb = (await (await fetch(`${base}/welcome`, { headers: H })).json()) as any;
    await fetch(`${base}/welcome`, { method: "PUT", headers: H, body: JSON.stringify({ name: "Alice", provider: wb.providers[0].id, model: wb.providers[0].models[0].id }) });
    // a team with nobody invited or joined is refused with the reason in plain words
    await fetch(`${base}/team`, { method: "PUT", headers: H, body: JSON.stringify({ members: [{ name: "a" }] }) });
    const refused = await post("finish");
    assert.equal(refused.status, 409);
    assert.match(((await refused.json()) as any).error.message, /team/i);
    // a joined member (node known to the fleet) lets Finish through
    await fetch(`${base}/team`, { method: "PUT", headers: H, body: JSON.stringify({ members: [{ name: "a", node_id: "n_abcdefghij1" }] }) });
    const team = (await (await fetch(`${base}/team`, { headers: H })).json()) as any;
    assert.equal(team.members[0].state, "joined", JSON.stringify(team));
    const fin = await post("finish");
    assert.equal(fin.status, 200, await fin.clone().text());
    assert.equal(((await fin.json()) as any).step, "operate");
  } finally {
    server.close();
    await ui();
  }
  // restart: a new wiring on the same dir reads setup_complete from the file
  ({ ui, server, errors } = boot());
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  try {
    const f = (await (await fetch(`${base}/flow`, { headers: H })).json()) as any;
    assert.deepEqual([f.step, f.setup_complete, f.role], ["operate", true, "overlord"]);
    assert.equal((await fetch(`${base}/flow/reset`, { method: "POST", headers: H, body: "{}" })).status, 400);
    const r = (await (await fetch(`${base}/flow/reset`, { method: "POST", headers: H, body: JSON.stringify({ confirm: "reset" }) })).json()) as any;
    assert.deepEqual([r.step, r.setup_complete, r.mission_id], ["welcome", false, "m1"]);
    assert.equal((await router.listMissions() as unknown[]).length, 1, "missions kept");
  } finally {
    server.close();
    await ui();
  }
});

// Real fleet.status of an overlord (core fleetd.Status, schema/v1/core-api.json): nodes[] = registry.Node (no role field),
// health[] = heartbeat.NodeState {node_id, state: healthy|unhealthy, last_seen, missed, info}.
const node = (id: string) => ({ node_id: id, tailnet_node_key: "nodekey:x", node_pub: "pub", host: id, os: "linux", state: "active", added_at: "2026-11-26T00:00:00Z", last_seen: "2026-11-26T00:00:00Z" });
const beat = (id: string, state: string) => ({ node_id: id, state, last_seen: "2026-11-26T00:00:00Z", missed: state === "healthy" ? 0 : 3, info: { core_version: "0.9.4", aux_version: "0.9.4", restarts: 0, probation: false } });

async function onlineFor(fleetStatus: () => Promise<unknown>): Promise<number> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mo-"));
  const ui = wireUiOverlord({ port: new Core(), append: async () => [], router: { listMissions: () => [] }, ledger: new Core(), fleetStatus, config: {}, onError: () => {}, configDir: dir, stateDir: dir });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const f = (await (await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/flow`, { headers: { "Trellis-Login": "alice" } })).json()) as any;
    return f.machines_online;
  } finally { server.close(); await ui(); }
}

test("machines_online counts linked minions from the real fleet.status shape", async () => {
  const two = { role: "overlord", state: "active", link: "up", epoch: 1, nodes: [node("n_a"), node("n_b")], health: [beat("n_a", "healthy"), beat("n_b", "healthy")] };
  assert.equal(await onlineFor(async () => two), 2);
  const oneDown = { ...two, health: [beat("n_a", "healthy"), beat("n_b", "unhealthy")] };
  assert.equal(await onlineFor(async () => oneDown), 1);
});

test("machines_online: a fleet.status error answers 0 and warns once", async () => {
  const warns: string[] = [];
  const orig = console.warn;
  console.warn = (...a: unknown[]) => { warns.push(a.join(" ")); };
  try {
    assert.equal(await onlineFor(async () => { throw new Error("core down"); }), 0);
  } finally { console.warn = orig; }
  assert.equal(warns.filter((w) => w.includes("fleet.status failed")).length, 1, warns.join("|"));
});
