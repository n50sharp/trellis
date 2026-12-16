// Entry test (T212): terminal.run reaches the terminal handler through startServices -> startFleet (minion branch);
// the node's core term.run gets the message's approved_by and terminal.out goes back via fleet.send.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { ExplorePaneRow, ExploreSessionPort } from "../../mission/src/assist/explore_chat.ts";
import { createChatApprovals } from "../../mission/src/assist/index.ts";

import { EXPLORE_DEFAULT_MS } from "../../mission/src/learn/explore.ts";
import { isExploring } from "../../mission/src/learn/explore_stop.ts";
import { buildSkillText } from "../../mission/src/learn/skillfile.ts";
import type { LearnedSkillData, LearnStep } from "../../mission/src/learn/types.ts";
import { createMinionUi } from "../../mission/src/minionui/index.ts";
import { createRunApprovals } from "../../mission/src/trust/run_approvals.ts";
import { createBrowserExt, setNodeBrowserExt } from "./browser_ext.ts";
import { FAST_SHADOW_FILE, readShadowCounts } from "./fast_route.ts";
import type { FleetDelivery } from "./fleet.ts";
import type { MissionsCorePort } from "./missions.ts";
import { paneOpCarrier } from "./pane_route.ts";
import { startServices } from "./wire_services.ts";
import { attachedPageNote, attachedTabPane, createAddonContextSniffer, createMinionChat, wireUiMinion, type AddonMessageContext } from "./wire_ui_minion.ts";
import { createAuxTurns, type TurnEvent } from "./wire_turns.ts";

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

async function until(cond: () => boolean, what: string, ms = 8000, every = 20): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new Error(`timeout waiting for ${what}`);
    await new Promise((r) => setTimeout(r, every));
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

test("reply frame: the minion page's reply keeps the name and the What I did list in its text (voice, plain channels) and carries the steps the page folds instead", async () => {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const chat = createMinionChat({
    turns: async () => ({
      turn: async (_agent: string, _text: string, opts?: { onEvent?: (e: TurnEvent) => void }) => {
        opts?.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "pane_act", args: { kind: "click", ref: "e56" } } });
        opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true } });
        return { stop_reason: "end", text: "Route found: 39 min" };
      },
    }),
    agent: async () => "worker",
    agentName: () => "Effibit01Minion",
    ownerTurns: { begin: () => ({ reports: [{ ok: true, summary: "click e56" }], end() {} }) } as never,
  });
  const say = await chat.ask("route changi airport to jurong east");
  assert.equal(say, "Effibit01Minion: Route found: 39 min\n\nWhat I did:\n1. click e56");
  const reply = chat.history().findLast((m) => m.role === "agent");
  assert.equal(reply?.text, say);
  assert.deepEqual(reply?.steps?.map((s) => s.text), ["clicked item e56", "done"]);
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
  const turns: string[] = [];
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
    port: core, runner: null, turns: async () => ({ turn: async (_agent: string, prompt: string) => (turns.push(prompt), { stop_reason: "end" }), listAgents: async () => ["worker"] }),
    stateDir: path.join(dir, "state"), configDir, panes: controller as never, canvasCore: canvasCore as never, onError() {},
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}`;
  return { w, base, opened, turns, cdp, ledger, watches, push: (m: unknown) => push(m), done: async () => { await w.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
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

async function extRig(wrap: ((ext: ReturnType<typeof createBrowserExt>) => unknown) | null, stateDir?: string) {
  const sent: Array<{ kind: string; payload: any }> = [];
  const subs: Array<(d: FleetDelivery) => void> = [];
  const port = {
    async call(method: string, params?: any) { if (method === "fleet.send") sent.push(params); return {} as never; },
    subscribe(_k: string[], cb: (d: FleetDelivery) => void) { subs.push(cb); return () => {}; },
  };
  const ext = createBrowserExt({ nodeId: () => "n_eff", core: { async call() { return [] as never; } }, publisher: { async publish() {} } as never, ...(stateDir ? { stateDir } : {}) });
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
test("D65: the minion page's open-app with real_browser false on a paired node opens Kheira's own browser pane; with real_browser true or absent it opens the real tab", async () => {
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
    assert.equal(absent.opened_in, "real_browser", "K7: no real_browser means the real browser on a paired node");
    assert.deepEqual(asked.splice(0), ["https://example.org/"]);
    assert.equal(openedByCtl.length, 1);
    const real = await post({ url: "https://example.org/", real_browser: true });
    assert.equal(real.opened_in, "real_browser");
    assert.match(real.pane_id, /^x-92-/);
    assert.deepEqual(asked, ["https://example.org/"]);
    assert.equal(openedByCtl.length, 1);
  } finally { await h.close(); await x.close(); }
});

test("D100: wireMinionPages / createMinionChat reads the connected add-on status through the real BrowserExt wiring (no injected browserStatus)", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const { createChatApprovals } = await import("../../mission/src/assist/approvals.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d100-wmp-"));
  const stateDir = path.join(dir, "state");
  fs.mkdirSync(path.join(dir, "aux"), { recursive: true });
  fs.writeFileSync(path.join(dir, "aux", "state.json"), JSON.stringify({ current: "slot1", slots: { slot1: { version: "1.2.0" } } }));
  const x = await extRig(null, stateDir);
  let w: Awaited<ReturnType<typeof wireMinionPages>> = null;
  try {
    await until(() => x.ext.service.status().current_ext_version === "1.2.0", "the service reads the release version from the release state");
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

    const expectedLine = "Your Edge add-on is 1.0.3, Kheira is 1.2.0: open Edge's extensions page and press Reload on the Kheira add-on, or get the new one here (/get/trellis-browser-ext.zip)";
    // The notice is a chat/UI line only: no model prompt carries it, whatever the two versions are.
    const noticeInPrompt = /add-on update notice|Your Edge add-on is|press Reload on the Kheira add-on|trellis-browser-ext\.zip/i;
    await postAssist("why is my Edge add-on not working?");
    assert.ok(prompts.length > 0, "the ask ran a turn");
    assert.ok(!prompts[0]!.includes(expectedLine), `the prompt must not carry the update line, got: ${prompts[0]}`);
    assert.doesNotMatch(prompts[0]!, noticeInPrompt, "older add-on: no notice text in the prompt");

    currentReports.push({ ok: false, summary: "click failed" });
    const r2 = await postAssist("click Save in my tab");
    assert.ok(r2.say.includes(expectedLine), `expected reply to include update line, got: ${r2.say}`);

    assert.doesNotMatch(prompts.at(-1)!, noticeInPrompt, "failed step: the prompt still has no notice text (only the reply does)");

    // V13A pin: the same add-on now reports a version NEWER than Kheira's. The notice is only for an OLDER add-on, so
    // neither the reply nor the model prompt carries the line now.
    x.ws.send(JSON.stringify({ type: "hello", ext_version: "9.9.9", browser: "Edge" }));
    await until(() => x.ext.service.status().ext_version === "9.9.9", "re-hello with a newer add-on version");
    assert.equal(x.ext.service.status().current_ext_version, "1.2.0", "Kheira's side is the release version");
    const before = prompts.length;
    currentReports.push({ ok: false, summary: "click failed" });
    const r3 = await postAssist("click Save in my tab");
    assert.ok(prompts.length > before, "the ask ran a turn");
    assert.ok(!r3.say.includes("Kheira is 1.2.0"), `a newer add-on is never told to reload; got: ${r3.say}`);
    const newest = prompts.at(-1)!;
    assert.doesNotMatch(newest, noticeInPrompt, "newer add-on: no notice text in the prompt");

    // equal versions: still nothing in the prompt or the reply
    currentReports.length = 0;
    x.ws.send(JSON.stringify({ type: "hello", ext_version: "1.2.0", browser: "Edge" }));
    await until(() => x.ext.service.status().ext_version === "1.2.0", "re-hello with the same add-on version");
    const beforeEqual = prompts.length;
    const r4 = await postAssist("click Save in my tab");
    assert.ok(prompts.length > beforeEqual, "the ask ran a turn");
    assert.ok(!r4.say.includes("Kheira is 1.2.0"), `an add-on at the release version gets no notice; got: ${r4.say}`);
    assert.doesNotMatch(prompts.at(-1)!, noticeInPrompt, "equal versions: no notice text in the prompt");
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

// ---- D101 (Kheira v1.0.4): New chat on the minion page and in the add-on really starts empty, through the real routes
// of the wired minion page: messages, New chat, several polls -> nothing from before comes back. ----

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The wired minion page (wireMinionPages) with a fake agent, and its Agent Chat routes. */
async function assistRig(dir: string, fake: object) {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : method === "ledger.read" ? { events: [] } : {})) as never;
  const approvals = createChatApprovals({ decide: async () => {}, runApprovals: null });
  const w = await wireMinionPages({
    port: core, runner: null, turns: async () => fake,
    stateDir: path.join(dir, "state"), configDir,
    onError: (e: unknown) => { throw e; },
    control: { ownerTurns: { begin: () => ({ end() {}, reports: [] }) }, approvals },
  } as never);
  assert.ok(w);
  const base = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
  const raw = async (url: string, body: unknown) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const post = async (url: string, body: unknown) => {
    const r = await raw(url, body);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return r.body;
  };
  const get = async (qs = "") => {
    const res = await fetch(`${base}${qs}`);
    assert.equal(res.status, 200, await res.clone().text());
    return (await res.json()) as { messages: any[]; session_id?: string };
  };
  return {
    w, approvals, get,
    ask: (text: string, extra: object = {}) => post(base, { text, ...extra }),
    newChat: (body: object = {}) => post(`${base}/new`, body),
    command: (body: object) => raw(`${base}/command`, body),
  };
}

/** D101: an agent that answers at once; `release` holds back the answer to "slow question". */
async function newChatRig(dir: string, release?: { answer: Promise<void> }) {
  return assistRig(dir, {
    turn: async (_agent: string, prompt: string) => {
      if (release && /slow question/.test(prompt)) await release.answer;
      return { stop_reason: "end", text: "Fine, thanks." };
    },
    listAgents: async () => ["worker"],
  });
}

test("D101: page path: messages, New chat, 3 polls -> empty; an answered approval does not come back, a waiting one stays", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let r: Awaited<ReturnType<typeof newChatRig>> | undefined;
  try {
    r = await newChatRig(dir);
    const note = (id: string, state: "pending" | "approved") => r!.approvals.notice({ request_id: id, state, pane_id: "p1", step: 1, kind: "click", label: "", summary: `action ${id}`, wait_ms: 60000, deadline: Date.now() + 60000 });
    note("old-answered", "pending");
    await r.approvals.decide("old-answered", "approve", "sam");
    note("old-waiting", "pending");
    await r.ask("how are you");
    assert.ok((await r.get()).messages.length >= 4, "owner, agent and both approvals before New chat");

    await sleep(5);
    const nc = await r.newChat();
    assert.match(nc.session_id, /^minion-page-1-/);
    for (let i = 0; i < 3; i++) {
      const g = await r.get();
      assert.deepEqual(g.messages.map((m) => m.msg_id), ["ap-old-waiting"], `poll ${i + 1}`);
      assert.equal(g.messages[0].approval.state, "pending");
      assert.equal(g.session_id, nc.session_id);
    }
    // the next message works in the new chat and shows up next to the approval still waiting
    await r.ask("hello again");
    const after = await r.get();
    assert.deepEqual(after.messages.map((m) => m.role + ":" + m.text.replace(/^Kheira: /, "").slice(0, 11)).sort(), ["agent:Fine, thank", "agent:I need your", "owner:hello again"]);
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D101: add-on path: New chat from the side panel (screen browser, its own session id on every poll) starts empty and stays empty", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let r: Awaited<ReturnType<typeof newChatRig>> | undefined;
  try {
    r = await newChatRig(dir);
    await r.ask("first question", { screen: "browser", session_id: "assist-browser-aaaa" });
    assert.equal((await r.get("?screen=browser&session_id=assist-browser-aaaa")).messages.length, 2);
    await sleep(5);
    const nc = await r.newChat({ screen: "browser" });
    assert.ok(nc.session_id);
    // the add-on keeps asking with its old stored session id until it learns the new one, and the page's own poll too
    for (let i = 0; i < 3; i++) {
      assert.deepEqual((await r.get("?screen=browser&session_id=assist-browser-aaaa")).messages, [], `add-on poll ${i + 1}`);
      assert.deepEqual((await r.get()).messages, [], `page poll ${i + 1}`);
    }
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D101: an answer still being written when New chat is pressed does not land in the new chat", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "d101-wmp-"));
  let open!: () => void;
  const answer = new Promise<void>((res) => { open = res; });
  let r: Awaited<ReturnType<typeof newChatRig>> | undefined;
  try {
    r = await newChatRig(dir, { answer });
    const slow = r.ask("slow question");
    await sleep(30);
    await r.newChat();
    open();
    await slow;
    assert.deepEqual((await r.get()).messages, [], "neither the old question nor its late answer come back");
  } finally {
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- D78 (Kheira v1.0.3): "explore" typed in the minion page chat or the add-on's side panel is run by Kheira (no approval card since R210, the
// app the owner sees); the add-on's tab context is kept for the chat without changing the body the page route reads. ----

const TAB: ExplorePaneRow = { pane_id: "x-7-abcdef", app: "127.0.0.1", title: "God's Eye View", url: "http://127.0.0.1:42003/", owner_opened: true, in_canvas: false, via_addon: true };
const CANVAS: ExplorePaneRow = { pane_id: "p1", app: "http://box", title: "Mission Control", owner_opened: true, in_canvas: true };
const CTX: AddonMessageContext = { active_tab: { tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" }, attached_tabs: [{ tab_id: 7, title: "God's Eye View", url: "http://127.0.0.1:42003/" }] };

function exploreRig(o: { fail?: boolean; explore?: boolean; fast?: boolean; noTab?: boolean } = {}) {
  const log: string[] = [];
  const starts: Array<{ pane_id: string; agent?: string }> = [];
  let active = false;
  let panesCalls = 0;
  const port: ExploreSessionPort = {
    panes: () => (panesCalls++, [TAB, CANVAS]),
    async start(p) {
      log.push("start");
      starts.push({ pane_id: p.pane_id, ...(p.agent ? { agent: p.agent } : {}) });
      if (o.fail) throw Object.assign(new Error("your browser tab with God's Eye View is not answering"), { code: "E_UNAVAILABLE" });
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 600_000).toISOString(), minutes: p.minutes };
    },
    status: () => ({ active, steps: 3 }),
    async finish() {
      log.push("finish");
      active = false;
      return { saved: [{ title: "God's Eye View: Open machines", steps: 3 }], steps: 3, refused: 1 };
    },
  };
  const prompts: Array<[string, string]> = [];
  let begins = 0;
  let ends = 0;
  const watched: Array<{ prompt: string; session_id: string }> = [];
  const chat = createMinionChat({
    ...(o.fast
      ? {
          // O9 review: a stand-in for the node's JEV watch (the real one records one fast_decision per finished turn it wraps)
          fast: {
            wrap: (turn: (req: { prompt: string; session_id: string }) => Promise<string>) => async (req: { prompt: string; session_id: string }) => {
              watched.push(req);
              return turn(req);
            },
          },
        }
      : {}),
    turns: async () => ({
      turn: async (a: string, t: string) => {
        log.push("turn");
        prompts.push([a, t]);
        active = false; // the agent stops the session itself
        return { stop_reason: "end", text: "I mapped the machines page." };
      },
    }),
    agent: async () => "missioner",
    ownerTurns: { begin: () => (begins++, { reports: [], end: () => void ends++ }) } as never,
    ...(o.explore === false
      ? {}
      : {
          explore: {
            session: () => port,
            incoming: (_t: string) => (o.noTab ? undefined : CTX),
            setTimer: () => () => undefined,
          },
        }),
  });
  return { chat, log, starts, prompts, watched, counts: () => ({ begins, ends, panesCalls }) };
}

const ASK = "use exploring skill to explore the god eye view";

test("D78 minion chat: an explore sentence starts ONE session on the add-on tab for the chat's agent, then the turns run", async () => {
  const r = exploreRig();
  const out = await r.chat.ask(ASK);
  assert.equal(r.starts.length, 1);
  assert.deepEqual(r.starts[0], { pane_id: "x-7-abcdef", agent: "missioner" });
  assert.equal(r.log[0], "start", "no normal turn before the session started");
  assert.ok(r.prompts.length >= 1);
  assert.equal(r.prompts[0]![0], "missioner");
  assert.ok(r.prompts[0]![1].includes("[kheira-explore"), r.prompts[0]![1].slice(0, 200));
  assert.equal(r.log.at(-1), "finish");
  assert.ok(out.includes("God's Eye View: Open machines"), out);
  assert.deepEqual(r.chat.history().map((m) => m.role), ["owner", "agent"]);
  assert.equal(r.chat.history()[0]!.text, ASK);
  assert.equal(r.chat.history()[1]!.text, out);
  const c = r.counts();
  assert.equal(c.begins, r.prompts.length);
  assert.equal(c.ends, r.prompts.length);
});

test("D78 minion chat: a start that fails is a plain line and no turn", async () => {
  const r = exploreRig({ fail: true });
  const out = await r.chat.ask(ASK);
  assert.match(out, /could not start exploring God's Eye View: your browser tab with God's Eye View is not answering/);
  assert.deepEqual(r.log, ["start"]);
  assert.equal(r.prompts.length, 0);
});

test("D78 minion chat: a normal message never touches the session; without the explore dep an explore sentence takes the normal path", async () => {
  const r = exploreRig({ noTab: true });
  const out = await r.chat.ask("what is my disk space");
  assert.equal(out, "I mapped the machines page.");
  assert.deepEqual(r.log, ["turn"]);
  assert.equal(r.counts().panesCalls, 0);
  const old = exploreRig({ explore: false });
  await old.chat.ask(ASK);
  assert.deepEqual(old.log, ["turn"]);
  assert.equal(old.starts.length, 0);
  assert.equal(old.prompts[0]![1].includes("[kheira-explore"), false);
});

test("V13G: with an attached tab, panes() is read once per turn and the block holds the real pane id", async () => {
  const r = exploreRig();
  await r.chat.ask("what is happening on this page?");
  assert.equal(r.counts().panesCalls, 1);
  assert.equal(r.prompts.length, 1);
  assert.ok(r.prompts[0]![1].includes("x-7-abcdef"));
});

test("D78 attachedTabPane: active tab by id, by url, the only attached tab, none; never a non-add-on row", () => {
  const other: ExplorePaneRow = { pane_id: "x-9-123456", app: "example.com", title: "Example", url: "https://example.com/", owner_opened: true, via_addon: true };
  const rows = [TAB, other, CANVAS];
  assert.equal(attachedTabPane(rows, { active_tab: { tab_id: 7 } }), "x-7-abcdef");
  assert.equal(attachedTabPane(rows, { active_tab: { tab_id: 99, url: "https://example.com/" } }), "x-9-123456");
  assert.equal(attachedTabPane(rows, { attached_tabs: [{ tab_id: 9 }] }), "x-9-123456");
  assert.equal(attachedTabPane(rows, {}), undefined);
  assert.equal(attachedTabPane([CANVAS], { active_tab: { tab_id: 7, url: "http://box" } }), undefined);
  assert.equal(attachedTabPane([{ ...CANVAS, pane_id: "x-7-aaaaaa" }], { active_tab: { tab_id: 7 } }), undefined);
});

async function sniffServer(sniffer: ReturnType<typeof createAddonContextSniffer>) {
  const server = http.createServer(async (req, res) => {
    if (await sniffer.handler(req, res)) return;
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c as string));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ got: Buffer.concat(chunks).toString("utf8") }));
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`;
  const send = async (path: string, body?: string, method = "POST") => ((await (await fetch(base + path, { method, ...(body !== undefined ? { body, headers: { "content-type": "application/json" } } : {}) })).json()) as { got: string }).got;
  const close = async () => {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return { send, close };
}

test("D78 add-on context sniffer: keeps the add-on's tabs for the chat, the route still reads the same body", async () => {
  let clock = 1_000;
  const sniffer = createAddonContextSniffer({ now: () => clock, maxAgeMs: 500 });
  const s = await sniffServer(sniffer);
  try {
    const body = JSON.stringify({ screen: "browser", text: "explore this", context: { active_tab: { tab_id: 7 } } });
    assert.equal(await s.send("/mission/api/assist", body), body);
    assert.deepEqual(sniffer.take("explore this"), { active_tab: { tab_id: 7 } });
    assert.equal(sniffer.take("explore this"), undefined, "once only");

    await s.send("/mission/api/assist", body);
    assert.equal(sniffer.take("something else"), undefined);

    await s.send("/mission/api/assist", body);
    clock += 501;
    assert.equal(sniffer.take("explore this"), undefined, "expired");

    assert.equal(await s.send("/mission/api/other", body), body);
    assert.equal(sniffer.take("explore this"), undefined);
    assert.equal(await s.send("/mission/api/assist", undefined, "GET"), "");
    assert.equal(sniffer.take("explore this"), undefined);

    assert.equal(await s.send("/mission/api/assist", "not json {"), "not json {");
    assert.equal(sniffer.take("not json {"), undefined);

    const op = JSON.stringify({ screen: "operate", text: "explore this", context: { active_tab: { tab_id: 7 } } });
    assert.equal(await s.send("/mission/api/assist", op), op);
    assert.equal(sniffer.take("explore this"), undefined);
  } finally {
    await s.close();
  }
});

test("O9 review: every turn of an explore request in the minion chat goes through the JEV watch (once each), the answer is unchanged", async () => {
  const plain = exploreRig();
  const expected = await plain.chat.ask(ASK);
  const r = exploreRig({ fast: true });
  const out = await r.chat.ask(ASK);
  assert.equal(out, expected, "watch only: the answer is the same");
  assert.ok(r.prompts.length >= 1);
  assert.equal(r.watched.length, r.prompts.length, "one watched turn per agent turn");
  assert.ok(r.watched[0]!.prompt.includes("[kheira-explore"));
  // R181 review fix: the exploring's turns run in their own agent session, so the chat's session stays free for questions
  assert.equal(r.watched[0]!.session_id, "minion-page~explore");
  assert.equal(r.counts().begins, r.prompts.length, "the owner's turn still counts as the owner's");
  assert.equal(r.counts().ends, r.prompts.length);
  // a normal message is still watched once
  const n = exploreRig({ fast: true });
  await n.chat.ask("what is my disk space");
  assert.equal(n.watched.length, 1);
});

// ---- R123: Agent Chat /stop, /steer and /btw on the minion page (and the add-on side panel) reach the real agent runtime
// through the wired page: POST /mission/api/assist/command. ----

/** R123: a fake agent runtime that records cancel / steer / btw; "slow question" waits for open(). */
async function commandRig(dir: string, opts: { steerResult?: { queued?: string } } = {}) {
  const cancels: Array<[string, string]> = [];
  const steers: Array<[string, string, string, string]> = [];
  const btws: Array<[string, string, string]> = [];
  let open!: () => void;
  const gate = new Promise<void>((res) => { open = res; });
  const fake = {
    turn: async (_agent: string, prompt: string) => {
      if (/slow question/.test(prompt)) await gate;
      return { stop_reason: "end", text: "Fine, thanks." };
    },
    listAgents: async () => ["worker"],
    cancel: async (a: string, s: string) => { cancels.push([a, s]); },
    steer: async (a: string, s: string, t: string, by: string) => { steers.push([a, s, t, by]); return opts.steerResult as never; },
    btw: async (a: string, s: string, q: string) => { btws.push([a, s, q]); return `side answer to ${q}`; },
  };
  return { ...(await assistRig(dir, fake)), cancels, steers, btws, open };
}

async function withRig<T>(fn: (r: Awaited<ReturnType<typeof commandRig>>) => Promise<T>, opts: { steerResult?: { queued?: string } } = {}): Promise<T> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r123-mn-"));
  let r: Awaited<ReturnType<typeof commandRig>> | undefined;
  try {
    r = await commandRig(dir, opts);
    return await fn(r);
  } finally {
    r?.open();
    await r?.w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test("R123 minion: /steer with a slow ask pending reaches turns.steer(worker, minion-page, text, by)", () => withRig(async (r) => {
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "steer", text: "take the short way" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.say, "steering: take the short way");
  assert.equal(r.steers.length, 1);
  const [agent, sid, text, by] = r.steers[0]!;
  assert.deepEqual([agent, sid, text], ["worker", "minion-page", "take the short way"]);
  assert.ok(by, "the login is passed as by");
  r.open();
  await slow;
}));

test("R123 minion: /steer answered with follow_up says it is kept for the next turn", () => withRig(async (r) => {
  const c = await r.command({ command: "steer", text: "later" });
  assert.equal(c.status, 200);
  assert.match(c.body.say, /steering: later \(kept for the next turn\)/);
}, { steerResult: { queued: "follow_up" } }));

test("R123 minion: /btw goes to turns.btw, answer is a side note, history has owner line + answer both side", () => withRig(async (r) => {
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "btw", text: "where are we?" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.say, "side answer to where are we?");
  assert.equal(c.body.side, true);
  assert.deepEqual(r.btws, [["worker", "minion-page", "where are we?"]]);
  const h = (await r.get()).messages;
  const owner = h.find((m) => m.role === "owner" && m.text === "/btw where are we?");
  const ans = h.find((m) => m.role === "agent" && m.text === "side answer to where are we?");
  assert.ok(owner?.side === true, JSON.stringify(h));
  assert.ok(ans?.side === true, JSON.stringify(h));
  r.open();
  await slow;
}));

test("R123 minion: /stop cancels the agent turn and closes the chat's pending approvals", () => withRig(async (r) => {
  r.approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "", summary: "action ap1", wait_ms: 60000, deadline: Date.now() + 60000 });
  assert.equal((await r.get()).messages.find((m) => m.approval)?.approval.state, "pending");
  const slow = r.ask("slow question");
  await sleep(40);
  const c = await r.command({ command: "stop", text: "" });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.deepEqual(r.cancels, [["worker", "minion-page"]]);
  assert.equal(c.body.kind, "stop");
  const h = (await r.get()).messages;
  const ap = h.find((m) => m.approval);
  assert.notEqual(ap?.approval.state, "pending", JSON.stringify(h));
  assert.equal(ap?.approval.state, "cancelled", JSON.stringify(h));
  assert.ok(h.some((m) => m.role === "owner" && m.text === "/stop"));
  r.open();
  await slow;
}));

test("R123 minion: after New chat the commands use the NEW session id", () => withRig(async (r) => {
  await sleep(5);
  const nc = await r.newChat();
  assert.match(nc.session_id, /^minion-page-1-/);
  await r.command({ command: "steer", text: "x" });
  await r.command({ command: "btw", text: "q" });
  await r.command({ command: "stop", text: "" });
  assert.equal(r.steers[0]![1], nc.session_id);
  assert.equal(r.btws[0]![1], nc.session_id);
  assert.equal(r.cancels[0]![1], nc.session_id);
}));

test("R123 minion: the add-on's request body (screen browser) works the same", () => withRig(async (r) => {
  const s = await r.command({ screen: "browser", command: "steer", text: "from the panel" });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.say, "steering: from the panel");
  assert.equal(r.steers[0]![0], "worker");
  assert.equal(r.steers[0]![1], "minion-page");
  const b = await r.command({ screen: "browser", command: "btw", text: "panel q" });
  assert.equal(b.body.side, true);
  assert.deepEqual(r.btws, [["worker", "minion-page", "panel q"]]);
  const c = await r.command({ screen: "browser", command: "stop" });
  assert.equal(c.status, 200);
  assert.deepEqual(r.cancels, [["worker", "minion-page"]]);
}));

test("R123 minion: /steer with no text is a usage line and turns.steer is NOT called; unknown command is 400", () => withRig(async (r) => {
  const u = await r.command({ command: "steer", text: "   " });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(u.body.kind, "usage");
  assert.equal(r.steers.length, 0);
  const bad = await r.command({ command: "explode", text: "x" });
  assert.equal(bad.status, 400, JSON.stringify(bad.body));
}));

// ---- R124 (Kheira v1.0.7): the minion page's Agent Chat shows what the agent does, step by step, on the chat's existing poll.
// A fake agent turn opens a skill, calls two tools (one fails), waits for an approval, gets a steer; real HTTP, real ChatApprovals. ----

test("R124: live step lines come on the poll in order, then fold onto the reply; a typed password never shows", async (t) => {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r124-"));
  t.after(() => fs.rmSync(stateDir, { recursive: true, force: true }));
  const ra = createRunApprovals();
  const approvals = createChatApprovals({ runApprovals: ra, decide: async () => undefined });
  let release: () => void = () => undefined;
  const gate = new Promise<void>((r) => (release = r));
  let midReached: () => void = () => undefined;
  const mid = new Promise<void>((r) => (midReached = r));
  const chat = createMinionChat({
    agent: async () => "agent-1",
    approvals,
    turns: async () => ({
      steer: async () => ({ ok: true, queued: "steer" }),
      cancel: async () => undefined,
      btw: async () => "",
      listAgents: async () => [],
      turn: async (_agent: string, _text: string, opts?: { session_id?: string; onEvent?: (ev: { type?: string; data?: Record<string, unknown> }) => void }) => {
        const ev = opts?.onEvent ?? (() => undefined);
        const call = (id: string, tool: string, args: unknown, ok: boolean, summary = ""): void => {
          ev({ type: "tool_execution_start", data: { tool_call_id: id, tool, args } });
          ev({ type: "tool_execution_end", data: { tool_call_id: id, ok, summary, duration_ms: 3 } });
        };
        call("1", "skill_view", { name: "Turn on live flight" }, true);
        call("2", "pane_act", { pane_id: "p", kind: "click", text: "Live Flights" }, true);
        approvals.notice({ request_id: "ap1", state: "pending", pane_id: "p", step: 3, kind: "click", label: "Book the flight", summary: "", wait_ms: 60_000, deadline: Date.now() + 60_000 });
        midReached();
        await gate;
        call("3", "pane_act", { pane_id: "p", kind: "type", ref: "e7", text: "hunter2-Secret!" }, false, "E_NOT_FOUND: no field e7");
        return { stop_reason: "end", text: "All set." };
      },
    }),
  });
  const ui = createMinionUi({ stateDir, join: async () => ({ state: "joined", overlord: "o1" }), login: () => "sam", runApprovals: ra, chat });
  const server = http.createServer((req, res) => void ui.handle(req, res).then((done) => done || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/mission/api/assist`;
  try {
    const posting = fetch(base, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "turn on live flights" }) });
    await mid;
    const live = (await (await fetch(base)).json()) as { working?: boolean; steps?: Array<{ text: string }> };
    assert.equal(live.working, true);
    assert.deepEqual(live.steps!.map((s) => s.text), ["opened skill: Turn on live flight", "done", "clicked Live Flights", "done", "waiting for your approval: Book the flight"]);
    // the owner's steer shows as a line too
    await chat.command!("steer", "use the cheaper one", "sam");
    const live2 = (await (await fetch(base)).json()) as { steps?: Array<{ text: string }> };
    assert.equal(live2.steps!.at(-1)!.text, "got your guidance: use the cheaper one");
    release();
    const done = (await (await posting).json()) as { say: string; steps?: Array<{ text: string }> };
    assert.match(done.say, /All set/);
    assert.deepEqual(done.steps!.slice(-2).map((s) => s.text), ["typed into item e7", "failed: no field e7"]);
    assert.ok(!JSON.stringify(done).includes("hunter2"));
    // after the turn: no live lines, the reply in the history keeps them (the page folds them into "N steps")
    const after = (await (await fetch(base)).json()) as { working?: boolean; steps?: unknown; messages: Array<{ role: string; steps?: unknown[] }> };
    assert.equal(after.working, undefined);
    assert.equal(after.steps, undefined);
    assert.equal(after.messages.find((m) => m.role === "agent" && m.steps)?.steps?.length, 8);
  } finally {
    release();
    server.close();
  }
});

// ---- v1.0.12 (card t_f0c00ad9): a bare "stop" typed in a minion's own Agent Chat while that chat explores ends the exploring
// session (agent turn cancelled, ONE line posted). Without exploring, "stop" is an ordinary turn. ----

const PANE: ExplorePaneRow = { pane_id: "p-gev", app: "http://127.0.0.1:42003", title: "God's Eye View", owner_opened: true, in_canvas: true };
const STOP_ASK = "explore God's Eye View for 15 minutes";

function stopRig() {
  const log: string[] = [];
  let active = false;
  const port: ExploreSessionPort = {
    panes: () => [PANE],
    async start(p) {
      log.push("start");
      active = true;
      return { session_id: "lr-1", pane_id: p.pane_id, app: "God's Eye View", ends_at: new Date(Date.now() + 15 * 60_000).toISOString(), minutes: 15 };
    },
    status: () => ({ active, steps: 1 }),
    async finish(_id, o) {
      log.push(`finish save=${o?.save !== false}`);
      active = false;
      return { saved: [], steps: 1, refused: 0 };
    },
  };
  const chat = createMinionChat({
    turns: async () =>
      ({
        // an exploring turn runs until it is cancelled; any other turn answers at once
        turn: (_a: string, text: string, o: { session_id: string }) => {
          log.push(`turn ${o.session_id}`);
          return /safe exploring session/.test(text) ? new Promise(() => undefined) : Promise.resolve({ stop_reason: "end", text: "Nothing is running." });
        },
        cancel: async (a: string, s: string) => void log.push(`cancel ${a} ${s}`),
      }) as never,
    agent: async () => "missioner",
    explore: { session: () => port, setTimer: () => () => undefined },
  });
  return { chat, log };
}

test("minion chat: 'stop' while exploring ends it, cancels the agent turn and posts one line", async () => {
  const { chat, log } = stopRig();
  const running = chat.ask(STOP_ASK);
  const sid = chat.session();
  // R181 review fix: the exploring's agent turn runs in its own agent session (`<chat>~explore`); the chat id still names the exploring
  await until(() => isExploring(sid) && log.includes(`turn ${sid}~explore`), "the exploring turn", 3000, 5);

  const said = await chat.ask("stop");
  assert.match(said, /^Stopped exploring God's Eye View as you asked/);
  assert.equal(isExploring(sid), false, "the exploring session ended");
  assert.ok(log.includes(`cancel missioner ${sid}~explore`), `the agent turn was cancelled: ${log.join(" | ")}`);
  assert.ok(log.includes("finish save=false"));
  await running;
  const h = chat.history().map((m) => `${m.role}: ${m.text}`);
  assert.deepEqual(h, [`owner: ${STOP_ASK}`, "owner: stop", `agent: ${said}`], "one line after the stop, none from the explore request");
  assert.equal(log.filter((l) => l.startsWith("turn ")).length, 1, "the stop never reached the agent");
});

test("minion chat: 'stop' with nothing exploring is an ordinary turn, as before", async () => {
  const { chat, log } = stopRig();
  const said = await chat.ask("stop");
  assert.match(said, /Nothing is running\./);
  assert.deepEqual(log, [`turn ${chat.session()}`]);
});

// ---- O9 (Kheira v1.0.4): JEV watch mode records the minion page chat and the add-on side panel chat. Real files in temp dirs,
// the real page server, a fake JEV decider and a fake agent. No network. ----

const APP = { name: "Maps", origin: "https://maps.example.test" };
const click = (name: string): LearnStep => ({ kind: "click", target: { role: "button", name, point: { x: 1, y: 1 }, vw: 100, vh: 100 } });

function shadowRig(mode: "off" | "shadow") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "o9-"));
  const state = path.join(dir, "state");
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const skillDir = path.join(state, "skills", "learned-maps-cloud");
  fs.mkdirSync(skillDir, { recursive: true });
  const data: LearnedSkillData = { v: 1, app: APP, name: "show cloud layer", start_url: `${APP.origin}/`, steps: [click("Layers"), click("Cloud")] };
  fs.writeFileSync(path.join(skillDir, "SKILL.md"), buildSkillText(data));
  const ledger: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  const port = {
    async hello() { return { role: "minion" }; },
    async call(method: string, params?: any) {
      if (method === "ledger.append") ledger.push(...(params?.events ?? []));
      return method === "fleet.status" ? { state: "connected", overlord: "ov-1", node_id: "n-1" } : {};
    },
    subscribe() { return () => {}; },
    async ledgerAppend(e: any[]) { ledger.push(...e); return []; },
    async reply() {},
  };
  const turnCalls: Array<{ text: string; session_id?: string }> = [];
  const turns = async () => ({
    listAgents: async () => ["worker"],
    turn: async (_agent: string, text: string, opts?: { session_id?: string; onEvent?: (e: TurnEvent) => void }) => {
      turnCalls.push({ text, ...(opts?.session_id ? { session_id: opts.session_id } : {}) });
      // the big model runs the learned skill the owner named: this is what the watch compares with JEV's pick
      opts?.onEvent?.({ type: "tool_execution_start", data: { tool_call_id: "c1", tool: "run_skill", args: { pane_id: "p1", name: "show cloud layer" } } });
      opts?.onEvent?.({ type: "tool_execution_end", data: { tool_call_id: "c1", ok: true } });
      return { stop_reason: "end", text: "The layer is on." };
    },
  });
  const decider = { choose: async () => ({ pick: "", confidence: 0.9, margin: 0.8, model: "jev-1.14", ms: 1, mode: "shadow" as const }), yesno: async () => ({ p: 0.9, model: "jev-1.14", ms: 1, mode: "shadow" as const }) };
  return { dir, state, configDir, port, turns, ledger, turnCalls, wiring: { port, runner: null, turns, stateDir: state, configDir, onError: (e: unknown) => { throw e; }, fast: { settings: () => ({ mode }), decider } } };
}

const postPage = (port: number, body: unknown) => fetch(`http://127.0.0.1:${port}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("O9: a minion page chat turn and an add-on chat turn each record one fast_decision, and the answers are unchanged", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const r = shadowRig("shadow");
  const w = await wireMinionPages(r.wiring as never);
  assert.ok(w);
  try {
    const page = await postPage(w.handle.port, { text: "run show cloud layer" });
    assert.match(await page.text(), /The layer is on\./);
    for (let i = 0; i < 100 && r.ledger.filter((e) => e.kind === "fast_decision").length < 1; i++) await sleep(5);
    assert.equal(r.ledger.filter((e) => e.kind === "fast_decision").length, 1);

    // the browser add-on's side panel: the same route, with the tabs it has attached
    const addon = await postPage(w.handle.port, { screen: "browser", text: "run show cloud layer please", context: { active_tab: { tab_id: 4, title: "Maps", url: `${APP.origin}/` }, attached_tabs: [] } });
    assert.match(await addon.text(), /The layer is on\./);
    for (let i = 0; i < 100 && r.ledger.filter((e) => e.kind === "fast_decision").length < 2; i++) await sleep(5);
    const fds = r.ledger.filter((e) => e.kind === "fast_decision");
    assert.equal(fds.length, 2);
    for (const fd of fds) {
      assert.equal(fd.payload["use"], "route");
      assert.equal(fd.payload["decided"], "learned-maps-cloud");
      assert.equal(fd.payload["agree"], true);
    }
    assert.equal(readShadowCounts(path.join(r.state, FAST_SHADOW_FILE))!.exact.cases, 1 + 1);
    // the agent got the owner's words as before (no hint, no change to the session)
    assert.equal(r.turnCalls.length, 2);
    assert.match(r.turnCalls[0]!.text, /run show cloud layer/);
    assert.equal(r.turnCalls[0]!.session_id, "minion-page");
  } finally {
    await w.close();
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("O9: with JEV off the minion page chat records nothing and answers as before", async () => {
  const { wireMinionPages } = await import("./wire_ui_minion.ts");
  const r = shadowRig("off");
  const w = await wireMinionPages(r.wiring as never);
  assert.ok(w);
  try {
    const page = await postPage(w.handle.port, { text: "run show cloud layer" });
    assert.match(await page.text(), /The layer is on\./);
    await sleep(60);
    assert.deepEqual(r.ledger.filter((e) => e.kind === "fast_decision"), []);
    assert.equal(fs.existsSync(path.join(r.state, FAST_SHADOW_FILE)), false);
  } finally {
    await w.close();
    fs.rmSync(r.dir, { recursive: true, force: true });
  }
});

test("O9: wireUiMinion and wireMinionPages on one node share one fast route (one watch, one count)", async () => {
  const { minionFastRoute } = await import("./wire_ui_minion.ts");
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "o9s-"));
  const mk = () => minionFastRoute({ stateDir: state, append: async () => [], agent: async () => "a", panes: () => null, onError: (e) => { throw e; } });
  const a = mk();
  const b = mk();
  assert.ok(a);
  assert.equal(a, b);
  fs.rmSync(state, { recursive: true, force: true });
});

// ---- R110b review (Kheira v1.0.4 follow-up): the add-on side panel's learning label names the real time limit: 15 minutes. ----

test("R110b review: the side panel's cap label says 15 min (the limit an exploring session has by default)", () => {
  const html = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../browser-ext/static/sidepanel.html"), "utf8");
  assert.equal(EXPLORE_DEFAULT_MS, 15 * 60_000);
  assert.match(html, /<span id="learn-cap" class="sp-learn-cap">15 min cap<\/span>/);
  assert.doesNotMatch(html, /10 min cap/);
});

test("K11: createMinionPaneHost().list() returns mission_id for real controller mission_task panes via createAddonLink", async () => {
  const { createMinionPaneHost } = await import("./wire_ui_minion.ts");
  const { createAddonLink } = await import("./panes.ts");
  const rawController = {
    list: () => [
      {
        pane_id: "p-01M9TCGS",
        agent_id: "worker-1",
        app: "https://example.com/a",
        title: "Mission Tab",
        url: "https://example.com/a",
        source: "mission_task",
        opened_by: "",
        opened_at: "2026-12-14T10:00:00Z",
        lease: { state: "agent", holder: "worker-1" },
      },
      {
        pane_id: "p-owner-1",
        agent_id: "",
        app: "https://example.com/b",
        title: "Owner Tab",
        url: "https://example.com/b",
        source: "owner_open_app",
        opened_by: "owner",
        opened_at: "2026-12-14T09:00:00Z",
        lease: { state: "human", holder: "owner" },
      },
    ],
  };
  const wrapped = createAddonLink({
    isExtId: () => false,
    connected: () => false,
    paired: () => false,
    missionOfAgent: (a) => (a === "worker-1" ? "m-test1" : undefined),
  }).wrap(rawController);
  const host = createMinionPaneHost({
    panes: wrapped as never,
    core: { async call() { return {} as never; } },
    agent: async () => "worker-1",
  });
  const rows = host.list();
  assert.equal(rows.length, 2);
  assert.equal(rows[0].pane_id, "p-01M9TCGS");
  assert.equal(rows[0].mission_id, "m-test1");
  assert.equal(rows[1].pane_id, "p-owner-1");
  assert.equal(rows[1].mission_id, undefined);
});

test("K21: the minion page answers the review card's routes (GET learn-reviews, POST learn-review) from this machine's source chat", async () => {
  const { wireMinionPages, minionSourceChat } = await import("./wire_ui_minion.ts");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wmp-"));
  const configDir = path.join(dir, "config");
  fs.mkdirSync(configDir, { recursive: true });
  fs.writeFileSync(path.join(configDir, "aux.toml"), "[minion_pages]\nport = 0\n");
  const core = new FakeCore([]);
  core.call = (async (method: string) => (method === "fleet.status" ? { state: "connected", overlord: "ov-1" } : {})) as never;
  const w = await wireMinionPages({ port: core, runner: null, turns: async () => ({ turn: async () => ({ stop_reason: "end" }), listAgents: async () => [] }), stateDir: path.join(dir, "state"), configDir, onError() {} } as never);
  assert.ok(w);
  // what "use source code" opens on this machine (assist/source_chat.ts reviews.begin): a worked, a not tried and a failed op
  const reviews = minionSourceChat().reviews;
  const review = reviews.begin(
    {
      app: { name: "God's Eye View", origin: "https://geo.test" },
      machine: "Test Rig",
      rows: [
        { id: "s-clouds", kind: "command", title: "Show clouds", outcome: "works", words: "the cloud layer came on", keep: true, change: "new", data: {}, evidence: { fields: [] } },
        { id: "s-ships", kind: "command", title: "Track ships", outcome: "unchecked", words: "it needs a ship id", keep: true, change: "new", data: {}, evidence: { fields: [] } },
      ],
      skipped: [],
      vocab: [],
      review: { id: "ops-1", ops: [{ id: "flights", title: "Flights list", takes: [], calls: 1, verify: { state: "failed", detail: "the app answered 500" }, choice: null }] },
    } as never,
    { session_id: "minion-page", pane_id: "p1", make: {} as never },
  );
  try {
    const api = `http://127.0.0.1:${w.handle.port}/mission/api/assist`;
    const list = await fetch(`${api}/learn-reviews`);
    assert.equal(list.status, 200, "the card's list is served on the minion page (it answered 404 before)");
    const mine = ((await list.json()) as { messages: Array<{ review: { id: string; ops: Array<{ title: string }> } }> }).messages.find((m) => m.review.id === review.id);
    assert.deepEqual(mine?.review.ops.map((o) => o.title), ["Show clouds", "Track ships", "Flights list"]);
    const post = (body: unknown) => fetch(`${api}/learn-review`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
    const kept = await post({ review_id: review.id, action: "keep", op_id: "s-ships" });
    assert.equal(kept.status, 200);
    assert.equal(((await kept.json()) as { review: { ops: Array<{ id: string; choice: string }> } }).review.ops.find((o) => o.id === "s-ships")?.choice, "keep");
    const refused = await post({ review_id: review.id, action: "keep", op_id: "op:flights" });
    assert.equal(refused.ok, false);
    assert.equal(((await refused.json()) as { error: { message: string } }).error.message, "That data read did not work when I tried it, so I will not save it. Drop it instead.");
  } finally {
    reviews.close(review.id);
    await w.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// K31 (a) + (b), K35 (b: the line names the cut, not the connection): a model error ends the chat turn with ONE plain line and frees the tab; New chat frees the left chat's tab too
const CLOSING_EPIPE = "The model stopped answering (terminated: read EPIPE), so the answer was not finished. What was already done on the page stays done; send it again if it did not work.";
const CLOSING_TAIL = ", so the answer was not finished. What was already done on the page stays done; send it again if it did not work.";
const K31_PANE = "x-1837486672-72a04b";

async function k31Rig(turn: (agent: string, prompt: string, o: { session_id: string }) => Promise<unknown>) {
  const { createMinionChat } = await import("./wire_ui_minion.ts");
  const { TabHolds, setNodeHolds } = await import("../../mission/src/browserext/index.ts");
  const { chatSessionKey } = await import("../../mission/src/browserext/holds.ts");
  const holds = new TabHolds();
  setNodeHolds(holds);
  const chat = createMinionChat({ turns: async () => ({ turn: turn as never }), agent: async () => "missioner" });
  const claim = (session_id: string) => holds.claim(K31_PANE, { kind: "chat", id: chatSessionKey("missioner", session_id) });
  const owns = (session_id: string) => holds.freeFor(K31_PANE, { kind: "chat", id: chatSessionKey("missioner", session_id) });
  return { chat, holds, claim, owns, close: () => setNodeHolds(null) };
}

test("K31 (a): a turn that throws E_PROVIDER ends with one plain closing line in the chat; nothing throws", async () => {
  const r = await k31Rig(async () => {
    throw { code: "E_PROVIDER", message: "terminated: read EPIPE" };
  });
  try {
    assert.equal(await r.chat.ask("type e469 Japan"), CLOSING_EPIPE);
    assert.deepEqual(r.chat.history().map((m) => [m.role, m.text]), [["owner", "type e469 Japan"], ["agent", CLOSING_EPIPE]]);
  } finally {
    r.close();
  }
});

test("K31 (a): a long error message is clipped to 160 characters", async () => {
  const r = await k31Rig(async () => {
    throw new Error("x".repeat(400));
  });
  try {
    assert.equal(await r.chat.ask("hi"), `The model stopped answering (${"x".repeat(160)})${CLOSING_TAIL}`);
  } finally {
    r.close();
  }
});

test("K31 (a): a turn that returns stop_reason 'error' gets the closing line; a cancelled turn keeps today's line", async () => {
  const errored = await k31Rig(async () => ({ stop_reason: "error" }));
  const cancelled = await k31Rig(async () => ({ stop_reason: "cancelled" }));
  try {
    assert.equal(await errored.chat.ask("hi"), `The model stopped answering${CLOSING_TAIL}`);
    assert.equal(errored.chat.history().at(-1)!.text, `The model stopped answering${CLOSING_TAIL}`);
    assert.equal(await cancelled.chat.ask("hi"), "The agent stopped: cancelled.");
  } finally {
    errored.close();
    cancelled.close();
  }
});

test("K31 (b): a turn whose act claimed a tab and then ended E_PROVIDER frees the tab at once; an ok turn keeps its hold", async () => {
  let fail = true;
  const r = await k31Rig(async (_a, _p, o) => {
    assert.deepEqual(r.claim(o.session_id), { ok: true });
    if (fail) throw { code: "E_PROVIDER", message: "terminated: read EPIPE" };
    return { stop_reason: "end", text: "Typed it." };
  });
  try {
    await r.chat.ask("type e469 Japan");
    // any other chat claims the pane at once (before: "Pane x-... is in use by another session" for 10 minutes)
    assert.equal(r.owns("another-chat"), true, "the tab is free after the turn ended in error");
    fail = false;
    await r.chat.ask("type e469 Japan");
    assert.equal(r.owns("another-chat"), false, "an ok turn keeps its tab hold");
  } finally {
    r.close();
  }
});

test("K31 (b): New chat frees the tabs the left chat held", async () => {
  const r = await k31Rig(async (_a, _p, o) => (r.claim(o.session_id), { stop_reason: "end", text: "Done." }));
  try {
    await r.chat.ask("type e469 Japan");
    assert.equal(r.owns("someone-else"), false, "held while the chat lives");
    r.chat.reset();
    assert.equal(r.owns("someone-else"), true, "free after New chat");
  } finally {
    r.close();
  }
});

// K45: the page chat keeps its session and its visible history across a node restart
type K45Row = { seq: number; kind: "user_msg" | "assistant_msg"; ts: string; session_id: string; turn_id: string; sensitivity: "internal" | "secret"; payload: { content: Record<string, unknown>[]; [k: string]: unknown } };
const k45Ledger = (rows: K45Row[]) => ({
  read: async (p: { from_seq: number; limit: number; filter: { kinds: string[]; session_id?: string } }) => ({
    events: rows
      .filter((r) => r.seq >= p.from_seq && p.filter.kinds.includes(r.kind) && (p.filter.session_id === undefined || r.session_id === p.filter.session_id))
      .sort((a, b) => a.seq - b.seq)
      .slice(0, p.limit),
  }),
});
function k45Rows(session_id: string) {
  const rows: K45Row[] = [];
  const add = (kind: K45Row["kind"], turn_id: string, text: string, o: { sid?: string; secret?: boolean; payload?: Record<string, unknown>; blocks?: Record<string, unknown>[] } = {}) => {
    const seq = rows.length + 1;
    rows.push({ seq, kind, ts: new Date(Date.UTC(2026, 0, 1, 0, 0, seq)).toISOString(), session_id: o.sid ?? session_id, turn_id, sensitivity: o.secret ? "secret" : "internal", payload: { content: [{ type: "text", text }, ...(o.blocks ?? [])], ...o.payload } });
  };
  return { rows, add };
}
type K45Chat = ReturnType<typeof createMinionChat> & { ready?: Promise<void> };
async function k45Chat(stateDir: string, ledger: ReturnType<typeof k45Ledger>, extra: { max?: number } = {}): Promise<K45Chat> {
  const make = createMinionChat as unknown as (deps: Record<string, unknown>) => K45Chat;
  const chat = make({ turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "hi" }) }), agent: async () => "missioner", stateDir, ledger, ...extra });
  await chat.ready;
  return chat;
}
async function k45Dir(run: (dir: string, file: string) => Promise<void>): Promise<void> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "k45-"));
  try {
    await run(dir, path.join(dir, "minion-page-chat.json"));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
const k45State = (file: string): { session_id: string; generation: number; used: boolean } => JSON.parse(fs.readFileSync(file, "utf8"));

test("K45 (a): the session started by New chat is still the session after a restart", () =>
  k45Dir(async (dir, file) => {
    const chat1 = await k45Chat(dir, k45Ledger([]));
    const id = chat1.reset();
    const chat2 = await k45Chat(dir, k45Ledger([]));
    assert.equal(chat2.session(), id);
    assert.deepEqual(chat2.history(), []);
    assert.deepEqual(k45State(file), { session_id: id, generation: 1, used: false });
  }));

test("K45 (a): a session that had an owner turn after New chat is kept after a restart", () =>
  k45Dir(async (dir, file) => {
    const chat1 = await k45Chat(dir, k45Ledger([]));
    const id = chat1.reset();
    await chat1.ask("hello");
    const { rows, add } = k45Rows(id);
    add("user_msg", "t1", "hello");
    add("assistant_msg", "t1", "hi");
    const chat2 = await k45Chat(dir, k45Ledger(rows));
    assert.equal(chat2.session(), id);
    assert.deepEqual(chat2.history().map((m) => [m.role, m.text]), [["owner", "hello"], ["agent", "hi"]]);
    assert.deepEqual(k45State(file), { session_id: id, generation: 1, used: true });
  }));

test("K45 (b): after a restart the history shows the owner's own words and the agent's replies of this session only", () =>
  k45Dir(async (dir, file) => {
    const { withTaskContext, TASK_CONTEXT_HEAD } = await import("../../mission/src/chat/task_context.ts");
    const { fenceUntrusted } = await import("../../agent-runtime/src/untrusted.ts");
    const sid = "minion-page-3-abc";
    const block = `${TASK_CONTEXT_HEAD}\n${fenceUntrusted("mission-task-records", "body")}`;
    const note = (words: string) => withTaskContext(words, block, sid, { plain: false });
    const { rows, add } = k45Rows(sid);
    add("user_msg", "t1", note("open the report"));
    add("assistant_msg", "t1", "calling a tool", { blocks: [{ type: "toolCall", id: "c1", name: "pane_act", arguments: {} }] });
    add("assistant_msg", "t1", "still working", { payload: { progress: true } });
    add("assistant_msg", "t1", "The report is open.");
    add("user_msg", "t2", "my password is swordfish", { secret: true });
    add("assistant_msg", "t2", "I saved the password swordfish.");
    add("user_msg", "t3", "words of another chat", { sid: "minion-page-2-old" });
    add("user_msg", "t4", "a scheduled wake-up", { payload: { trigger: "schedule" } });
    add("user_msg", "t5", `Follow-up from owner: xyz\n\n${note("now send it to Ann")}`);
    fs.writeFileSync(file, JSON.stringify({ session_id: sid, generation: 3, used: true }));
    const chat = await k45Chat(dir, k45Ledger(rows));
    assert.equal(chat.session(), sid);
    assert.deepEqual(chat.history().map((m) => [m.role, m.text]), [["owner", "open the report"], ["agent", "The report is open."], ["owner", "now send it to Ann"]]);
    const two = await k45Chat(dir, k45Ledger(rows), { max: 2 });
    assert.deepEqual(two.history().map((m) => [m.role, m.text]), [["agent", "The report is open."], ["owner", "now send it to Ann"]]);
  }));

test("K45 (b): the first owner turn of the default session marks it used", () =>
  k45Dir(async (dir, file) => {
    const chat = await k45Chat(dir, k45Ledger([]));
    await chat.ask("hello");
    assert.ok(fs.existsSync(file), "minion-page-chat.json was written");
    const s = k45State(file);
    assert.equal(s.session_id, "minion-page");
    assert.equal(s.used, true);
  }));

const k45Fresh: [string, string | undefined, ReturnType<typeof k45Ledger>][] = [
  ["no state file", undefined, k45Ledger([])],
  ["a corrupt state file", "{nope", k45Ledger([])],
  ["a used session with no rows in the ledger", JSON.stringify({ session_id: "minion-page-2-gone", generation: 2, used: true }), k45Ledger([])],
  ["a used session and a ledger that throws", JSON.stringify({ session_id: "minion-page-2-gone", generation: 2, used: true }), { read: async () => Promise.reject(new Error("core is down")) }],
];
for (const [name, content, ledger] of k45Fresh) {
  test(`K45 (c): ${name} starts as minion-page with an empty history`, () =>
    k45Dir(async (dir, file) => {
      if (content !== undefined) fs.writeFileSync(file, content);
      const chat = await k45Chat(dir, ledger);
      assert.equal(chat.session(), "minion-page");
      assert.deepEqual(chat.history(), []);
    }));
}

test("K45 (d): New chat after a restart counts on from the stored generation, and the next restart gets the newest session", () =>
  k45Dir(async (dir, file) => {
    fs.writeFileSync(file, JSON.stringify({ session_id: "minion-page-4-before", generation: 4, used: false }));
    const chat2 = await k45Chat(dir, k45Ledger([]));
    assert.equal(chat2.session(), "minion-page-4-before");
    const id = chat2.reset();
    assert.match(id, /^minion-page-5-/);
    assert.deepEqual(k45State(file), { session_id: id, generation: 5, used: false });
    const chat3 = await k45Chat(dir, k45Ledger([]));
    assert.equal(chat3.session(), id);
  }));

// ---- K50: "open <address> in the canvas" on the minion page chat opens the page in Kheira's own pane, with no model turn ----

type K50Body = { url: string; real_browser: false; canvas: "main" };
function k50Chat(openInCanvas: (body: K50Body) => Promise<void>) {
  const turns: string[] = [];
  const make = createMinionChat as unknown as (deps: Record<string, unknown>) => ReturnType<typeof createMinionChat>;
  const chat = make({
    turns: async () => ({ turn: async (_a: string, t: string) => (turns.push(t), { stop_reason: "end", text: "fine" }) }),
    agent: async () => "worker",
    openInCanvas,
  });
  return { chat, turns };
}

for (const [words, url] of [
  ["open https://example.com in the canvas", "https://example.com"],
  ["open example.com in the Kheira canvas", "https://example.com"],
  ["open http://127.0.0.1:3000 in canvas", "http://127.0.0.1:3000"],
] as const) {
  test(`K50: "${words}" opens in Kheira's canvas and starts no model turn`, async () => {
    const calls: K50Body[] = [];
    const { chat, turns } = k50Chat(async (b) => void calls.push(b));
    const say = `Opened ${url} in the Kheira canvas.`;
    assert.equal(await chat.ask(words), say);
    assert.deepEqual(calls, [{ url, real_browser: false, canvas: "main" }]);
    assert.deepEqual(turns, []);
    assert.deepEqual(chat.history().map((m) => [m.role, m.text]), [["owner", words], ["agent", say]]);
  });
}

for (const words of ["open example.com", "open example.com in my browser", "open https://example.com"]) {
  test(`K50: "${words}" is still a model turn and opens nothing itself`, async () => {
    const calls: K50Body[] = [];
    const { chat, turns } = k50Chat(async (b) => void calls.push(b));
    await chat.ask(words);
    assert.deepEqual(turns, [words]);
    assert.deepEqual(calls, []);
  });
}

test("K50: a failed canvas open answers with the error's message and starts no model turn", async () => {
  const { chat, turns } = k50Chat(async () => { throw new Error("no agent on this machine"); });
  assert.equal(await chat.ask("open https://example.com in the canvas"), "no agent on this machine");
  assert.deepEqual(turns, []);
  assert.deepEqual(chat.history().map((m) => [m.role, m.text]), [["owner", "open https://example.com in the canvas"], ["agent", "no agent on this machine"]]);
});

test("K50: the wired minion page opens \"open <app> in the canvas\" in Kheira's own pane and makes it Main canvas", async () => {
  const { minionCanvas } = await import("../../mission/src/canvasstate/minion.ts");
  minionCanvas.clear();
  minionCanvas.setMain("");
  const r = await canvasRig();
  try {
    const res = await fetch(`${r.base}/mission/api/assist`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "open http://127.0.0.1:5000/app in the canvas" }) });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(r.opened.map((p) => [p.url, p.trellisOnly]), [["http://127.0.0.1:5000/app", true]]);
    assert.deepEqual(r.turns, []);
    const canvas = (await (await fetch(`${r.base}/mission/api/minion/canvas`)).json()) as { main: string };
    assert.equal(canvas.main, "n-1\0p-new1");
  } finally {
    await r.done();
    minionCanvas.clear();
    minionCanvas.setMain("");
  }
});

test("V13G: page chat turn names the attached page and tells the agent to read it and open its collapsed panels", async () => {
  const sent: string[] = [];
  const rule = "A question about what is happening or what to watch means: read this page, and open its collapsed panels, before you use history.";
  const note = attachedPageNote({ pane_id: "x-1", title: "OSIRIS", url: "http://127.0.0.1:3000" });
  assert.ok(note.includes("x-1"));
  assert.ok(note.includes("OSIRIS"));
  assert.ok(note.includes("http://127.0.0.1:3000"));
  assert.ok(note.includes(rule));
  assert.ok(note.length < 300, `expected < 300 chars, got ${note.length}`);
  assert.equal(attachedPageNote(undefined), "");

  const longUrl = `http://127.0.0.1:3000/osiris?layers=${"a".repeat(220)}`;
  const longNote = attachedPageNote({ pane_id: "x-1-osiris", title: "OSIRIS", url: longUrl });
  assert.ok(longNote.length < 300, `expected < 300 chars, got ${longNote.length}`);
  assert.ok(longNote.includes("x-1-osiris"));
  assert.ok(longNote.includes(rule));

  const chat = createMinionChat({
    agent: async () => "a1",
    turns: async () => ({
      turn: async (_agent, prompt) => {
        sent.push(prompt);
        return { stop_reason: "end", text: "ok" };
      },
    }),
    explore: {
      session: () => ({
        panes: async () => [{ pane_id: "x-1-osiris", kind: "browserext_tab", app: "OSIRIS", url: "http://127.0.0.1:3000", via_addon: true }],
      }) as never,
      incoming: (text) => (text.includes("incidents") ? { active_tab: { tab_id: 1, title: "OSIRIS", url: "http://127.0.0.1:3000" } } : undefined),
    },
  });
  await chat.ready;
  await chat.ask("what are the incidents?");
  await chat.ask("hello");
  assert.equal(sent.length, 2);
  assert.ok(sent[0]!.includes("x-1-osiris"));
  assert.ok(sent[0]!.includes("OSIRIS"));
  assert.ok(sent[0]!.includes("http://127.0.0.1:3000"));
  assert.ok(sent[0]!.includes(rule));
  assert.ok(!sent[1]!.includes(rule));
});
