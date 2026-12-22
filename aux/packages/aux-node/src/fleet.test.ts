// T106: aux-node sprint-9 wiring (startFleet) on overlord and minion roles with a fake core; config table.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";

import { generateUuidV7, type CoreClient } from "@trellis/aux-sdk";

import { AgentManager } from "./agents.ts";
import { assignPayload } from "../../fleet/src/dispatch/index.ts";
import { loadFleetConfig, nodeDefaultAgent, nodePaneAgent, startFleet, type FleetCorePort, type FleetDelivery, type FleetHandle } from "./fleet.ts";
import { createAuxTurns, minionAgentsPort, overlordRunTurn, type AuxRpc } from "./wire_turns.ts";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "t106-"));
}

class FakeCore implements FleetCorePort {
  sent: Array<{ kind: string; to?: string; payload: Record<string, unknown> }> = [];
  replies: Array<{ corrId: string; payload: unknown }> = [];
  appended = 0;
  events: Array<{ kind: string; payload?: unknown }> = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  readonly role: string;
  readonly status: unknown;
  constructor(role: string, status: unknown = {}) {
    this.role = role;
    this.status = status;
  }
  async hello() {
    return { role: this.role };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.status") return this.status as T;
    if (method === "fleet.send") {
      this.sent.push(params as never);
      return { msg_id: `msg-${this.sent.length}` } as T;
    }
    throw new Error(`unexpected ${method}`);
  }
  subscribe(kinds: string[], cb: (d: FleetDelivery) => void) {
    const s = { kinds, cb };
    this.subs.push(s);
    return () => {
      this.subs = this.subs.filter((x) => x !== s);
    };
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    this.events.push(...events);
    return events.map(() => {
      this.appended++;
      return { event_id: `ev-${this.appended}`, seq: this.appended, hash: "h" };
    });
  }
  async reply(corrId: string, payload: unknown) {
    this.replies.push({ corrId, payload });
  }
  deliver(kind: string, from: string, payload: unknown, corr_id?: string) {
    for (const s of this.subs) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, sender: from, corr_id, payload } });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test("config table: [mission] enabled", () => {
  const dir = tmp();
  const cases: Array<[string | null, string, boolean]> = [
    [null, "overlord", true],
    [null, "minion", false],
    ["[mission]\nenabled = false\n", "overlord", false],
    ["[mission]\nenabled = true\n", "minion", true],
    ["[other]\nx = 1\n", "overlord", true],
  ];
  for (const [toml, role, want] of cases) {
    const file = path.join(dir, "aux.toml");
    if (toml === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, toml);
    assert.equal(loadFleetConfig(dir, role).mission.enabled, want, `${toml} ${role}`);
  }
  assert.equal(loadFleetConfig(undefined, "overlord").mission.enabled, true);
});

test("overlord: queue, dispatch and mission services start; a task reaches its minion and the claim lands", async () => {
  const core = new FakeCore("overlord", {
    nodes: [{ node_id: "m1", state: "active" }],
    health: [{ node_id: "m1", state: "healthy" }],
  });
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: tmp(), tickMs: 60_000 })) as FleetHandle;
  try {
    assert.equal(h.role, "overlord");
    for (const m of ["fleet.tasks.create", "fleet.tasks.get", "fleet.tasks.list", "mission.create", "mission.plan", "mission.plan_edit", "mission.start"]) {
      assert.equal(typeof h.handlers[m], "function", m);
    }
    const created = (await h.handlers["fleet.tasks.create"]!({
      idempotency_key: "k1",
      title: "look",
      body: "look at the app",
      assignee: "minion:m1",
      app: { origin: "http://app.test:4173" },
    })) as { task: { task_id: string; state: string } };
    await h.tick();
    const assign = core.sent.find((s) => s.kind === "task.assign");
    assert.ok(assign, "task.assign sent");
    assert.equal(assign.to, "m1");
    assert.equal(assign.payload.task_id, created.task.task_id);

    core.deliver("task.claim", "m1", { task_id: created.task.task_id, run_id: assign.payload.run_id, lease_expires: new Date(Date.now() + 60_000).toISOString() });
    await settle();
    const got = (await h.handlers["fleet.tasks.get"]!({ task_id: created.task.task_id })) as { task: { state: string } };
    assert.equal(got.task.state, "claimed");

    const m = (await h.handlers["mission.create"]!({ text: "watch the harbour", fields: { objective: "count ships" } })) as {
      mission: { mission_id: string; state: string };
    };
    assert.equal(m.mission.state, "draft");
    const ctx = (await h.handlers["mission.plan"]!({ mission_id: m.mission.mission_id })) as { minions: Array<{ node_id: string }> };
    assert.deepEqual(ctx.minions.map((x) => x.node_id), ["m1"]);
  } finally {
    await h.close();
  }
});

test("overlord with panes + agents runs a step assigned to the main machine itself (card t_9ecd4077)", async () => {
  const core = new FakeCore("overlord", { node_id: "ryzen", nodes: [], health: [] });
  const turns: string[] = [];
  const agents = {
    listAgents: async () => [{ agent: "overlord" }, { agent: "worker" }],
    runTurn: async (req: { agent: string }) => {
      turns.push(req.agent);
      return { stop_reason: "end", text: "clicked" };
    },
    cancelTurn: async () => {},
  };
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, agents, paneController: {} })) as FleetHandle;
  try {
    const created = (await h.handlers["fleet.tasks.create"]!({ idempotency_key: "s1", title: "look", body: "click the button", assignee: "minion:ryzen", app: { origin: "http://app.test:4173" } })) as { task: { task_id: string } };
    await h.tick();
    await settle();
    for (let i = 0; i < 20; i++) {
      const got = (await h.handlers["fleet.tasks.get"]!({ task_id: created.task.task_id })) as { task: { state: string } };
      if (got.task.state === "review") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const got = (await h.handlers["fleet.tasks.get"]!({ task_id: created.task.task_id })) as { task: { state: string } };
    assert.equal(got.task.state, "review", JSON.stringify(core.sent));
    assert.deepEqual(turns, ["overlord"], "the overlord agent is the core account; a worker.toml profile has none");
    assert.ok(!core.sent.some((s) => s.kind === "task.assign"), "no fleet.send for the main machine");
  } finally {
    await h.close();
  }
});

test("overlord installs the trust-mode gate on its pane controller; the mode of a step assigned to the main machine reaches it (R73: Operator never asks per act; it was confirm before)", async () => {
  const core = new FakeCore("overlord", { node_id: "ryzen", nodes: [], health: [] });
  const agents = {
    listAgents: async () => [{ agent: "overlord" }],
    runTurn: async () => ({ stop_reason: "end", text: "clicked" }),
    cancelTurn: async () => {},
  };
  let gate: ((a: Record<string, unknown>) => { decision: string }) | null = null;
  const paneController = { setModeGate: (g: never) => void (gate = g) };
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, agents, paneController } as never)) as FleetHandle;
  try {
    assert.ok(gate, "the overlord's pane controller got a mode gate");
    const act = { kind: "click", label: "Agents", origin: "http://app.test", irreversible: false, irreversible_class: "none", state_changing: true, mission_id: "m9" };
    assert.equal((gate!(act) as { mode?: string }).mode, undefined, "no mode known yet: today's behaviour");
    await h.handlers["fleet.tasks.create"]!({ idempotency_key: "s9", title: "click", body: JSON.stringify({ mission_id: "m9", mode: "operator", sop_allow: [] }), mission_id: "m9", assignee: "minion:ryzen", app: { origin: "http://app.test" } });
    await h.tick();
    await settle();
    const d = gate!(act) as { decision: string; mode?: string };
    assert.deepEqual([d.decision, d.mode], ["allow", "operator"], "Operator mode of the step reached the main machine, which carries it out without asking (R73)");
  } finally {
    await h.close();
  }
  assert.equal(gate, null, "closing the fleet removes the gate");
});

test("overlord with [mission] enabled = false serves fleet.tasks.* only", async () => {
  const cfg = tmp();
  fs.writeFileSync(path.join(cfg, "aux.toml"), "[mission]\nenabled = false\n");
  const h = (await startFleet({ core: null, fleetCore: new FakeCore("overlord"), configDir: cfg })) as FleetHandle;
  try {
    assert.equal(typeof h.handlers["fleet.tasks.create"], "function");
    assert.equal(h.handlers["mission.create"], undefined);
    assert.equal(h.missions, undefined);
  } finally {
    await h.close();
  }
});

test("minion: task intake and log.tail handler start", async () => {
  const core = new FakeCore("minion");
  const h = (await startFleet({ core: null, fleetCore: core })) as FleetHandle;
  try {
    assert.equal(h.role, "minion");
    assert.ok(h.runner);
    assert.deepEqual(h.handlers, {});
    const kinds = core.subs.flatMap((s) => s.kinds).sort();
    // T163: wireTrustMinion adds mission.mode and a second task.assign subscription (mode seed from the task body); T183 adds update.offer.
    assert.deepEqual(kinds, ["log.tail", "memory.items", "mission.mode", "task.assign", "task.assign", "task.cancel", "task.steer", "terminal.run", "update.offer"]);

    core.deliver("log.tail", "overlord", { since: "10m" }, "corr-1");
    await settle();
    assert.equal(core.replies.length, 1);
    assert.equal(core.replies[0]!.corrId, "corr-1");

    // No agent runner wired: the task is refused with a typed block, never silently dropped.
    const payload = assignPayload(
      { task_id: "t1", title: "x", body: "do it", assignee: "minion:me", state: "ready", priority: 0, model: null, skills: [], mission_id: null, app: null, failures: 0, block_reason: null, created_seq: 1 },
      "r1",
      "q1",
      "worker",
    );
    core.deliver("task.assign", "overlord", payload);
    await settle();
    assert.ok(core.sent.some((s) => s.kind === "task.blocked" && s.payload.task_id === "t1"), JSON.stringify(core.sent));
  } finally {
    await h.close();
  }
});

test("minion: a named-minion assign (no agent) runs on the default agent; task_claimed with mission_id is on the minion ledger first", async () => {
  const core = new FakeCore("minion");
  const turns: string[] = [];
  const agents = {
    listAgents: async () => [{ agent: "worker" }],
    runTurn: async (req: { agent: string }) => {
      turns.push(req.agent);
      return { stop_reason: "end", text: "ok" };
    },
    cancelTurn: async () => {},
  };
  const h = (await startFleet({ core: null, fleetCore: core, agents })) as FleetHandle;
  try {
    const payload = assignPayload(
      { task_id: "t2", title: "x", body: "do it", assignee: "minion:me", state: "ready", priority: 0, model: null, skills: [], mission_id: "m-1", app: null, failures: 0, block_reason: null, created_seq: 1 },
      "r2",
      "q2",
    );
    assert.equal(payload.agent, undefined);
    core.deliver("task.assign", "overlord", payload);
    await settle();
    const claim = core.sent.find((s) => s.kind === "task.claim");
    assert.ok(claim, JSON.stringify(core.sent));
    assert.equal(claim.payload.task_id, "t2");
    const ledgerClaim = core.events.find((e) => e.kind === "task_claimed") as { payload: Record<string, unknown> } | undefined;
    assert.ok(ledgerClaim, JSON.stringify(core.events));
    assert.equal(ledgerClaim.payload.mission_id, "m-1");
    assert.equal(ledgerClaim.payload.run_id, "r2");
    assert.deepEqual(turns, ["worker"]);
    await h.runner!.idle();
    const ledgerKinds = core.events.map((e) => e.kind);
    assert.ok(ledgerKinds.includes("task_result"), JSON.stringify(ledgerKinds));
    assert.ok(!core.sent.some((s) => s.kind === "task.blocked"), JSON.stringify(core.sent));
  } finally {
    await h.close();
  }
});

test("config: [fleet] agent names the minion default agent", () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "aux.toml"), '[fleet]\nagent = "ops"\n');
  assert.equal(loadFleetConfig(dir, "minion").agent, "ops");
  assert.equal(loadFleetConfig(undefined, "minion").agent, undefined);
});

// R150: the agent a node's own hidden pane (a shared skill's test run) is opened for: one that exists on THIS node.
test("R150: nodePaneAgent: a minion's configured or first agent; 'overlord' only where that agent exists", async () => {
  const list = (...names: string[]) => async () => names.map((agent) => ({ agent }));
  assert.equal(await nodePaneAgent({ listAgents: list("coder") }), "coder", "a minion with one agent 'coder'");
  assert.equal(await nodePaneAgent({ listAgents: list("coder", "ops"), configAgent: "ops" }), "ops", "[fleet] agent wins on a minion");
  assert.equal(await nodePaneAgent({ listAgents: list("coder", "overlord") }), "overlord", "the overlord node has the agent 'overlord'");
  assert.equal(await nodePaneAgent({ listAgents: list("coder", "overlord"), configAgent: "ops" }), "overlord");
  assert.equal(await nodePaneAgent({ listAgents: list() }), undefined, "no agent: nothing to give");
  const errors: unknown[] = [];
  assert.equal(await nodePaneAgent({ listAgents: async () => { throw new Error("down"); }, onError: (e) => errors.push(e) }), undefined);
  assert.equal(errors.length, 1);
  assert.equal(await nodePaneAgent({ listAgents: async () => { throw new Error("down"); }, configAgent: "ops" }), "ops", "a configured agent is used unverified only when the list is not available");
});

// R150 review F2 (Chief Engineer RV-150a/b, card t_5778eaf0), with the fixed expectations
test("R150 F2: a [fleet] agent that is not an account on this node is not handed to core as a pane agent", async () => {
  const list = (...names: string[]) => async () => names.map((agent) => ({ agent }));
  assert.equal(await nodePaneAgent({ listAgents: list("coder"), configAgent: "ghost" }), "coder");
});

test("R150 F2: Ryzen keeps 'overlord'; minion configured/unconfigured; startMinion's task default unchanged; one agent list per pane open", async () => {
  const list = (...names: string[]) => async () => names.map((agent) => ({ agent }));
  assert.equal(await nodePaneAgent({ listAgents: list("overlord", "coder"), configAgent: "coder" }), "overlord");
  assert.equal(await nodePaneAgent({ listAgents: list("coder", "ops"), configAgent: "ops" }), "ops");
  assert.equal(await nodePaneAgent({ listAgents: list("coder", "ops") }), "coder");
  assert.equal(await nodeDefaultAgent({ listAgents: list("coder", "ops"), configAgent: "ghost" }), "ghost");
  assert.equal(await nodeDefaultAgent({ listAgents: list("coder", "ops") }), "coder");
  let errs = 0;
  assert.equal(await nodeDefaultAgent({ listAgents: async () => { throw new Error("down"); }, onError: () => errs++ }), undefined);
  assert.equal(errs, 1);
  let calls = 0;
  await nodePaneAgent({ listAgents: async () => { calls++; return [{ agent: "coder" }]; } });
  assert.equal(calls, 1, "the agent list is read once per pane open");
});

test("no core: nothing starts", async () => {
  assert.equal(await startFleet({ core: null }), undefined);
});

test("main machine steps go through the mission runner when the overlord has one (app pane, mission turn, stored result)", async () => {
  const core = new FakeCore("overlord", { node_id: "ryzen", nodes: [], health: [] });
  const used: string[] = [];
  const agents = { listAgents: async () => [{ agent: "overlord" }], runTurn: async () => ({ stop_reason: "end", text: "clicked" }), cancelTurn: async () => {} };
  const missionRunner = {
    agents: (inner: unknown) => (used.push("agents"), inner),
    sender: (inner: unknown) => (used.push("sender"), inner),
    storeResult: () => (used.push("storeResult"), async () => "sha256:aa"),
  };
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, agents, paneController: {}, missionRunner: missionRunner as never })) as FleetHandle;
  try {
    assert.deepEqual([...used].sort(), ["agents", "sender", "storeResult"]);
  } finally {
    await h.close();
  }
});

test("R50: a chat watch task is never reclaimed across 3+ checks (real DispatchLoop.tick, fake clock); stop ends it as done", async () => {
  const core = new FakeCore("overlord", { node_id: "ryzen", nodes: [], health: [] });
  let clock = Date.parse("2026-11-29T10:00:00Z");
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: tmp(), tickMs: 3_600_000, now: () => new Date(clock) })) as FleetHandle;
  try {
    const q = h.tasks!;
    const body = JSON.stringify({ chat_work: true, instruction: "Monitor the load", watch: { every_minutes: 5 } });
    const { task } = (await q.create({ idempotency_key: "w1", title: "Monitor the load", body, assignee: "minion:n1", mission_id: "m1" })) as { task: { task_id: string } };
    const id = task.task_id;
    await q.record("task_claimed", { task_id: id, run_id: "r1", mission_id: "m1", claimed_by: "n1", lease_expires: new Date(clock + 90_000).toISOString() });
    // the minion's first look: progress without a lease (the minion has released it)
    await q.record("task_progress", { task_id: id, run_id: "r1", mission_id: "m1", text: "First look done; watching." });
    for (let check = 1; check <= 4; check++) {
      clock += 5 * 60_000; // one watch interval, far past lease + 30 s grace
      await h.tick();
      const t = q.get({ task_id: id }).task;
      assert.equal(t.state, "running", `check ${check}: still running`);
      assert.equal(t.failures, 0);
    }
    // stop: the mission service ends the task as done
    await q.record("task_result", { task_id: id, run_id: "r1", mission_id: "m1", outcome: "done", result_ref: "sha256:" + "a".repeat(64) });
    clock += 10 * 60_000;
    await h.tick();
    assert.equal(q.get({ task_id: id }).task.state, "done");
  } finally {
    await h.close();
  }
});

// D32 (R49/R50): a minion agent's pending approval reaches the overlord's Agent Chat, named by machine; the decision path
// (canvas approvals route -> that node) is keyed by the notice's node, which the overlord sets.
test("D32: a minion forwards its chat approvals to the overlord as terminal.out, and the overlord shows them named by machine", async () => {
  const notice = { request_id: "ap-1", state: "pending", pane_id: "", step: 0, kind: "terminal", label: "terminal", summary: "Run in the terminal: hostname; uptime", wait_ms: 120_000, deadline: Date.now() + 120_000 };
  // minion side: the node's chat approvals announce a terminal approval
  let announce: (n: typeof notice) => void = () => {};
  const mcore = new FakeCore("minion");
  const mh = (await startFleet({ core: null, fleetCore: mcore, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, chatApprovals: { subscribe: (fn: never) => { announce = fn; return () => {}; } } } as never)) as FleetHandle;
  announce(notice);
  await settle();
  const out = mcore.sent.find((m) => m.kind === "terminal.out");
  assert.ok(out, "sent to the overlord (no `to`)");
  assert.equal(out.to, undefined);
  assert.deepEqual((out.payload as { minion_approval: unknown }).minion_approval, notice);
  await mh.close();

  // overlord side: the same payload arrives from node n_eff
  const got: Array<Record<string, unknown>> = [];
  const ocore = new FakeCore("overlord", { nodes: [{ node_id: "n_eff", name: "effibit01 (Windows)", state: "active" }] });
  const oh = (await startFleet({ core: null, fleetCore: ocore, stateDir: tmp(), configDir: tmp(), tickMs: 60_000, chatApprovals: { subscribe: () => () => {}, notice: (n: Record<string, unknown>) => void got.push(n) } } as never)) as FleetHandle;
  ocore.deliver("terminal.out", "n_eff", out.payload);
  await settle();
  assert.equal(got.length, 1);
  assert.equal(got[0]!.node, "n_eff");
  assert.equal(got[0]!.request_id, "ap-1");
  assert.equal(got[0]!.summary, "effibit01 (Windows): Run in the terminal: hostname; uptime");
  await oh.close();
});

// cu43: no look for an agent name may read the message ledger (agent.list counts sessions from seq 1).
/**
 * The production chain: a real AgentManager over a counting core with 1,200 message events, served as agent.list to
 * createAuxTurns; minionAgentsPort(turns) is what startFleet gets as ctx.agents.
 */
async function cu43Chain(t: TestContext, profiles: string[]) {
  const configDir = tmp();
  fs.mkdirSync(path.join(configDir, "agents"));
  for (const name of profiles) {
    fs.writeFileSync(path.join(configDir, "agents", `${name}.toml`), 'schema_version = 1\npersona = "Helper"\nrole = "coder"\nmodel = "claude-sonnet-4-6"\n');
  }
  const events = Array.from({ length: 1200 }, (_, i) => ({
    seq: i + 1,
    event_id: `m-${i + 1}`,
    kind: i % 2 ? "assistant_msg" : "user_msg",
    agent_id: "overlord",
    session_id: `s-${i % 7}`,
    ts: "2026-12-01T00:00:00Z",
    payload: {},
  }));
  type Filter = { kinds?: string[]; agent_id?: string };
  const reads: Filter[] = [];
  const client = {
    invoke: async () => ({ launches: [] }),
    ledgerRead: async (p: { from_seq?: number; limit?: number; filter?: Filter }) => {
      reads.push(p.filter ?? {});
      const hit = events.filter(
        (e) => e.seq >= (p.from_seq ?? 1) && (!p.filter?.kinds || p.filter.kinds.includes(e.kind)) && (!p.filter?.agent_id || p.filter.agent_id === e.agent_id),
      );
      return { events: hit.slice(0, p.limit ?? hit.length) };
    },
  };
  const manager = new AgentManager({ core: client as unknown as CoreClient, configDir, idleCheckMs: 0 });
  t.after(() => manager.closeAll());
  const turnAgents: string[] = [];
  let notify: (params: unknown) => void = () => {};
  const rpc: AuxRpc = {
    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      if (method === "events.subscribe") return { ok: true } as T;
      if (method === "agent.list") return { agents: await manager.listAgents() } as T;
      if (method === "chat.send") {
        const p = params as { agent: string; session_id?: string };
        turnAgents.push(p.agent);
        const ids = { agent: p.agent, session_id: p.session_id ?? `s-${turnAgents.length}`, turn_id: `turn-${turnAgents.length}` };
        setImmediate(() => {
          notify({ ...ids, type: "message_end", data: { content: [{ type: "text", text: "clicked" }] } });
          notify({ ...ids, type: "turn_end", data: { stop_reason: "end" } });
        });
        return ids as T;
      }
      throw new Error(`unexpected RPC method: ${method}`);
    },
    onNotification(method, cb) {
      if (method === "event") notify = cb;
    },
  };
  const turns = await createAuxTurns(rpc);
  const messageReads = (): number => {
    const n = reads.filter((f) => f.kinds?.some((k) => k === "user_msg" || k === "assistant_msg" || k === "bg_job_run")).length;
    t.diagnostic(`${n} ledger.read calls for message kinds`);
    return n;
  };
  return { configDir, turns, turnAgents, reads, messageReads };
}

async function cu43Overlord(t: TestContext) {
  const chain = await cu43Chain(t, ["overlord", "background"]);
  const core = new FakeCore("overlord", { node_id: "ryzen", nodes: [], health: [] });
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir: chain.configDir, tickMs: 60_000, agents: minionAgentsPort(chain.turns), paneController: {} })) as FleetHandle;
  t.after(() => h.close());
  await settle();
  chain.reads.length = 0;
  const create = async (assignee: string): Promise<string> =>
    ((await h.handlers["fleet.tasks.create"]!({ idempotency_key: "cu43", title: "look", body: "click the button", assignee, app: { origin: "http://app.test:4173" } })) as { task: { task_id: string } }).task.task_id;
  const state = async (task_id: string): Promise<string> => ((await h.handlers["fleet.tasks.get"]!({ task_id })) as { task: { state: string } }).task.state;
  return { ...chain, h, core, create, state };
}

test("cu43: an idle overlord's ticks read no message events from the ledger", async (t) => {
  const { h, messageReads } = await cu43Overlord(t);
  for (let i = 0; i < 3; i++) await h.tick();
  await settle();
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: selfAgent - a step assigned to the main machine runs on the overlord agent without reading message events", async (t) => {
  const { h, turnAgents, messageReads, create, state } = await cu43Overlord(t);
  const task_id = await create("minion:ryzen");
  await h.tick();
  for (let i = 0; i < 200 && (await state(task_id)) !== "review"; i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(await state(task_id), "review");
  assert.deepEqual(turnAgents, ["overlord"]);
  await settle(); // reads started after the step finished count too
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: a ready task that waits for an offline minion causes no message reads on the ticks", async (t) => {
  const { h, messageReads, create, state } = await cu43Overlord(t);
  const task_id = await create("minion:gone");
  for (let i = 0; i < 3; i++) await h.tick();
  await settle();
  assert.equal(await state(task_id), "ready");
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: nodeDefaultAgent - a minion's task.assign with no agent runs on the default agent without reading message events", async (t) => {
  const { configDir, turns, turnAgents, reads, messageReads } = await cu43Chain(t, ["coder", "background"]);
  const core = new FakeCore("minion");
  const h = (await startFleet({ core: null, fleetCore: core, stateDir: tmp(), configDir, agents: minionAgentsPort(turns) })) as FleetHandle;
  t.after(() => h.close());
  await settle();
  reads.length = 0;
  const task = { task_id: generateUuidV7(), title: "look", body: "click the button", skills: [], caps: null, model: null, mission_id: null, app: null };
  core.deliver("task.assign", "overlord", assignPayload(task as never, generateUuidV7(), generateUuidV7()));
  const done = () => core.sent.some((s) => s.kind === "task.result");
  for (let i = 0; i < 200 && !done(); i++) await new Promise((r) => setTimeout(r, 10));
  assert.ok(done(), JSON.stringify(core.sent));
  assert.deepEqual(turnAgents, ["coder"]);
  await settle();
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: nodePaneAgent - the pane agent is found without reading message events", async (t) => {
  const { turns, messageReads } = await cu43Chain(t, ["overlord", "background"]);
  // wire_services.ts:616 passes the strings straight through (an older bug on main, not fixed by cu43)
  assert.equal(await nodePaneAgent({ listAgents: async () => (await turns.listAgents()).map((agent) => ({ agent })) }), "overlord");
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: overlordRunTurn - the first and second turn run on the overlord agent without reading message events", async (t) => {
  const { turns, turnAgents, messageReads } = await cu43Chain(t, ["overlord", "background"]);
  const run = overlordRunTurn(turns);
  for (let i = 0; i < 2; i++) {
    const out = await run({ mission_id: "m1", prompt: "plan" } as never);
    assert.equal(out.text, "clicked");
  }
  assert.deepEqual(turnAgents, ["overlord", "overlord"]);
  const count = messageReads();
  assert.equal(count, 0, `${count} ledger.read calls`);
});

test("cu43: a process with no AgentManager profiles still gets the agent names from agent.list", async () => {
  const turns = await createAuxTurns({
    call: async <T>(method: string) => (method === "agent.list" ? { agents: [{ agent: "remote-a" }] } : {}) as T,
    onNotification() {},
  });
  assert.deepEqual(await turns.listAgents(), ["remote-a"]);
});
