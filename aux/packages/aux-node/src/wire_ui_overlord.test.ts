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
