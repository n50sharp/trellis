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
  const prompts: string[] = [];
  const turn = async (a: { prompt: string }) => (prompts.push(a.prompt), { text: '{"say":"hello","patch":null}' });
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, configDir: cfg, stateDir: cfg, runTurn: turn } as never)) as MissionsHandle;
  const server = http.createServer((req, res) => void h.http!(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    // the assistant profile exists, with the planner's model
    const prof = fs.readFileSync(path.join(cfg, "agents", "overlord-assist.toml"), "utf8");
    assert.ok(/model = "m-old"/.test(prof) && /toolsets = \["memory", "history", "pane", "skills"/.test(prof), prof);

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
    assert.equal(((await as.json()) as any).say, "Alice: hello");

    // the Operation page sends the canvas panes with the chat turn; the assist prompt names the app on screen
    const ctx = { main_canvas: { node_id: "ryzen", pane_id: "p-77", url: "http://mc.test/", title: "Mission Control" }, second_canvas: null };
    const op = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click Agents", mission_id: "m1", context: ctx }) });
    assert.equal(op.status, 200, await op.clone().text());
    assert.match(prompts[prompts.length - 1]!, /The app on screen in the main canvas is Mission Control \(http:\/\/mc\.test\/\) on ryzen, pane p-77/);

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

// Owner "Open app..." (card t_da4bf081): POST /mission/api/missions/:id/open-app through the wired chain. The minion's answer comes
// back as terminal.out {request_id, open_app_result}; the audit row is a pane_opened event; an offline machine is 409.
test("open-app: asks the minion over fleet.send, answers {pane_id,node_id,url}, audits, scopes the permit, 409 offline", async () => {
  class OpenCore extends Core {
    sent: any[] = [];
    reply: ((req: any) => any) | null = null;
    async call<T>(method: string, params?: any): Promise<T> {
      if (method === "fleet.send") {
        this.sent.push(params);
        const out = this.reply?.(params);
        if (out) queueMicrotask(() => { for (const s of this.subs.filter((x) => x.kinds.includes("terminal.out"))) s.cb({ from: params.to, envelope: { kind: "terminal.out", payload: { request_id: params.payload.request_id, ...out } } }); });
        return {} as T;
      }
      return super.call<T>(method, params);
    }
  }
  const core = new OpenCore();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openapp-wire-"));
  const events: any[] = [];
  let status: any = { nodes: [node("m1.example.test"), node("m2.example.test")], health: [beat("m1.example.test", "healthy"), beat("m2.example.test", "unhealthy")] };
  const ui = wireUiOverlord({ port: core, append: async (e) => { events.push(...e); return []; }, router: { listMissions: () => [{ mission_id: "mis1", apps: [{ app_id: "w", name: "wiki", source: "web", origin: "http://wiki.lan:3000" }] }] }, ledger: core, fleetStatus: async () => status, config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, openAppTimeoutMs: 300 });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const post = async (body: unknown) => { const r = await fetch(`${base}/open-app`, { method: "POST", headers: H, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  try {
    core.reply = () => ({ open_app_result: { pane_id: "p-77", url: "http://wiki.lan:3000/" } });
    const ok = await post({ node_id: "m1.example.test", url: "http://wiki.lan:3000/" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { pane_id: "p-77", node_id: "m1.example.test", url: "http://wiki.lan:3000/", title: "http://wiki.lan:3000/", source: "owner_open_app", opened_by: "alice" });
    const s = core.sent[0];
    assert.deepEqual([s.kind, s.to, s.payload.open_app.url, s.payload.open_app.mission_id, s.payload.open_app.by], ["terminal.run", "m1.example.test", "http://wiki.lan:3000/", "mis1", "alice"]);
    assert.equal(events[0].kind, "pane_opened");
    assert.equal(events[0].payload.machine, "m1.example.test");
    // the core rejects a terminal.run payload without the schema's required fields (found live: every Open app answered 504)
    const schema = JSON.parse(fs.readFileSync(new URL("../../../../core/internal/fleet/schema/payloads/terminal.run.json", import.meta.url), "utf8")) as { required: string[] };
    for (const r of schema.required) assert.ok(s.payload[r] !== undefined && s.payload[r] !== "", `terminal.run payload lacks required ${r}`);
    assert.equal(s.payload.approved_by, "human:alice");

    // the overlord itself: no pane capability wired -> plain 409 naming what is missing, nothing sent
    const sentBefore = core.sent.length;
    status = { ...status, node_id: "ov.example.test" };
    const ov = await post({ node_id: "ov.example.test", url: "http://wiki.lan:3000/" });
    assert.equal(ov.status, 409, JSON.stringify(ov.body));
    assert.equal(ov.body.error.code, "E_PANE_UNAVAILABLE");
    assert.match(ov.body.error.message, /no browser pane configured/);
    assert.equal(core.sent.length, sentBefore);
    status = { nodes: status.nodes, health: status.health };
    // real fleet.status has no top-level node_id: GET /machines then lists the overlord as "overlord" and the picker sends that
    const ov2 = await post({ node_id: "overlord", url: "http://wiki.lan:3000/" });
    assert.equal(ov2.status, 409, JSON.stringify(ov2.body));
    assert.equal(core.sent.length, sentBefore);

    // a new host: refused until ticked, then permitted for this mission+machine only, stored in the state dir
    assert.equal((await post({ node_id: "m1.example.test", url: "http://new.lan:5000/" })).body.error.code, "E_APPROVAL_REQUIRED");
    assert.equal(core.sent.length, 1);
    core.reply = () => ({ open_app_result: { pane_id: "p-78" } });
    assert.equal((await post({ node_id: "m1.example.test", url: "http://new.lan:5000/", allow: true })).status, 200);
    const stored = JSON.parse(fs.readFileSync(path.join(dir, "open-app-permits.json"), "utf8"));
    assert.deepEqual(stored.map((p: any) => [p.mission_id, p.node_id, p.host, p.by]), [["mis1", "m1.example.test", "new.lan:5000", "alice"]]);

    // the machine's own error text passes through
    core.reply = () => ({ open_app_result: { error: { code: "E_PANE_LAUNCH", message: "windows: chrome would not start" } } });
    const bad = await post({ node_id: "m1.example.test", url: "http://wiki.lan:3000/" });
    assert.equal(bad.status, 502);
    assert.equal(bad.body.error.message, "windows: chrome would not start");

    // offline (unhealthy session) is 409 and nothing is sent
    const before = core.sent.length;
    const off = await post({ node_id: "m2.example.test", url: "http://wiki.lan:3000/" });
    assert.equal(off.status, 409);
    assert.equal(off.body.error.code, "E_CONFLICT");
    assert.equal(core.sent.length, before);

    // a machine that never answers: 504 after the timeout
    core.reply = null;
    assert.equal((await post({ node_id: "m1.example.test", url: "http://wiki.lan:3000/" })).status, 504);
    // an answer from another node is ignored: still 504
    core.reply = null;
    const subs = core.subs.filter((x) => x.kinds.includes("terminal.out"));
    const p = post({ node_id: "m1.example.test", url: "http://wiki.lan:3000/" });
    await new Promise((r) => setTimeout(r, 30));
    const rid = core.sent[core.sent.length - 1].payload.request_id;
    for (const sub of subs) sub.cb({ from: "evil.example.test", envelope: { kind: "terminal.out", payload: { request_id: rid, open_app_result: { pane_id: "p-x" } } } });
    assert.equal((await p).status, 504);
  } finally {
    server.close();
    await ui();
  }
});

// Card t_b0b0a212: with a pane controller on the overlord, an overlord-id open goes to it (not fleet.send), is allowed and audited as for a minion.
test("open-app: the main machine opens on the overlord's own pane controller, not over the fleet", async () => {
  const core = new Core();
  const sent: any[] = [];
  const realCall = core.call.bind(core);
  core.call = (async (m: string, p?: any) => { if (m === "fleet.send") sent.push(p); return realCall(m, p); }) as typeof core.call;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openapp-local-"));
  const events: any[] = [];
  const opened: any[] = [];
  const panes = { open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-ov-1" } }; }, close: async () => {} };
  const ui = wireUiOverlord({ port: core, append: async (e) => { events.push(...e); return []; }, router: { listMissions: () => [{ mission_id: "mis1", apps: [] }] }, ledger: core, fleetStatus: async () => ({ node_id: "ov.example.test", host: "Ngom-RYZEN5800", nodes: [] }), config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, localPanes: panes });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  const post = async (body: unknown) => { const r = await fetch(`${base}/open-app`, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
  try {
    assert.equal((await post({ node_id: "ov.example.test", url: "http://new.lan:5000/" })).body.error.code, "E_APPROVAL_REQUIRED");
    const ok = await post({ node_id: "ov.example.test", url: "http://new.lan:5000/", allow: true });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { pane_id: "p-ov-1", node_id: "ov.example.test", url: "http://new.lan:5000/", title: "new.lan", source: "owner_open_app", opened_by: "alice" });
    assert.equal(sent.length, 0, "no fleet.send");
    assert.deepEqual([opened[0].url, opened[0].stamp.mission_id, opened[0].stamp.opened_by, opened[0].stamp.source], ["http://new.lan:5000/", "mis1", "alice", "owner_open_app"]);
    assert.equal(events[0].kind, "pane_opened");
    assert.equal(events[0].payload.machine, "Ngom-RYZEN5800");
    const stored = JSON.parse(fs.readFileSync(path.join(dir, "open-app-permits.json"), "utf8"));
    assert.deepEqual(stored.map((p: any) => [p.node_id, p.host]), [["ov.example.test", "new.lan:5000"]]);
    // a controller failure keeps its own words
    panes.open = async () => { throw Object.assign(new Error("chromium not found"), { code: "E_PANE_LAUNCH" }); };
    const bad = await post({ node_id: "ov.example.test", url: "http://new.lan:5000/" });
    assert.equal(bad.status, 502);
    assert.equal(bad.body.error.code, "E_PANE_LAUNCH");
    assert.equal(bad.body.error.message, "chromium not found");
  } finally { await new Promise<void>((r) => server.close(() => r())); await ui(); }
});

// Prototype open mode (card t_281b2e99): prototypeOpen drops the allow step on the wired chain; TRELLIS_PROTOTYPE_OPEN=1 is the default source.
test("open-app: prototype open mode opens an unlisted address with no allow and stores no permit", async () => {
  const core = new Core();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openapp-proto-"));
  const opened: any[] = [];
  const panes = { open: async (p: any) => { opened.push(p); return { pane: { pane_id: "p-ov-2" } }; }, close: async () => {} };
  const ui = wireUiOverlord({ port: core, append: async () => [], router: { listMissions: () => [{ mission_id: "mis1", apps: [] }] }, ledger: core, fleetStatus: async () => ({ node_id: "ov.example.test", host: "Ngom-RYZEN5800", nodes: [] }), config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, localPanes: panes, prototypeOpen: true });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  try {
    const r = await fetch(`${base}/open-app`, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify({ node_id: "ov.example.test", url: "http://127.0.0.1:8092/" }) });
    assert.equal(r.status, 200, await r.clone().text());
    assert.equal(opened[0].url, "http://127.0.0.1:8092/");
    assert.equal(fs.existsSync(path.join(dir, "open-app-permits.json")), false, "no permit written");
  } finally { await new Promise<void>((r) => server.close(() => r())); await ui(); }
});

// Live finding 26 Nov: the picker sends the literal "overlord" for the main machine, the answer echoed it, and the Operation page embedded
// /canvas/?pane=overlord%00<pane>: the canvas watched a node nobody has (the core's own id, core.hello node_id, is what its live
// service stamps on local panes) and the frame stayed empty. The answer must carry the real id.
test("open-app: the main machine answers with its real node id, not the picker's 'overlord' literal", async () => {
  const core = new Core();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "openapp-selfid-"));
  const panes = { open: async () => ({ pane: { pane_id: "p-ov-3" } }), close: async () => {} };
  const ui = wireUiOverlord({ port: core, append: async () => [], router: { listMissions: () => [{ mission_id: "mis1", apps: [] }] }, ledger: core, fleetStatus: async () => ({ host: "Ngom-RYZEN5800", nodes: [] }), config: {}, onError: (e) => { throw e; }, configDir: dir, stateDir: dir, localPanes: panes, prototypeOpen: true });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/missions/mis1`;
  try {
    const post = async (path: string, body: unknown) => { const r = await fetch(`${base}/${path}`, { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify(body) }); return { status: r.status, body: (await r.json()) as any }; };
    const ok = await post("open-app", { node_id: "overlord", url: "https://www.google.com/" });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.deepEqual(ok.body, { pane_id: "p-ov-3", node_id: "ov.example.test", url: "https://www.google.com/", title: "www.google.com", source: "owner_open_app", opened_by: "alice" });
    // the page closes with the id it was given
    assert.equal((await post("close-app", { node_id: "ov.example.test", pane_id: "p-ov-3" })).status, 200);
  } finally { await new Promise<void>((r) => server.close(() => r())); await ui(); }
});

// card t_9ecd4077: Agent Chat (/mission/api/assist) acts on the canvas panes, local and minion
test("assist pane_act: the main machine's pane reaches the local controller; a minion's pane rides terminal.run and its terminal.out answers", async () => {
  const core = new Core();
  const acts: unknown[][] = [];
  const localPanes = { async snapshot() { return { text: "page" }; }, async act(...a: unknown[]) { acts.push(a); return { ok: true, step: 1, kind: "click", summary: "clicked e5" }; } };
  const replies = [
    { say: "Clicking here.", patch: null, pane_act: { node: "ov.example.test", pane_id: "pL", kind: "click", ref: "e5" } },
    { say: "Clicked it.", patch: null }, // the loop hands the click's result back; the agent ends with a plain answer
    { say: "Clicked it.", patch: null }, // D12: the answer after the one fresh read of the pane
    { say: "Reading there.", patch: null, pane_act: { node: "m1.example.test", pane_id: "pM", kind: "snapshot" } },
    { say: "The minion page lists Missions.", patch: null },
  ];
  const turn = async () => ({ text: JSON.stringify(replies.shift()) });
  const ui = wireUiOverlord({ port: core, append: async () => [], router: {}, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: turn as never, localPanes: localPanes as never });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (text: string) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text, canvas: [{ node: "m1.example.test", pane_id: "pM" }] }) })).json()) as any;
  try {
    const a = await ask("click it");
    assert.equal(acts.length, 1);
    assert.deepEqual(acts[0], ["pL", "overlord", { kind: "click", ref: "e5" }, undefined]);
    assert.match(a.say, /^Trellis: Clicked it\.[\s\S]*Done: click on ov\.example\.test\. step 1 click: clicked e5/);
    assert.equal(core.calls.some((c) => c.method === "fleet.send"), false);

    const pending = ask("read the minion page");
    for (let i = 0; i < 50 && !core.calls.some((c) => c.method === "fleet.send"); i++) await new Promise((r) => setTimeout(r, 10));
    const sent = core.calls.find((c) => c.method === "fleet.send")!;
    assert.equal(sent.params.kind, "terminal.run");
    assert.equal(sent.params.to, "m1.example.test");
    assert.deepEqual(sent.params.payload.pane_op, { pane_id: "pM", kind: "snapshot" });
    assert.equal(sent.params.payload.command, "pane_op");
    const answer = { request_id: sent.params.payload.request_id, exit_code: 0, output: "", truncated: false, decision: "permit", pane_op_result: { text: "[e1] Missions link" } };
    for (const s of core.subs) if (s.kinds.includes("terminal.out")) s.cb({ from: "m1.example.test", envelope: { kind: "terminal.out", payload: answer } } as never);
    const b = await pending;
    assert.match(b.say, /^Trellis: The minion page lists Missions\.[\s\S]*Done: snapshot on m1\.example\.test\./); // a snapshot is told as done; its page text went to the agent
  } finally {
    server.close();
    await ui.close?.();
  }
});

test("R27: GET /mission/api/welcome/models lists the live Nous models, falls back with a message, refresh needs the owner, no key leaves the node", async () => {
  const core = new Core();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r27-wire-"));
  fs.mkdirSync(path.join(dir, "agents"));
  fs.writeFileSync(path.join(dir, "agents", "overlord.toml"), 'persona = "p"\nrole = "overlord"\nmodel = "m-old"\ntoolsets = []\n');
  const KEY = "sk-nous-SECRET-KEY-123";
  let up = true;
  const gets: string[] = [];
  const ui = wireUiOverlord({
    port: core, append: async () => [], router: {}, ledger: core, fleetStatus: async () => ({ nodes: [] }), config: {}, onError: () => {}, configDir: dir, stateDir: dir,
    modelsGet: async (p) => { gets.push(p); return up ? { status: 200, body: JSON.stringify({ data: [{ id: "x/one", context_length: 200000 }, { id: "x/two", max_output_tokens: 4096 }, { id: "x/three" }] }) } : { status: 401, body: KEY }; },
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "Trellis-Login": "alice", "Content-Type": "application/json" };
  try {
    const a = await (await fetch(`${base}/welcome/models?provider=nous`, { headers: H })).json() as any;
    assert.equal(a.source, "live");
    assert.deepEqual(a.models.map((m: any) => m.id), ["x/one", "x/two", "x/three"]);
    assert.equal(a.models[0].context_window, 200000);
    assert.equal("context_window" in a.models[2], false);
    // choosing a live model writes its reported limit into models.toml, and 8192 / 128000 only where none was reported
    const put = await fetch(`${base}/welcome`, { method: "PUT", headers: H, body: JSON.stringify({ name: "A", provider: "nous", model: "x/one" }) });
    assert.equal(put.status, 200);
    assert.match(fs.readFileSync(path.join(dir, "models.toml"), "utf8"), /context_window = 200000/);
    // refresh without a login is refused and makes no upstream call
    const n = gets.length;
    const noLogin = await fetch(`${base}/welcome/models?provider=nous&refresh=1`);
    assert.equal(noLogin.status, 401);
    assert.equal(gets.length, n);
    up = false;
    const b = await (await fetch(`${base}/welcome/models?provider=nous&refresh=1`, { headers: H })).json() as any;
    assert.equal(b.source, "cache");
    assert.match(b.message, /could not refresh/i);
    assert.ok(!JSON.stringify(b).includes(KEY));
    const c = await (await fetch(`${base}/welcome/models?provider=openrouter&refresh=1`, { headers: H })).json() as any;
    assert.equal(c.source, "builtin");
    assert.ok(c.message.length > 0);
    assert.ok(!JSON.stringify(c).includes(KEY));
    assert.equal((await fetch(`${base}/welcome/models?provider=nope`, { headers: H })).status, 400);
  } finally {
    server.close();
    await ui.close?.();
  }
});

test("R27: startMissions carries ctx.core.endpoint to the model list (real unix socket, no injected fetch)", async () => {
  const cfg = fs.mkdtempSync(path.join(os.tmpdir(), "r27-cfg-"));
  const sock = path.join(cfg, "core.sock");
  const seen: string[] = [];
  const egress = http.createServer((req, res) => {
    seen.push(String(req.url));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: "nous/live-a", context_length: 65536 }, { id: "nous/live-b" }] }));
  });
  await new Promise<void>((r) => egress.listen(sock, r));
  const h = (await startMissions({ core: { endpoint: sock } as never, missionsCore: new Core(), pollMs: 60_000, configDir: cfg, stateDir: cfg, runTurn: async () => ({ text: "{}" }) } as never)) as MissionsHandle;
  const server = http.createServer((req, res) => void h.http!(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  try {
    const r = (await (await fetch(`${base}/welcome/models?provider=nous&refresh=1`, { headers: { "Trellis-Login": "alice" } })).json()) as any;
    assert.equal(r.source, "live", JSON.stringify(r));
    assert.deepEqual(r.models.map((m: any) => m.id), ["nous/live-a", "nous/live-b"]);
    assert.deepEqual(seen, ["/egress/nous/v1/models"]);
  } finally {
    server.close();
    egress.close();
    await (h as any).close?.();
  }
});

test("D5: wireUiOverlord binds the node's context meter on the mission service (routes.ts reads service.contextMeter)", async () => {
  const { createContextMeter } = await import("../../mission/src/web/context_meter.ts");
  const meter = createContextMeter();
  meter.report({ agent: "overlord", session_id: "s1", used: 9, budget: 70, window: 100, model: "m" });
  const router: { listMissions: () => unknown; contextMeter?: { usage(k: string): unknown } } = { listMissions: () => [] };
  const ui = wireUiOverlord({ port: new Core(), append: async () => [], router, ledger: {}, fleetStatus: async () => ({}), config: {}, onError() {}, contextMeter: meter });
  try {
    assert.equal(router.contextMeter, meter);
    assert.deepEqual(await router.contextMeter!.usage("anything"), { used: 9, budget: 70, window: 100, model: "m" });
  } finally {
    await ui();
  }
});

test("R38: the terminal lists the agents' tool calls from the ledger and Approve resolves the Agent Chat approval", async () => {
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const events = [
    { seq: 1, kind: "tool_call", agent_id: "worker", session_id: "mission-m1", turn_id: "t1", ts: "2026-11-28T10:00:00Z", payload: { tool_call_id: "c1", tool: "bash", args: { command: "ls", token: "sekret-value" } } },
    { seq: 2, kind: "approval_requested", agent_id: "worker", session_id: "mission-m1", turn_id: "t1", payload: { request_id: "ap-1" } },
  ];
  class FeedCore extends Core {
    override async call<T>(method: string, params?: any): Promise<T> {
      if (method === "ledger.read") return { events: events.filter((e) => e.seq >= params.from_seq) } as T;
      return super.call<T>(method, params);
    }
  }
  const decided: Array<[string, string]> = [];
  const approvals = createChatApprovals({ decide: async (id, d) => void decided.push([id, d]) });
  approvals.notice({ request_id: "ap-1", state: "pending", pane_id: "p", step: 1, kind: "click", label: "x", summary: "run ls", wait_ms: 60000, deadline: Date.now() + 60000 });
  const ui = wireUiOverlord({ port: new FeedCore(), append: async () => [], router: {}, ledger: {}, fleetStatus: async () => ({}), config: {}, onError() {}, approvals });
  const srv = http.createServer((req, res) => { void ui.http(req, res).then((h) => { if (!h) { res.writeHead(404); res.end(); } }); });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as import("node:net").AddressInfo).port}/mission/api/terminal/calls`;
  const H = { "content-type": "application/json", "trellis-login": "owner" };
  try {
    const l = (await (await fetch(base, { headers: H })).json()) as any;
    assert.equal(l.calls.length, 1);
    assert.equal(l.calls[0].state, "waiting");
    assert.ok(!JSON.stringify(l).includes("sekret-value"));
    const d = await fetch(`${base}/c1/decide`, { method: "POST", headers: H, body: JSON.stringify({ decision: "approve" }) });
    assert.equal(d.status, 200);
    assert.deepEqual(decided, [["ap-1", "approve"]]);
    assert.equal(approvals.messages()[0]!.approval.state, "approved"); // the same approval Agent Chat lists
  } finally {
    srv.close();
    await ui();
  }
});

// card t_d3f3a87c (R49 + R55) rework: the REAL overlord UI wiring and the REAL minion UI wiring, joined by a fake fleet port only.
test("Agent Chat: Talk-to lists the online machine's agent, a message runs a turn on the minion and its reply comes back; offline is a plain line; the mission agent carries the mission context and can tell a machine", async () => {
  const { wireUiMinion } = await import("./wire_ui_minion.ts");
  const core = new Core();
  let nodes: any[] = [{ node_id: "m1.example.test", state: "active" }, { node_id: "old.example.test", state: "active" }];
  let health: any[] = [{ node_id: "old.example.test", state: "unhealthy" }];
  core.call = async function <T>(method: string, params?: any): Promise<T> {
    this.calls.push({ method, params });
    if (method === "fleet.status") return { nodes, health } as T;
    if (method === "core.hello") return { node_id: "ov.example.test" } as T;
    if (method === "fleet.send" && params.kind === "terminal.run") { for (const s of minionSubs) s.cb({ from: "ov.example.test", envelope: { kind: "terminal.run", payload: params.payload } } as never); }
    return {} as T;
  } as never;
  const minionSubs: Array<{ cb: (d: FleetDelivery) => void }> = [];
  const minionTurns: Array<{ agent: string; prompt: string; session_id: string }> = [];
  const minionPort = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: any) {
      if (method === "fleet.send") for (const s of core.subs) if (s.kinds.includes(params.kind)) s.cb({ from: "m1.example.test", envelope: { kind: params.kind, payload: params.payload } } as never);
      return {};
    },
    subscribe(_k: string[], cb: (d: FleetDelivery) => void) { minionSubs.push({ cb }); return () => {}; },
    async ledgerAppend() { return []; },
    async reply() {},
  };
  const unMinion = wireUiMinion({ port: minionPort as never, agent: async () => "minion-agent", onError: (e) => { throw e; }, chatTurn: async (r) => (minionTurns.push(r), "The disk is 40% full.") });
  const overlordPrompts: string[] = [];
  const replies: string[] = [
    JSON.stringify({ say: "Asking the machine.", tell_machine: { machine: "m1.example.test", text: "check disk" } }),
    JSON.stringify({ say: "The machine says the disk is fine." }),
  ];
  const turn = async (a: { prompt: string }) => (overlordPrompts.push(a.prompt), { text: replies.shift() ?? '{"say":"ok","patch":null}' });
  const router = { selection: { get: () => ({ id: "M1", name: "Ship it" }) }, missionStatus: () => ({ task_states: [{ task_id: "T9", state: "running", block_reason: null }], findings: [{ task_id: "T9", text: "disk is at 40 percent" }] }), getPlan: async () => ({ mission: { mission_id: "M1", name: "Ship it", state: "running", objective: "Ship the demo to Berlin", sub_objectives: ["pack the box"], apps: [], success_criteria: [] }, plan: { steps: [{ step_no: 1, instruction: "check the disk", assignee: "m1.example.test" }] } }) };
  const ui = wireUiOverlord({ port: core, append: async () => [], router, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: turn as never });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (body: object) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", ...body }) })).json()) as any;
  try {
    const t = (await (await fetch(`${base}/assist/talk?mission_id=M1`, { headers: H })).json()) as any;
    assert.deepEqual(t.targets.map((x: any) => x.to), ["mission", "machine:ov.example.test", "machine:m1.example.test"]);
    assert.equal(t.targets.some((x: any) => x.to === "machine:old.example.test"), false); // offline: not listed

    const a = await ask({ text: "how is the disk?", to: "machine:m1.example.test" });
    assert.equal(a.say, "m1.example.test: The disk is 40% full.");
    assert.equal(minionTurns.length, 1);
    assert.equal(minionTurns[0]!.agent, "minion-agent");
    assert.equal(minionTurns[0]!.prompt, "how is the disk?");

    const off = await ask({ text: "hello", to: "machine:old.example.test" });
    assert.equal(off.say, "old.example.test is offline");

    const m = await ask({ text: "status?", to: "mission", mission_id: "M1" });
    assert.match(overlordPrompts[0]!, /Ship the demo to Berlin/);
    assert.match(overlordPrompts[0]!, /pack the box/);
    assert.match(overlordPrompts[0]!, /\[m1\.example\.test\] check the disk/);
    assert.match(overlordPrompts[0]!, /T9: running/);
    assert.match(overlordPrompts[0]!, /disk is at 40 percent/);
    assert.equal(minionTurns.length, 2); // mission_tell_machine reached the minion over the fleet
    assert.equal(minionTurns[1]!.prompt, "check disk");
    assert.match(m.say, /disk is fine/);
  } finally {
    server.close();
    await unMinion();
    await ui.close?.();
  }
});
