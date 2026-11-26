// Entry test (T212): terminal.run reaches the terminal handler through startServices -> startFleet (minion branch);
// the node's core term.run gets the message's approved_by and terminal.out goes back via fleet.send.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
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
import { wireUiMinion } from "./wire_ui_minion.ts";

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
