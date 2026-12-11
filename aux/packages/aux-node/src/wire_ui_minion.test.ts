// Entry test (T212): terminal.run reaches the terminal handler through startServices -> startFleet (minion branch);
// the node's core term.run gets the message's approved_by and terminal.out goes back via fleet.send.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CURRENT_EXT_VERSION } from "../../mission/src/browserext/service.ts";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { startServices } from "./wire_services.ts";
import { createAuxTurns } from "./wire_turns.ts";

class FakeCore implements MissionsCorePort {
  role = "minion";
  calls: Array<{ method: string; params: any }> = [];
  cbs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  agents: Array<{ agent: string }>;
  constructor(agents: Array<{ agent: string }>) {
    this.agents = agents;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "term.run") return { exit_code: 0, output: "hi\n", truncated: false, decision: "ask_approved" } as T;
    if (method === "fleet.send") return {} as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    this.cbs.push({ kinds, cb });
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string }>) {
    return events.map((_e, i) => ({ event_id: `ev-${i}`, seq: i + 1, hash: "h" }));
  }
  async ledgerRead() {
    return [];
  }
  async reply() {}
  emit(kind: string, payload: unknown) {
    for (const s of this.cbs.filter((c) => c.kinds.includes(kind))) s.cb({ from: "ov", envelope: { kind, sender: "ov", payload } });
  }
}

async function until(cond: () => boolean, what: string, ms = 8000): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

async function boot(core: FakeCore) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tui-"));
  const errors: unknown[] = [];
  const services = await startServices({
    core: null,
    stateDir: path.join(dir, "state"),
    fleetCore: core,
    missionsCore: core,
    onError: (e) => errors.push(e),
    connectTurns: () => createAuxTurns({ async call() { return { agents: core.agents } as never; }, onNotification() {} }),
  });
  return { services, errors };
}

const sent = (core: FakeCore) => core.calls.filter((c) => c.method === "fleet.send" && c.params.kind === "terminal.out");

test("minion: terminal.run calls core term.run with approved_by and answers terminal.out", async () => {
  const core = new FakeCore([{ agent: "worker" }]);
  const { services, errors } = await boot(core);
  try {
    assert.equal(core.cbs.filter((c) => c.kinds.includes("terminal.run")).length, 1, "registered once");
    core.emit("terminal.run", { request_id: "r1", command: "echo hi", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    const t = core.calls.find((c) => c.method === "term.run")!;
    assert.equal(t.params.approved_by, "owner");
    assert.equal(t.params.agent, "worker");
    assert.equal(sent(core)[0]!.params.payload.output, "hi\n");
    assert.equal(sent(core)[0]!.params.payload.request_id, "r1");
    assert.deepEqual(errors, []);
  } finally {
    await services.close();
  }
});

test("minion: a redelivered terminal.run runs the command once", async () => {
  const core = new FakeCore([{ agent: "worker" }]);
  const { services } = await boot(core);
  try {
    core.emit("terminal.run", { request_id: "r3", command: "echo hi", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    core.emit("terminal.run", { request_id: "r3", command: "echo hi", approved_by: "owner" });
    await new Promise((r) => setTimeout(r, 150));
    assert.equal(core.calls.filter((c) => c.method === "term.run").length, 1);
  } finally {
    await services.close();
  }
});

test("minion: no agent answers terminal.out with an error instead of dropping", async () => {
  const core = new FakeCore([]);
  const { services } = await boot(core);
  try {
    core.emit("terminal.run", { request_id: "r2", command: "ls", approved_by: "owner" });
    await until(() => sent(core).length === 1, "terminal.out");
    assert.equal(sent(core)[0]!.params.payload.error, "no agent on this machine");
    assert.ok(!core.calls.some((c) => c.method === "term.run"));
  } finally {
    await services.close();
  }
});

test("wireUiMinion dispose unregisters", async () => {
  const { wireUiMinion } = await import("./wire_ui_minion.ts");
  let off = 0;
  const port = { subscribe: () => () => void off++ } as never;
  const d = wireUiMinion({ port, agent: async () => undefined, onError() {} });
  await d();
  assert.equal(off, 1);
});

// ---- minion pages wiring (card T218) ----------------------------------------------------------------------------

test("joinFromFleetStatus maps the core's minion state to none / pending / joined", async () => {
  const { joinFromFleetStatus } = await import("./wire_ui_minion.ts");
  const at = (state: string, overlord?: string) => joinFromFleetStatus({ call: async () => ({ state, overlord }) as never })();
  assert.deepEqual(await at("unpinned"), { state: "none" });
  assert.deepEqual(await at("connecting", "ov-key"), { state: "pending", overlord: "ov-key" });
  assert.deepEqual(await at("connected", "ov-key"), { state: "joined", overlord: "ov-key" });
  assert.deepEqual(await at("read-only", "ov-key"), { state: "joined", overlord: "ov-key" });
});

test("the task tracker lists task.assign newest first with the runner's state", async () => {
  const { createTaskTracker } = await import("./wire_ui_minion.ts");
  const core = new FakeCore([]);
  const states = new Map<string, "queued" | "running" | "done" | "blocked">();
  const tr = createTaskTracker({ port: core, state: (id) => states.get(id) });
  core.emit("task.assign", { task_id: "t1", run_id: "r1", body: "Write the report\nmore lines" });
  core.emit("task.assign", { task_id: "t2", run_id: "r2", mission_id: "m1", body: { instruction: "Check logs" } });
  core.emit("task.assign", { task_id: "t2", run_id: "r2", body: "dup" });
  states.set("t1", "running");
  const list = await tr.tasks();
  assert.deepEqual(list.map((t) => [t.task_id, t.title, t.state, t.mission_id]), [
    ["t2", "Check logs", "queued", "m1"],
    ["t1", "Write the report", "running", undefined],
  ]);
  tr.close();
});

test("the minion chat sends one turn to the default agent and keeps the history; no agent is E_UNAVAILABLE", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const turns: Array<[string, string]> = [];
  const chat = createMinionChat({
    turns: async () => ({ turn: async (a: string, t: string) => (turns.push([a, t]), { stop_reason: "end", text: " fine " }) }),
    agent: async () => "worker",
  });
  assert.equal(await chat.ask("how are you"), "fine");
  assert.deepEqual(turns, [["worker", "how are you"]]);
  assert.deepEqual(chat.history().map((m) => [m.role, m.text]), [["owner", "how are you"], ["agent", "fine"]]);
  const none = createMinionChat({ turns: async () => ({ turn: async () => ({ stop_reason: "end" }) }), agent: async () => undefined });
  await assert.rejects(none.ask("hi"), (e: { code?: string }) => e.code === "E_UNAVAILABLE");
});

test("R47: minion chat prefixes agentName once and strips leading owner address", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const replies = ["ngom: hi", "Cheng, done", "Overlord: Overlord: x", "Normal reply."];
  let idx = 0;
  const chat = createMinionChat({
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: replies[idx++]! }) }),
    agent: async () => "worker",
    agentName: () => "Overlord",
  });
  assert.equal(await chat.ask("1"), "Overlord: hi");
  assert.equal(await chat.ask("2"), "Overlord: done");
  assert.equal(await chat.ask("3"), "Overlord: x");
  assert.equal(await chat.ask("4"), "Overlord: Normal reply.");
});

test("D12: the minion chat appends the plain note when the owner asked for an action and no pane step ran; a step that ran gets none; a failed step is not done", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  type Rep = { ok: boolean; summary: string; url?: string; title?: string; error?: { code: string; message: string } };
  const mk = (text: string, reports: Rep[]) =>
    createMinionChat({
      turns: async () => ({ turn: async () => ({ stop_reason: "end", text }) }),
      agent: async () => "worker",
      ownerTurns: { begin: () => ({ reports, end() {} }) } as never,
    });
  assert.match(await mk("Done and confirmed.", []).ask("go to SE asia, turn off the camera"), /\n\nNote: no action was run on the screen in this turn\.$/);
  const good = await mk("Turned off.", [{ ok: true, summary: "clicked Live Vessels", url: "https://gev.example.com/", title: "GEV" }]).ask("turn off the camera");
  assert.doesNotMatch(good, /Note:/);
  assert.match(good, /The page now shows: "GEV" at https:\/\/gev\.example\.com\//);
  const bad = await mk("Done, it is off.", [{ ok: false, summary: "click e1", error: { code: "stale_ref", message: "gone" } }]).ask("turn it off");
  assert.match(bad, /did not work/);
  assert.match(bad, /Note: the last step failed, so this is not done\./);
  assert.doesNotMatch(await mk("Three agents.", []).ask("how many agents are there?"), /Note:/);
});

test("wireMinionPages serves on 127.0.0.1 from aux.toml [minion_pages]; off when disabled", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  const core = new FakeCore([]);
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : {})) as never;
  const base = { port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }), stateDir: path.join(dir, "state"), configDir, onError() {} };

  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nenabled = false\n");
  assert.equal(await wireMinionPages(base as never), null);

  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const w = await wireMinionPages(base as never);
  assert.ok(w);
  try {
    assert.equal(w.handle.address.address, "127.0.0.1");
    const flow = await (await fetch(`http://127.0.0.1:${w.handle.port}/mission/api/flow`)).json();
    assert.equal(flow.role, "minion");
    assert.deepEqual(flow.join, { state: "joined", overlord: "ov-1" });
    assert.equal(flow.step, "welcome");
  } finally {
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a busy port does not stop the node: wireMinionPages reports and answers null", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const net = await import("node:net");
  const blocker = net.createServer();
  await new Promise<void>((r) => blocker.listen(0, "127.0.0.1", r));
  const busy = (blocker.address() as { port: number }).port;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-"));
  fs.mkdirSync(path.join(dir, "config"));
  fs.writeFileSync(path.join(dir, "config", "aux.toml"), `[minion_pages]\nport = ${busy}\n`);
  const errors: unknown[] = [];
  try {
    const w = await wireMinionPages({ port: new FakeCore([]), runner: null, turns: async () => ({}) as never, stateDir: path.join(dir, "state"), configDir: path.join(dir, "config"), onError: (e) => errors.push(e) } as never);
    assert.equal(w, null);
    assert.equal(errors.length, 1);
  } finally {
    blocker.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

import { wireUiMinion } from "./wire_ui_minion.ts";
// Owner "Open app..." (card t_da4bf081): terminal.run with an open_app object is never run as a command; it opens a pane on the
// node's controller (the dep fleet.ts hands over as `panes`) and answers terminal.out {open_app_result}.

test("terminal.run with open_app opens a pane (not a command) and answers terminal.out open_app_result", async () => {
  const core = new FakeCore([]);
  const opened: any[] = [];
  const errors: unknown[] = [];
  const off = wireUiMinion({
    port: core as never,
    agent: async () => "agent1",
    onError: (e) => errors.push(e),
    panes: { open: async (p) => { opened.push(p); return { pane: { pane_id: "p-5" } }; }, close: async () => {} },
  });
  try {
    core.emit("terminal.run", { request_id: "o1", open_app: { mission_id: "mis1", url: "http://wiki.lan:3000/", by: "alice" } });
    await until(() => sent(core).length === 1, "terminal.out");
    assert.equal(sent(core)[0]!.params.kind, "terminal.out");
    assert.deepEqual(sent(core)[0]!.params.payload, { request_id: "o1", exit_code: 0, output: "", truncated: false, decision: "permit", open_app_result: { pane_id: "p-5", url: "http://wiki.lan:3000/", title: "wiki.lan", source: "owner_open_app", opened_by: "alice" } });
    assert.equal(opened[0].agentId, "agent1");
    assert.equal(opened[0].stamp.mission_id, "mis1");
    assert.ok(!core.calls.some((c) => c.method === "term.run"), "never a command");
    // without a controller the answer says so plainly
    const bare = new FakeCore([]);
    const off2 = wireUiMinion({ port: bare as never, agent: async () => "agent1", onError: (e) => errors.push(e) });
    bare.emit("terminal.run", { request_id: "o2", open_app: { url: "http://h:1/" } });
    await until(() => sent(bare).length === 1, "terminal.out (no controller)");
    assert.match(sent(bare)[0]!.params.payload.open_app_result.error.message, /no browser pane controller/);
    await off2();
    assert.deepEqual(errors, []);
  } finally { await off(); }
});

// ---- the canvas box of the minion page (card t_b1f33ebd) ---------------------------------------------------------

async function canvasRig() {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmc-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const ledger: unknown[] = [];
  const core = new FakeCore([]);
  core.call = (async (method: string, params: unknown) => {
    if (method === "fleet.status") return { state: "connected", overlord: "ov-1", node_id: "n-1" };
    if (method === "ledger.append") {
      ledger.push(params);
      return [{ event_id: `ev${ledger.length}` }];
    }
    return {};
  }) as never;
  // a fake pane controller: two panes (one the overlord opened, one a mission) and a real lease state machine
  const cdp: Array<{ method: string; params?: unknown }> = [];
  let lease: { state: "agent" | "human"; holder: string; leaseId?: string } = { state: "agent", holder: "agent" };
  const opened: Array<Record<string, unknown>> = [];
  const rows: Array<Record<string, unknown>> = [
    { pane_id: "p-ov", title: "Grafana", url: "http://127.0.0.1:3000/", app: "http://127.0.0.1:3000", source: "owner_open_app", opened_by: "alice", opened_at: "2026-11-27T10:00:00Z", lease: { state: "agent", holder: "agent" } },
    { pane_id: "p-task", title: "tool", url: "http://127.0.0.1:8000/", app: "http://127.0.0.1:8000", source: "mission_task", opened_by: "", opened_at: "2026-11-27T09:00:00Z", lease: { state: "agent", holder: "agent" } },
  ];
  const controller = {
    list: () => rows.map((r) => (r.pane_id === "p-ov" ? { ...r, lease: { state: lease.state, holder: lease.holder, ...(lease.leaseId ? { lease_id: lease.leaseId } : {}) } } : r)),
    async open(p: { url: string; stamp?: Record<string, string> }) {
      opened.push(p);
      rows.push({ pane_id: `p-new${opened.length}`, title: p.stamp?.title, url: p.url, app: p.url, source: "owner_open_app", opened_by: p.stamp?.opened_by, opened_at: "2026-11-27T11:00:00Z", lease: { state: "agent", holder: "agent" } });
      return { pane: { pane_id: `p-new${opened.length}`, title: p.stamp?.title } };
    },
    async close(id: string) {
      rows.splice(rows.findIndex((r) => r.pane_id === id), 1);
    },
    async applyLease(req: { pane_id: string; op: string }) {
      if (req.pane_id !== "p-ov") return { ok: false, error: "E_NOT_FOUND" };
      if (req.op === "take_over") lease = { state: "human", holder: "owner", leaseId: "L1" };
      else if (req.op === "hand_back") lease = { state: "agent", holder: "agent" };
      return { ok: true, state: lease.state, holder: lease.holder, lease_id: lease.leaseId ?? "", since: "now", event_id: "e" };
    },
    get: (id: string) =>
      id === "p-ov"
        ? { id, agentId: "worker", ev: {}, actor: { nextStep: 1 }, clock: () => 0, page: { send: async (method: string, params?: unknown) => (cdp.push({ method, params }), {}), on: () => () => {} }, lease: { state: () => lease, humanInput() {} } }
        : undefined,
  };
  let push: (m: unknown) => void = () => {};
  const watches: unknown[] = [];
  const canvasCore = {
    fleetStatus: async () => ({ nodes: [] }),
    publishWatch: async (to: string, payload: unknown) => (watches.push({ to, payload }), true),
    subscribeLive: async (_k: string[], on: (m: unknown) => void) => ((push = on), { close() {} }),
  };
  const w = await wireMinionPages({
    port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"), configDir, panes: controller as never, canvasCore: canvasCore as never, onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  return { w, base, opened, cdp, ledger, watches, push: (m: unknown) => push(m), done: async () => { await w.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test("minion page lists the overlord's pane, a mission's pane and a local one with who opened it, newest first", async () => {
  const r = await canvasRig();
  try {
    const open = await fetch(`${r.base}/mission/api/minion/open-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: "http://127.0.0.1:5000/app", title: "My app" }) });
    assert.equal(open.status, 200);
    const out = await open.json();
    assert.equal(out.pane_id, "p-new1");
    assert.equal(out.node_id, "n-1");
    // Open app opened the pane on the local controller, stamped as the owner's
    assert.equal(r.opened.length, 1);
    assert.equal(r.opened[0]!.agentId, "worker");
    assert.deepEqual(r.opened[0]!.stamp, { source: "owner_open_app", url: "http://127.0.0.1:5000/app", title: "My app", opened_by: "minion-page-owner" });
    const list = await (await fetch(`${r.base}/mission/api/minion/panes`)).json();
    assert.equal(list.node_id, "n-1");
    assert.deepEqual(list.panes.map((p: { pane_id: string; opened_by: string; title: string }) => [p.pane_id, p.opened_by, p.title]), [
      ["p-new1", "owner", "My app"],
      ["p-ov", "overlord", "Grafana"],
      ["p-task", "mission", "tool"],
    ]);
    const bad = await fetch(`${r.base}/mission/api/minion/open-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url: "file:///etc/passwd" }) });
    assert.equal(bad.status, 400);
    const close = await fetch(`${r.base}/mission/api/minion/close-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ pane_id: "p-new1" }) });
    assert.equal(close.status, 200);
    assert.equal((await (await fetch(`${r.base}/mission/api/minion/panes`)).json()).panes.length, 2);
  } finally {
    await r.done();
  }
});

test("the canvas route serves the page, lists local panes and streams frames of a local pane", async () => {
  const r = await canvasRig();
  try {
    const page = await fetch(`${r.base}/canvas/?pane=${encodeURIComponent("n-1\0p-ov")}&embed=1`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<html/i);
    const panes = await (await fetch(`${r.base}/canvas/api/panes`)).json();
    assert.deepEqual(panes.panes.map((p: { pane_id: string; node_id: string }) => [p.node_id, p.pane_id]), [["n-1", "p-ov"], ["n-1", "p-task"]]);
    const ac = new AbortController();
    const frame = { from: "n-1", header: { kind: "live.frame", pane_id: "p-ov", seq: 1, w: 2, h: 2, body_type: "image/jpeg", lease: { state: "agent", holder: "agent" } }, body: new Uint8Array([1, 2, 3]) };
    // the viewer registers when the stream opens: keep publishing frames while the test reads
    const tick = setInterval(() => r.push(frame), 50);
    const res = await fetch(`${r.base}/canvas/n-1/p-ov/stream?profile=full`, { signal: ac.signal });
    assert.equal(res.status, 200);
    assert.ok(r.watches.length >= 1, "the viewer asks the node to watch the pane");
    const reader = res.body!.getReader();
    let got = "";
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !got.includes("p-ov")) {
      const next = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 1500))]);
      if (!next || next.done) break;
      got += Buffer.from(next.value!).toString("latin1");
    }
    clearInterval(tick);
    assert.match(got, /p-ov/);
    ac.abort();
  } finally {
    await r.done();
  }
});

test("take over, then input is accepted, then hand back, all on the local pane lease", async () => {
  const r = await canvasRig();
  try {
    const post = (p: string, body: unknown) => fetch(`${r.base}${p}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const tap = { events: [{ type: "tap", x: 10, y: 12 }] };
    // no lease yet: the input is refused
    assert.equal((await post("/canvas/n-1/p-ov/input?lease_id=", tap)).status, 409);
    const took = await (await post("/canvas/n-1/p-ov/lease", { op: "take_over" })).json();
    assert.deepEqual([took.ok, took.state, took.holder, took.lease_id], [true, "human", "owner", "L1"]);
    const sent = await post("/canvas/n-1/p-ov/input?lease_id=L1", tap);
    assert.equal(sent.status, 200);
    assert.ok(r.cdp.some((c) => c.method === "Input.dispatchMouseEvent"), "the click reached the pane's CDP session");
    assert.equal(r.ledger.length, 1, "the human action is in the ledger");
    // a stale lease id is refused
    assert.equal((await post("/canvas/n-1/p-ov/input?lease_id=OLD", tap)).status, 409);
    const back = await (await post("/canvas/n-1/p-ov/lease", { op: "hand_back", lease_id: "L1", note: "done" })).json();
    assert.deepEqual([back.ok, back.state], [true, "agent"]);
    assert.equal((await post("/canvas/n-1/p-ov/input?lease_id=L1", tap)).status, 409);
    assert.equal((await post("/canvas/n-1/nope/lease", { op: "take_over" })).status, 404);
  } finally {
    await r.done();
  }
});

// Card t_c814f8a1 (bug B1), rework: the real pane controller and NO injected canvasCore, as on a real minion. The
// injected-canvasCore rig above loops frames back and so hid the bug; here a frame only arrives if wireMinionPages
// prefers panes.canvasBridge over the socket bridge and the node id in the stream URL matches fleet.status.
test("B1: the minion pages server streams live.frame of a local pane to an embedded canvas client within 2 s (real controller, no canvasCore)", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { LivePaneController } = await import("./panes.ts");
  const { SerialPublisher } = await import("../../pane/src/live/publish.ts");
  const { fakeCore: makeFakePaneCore } = await import("../../pane/src/controller/fake.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmb1-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {})) as never;
  const paneCore = makeFakePaneCore();
  // a minion core takes live.publish (it goes to NATS) but never loops a frame back to a subscriber
  const liveCore = { call: async () => ({}), subscribe: () => () => {}, publish: async () => ({ dropped: false }) };
  const ctl = new LivePaneController({ api: paneCore.api, minion: "n-1" }, liveCore as never, new SerialPublisher(liveCore as never) as never);
  const w = await wireMinionPages({
    port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"), configDir, panes: ctl as never, onError() {},
  } as never);
  assert.ok(w);
  const ac = new AbortController();
  let tick: ReturnType<typeof setInterval> | undefined;
  try {
    const { pane } = await ctl.open({ agentId: "worker", url: "https://ok.example/" });
    const paneId = (pane as { pane_id: string }).pane_id;
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x50, 0x00, 0x64, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xd9]).toString("base64");
    let sid = 0;
    tick = setInterval(() => paneCore.browser.emit("Page.screencastFrame", { data: jpeg, sessionId: ++sid, metadata: { deviceWidth: 100, deviceHeight: 80 } }), 25);
    const res = await fetch(`http://127.0.0.1:${w.handle.port}/canvas/n-1/${paneId}/stream?profile=full`, { signal: ac.signal });
    assert.equal(res.status, 200);
    const reader = res.body!.getReader();
    let got = "";
    const deadline = Date.now() + 2000;
    while (Date.now() < deadline && !got.includes("live.frame")) {
      const next = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 500))]);
      if (next?.done) break;
      if (next) got += Buffer.from(next.value!).toString("latin1");
    }
    assert.match(got, /live\.frame/, `stream bytes: ${got.slice(0, 300)}`);
  } finally {
    if (tick) clearInterval(tick);
    ac.abort();
    await ctl.closeAll("stop");
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D5: the minion page answers GET /mission/api/context from the node's meter and loads the meter line", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createContextMeter } = await import("../../mission/src/web/context_meter.ts");
  const meter = createContextMeter();
  meter.setDefault(async () => ({ used: 0, budget: 655_200, window: 1_000_000, model: "big" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  core.call = (async () => ({ state: "connected", overlord: "ov-1" })) as never;
  const w = await wireMinionPages({ port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }), stateDir: path.join(dir, "state"), configDir, onError() {}, contextMeter: meter } as never);
  assert.ok(w);
  try {
    const base = `http://127.0.0.1:${w.handle.port}`;
    const first = await fetch(`${base}/mission/api/context`);
    assert.equal(first.status, 200, "never 404 / 503 on a running minion");
    assert.deepEqual(await first.json(), { used: 0, budget: 655_200, window: 1_000_000, model: "big" });
    meter.feed({ agent: "worker", session_id: "s1", type: "context_usage", data: { used: 300, budget: 655_200, window: 1_000_000, model: "big" } });
    assert.equal(((await (await fetch(`${base}/mission/api/context`)).json()) as { used: number }).used, 300);
    assert.equal((await fetch(`${base}/mission/static/context-meter.mjs`)).status, 200);
  } finally {
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R30 + D6: minion Welcome stores/keeps provider key via provider.setup + secret.list and serves live models via core egress", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-r30-"));
  const configDir = path.join(dir, "config");
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");

  const vaultSecrets = new Map<string, string>();
  const rpcCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const core = new FakeCore([]);
  core.call = (async (method: string, params: Record<string, unknown> = {}) => {
    rpcCalls.push({ method, params });
    if (method === "fleet.status") return { state: "connected", overlord: "ov-1" };
    if (method === "secret.list") {
      return [...vaultSecrets.keys()].map((name) => ({ name, scope: "node", revoked: null }));
    }
    if (method === "provider.setup") {
      const provider = String(params.provider ?? "");
      const key = typeof params.key === "string" ? params.key.trim() : "";
      if (key) vaultSecrets.set(`provider.${provider}`, key);
      const key_set = vaultSecrets.has(`provider.${provider}`) || vaultSecrets.has(provider);
      return { ok: true, key_set };
    }
    throw new Error(`unexpected method ${method}`);
  }) as never;

  let egressHits = 0;
  const sockDir = fs.mkdtempSync(path.join("/tmp", "wmp-eg-"));
  const sockPath = path.join(sockDir, "core.sock");
  const egressSrv = http.createServer((req, res) => {
    egressHits += 1;
    assert.equal(req.url, "/egress/nous/v1/models");
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ data: [{ id: `model-${egressHits}`, name: `Model ${egressHits}`, context_length: 200000 }] }));
  });
  await new Promise<void>((r) => egressSrv.listen(sockPath, r));

  const w = await wireMinionPages({
    port: core,
    runner: null,
    turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }),
    stateDir,
    configDir,
    coreEndpoint: sockPath,
    onError() {},
  } as never);
  assert.ok(w);
  try {
    const base = `http://127.0.0.1:${w.handle.port}`;
    // 1. Before any key: GET /ops/setup/provider -> key_set: false
    const g0 = await fetch(`${base}/ops/setup/provider`);
    assert.equal(g0.status, 200);
    assert.equal(((await g0.json()) as { key_set: boolean }).key_set, false);

    // 2. POST new key -> stored via provider.setup, key_set: true, key never in response
    const p1 = await fetch(`${base}/ops/setup/provider`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "nous", base_url: "https://inference-api.nousresearch.com/v1", api: "openai-completions", model: "m1", key: "sk-minion-live" }),
    });
    const p1Text = await p1.text();
    assert.equal(p1.status, 200);
    assert.deepEqual(JSON.parse(p1Text), { ok: true, key_set: true });
    assert.doesNotMatch(p1Text, /sk-minion-live/);
    assert.equal(vaultSecrets.get("provider.nous"), "sk-minion-live");

    // 3. GET /ops/setup/provider -> key_set: true (Welcome shows "A key is stored. Leave empty to keep it.")
    const g1Text = await (await fetch(`${base}/ops/setup/provider`)).text();
    assert.equal(JSON.parse(g1Text).key_set, true);
    assert.doesNotMatch(g1Text, /sk-minion-live/);

    // 4. POST empty key -> keeps old key, omits key in provider.setup call
    const p2 = await fetch(`${base}/ops/setup/provider`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ provider: "nous", base_url: "https://inference-api.nousresearch.com/v1", api: "openai-completions", model: "m2" }),
    });
    assert.equal(p2.status, 200);
    assert.deepEqual(await p2.json(), { ok: true, key_set: true });
    assert.equal(vaultSecrets.get("provider.nous"), "sk-minion-live");
    const setupCalls = rpcCalls.filter((c) => c.method === "provider.setup");
    assert.equal(setupCalls.length, 2);
    assert.equal("key" in setupCalls[1]!.params, false);

    // 5. D6: GET /mission/api/welcome/models + refresh=1 through core egress socket
    const m1Text = await (await fetch(`${base}/mission/api/welcome/models?provider=nous`)).text();
    const m1 = JSON.parse(m1Text) as { source: string; models: Array<{ id: string }> };
    assert.equal(m1.source, "live");
    assert.equal(m1.models[0]?.id, "model-1");
    assert.doesNotMatch(m1Text, /sk-minion-live/);

    const m2 = (await (await fetch(`${base}/mission/api/welcome/models?provider=nous&refresh=1`)).json()) as { source: string; models: Array<{ id: string }> };
    assert.equal(m2.source, "live");
    assert.equal(m2.models[0]?.id, "model-2");
    assert.equal(egressHits, 2);
  } finally {
    await w.close();
    await new Promise<void>((r) => egressSrv.close(() => r()));
    fs.rmSync(sockDir, { recursive: true, force: true });
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R38: the minion page lists this machine's agent tool calls and Approve resolves the pane approval", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const decided: Array<[string, string]> = [];
  const approvals = createChatApprovals({ decide: async (id, d) => void decided.push([id, d]) });
  approvals.notice({ request_id: "ap-9", state: "pending", pane_id: "p", step: 1, kind: "click", label: "x", summary: "delete it", wait_ms: 60000, deadline: Date.now() + 60000 });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-r38-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  const events = [
    { seq: 1, kind: "tool_call", agent_id: "worker", session_id: "s1", turn_id: "t1", ts: "2026-11-28T10:00:00Z", payload: { tool_call_id: "c9", tool: "bash", args: { command: "rm x", password: "pw-123456" } } },
    { seq: 2, kind: "approval_requested", agent_id: "worker", session_id: "s1", turn_id: "t1", payload: { request_id: "ap-9" } },
  ];
  core.call = (async (method: string, params: any) => (method === "ledger.read" ? { events: events.filter((e) => e.seq >= params.from_seq) } : { state: "connected", overlord: "ov-1" })) as never;
  const w = await wireMinionPages({ port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }), stateDir: path.join(dir, "state"), configDir, onError() {}, control: { ownerTurns: { begin: () => ({}) }, approvals } } as never);
  assert.ok(w);
  try {
    const base = `http://127.0.0.1:${w.handle.port}/mission/api/terminal/calls`;
    const l = (await (await fetch(base)).json()) as { calls: Array<{ state: string; tool: string }> };
    assert.equal(l.calls.length, 1);
    assert.deepEqual([l.calls[0]!.tool, l.calls[0]!.state], ["bash", "waiting"]);
    assert.ok(!JSON.stringify(l).includes("pw-123456"));
    const d = await fetch(`${base}/c9/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ decision: "deny" }) });
    assert.equal(d.status, 200);
    assert.deepEqual(decided, [["ap-9", "deny"]]);
  } finally {
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R38 rework + R198-E: the real minion page has no Terminal card (terminal.mjs still served), and ?mission= selects a mission task's calls via context_usage", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createContextMeter } = await import("../../mission/src/web/context_meter.ts");
  const meter = createContextMeter();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-r38b-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  const events = [
    { seq: 1, kind: "tool_call", agent_id: "worker", session_id: "uuid-task", turn_id: "t1", ts: "2026-11-28T10:00:00Z", payload: { tool_call_id: "k1", tool: "bash", args: { command: "ls" } } },
    { seq: 2, kind: "tool_call", agent_id: "worker", session_id: "uuid-else", turn_id: "t2", ts: "2026-11-28T10:00:01Z", payload: { tool_call_id: "k2", tool: "bash", args: { command: "pwd" } } },
  ];
  core.call = (async (method: string, params: any) => (method === "ledger.read" ? { events: events.filter((e) => e.seq >= params.from_seq) } : { state: "connected", overlord: "ov-1" })) as never;
  const w = await wireMinionPages({ port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }), stateDir: path.join(dir, "state"), configDir, onError() {}, contextMeter: meter } as never);
  assert.ok(w);
  try {
    const root = `http://127.0.0.1:${w.handle.port}/mission`;
    fs.mkdirSync(path.join(dir, "state"), { recursive: true });
    assert.equal((await fetch(`${root}/static/operate.html`, { redirect: "manual" })).status, 302, "behind setup");
    fs.writeFileSync(path.join(dir, "state", "welcome.json"), JSON.stringify({ name: "Sam", setup_complete: true }));
    const html = await (await fetch(`${root}/static/operate.html`)).text();
    assert.doesNotMatch(html, /id="terminal-slot"/, "R198-E: the minion page has no Terminal card");
    assert.equal((await fetch(`${root}/static/terminal.mjs`)).status, 200);
    meter.feed({ agent: "worker", session_id: "uuid-task", type: "context_usage", data: { used: 1, budget: 2, window: 3, model: "x", mission_id: "m-1" } });
    const scoped = (await (await fetch(`${root}/api/terminal/calls?mission=m-1`)).json()) as { calls: Array<{ call_id: string }> };
    assert.deepEqual(scoped.calls.map((c) => c.call_id), ["k1"]);
  } finally {
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- D34 (v0.10.14): the overlord sees an attached browser-extension tab of a minion, with or without a CDP controller ----
// Real: the extension service + its HTTP/WebSocket door (a real WebSocket plays the extension), the minion's wireUiMinion
// pane_op handler, the real carrier shape (terminal.run out, terminal.out back). Only the core port and publisher are fakes.
import net from "node:net";
import { createBrowserExt, setNodeBrowserExt } from "./browser_ext.ts";
import { paneOpCarrier } from "./pane_route.ts";

async function extRig(wrap: ((ext: ReturnType<typeof createBrowserExt>) => unknown) | null) {
  const sent: Array<{ kind: string; payload: any }> = [];
  const subs: Array<(d: FleetDelivery) => void> = [];
  const port = {
    async call(method: string, params?: any) { if (method === "fleet.send") sent.push(params); return {} as never; },
    subscribe(_k: string[], cb: (d: FleetDelivery) => void) { subs.push(cb); return () => {}; },
  };
  const ext = createBrowserExt({ nodeId: () => "n_eff", core: { async call() { return [] as never; } }, publisher: { async publish() {} } as never });
  setNodeBrowserExt(ext);
  const dispose = wireUiMinion({ port: port as never, agent: async () => "worker", onError: (e) => { throw e; }, panes: (wrap ? wrap(ext) : null) as never });
  const srv = http.createServer((req, res) => void ext.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
  srv.on("upgrade", (req, sock, head) => void (ext.http.upgrade(req, sock, head) || sock.destroy()));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
  const post = async (p: string, body: unknown) => (await fetch(`http://${base}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  const paired = await post("/mission/api/browser/pair", { ticket: (await post("/mission/api/browser/ticket", {})).ticket });
  const ws = new WebSocket(`ws://${base}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
  await new Promise<void>((r) => (ws.onopen = () => r()));
  let n = 0;
  const ask = async (op: Record<string, unknown>): Promise<any> => {
    const id = `req${++n}`;
    const before = sent.length;
    for (const s of subs) s({ from: "ov", envelope: { kind: "terminal.run", sender: "ov", payload: paneOpCarrier(id, op as never) } } as never);
    await until(() => sent.slice(before).some((m) => m.payload.request_id === id), `answer to ${id}`);
    return sent.slice(before).find((m) => m.payload.request_id === id)!.payload.pane_op_result;
  };
  const askOpenApp = async (open_app: Record<string, unknown>): Promise<any> => {
    const id = `oa${++n}`;
    const before = sent.length;
    for (const s of subs) s({ from: "ov", envelope: { kind: "terminal.run", sender: "ov", payload: { request_id: id, open_app } } } as never);
    await until(() => sent.slice(before).some((m) => m.payload.request_id === id), `answer to ${id}`);
    return sent.slice(before).find((m) => m.payload.request_id === id)!.payload.open_app_result;
  };
  return {
    ext, ws, ask, askOpenApp,
    attach: async (tab_id: number, title: string) => { ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id, title, url: "https://god.example.com/" } })); await until(() => ext.service.list().length > 0, "tab attached"); },
    frame: (tab_id: number, bytes: Uint8Array) => ws.send(JSON.stringify({ type: "frame", tab_id, jpeg_b64: Buffer.from(bytes).toString("base64"), w: 800, h: 600 })),
    close: async () => { ws.close(); dispose(); setNodeBrowserExt(null); srv.closeAllConnections(); await new Promise<void>((r) => srv.close(() => r())); ext.service.close(); },
  };
}

test("D34: with no CDP controller the overlord still lists the extension tab and gets its last frame; no frame yet says waiting, not closed", async () => {
  const x = await extRig(null);
  try {
    await x.attach(128, "God's Eye View");
    const listed = JSON.parse((await x.ask({ node: "n_eff", pane_id: "", kind: "list" })).text);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].title, "God's Eye View");
    assert.equal(listed[0].source, "browser_ext");
    assert.equal(listed[0].opened_by, "owner");
    assert.ok(listed[0].active_at, "carries a time so the freshest pane can be shown first");
    const paneId = listed[0].pane_id as string;

    const early = await x.ask({ node: "n_eff", pane_id: paneId, kind: "screenshot" });
    assert.equal(early.error.code, "E_UNAVAILABLE");
    assert.match(early.error.message, /waiting for the first picture/);
    assert.doesNotMatch(early.error.message, /closed|E_NOT_FOUND/);

    const jpeg = Uint8Array.from([0xff, 0xd8, 1, 2, 3, 0xff, 0xd9]);
    x.frame(128, jpeg);
    await new Promise((r) => setTimeout(r, 80));
    const shot = await x.ask({ node: "n_eff", pane_id: paneId, kind: "screenshot" });
    assert.equal(shot.text, `data:image/jpeg;base64,${Buffer.from(jpeg).toString("base64")}`);

    // a frame that is too large for the fleet is skipped: the last one that fits is answered
    await new Promise((r) => setTimeout(r, 560));
    x.frame(128, new Uint8Array(80_000).fill(7));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal((await x.ask({ node: "n_eff", pane_id: paneId, kind: "screenshot" })).text, shot.text);

    // detached: now it really is gone
    x.ws.send(JSON.stringify({ type: "tab_detached", tab_id: 128 }));
    await until(() => x.ext.service.list().length === 0, "detached");
    assert.equal((await x.ask({ node: "n_eff", pane_id: paneId, kind: "screenshot" })).error.code, "E_NOT_FOUND");
  } finally { await x.close(); }
});

test("D34: a tab whose only frame is too large is waiting (nothing re-encoded); with a CDP controller both kinds of pane are listed and shot", async () => {
  const cdp = {
    list: () => [{ pane_id: "p1", app: "http://orders.test/", url: "http://orders.test/", title: "Orders", source: "mission_task", agent_id: "worker" }],
    get: (id: string) => (id === "p1" ? { agentId: "worker", page: { send: async () => ({ data: "QUJD" }) } } : undefined),
    open: async () => ({}), close: async () => ({}),
  };
  const x = await extRig((ext) => ext.panes(cdp)); // as panes.ts hands it: the controller wrapped with the extension tabs
  try {
    await x.attach(5, "Inbox");
    x.frame(5, new Uint8Array(80_000).fill(9));
    await new Promise((r) => setTimeout(r, 80));
    const rows = JSON.parse((await x.ask({ node: "n_eff", pane_id: "", kind: "list" })).text) as Array<{ pane_id: string; title: string }>;
    assert.deepEqual(rows.map((r) => r.title).sort(), ["Inbox", "Orders"]);
    assert.equal((await x.ask({ node: "n_eff", pane_id: "p1", kind: "screenshot" })).text, "data:image/jpeg;base64,QUJD");
    const ext = rows.find((r) => r.title === "Inbox")!;
    assert.match((await x.ask({ node: "n_eff", pane_id: ext.pane_id, kind: "screenshot" })).error.message, /first picture/);
  } finally { await x.close(); }
});

// ---- D65 (v0.11.6): Open app with the real-browser box unticked, add-on paired, through the node's wrapped pane controller ----
test("D65: real_browser false on a paired node opens Kheira's own browser pane (not an x- tab); real_browser true opens the real tab (R103: absent = Trellis browser)", async () => {
  const openedByCtl: Array<Record<string, any>> = [];
  const cdp = {
    list: () => [],
    open: async (p: Record<string, any>) => { openedByCtl.push(p); return { pane: { pane_id: "p-77", title: "Example" } }; },
    close: async () => ({}),
  };
  const x = await extRig((ext) => ext.panes(cdp)); // as panes.ts hands it to createOpenAppMinion: wrapped with the extension tabs
  const asked: string[] = [];
  x.ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "open_tab") {
      asked.push(m.url);
      const tab = { tab_id: 91, title: "Example", url: m.url };
      x.ws.send(JSON.stringify({ type: "tab_attached", tab }));
      x.ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
    }
  };
  x.ws.send(JSON.stringify({ type: "hello", ext_version: "0.11.4", browser: "Edge", caps: ["open_tab"] }));
  try {
    await until(() => x.ext.paired(), "paired");
    await new Promise((r) => setTimeout(r, 100)); // the hello with open_tab arrives
    const own = await x.askOpenApp({ url: "https://example.org/", by: "alice", real_browser: false });
    assert.equal(own.error, undefined);
    assert.equal(own.opened_in, "trellis_browser");
    assert.equal(own.pane_id, "p-77");
    assert.deepEqual(asked, [], "no real browser tab was asked for");
    assert.equal(openedByCtl.length, 1);
    const real = await x.askOpenApp({ url: "https://example.org/", by: "alice", real_browser: true });
    assert.equal(real.opened_in, "real_browser");
    assert.match(real.pane_id, /^x-91-/);
    assert.deepEqual(asked, ["https://example.org/"]);
    assert.equal(openedByCtl.length, 1);
  } finally { await x.close(); }
});

// ---- D65 rework: the minion page's own route (POST /mission/api/minion/open-app) through createMinionPaneHost on the wrapped controller ----
test("D65: the minion page's open-app with real_browser false on a paired node opens Kheira's own browser pane; with real_browser true it opens the real tab (R103: absent = Kheira's own browser)", async () => {
  const { startMinionPages } = await import("./minion_pages.ts");
  const { createMinionPaneHost } = await import("./wire_ui_minion.ts");
  const openedByCtl: Array<Record<string, any>> = [];
  const cdp = {
    list: () => [],
    open: async (p: Record<string, any>) => { openedByCtl.push(p); return { pane: { pane_id: "p-88", title: "Example" } }; },
    close: async () => ({}),
  };
  const x = await extRig((ext) => ext.panes(cdp)); // the node's controller wrapped with the extension tabs, as panes.ts hands it
  const asked: string[] = [];
  x.ws.onmessage = (e) => {
    const m = JSON.parse(String(e.data));
    if (m.type === "open_tab") {
      asked.push(m.url);
      const tab = { tab_id: 92, title: "Example", url: m.url };
      x.ws.send(JSON.stringify({ type: "tab_attached", tab }));
      x.ws.send(JSON.stringify({ type: "open_tab_result", req_id: m.req_id, ok: true, tab }));
    }
  };
  x.ws.send(JSON.stringify({ type: "hello", ext_version: "0.11.4", browser: "Edge", caps: ["open_tab"] }));
  const host = createMinionPaneHost({ panes: x.ext.panes(cdp) as never, core: { async call() { return {} as never; } }, agent: async () => "worker" });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d65-pages-"));
  const h = await startMinionPages({ stateDir: dir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam", nodeId: async () => "minion-9", panesHost: host, canvas: { cache: { listPanes: () => [] }, handle: async () => false } as never });
  const post = async (body: unknown) => (await fetch(`http://127.0.0.1:${h.port}/mission/api/minion/open-app`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
  try {
    await until(() => x.ext.paired(), "paired");
    await new Promise((r) => setTimeout(r, 100)); // the hello with open_tab arrives
    const own = await post({ url: "https://example.org/", real_browser: false });
    assert.equal(own.opened_in, "trellis_browser", JSON.stringify(own));
    assert.equal(own.pane_id, "p-88");
    assert.deepEqual(asked, [], "no real browser tab was asked for");
    assert.equal(openedByCtl.length, 1);
    assert.equal(Object.prototype.hasOwnProperty.call(openedByCtl[0], "trellisOnly"), false, "the marker stops at the add-on wrapper");
    const absent = await post({ url: "https://example.org/" });
    assert.equal(absent.opened_in, "trellis_browser", "R103: no real_browser means Kheira's own browser");
    assert.deepEqual(asked, []);
    assert.equal(openedByCtl.length, 2);
    const real = await post({ url: "https://example.org/", real_browser: true });
    assert.equal(real.opened_in, "real_browser");
    assert.match(real.pane_id, /^x-92-/);
    assert.deepEqual(asked, ["https://example.org/"]);
    assert.equal(openedByCtl.length, 2);
  } finally { await h.close(); await x.close(); }
});

test("D100: wireMinionPages / createMinionChat reads the connected add-on status through the real BrowserExt wiring (no injected browserStatus)", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const x = await extRig(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d100-wmp-"));
  let w: Awaited<ReturnType<typeof wireMinionPages>> = null;
  try {
    x.ws.send(JSON.stringify({ type: "hello", ext_version: "1.0.3", browser: "Edge" }));
    await until(() => x.ext.service.status().connected === true, "connected");

    const configDir = path.join(dir, "config");
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");

    const core = new FakeCore([]);
    core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {})) as never;
    const prompts: string[] = [];
    const currentReports: Array<{ ok: boolean; summary: string }> = [];
    const approvals = createChatApprovals({ decide: async () => {} });

    w = await wireMinionPages({
      port: core,
      runner: null,
      turns: async () => ({
        turn: async (_agent: string, prompt: string) => {
          prompts.push(prompt);
          return { stop_reason: "end", text: "Clicking Save." };
        },
        listAgents: async () => ["worker"],
      }),
      stateDir: path.join(dir, "state"),
      configDir,
      onError: (e: unknown) => { throw e; },
      control: { ownerTurns: { begin: () => ({ end() {}, reports: currentReports }) }, approvals },
    } as never);
    assert.ok(w);

    const postAssist = async (text: string) => {
      const res = await fetch(`http://127.0.0.1:${w!.handle.port}/mission/api/assist`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text }),
      });
      assert.equal(res.status, 200, await res.clone().text());
      return (await res.json()) as { say: string };
    };

    const expectedLine = `Your Edge add-on is 1.0.3, Kheira is ${CURRENT_EXT_VERSION}: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)`;
    await postAssist("why is my Edge add-on not working?");
    assert.ok(prompts[0]?.includes(expectedLine), `expected prompt to include update line, got: ${prompts[0]}`);

    currentReports.push({ ok: false, summary: "click failed" });
    const r2 = await postAssist("click Save in my tab");
    assert.ok(r2.say.includes(expectedLine), `expected reply to include update line, got: ${r2.say}`);
  } finally {
    await w?.close();
    await x.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("R149: a minion's own chat (and n-local's) says the agent's name once; \"Ooverlord\" saved + model's \"overlord:\" is one name, not two", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const replies = ["overlord: OK", "OK", "Ooverlord: OK", "overlord: Ooverlord: OK"];
  let idx = 0;
  const chat = createMinionChat({
    turns: async () => ({ turn: async () => ({ stop_reason: "end", text: replies[idx++]! }) }),
    agent: async () => "worker",
    agentName: () => "Ooverlord",
  });
  for (const n of ["1", "2", "3", "4"]) assert.equal(await chat.ask(n), "Ooverlord: OK");
  assert.deepEqual(chat.history().filter((m) => m.role === "agent").map((m) => m.text), ["Ooverlord: OK", "Ooverlord: OK", "Ooverlord: OK", "Ooverlord: OK"]);
});
