// T164: overlord trust wiring on the real startMissions overlord (fake core), plus the SOP resolver over a fake skills dir.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { createMissionHandler } from "../../mission/src/web/routes.ts";
import type { FleetDelivery } from "./fleet.ts";
import { startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { wireTrustOverlord } from "./wire_trust_overlord.ts";
import { wireTrustMinion } from "./wire_trust_minion.ts";

type Ev = { seq: number; event_id: string; kind: string; ts: string; payload: Record<string, unknown>; node_id?: string; imported?: number; import_seq?: number };

class FakeCore implements MissionsCorePort {
  sent: Array<Record<string, unknown>> = [];
  ledger: Ev[] = [];
  imported: Ev[] = [];
  nodes: Array<Record<string, unknown>> = [{ node_id: "n1", state: "active", scopes: ["view", "work"] }];
  helloNode: string | undefined;
  async hello() {
    return { role: "overlord", ...(this.helloNode ? { node_id: this.helloNode } : {}) };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    if (method === "fleet.send") {
      this.sent.push(params as Record<string, unknown>);
      return { msg_id: `m${this.sent.length}` } as T;
    }
    if (method === "fleet.status") return { nodes: this.nodes } as T;
    if (method === "ledger.append") return (await this.ledgerAppend((params as { events: Array<{ kind: string; payload?: unknown }> }).events)) as T;
    if (method === "ledger.query") return { events: this.ledger, has_more: false } as T;
    if (method === "ledger.read") return { events: [] } as T;
    if (method === "ledger.verify") return { ok: true, head_seq: this.ledger.length } as T;
    if (method === "ledger.head") return { seq: this.ledger.length, hash: "h" } as T;
    throw new Error(`unexpected ${method}`);
  }
  subscribe(_k: string[], _cb: (d: FleetDelivery) => void) {
    return () => {};
  }
  async ledgerAppend(events: Array<{ kind: string; payload?: unknown }>) {
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      this.ledger.push({ seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> });
      return { event_id: `ev-${seq}`, seq, hash: "h" };
    });
  }
  async ledgerRead(from: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from).slice(0, limit);
  }
  async ledgerReadImported(from: number, limit: number) {
    return this.imported.filter((e) => (e.import_seq ?? 0) >= from).slice(0, limit);
  }
  async reply() {}
}

async function serve(h: MissionsHandle) {
  const router = createMissionHandler({ service: h.web! });
  const server = http.createServer((req, res) => {
    void h.http!(req, res).then(async (done) => {
      if (done) return;
      if (!(await router.handle(req, res))) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = async (p: string, init?: RequestInit) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { ...init, headers: { "Trellis-Login": "owner", "Content-Type": "application/json" } });
    return { status: r.status, body: (await r.json()) as any };
  };
  return { server, get };
}

test("overlord trust wiring: mode set pushes mission.mode, audit answers, a recommendation reaches the chat", async () => {
  const core = new FakeCore();
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const { server, get } = await serve(h);
  try {
    await core.ledgerAppend([
      {
        kind: "mission_created",
        payload: { mission_id: "m1", text: "watch the console", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" },
      },
      { kind: "mission_planned", payload: { mission_id: "m1", revision: 1, planned_by: "overlord", steps: [{ step_no: 1, assignee: "minion:n1", instruction: "look" }] } },
    ]);
    await h.poll();

    const set = await get("/mission/api/m1/mode", { method: "POST", body: JSON.stringify({ mode: "advisor" }) });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.equal(set.body.to, "advisor");
    assert.ok(core.ledger.some((e) => e.kind === "mission_mode_set" && e.payload.mission_id === "m1"));
    const push = core.sent.filter((m) => m.kind === "mission.mode");
    assert.deepEqual(push.map((m) => m.to), ["n1"]); // only the mission's minion
    assert.equal((push[0]!.payload as { mode: string }).mode, "advisor");

    const view = await get("/mission/api/m1/mode");
    assert.equal(view.status, 200);
    assert.equal(view.body.mode, "advisor");

    const audit = await get("/mission/api/m1/audit");
    assert.equal(audit.status, 200, JSON.stringify(audit.body));
    assert.equal(audit.body.verified.ok, true);
    assert.ok(audit.body.rows.some((r: { kind: string }) => r.kind === "mission_mode_set"));

    // A replicated recommendation (pane controller on the minion) shows up as a chat message.
    core.imported.push({
      seq: 1, event_id: "r1", kind: "mission_recommendation", ts: new Date().toISOString(), node_id: "n1", imported: 1, import_seq: 1,
      payload: { rec_id: "rec1", mission_id: "m1", task_id: "t1", minion: "n1", text: "Click Acknowledge on the console", source: "pane" },
    });
    await h.poll();
    const chat = await get("/mission/api/m1/chat");
    const msgs = Array.isArray(chat.body) ? chat.body : chat.body.messages;
    assert.ok(msgs.some((m: { text: string }) => m.text.includes("Click Acknowledge on the console")), JSON.stringify(chat.body));
  } finally {
    server.close();
    await h.close();
  }
});

test("mode set skips a minion without the work scope instead of failing the whole mission", async () => {
  const core = new FakeCore();
  core.nodes.push({ node_id: "n2", state: "active", scopes: ["view"] });
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const { server, get } = await serve(h);
  try {
    await core.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "m1", text: "t", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
      { kind: "mission_planned", payload: { mission_id: "m1", revision: 1, planned_by: "overlord", steps: [{ step_no: 1, assignee: "minion:n1", instruction: "a" }, { step_no: 2, assignee: "minion:n2", instruction: "b" }] } },
    ]);
    await h.poll();
    const set = await get("/mission/api/m1/mode", { method: "POST", body: JSON.stringify({ mode: "operator" }) });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    assert.deepEqual(core.sent.filter((m) => m.kind === "mission.mode").map((m) => m.to), ["n1"]);
    assert.equal((await get("/mission/api/m1/mode")).body.mode, "operator"); // stored for everyone
  } finally {
    server.close();
    await h.close();
  }
});

test("SOP list over a fake skills dir: valid, invalid with reason, non-SOP skipped; dispose clears the service", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t164-"));
  const mk = (name: string, fm: string) => {
    fs.mkdirSync(path.join(dir, name), { recursive: true });
    fs.writeFileSync(path.join(dir, name, "SKILL.md"), `---\nname: ${name}\ndescription: d ${name}\nversion: 3\n${fm}---\nbody\n`);
  };
  mk("refresh-sop", 'sop_allow:\n  - kinds: [click]\n    labels: ["Refresh"]\n');
  mk("broken-sop", "sop_allow:\n  - labels: [x]\n");
  mk("plain", "");
  const router: { trust?: any } = {};
  const sent: Array<Record<string, unknown>> = [];
  const port = {
    async call(m: string, p: unknown) {
      if (m === "fleet.send") sent.push(p as Record<string, unknown>);
      return {};
    },
    subscribe: () => () => {},
  };
  const missions = { store: { get: () => null, tasks: () => [], minionModes: () => [] }, record: async () => ({}) };
  const w = wireTrustOverlord({
    port: port as never, append: async () => ({}), router, missions, tasks: {}, chat: {},
    config: { default_mode: "operator", default_sops: [] }, onError: () => {}, skillsDirs: [dir],
  });
  try {
    const sops = await router.trust.mode.listSops();
    const by = Object.fromEntries(sops.map((s: { name: string }) => [s.name, s]));
    assert.equal(by["plain"], undefined);
    assert.equal(by["refresh-sop"].valid, true);
    assert.equal(by["refresh-sop"].entries, 1);
    assert.equal(by["broken-sop"].valid, false);
    assert.ok(by["broken-sop"].reason);
  } finally {
    await w();
  }
  assert.equal(router.trust, undefined);
});

test("memory skill items are SOP sources and the mode counts follow the ledger", async () => {
  const router: { trust?: any } = {};
  const ledger = [
    { seq: 1, kind: "mission_recommendation", payload: { mission_id: "m1", rec_id: "r1" } },
    { seq: 2, kind: "approval_requested", payload: { mission_id: "m1", request_id: "a1" } },
    { seq: 3, kind: "pane_action", ts: new Date().toISOString(), payload: { mission_id: "m1", mode: "supervisor", mode_rule: "sop_allow" } },
  ];
  let first = true;
  const port = {
    async call() {
      return {};
    },
    subscribe: () => () => {},
    async ledgerRead(from: number) {
      if (first && from === 1) return (first = false, []); // start cursor at the current end (empty), then serve events
      return ledger.filter((e) => e.seq >= from);
    },
  };
  const memory = { since: () => [{ kind: "skill", skill: { name: "mem-sop", files: [{ path: "SKILL.md", content: "---\nname: mem-sop\ndescription: d\nversion: 1\nsop_allow:\n  - kinds: [click]\n    labels: [\"Go\"]\n---\nb\n" }] } }] };
  const missions = { store: { get: () => null, tasks: () => [], minionModes: () => [] }, record: async () => ({}) };
  const w = wireTrustOverlord({
    port: port as never, append: async () => ({}), router, missions, tasks: {}, chat: {},
    config: { default_mode: "operator", default_sops: [] }, onError: () => {}, memory: memory as never, pollMs: 20,
  });
  try {
    assert.equal((await router.trust.mode.listSops())[0].name, "mem-sop");
    for (let i = 0; i < 50 && router.trust.mode.counts("m1").pending_confirmations === 0; i++) await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(router.trust.mode.counts("m1"), { sop_acts_5m: 1, pending_confirmations: 1, open_recommendations: 1 });
  } finally {
    await w();
  }
});

test("SOP skills under an overlord agent's <home>/skills are found through agent.created events", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "t164-home-"));
  fs.mkdirSync(path.join(home, "skills", "agent-sop"), { recursive: true });
  fs.writeFileSync(path.join(home, "skills", "agent-sop", "SKILL.md"), `---\nname: agent-sop\ndescription: d\nversion: 1\nsop_allow:\n  - kinds: [click]\n    labels: ["Refresh"]\n---\nbody\n`);
  const router: { trust?: any } = {};
  const port = {
    async call(m: string) {
      if (m === "ledger.read") return { events: [{ seq: 1, kind: "agent.created", agent_id: "a1", payload: JSON.stringify({ home }) }] };
      return {};
    },
    subscribe: () => () => {},
  };
  const missions = { store: { get: () => null, tasks: () => [], minionModes: () => [] }, record: async () => ({}) };
  const w = wireTrustOverlord({ port: port as never, append: async () => ({}), router, missions, tasks: {}, chat: {}, config: { default_mode: "operator", default_sops: [] }, onError: () => {} });
  try {
    const sops = await router.trust.mode.listSops();
    assert.deepEqual(sops.map((s: { name: string }) => s.name), ["agent-sop"]);
  } finally {
    await w();
  }
});

test("replicated minion approvals (request_id only) join the order card through the pane_action", async () => {
  const core = new FakeCore();
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const { server, get } = await serve(h);
  try {
    await core.ledgerAppend([
      {
        kind: "mission_created",
        payload: { mission_id: "m1", text: "two consoles", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" },
      },
    ]);
    await h.poll();
    const ts = new Date().toISOString();
    let n = 0;
    for (const node of ["n1", "n2"]) {
      // The minion broker's approval_requested carries no mission or task (core audit.Approval); the waiting
      // pane_action after it names the mission and the approval_request_id.
      n += 1;
      core.imported.push({ seq: 10, event_id: `a-${node}`, kind: "approval_requested", ts, node_id: node, imported: 1, import_seq: n, payload: { request_id: `req-${node}`, digest: "d", risk: "routine", reason: "", expires_at: ts } });
      n += 1;
      core.imported.push({
        seq: 11, event_id: `p-${node}`, kind: "pane_action", ts, node_id: node, imported: 1, import_seq: n,
        payload: { mission_id: "m1", task_id: `t-${node}`, pane_id: "p", kind: "key", result: "waiting", mode: "operator", mode_rule: "operator_confirm", approval_request_id: `req-${node}` },
      });
    }
    await h.poll();
    const chat = await get("/mission/api/m1/chat");
    const msgs = (Array.isArray(chat.body) ? chat.body : chat.body.messages) as Array<{ msg_id: string; rows?: Array<{ request_id: string; node: string }> }>;
    const cards = msgs.filter((m) => m.msg_id.startsWith("order:"));
    assert.equal(cards.length, 1, JSON.stringify(chat.body));
    assert.deepEqual(cards[0]!.rows!.map((r) => [r.request_id, r.node]).sort(), [["req-n1", "n1"], ["req-n2", "n2"]]);
  } finally {
    server.close();
    await h.close();
  }
});

test("a mode set for a step on the main machine goes to this node's own pane gate (live check 27 Nov: fleet.status carries no node_id, the core hello does)", async () => {
  const core = new FakeCore();
  core.helloNode = "n-main"; // fleet.status answers { nodes } only
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const { server, get } = await serve(h);
  let gate: ((a: Record<string, unknown>) => { decision: string }) | null = null;
  const off = wireTrustMinion({ port: core as never, paneController: { setModeGate: (g: never) => void (gate = g) }, onError: (e) => assert.fail(String(e)), local: true });
  try {
    await core.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "m7", text: "t", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
      { kind: "mission_planned", payload: { mission_id: "m7", revision: 1, planned_by: "overlord", steps: [{ step_no: 1, assignee: "minion:n-main", instruction: "click" }] } },
    ]);
    await h.poll();
    const set = await get("/mission/api/m7/mode", { method: "POST", body: JSON.stringify({ mode: "operator" }) });
    assert.equal(set.status, 200, JSON.stringify(set.body));
    const act = { kind: "click", label: "Agents", origin: "http://app.test", irreversible: false, irreversible_class: "none", state_changing: true, mission_id: "m7" };
    assert.deepEqual([gate!(act).decision, gate!(act).mode], ["allow", "operator"], "Operator mode reached the main machine's gate (R73: it records the mode, it never asks per act)");
    assert.ok(!core.sent.some((m) => m.kind === "mission.mode"), "no fleet message to itself");
  } finally {
    await off();
    server.close();
    await h.close();
  }
});

// v1.2.0 M5a: the start finds the end of the ledger in one call (or pages once, never feeding the correlator): no replay of old events at 500 a poll.
function bigLedgerPort(total: number, withHead: boolean) {
  const reads: number[] = [];
  const events: Ev[] = Array.from({ length: total }, (_, i) => ({ seq: i + 1, event_id: `e${i + 1}`, kind: "mission_recommendation", ts: "", payload: { mission_id: "old", rec_id: `r${i + 1}` } }));
  const port = {
    async call(m: string) {
      if (withHead && m === "ledger.head") return { seq: events.length, hash: "h" };
      return {};
    },
    subscribe: () => () => {},
    async ledgerRead(from: number, limit: number) {
      reads.push(from);
      return events.filter((e) => e.seq >= from).slice(0, Math.min(limit, 500)); // core caps one read at 500
    },
  };
  return { port, events, reads };
}

for (const withHead of [true, false]) {
  test(`trust starts at the head of a 60,000-event ledger (${withHead ? "one ledger.head call" : "paged once"}): no old event is fed, the first new one is`, async () => {
    const { port, events, reads } = bigLedgerPort(60_000, withHead);
    const router: { trust?: any } = {};
    const w = wireTrustOverlord({
      port: port as never, append: async () => ({}), router, missions: { store: { get: () => null, tasks: () => [], minionModes: () => [] }, record: async () => ({}) },
      tasks: {}, chat: {}, config: { default_mode: "operator", default_sops: [] }, onError: () => {}, pollMs: 10,
    });
    try {
      for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(router.trust.mode.counts("old").open_recommendations, 0, "no old event reached the trust service");
      assert.ok(reads.includes(60_001), "the poll reads from just after the head");
      events.push({ seq: 60_001, event_id: "new", kind: "mission_recommendation", ts: "", payload: { mission_id: "new", rec_id: "r-new" } });
      for (let i = 0; i < 50 && router.trust.mode.counts("new").open_recommendations === 0; i++) await new Promise((r) => setTimeout(r, 20));
      assert.equal(router.trust.mode.counts("new").open_recommendations, 1, "the first new event reaches the trust service");
      assert.equal(router.trust.mode.counts("old").open_recommendations, 0);
      // the head costs one call with ledger.head, else at most one pass of 500-event pages (120), never the old range again
      const oldReads = reads.filter((f) => f <= 60_000).length;
      assert.equal(oldReads, withHead ? 0 : 120, `old-range reads: ${oldReads}`);
    } finally {
      await w();
    }
  });
}
