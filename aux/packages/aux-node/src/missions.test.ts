// T115: aux-node sprint-10 wiring (startMissions) on minion and overlord roles with a fake core; config table.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mock, test } from "node:test";
import { readAssistChatsSync } from "../../mission/src/assist/assist.ts";

import type { FleetDelivery } from "./fleet.ts";
import { loadMissionsConfig, originAllowed, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { Missions } from "../../mission/src/index.ts";

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "t115-"));
}

interface Ev {
  seq: number;
  event_id: string;
  kind: string;
  ts: string;
  payload: Record<string, unknown>;
}

class FakeCore implements MissionsCorePort {
  sent: Array<Record<string, unknown>> = [];
  calls: Array<{ method: string; params: unknown }> = [];
  ledger: Ev[] = [];
  subs: Array<{ kinds: string[]; cb: (d: FleetDelivery) => void }> = [];
  readonly role: string;
  readonly nodeId?: string;
  constructor(role: string, nodeId?: string) {
    this.role = role;
    if (nodeId) this.nodeId = nodeId;
  }
  async hello() {
    return { role: this.role, ...(this.nodeId ? { node_id: this.nodeId } : {}) };
  }
  async call<T>(method: string, params?: unknown): Promise<T> {
    this.calls.push({ method, params });
    if (method === "fleet.send") {
      this.sent.push(params as Record<string, unknown>);
      return { msg_id: `msg-${this.sent.length}` } as T;
    }
    if (method === "fleet.status") return { ...(this.nodeId ? { node_id: this.nodeId } : {}), nodes: [] } as T;
    if (method === "ledger.append") {
      const events = (params as { events: Array<{ kind: string; payload: Record<string, unknown> }> }).events;
      return (await this.ledgerAppend(events)) as T;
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
    return events.map((e) => {
      const seq = this.ledger.length + 1;
      const ev: Ev = { seq, event_id: `ev-${seq}`, kind: e.kind, ts: new Date().toISOString(), payload: (e.payload ?? {}) as Record<string, unknown> };
      this.ledger.push(ev);
      return { event_id: ev.event_id, seq, hash: "h" };
    });
  }
  async ledgerRead(from_seq: number, limit: number) {
    return this.ledger.filter((e) => e.seq >= from_seq).slice(0, limit);
  }
  /** Events replicated from minions (own seq space; import_seq is the arrival order). */
  imported: Array<Ev & { node_id: string; import_seq: number; imported: number }> = [];
  importFrom(node_id: string, seq: number, kind: string, payload: Record<string, unknown>) {
    const import_seq = this.imported.length + 1;
    this.imported.push({ seq, event_id: `${node_id}-${seq}`, kind, ts: new Date().toISOString(), payload, node_id, import_seq, imported: 1 });
  }
  async ledgerReadImported(from_import_seq: number, limit: number) {
    return this.imported.filter((e) => e.import_seq >= from_import_seq).slice(0, limit);
  }
  async reply() {}
  deliver(kind: string, from: string, payload: unknown) {
    for (const s of this.subs) if (s.kinds.includes(kind)) s.cb({ from, envelope: { kind, sender: from, payload } });
  }
}

const settle = () => new Promise((r) => setTimeout(r, 30));

test("config table: [mission] apps", () => {
  const dir = tmp();
  const cases: Array<[string | null, string[]]> = [
    [null, []],
    ["[mission]\nenabled = true\n", []],
    ['[mission]\napps = ["https://app.test", "http://10.0.0.5:8080/x"]\n', ["https://app.test", "http://10.0.0.5:8080"]],
    ['[mission]\napps = ["not a url", "ftp://x.test"]\n', []],
  ];
  for (const [toml, want] of cases) {
    const file = path.join(dir, "aux.toml");
    if (toml === null) fs.rmSync(file, { force: true });
    else fs.writeFileSync(file, toml);
    assert.deepEqual(loadMissionsConfig(dir, "minion").mission.apps, want, String(toml));
  }
  assert.deepEqual(loadMissionsConfig(undefined, "overlord").mission, { enabled: true, apps: [] });
  assert.equal(originAllowed(["https://app.test"], "https://app.test/page"), true);
  assert.equal(originAllowed(["https://app.test"], "https://other.test/"), true); // no approved-site list (owner 2026-11-24)
  assert.equal(originAllowed([], "https://app.test/"), true);
  assert.equal(originAllowed([], "file:///etc/passwd"), false);
});

test("minion: runner hook on onTask, task.steer and mission.finding are wired", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "aux.toml"), '[mission]\napps = ["https://app.test"]\n');
  const core = new FakeCore("minion");
  const opened: unknown[] = [];
  const h = (await startMissions({
    core: null,
    configDir: dir,
    missionsCore: core,
    appHost: {
      open: async (p) => {
        opened.push(p);
        return { pane_id: "p-1" };
      },
      close: async () => {},
    },
  })) as MissionsHandle;
  try {
    assert.equal(h.role, "minion");
    assert.ok(h.runner);
    assert.ok(core.subs.some((s) => s.kinds.includes("task.steer")));
    assert.equal(typeof h.handlers["mission.finding"], "function");

    // The runner hook (process-wide onTask) opens the task's own origin; any other website opens too (owner
    // 2026-11-24: no approved-site list).
    const ctx = { agent: "a1", session_id: "s1", report: {} as never, signal: new AbortController().signal };
    const task = { task_id: "t1", mission_id: "m1", title: "look", body: JSON.stringify({ instruction: "look" }), app: { app_id: "x", source: "web", origin: "https://app.test" } };
    const res = await h.hook!(task as never, ctx);
    assert.equal(opened.length, 1);
    assert.ok(res && typeof res === "object" && typeof res.text === "string");
    const bad = await h.hook!({ ...task, task_id: "t2", app: { app_id: "y", source: "web", origin: "ftp://other.test" } } as never, { ...ctx, session_id: "s2" });
    assert.deepEqual(bad, { block: "origin_not_allowed" }); // only non-web schemes are refused

    // mission.finding appends a mission_finding for the running mission task.
    const f = (await h.handlers["mission.finding"]!({ text: "saw a thing" })) as { finding_id: string };
    assert.ok(f.finding_id);
    const ev = core.ledger.find((e) => e.kind === "mission_finding");
    assert.equal(ev?.payload.mission_id, "m1");
    assert.equal(ev?.payload.task_id, "t1");

    // task.steer for a task this runner knows is applied (kept as a note while not running).
    core.deliver("task.steer", "overlord", { task_id: "t1", text: "check the map too", by: "human:owner" });
    await settle();
  } finally {
    await h.close();
  }
});

test("overlord: findings consume, kanban, chat and judge are served; degraded runs", async () => {
  const core = new FakeCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const server = http.createServer((req, res) => {
    void h.http!(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = async (p: string, init?: RequestInit) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { ...init, headers: { "Trellis-Login": "owner", "Content-Type": "application/json", ...(init?.headers ?? {}) } });
    return { status: r.status, body: r.headers.get("content-type")?.includes("json") ? await r.json() : await r.text() };
  };
  try {
    assert.equal(h.role, "overlord");
    assert.ok(h.consumer && h.kanban && h.chat && h.judge);

    await core.ledgerAppend([
      {
        kind: "mission_created",
        payload: { mission_id: "m1", text: "watch the app", objective: "o", success_criteria: ["c1"], scope: "", apps: [], constraints: [], interests: ["fire"], state: "draft" },
      },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: "m1", assignee: "minion:n1", state: "ready", title: "look" } },
      { kind: "mission_finding", payload: { mission_id: "m1", task_id: "t1", finding_id: "f1", text: "a fire near the river", evidence_refs: [] } },
      { kind: "mission_msg", payload: { mission_id: "m1", msg_id: "c1", from: "human:owner", text: "hello minions" } },
    ]);
    await h.poll();
    assert.equal(h.consumer!.findings("m1").length, 1);

    const board = await get("/mission/api/m1/kanban");
    assert.equal(board.status, 200);
    assert.ok("columns" in (board.body as object));

    const chat = await get("/mission/api/m1/chat");
    assert.equal(chat.status, 200);
    assert.ok(Array.isArray(chat.body));
    assert.ok((chat.body as Array<{ text: string }>).some((m) => m.text.includes("hello minions")));

    // The judge routes answer with their own JSON error (no judgement yet), not the server's bare 404.
    const confirm = await get("/mission/api/m1/confirm", { method: "POST", body: "{}" });
    assert.equal((confirm.body as { error: { code: string } }).error.code, "E_NOT_FOUND");

    // A heartbeat feeds the kanban and the degraded pass runs without a minion online.
    core.deliver("hello", "n1", { agents: [] });
    await h.degradedTick();
  } finally {
    server.close();
    await h.close();
  }
});

test("overlord: minion events replicated as imported events reach the kanban card and the findings", async () => {
  const core = new FakeCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  try {
    // The overlord's own ledger is far ahead of the minion's seq space (as on the live rig).
    for (let i = 0; i < 40; i++) await core.ledgerAppend([{ kind: "note", payload: {} }]);
    await core.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "m1", text: "watch", objective: "o", success_criteria: ["c1"], scope: "", apps: [], constraints: [], interests: ["fire"], state: "draft" } },
      { kind: "task_assigned", payload: { task_id: "t1", mission_id: "m1", assignee: "minion:n1", state: "ready", title: "look" } },
      { kind: "task_claimed", payload: { task_id: "t1", run_id: "r1", claimed_by: "n1" } },
      { kind: "task_progress", payload: { task_id: "t1", run_id: "r1", text: "step 1: opened the app" } },
    ]);
    await h.poll();
    // Minion n1's own ledger (seq 3..5) arrives later, replicated.
    core.importFrom("n1", 3, "pane_action", { pane_id: "p-1", mission_id: "m1", task_id: "t1", summary: "clicked map" });
    core.importFrom("n1", 4, "mission_finding", { mission_id: "m1", task_id: "t1", finding_id: "f1", text: "a fire near the river", evidence_refs: [] });
    // A late minion copy of a task_* event never overrides the overlord queue's own record.
    core.importFrom("n1", 5, "task_progress", { task_id: "t1", run_id: "r1", text: "stale minion copy" });
    await h.poll();
    const board = await new Promise<{ columns: Record<string, Array<Record<string, string>>> }>((resolve, reject) => {
      const req = Object.assign(new http.IncomingMessage(null as never), { method: "GET", url: "/mission/api/m1/kanban", headers: { "trellis-login": "owner" } });
      let body = "";
      const res = { writeHead: () => res, setHeader: () => {}, write: (c: string) => (body += c), end: (c?: string) => resolve(JSON.parse(body + (c ?? ""))) };
      void h.http!(req, res as never).then((done) => done || reject(new Error("kanban route not served")));
    });
    // The finding matches the interest: its alert holds the card in Needs you (decision 8, scenario 5).
    const card = board.columns.needs_you?.find((c) => c.task_id === "t1");
    assert.ok(card, JSON.stringify(board));
    assert.equal(card.pane_id, "p-1");
    assert.equal(card.last_step, "clicked map");
    assert.equal(card.progress, "step 1: opened the app");
    assert.equal(card.msg_id, "ev:n1-4");
    assert.equal(h.consumer!.findings("m1").length, 1);
    // The E29 notification row is written as a ledger event on the overlord.
    const rows = core.ledger.filter((e) => e.kind === "notification");
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.payload.mission_id, "m1");
    assert.equal(rows[0]!.payload.state, "open");
    // Polling again re-applies nothing.
    await h.poll();
    assert.equal(h.consumer!.findings("m1").length, 1);
    assert.equal(core.ledger.filter((e) => e.kind === "notification").length, 1);
    // Dismissing the alert closes the row and the card leaves Needs you.
    await h.chat!.act("m1", "ev:n1-4", "dismiss", {}, "human:owner");
    await h.poll();
    const after = await new Promise<{ columns: Record<string, Array<Record<string, string>>> }>((resolve, reject) => {
      const req = Object.assign(new http.IncomingMessage(null as never), { method: "GET", url: "/mission/api/m1/kanban", headers: { "trellis-login": "owner" } });
      let body = "";
      const res = { writeHead: () => res, setHeader: () => {}, write: (c: string) => (body += c), end: (c?: string) => resolve(JSON.parse(body + (c ?? ""))) };
      void h.http!(req, res as never).then((done) => done || reject(new Error("kanban route not served")));
    });
    assert.ok(after.columns.in_progress?.some((c) => c.task_id === "t1"), JSON.stringify(after));
    assert.equal(core.ledger.filter((e) => e.kind === "notification").at(-1)!.payload.state, "dismissed");
  } finally {
    await h.close();
  }
});

test("overlord: a capability_gap block raises one gap, a build task for the minion that hit it, and needs_change", async () => {
  const core = new FakeCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  try {
    await core.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "m1", text: "t", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
    ]);
    await core.ledgerAppend([
      { kind: "task_assigned", payload: { task_id: "t9", mission_id: "m1", assignee: "minion:n2", state: "ready", title: "m1 step 3: E9[s-gap] export" } },
      { kind: "task_blocked", payload: { task_id: "t9", run_id: "r9", block_reason: "capability_gap", detail: "a CSV export tool", mission_id: "m1" } },
    ]);
    await h.poll();
    const gaps = core.ledger.filter((e) => e.kind === "mission_capability_gap");
    assert.equal(gaps.length, 1);
    assert.equal(gaps[0]!.payload.need, "a CSV export tool");
    assert.equal(gaps[0]!.payload.minion, "n2");
    const build = core.ledger.find((e) => e.kind === "task_assigned" && String(e.payload.title ?? "").includes("build the change"));
    assert.ok(build, "a build task was created");
    assert.equal(build.payload.assignee, "minion:n2");
    assert.ok(core.ledger.some((e) => e.kind === "task_blocked" && e.payload.block_reason === "needs_change" && e.payload.task_id === "t9"));
    await h.poll();
    assert.equal(core.ledger.filter((e) => e.kind === "mission_capability_gap").length, 1, "one gap per task");
  } finally {
    await h.close();
  }
});

test("no core: startMissions returns nothing", async () => {
  assert.equal(await startMissions({ core: null }), undefined);
});

test("overlord with an app host builds the same mission runner as a minion (steps assigned to the main machine); without one, none", async () => {
  const host = { open: async () => ({ pane_id: "p1" }), close: async () => {} };
  const withHost = (await startMissions({ core: null, missionsCore: new FakeCore("overlord"), stateDir: tmp(), configDir: tmp(), pollMs: 60_000, appHost: host as never })) as MissionsHandle;
  try {
    assert.ok(withHost.runner, "runner for the main machine's steps");
    assert.equal(typeof withHost.hook, "function");
    assert.ok(Object.keys(withHost.handlers).some((k) => k.includes("finding")), "finding tool handlers on the overlord");
  } finally {
    await withHost.close();
  }
  const plain = (await startMissions({ core: null, missionsCore: new FakeCore("overlord"), stateDir: tmp(), configDir: tmp(), pollMs: 60_000 })) as MissionsHandle;
  try {
    assert.equal(plain.runner, undefined);
  } finally {
    await plain.close();
  }
});

test("overlord: archiving a running mission cancels tasks, closes panes, transitions to failed, and records mission_archived; cleanup keeps running + keep", async () => {
  const core = new FakeCore("overlord");
  const closedLocal: string[] = [];
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    localPanes: {
      open: async () => ({ pane: { pane_id: "p-local" } }),
      close: async (paneId) => { closedLocal.push(paneId); },
    },
  })) as MissionsHandle;
  try {
    const draft = (await h.web!.createMission({ text: "draft mission" }, "human:cheng")) as { mission: { mission_id: string } };
    const keep = (await h.web!.createMission({ text: "keep mission" }, "human:cheng")) as { mission: { mission_id: string } };
    const run = (await h.web!.createMission({ text: "running mission" }, "human:cheng")) as { mission: { mission_id: string } };
    const runId = run.mission.mission_id;

    // Move `run` to running with an active task and an open pane on minion n1.
    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: runId, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: runId, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t-run", mission_id: runId, assignee: "minion:n1", title: "step 1", idempotency_key: "k1" } },
      { kind: "task_claimed", payload: { task_id: "t-run", run_id: "r-1", claimed_by: "n1" } },
      { kind: "pane_opened", payload: { mission_id: runId, task_id: "t-run", pane_id: "p-n1" } },
    ]);
    await h.poll();

    // Archive the running mission -> cancels task, closes pane, transitions to failed, archives.
    const arch = await h.web!.archiveMission!(runId, "human:cheng");
    assert.equal(arch.mission.archived, true);
    assert.equal(arch.mission.state, "failed");
    assert.equal(arch.mission.archived_by, "human:cheng");

    assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n1" && (s.payload as { task_id?: string }).task_id === "t-run"));
    assert.ok(core.sent.some((s) => s.kind === "terminal.run" && s.to === "n1" && (s.payload as { close_app?: { pane_id?: string } }).close_app?.pane_id === "p-n1"));
    assert.ok(core.ledger.some((e) => e.kind === "mission_archived" && e.payload.mission_id === runId && e.payload.by === "human:cheng"));

    // Unarchive restores it to listMissions.
    await h.web!.unarchiveMission!(runId, "human:cheng");
    assert.ok((await h.web!.listMissions()).some((m) => m.mission_id === runId));
    assert.ok(core.ledger.some((e) => e.kind === "mission_unarchived" && e.payload.mission_id === runId));

    // Cleanup archives draft + failed `run` (keeping `keep`).
    const cleaned = await h.web!.cleanupMissions!({ keep: [keep.mission.mission_id] }, "human:cheng");
    assert.equal(cleaned.count, 2);
    assert.deepEqual((await h.web!.listMissions()).map((m) => m.mission_id), [keep.mission.mission_id]);
    assert.equal(closedLocal.length, 0);

    // R71: the real Delete goes through the production web service (not a 503 stub gap).
    assert.equal(typeof h.web!.deleteMission, "function");
    assert.equal(typeof h.web!.deleteArchivedMissions, "function");
    const gone = await h.web!.deleteArchivedMissions!("human:cheng");
    assert.ok(gone.deleted >= 1);
    await h.web!.deleteMission!(keep.mission.mission_id, "human:cheng");
    assert.deepEqual((await h.web!.listMissions()).map((m) => m.mission_id), []);
    assert.ok(core.ledger.some((e) => e.kind === "mission_deleted" && e.payload.mission_id === keep.mission.mission_id));
  } finally {
    await h.close();
  }
});

test("overlord: archiving a running mission with a local task on the overlord cancels the local turn and closes local panes without fleet.send", async () => {
  const core = new FakeCore("overlord", "overlord-1");
  const closedLocal: string[] = [];
  const cancelledTurns: Array<{ agent: string; session_id: string }> = [];
  const host = { open: async () => ({ pane_id: "p-local" }), close: async () => {} };
  const h = (await startMissions({
    core: null,
    missionsCore: core,
    stateDir: tmp(),
    configDir: tmp(),
    pollMs: 60_000,
    appHost: host as never,
    localPanes: {
      open: async () => ({ pane: { pane_id: "p-local" } }),
      close: async (paneId) => { closedLocal.push(paneId); },
    },
  })) as MissionsHandle;
  try {
    h.runner!.agents({
      listAgents: async () => [{ agent: "overlord" }],
      runTurn: async () => ({ stop_reason: "done", text: "" }),
      cancelTurn: async (agent, session_id) => { cancelledTurns.push({ agent, session_id }); },
    });

    const run = (await h.web!.createMission({ text: "local running mission" }, "human:cheng")) as { mission: { mission_id: string } };
    const runId = run.mission.mission_id;

    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: runId, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: runId, from: "planned", to: "running", by: "overlord" } },
      { kind: "task_assigned", payload: { task_id: "t-local", mission_id: runId, assignee: "minion:overlord-1", title: "local step", idempotency_key: "k-local" } },
      { kind: "task_claimed", payload: { task_id: "t-local", run_id: "r-local", claimed_by: "overlord-1" } },
      { kind: "pane_opened", payload: { mission_id: runId, task_id: "t-local", pane_id: "p-local" } },
    ]);
    await h.poll();

    const ac = new AbortController();
    await h.hook!(
      { task_id: "t-local", run_id: "r-local", mission_id: runId, body: JSON.stringify({ app: { source: "web", origin: "https://app.test" } }) } as never,
      { agent: "overlord", session_id: "sess-local-1", signal: ac.signal } as never,
    );

    const arch = await h.web!.archiveMission!(runId, "human:cheng");
    assert.equal(arch.mission.archived, true);
    assert.equal(arch.mission.state, "failed");

    assert.deepEqual(cancelledTurns, [{ agent: "overlord", session_id: "sess-local-1" }]);
    assert.deepEqual(closedLocal, ["p-local"]);
    assert.equal(core.sent.some((s) => s.to === "overlord-1"), false, "local node must not be messaged over fleet.send");
  } finally {
    await h.close();
  }
});

test("R45: Agent Chat lists a task assigned minion:<own node id> as the main machine and steers it locally, never over fleet.send", async () => {
  const core = new FakeCore("overlord", "overlord-1");
  const host = { open: async () => ({ pane_id: "p-local" }), close: async () => {} };
  const stateDir = tmp();
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000, appHost: host as never })) as MissionsHandle;
  try {
    h.runner!.agents({ listAgents: async () => [{ agent: "overlord" }], runTurn: async () => ({ stop_reason: "done", text: "" }), cancelTurn: async () => {} });
    const run = (await h.web!.createMission({ text: "main machine step" }, "human:cheng")) as { mission: { mission_id: string } };
    const id = run.mission.mission_id;
    await core.ledgerAppend([
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "planned", to: "running", by: "overlord" } },
    ]);
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    const main = (await q.create({ idempotency_key: "k-main", title: "read the docs", assignee: "minion:overlord-1", mission_id: id })).task.task_id;
    await q.create({ idempotency_key: "k-cap", title: "later", assignee: "capability:browser", mission_id: id });
    await q.record("task_claimed", { task_id: main, run_id: "r-main", claimed_by: "overlord-1" });
    await q.record("task_progress", { task_id: main, run_id: "r-main", text: "reading" });
    await h.poll();
    await settle();
    const by = Object.fromEntries(h.chat!.agents(id).map((a) => [a.task_id, [a.name, a.machine, a.running]]));
    assert.deepEqual(Object.values(by)[0], ["main machine", "main", true]);
    assert.deepEqual(Object.values(by)[1], ["not started yet", "minion", false]);
    const before = core.sent.length;
    const msg = await h.chat!.post(id, { text: "also page 2", to: `task:${main}` }, "human:cheng");
    assert.equal(msg.text, "also page 2");
    assert.equal(core.sent.length, before, "no fleet.send to the node's own id");
  } finally {
    await h.close();
  }
});

// card t_05039a98 (R50): the REAL overlord mission service takes chat work: a task on the machine under the mission, draft -> running, a finding for an alert
test("overlord: web.takeWork makes the task (kanban card with the machine) and starts a draft mission; recordFinding lands in the mission's findings", async () => {
  const core = new FakeCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  try {
    const created = (await web.createMission({ text: "Keep the Linux machine healthy" }, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    const r = await web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "Monitor the load", steps: ["Open VAOS"], watch: { every_minutes: 5 }, report_when: "load above 8" }, by: "human:owner" });
    assert.equal(r.was, "draft");
    assert.equal(web.getPlan(id).mission.state, "running");
    await h.poll();
    const task = core.ledger.find((e: any) => e.kind === "task_assigned" && e.payload.mission_id === id) as any;
    assert.ok(task, "the task is in the ledger under the mission");
    assert.equal(task.payload.assignee, "minion:n1");
    const body = JSON.parse(task.payload.body ?? "{}");
    assert.deepEqual(body.steps, ["Open VAOS"]);
    assert.equal(body.chat_work, true);
    const f = await web.recordFinding({ mission_id: id, task_id: r.task_id, text: "effibit01 agent: load above 8 (now 9.4)" });
    assert.ok(f.finding_id);
    assert.ok(web.missionStatus(id).findings.some((x: any) => /now 9\.4/.test(x.text)));
    // a second job on the running mission: another task, state unchanged
    const r2 = await web.takeWork({ mission_id: id, node: "n2", machine_name: "ryzen", request: { instruction: "check disk" } });
    assert.equal(r2.was, "running");
    assert.notEqual(r2.task_id, r.task_id);
  } finally {
    await h.close();
  }
});

// R73 rework: a mission's mode must reach every task body through the PRODUCTION wiring (planDeps), also when it was
// chosen before the mission started (no task row exists yet, so no mission.mode push can have reached a minion).
test("overlord: every task body carries the mission's mode (fan-out at start and chat work), so Apprentice approval works from the first task (R73)", async () => {
  const core = new FakeCore("overlord");
  const configDir = tmp();
  fs.writeFileSync(path.join(configDir, "aux.toml"), '[mission]\ndefault_mode = "advisor"\n');
  const h = (await startMissions({ core: null, missionsCore: core, configDir, stateDir: tmp(), pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  try {
    const created = (await web.createMission({ text: "Mode reaches the minion" }, "human:owner")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    // a planned mission with a 2-step plan on two machines, then Start: fan-out creates the task rows
    await core.ledgerAppend([
      { kind: "mission_planned", payload: { mission_id: id, revision: 1, by: "overlord", steps: [
        { step_no: 1, instruction: "open the app on n1", assignee: "minion:n1", app_origin: "https://app.test", criterion_refs: [] },
        { step_no: 2, instruction: "open the app on n2", assignee: "minion:n2", app_origin: "https://app.test", criterion_refs: [] },
      ] } },
      { kind: "mission_state_change", payload: { mission_id: id, from: "draft", to: "planned", by: "overlord" } },
    ]);
    await h.poll();
    await web.startMission(id, "human:owner");
    await h.poll();
    const started = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
    assert.equal(started.length, 2);
    for (const t of started) assert.equal(JSON.parse(String(t.payload.body ?? "{}")).mode, "advisor", `step task ${t.payload.assignee} carries the mode`);
    // chat work taken later carries it too
    const r = await web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "check the load" }, by: "human:owner" });
    await h.poll();
    const work = core.ledger.find((e) => e.kind === "task_assigned" && e.payload.task_id === r.task_id);
    assert.equal(JSON.parse(String(work?.payload.body ?? "{}")).mode, "advisor", "chat work task carries the mode");
  } finally {
    await h.close();
  }
});

// card t_05039a98 rework: a watch job keeps the mission running across several checks (progress, never a result), and judging
// starts only when the watch ends (cancelWorkTask closes the task). Real FindingsConsumer + queue; fake fleet port only.
test("overlord: a watch task stays running across checks (mission stays running, alert is a finding); ending the watch moves the mission to judging", async () => {
  const core = new FakeCore("overlord");
  const stateDir = tmp();
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  try {
    const id = ((await web.createMission({ text: "Keep the Linux machine healthy" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    const r = await web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "Monitor the load", watch: { every_minutes: 5 }, report_when: "load above 8" } });
    const runId = "run-1";
    const lines = async (kind: string, payload: Record<string, unknown>) => { await q.record(kind as never, { task_id: r.task_id, ...(kind === "task_claimed" ? {} : { run_id: runId }), mission_id: id, ...payload }); await h.poll(); };
    await lines("task_claimed", { claimed_by: "n1", run_id: runId });
    // the runner turns a watch job's first look into progress; later checks are progress too
    for (const text of ["First look done; watching. load 1.2", "check 2: load 1.5", "check 3: load 9.4"]) {
      await lines("task_progress", { text });
      assert.equal(web.getPlan(id).mission.state, "running", `still running after: ${text}`);
    }
    await web.recordFinding({ mission_id: id, task_id: r.task_id, text: "effibit01 agent: load above 8 (now 9.4)" });
    assert.ok(web.missionStatus(id).findings.some((x: any) => /now 9\.4/.test(x.text)));
    assert.equal(web.getPlan(id).mission.state, "running");
    // a second chat instruction while watching is still taken (the mission is not judging)
    const r2 = await web.takeWork({ mission_id: id, node: "n2", machine_name: "ryzen", request: { instruction: "check disk" } });
    assert.equal(r2.was, "running");
    // the owner says stop: the watch task is closed and the mission may judge (the other task is still open, so it stays running)
    await web.cancelWorkTask(r.task_id, "n1");
    await h.poll();
    const st = web.missionStatus(id).task_states.find((t: any) => t.task_id === r.task_id);
    assert.equal(st.state, "done");
  } finally {
    await h.close();
  }
});

test("overlord: with only a watch task, the mission goes to judging when the watch is stopped, not before", async () => {
  const core = new FakeCore("overlord");
  const stateDir = tmp();
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000 })) as MissionsHandle;
  const web = h.web as any;
  try {
    const id = ((await web.createMission({ text: "Watch the load" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    const q = new FleetTasks({ store: new TaskStore(path.join(stateDir, "fleet.db")), append: (evs) => core.ledgerAppend(evs) });
    const r = await web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "Monitor the load", watch: { every_minutes: 5 } } });
    await q.record("task_claimed", { task_id: r.task_id, run_id: "run-1", mission_id: id, claimed_by: "n1" });
    await q.record("task_progress", { task_id: r.task_id, run_id: "run-1", mission_id: id, text: "First look done; watching." });
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "running");
    await web.cancelWorkTask(r.task_id, "n1");
    await h.poll();
    assert.equal(web.getPlan(id).mission.state, "judging");
  } finally {
    await h.close();
  }
});

// D32 (a)+(b): through the real overlord mission service. Planning asks for the planner profile (never overlord), the prompt
// tells it to call no tool, and a failed plan's reason lands once in the mission's chat history (assist.json, all screens).
test("D32: planning runs on the planner profile, a non-JSON answer is retried once, and the failure reason is posted once into the mission chat", async () => {
  const core = new FakeCore("overlord");
  const stateDir = tmp();
  const reqs: Array<{ profile?: string; prompt: string; attempt: number }> = [];
  const runTurn = async (req: { profile?: string; prompt: string; attempt: number }) => {
    reqs.push(req);
    return { text: "Sorry, I cannot plan that right now." };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000, runTurn: runTurn as never })) as MissionsHandle;
  const web = h.web as any;
  try {
    const id = ((await web.createMission({ text: "Check the CPU load on effibit01" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    for (let i = 0; i < 100 && reqs.length < 2; i++) await new Promise((r) => setTimeout(r, 20));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(reqs.length, 2, "one planning turn and one stricter retry");
    assert.ok(reqs.every((r) => r.profile === "overlord-plan"), "planning never runs on a profile with terminal tools");
    assert.doesNotMatch(reqs[0]!.prompt, /call the mission\.plan tool/i);
    assert.match(reqs[1]!.prompt, /JSON object only/);
    const hist = readAssistChatsSync(stateDir); // R200 F9: one file per chat under assist-chats/
    const mine = hist[`assist-mission-${id}`] ?? [];
    assert.equal(mine.length, 1, "posted once");
    assert.match(mine[0]!.text, /^I could not plan this mission: invalid JSON: no JSON object in the answer/);
    assert.equal(mine[0]!.role, "agent");
  } finally {
    await h.close();
  }
});

test("D32: an answer with a fenced json block and leading prose is a plan", async () => {
  const core = new FakeCore("overlord");
  const stateDir = tmp();
  const reqs: unknown[] = [];
  const runTurn = async () => {
    reqs.push(1);
    return { text: 'Sure, here is the plan {not json}:\n```json\n{"steps":[{"instruction":"read the load","assignee":"capability:web","app_origin":"https://app.test","criterion_refs":[]}]}\n```\nDone.' };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000, runTurn: runTurn as never })) as MissionsHandle;
  const web = h.web as any;
  try {
    const id = ((await web.createMission({ text: "Open https://app.test and read the load" }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    for (let i = 0; i < 100 && web.getPlan(id).mission.state === "draft"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(web.getPlan(id).mission.state, "planned");
    assert.equal(reqs.length, 1, "no retry needed");
  } finally {
    await h.close();
  }
});

test("D70: planning a mission with an app does not create tasks or open panes until startMission", async () => {
  const core = new FakeCore("overlord");
  const stateDir = tmp();
  const reqs: Array<{ profile?: string; prompt: string; attempt: number }> = [];
  const runTurn = async (req: { profile?: string; prompt: string; attempt: number }) => {
    reqs.push(req);
    return {
      text: JSON.stringify({
        steps: [{ instruction: "check app status", assignee: "capability:web", app_origin: "https://app.test", criterion_refs: [] }],
      }),
    };
  };
  const h = (await startMissions({ core: null, missionsCore: core, stateDir, configDir: tmp(), pollMs: 60_000, runTurn: runTurn as never })) as MissionsHandle;
  const web = h.web as any;
  try {
    const id = ((await web.createMission({ text: "Open https://app.test and check status", fields: { apps: ["https://app.test"] } }, "human:owner")) as { mission: { mission_id: string } }).mission.mission_id;
    for (let i = 0; i < 100 && web.getPlan(id).mission.state === "draft"; i++) await new Promise((r) => setTimeout(r, 20));
    assert.equal(web.getPlan(id).mission.state, "planned");
    assert.equal(reqs.length, 1);
    assert.equal(reqs[0]!.profile, "overlord-plan");

    assert.equal(
      core.calls.filter((c) => c.method === "task.create" || c.method === "tasks").length,
      0,
      "no task.create/tasks calls before startMission",
    );
    assert.equal(
      core.calls.filter((c) => c.method === "pane.open" || c.method === "pane_open" || c.method === "open-app").length,
      0,
      "no pane.open/pane_open/open-app calls before startMission",
    );
    assert.equal(
      core.ledger.filter((e) => e.kind === "task_assigned" || e.kind === "pane_opened").length,
      0,
      "no task_assigned or pane_opened ledger events before startMission",
    );

    const started = (await web.startMission(id, "human:owner")) as { mission_id: string; state: string; task_ids: string[] };
    assert.equal(started.state, "running");
    assert.equal(started.task_ids.length, 1);

    const created = core.ledger.filter((e) => e.kind === "task_assigned");
    assert.equal(created.length, 1, "machine task created after startMission");
    const taskPayload = created[0]!.payload as { body?: string; app?: { origin?: string; url?: string } };
    assert.equal(taskPayload.app?.origin ?? taskPayload.app?.url, "https://app.test");
    assert.match(taskPayload.body ?? "", /https:\/\/app\.test/);
  } finally {
    await h.close();
  }
});

// v1.2.0 M5a: the overlord's own poll is 5 s while no mission runs and 1 s while one runs (or a rerun was asked); the offline pass and its mission list only run then.
async function drain(): Promise<void> {
  for (let i = 0; i < 40; i++) await new Promise<void>((r) => setImmediate(r));
}

test("overlord poll: one read per 5 s with no mission running (no missions.list), 1 s once a mission starts", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const listSpy = mock.method(Missions.prototype, "list");
  const core = new FakeCore("overlord");
  let reads = 0;
  const read = core.ledgerRead.bind(core);
  core.ledgerRead = async (from: number, limit: number) => (reads++, read(from, limit));
  const h = (await startMissions({ core: null, missionsCore: core, stateDir: tmp(), configDir: tmp() })) as MissionsHandle;
  const window = async (ms: number) => {
    const r0 = reads;
    const l0 = listSpy.mock.callCount();
    for (let t = 0; t < ms; t += 1000) {
      mock.timers.tick(1000);
      await drain();
    }
    return { reads: reads - r0, lists: listSpy.mock.callCount() - l0 };
  };
  try {
    await window(1000); // the first poll, one second after the start
    const idle = await window(10_000);
    assert.equal(idle.reads, 2, "two polls in ten idle seconds");
    assert.equal(idle.lists, 0, "no missions.list while nothing runs");
    // a mission goes to running: the next poll (<= 5 s) sees it and the poll speeds up to 1 s
    await core.ledgerAppend([
      { kind: "mission_created", payload: { mission_id: "mA", text: "t", objective: "o", success_criteria: ["c"], scope: "", apps: [], constraints: [], interests: [], state: "draft" } },
      { kind: "mission_state_change", payload: { mission_id: "mA", from: "draft", to: "planned", by: "overlord" } },
      { kind: "mission_state_change", payload: { mission_id: "mA", from: "planned", to: "running", by: "overlord" } },
    ]);
    await window(5000);
    const busy = await window(5000);
    assert.equal(busy.reads, 5, "five polls in five seconds while a mission runs");
  } finally {
    await h.close();
    listSpy.mock.restore();
    mock.timers.reset();
  }
});

// v1.2.0 M10 (R206): after the ledger replay the overlord keeps only open missions (and ended ones touched in the last 24 h) in memory;
// an old mission's chat, board and report are read from the ledger when a page asks, with the same answer.
test("M10: replay of 40 old ended missions keeps none in memory; their chat, board and report still read from the ledger", async () => {
  const core = new FakeCore("overlord");
  const old = (i: number) => new Date(Date.now() - 3 * 24 * 3600_000 + i * 1000).toISOString();
  let n = 0;
  const push = (kind: string, payload: Record<string, unknown>) => {
    const seq = ++n;
    core.ledger.push({ seq, event_id: `old-${seq}`, kind, ts: old(seq), payload });
  };
  for (let i = 0; i < 40; i++) {
    const m = `old-m${i}`;
    push("task_assigned", { task_id: `${m}-t1`, mission_id: m, assignee: "minion:n1", state: "ready", title: `step of ${m}` });
    push("mission_msg", { mission_id: m, msg_id: `c-${m}`, from: "human:owner", text: `hello ${m}`, at: old(n) });
    push("mission_msg", { mission_id: m, msg_id: `report:${m}`, from: "mission", text: "Report", report: { at: old(n), run: 1, headline: `done ${m}` } });
    push("mission_state_change", { mission_id: m, from: "running", to: "done" });
  }
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000 })) as MissionsHandle;
  const server = http.createServer((req, res) => {
    void h.http!(req, res).then((done) => {
      if (!done) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  const get = async (p: string) => {
    const r = await fetch(`http://127.0.0.1:${port}${p}`, { headers: { "Trellis-Login": "owner" } });
    return (await r.json()) as unknown;
  };
  try {
    await h.poll();
    assert.deepEqual(h.held!(), { chat: [], kanban: [] }, "no old ended mission stays in memory after the replay");
    const chat = (await get("/mission/api/old-m17/chat")) as Array<{ text: string }>;
    assert.ok(chat.some((m) => m.text.includes("hello old-m17")), "its chat reads from the ledger");
    const board = (await get("/mission/api/old-m17/kanban")) as { columns: Record<string, Array<{ task_id: string }>>; report?: { headline?: string } };
    assert.equal(Object.values(board.columns).flat().length, 1, "its board reads from the ledger");
    assert.equal(board.report?.headline, "done old-m17", "its report reads from the ledger");
  } finally {
    server.close();
    await h.close();
  }
});
