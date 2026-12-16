// T211 entry test: startMissions (overlord) with a fake core, a scripted turn and an in-memory fleet port drives the
// spec 015 welcome, flow, assist, team and terminal routes through wireUiOverlord.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { assistControlFromTurns } from "../../mission/src/assist/control.ts";
import { extUpdateMessage } from "../../mission/src/browserext/service.ts";
import { EXPLORE_MAX_MS } from "../../mission/src/learn/explore.ts";
import type { AgentStep } from "../../mission/src/runner/index.ts";
import { startCanvasServer } from "../../canvas/src/server/index.ts";
import type { CoreBridge } from "../../canvas/src/server/types.ts";
import { CoreClient, type JsonRpcPeer } from "@trellis/aux-sdk";
import { PaneController } from "../../pane/src/index.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";

import { createAgentControl } from "./agent_control.ts";
import { AgentManager } from "./agents.ts";
import { startFakeCore, tempDir, waitFor, writeConfig } from "./testutil.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { agentControlOf, createAuxTurns, missionAgentPort, overlordRunTurn, type AuxRpc, type AuxTurns } from "./wire_turns.ts";
import { AGENT_TURN_WAIT_MS, createChatAgentTurns, EXPLORE_TURN_WAIT_MS, wireUiOverlord } from "./wire_ui_overlord.ts";
import * as overlordWire from "./wire_ui_overlord.ts";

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

// ---- R110b review (Kheira v1.0.4 follow-up): the overlord waits for a minion's agent turn 20 minutes, but an explore turn waits the explore
// maximum plus 5 minutes. Mock timers, no real waiting; kept first in the file, before any test leaves timers running.

const MIN = 60_000;

function rig() {
  const sent: Array<{ node: string; payload: Record<string, unknown> }> = [];
  const t = createChatAgentTurns({ sendRun: async (node, payload) => void sent.push({ node, payload }) });
  return { t, sent };
}
const state = (p: Promise<unknown>) => {
  const s = { settled: false, ok: false, msg: "" };
  p.then(() => ((s.settled = true), (s.ok = true)), (e: Error) => ((s.settled = true), (s.msg = e.message)));
  return s;
};
const flush = () => new Promise<void>((r) => setImmediate(r));

test("the waits: 20 minutes for an ordinary turn, the explore maximum plus 5 minutes for an explore turn", () => {
  assert.equal(AGENT_TURN_WAIT_MS, 20 * MIN);
  assert.equal(EXPLORE_TURN_WAIT_MS, EXPLORE_MAX_MS + 5 * MIN);
  assert.ok(EXPLORE_TURN_WAIT_MS > AGENT_TURN_WAIT_MS);
});

test("an ordinary turn to a minion gives up after 20 minutes", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t } = rig();
    const s = state(t.remote("n1", { prompt: "what is my disk space", session_id: "chat-1" }));
    mock.timers.tick(20 * MIN - 1);
    await flush();
    assert.equal(s.settled, false);
    mock.timers.tick(1);
    await flush();
    assert.equal(s.settled, true);
    assert.match(s.msg, /did not answer in 1200 s/);
  } finally {
    mock.timers.reset();
  }
});

test("an explore turn to a minion is still waited for after 20 minutes and gives up at the explore maximum plus 5 minutes", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t, sent } = rig();
    const s = state(t.remote("n1", { prompt: "use exploring skill to explore the god eye view", session_id: "chat-1" }));
    await flush();
    assert.equal(sent.length, 1);
    mock.timers.tick(EXPLORE_TURN_WAIT_MS - 1);
    await flush();
    assert.equal(s.settled, false, "still waiting after 35 minutes less 1 ms");
    mock.timers.tick(1);
    await flush();
    assert.equal(s.settled, true);
    assert.match(s.msg, new RegExp(`did not answer in ${EXPLORE_TURN_WAIT_MS / 1000} s`));
  } finally {
    mock.timers.reset();
  }
});

test("an explore turn's answer from the minion reaches the waiting call (also when it comes late)", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t, sent } = rig();
    const p = t.remote("n1", { prompt: "explore this app for 25 minutes", session_id: "chat-1" });
    await flush();
    mock.timers.tick(25 * MIN);
    const id = String(sent[0]!.payload.request_id);
    assert.equal(t.onOut({ request_id: id, agent_turn_result: { text: "I mapped it." } }, "n1"), true);
    assert.deepEqual(await p, { text: "I mapped it." });
    // an ordinary turn's answer works as before
    const q = t.remote("n1", { prompt: "hello", session_id: "chat-1" });
    await flush();
    assert.equal(t.onOut({ request_id: String(sent[1]!.payload.request_id), agent_turn_result: { text: "hi" } }, "n1"), true);
    assert.deepEqual(await q, { text: "hi" });
    assert.equal(t.onOut({ request_id: "x", something: 1 }, "n1"), false);
  } finally {
    mock.timers.reset();
  }
});

test("a work task's turn (session work:...) is never an explore turn, whatever it says", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { t } = rig();
    const s = state(t.remote("n1", { prompt: "explore the app", session_id: "work:t1" }));
    mock.timers.tick(20 * MIN);
    await flush();
    assert.equal(s.settled, true);
  } finally {
    mock.timers.reset();
  }
});

// ---- T211: the spec 015 routes through startMissions / wireUiOverlord (and the cards below).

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
    // R200 F6: the chat's toolsets, exactly (no planning, web, interaction or cleanup), and the chat rules once in its persona
    assert.ok(/model = "m-old"/.test(prof) && /^toolsets = \["memory", "history", "pane", "skills", "notes", "vision", "fleet"\]$/m.test(prof), prof);
    assert.match(prof, /^persona = "You are the Kheira assistant.*Kheira chat rules \(r200-[0-9a-f]{8}\)/m);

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
    // R138: "No mission" on the Operate page: the same route under the no-mission id opens on the main machine's canvas, stamped with no mission
    panes.open = async (p: any) => { opened.push(p); return { pane: { pane_id: "p-ov-2" } }; };
    const none = await (await fetch(base.replace(/\/mis1$/, "/_none") + "/open-app", { method: "POST", headers: { "content-type": "application/json", "Trellis-Login": "alice" }, body: JSON.stringify({ node_id: "ov.example.test", url: "http://127.0.0.1:42003/", allow: true }) })).json() as any;
    assert.equal(none.pane_id, "p-ov-2", JSON.stringify(none));
    assert.equal(opened.at(-1).stamp.mission_id, undefined);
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

// R135 (Ryzen v1.0.10): the owner's default Talk-to entry (the chat helper, no `to`) and the Mission agent hand "explore ..." and
// "use source code <folder>" to this machine's in-code paths, not to the helper's model. Here the node has no learn wiring, so each
// in-code path answers its own plain "cannot" line; the point is that the model is never asked.
test("R135: explore / use source code sent to the chat helper or the Mission agent reach this machine's in-code paths", async () => {
  const core = new Core();
  const prompts: string[] = [];
  const turn = async (a: { prompt: string }) => (prompts.push(a.prompt), { text: JSON.stringify({ say: "helper model answer", patch: null }) });
  const ui = wireUiOverlord({ port: core, append: async () => [], router: {}, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: turn as never });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (body: object) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", canvas: [{ node: "ov.example.test", pane_id: "pL" }], ...body }) })).json()) as any;
  try {
    for (const to of [undefined, "mission"]) {
      const extra = to ? { to, mission_id: "m1" } : {};
      const e = await ask({ text: "explore God eye view app", ...extra });
      assert.match(e.say, /cannot explore an app right now/, JSON.stringify(e));
      const s = await ask({ text: "use source code D:\\pinokio\\api\\gods-eye-view.git", ...extra });
      assert.match(s.say, /cannot read an app's code right now/, JSON.stringify(s));
    }
    assert.deepEqual(prompts, [], "the helper / mission model never answered them");
    const plain = await ask({ text: "is the exploring ended?" });
    assert.match(plain.say, /helper model answer/);
  } finally {
    server.close();
    await ui.close?.();
  }
});

// card t_9ecd4077: Agent Chat (/mission/api/assist) acts on the canvas panes, local and minion
test("assist pane_act: the main machine's pane reaches the local controller; a minion's pane rides terminal.run and its terminal.out answers", async () => {
  // The chat's own pane call is the read of the page the owner looks at; the agent acts with its own pane tools.
  const core = new Core();
  const reads: unknown[][] = [];
  const localPanes = { async snapshot(...a: unknown[]) { reads.push(a); return { text: "[e5] Orders button" }; }, async act() { throw new Error("the chat acts on no pane itself"); } };
  const prompts: string[] = [];
  const turn = async (a: { prompt: string }) => (prompts.push(a.prompt), { text: JSON.stringify({ say: "I read it.", patch: null }) });
  const ui = wireUiOverlord({ port: core, append: async () => [], router: {}, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: turn as never, localPanes: localPanes as never });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  const ask = async (node_id: string, pane_id: string) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "what is on the screen?", context: { main_canvas: { node_id, pane_id, url: "https://app.example.test/" } } }) })).json()) as any;
  try {
    const a = await ask("ov.example.test", "pL");
    assert.match(a.say, /I read it\./);
    assert.equal(reads.length, 1);
    assert.deepEqual(reads[0]!.slice(0, 2), ["pL", "overlord"]);
    assert.match(prompts[0]!, /\[e5\] Orders button/);
    assert.equal(core.calls.some((c) => c.method === "fleet.send"), false);

    const pending = ask("m1.example.test", "pM");
    for (let i = 0; i < 50 && !core.calls.some((c) => c.method === "fleet.send"); i++) await new Promise((r) => setTimeout(r, 10));
    const sent = core.calls.find((c) => c.method === "fleet.send")!;
    assert.equal(sent.params.kind, "terminal.run");
    assert.equal(sent.params.to, "m1.example.test");
    assert.deepEqual(sent.params.payload.pane_op, { pane_id: "pM", kind: "snapshot" });
    assert.equal(sent.params.payload.command, "pane_op");
    const answer = { request_id: sent.params.payload.request_id, exit_code: 0, output: "", truncated: false, decision: "permit", pane_op_result: { text: "[e1] Missions link" } };
    for (const s of core.subs) if (s.kinds.includes("terminal.out")) s.cb({ from: "m1.example.test", envelope: { kind: "terminal.out", payload: answer } } as never);
    await pending;
    assert.match(prompts.at(-1)!, /\[e1\] Missions link/);
    assert.equal(reads.length, 1);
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
    assert.match(minionTurns[0]!.prompt, /Follow the reply style in your rules[\s\S]*how is the disk\?$/);

    const off = await ask({ text: "hello", to: "machine:old.example.test" });
    assert.equal(off.say, "old.example.test is offline");

    const m = await ask({ text: "status?", to: "mission", mission_id: "M1" });
    assert.match(overlordPrompts[0]!, /Ship the demo to Berlin/);
    assert.match(overlordPrompts[0]!, /pack the box/);
    assert.match(overlordPrompts[0]!, /\[m1\.example\.test\] check the disk/);
    assert.match(overlordPrompts[0]!, /T9: running/);
    assert.match(overlordPrompts[0]!, /disk is at 40 percent/);
    assert.equal(minionTurns.length, 2); // mission_tell_machine reached the minion over the fleet
    assert.match(minionTurns[1]!.prompt, /Follow the reply style in your rules[\s\S]*check disk$/);
    assert.match(m.say, /disk is fine/);
  } finally {
    server.close();
    await unMinion();
    await ui.close?.();
  }
});

// card t_05039a98 (R50): chat instructions become mission work. REAL overlord + REAL minion UI wiring, a fake fleet port, a fake clock.
function r50Rig(opts: { state?: string; store?: { read(): Promise<any[]>; write(j: any[]): Promise<void> }; minionReplies: string[]; overlordReplies?: string[]; overlordTurn?: (session_id: string) => Promise<void>; missionService?: object }) {
  return (async () => {
    const { wireUiMinion } = await import("./wire_ui_minion.ts");
    const core = new Core();
    core.call = async function <T>(method: string, params?: any): Promise<T> {
      this.calls.push({ method, params });
      if (method === "fleet.status") return { nodes: [{ node_id: "m1.example.test", state: "active", name: "effibit01" }], health: [] } as T;
      if (method === "core.hello") return { node_id: "ov.example.test" } as T;
      if (method === "fleet.send" && params.kind === "terminal.run") { for (const s of minionSubs) s.cb({ from: "ov.example.test", envelope: { kind: "terminal.run", payload: params.payload } } as never); }
      return {} as T;
    } as never;
    const minionSubs: Array<{ cb: (d: FleetDelivery) => void }> = [];
    const minionTurns: Array<{ prompt: string; session_id: string }> = [];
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
    const unMinion = wireUiMinion({ port: minionPort as never, agent: async () => "minion-agent", onError: (e) => { throw e; }, chatTurn: async (r) => (minionTurns.push(r), opts.minionReplies.shift() ?? '{"met":false,"status":"quiet"}') });
    // fake clock: timers fire when the test advances it
    let t = Date.parse("2026-11-29T10:00:00Z");
    let timers: Array<{ at: number; fn: () => void }> = [];
    const clock = {
      now: () => t,
      setTimer: (fn: () => void, ms: number) => { const x = { at: t + ms, fn }; timers.push(x); return x; },
      clearTimer: (x: unknown) => { timers = timers.filter((y) => y !== x); },
      async advance(ms: number) {
        const end = t + ms;
        for (;;) {
          const next = timers.filter((x) => x.at <= end).sort((a, b) => a.at - b.at)[0];
          if (!next) break;
          timers = timers.filter((x) => x !== next);
          t = Math.max(t, next.at);
          next.fn();
          for (let i = 0; i < 50; i++) await new Promise((r) => setImmediate(r)); // let the check, the post and the save settle
        }
        t = end;
      },
    };
    const state = { mission: opts.state ?? "draft" };
    const taken: any[] = [];
    const findings: Array<{ task_id: string; text: string }> = [];
    const cancelled: string[] = [];
    const router = {
      selection: { get: () => ({ id: "M1", name: "Watch the Linux box" }) },
      missionStatus: () => ({ task_states: [], findings }),
      getPlan: async () => ({ mission: { mission_id: "M1", name: "Watch the Linux box", state: state.mission, objective: "Keep the Linux machine healthy", sub_objectives: [], apps: [], success_criteria: [] }, plan: { steps: [] } }),
      async takeWork(i: any) { taken.push(i); const was = state.mission; if (was === "draft" || was === "planned") state.mission = "running"; return { task_id: `T${taken.length}`, created: true, was, state: state.mission }; },
      async recordFinding(i: any) { findings.push({ task_id: i.task_id, text: i.text }); return { finding_id: "f1" }; },
      async cancelWorkTask(task_id: string) { cancelled.push(task_id); },
      ...opts.missionService,
    };
    const overlordPrompts: string[] = [];
    const ui = wireUiOverlord({ port: core, append: async () => [], router, ledger: core, fleetStatus: () => core.call("fleet.status"), config: {}, onError: (e) => { throw e; }, runTurn: (async (a: { prompt: string; session_id: string }) => { overlordPrompts.push(a.prompt); await opts.overlordTurn?.(a.session_id); return { text: opts.overlordReplies?.shift() ?? '{"say":"ok","patch":null}' }; }) as never, work: { ...clock, selfPollMs: 10, ...(opts.store ? { store: opts.store as never } : {}) } });
    const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
    const H = { "content-type": "application/json", "Trellis-Login": "alice" };
    const ask = async (body: object) => (await (await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", ...body }) })).json()) as any;
    const history = async () => ((await (await fetch(`${base}/assist?screen=operate&mission_id=M1`, { headers: H })).json()) as any).messages as Array<{ role: string; text: string }>;
    const close = async () => { server.close(); await unMinion(); await ui.close?.(); };
    return { ask, history, close, clock, state, taken, findings, cancelled, minionTurns, overlordPrompts, core };
  })();
}

const TAKE_WORK = JSON.stringify({ say: "Understood.", take_work: { instruction: "Monitor the status of the Linux machine and tell me when the load is very high", steps: ["Open the VAOS apps and monitor"], watch: {}, report_when: "the load stays above 8" } });

test("R50: a chat job to a machine agent makes a task on that machine under the selected mission, moves a draft mission to running, and the agent's check alert lands in chat and as a finding; stop ends it", async () => {
  const rig = await r50Rig({ minionReplies: [TAKE_WORK, '{"met":false,"status":"load 1.2"}', '{"met":true,"status":"the Linux machine load has been above 8 for 15 minutes (now 9.4)"}', '{"met":true,"status":"still 9.6"}'] });
  try {
    const a = await rig.ask({ text: "@effibit01 agent, your mission is to monitor the Linux machine and tell me when the load is very high. Step 1 open the VAOS apps and monitor.", to: "machine:m1.example.test" });
    assert.match(rig.minionTurns[0]!.prompt, /mission_take_work/); // the agent is told it can take the job as mission work
    assert.match(rig.minionTurns[0]!.prompt, /your mission is to monitor/);
    assert.equal(rig.taken.length, 1);
    assert.equal(rig.taken[0].node, "m1.example.test"); // the task is on that machine, under the selected mission
    assert.equal(rig.taken[0].mission_id, "M1");
    assert.deepEqual(rig.taken[0].request.steps, ["Open the VAOS apps and monitor"]); // the runner gets the steps
    assert.equal(rig.state.mission, "running");
    assert.match(a.say, /^effibit01: /); // named by the agent (R47)
    assert.match(a.say, /Task added on effibit01/);
    assert.match(a.say, /The mission was a draft; it is running now/);
    assert.match(a.say, /every 5 minutes/);

    // one check every 5 minutes; nothing is posted while the condition is not met
    await rig.clock.advance(4 * 60_000);
    assert.equal(rig.minionTurns.length, 1);
    await rig.clock.advance(60_000);
    assert.equal(rig.minionTurns.length, 2);
    assert.match(rig.minionTurns[1]!.session_id, /^work:/);
    assert.equal((await rig.history()).some((m) => /load/.test(m.text) && m.role === "agent" && /^effibit01 agent/.test(m.text)), false);
    assert.equal(rig.findings.length, 0);

    // the condition is met: ONE alert in the same chat, and a finding of the mission
    await rig.clock.advance(5 * 60_000);
    const alerts = (await rig.history()).filter((m) => m.text.startsWith("effibit01 agent: "));
    assert.equal(alerts.length, 1);
    assert.match(alerts[0]!.text, /above 8 for 15 minutes \(now 9\.4\)/);
    assert.deepEqual(rig.findings.map((f) => f.task_id), ["T1"]);
    // still met: no repeat on the next check
    await rig.clock.advance(5 * 60_000);
    assert.equal((await rig.history()).filter((m) => m.text.startsWith("effibit01 agent: ")).length, 1);
    // the mission agent's brief shows the job and the finding (R55)
    await rig.ask({ text: "what have the agents found so far?", to: "mission", mission_id: "M1" });
    assert.match(rig.overlordPrompts.at(-1)!, /Chat job on effibit01/);
    assert.match(rig.overlordPrompts.at(-1)!, /now 9\.4/);

    // a short status when asked, then stop
    const st = await rig.ask({ text: "status", to: "machine:m1.example.test" });
    assert.match(st.say, /watching/);
    const stop = await rig.ask({ text: "stop", to: "machine:m1.example.test" });
    assert.match(stop.say, /Stopped/);
    assert.deepEqual(rig.cancelled, ["T1"]);
    const before = rig.minionTurns.length;
    await rig.clock.advance(30 * 60_000);
    assert.equal(rig.minionTurns.length, before); // no more checks
  } finally { await rig.close(); }
});

test("R50: a watch survives an aux restart, stops when the mission ends, and stops at its until time", async () => {
  let saved: any[] = [];
  const store = { read: async () => JSON.parse(JSON.stringify(saved)), write: async (j: any[]) => { saved = JSON.parse(JSON.stringify(j)); } };
  const first = await r50Rig({ state: "running", store, minionReplies: [JSON.stringify({ say: "On it.", take_work: { instruction: "watch disk", watch: { every_minutes: 2, until: "10m" }, report_when: "disk is above 90%" } })] });
  try {
    const a = await first.ask({ text: "watch the disk and tell me when it is above 90%", to: "machine:m1.example.test" });
    assert.doesNotMatch(a.say, /draft/); // already running: no state move to announce
    assert.match(a.say, /every 2 minutes/);
  } finally { await first.close(); }
  assert.equal(saved.length, 1);
  // restart: a new overlord wiring reads the same job file and goes on checking
  const second = await r50Rig({ state: "running", store, minionReplies: ['{"met":true,"status":"disk is at 93%"}'] });
  try {
    await second.clock.advance(3 * 60_000);
    assert.equal(second.minionTurns.length, 1);
    assert.equal(second.findings.length, 1);
    assert.match(second.findings[0]!.text, /disk is at 93%/);
    second.state.mission = "done"; // the mission ends: the next due check stops the job
    await second.clock.advance(60 * 60_000);
    assert.equal(second.minionTurns.length, 1);
    assert.equal(saved[0].state, "stopped");
    assert.equal(saved[0].stop_reason, "the mission ended");
  } finally { await second.close(); }
});

test("R50: the Mission agent can take a job for a named machine as mission work too (and says so)", async () => {
  const rig = await r50Rig({ state: "planned", minionReplies: [], overlordReplies: [JSON.stringify({ say: "Handing it over.", take_work: { machine: "effibit01", instruction: "Check the disk every 10 minutes", watch: { every_minutes: 10 }, report_when: "disk is above 90%" } })] });
  try {
    const a = await rig.ask({ text: "@effibit01 keep an eye on the disk and tell me when it is above 90%", to: "mission", mission_id: "M1" });
    assert.equal(rig.taken.length, 1);
    assert.equal(rig.taken[0].node, "m1.example.test"); // the plain name resolves to the machine
    assert.equal(rig.taken[0].request.watch.every_minutes, 10);
    assert.equal(rig.state.mission, "running"); // planned -> running
    assert.match(a.say, /Task added on effibit01/);
    assert.match(a.say, /every 10 minutes/);
  } finally { await rig.close(); }
});

test("R50: the reply says the mission was a draft only for a draft; a planned mission just says it is running now; a running one says neither", async () => {
  const job = JSON.stringify({ say: "On it.", take_work: { instruction: "check disk" } });
  for (const [state, want, not] of [["planned", /The mission is running now/, /was a draft/], ["running", /Task added/, /running now|draft/]] as const) {
    const rig = await r50Rig({ state, minionReplies: [job] });
    try {
      const a = await rig.ask({ text: "@effibit01 agent, check the disk", to: "machine:m1.example.test", mission_id: "M1" });
      assert.match(a.say, want, state);
      assert.doesNotMatch(a.say, not, state);
    } finally { await rig.close(); }
  }
});

test("R57: the Talk to list names a machine by its Team member name, not its node id, and lists offline ones apart", async () => {
  const raw = "n_zdccf6cctgfx3lto5fz4dih5q";
  const down = "n_downdownnode0001";
  const core = {
    call: async (m: string) => {
      if (m === "fleet.status") return { nodes: [{ node_id: raw, state: "active" }, { node_id: down, state: "active", name: down }], health: [{ node_id: down, state: "unhealthy" }] };
      if (m === "fleet.invites") return { invites: [] };
      return {};
    },
    subscribe: () => () => {},
    async ledgerAppend() { return []; },
    async reply() {},
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r57-"));
  fs.writeFileSync(path.join(dir, "team.json"), JSON.stringify({ next_no: 3, members: [{ member_id: "m1", name: "Ryzen desktop", agent_no: 1, adopted_node_id: raw }, { member_id: "m2", name: "Linux minion", agent_no: 2, adopted_node_id: down }] }));
  const ui = wireUiOverlord({ port: core as never, append: async () => [], router: {}, ledger: core as never, fleetStatus: () => core.call("fleet.status"), config: {}, stateDir: dir, onError: () => {}, runTurn: (async () => ({ text: "" })) as never });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  try {
    const t = (await (await fetch(`${base}/assist/talk`, { headers: { "Trellis-Login": "alice" } })).json()) as any;
    const online = t.targets.find((x: any) => x.node === raw);
    assert.equal(online.label, "Ryzen desktop");
    assert.equal(JSON.stringify(t).includes(`"label":"${raw}"`), false);
    assert.deepEqual(t.offline.map((x: any) => [x.node, x.label]), [[down, "Linux minion"]]);
  } finally {
    server.close();
    ui.dispose?.();
  }
});

// card t_0787a336 (D38 + D39): a step that names effibit01 goes to that agent as a task; the helper waits; the answer comes back whole
test("D38+D39: the Chat helper hands effibit01's step over (no pane on the overlord), waits, and effibit01's long answer lands in the chat whole; a direct job's answer is relayed too", async () => {
  const long = `Mission Control is open. ${"Scout runs on nous:deepseek/deepseek-v4-pro. ".repeat(60)}END`;
  assert.ok(long.length > 2000);
  const handed: TakeReply[] = [];
  const rig = await r50Rig({
    state: "draft",
    minionReplies: [],
    overlordReplies: [JSON.stringify({ say: "Step 1 is done on effibit01.", patch: null })],
    overlordTurn: async (session_id) => void handed.push(await takeWorkCall({ session_id, machine: "effibit01", instruction: "open Mission Control" })),
  });
  try {
    const ref = `sha256:${"a".repeat(64)}`;
    const blob = JSON.stringify({ mission_id: "M1", task_id: "T1", steps: 3, summary: long });
    const call = rig.core.call.bind(rig.core);
    rig.core.call = (async (method: string, params?: any) => (method === "blob.get" ? { size: 1, data: Buffer.from(params.ref === ref ? blob : "").toString("base64"), encoding: "base64" } : call(method, params))) as never;
    const pending = rig.ask({ text: "run mission testrun 4", mission_id: "M1" });
    // the helper waits inside its take_work call: nothing is answered until the machine agent's task ends
    await waitTaken(rig, 1);
    assert.equal(rig.taken[0].node, "m1.example.test");
    assert.equal(rig.taken[0].request.instruction, "open Mission Control");
    assert.match(rig.overlordPrompts[0]!, /Objective: Keep the Linux machine healthy/); // the selected mission reaches the helper
    assert.equal(handed.length, 0, "the helper has not gone on yet");
    for (const s of rig.core.subs.filter((x) => x.kinds.includes("task.result"))) s.cb({ from: "m1.example.test", envelope: { kind: "task.result", payload: { task_id: "T1", result_ref: ref, outcome: "done" } } } as never);
    const a = await pending;
    assert.match(a.say, /Step 1 is done/);
    assert.deepEqual(handed, [{ done: true, ok: true, text: long }]);
    assert.equal(rig.overlordPrompts.length, 1, "the answer comes back into the same agent turn");
    const msg = (await rig.history()).find((m) => m.role === "agent" && m.text.startsWith("effibit01: "));
    assert.ok(msg, "effibit01's answer is a message of its own in the overlord chat");
    assert.ok(msg!.text.endsWith("END") && msg!.text.length > 2000, "the answer is whole");
  } finally { await rig.close(); }
});

test("D39: a job the mission agent took for effibit01 (no waiting) has its full answer relayed into the chat when the task ends; a blocked task says so plainly", async () => {
  const rig = await r50Rig({ state: "running", minionReplies: [], overlordReplies: [JSON.stringify({ say: "Handing it over.", take_work: { machine: "effibit01", instruction: "get Scout's model" } })] });
  try {
    const long = `Scout model: nous:deepseek/deepseek-v4-pro. ${"detail ".repeat(400)}END`;
    const ref = `sha256:${"b".repeat(64)}`;
    const call = rig.core.call.bind(rig.core);
    rig.core.call = (async (method: string, params?: any) => (method === "blob.get" && params.ref === ref ? { size: 1, data: Buffer.from(long).toString("base64"), encoding: "base64" } : call(method, params))) as never;
    await rig.ask({ text: "@effibit01 get Scout's model", to: "mission", mission_id: "M1" });
    const fire = (kind: string, payload: object) => { for (const s of rig.core.subs.filter((x) => x.kinds.includes(kind))) s.cb({ from: "m1.example.test", envelope: { kind, payload } } as never); };
    fire("task.result", { task_id: "T1", result_ref: ref, outcome: "done" });
    for (let i = 0; i < 60 && !(await rig.history()).some((m) => m.text.endsWith("END")); i++) await new Promise((r) => setTimeout(r, 10));
    const msg = (await rig.history()).find((m) => m.text.startsWith("effibit01: "));
    assert.ok(msg && msg.text.endsWith("END") && msg.text.length > 2000);
  } finally { await rig.close(); }
});

test("D39: effibit01's task.result carries the full answer text; the overlord's core has no such blob (E_NOT_FOUND) and the chat still shows the whole answer", async () => {
  const long = `Scout runs on nous:deepseek/deepseek-v4-pro. ${"detail ".repeat(500)}END`;
  assert.ok(long.length > 2000);
  const rig = await r50Rig({
    state: "draft",
    minionReplies: [],
    overlordReplies: [JSON.stringify({ say: "Scout's model is in.", patch: null })],
    overlordTurn: async (session_id) => void (await takeWorkCall({ session_id, machine: "effibit01", instruction: "get Scout's model" })),
  });
  try {
    const call = rig.core.call.bind(rig.core);
    let blobAsked = 0;
    rig.core.call = (async (method: string, params?: any) => {
      if (method === "blob.get") { blobAsked++; throw new Error("E_NOT_FOUND"); }
      return call(method, params);
    }) as never;
    const pending = rig.ask({ text: "run mission testrun 4", mission_id: "M1" });
    await waitTaken(rig, 1);
    const ref = `sha256:${"d".repeat(64)}`;
    for (const s of rig.core.subs.filter((x) => x.kinds.includes("task.result"))) s.cb({ from: "m1.example.test", envelope: { kind: "task.result", payload: { task_id: "T1", result_ref: ref, text: long, outcome: "done" } } } as never);
    const a = await pending;
    assert.match(a.say, /Scout's model is in/);
    const msg = (await rig.history()).find((m) => m.role === "agent" && m.text.startsWith("effibit01: "));
    assert.ok(msg && msg.text.endsWith("END") && msg.text.length > 2000, "the answer is whole");
    assert.equal(blobAsked, 0, "the answer text in the result is used; no blob read on the overlord");
  } finally { await rig.close(); }
});

test("D38: a hand-off to the main machine itself waits for its task result from the ledger (not the 10-minute timer) and posts the answer in full", async () => {
  const handed: TakeReply[] = [];
  const rig = await r50Rig({
    state: "running",
    minionReplies: [],
    overlordReplies: [JSON.stringify({ say: "The agents list is ready.", patch: null })],
    overlordTurn: async (session_id) => void handed.push(await takeWorkCall({ session_id, machine: "main machine", instruction: "list the agents" })),
  });
  try {
    const long = `Agents: Scout, Planner. ${"detail ".repeat(400)}END`;
    const ref = `sha256:${"c".repeat(64)}`;
    const events: Array<{ seq: number; kind: string; payload: unknown }> = [];
    const call = rig.core.call.bind(rig.core);
    rig.core.call = (async (method: string, params?: any) => {
      if (method === "blob.get") return { size: 1, data: Buffer.from(JSON.stringify({ summary: long })).toString("base64"), encoding: "base64" };
      if (method === "ledger.head") return { seq: 5, hash: "h" };
      if (method === "ledger.read") return { events: events.filter((e) => e.seq >= params.from_seq) };
      return call(method, params);
    }) as never;
    const pending = rig.ask({ text: "run mission testrun 4", mission_id: "M1" });
    await waitTaken(rig, 1);
    assert.equal(rig.taken[0].node, "ov.example.test");
    events.push({ seq: 6, kind: "task_result", payload: { task_id: "T1", result_ref: ref, outcome: "done" } });
    const a = await pending;
    assert.match(a.say, /agents list is ready/);
    assert.deepEqual(handed, [{ done: true, ok: true, text: long }]);
    const msg = (await rig.history()).find((m) => m.role === "agent" && m.text.startsWith("main machine: "));
    assert.ok(msg && msg.text.endsWith("END") && msg.text.length > 2000, "the main machine's answer is whole");
  } finally { await rig.close(); }
});

test("D100: wireUiOverlord Agent Chat reads the connected add-on status through the real BrowserExt wiring (no injected browserStatus)", async () => {
  const { createBrowserExt } = await import("./browser_ext.ts");
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), "d100-ov-"));
  const extStateDir = path.join(extDir, "state");
  fs.mkdirSync(path.join(extDir, "aux"), { recursive: true });
  fs.writeFileSync(path.join(extDir, "aux", "state.json"), JSON.stringify({ current: "slot1", slots: { slot1: { version: "1.2.0" } } }));
  const ext = createBrowserExt({ nodeId: () => "ov.example.test", core: { async call() { return [] as never; } }, publisher: { async publish() {} } as never, stateDir: extStateDir });
  const extSrv = http.createServer((req, res) => void ext.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
  extSrv.on("upgrade", (req, sock, head) => void (ext.http.upgrade(req, sock, head) || sock.destroy()));
  await new Promise<void>((r) => extSrv.listen(0, "127.0.0.1", r));
  const extBase = `127.0.0.1:${(extSrv.address() as { port: number }).port}`;
  const extPost = async (p: string, body: unknown) => (await fetch(`http://${extBase}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  const paired = await extPost("/mission/api/browser/pair", { ticket: (await extPost("/mission/api/browser/ticket", {})).ticket });
  const ws = new WebSocket(`ws://${extBase}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((r) => (ws.onopen = () => r()));
  ws.send(JSON.stringify({ type: "hello", ext_version: "1.0.3", browser: "Edge", tabs: [] }));
  for (let i = 0; i < 200 && (ext.service.status().current_ext_version !== "1.2.0" || !ext.service.status().connected); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(ext.service.status().connected, true);
  assert.equal(ext.service.status().current_ext_version, "1.2.0", "the release version comes from the same source as /mission/api/version");

  const core = new Core();
  const prompts: string[] = [];
  let turnIdx = 0;
  const reports: Array<{ ok: boolean; summary: string; error?: { code: string; message: string } }> = [];
  const runTurn = async (a: { prompt: string }) => {
    prompts.push(a.prompt);
    if (turnIdx++ !== 1) return { text: JSON.stringify({ say: "The add-on is connected.", patch: null }) };
    // the second turn's own pane tool fails on the old add-on: the step is reported as failed
    reports.push({ ok: false, summary: "click Save", error: { code: "E_EXT", message: "the add-on did not answer" } });
    return { text: JSON.stringify({ say: "I could not click Save.", patch: null }) };
  };
  const ui = wireUiOverlord({
    port: core,
    append: async () => [],
    router: {},
    ledger: core,
    fleetStatus: () => core.call("fleet.status"),
    config: {},
    onError: (e) => { throw e; },
    runTurn: runTurn as never,
    ownerTurns: { begin: () => ((reports.length = 0), { reports, end: () => undefined }) } as never,
    localPanes: ext.panes(null) as never,
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    const r1 = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "why is my Edge add-on not working?" }) });
    assert.equal(r1.status, 200, await r1.clone().text());
    const b1 = (await r1.json()) as { say: string };
    // The notice is a chat/UI line only: no model prompt carries it, whatever the two versions are.
    const noticeInPrompt = /add-on update notice|Your Edge add-on is|press Reload on the Kheira add-on|trellis-browser-ext\.zip/i;
    assert.ok(prompts.length > 0, "the ask ran a turn");
    assert.doesNotMatch(prompts[0]!, noticeInPrompt, "older add-on: no notice text in the prompt");
    assert.match(b1.say, /The add-on is connected\./);
    assert.doesNotMatch(b1.say, noticeInPrompt, "nothing failed, so the reply carries no notice line");

    const r2 = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click Save in my tab", mission_id: "m1" }) });
    assert.equal(r2.status, 200, await r2.clone().text());
    const b2 = (await r2.json()) as { say: string };
    assert.match(b2.say, /Your Edge add-on is 1\.0\.3, Kheira is 1\.2\.0: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here/);
    assert.match(b2.say, /\/get\/trellis-browser-ext\.zip/);
    assert.doesNotMatch(prompts.at(-1)!, noticeInPrompt, "failed step: the prompt still has no notice text (only the reply does)");

    // V13A pin: the add-on now reports a version NEWER than Kheira's. The notice is only for an OLDER add-on, so the node
    // yields no reload line and the status route names the release version.
    ws.send(JSON.stringify({ type: "hello", ext_version: "9.9.9", browser: "Edge", tabs: [] }));
    for (let i = 0; i < 200 && ext.service.status().ext_version !== "9.9.9"; i++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(ext.service.status().ext_version, "9.9.9", "the newer hello reached the add-on service");
    assert.equal(extUpdateMessage(ext.service.status(), true), null, "a newer add-on is not older, so there is no reload line");
    const st = (await (await fetch(`http://${extBase}/mission/api/browser/status`)).json()) as { current_ext_version: string };
    assert.equal(st.current_ext_version, "1.2.0", "the status route names the release version");

    // newer and equal add-on: the ask still sends no notice text to the model
    for (const v of ["9.9.9", "1.2.0"]) {
      ws.send(JSON.stringify({ type: "hello", ext_version: v, browser: "Edge", tabs: [] }));
      for (let i = 0; i < 200 && ext.service.status().ext_version !== v; i++) await new Promise((r) => setTimeout(r, 10));
      assert.equal(ext.service.status().ext_version, v);
      const n = prompts.length;
      const r = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "why is my Edge add-on not working?" }) });
      assert.equal(r.status, 200, await r.clone().text());
      assert.ok(prompts.length > n, `the ask ran a turn (add-on ${v})`);
      for (const p of prompts) assert.doesNotMatch(p, noticeInPrompt, `no notice text in any prompt (add-on ${v})`);
    }
  } finally {
    ws.close();
    extSrv.closeAllConnections();
    await new Promise<void>((r) => extSrv.close(() => r()));
    ext.service.close();
    server.close();
    fs.rmSync(extDir, { recursive: true, force: true });
    await ui();
  }
});

// ---- R148a: the node's mission agent port names each tool call's action (from its arguments) and outcome (from its result) for the step's chat line.

test("R148a: missionAgentPort gives io.step what the call did and what came of it, never the page text after it", async () => {
  const steps: AgentStep[] = [];
  const turns: Pick<AuxTurns, "turn" | "steer"> = {
    async turn(_a, _t, opts) {
      const on = (opts as { onEvent?: (ev: { type: string; data?: Record<string, unknown> }) => void }).onEvent!;
      on({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { pane_id: "p", kind: "click", text: "Live Flights", intent: "switch the Live Flights layer on" } } });
      on({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true, summary: 'step 4 click: click "Live Flights" (result ok)\n\n<untrusted source="pane">[e1] switch "Live Flights: ON" ... 400 more lines</untrusted>' } });
      on({ type: "tool_execution_start", data: { tool_call_id: "c2", tool: "app_op", args: { app: "http://127.0.0.1:42003", op: "Aircraft in area", args: { "area.place": "Changi", radius_km: 20 } } } });
      on({ type: "tool_execution_end", data: { tool_call_id: "c2", ok: false, summary: "error E_TIMEOUT: the feed did not answer in 30 s" } });
      return { stop_reason: "end", text: "done" };
    },
    async steer() {},
  };
  const port = missionAgentPort(turns);
  await port.runTurn({ agent: "a", session_id: "s", turn_id: "t", text: "go", trigger: "fleet", tools: [], pane_id: "p", mission_id: "m", task_id: "k" } as never, { step: async (s) => (steps.push(s), []) });
  assert.equal(steps.length, 2);
  assert.equal(steps[0]!.action, 'switch the Live Flights layer on (clicked "Live Flights")');
  assert.equal(steps[0]!.outcome, 'ok: click "Live Flights" (result ok)');
  assert.equal(steps[0]!.ok, true);
  assert.equal(steps[1]!.action, 'ran the app command "Aircraft in area" with area.place="Changi", radius_km=20');
  assert.equal(steps[1]!.outcome, "failed: error E_TIMEOUT: the feed did not answer in 30 s");
  assert.equal(steps[1]!.ok, false);
});

// ---- R123: the aux socket calls behind /steer, /stop and /btw (wire_turns.ts createAuxTurns + assistControlFromTurns).

function rpc() {
  const calls: Array<{ method: string; params: any }> = [];
  const r: AuxRpc = {
    async call(method: string, params?: unknown) {
      calls.push({ method, params });
      if (method === "chat.steer") return { ok: true, queued: (params as any).session_id === "idle" ? "follow_up" : "steer" } as never;
      if (method === "chat.btw") return { ok: true, text: "side answer" } as never;
      return {} as never;
    },
    onNotification() {},
  };
  return { r, calls };
}

test("AuxTurns.btw asks chat.btw and returns the answer; steer returns where the text went; cancel is chat.cancel", async () => {
  const { r, calls } = rpc();
  const t = await createAuxTurns(r);
  assert.equal(await t.btw("overlord-assist", "s1", "what now?"), "side answer");
  assert.deepEqual(calls.find((c) => c.method === "chat.btw")!.params, { agent: "overlord-assist", session_id: "s1", text: "what now?" });
  assert.deepEqual(await t.steer("a", "s1", "go blue", "alice"), { ok: true, queued: "steer" });
  await t.cancel("a", "s1");
  assert.ok(calls.some((c) => c.method === "chat.cancel" && c.params.session_id === "s1"));
});

test("assistControlFromTurns: cancel/steer/btw go to the overlord-assist agent in the chat's own session; steer says steer or follow_up", async () => {
  const { r, calls } = rpc();
  const c = assistControlFromTurns(agentControlOf(await createAuxTurns(r)), "overlord-assist");
  assert.equal(await c.cancel("s2"), true);
  assert.equal(await c.steer("s2", "x", "alice"), "steer");
  assert.equal(await c.steer("idle", "y", "alice"), "follow_up");
  assert.equal(await c.btw("s2", "q"), "side answer");
  for (const m of ["chat.cancel", "chat.steer", "chat.btw"]) assert.ok(calls.some((x) => x.method === m && x.params.agent === "overlord-assist"), m);
});

// ---- R123: Agent Chat /stop, /steer and /btw on the overlord page reach the real agent runtime through the wired chain:
// wireUiOverlord({ runTurn: overlordRunTurn(turns), control }) -> POST /mission/api/assist/command.

/** The core of a node with no machines: only core.hello and fleet.status say anything. */
class NoFleetCore extends Core {
  override async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "core.hello") return super.call<T>(method, params);
    return (method === "fleet.status" ? { nodes: [], health: [] } : {}) as T;
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** wireUiOverlord with its chat turns and /steer /stop /btw on `fakeTurns`, behind a real server. */
async function turnsRig(fakeTurns: object, extra: object = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r12x-ov-"));
  const port = new NoFleetCore();
  const ui = wireUiOverlord({
    port: port as never, append: async () => [], router: {}, ledger: port as never, fleetStatus: async () => ({ nodes: [], health: [] }),
    config: {}, onError: (e: unknown) => { throw e; }, configDir: dir, stateDir: dir,
    runTurn: overlordRunTurn(fakeTurns as never), control: assistControlFromTurns(agentControlOf(fakeTurns as never), "overlord-assist"), ...extra,
  } as never);
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  return { dir, server, base, H };
}

async function setup(opts: { steerResult?: { queued?: string } | undefined } = {}) {
  const turnCalls: Array<{ agent: string; prompt: string; session_id?: string }> = [];
  const cancels: Array<[string, string]> = [];
  const steers: Array<[string, string, string, string]> = [];
  const btws: Array<[string, string, string]> = [];
  let release!: (text: string) => void;
  let gate = new Promise<string>((r) => { release = r; });
  const fakeTurns = {
    listAgents: async () => ["overlord-assist"],
    async turn(agent: string, prompt: string, o?: { session_id?: string }) {
      turnCalls.push({ agent, prompt, ...(o?.session_id ? { session_id: o.session_id } : {}) });
      const text = await gate;
      return { text, stop_reason: "end" };
    },
    async cancel(agent: string, sid: string) { cancels.push([agent, sid]); },
    async steer(agent: string, sid: string, text: string, by: string) { steers.push([agent, sid, text, by]); return opts.steerResult as never; },
    async btw(agent: string, sid: string, q: string) { btws.push([agent, sid, q]); return `side answer to ${q}`; },
  };
  const { dir, server, base, H } = await turnsRig(fakeTurns);
  const history = async () => ((await (await fetch(`${base}/assist?screen=operate&mission_id=m1`, { headers: H })).json()) as { messages: Array<{ role: string; text: string; side?: boolean }> }).messages;
  const ask = (text: string) => fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text, mission_id: "m1" }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const command = (body: Record<string, unknown>, headers: Record<string, string> = H) =>
    fetch(`${base}/assist/command`, { method: "POST", headers, body: JSON.stringify({ screen: "operate", mission_id: "m1", ...body }) }).then(async (r) => ({ status: r.status, body: (await r.json()) as any }));
  const blocked = async () => {
    for (let i = 0; i < 300 && turnCalls.length === 0; i++) await sleep(10);
    assert.ok(turnCalls.length > 0, "the ask never reached turns.turn");
    return turnCalls[0]!;
  };
  const close = async () => { release(JSON.stringify({ say: "cleanup", patch: null })); server.close(); await sleep(20); fs.rmSync(dir, { recursive: true, force: true }); };
  void gate;
  return { turnCalls, cancels, steers, btws, release: (t: string) => release(t), history, ask, command, blocked, close };
}

test("R123 overlord: /steer while an ask runs reaches turns.steer in the SAME session as the blocked turn", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    assert.equal(turn.agent, "overlord-assist");
    assert.ok(turn.session_id, "the turn runs in a session");
    const r = await t.command({ command: "steer", text: "use the blue one" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.say, "steering: use the blue one");
    assert.deepEqual(t.steers, [["overlord-assist", turn.session_id!, "use the blue one", "alice"]]);
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /steer answered with queued follow_up says it is kept for the next turn", async () => {
  const t = await setup({ steerResult: { queued: "follow_up" } });
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "steer", text: "later please" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.match(r.body.say, /steering: later please \(kept for the next turn\)/);
    assert.equal(t.steers[0]![1], turn.session_id);
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /btw while the turn is blocked calls turns.btw, answer is a side note in history, never in the blocked turn", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "btw", text: "what colour is it?" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.say, "side answer to what colour is it?");
    assert.equal(r.body.side, true);
    assert.deepEqual(t.btws, [["overlord-assist", turn.session_id!, "what colour is it?"]]);
    const h = await t.history();
    const owner = h.find((m) => m.role === "owner" && m.text === "/btw what colour is it?");
    const ans = h.find((m) => m.role === "agent" && m.text === "side answer to what colour is it?");
    assert.ok(owner && owner.side === true, JSON.stringify(h));
    assert.ok(ans && ans.side === true, JSON.stringify(h));
    assert.ok(!t.turnCalls[0]!.prompt.includes("what colour is it?"), "the blocked turn's prompt never has the question");
    assert.equal(t.turnCalls.length, 1, "no extra agent turn for the side question");
    t.release(JSON.stringify({ say: "done", patch: null }));
    await pending;
  } finally { await t.close(); }
});

test("R123 overlord: /stop cancels the live turn; the late answer of the cancelled turn never lands in the chat", async () => {
  const t = await setup();
  try {
    const pending = t.ask("do the long thing");
    const turn = await t.blocked();
    const r = await t.command({ command: "stop", text: "" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(t.cancels, [["overlord-assist", turn.session_id!]]);
    assert.equal(r.body.kind, "stop");
    t.release(JSON.stringify({ say: "LATE ANSWER FROM CANCELLED TURN", patch: null }));
    const a = await pending;
    assert.equal(a.status, 200, JSON.stringify(a.body));
    assert.equal(a.body.say, "Stopped.");
    const h = await t.history();
    assert.ok(h.some((m) => m.role === "owner" && m.text === "/stop"), "history is read for the right chat: " + JSON.stringify(h));
    assert.ok(!h.some((m) => m.text.includes("LATE ANSWER")), JSON.stringify(h));
  } finally { await t.close(); }
});

test("R123 overlord: a bad command is 400 and no login is 401", async () => {
  const t = await setup();
  try {
    const bad = await t.command({ command: "explode", text: "x" });
    assert.equal(bad.status, 400, JSON.stringify(bad.body));
    const none = await t.command({ command: "stop" }, { "content-type": "application/json" });
    assert.equal(none.status, 401, JSON.stringify(none.body));
    assert.equal(t.cancels.length, 0);
  } finally { await t.close(); }
});

// ---- R124 (Kheira v1.0.7): the overlord page's Agent Chat shows what the agent does, step by step, on the chat's existing poll,
// through wireUiOverlord({ runTurn, control, approvals }) -> GET/POST /mission/api/assist.

type Ev = { type?: string; data?: Record<string, unknown> };

test("R124 overlord: live lines on the poll in order, steer and approval too, folded onto the reply, password never shown", async () => {
  const approvals = createChatApprovals({ decide: async () => undefined });
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let reached = false;
  const fakeTurns = {
    listAgents: async () => ["overlord-assist"],
    async turn(_agent: string, _prompt: string, o?: { session_id?: string; onEvent?: (e: Ev) => void }) {
      const ev = o?.onEvent ?? (() => undefined);
      const call = (id: string, tool: string, args: unknown, ok: boolean, summary = ""): void => {
        ev({ type: "tool_execution_start", data: { tool_call_id: id, tool, args } });
        ev({ type: "tool_execution_end", data: { tool_call_id: id, ok, summary, duration_ms: 2 } });
      };
      call("1", "skill_view", { name: "Turn on live flight" }, true);
      call("2", "pane_act", { pane_id: "p", kind: "click", text: "Live Flights" }, true);
      approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p", step: 3, kind: "click", label: "Book the flight", summary: "", wait_ms: 60_000, deadline: Date.now() + 60_000 });
      reached = true;
      await gate;
      call("3", "pane_act", { pane_id: "p", kind: "type", ref: "e7", text: "hunter2-Secret!" }, false, "E_NOT_FOUND: no field e7");
      return { text: JSON.stringify({ say: "All set.", patch: null }), stop_reason: "end" };
    },
    async cancel() {},
    async steer() { return { ok: true, queued: "steer" } as never; },
    async btw() { return ""; },
  };
  const { dir, server, base, H } = await turnsRig(fakeTurns, { approvals });
  const poll = async () => (await (await fetch(`${base}/assist?screen=operate&mission_id=m1`, { headers: H })).json()) as { working?: boolean; steps?: Array<{ text: string }>; messages: Array<{ role: string; steps?: unknown[] }> };
  try {
    const asking = fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "turn on live flights", mission_id: "m1" }) }).then((r) => r.json() as Promise<{ say: string; steps?: Array<{ text: string }> }>);
    for (let i = 0; i < 300 && !reached; i++) await sleep(10);
    assert.ok(reached, "the turn never started");
    const live = await poll();
    assert.equal(live.working, true);
    assert.deepEqual(live.steps!.map((s) => s.text), ["opened skill: Turn on live flight", "done", "clicked Live Flights", "done", "waiting for your approval: Book the flight"]);
    const steer = await fetch(`${base}/assist/command`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", mission_id: "m1", command: "steer", text: "use the cheaper one" }) });
    assert.equal(steer.status, 200);
    assert.equal((await poll()).steps!.at(-1)!.text, "got your guidance: use the cheaper one");
    release();
    const done = await asking;
    assert.match(done.say, /All set\./);
    assert.deepEqual(done.steps!.slice(-2).map((s) => s.text), ["typed into item e7", "failed: no field e7"]);
    assert.ok(!JSON.stringify(done).includes("hunter2"));
    const after = await poll();
    assert.equal(after.steps, undefined, "no live lines once the turn ended");
    assert.equal(after.messages.find((m) => m.role === "agent" && m.steps)?.steps?.length, 8, "the reply keeps its steps for folding");
  } finally {
    release();
    server.close();
    await sleep(20);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// card t_b72683f0 (design 5.4, CC4): take_work as a tool of the Overlord's chat agent. The agent's tool reaches the node over the
// bus method fleet.take_work, while the owner's chat turn runs; the node answers within a slice or with a job to ask again about.
type TakeReply = { done: boolean; ok?: boolean; text?: string; job?: string };
const takeWorkCall = (params: object, agent = "overlord-assist", sliceMs = 5000): Promise<TakeReply> => {
  const handlers = (overlordWire as any).fleetWorkBusHandlers({ sliceMs });
  return handlers["fleet.take_work"](agent, params);
};
/** An r50Rig whose Overlord agent runs `during` inside its turn, as the agent's tool calls do; `run` sends one owner message. */
async function toolRig(during: (session_id: string, rig: Awaited<ReturnType<typeof r50Rig>>) => Promise<void>, opts: { state?: string; missionService?: object } = {}) {
  let failure: unknown;
  let turns = 0;
  const rig: Awaited<ReturnType<typeof r50Rig>> = await r50Rig({
    state: opts.state ?? "running",
    minionReplies: [],
    ...(opts.missionService ? { missionService: opts.missionService } : {}),
    overlordTurn: async (session_id) => {
      if (turns++ > 0) return;
      try { await during(session_id, rig); } catch (err) { failure = err; }
    },
  });
  const run = async () => {
    await rig.ask({ text: "run mission testrun 4", mission_id: "M1" });
    if (failure) throw failure;
    assert.ok(turns > 0, "the Overlord's agent turn ran");
  };
  return { rig, run };
}
const taskResult = (rig: Awaited<ReturnType<typeof r50Rig>>, task_id: string, text: string): void => {
  for (const s of rig.core.subs.filter((x) => x.kinds.includes("task.result"))) s.cb({ from: "m1.example.test", envelope: { kind: "task.result", payload: { task_id, text, outcome: "done" } } } as never);
};
const waitTaken = async (rig: Awaited<ReturnType<typeof r50Rig>>, n: number): Promise<void> => {
  for (let i = 0; i < 100 && rig.taken.length < n; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(rig.taken.length, n);
};

test("CC4: fleet.take_work hands the job to effibit01, answers 'not yet' within its slice and then the machine agent's whole answer, which is also posted in the chat", async () => {
  assert.equal((overlordWire as any).TAKE_WORK_BUS_METHOD, "fleet.take_work");
  const long = `Mission Control is open. ${"Scout runs on nous:deepseek/deepseek-v4-pro. ".repeat(60)}END`;
  const { rig, run } = await toolRig(async (sid, rig) => {
    const session_id = `${sid}~r3`; // a rolled-over agent session still belongs to the same chat
    // one handlers instance, as wire_services.ts makes: the job lives in it between the first call and the asking again
    const call = (params: object): Promise<TakeReply> => handlers["fleet.take_work"]("overlord-assist", params);
    const handlers = (overlordWire as any).fleetWorkBusHandlers({ sliceMs: 30 });
    const first = await call({ session_id, machine: "effibit01", instruction: "open Mission Control" });
    assert.equal(first.done, false);
    assert.ok(first.job);
    await waitTaken(rig, 1);
    assert.equal(rig.taken[0].node, "m1.example.test");
    assert.equal(rig.taken[0].mission_id, "M1");
    assert.deepEqual(rig.taken[0].request, { instruction: "open Mission Control" });
    taskResult(rig, "T1", long);
    let last = await call({ session_id, job: first.job });
    for (let i = 0; i < 200 && !last.done; i++) last = await call({ session_id, job: first.job });
    assert.deepEqual(last, { done: true, ok: true, text: long });
    const gone = await call({ session_id, job: "no-such-job" });
    assert.equal(gone.done, true);
    assert.equal(gone.ok, false);
  });
  try {
    await run();
    const msg = (await rig.history()).find((m) => m.role === "agent" && m.text.startsWith("effibit01: "));
    assert.ok(msg && msg.text.endsWith("END") && msg.text.length > 2000, "effibit01's answer is a message of its own, whole");
  } finally { await rig.close(); }
});

test("CC4: fleet.take_work refuses in plain words and makes no task: unknown machine, offline machine, another agent", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    assert.deepEqual(await takeWorkCall({ session_id, machine: "nope", instruction: "x" }), { done: true, ok: false, text: "No machine called nope." });
    const call = rig.core.call.bind(rig.core);
    rig.core.call = (async (method: string, params?: any) => (method === "fleet.status" ? { nodes: [{ node_id: "m2.example.test", state: "active", name: "linuxbox" }], health: [{ node_id: "m2.example.test", state: "unhealthy" }] } : call(method, params))) as never;
    assert.deepEqual(await takeWorkCall({ session_id, machine: "linuxbox", instruction: "x" }), { done: true, ok: false, text: "linuxbox is offline." });
    rig.core.call = call as never;
    for (const agent of ["worker", "overlord", "minion-agent"]) {
      const r = await takeWorkCall({ session_id, machine: "effibit01", instruction: "x" }, agent);
      assert.equal(r.done, true, agent);
      assert.equal(r.ok, false, agent);
    }
  });
  try {
    await run();
    assert.equal(rig.taken.length, 0);
  } finally { await rig.close(); }
});

test("CC4: fleet.take_work answers only during the owner's chat turn of an open mission", async () => {
  let sid = "";
  const open = await toolRig(async (session_id) => { sid = session_id; });
  try {
    await open.run();
    const after = await takeWorkCall({ session_id: sid, machine: "effibit01", instruction: "x" });
    assert.equal(after.done, true);
    assert.equal(after.ok, false);
    assert.match(String(after.text), /only while/i);
    assert.equal(open.rig.taken.length, 0);
  } finally { await open.rig.close(); }
  const closed = await toolRig(async (session_id) => {
    const r = await takeWorkCall({ session_id, machine: "effibit01", instruction: "x" });
    assert.equal(r.done, true);
    assert.equal(r.ok, false);
    assert.match(String(r.text), /closed/i);
  }, { state: "done" });
  try {
    await closed.run();
    assert.equal(closed.rig.taken.length, 0);
  } finally { await closed.rig.close(); }
  const gone = await takeWorkCall({ session_id: sid, machine: "effibit01", instruction: "x" });
  assert.equal(gone.ok, false, "after the Overlord's wiring is closed nothing is handed out");
});

test("CC4: one hand-off per machine in one owner request; only a clean-up step may follow", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    const hand = async (instruction: string, n: number): Promise<TakeReply> => {
      const p = takeWorkCall({ session_id, machine: "effibit01", instruction });
      await waitTaken(rig, n);
      taskResult(rig, `T${n}`, `done: ${instruction}`);
      return p;
    };
    assert.deepEqual(await hand("open Mission Control", 1), { done: true, ok: true, text: "done: open Mission Control" });
    const second = await takeWorkCall({ session_id, machine: "effibit01", instruction: "read Scout's model" });
    assert.equal(second.ok, false);
    assert.match(String(second.text), /already has ALL of its steps/);
    assert.equal(rig.taken.length, 1);
    assert.equal((await hand("clean up: close the apps you opened", 2)).ok, true);
  });
  try { await run(); } finally { await rig.close(); }
});

test("CC4: a mission's steps are not handed out: they become the plan card, as on the JSON way", async () => {
  let asked = 0;
  const { rig, run } = await toolRig(async (session_id) => {
    const r = await takeWorkCall({ session_id, machine: "effibit01", instruction: "testrun 4", steps: ["open Mission Control", "read Scout's model"] });
    assert.deepEqual(r, { done: true, ok: true, text: "Not handed to effibit01: the mission's steps run only as a new run after the owner approves its plan card. The plan waits for your approval." });
  }, { missionService: { planRun: async () => (asked++, { said: "The plan waits for your approval." }) } });
  try {
    await run();
    assert.equal(asked, 1);
    assert.equal(rig.taken.length, 0);
  } finally { await rig.close(); }
});

test("CC4: fleet.take_work to the main machine itself (its own local minion) waits for the task result from the ledger", async () => {
  const long = `Agents: Scout, Planner. ${"detail ".repeat(400)}END`;
  const events: Array<{ seq: number; kind: string; payload: unknown }> = [];
  const { rig, run } = await toolRig(async (session_id, rig) => {
    const call = rig.core.call.bind(rig.core);
    rig.core.call = (async (method: string, params?: any) => {
      if (method === "ledger.head") return { seq: 5, hash: "h" };
      if (method === "ledger.read") return { events: events.filter((e) => e.seq >= params.from_seq) };
      return call(method, params);
    }) as never;
    const p = takeWorkCall({ session_id, machine: "main machine", instruction: "list the agents" });
    await waitTaken(rig, 1);
    assert.equal(rig.taken[0].node, "ov.example.test");
    events.push({ seq: 6, kind: "task_result", payload: { task_id: "T1", text: long, outcome: "done" } });
    assert.deepEqual(await p, { done: true, ok: true, text: long });
  });
  try {
    await run();
    const msg = (await rig.history()).find((m) => m.role === "agent" && m.text.startsWith("main machine: "));
    assert.ok(msg && msg.text.endsWith("END"));
  } finally { await rig.close(); }
});

// CC7: the hand-off rules that the Overlord chat's deleted JSON loop used to run are the take_work host's.
const FIVE_STEPS = ["open the console", "open the Agents page", "read the #scribe model", "report to the overlord", "clean up"];

test("D48: five steps for effibit01 go out as ONE hand-off carrying all five steps in the owner's order", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    const p = takeWorkCall({ session_id, machine: "effibit01", instruction: "the five steps", steps: FIVE_STEPS });
    await waitTaken(rig, 1);
    taskResult(rig, "T1", "all five done");
    assert.deepEqual(await p, { done: true, ok: true, text: "all five done" });
  });
  try {
    await run();
    assert.equal(rig.taken.length, 1, "one task for the machine");
    assert.deepEqual(rig.taken[0].request.steps, FIVE_STEPS);
  } finally { await rig.close(); }
});

test("D48 repro (testrun 6): a helper that hands the steps one by one, clean-up 2nd, no longer makes 5 tasks", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    for (const instruction of ["open the console", "clean up", "open the Agents page", "read the #scribe model", "report to the overlord"]) {
      const n = rig.taken.length;
      const p = takeWorkCall({ session_id, machine: "effibit01", instruction });
      if (instruction === "open the console" || instruction === "clean up") {
        await waitTaken(rig, n + 1);
        taskResult(rig, `T${n + 1}`, "ok");
        assert.equal((await p).ok, true, instruction);
      } else {
        assert.match(String((await p).text), /already has ALL of its steps in one task/, instruction);
      }
    }
  });
  try {
    await run();
    assert.deepEqual(rig.taken.map((t) => t.request.instruction), ["open the console", "clean up"]);
  } finally { await rig.close(); }
});

test("D48: a clean-up step handed after the machine's steps is still allowed (it comes last)", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    const first = takeWorkCall({ session_id, machine: "effibit01", instruction: "work", steps: FIVE_STEPS.slice(0, 4) });
    await waitTaken(rig, 1);
    taskResult(rig, "T1", "ok");
    assert.equal((await first).ok, true);
    const last = takeWorkCall({ session_id, machine: "effibit01", instruction: "Step 5: clean up" });
    await waitTaken(rig, 2);
    taskResult(rig, "T2", "clean");
    assert.deepEqual(await last, { done: true, ok: true, text: "clean" });
  });
  try {
    await run();
    assert.deepEqual(rig.taken.map((t) => t.request.instruction), ["work", "Step 5: clean up"]);
  } finally { await rig.close(); }
});

test("an open selected mission: the helper still hands a step to a machine (D38 unchanged)", async () => {
  const { rig, run } = await toolRig(async (session_id, rig) => {
    const p = takeWorkCall({ session_id, machine: "effibit01", instruction: "read the repo" });
    await waitTaken(rig, 1);
    taskResult(rig, "T1", "read");
    assert.deepEqual(await p, { done: true, ok: true, text: "read" });
  });
  try {
    await run();
    assert.equal(rig.taken.length, 1);
    assert.equal(rig.taken[0].mission_id, "M1");
  } finally { await rig.close(); }
});

test("D12: a chat request for a new run of the mission gives one plan card for the owner and no assign (handOff never hands out a mission's steps)", async () => {
  const plans: string[] = [];
  const steps = ["open the map", "search Changi", "report"];
  const { rig, run } = await toolRig(async (session_id) => {
    for (const machine of ["effibit01", "main machine"]) {
      const r = await takeWorkCall({ session_id, machine, instruction: "run the mission", steps });
      assert.match(String(r.text), /plan card/, "the helper hears that the run waits for the owner's approval");
    }
  }, { missionService: { planRun: async (mission_id: string) => (plans.push(mission_id), { said: "I am planning run 16; its plan card will be in this chat for your approval." }) } });
  try {
    await run();
    assert.equal(rig.taken.length, 0, "no task was handed out");
    assert.deepEqual(plans, ["M1"], "one plan card asked for, once");
  } finally { await rig.close(); }
});

test("D12: while run 15 is still running the helper hands nothing out and the chat says so in plain words", async () => {
  const busy = "Run 15 of Changi flights is still running; stop it first or wait.";
  let plans = 0;
  const { rig, run } = await toolRig(async (session_id) => {
    assert.deepEqual(await takeWorkCall({ session_id, machine: "effibit01", instruction: "check the flights again" }), { done: true, ok: false, text: busy });
  }, { missionService: { runBusy: async () => busy, planRun: async () => (plans++, { said: "" }) } });
  try {
    await run();
    assert.equal(rig.taken.length, 0, "no task while the run runs");
    assert.equal(plans, 0, "no new plan while the run runs");
    assert.ok((await rig.history()).some((m) => m.text.includes(busy)), "the owner reads it in the mission's chat");
  } finally { await rig.close(); }
});

test("CC4: startServices serves fleet.take_work to the agents on the same bus handlers as the terminal OK", () => {
  const src = fs.readFileSync(new URL("./wire_services.ts", import.meta.url), "utf8");
  assert.match(src, /busHandlers: \{.*execApprovalBusHandlers\(.*\.\.\.fleetWorkBusHandlers\(\)/);
});

test("CC4: agents.ts serves fleet.take_work on a connected agent's bus peer", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/overlord-assist.toml": 'schema_version = 1\npersona = "a"\nrole = "assistant"\nmodel = "claude-sonnet-4-6"\n' });
  let peer: JsonRpcPeer | undefined;
  const core = await startFakeCore(dir, {
    onAgent: async (ctx) => {
      peer = ctx.peer;
      await ctx.peer.call("bus.hello", { agent: ctx.agent, launch_id: ctx.launchId, version: "0.1.0" }).catch(() => undefined);
    },
  });
  const agents = new AgentManager({ core: new CoreClient({ endpoint: core.endpoint }), configDir, idleCheckMs: 0, busExtensions: { handlers: overlordWire.fleetWorkBusHandlers() } });
  t.after(async () => {
    agents.closeAll();
    await core.close();
  });
  await agents.startAgent("overlord-assist");
  await waitFor(() => peer !== undefined, 2000, "hello");
  // asking about a job that does not exist gets fleetWorkBusHandlers' own refusal, whichever chat wiring an earlier test left
  assert.deepEqual(await peer!.call(overlordWire.TAKE_WORK_BUS_METHOD, { session_id: "s1", job: "no-such-job" }), { done: true, ok: false, text: "I lost track of that hand-off. If the machine answers, its answer appears in this chat." });
});

test("CC5: a fake turn with stop_reason error reaches assist as stop_reason error", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc5-err-"));
  const core = new Core();
  const ui = wireUiOverlord({
    port: core,
    append: async () => [],
    router: {},
    ledger: core,
    fleetStatus: () => core.call("fleet.status"),
    config: {},
    onError: (e) => { throw e; },
    configDir: dir,
    stateDir: dir,
    runTurn: async () => ({ text: "partial words", stop_reason: "error" }),
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    const res = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click Save" }) });
    const body = (await res.json()) as any;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.stop_reason, "error");
    assert.match(body.say, /partial words/);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await ui();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CC5: a native pane act during a helper turn is counted as the owner's (no approval card in trust mode) and its report is returned", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc5-owner-"));
  const core = fakeCore({ decision: "never" });
  const control = createAgentControl();
  const ctl = new PaneController({
    api: core.api,
    ownerTurns: control.ownerTurns,
    localDecisions: control.localDecisions,
    onApprovalNotice: control.onApprovalNotice,
    approvalWaitMs: 60,
  });
  ctl.setModeGate(() => ({ decision: "confirm", rule: "operator_rule", mode: "operator" }));
  const { pane } = await ctl.open({ agentId: "overlord-assist", sessionId: "s-cc5", url: "https://shop.example/orders" });
  const ref = (await ctl.get(pane.pane_id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;

  const port = new Core();
  const ui = wireUiOverlord({
    port,
    append: async () => [],
    router: {},
    ledger: port,
    fleetStatus: () => port.call("fleet.status"),
    config: {},
    onError: (e) => { throw e; },
    configDir: dir,
    stateDir: dir,
    ownerTurns: control.ownerTurns,
    approvals: control.approvals,
    runTurn: async () => {
      assert.equal(control.ownerTurns.active("overlord-assist"), true);
      const acted = await ctl.act(pane.pane_id, "overlord-assist", { kind: "click", ref });
      assert.equal(acted.ok, true);
      return { text: JSON.stringify({ say: "Clicked View order.", patch: null }), stop_reason: "end" };
    },
  });
  const server = http.createServer((req, res) => void ui.http(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api`;
  const H = { "content-type": "application/json", "Trellis-Login": "alice" };
  try {
    const res = await fetch(`${base}/assist`, { method: "POST", headers: H, body: JSON.stringify({ screen: "operate", text: "click View order" }) });
    const body = (await res.json()) as any;
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.equal(body.stop_reason, "end");
    assert.ok(Array.isArray(body.reports));
    assert.equal(body.reports.length, 1);
    assert.equal(body.reports[0].ok, true);
    assert.equal(body.reports[0].kind, "click");
    assert.equal(control.approvals.messages().length, 0);
    assert.equal(control.ownerTurns.active("overlord-assist"), false);

    // Outside a helper turn, the same pane act hits trust mode and creates a pending approval.
    const outside = ctl.act(pane.pane_id, "overlord-assist", { kind: "click", ref });
    for (let i = 0; i < 30 && control.approvals.messages().length === 0; i++) await sleep(5);
    assert.equal(control.approvals.messages().length, 1);
    assert.equal(control.approvals.messages()[0]!.approval.state, "pending");
    control.approvals.cancelAll();
    const outRes = await outside;
    assert.equal(outRes.ok, false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    await ui();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("CC5 wiring: main.ts forwards agentControl.ownerTurns to startServices alongside chatApprovals", () => {
  const src = fs.readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.match(src, /startServices\(\{[\s\S]*?chatApprovals:\s*agentControl\.approvals,[\s\S]*?ownerTurns:\s*agentControl\.ownerTurns,/);
});

test("CC5 wiring: startServices forwards ownerTurns through startMissions to wireUiOverlord, carrying stop_reason and owner-turn reports", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc5-live-"));
  const sock = path.join(dir, "canvas.sock");
  const bridge = {
    async fleetStatus() { return { nodes: [] } as never; },
    async publishWatch() { return true; },
    async subscribeLive() { return { close() {} }; },
  } as unknown as CoreBridge;
  const canvas = await startCanvasServer({ core: bridge, socketPath: sock });
  const paneCore = fakeCore({ decision: "never" });
  const control = createAgentControl();
  const ctl = new PaneController({
    api: paneCore.api,
    ownerTurns: control.ownerTurns,
    localDecisions: control.localDecisions,
    onApprovalNotice: control.onApprovalNotice,
    approvalWaitMs: 60,
  });
  ctl.setModeGate(() => ({ decision: "confirm", rule: "operator_rule", mode: "operator" }));
  const { pane } = await ctl.open({ agentId: "overlord-assist", sessionId: "s-cc5-live", url: "https://shop.example/orders" });
  const ref = (await ctl.get(pane.pane_id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;

  let notify: (p: unknown) => void = () => {};
  let turnSeq = 0;
  let activeDuringTurn = false;
  const rpc: AuxRpc = {
    async call<T>(method: string, params?: unknown): Promise<T> {
      if (method === "agent.list") return { agents: [{ agent: "overlord" }, { agent: "overlord-assist" }] } as T;
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "session.warm") return {} as T;
      if (method === "chat.send") {
        const p = params as { agent: string; session_id?: string };
        const turn_id = `t-${++turnSeq}`;
        const sid = p.session_id ?? "s-cc5";
        void (async () => {
          if (turnSeq === 1) {
            activeDuringTurn = control.ownerTurns.active("overlord-assist");
            await ctl.act(pane.pane_id, "overlord-assist", { kind: "click", ref });
            notify({ agent: p.agent, session_id: sid, turn_id, type: "message_end", data: { content: [{ type: "text", text: JSON.stringify({ say: "Clicked View order.", patch: null }) }] } });
            notify({ agent: p.agent, session_id: sid, turn_id, type: "turn_end", data: { stop_reason: "end" } });
          } else {
            notify({ agent: p.agent, session_id: sid, turn_id, type: "message_end", data: { content: [{ type: "text", text: "partial words" }] } });
            notify({ agent: p.agent, session_id: sid, turn_id, type: "turn_end", data: { stop_reason: "error" } });
          }
        })();
        return { session_id: sid, turn_id } as T;
      }
      throw new Error(`unexpected ${method}`);
    },
    onNotification(m, cb) {
      if (m === "event") notify = cb;
    },
  };

  const req = (p: string, body: unknown): Promise<{ status: number; text: string }> =>
    new Promise((resolve, reject) => {
      const data = JSON.stringify(body);
      const r = http.request(
        { socketPath: sock, method: "POST", path: p, headers: { "Trellis-Login": "alice", "content-type": "application/json", "content-length": Buffer.byteLength(data) } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString("utf8") }));
        },
      );
      r.on("error", reject);
      r.end(data);
    });

  const core = new NoFleetCore();
  const services = await startServices({
    core: null,
    configDir: path.join(dir, "cfg"),
    stateDir: path.join(dir, "state"),
    canvas,
    fleetCore: core,
    missionsCore: core,
    tickMs: 60_000,
    pollMs: 60_000,
    chatApprovals: control.approvals,
    ownerTurns: control.ownerTurns,
    onError: (e) => { throw e; },
    connectTurns: () => createAuxTurns(rpc),
  });
  try {
    const r1 = await req("/mission/api/assist", { screen: "operate", text: "click View order" });
    const b1 = JSON.parse(r1.text) as { stop_reason?: string; reports?: Array<{ ok: boolean; kind: string }> };
    assert.equal(r1.status, 200, r1.text);
    assert.equal(activeDuringTurn, true, "startServices -> startMissions -> wireUiOverlord must keep ownerTurns active during helper turn");
    assert.equal(b1.stop_reason, "end");
    assert.equal(b1.reports?.length, 1);
    assert.equal(b1.reports?.[0]?.ok, true);
    assert.equal(b1.reports?.[0]?.kind, "click");
    assert.equal(control.approvals.messages().length, 0);
    assert.equal(control.ownerTurns.active("overlord-assist"), false);

    const r2 = await req("/mission/api/assist", { screen: "operate", text: "click Save" });
    const b2 = JSON.parse(r2.text) as { stop_reason?: string; say?: string };
    assert.equal(r2.status, 200, r2.text);
    assert.equal(b2.stop_reason, "error");
    assert.match(b2.say ?? "", /partial words/);
  } finally {
    control.approvals.cancelAll();
    await services.close();
    await canvas.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
