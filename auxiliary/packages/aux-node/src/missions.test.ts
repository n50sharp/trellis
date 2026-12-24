// T115: aux-node sprint-10 wiring (startMissions) on minion and overlord roles with a fake core; config table.
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { mock, test, afterEach, describe, it } from "node:test";
import { readAssistChatsSync } from "../../mission/src/assist/assist.ts";

import type { FleetDelivery } from "./fleet.ts";
import { loadMissionsConfig, originAllowed, startMissions, type MissionsCorePort, type MissionsHandle } from "./missions.ts";
import { FleetTasks, TaskStore } from "../../fleet/src/queue/index.ts";
import { Missions } from "../../mission/src/index.ts";
import * as nodeTest from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { startPanes, type PanesHandle } from "./panes.ts";
import { FakeMissionsCore, paneCall, startFakeCore, waitFor } from "./testutil.ts";
import { bindBrowserTabMission, paneAppHost } from "./wire_services.ts";
import { startFleet, type FleetHandle } from "./fleet.ts";
import { runApprovals } from "../../mission/src/trust/run_approvals.ts";
import { pausedQuestion } from "../../mission/src/runner/steps.ts";
import type { AddressInfo } from "node:net";
import { PlanJournalStore, type PlanJournal } from "../../mission/src/learn/plan_journal.ts";
import { APP, APP_FOLDER, APP_NAME, LIVE, LIVE_PAGE_76, SEARCH, SEARCH_PAGE, SEARCH_SAID, APP as REMOTE_APP } from "../../mission/src/learn/r158_changi.test-util.ts";
import type { WayLesson } from "../../mission/src/learn/plan_journal_words.ts";
import { createChatApprovals } from "../../mission/src/assist/approvals.ts";
import { CardBook } from "../../mission/src/card/accept.ts";

/**
 * R197 start ask and R183 step pause are process-wide switches. The groups below that run a whole mission need the owner's start ask
 * approved and the 3 s pause between plan steps off. They used to be separate files (one process each); in one file they are
 * switched on only while a test of those groups runs, so the other tests in this file see the defaults.
 */
function scoped<T>(base: T, o: { approve?: () => void; noPause?: boolean }): T {
  const run = base as unknown as (...a: unknown[]) => unknown;
  return ((name: string, a: unknown, b?: unknown) => {
    const opts = typeof a === "function" ? undefined : a;
    const fn = (typeof a === "function" ? a : b) as (t: unknown) => unknown;
    const body = async (t: unknown) => {
      const off = o.approve ? runApprovals.onChange(o.approve) : undefined;
      const prev = process.env["KHEIRA_STEP_PAUSE_MS"];
      if (o.noPause) process.env["KHEIRA_STEP_PAUSE_MS"] = "0";
      try { return await fn(t); } finally {
        off?.();
        if (o.noPause) { if (prev === undefined) delete process.env["KHEIRA_STEP_PAUSE_MS"]; else process.env["KHEIRA_STEP_PAUSE_MS"] = prev; }
      }
    };
    return opts === undefined ? run(name, body) : run(name, opts, body);
  }) as unknown as T;
}

const cleanups: Array<() => unknown> = [];

afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const stateIn = (dir: string, task: string): string | undefined => {
  const s = new TaskStore(path.join(dir, "fleet.db"));
  try {
    return s.get(task)?.state;
  } finally {
    s.close();
  }
};

// R197 (Cheng 10 Dec): Operator, the default mode, asks ONCE on the working machine (here the main machine's own minion) at the
// start of each run. These tests are not about modes: the owner approves that start ask here (start asks only, never a step ask).
const startAsks: Array<{ mission_id: string; task_id: string }> = [];

const approveStarts = (): void => {
  for (const r of runApprovals.pending()) {
    if (r.kind !== "start") continue;
    startAsks.push({ mission_id: r.mission_id, task_id: r.task_id });
    runApprovals.decide(r.id, "approve", "cheng");
  }
};

const MAP = "http://127.0.0.1:42003";

const SELF = "ryz";

const STEPS = [
  { instruction: "Open God's Eye View at the attached app address", done_when: 'the page "God\'s Eye View" is open' },
  { instruction: "Move the map view to Singapore Changi Airport (WSSS)", done_when: "the map shows Singapore Changi Airport" },
  { instruction: "In the DATA LIBRARY panel, switch the Live Flights layer ON", done_when: "the Live Flights layer is ON" },
];

const until = (fn: () => boolean, what: string, ms = 5000) => waitFor(fn, ms, what);

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "t115-"));
}

/** A work machine as fleet.status lists it. */
const workNode = (node_id: string, name: string, pane_app: string, extra: Record<string, unknown> = {}) => ({ node_id, name, state: "active", scopes: ["work"], capabilities: ["web"], pane_apps: [pane_app], ...extra });
/** The overlord that is also the machine `node_id` (fleet.ts selfRunner): it serves the missions and the fleet service. */
const selfCore = (node_id: string) => new FakeMissionsCore("overlord", node_id, { nodes: [workNode(node_id, "ryzen", MAP, { online: true })] });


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
  assert.equal(originAllowed("https://app.test/page"), true);
  assert.equal(originAllowed("https://other.test/"), true); // no approved-site list (owner 2026-11-24)
  assert.equal(originAllowed("https://app.test/"), true);
  assert.equal(originAllowed("file:///etc/passwd"), false);
});

test("minion: runner hook on onTask, task.steer and mission.finding are wired", async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, "aux.toml"), '[mission]\napps = ["https://app.test"]\n');
  const core = new FakeMissionsCore("minion");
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
    assert.ok(core.cbs.some((s) => s.kinds.includes("task.steer")));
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const withHost = (await startMissions({ core: null, missionsCore: new FakeMissionsCore("overlord"), stateDir: tmp(), configDir: tmp(), pollMs: 60_000, appHost: host as never })) as MissionsHandle;
  try {
    assert.ok(withHost.runner, "runner for the main machine's steps");
    assert.equal(typeof withHost.hook, "function");
    assert.ok(Object.keys(withHost.handlers).some((k) => k.includes("finding")), "finding tool handlers on the overlord");
  } finally {
    await withHost.close();
  }
  const plain = (await startMissions({ core: null, missionsCore: new FakeMissionsCore("overlord"), stateDir: tmp(), configDir: tmp(), pollMs: 60_000 })) as MissionsHandle;
  try {
    assert.equal(plain.runner, undefined);
  } finally {
    await plain.close();
  }
});

test("overlord: archiving a running mission cancels tasks, closes panes, transitions to failed, and records mission_archived; cleanup keeps running + keep", async () => {
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord", "overlord-1");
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
  const core = new FakeMissionsCore("overlord", "overlord-1");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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
  const core = new FakeMissionsCore("overlord");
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

// ---- merged from missions_d109d.test.ts -----------------------------------------------------------
// card D109d: a mission step that runs on the main machine (overlord) reads and works the tab the owner attached with the
// browser add-on, whatever mission the Operation page has picked (or none). The step runs as fleet.ts runs it: the mission
// hook, then runner.agents(inner).runTurn. Real missions handle, panes, pane socket and add-on pairing; fakes only for the
// core, the add-on and the agent turn.
{
  const APP_ORIGIN = "http://127.0.0.1:42003";

  const APP_URL = `${APP_ORIGIN}/`;

  const TITLE = "God's Eye View";

  const PAGE_TEXT = "[e1] button Refresh the globe";

  /** What the main machine's agent saw of the panes at one moment of its turn. */
  type Seen = { listed: string[]; snapshot: Awaited<ReturnType<typeof paneCall>>; act: Awaited<ReturnType<typeof paneCall>> };

  async function setup() {
    const stateDir = tempDir("d109d-state-");
    const core = await startFakeCore(tempDir("d109d-core-"), { ledgerArray: true });
    cleanups.push(() => core.close());
    const client = new CoreClient({ endpoint: core.endpoint });
    cleanups.push(() => client.close());
    const paneSocketPath = path.join(tempDir("d109d-pane-"), "pane.sock");
    const panes = (await startPanes({ core: client, paneSocketPath, stateDir, desktop: null })) as PanesHandle;
    cleanups.push(() => panes.close());

    const mcore = new FakeMissionsCore("overlord", "n-1");

    // the fake agent turn: each test sets what the agent does while the step runs
    const turn: { during: () => Promise<void> } = { during: async () => {} };
    const base = panes.controller ?? panes.browserExt.panes(null);
    const missions = (await startMissions({
      core: null,
      missionsCore: mcore as never,
      appHost: paneAppHost(base as never, { attachedTabs: () => panes.browserExt.service.list() }),
      missionAgent: {
        runTurn: async () => {
          await turn.during();
          return { stop_reason: "end", text: "done" };
        },
      },
      stateDir,
      configDir: tempDir("d109d-config-"),
      pollMs: 60_000,
    })) as MissionsHandle;
    cleanups.push(() => missions.close());
    cleanups.push(bindBrowserTabMission(panes.browserExt.service, missions));

    const newMission = async (text: string): Promise<string> => {
      const r = (await missions.web!.createMission({ text } as never, "human:ana")) as unknown as { mission: { mission_id: string } };
      return r.mission.mission_id;
    };
    const select = (id: string | null): Promise<void> =>
      (missions.web as unknown as { selection: { select(id: string | null): Promise<void> } }).selection.select(id);

    /** Pairs a fake add-on over HTTP + WebSocket and attaches the owner's tab. */
    const attachTab = async (): Promise<string> => {
      const srv = http.createServer((req, res) => void panes.browserExt.http.handle(req, res).then((d) => d || (res.writeHead(404), res.end())));
      srv.on("upgrade", (req, sock, head) => void (panes.browserExt.http.upgrade(req, sock, head) || sock.destroy()));
      await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
      cleanups.push(async () => {
        srv.closeAllConnections();
        await new Promise<void>((r) => srv.close(() => r()));
      });
      const host = `127.0.0.1:${(srv.address() as net.AddressInfo).port}`;
      const post = async (p: string, body: unknown) => (await fetch(`http://${host}${p}`, { method: "POST", body: JSON.stringify(body) })).json() as Promise<Record<string, any>>;
      const ticket = await post("/mission/api/browser/ticket", {});
      const paired = await post("/mission/api/browser/pair", { ticket: ticket.ticket });
      const ws = new WebSocket(`ws://${host}/mission/api/browser/session`, [`trellis-ext.${paired.session_token}`]);
      cleanups.push(() => ws.close());
      await new Promise<void>((r) => (ws.onopen = () => r()));
      ws.onmessage = (e) => {
        const m = JSON.parse(String(e.data)) as Record<string, any>;
        if (m.type === "snapshot") ws.send(JSON.stringify({ type: "snapshot_result", req_id: m.req_id, ok: true, result: { text: PAGE_TEXT, url: APP_URL, title: TITLE } }));
        if (m.type === "act") ws.send(JSON.stringify({ type: "act_result", req_id: m.req_id, ok: true, result: { summary: "clicked", url: APP_URL, title: TITLE } }));
      };
      ws.send(JSON.stringify({ type: "tab_attached", tab: { tab_id: 11, title: TITLE, url: APP_URL } }));
      await until(() => panes.browserExt.service.list().length === 1, "tab attached");
      return panes.browserExt.service.list()[0]!.pane_id;
    };

    const look = async (paneId: string): Promise<Seen> => {
      const list = await paneCall(paneSocketPath, "pane.list", { agent_id: "overlord" });
      return {
        listed: ((list.result?.panes ?? []) as Array<{ pane_id: string }>).map((p) => p.pane_id).filter((id) => id === paneId),
        snapshot: await paneCall(paneSocketPath, "pane.snapshot", { agent_id: "overlord", pane_id: paneId }),
        act: await paneCall(paneSocketPath, "pane.act", { agent_id: "overlord", pane_id: paneId, request: { kind: "click", ref: "e1" } }),
      };
    };

    /** One step on the main machine, as fleet.ts runs it: the mission hook, then the runner's agents port. */
    const runStep = async (missionId: string, during: () => Promise<void>): Promise<void> => {
      const task = {
        task_id: `t-${missionId}`,
        run_id: `r-${missionId}`,
        mission_id: missionId,
        title: "look at the globe",
        body: JSON.stringify({ instruction: "look at the globe and press Refresh", app: { app_id: "gods-eye", source: "web", origin: APP_ORIGIN, name: TITLE } }),
      };
      const signal = new AbortController();
      cleanups.push(() => signal.abort());
      const hooked = await missions.hook!(task as never, { agent: "overlord", session_id: "s1", report: {} as never, signal: signal.signal });
      assert.ok(hooked && "text" in hooked, `the hook did not prepare the turn: ${JSON.stringify(hooked)}`);
      let ran = false;
      let failed: unknown;
      turn.during = async () => {
        ran = true;
        try {
          await during();
        } catch (err) {
          failed = err; // the runner would turn it into a stop reason: keep it for the test
        }
      };
      const agents = missions.runner!.agents({
        listAgents: async () => [{ agent: "overlord" }],
        runTurn: async () => {
          throw new Error("a mission step must not run as a plain turn");
        },
        cancelTurn: async () => {},
      });
      const out = await agents.runTurn({ agent: "overlord", session_id: "s1", turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" });
      if (failed) throw failed;
      assert.ok(ran, "the mission agent turn ran");
      assert.equal(out.stop_reason, "end");
    };

    const tabMission = (): string | undefined => panes.browserExt.service.list()[0]!.mission_id;
    return { newMission, select, attachTab, look, runStep, tabMission };
  }

  function assertWorks(seen: Seen | undefined, paneId: string, when: string): void {
    assert.ok(seen, `${when}: the agent looked`);
    assert.deepEqual(seen.listed, [paneId], `${when}: pane.list contains the owner's tab`);
    assert.equal(seen.snapshot.error, undefined, `${when}: pane.snapshot ${JSON.stringify(seen.snapshot.error)}`);
    assert.match(String(seen.snapshot.result?.text), /button Refresh the globe/, `${when}: pane.snapshot returns the page text`);
    assert.equal(seen.act.error, undefined, `${when}: pane.act ${JSON.stringify(seen.act.error)}`);
    assert.equal(seen.act.result?.ok, true, `${when}: pane.act succeeds ${JSON.stringify(seen.act.result)}`);
  }

  describe("a main-machine mission step uses the owner's attached tab (D109d)", () => {
    for (const [name, pickOther] of [["the page picked another mission", true], ["the page picked no mission", false]] as const) {
      it(`lists, reads and clicks the tab when ${name} before the step`, async () => {
        const s = await setup();
        const stepMission = await s.newMission("watch the globe");
        const other = await s.newMission("something else");
        await s.select(pickOther ? other : null);
        const paneId = await s.attachTab();
        assert.equal(s.tabMission(), pickOther ? other : undefined);

        let seen: Seen | undefined;
        await s.runStep(stepMission, async () => {
          seen = await s.look(paneId);
        });
        assertWorks(seen, paneId, "during the step");
      });
    }

    it("keeps the tab while the owner picks another mission mid-step, and moves it to the latest pick after the turn", async () => {
      const s = await setup();
      const stepMission = await s.newMission("watch the globe");
      const other = await s.newMission("something else");
      const later = await s.newMission("a third thing");
      await s.select(other);
      const paneId = await s.attachTab();

      let first: Seen | undefined;
      let afterPick: Seen | undefined;
      let afterNone: Seen | undefined;
      await s.runStep(stepMission, async () => {
        first = await s.look(paneId);
        await s.select(later);
        afterPick = await s.look(paneId);
        await s.select(null);
        afterNone = await s.look(paneId);
        await s.select(later);
      });
      assertWorks(first, paneId, "at the start of the step");
      assertWorks(afterPick, paneId, "after the owner picked another mission mid-step");
      assertWorks(afterNone, paneId, "after the owner picked no mission mid-step");
      await until(() => s.tabMission() === later, `the tab moves to the owner's latest pick after the turn (it is on ${s.tabMission()})`);
    });

    it("works on a node where the page never picked anything", async () => {
      const s = await setup();
      const stepMission = await s.newMission("watch the globe");
      await s.newMission("something newer"); // the unpicked page falls back to the newest mission
      const paneId = await s.attachTab();

      let seen: Seen | undefined;
      await s.runStep(stepMission, async () => {
        seen = await s.look(paneId);
      });
      assertWorks(seen, paneId, "during the step");
    });
  });
}

// ---- merged from missions_d109e.test.ts -----------------------------------------------------------
// card D109e: on a live node a mission step that is not confirmed gets its one extra agent turn with the recommendation lines posted
// for the mission since the step began. Real startMissions wiring with ctx.missionSteps NOT set, so missions.ts builds its own step
// port; fakes only for the core, the app host and the agent turn. No learning service runs, so the page look is empty and the step
// stays unconfirmed. Both runners: a minion's and the main machine's own (overlord with an app host).
{
  const it = scoped(nodeTest.it, { noPause: true });

  const APP_ORIGIN = "http://app.test:4173";

  const OWN_LINE = "Adviser: type Changi Airport into the Search box";

  const OTHER_LINE = "Adviser: then press Enter in that box";

  const OLD_LINE = "Adviser: an old line from before this step";

  const recommendation = (rec_id: string, text: string): Record<string, unknown> => ({ rec_id, mission_id: "mis-1", minion: "m1", text, source: "pane" });

  /** Runs one planned once step through the node's own mission wiring; returns the text of every agent turn. */
  async function runStuckStep(role: "minion" | "overlord"): Promise<string[]> {
    const mcore = new FakeMissionsCore(role, "n-1");
    const add = (kind: string, payload: unknown, ts?: string) => void mcore.ledgerAppend([{ kind, payload, ...(ts ? { ts } : {}) }]);
    const addImported = (kind: string, payload: unknown) =>
      mcore.importFrom("n-2", mcore.imported.length + 1, kind, payload as Record<string, unknown>);

    const turns: string[] = [];
    const missions = (await startMissions({
      core: null,
      missionsCore: mcore as never,
      appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => {} },
      missionAgent: {
        runTurn: async (req) => {
          turns.push(req.text);
          if (turns.length === 1) {
            await new Promise((r) => setTimeout(r, 10));
            // posted while the step runs; on the main machine one of them came from a minion's replicated ledger
            add("mission_recommendation", recommendation("rec-1", OWN_LINE));
            await new Promise((r) => setTimeout(r, 5));
            if (role === "overlord") addImported("mission_recommendation", recommendation("rec-2", OTHER_LINE));
            else add("mission_recommendation", recommendation("rec-2", OTHER_LINE));
          }
          return { stop_reason: "end", text: "I could not finish it.\nStep done: no" };
        },
      },
      stateDir: tempDir("d109e-state-"),
      configDir: tempDir("d109e-config-"),
      pollMs: 60_000,
    })) as MissionsHandle;
    cleanups.push(() => missions.close());
    assert.equal(missions.role, role);

    add("mission_recommendation", recommendation("rec-0", OLD_LINE), new Date(Date.now() - 60_000).toISOString());

    const task = {
      task_id: "t1",
      run_id: "run-t1",
      mission_id: "mis-1",
      title: "Go to Changi Airport",
      body: JSON.stringify({
        mission_id: "mis-1",
        instruction: "do the steps",
        app: { app_id: "app-1", source: "web", origin: APP_ORIGIN, name: "Map" },
        steps_meta: [{ step_no: 1, instruction: "Go to Changi Airport", goal: "Show Changi Airport on the map", done_when: "the map's place readout shows Changi", kind: "once", way_hint: "agent" }],
      }),
    };
    const abort = new AbortController();
    cleanups.push(() => abort.abort());
    const hooked = await missions.hook!(task as never, { agent: "a1", session_id: "s1", report: {} as never, signal: abort.signal });
    assert.ok(hooked && "text" in hooked, `the hook did not prepare the turn: ${JSON.stringify(hooked)}`);
    const agents = missions.runner!.agents({
      listAgents: async () => [{ agent: "a1" }],
      runTurn: async () => {
        throw new Error("a mission step must not run as a plain turn");
      },
      cancelTurn: async () => {},
    });
    let done = false;
    const out = agents.runTurn({ agent: "a1", session_id: "s1", turn_id: "u1", text: (hooked as { text: string }).text, trigger: "fleet" }).finally(() => {
      done = true;
    });
    // still unconfirmed after the extra try, so the step pauses on its question: the owner says stop
    for (let i = 0; i < 300 && !done; i++) {
      await new Promise((r) => setTimeout(r, 20));
      if (turns.length >= 2 && !done) await missions.runner!.steer({ task_id: "t1", text: "stop", by: "owner" } as never);
    }
    assert.ok(done, `the step did not end after ${turns.length} agent turns`);
    await out;
    return turns;
  }

  describe("on a live node the retry of a stuck step receives the mission's recommendation lines (D109e)", () => {
    for (const [name, role] of [["a minion's runner", "minion"], ["the main machine's own runner", "overlord"]] as const) {
      it(`on ${name}`, async () => {
        const turns = await runStuckStep(role);
        assert.equal(turns.length, 2, "one try and exactly one more");
        assert.match(turns[1]!, /DIFFERENT way/, "the second turn is the extra try");
        assert.ok(!turns[0]!.includes(OWN_LINE));
        assert.ok(turns[1]!.includes(OWN_LINE), `the extra turn lacks the recommendation "${OWN_LINE}"`);
        assert.ok(turns[1]!.includes(OTHER_LINE), `the extra turn lacks the recommendation "${OTHER_LINE}"`);
        assert.ok(!turns[1]!.includes(OLD_LINE), "a line from before the step began was given");
      });
    }
  });
}

// ---- merged group: missions_pinned_stop.test.ts, missions_r127_cancel.test.ts, missions_r155_r157.test.ts (they shared one rig) ----------
{
  const MAP = "https://map.example.test";
  const ONE_STEP = [{ instruction: "Open the map and go to Changi", assignee: "minion:n-eff", app_origin: MAP }];

  /** The overlord's real wiring on a fake core; one mission for effibit01 is created and planned (the planner's reply is canned). */
  async function bootPlanned<C extends FakeMissionsCore>(prefix: string, core: C, objective: string, steps: unknown[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
    const runTurn = async () => ({ text: JSON.stringify({ steps }) });
    const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, onError: () => {} })) as MissionsHandle;
    const created = (await h.web!.createMission({ text: objective, objective, fields: { machines: ["effibit01"], systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    for (let i = 0; i < 100; i++) {
      if ((h.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    return { dir, core, h, id };
  }

  /** bootPlanned with the one-step plan, started: `t` is the task assigned to effibit01. */
  async function bootStarted<C extends FakeMissionsCore>(prefix: string, core: C) {
    const b = await bootPlanned(prefix, core, "Changi", ONE_STEP);
    await b.h.web!.startMission(b.id, "human:cheng");
    const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === b.id)!.payload.task_id);
    return { ...b, t };
  }

  // ---- merged from missions_pinned_stop.test.ts -----------------------------------------------------
  // R113m (Kheira v1.0.7): (1) a mission keeps the machine and app the owner picked: created with machines:[effibit01] and an app that is an
  // attached tab, every planned step is on effibit01 although the objective never names it; (2) the owner can stop a RUNNING mission: every
  // running step ends on every machine, the owner's attached tab is not closed, and the end report (R112f) says it was stopped and what was done.
  // A fake fleet at the edge (core ports) only; the planner's reply is canned.
  {
    const OBJECTIVE = "Find any aircraft leaving Changi airport and track it for 10 minutes";

    async function boot() {
      // the planner picks the OTHER machine for step 1 and no machine at all (a capability) for step 2: the pin must win
      // the app is the owner's attached tab of the map (the web address of the tab they attached); no machine name in the objective
      return bootPlanned("r113m-", new FakeMissionsCore("overlord", "ov-1", { nodes: [workNode("n-eff", "effibit01", MAP), workNode("n-ryz", "ryzen", MAP)], ts: "2026-12-05T10:00:00Z" }), OBJECTIVE, [
        { instruction: "Open the map and go to Changi", assignee: "minion:n-ryz", app_origin: MAP },
        { instruction: "Find an aircraft leaving and follow it for 10 minutes", assignee: "capability:web", app_origin: MAP, kind: "watch", every_s: 30, for_min: 10 },
      ]);
    }

    const stateOf = (h: MissionsHandle, id: string) => (h.web!.getPlan(id) as { mission: { state: string } }).mission.state;

    test("a mission created with machines:[effibit01] plans every step on effibit01, though the objective never names it", async () => {
      const { dir, h, id } = await boot();
      try {
        assert.doesNotMatch(OBJECTIVE, /effibit01/i);
        const plan = h.web!.getPlan(id) as { mission: { state: string; machines?: string[] }; plan: { steps: Array<{ assignee: string }> } };
        assert.equal(plan.mission.state, "planned");
        assert.deepEqual(plan.mission.machines, ["effibit01"], "the pick is kept on the mission");
        assert.deepEqual(plan.plan.steps.map((s) => s.assignee), ["minion:n-eff", "minion:n-eff"]);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("stopping a running mission cancels its steps on every machine, keeps the attached tab, and writes the end report", async () => {
      const { dir, core, h, id } = await boot();
      try {
        await h.web!.startMission(id, "human:cheng");
        assert.equal(stateOf(h, id), "running");
        const assigned = core.ledger.filter((e) => e.kind === "task_assigned" && e.payload.mission_id === id);
        assert.ok(assigned.length >= 1);
        assert.ok(assigned.every((e) => e.payload.assignee === "minion:n-eff"), "every task is on the picked machine");
        // the step runs on effibit01 in the owner's attached tab (an add-on tab: x-<n>-...), and a second task runs on ryzen
        const first = String(assigned[0]!.payload.task_id);
        await core.ledgerAppend([
          { kind: "task_claimed", payload: { task_id: first, run_id: "r1", claimed_by: "n-eff" } },
          { kind: "pane_opened", payload: { mission_id: id, task_id: first, pane_id: "x-7-attached" } },
          { kind: "task_assigned", payload: { task_id: "t-ryz", mission_id: id, assignee: "minion:n-ryz", title: "step on ryzen", idempotency_key: "k-ryz" } },
          { kind: "task_claimed", payload: { task_id: "t-ryz", run_id: "r2", claimed_by: "n-ryz" } },
        ]);
        await h.poll();

        const stopped = (await h.web!.stopMission!(id, "human:cheng")) as { state: string; reason: string };
        assert.equal(stopped.state, "failed");
        assert.match(stopped.reason, /stopped by cheng/);
        assert.equal(stateOf(h, id), "failed");

        const cancelled = core.sent.filter((s) => s.kind === "task.cancel");
        assert.deepEqual(new Set(cancelled.map((c) => c.to)), new Set(["n-eff", "n-ryz"]), "the cancel reaches every machine that runs a step");
        assert.ok(cancelled.some((c) => c.payload.task_id === first));
        assert.ok(cancelled.some((c) => c.payload.task_id === "t-ryz"));
        assert.ok(
          !core.sent.some((s) => s.kind === "terminal.run" && (s.payload as { close_app?: { pane_id?: string } }).close_app?.pane_id === "x-7-attached"),
          "the owner's attached tab is not closed",
        );

        await h.poll();
        await h.poll(); // once
        const reports = h.chat!.list(id).filter((m) => m.msg_id === `report:${id}`);
        assert.equal(reports.length, 1, "exactly one end report");
        assert.match(reports[0]!.text, /stopped/i);
        assert.match(reports[0]!.text, /Changi/, "it names the objective");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("'stop mission' in chat stops the running mission the same way; on a mission that is not running it only says so", async () => {
      const { dir, core, h, id } = await boot();
      try {
        const said = await h.chat!.post(id, { text: "stop mission" }, "human:cheng");
        assert.equal(said.text, "stop mission");
        assert.equal(stateOf(h, id), "planned", "a planned mission is not running: nothing was stopped");
        assert.match(h.chat!.list(id).at(-1)!.text, /not running/i);

        await h.web!.startMission(id, "human:cheng");
        const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
        await core.ledgerAppend([{ kind: "task_claimed", payload: { task_id: t, run_id: "r1", claimed_by: "n-eff" } }]);
        await h.poll();
        await h.chat!.post(id, { text: "Stop the mission" }, "human:cheng");
        assert.equal(stateOf(h, id), "failed");
        assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
        assert.match(h.chat!.list(id).at(-1)!.text, /attached tabs/i, "the owner is told their tabs stay");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("archiving a running mission does not close the owner's attached tab either", async () => {
      const { dir, core, h, id } = await boot();
      try {
        await h.web!.startMission(id, "human:cheng");
        const t = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
        await core.ledgerAppend([
          { kind: "task_claimed", payload: { task_id: t, run_id: "r1", claimed_by: "n-eff" } },
          { kind: "pane_opened", payload: { mission_id: id, task_id: t, pane_id: "x-9-attached" } },
          { kind: "pane_opened", payload: { mission_id: id, task_id: t, pane_id: "p-own" } },
        ]);
        await h.poll();
        await h.web!.archiveMission!(id, "human:cheng");
        const closed = core.sent.filter((s) => s.kind === "terminal.run").map((s) => (s.payload as { close_app?: { pane_id?: string } }).close_app?.pane_id);
        assert.ok(!closed.includes("x-9-attached"), "the attached tab stays");
        assert.ok(closed.includes("p-own"), "a window the mission opened itself is still closed");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  // ---- merged from missions_r127_cancel.test.ts -----------------------------------------------------
  // R127 (Kheira v1.0.9 effibit01, 6 Dec 2026): archiving or stopping a mission ends every task of it for good. Before, the overlord only
  // asked the machine (task.cancel); a task whose turn never came back stayed "running" in the overlord's queue, so after the machine's aux
  // restart its lease ran out, the queue sent the archived mission's task again, and a live mission's task waited behind it.
  // A fake fleet at the edge (core ports) only; the planner's reply is canned.
  {
    const boot = () => bootStarted("r127-", new FakeMissionsCore("overlord", "ov-1", { nodes: [workNode("n-eff", "effibit01", MAP)], ts: "2026-12-06T10:00:00Z" }));

    /** The fleet service's own view of the same queue file (it applies the machines' task events there). */
    const fleetQueue = (dir: string, core: FakeMissionsCore) => new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });

    test("archiving a running mission ends its running task in the queue (never sent again) and tells the machine", async () => {
      const { dir, core, h, id, t } = await boot();
      try {
        await fleetQueue(dir, core).record("task_claimed", { task_id: t, run_id: "r1", claimed_by: "n-eff", lease_expires: "2026-12-06T10:05:00Z" });
        await h.poll();
        assert.equal(stateIn(dir, t), "claimed");
        await h.web!.archiveMission!(id, "human:cheng");
        await h.poll();
        const blocked = core.ledger.filter((e) => e.kind === "task_blocked" && e.payload.task_id === t);
        assert.equal(blocked.length, 1);
        assert.equal(blocked[0]!.payload.block_reason, "cancelled");
        assert.equal(blocked[0]!.payload.run_id, "r1", "the machine's run ends with it");
        assert.equal(stateIn(dir, t), "blocked", "the queue will not send it again after the machine restarts");
        assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("a queued task of a mission that already ended is ended too when the mission is archived", async () => {
      const { dir, core, h, id, t } = await boot();
      try {
        // the mission was stopped earlier, but its task is still out (its turn never came back); then the owner archives it
        await h.web!.stopMission!(id, "human:cheng");
        const late = (await fleetQueue(dir, core).create({ idempotency_key: "k-late", title: "late step", body: "{}", assignee: "minion:n-eff", mission_id: id } as never)).task.task_id;
        await h.poll();
        assert.equal(stateIn(dir, late), "ready");
        const before = core.sent.length;
        await h.web!.archiveMission!(id, "human:cheng");
        await h.poll();
        assert.equal(stateIn(dir, late), "blocked");
        assert.equal(stateIn(dir, t), "blocked", "the first task was ended by the stop");
        assert.ok(core.sent.slice(before).some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === late));
        assert.ok(core.sent.slice(before).some((s) => s.kind === "task.cancel" && s.payload.task_id === t), "a blocked task is told again: its machine may still run it");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  // ---- merged from missions_r155_r157.test.ts -------------------------------------------------------
  // R155 + R157 (Changi runs, 7 Dec 2026), on the real overlord wiring with a fake fleet at the edge (core ports) only.
  //  R155: a step that waits for the owner's Retry / Skip / Stop shows the mission as blocked (with that question), Continue is refused (the answer
  //        goes in the chat), and Stop ends the mission: state failed "stopped by", every task cancelled on its machine. A bare Stop in the mission
  //        chat reaches the running step (it ends its own run); when no step can hear it (its machine does not answer, or it stopped on a cap) the
  //        overlord ends the mission itself.
  //  R157: only machines the mission's steps use may block it as offline; an unused machine (a clean-up task waits there) does not, a used one does,
  //        and the main machine itself is never offline while it runs the step.
  {
    const test = scoped(nodeTest.test, { noPause: true });

    class SteerCore extends FakeMissionsCore {
      failSteer = false; // a minion that does not answer: fleet.send of task.steer fails
      override async call<T>(method: string, params?: unknown): Promise<T> {
        if (this.failSteer && method === "fleet.send" && (params as { kind?: string }).kind === "task.steer") throw new Error("n-eff is offline");
        return super.call<T>(method, params);
      }
      /** A machine's heartbeat (or task activity) reaches the overlord. */
      hello_from(node: string) {
        this.deliver("hello", node, {});
      }
    }

    async function boot() {
      const b = await bootStarted("r155-", new SteerCore("overlord", "n-local", { nodes: [workNode("n-eff", "effibit01", MAP), workNode("n-linux", "trellis-demo-mn", MAP)], ts: "2026-12-07T10:00:00Z" }));
      const queue = new FleetTasks({ store: new TaskStore(path.join(b.dir, "fleet.db")), append: (evs) => b.core.ledgerAppend(evs as never) as never });
      /** The machine claims the task and starts the step: it is running in the queue. */
      const run = async (task: string, node: string, run_id: string) => {
        await queue.record("task_claimed", { task_id: task, run_id, claimed_by: node, lease_expires: "2026-12-07T10:05:00Z" });
        await queue.record("task_progress", { task_id: task, run_id, text: "Step 1 of 2: Open the map" });
      };
      return { ...b, queue, run };
    }

    const missionOf = (h: MissionsHandle, id: string) => (h.web!.getPlan(id) as unknown as { mission: { state: string; block?: { kind: string; text: string; task_id: string; step: number; steps: number } } }).mission;

    const QUESTION = pausedQuestion({ step: 2, steps: 5, instruction: "Turn the live flights layer on", done_when: "Live Flights reads ON", tried: ["skill", "agent"], evidence: 'page "God\'s Eye View"' });

    // ---- R155 ----------------------------------------------------------------------------------------------------------------------------------

    test("R155: a step that waits for the owner's Retry / Skip / Stop shows the mission as blocked with that question; the next line takes it back to running", async () => {
      const { dir, core, h, id, t, queue, run } = await boot();
      try {
        core.hello_from("n-eff");
        await run(t, "n-eff", "r1");
        await h.poll();
        assert.equal(missionOf(h, id).state, "running");
        await queue.record("task_progress", { task_id: t, run_id: "r1", text: QUESTION });
        await h.poll();
        const m = missionOf(h, id);
        assert.equal(m.state, "blocked", "before: the mission stayed running while it waited for the owner");
        assert.equal(m.block?.kind, "question");
        assert.equal(m.block?.task_id, t);
        assert.match(m.block!.text, /step 2 of 5/i);
        assert.match(m.block!.text, /Retry/);
        assert.match(m.block!.text, /Skip/);
        assert.match(m.block!.text, /Stop/);
        // the owner answered Retry in the chat: the machine goes on with the step
        await queue.record("task_progress", { task_id: t, run_id: "r1", text: "Step 2 of 5: Turn the live flights layer on" });
        await h.poll();
        assert.equal(missionOf(h, id).state, "running");
        assert.equal(missionOf(h, id).block, undefined);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("R155: Continue is refused on a question (the answer goes in the chat); Stop ends the mission and cancels the task on its machine", async () => {
      const { dir, core, h, id, t, queue, run } = await boot();
      try {
        core.hello_from("n-eff");
        await run(t, "n-eff", "r1");
        await queue.record("task_progress", { task_id: t, run_id: "r1", text: QUESTION });
        await h.poll();
        assert.equal(missionOf(h, id).state, "blocked");
        await assert.rejects(h.web!.continueMission!(id, "human:cheng"), /Retry|Skip|Stop|chat/i);
        const sentBefore = core.sent.length;
        const r = await h.web!.stopMission!(id, "human:cheng");
        assert.equal(r.state, "failed");
        assert.match(r.reason ?? "", /stopped by cheng/i);
        await h.poll();
        assert.equal(missionOf(h, id).state, "failed");
        assert.equal(stateIn(dir, t), "blocked", "the task ends in the queue (cancelled), never sent again");
        assert.ok(core.sent.slice(sentBefore).some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    // v1.2.0 N17 pin: the owner's bare Stop (web.stopIfOpen) ends a BLOCKED mission through its block, as the Stop button does.
    test("N17 pin: stopIfOpen on a blocked mission ends it failed through its block and says the one stop line; on an ended one it answers null", async () => {
      const { dir, core, h, id, t, queue, run } = await boot();
      try {
        core.hello_from("n-eff");
        await run(t, "n-eff", "r1");
        await queue.record("task_progress", { task_id: t, run_id: "r1", text: QUESTION });
        await h.poll();
        assert.equal(missionOf(h, id).state, "blocked");
        const sentBefore = core.sent.length;
        const r = await h.web!.stopIfOpen!(id, "human:cheng");
        assert.deepEqual(r, { said: "I stopped the mission on every machine. Your attached tabs and the apps you opened are still open. The end report says what was done." });
        assert.equal(missionOf(h, id).state, "failed");
        const end = core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.mission_id === id && e.payload.to === "failed");
        assert.equal(end.length, 1);
        assert.match(String(end[0]!.payload.reason), /^stopped by cheng/i);
        assert.ok(core.sent.slice(sentBefore).some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
        assert.equal(await h.web!.stopIfOpen!(id, "human:cheng"), null, "an ended mission has nothing to stop");
        await assert.rejects(Promise.resolve().then(() => h.web!.stopMission!(id, "human:cheng")), { name: "MissionWebError", code: "E_CONFLICT" });
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("R155: a bare Stop in the mission chat tells the running step on its minion (it ends its own run); when the minion does not answer the mission is ended here", async () => {
      const { dir, core, h, id, t, run } = await boot();
      try {
        core.hello_from("n-eff");
        await run(t, "n-eff", "r1");
        await h.poll();
        await h.chat!.post(id, { text: "Stop" }, "human:cheng");
        assert.ok(core.sent.some((s) => s.kind === "task.steer" && s.to === "n-eff"), "the runner hears it");
        assert.equal(missionOf(h, id).state, "running", "the runner ends its own run; the overlord does not cancel over its head");
        // the minion is unreachable: nothing can end the step, so the overlord does
        core.failSteer = true;
        await h.chat!.post(id, { text: "Stop" }, "human:cheng");
        await h.poll();
        assert.equal(missionOf(h, id).state, "failed", "before: the Stop was lost and the mission stayed running until it was archived");
        assert.ok(core.sent.some((s) => s.kind === "task.cancel" && s.to === "n-eff" && s.payload.task_id === t));
        assert.equal(stateIn(dir, t), "blocked");
        const ended = core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "failed");
        assert.match(String(ended.at(-1)!.payload.reason), /stopped by cheng/);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("R155: a bare Stop in the mission chat ends a mission whose step stopped on a cap (nothing running to hear it); a second Stop changes nothing", async () => {
      const { dir, core, h, id, t, queue, run } = await boot();
      try {
        core.hello_from("n-eff");
        await run(t, "n-eff", "r1");
        await queue.record("task_blocked", { task_id: t, run_id: "r1", block_reason: "wall_cap", detail: "Ran out of time on step 2 of 5" });
        await h.poll();
        assert.equal(missionOf(h, id).state, "blocked");
        await h.chat!.post(id, { text: "Stop" }, "human:cheng");
        await h.poll();
        assert.equal(missionOf(h, id).state, "failed");
        const failedMoves = () => core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "failed").length;
        const n = failedMoves();
        await h.chat!.post(id, { text: "Stop" }, "human:cheng");
        await h.poll();
        assert.equal(failedMoves(), n);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    // ---- R157 ----------------------------------------------------------------------------------------------------------------------------------

    test("R157: an offline machine the mission's steps do not use (a clean-up task waits there) does not block the mission, tick after tick", async () => {
      const { dir, core, h, id, t, queue, run } = await boot();
      try {
        await run(t, "n-eff", "r1");
        // the Linux test minion: the mission has only a clean-up task there, and the machine is offline (never said hello)
        const cleanup = (await queue.create({ idempotency_key: "k-clean", title: "clean up", body: JSON.stringify({ mission_id: id, instruction: "Close what this mission opened", cleanup: true }), assignee: "minion:n-linux", mission_id: id } as never)).task.task_id;
        await run(cleanup, "n-linux", "r2");
        await h.poll();
        for (let i = 0; i < 3; i++) {
          core.hello_from("n-eff");
          await h.degradedTick();
          await h.poll();
          assert.equal(missionOf(h, id).state, "running", `tick ${i}: before, 'A machine is offline' flipped it to blocked`);
        }
        assert.equal(core.ledger.filter((e) => e.kind === "mission_state_change" && e.payload.to === "blocked").length, 0);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("R157: a machine the mission's steps use still blocks it when it is offline, and the mission goes on when it is back", async () => {
      const { dir, core, h, id, t, run } = await boot();
      try {
        await run(t, "n-eff", "r1"); // n-eff runs the step and has never said hello
        await h.poll();
        await h.degradedTick();
        await h.poll();
        const m = missionOf(h, id);
        assert.equal(m.state, "blocked");
        assert.match(m.block!.text, /A machine is offline/);
        core.hello_from("n-eff");
        await h.degradedTick();
        await h.poll();
        assert.equal(missionOf(h, id).state, "running");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("R157: the main machine running a step itself is never offline (it sends no heartbeat to itself)", async () => {
      const { dir, core, h, id, queue, run } = await boot();
      try {
        const own = (await queue.create({ idempotency_key: "k-own", title: "own step", body: JSON.stringify({ mission_id: id, instruction: "Open the map", steps: ["Open the map"] }), assignee: "minion:n-local", mission_id: id } as never)).task.task_id;
        await run(own, "n-local", "r3");
        core.hello_from("n-eff");
        await h.poll();
        await h.degradedTick();
        await h.poll();
        assert.equal(missionOf(h, id).state, "running");
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    test("K4: stopped mission (remote or local n-local) continues from stopped step; really failed cannot; approval stop refuses 409", async () => {
      const steps = [
        { instruction: "Open app", assignee: "minion:n-eff", app_origin: MAP },
        { instruction: "Click layer", assignee: "minion:n-eff", app_origin: MAP },
        { instruction: "Watch flight", assignee: "minion:n-eff", app_origin: MAP },
      ];
      const core = new FakeMissionsCore("overlord", "n-local", { nodes: [workNode("n-eff", "effibit01", MAP)], ts: "2026-12-14T10:00:00Z" });
      const { dir, h, id } = await bootPlanned("k4-", core, "Changi K4", steps);
      const queue = new FleetTasks({ store: new TaskStore(path.join(dir, "fleet.db")), append: (evs) => core.ledgerAppend(evs as never) as never });
      try {
        // 1) Running mission stopped on step 2 of 3 -> getPlan shows stopped:true and block at step 2 -> continueMission resumes from step 2
        await h.web!.startMission(id, "human:cheng");
        const t1 = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
        await queue.record("task_claimed", { task_id: t1, run_id: "r-k4-1", claimed_by: "n-eff", lease_expires: "2026-12-14T10:05:00Z" });
        await queue.record("task_progress", { task_id: t1, run_id: "r-k4-1", text: "Step 2 of 3: Click layer" });
        await h.poll();
        await h.web!.stopMission!(id, "human:cheng");
        await h.poll();

        const view = h.web!.getPlan(id) as { mission: { state: string; stopped?: boolean; block?: { task_id: string; node: string; step: number; steps: number } } };
        assert.equal(view.mission.state, "failed");
        assert.equal(view.mission.stopped, true);
        assert.equal(view.mission.block?.task_id, t1);
        assert.equal(view.mission.block?.node, "n-eff");
        assert.equal(view.mission.block?.step, 2);
        assert.equal(view.mission.block?.steps, 3);

        const cont = await h.web!.continueMission!(id, "human:cheng");
        assert.equal(cont.state, "running");
        assert.equal(cont.step, 2);
        assert.equal(cont.node, "n-eff");
        assert.notEqual(cont.task_id, t1);
        await h.poll();
        assert.equal((h.web!.getPlan(id) as { mission: { state: string; stopped?: boolean } }).mission.state, "running");
        assert.equal((h.web!.getPlan(id) as { mission: { stopped?: boolean } }).mission.stopped, undefined);

        // 2) Local n-local task stopped on step 1 of 2 and continued
        const own = (await queue.create({ idempotency_key: "k-own-k4", title: "local", body: JSON.stringify({ mission_id: id, instruction: "Do", steps: ["A", "B"] }), assignee: "minion:n-local", mission_id: id } as never)).task.task_id;
        await queue.record("task_claimed", { task_id: own, run_id: "r-k4-local", claimed_by: "n-local", lease_expires: "2026-12-14T10:05:00Z" });
        await queue.record("task_progress", { task_id: own, run_id: "r-k4-local", text: "Step 1 of 2: A" });
        await h.poll();
        await h.web!.stopMission!(id, "human:cheng");
        await h.poll();
        const contLocal = await h.web!.continueMission!(id, "human:cheng");
        assert.equal(contLocal.node, "n-local");
        assert.equal(contLocal.step, 1);

        // 3) Approval-blocked mission keeps block.kind === "approval" and refuses direct stop (R87: approve/deny in chat)
        const created2 = (await h.web!.createMission({ text: "Approval test", objective: "Approval test", fields: { machines: ["effibit01"], systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
        const id2 = created2.mission.mission_id;
        for (let i = 0; i < 100; i++) {
          if ((h.web!.getPlan(id2) as { mission: { state: string } } | null)?.mission.state === "planned") break;
          await new Promise((r) => setTimeout(r, 10));
        }
        await h.web!.startMission(id2, "human:cheng");
        const t2 = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id2)!.payload.task_id);
        await queue.record("task_claimed", { task_id: t2, run_id: "r-k4-2", claimed_by: "n-eff", lease_expires: "2026-12-14T10:05:00Z" });
        await queue.record("task_blocked", { task_id: t2, run_id: "r-k4-2", mission_id: id2, block_reason: "wall_cap", detail: "Ran out of time", step: 1, steps: 3 });
        const { approval } = runApprovals.request({ mission_id: id2, task_id: t2, minion: "n-eff", what: "Run terminal" });
        try {
          await h.poll();
          assert.equal((h.web!.getPlan(id2) as { mission: { block?: { kind: string } } }).mission.block?.kind, "approval");
          await assert.rejects(Promise.resolve().then(() => h.web!.stopMission!(id2, "human:cheng")), { code: "E_CONFLICT" });
        } finally {
          runApprovals.cancelTask(approval.task_id);
        }
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

// ---- merged group: missions_r145_self_steps.test.ts, missions_v1012_stop_names.test.ts (they shared one rig) ----------
{
  /** The real overlord wiring up to step 3 of a three-step mission on the main machine: its agent turn hangs until cancelled. */
  async function runToStep3() {
    const dir = tempDir("r145-");
    const core = selfCore(SELF);
    const errors: unknown[] = [];
    const onError = (e: unknown) => void errors.push(e);
    // the planner puts every step on the main machine (as the Ryzen runs did)
    const runTurn = async () => ({ text: JSON.stringify({ steps: STEPS.map((s) => ({ ...s, assignee: `minion:${SELF}`, app_origin: MAP, kind: "once", way_hint: "agent" })) }) });
    // the page: the app is open; after step 1 the map is on Changi; the Live Flights layer stays OFF
    const page = ['page "God\'s Eye View"', 'switch "Live Flights: OFF"'];
    let turns = 0;
    let hung: ((out: { stop_reason: string }) => void) | undefined;
    const cancels: string[] = [];
    const missions = (await startMissions({
      core: null,
      missionsCore: core as never,
      stateDir: dir,
      configDir: dir,
      pollMs: 60_000,
      abilitiesTimeoutMs: 20,
      runTurn: runTurn as never,
      appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] } as never,
      missionAgent: {
        runTurn: async (req: { text?: string }, io: { step(s: Record<string, unknown>): Promise<unknown> }) => {
          turns++;
          // step 3's turn is busy when the owner says Stop; R148: its first action already shows in the chat
          // R205-A: the step being done (the run's first agent step turn carries the brief, which lists every step)
          if (/Do ONLY this step now: [^\n]*Live Flights/.test(req.text ?? "")) {
            await io.step({ tools: ["pane_act"], summary: 'step 9 click: click "DATA LIBRARY" (result ok)', action: 'clicked "DATA LIBRARY"', outcome: "ok: the DATA LIBRARY panel opened", ok: true });
            return new Promise((res) => (hung = res as never));
          }
          if (/Changi/.test(req.text ?? "")) {
            page.push('text "Singapore Changi Airport (WSSS)"');
            return { stop_reason: "end", text: "The map is on Changi at lat 1.3500, lon 103.9900. Step done: yes" };
          }
          return { stop_reason: "end", text: "Done on the page. Step done: yes" };
        },
      } as never,
      missionSteps: { look: async () => [...page] } as never,
      onError,
    })) as MissionsHandle;
    cleanups.push(() => missions.close());
    const created = (await missions.web!.createMission({ text: "Changi", fields: { systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
    const id = created.mission.mission_id;
    await until(() => (missions.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned", "planned");
    await missions.web!.startMission(id, "human:cheng");
    const task = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);

    // the overlord's fleet service: its own TaskRunner takes the step (selfRunner), wrapped by the mission runner (as wire_services.ts)
    const fleet = (await startFleet({
      core: null,
      fleetCore: core as never,
      stateDir: dir,
      configDir: dir,
      tickMs: 3_600_000,
      agents: {
        listAgents: async () => [{ agent: "overlord" }],
        runTurn: async () => ({ stop_reason: "end", text: "not a mission turn" }),
        cancelTurn: async (_a: string, s: string) => {
          cancels.push(s);
          hung?.({ stop_reason: "cancelled" });
        },
      } as never,
      paneController: {} as never,
      missionRunner: missions.runner!,
      onError,
    })) as FleetHandle;
    cleanups.push(() => fleet.close());
    await fleet.tick();
    await until(() => hung !== undefined, "step 3's turn runs");
    return { dir, core, missions, fleet, id, task, cancels, turns: () => turns };
  }

  /** (a) of both tests below: the step lines reach the queue and the chat, and the task is running. */
  function assertStepLines({ dir, core, missions, id, task }: Awaited<ReturnType<typeof runToStep3>>): void {
    // (a) the step lines reach the queue and the chat, and the task is running (no longer claimed)
    const progress = core.ledger.filter((e) => e.kind === "task_progress" && e.payload.task_id === task).map((e) => String(e.payload.text));
    assert.ok(progress.some((l) => /^Step 1 of 3: /.test(l)), progress.join("\n"));
    assert.ok(progress.some((l) => /^Step 2 of 3 confirmed/.test(l)), progress.join("\n"));
    const store = new TaskStore(path.join(dir, "fleet.db"));
    try {
      assert.equal(store.get(task)?.state, "running", "the main machine's task is running, like a minion's");
    } finally {
      store.close();
    }
    const states = (missions.web as unknown as { missionStatus(id: string): { task_states: Array<{ task_id: string; state: string }> } }).missionStatus(id);
    assert.equal(states.task_states.find((t) => t.task_id === task)?.state, "running", "mission_task_states says running");
    const chatLines = missions.chat!.list(id).map((m) => m.text);
    assert.ok(chatLines.some((l) => /^Step 1 of 3: /.test(l)), `the chat shows the step lines:\n${chatLines.join("\n")}`);
    // R148a on the main machine too: the step's result data, and each action with its outcome
    assert.ok(chatLines.includes("Step 2 of 3 · result: The map is on Changi at lat 1.3500, lon 103.9900."), chatLines.join("\n"));
    assert.ok(chatLines.includes('Step 3 of 3 · clicked "DATA LIBRARY" -> ok: the DATA LIBRARY panel opened'), chatLines.join("\n"));
  }

  // ---- merged from missions_r145_self_steps.test.ts -------------------------------------------------
  // R145 (Ryzen v1.0.11, missions m-01M9656T7BKD2ENJMNCE6MF6H0 and m-01M966Y9DYFVBVE8RGV06FW520): a mission run on the main machine
  // (assignee minion:<the overlord's own node>, fleet.ts selfRunner) stayed `claimed` for its whole run, posted no "Step n of m:" line,
  // and the chat's Stop to it was refused (E_CONFLICT "... is claimed"). Cause: missions.ts built the overlord's mission runner with a
  // no-op progress sender. Here the real overlord wiring runs one: startMissions + startFleet on the same state dir and ledger, the
  // fleet's dispatch sends the step to its own TaskRunner; fakes only for the core, the app host, the page and the agent.
  {
    const test = scoped(nodeTest.test, { approve: approveStarts, noPause: true });

    test("R145: a mission step run on the main machine moves to running, posts 'Step 1 of N' lines in the chat, and the chat's Stop ends it", async () => {
      const r = await runToStep3();
      const { core, missions, fleet, id, task, cancels, turns } = r;
      assert.deepEqual(startAsks.filter((x) => x.mission_id === id).map((x) => x.task_id), [task], "R197 Operator: one start ask on the main machine for the run");
      await missions.poll();
      assertStepLines(r);

      // (b) the owner's Stop to minion:<this machine> is taken (no E_CONFLICT) and ends the run at step 3: no later step runs
      await missions.chat!.post(id, { text: "Stop", to: `minion:${SELF}` }, "human:cheng");
      await fleet.runner?.idle?.();
      await until(() => core.ledger.some((e) => e.kind === "task_blocked" && e.payload.task_id === task), "the task ends");
      const blocked = core.ledger.find((e) => e.kind === "task_blocked" && e.payload.task_id === task)!;
      assert.equal(blocked.payload.block_reason, "owner_stopped");
      assert.ok(cancels.length >= 1, "the running agent turn was cancelled");
      const before = turns();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(turns(), before, "no later turn");
    });
  }

  // ---- merged from missions_v1012_stop_names.test.ts ------------------------------------------------
  // v1012 follow-ups: (a) a bare Stop with no `to` ends the main machine's running task; (b) plan cards name machines (create and re-plan).
  // R145 (Ryzen v1.0.11, missions m-01M9656T7BKD2ENJMNCE6MF6H0 and m-01M966Y9DYFVBVE8RGV06FW520): a mission run on the main machine
  // (assignee minion:<the overlord's own node>, fleet.ts selfRunner) stayed `claimed` for its whole run, posted no "Step n of m:" line,
  // and the chat's Stop to it was refused (E_CONFLICT "... is claimed"). Cause: missions.ts built the overlord's mission runner with a
  // no-op progress sender. Here the real overlord wiring runs one: startMissions + startFleet on the same state dir and ledger, the
  // fleet's dispatch sends the step to its own TaskRunner; fakes only for the core, the app host, the page and the agent.
  {
    const test = scoped(nodeTest.test, { approve: approveStarts, noPause: true });

    test("v1012: a bare Stop with no `to` posted in the mission chat ends the main machine's running task at step 3: no later step", async () => {
      const r = await runToStep3();
      const { core, missions, fleet, id, task, cancels, turns } = r;
      await missions.poll();
      assertStepLines(r);

      // (b) the owner's Stop to minion:<this machine> is taken (no E_CONFLICT) and ends the run at step 3: no later step runs
      await missions.chat!.post(id, { text: "Stop" }, "human:cheng");
      await fleet.runner?.idle?.();
      await until(() => core.ledger.some((e) => e.kind === "task_blocked" && e.payload.task_id === task), "the task ends");
      const blocked = core.ledger.find((e) => e.kind === "task_blocked" && e.payload.task_id === task)!;
      assert.equal(blocked.payload.block_reason, "owner_stopped");
      assert.ok(cancels.length >= 1, "the running agent turn was cancelled");
      const before = turns();
      await new Promise((r) => setTimeout(r, 50));
      assert.equal(turns(), before, "no later turn");
      assert.ok(!missions.chat!.list(id).some((m) => /^Step 4 of 3/.test(m.text)), "no later step line");
    });

    // R161 (changed on purpose): the plan card is one short line per step and names no machine by default (R144's names are in the full form,
    // formatPlanDetail { full: true }, covered by plan/r144_machines.test.ts and r147_plan_detail.test.ts); what must still hold is that no node id
    // or machine word leaks into the card the owner reads.
    test("v1012: the plan card and the re-plan card show plain step lines, no node id or machine block", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v1012-names-"));
      const core = new FakeMissionsCore("overlord", "ov-1", { nodes: [{ node_id: "ryzen", name: "NGOM-RYZEN5800X", status: "online", capabilities: ["web"] }] });
      const chatApprovals = createChatApprovals({ runApprovals: null, decide: async () => {} });
      let rev = 0;
      const runTurn = async () => {
        rev++;
        return { text: JSON.stringify({ steps: [{ instruction: rev === 1 ? "Go to Changi" : "Go to Changi and watch 5 min", assignee: "minion:ryzen", app_origin: "https://map.example.test", goal: "See Changi", done_when: "Place readout shows Changi", kind: "once" }] }) };
      };
      const h = (await startMissions({ core: null, missionsCore: core, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, runTurn: runTurn as never, chatApprovals, onError: () => {} })) as MissionsHandle;
      try {
        const created = (await h.web.createMission({ text: "track aircraft at Changi", fields: { systems: ["https://map.example.test"] } }, "human:cheng")) as { mission: { mission_id: string } };
        const id = created.mission.mission_id;
        for (let i = 0; i < 100 && !chatApprovals.messages().some((m) => m.approval.mission_id === id); i++) await new Promise((r) => setTimeout(r, 10));
        const m1 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
        assert.equal(m1.length, 1);
        assert.match(m1[0]!.text, /^Step 1: Go to Changi$/m, m1[0]!.text);
        assert.doesNotMatch(m1[0]!.text, /Machine:|minion:|\bryzen\b/i, m1[0]!.text);
        await chatApprovals.decide(m1[0]!.approval.request_id, "change", "cheng", "Watch for 5 minutes instead");
        const m2 = chatApprovals.messages().filter((m) => m.approval.mission_id === id);
        assert.equal(m2.length, 2);
        assert.match(m2[1]!.text, /^Step 1: Go to Changi and watch 5 min$/m, m2[1]!.text);
        assert.doesNotMatch(m2[1]!.text, /Machine:|minion:|\bryzen\b/i, m2[1]!.text);
      } finally {
        await h.close();
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  }
}

// ---- merged from missions_r158_planner.test.ts ----------------------------------------------------
// R158 on the overlord (missions.ts startOverlord): a remote minion's task.progress envelope whose chat line carries step_try reaches the
// planner journal in <stateDir>/planner (once, however often it is delivered), and the owner reads and edits the lessons through the
// overlord's own http (GET/POST /mission/api/planner/lessons*). Real startMissions on a temp state dir; a fake core at the edge (the
// harness of missions_report.test.ts); a real 127.0.0.1 server in front of handle.http.
{
  /** effibit01's paused question on run 3 step 3, as its runner sends it (run.ts #pause with step_try). */
  const progress = (seq: number, extra: Record<string, unknown> = {}): FleetDelivery =>
    ({
      from: "n_eff",
      envelope: {
        kind: "task.progress",
        sender: "n_eff",
        payload: {
          task_id: "t-run3",
          run_id: "run-3",
          mission_id: "m-run3",
          text: "I stopped at step 3 of 5: ...",
          step_try: {
            step: 3,
            seq,
            app: APP,
            app_name: APP_NAME,
            instruction: SEARCH.instruction,
            goal: SEARCH.goal,
            done_when: SEARCH.done_when,
            way: { kind: "agent" },
            used: "agent",
            tried: ["agent"],
            outcome: "refused",
            evidence: "the page does not name Changi Airport",
            page: SEARCH_PAGE,
            said: SEARCH_SAID,
          },
          ...extra,
        },
      },
    }) as unknown as FleetDelivery;

  test("R158: a remote minion's step_try reaches the overlord's planner journal once, and the owner reads and edits it over the overlord's http", async (t) => {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-overlord-"));
    const configDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158-overlord-cfg-"));
    const core = new FakeMissionsCore("overlord", "overlord-1", { ts: "2026-12-07T03:00:00Z" });
    const errors: unknown[] = [];
    const h = (await startMissions({
      core: null,
      missionsCore: core,
      stateDir,
      configDir,
      pollMs: 60_000,
      appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never,
      onError: (e: unknown) => void errors.push(e),
    })) as MissionsHandle;
    assert.ok(h?.http, "the overlord serves http");
    const srv = http.createServer((req, res) => {
      void h.http!(req, res).then((done) => {
        if (!done) res.writeHead(418).end();
      });
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    t.after(async () => {
      srv.closeAllConnections();
      srv.close();
      await h.close();
      fs.rmSync(stateDir, { recursive: true, force: true });
      fs.rmSync(configDir, { recursive: true, force: true });
    });
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/planner/lessons`;
    const call = async (method: string, p = "", body?: unknown) => {
      const r = await fetch(`${base}${p}`, { method, headers: { "trellis-login": "owner" }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
      return { status: r.status, body: (await r.json()) as Record<string, any> };
    };

    // nothing learned yet
    const empty = await call("GET");
    assert.equal(empty.status, 200, JSON.stringify(empty.body));
    assert.deepEqual(empty.body.apps, []);

    // the paused question arrives over the fleet bus, twice (a redelivery), then the second refusal of the same step
    core.emit(progress(1));
    core.emit(progress(1));
    core.emit(progress(2));
    // a plain progress line (no step_try) adds nothing
    core.emit(({ from: "n_eff", envelope: { kind: "task.progress", sender: "n_eff", payload: { task_id: "t-run3", mission_id: "m-run3", text: "Step 4 of 5: ..." } } }) as unknown as FleetDelivery);

    const journal = new PlanJournalStore(path.join(stateDir, "planner")).read(APP);
    assert.equal(journal.entries.length, 2, "the redelivered try counts once");
    assert.ok(fs.existsSync(path.join(stateDir, "planner", APP_FOLDER, "SKILL.md")));
    assert.ok(!fs.existsSync(path.join(stateDir, "skills", APP_FOLDER)), "not in the skills folder");

    const got = await call("GET");
    assert.equal(got.status, 200);
    assert.equal(got.body.apps.length, 1);
    assert.equal(got.body.apps[0].app, APP);
    assert.equal(got.body.apps[0].app_name, APP_NAME);
    const lessons = got.body.apps[0].lessons as Array<{ id: string; kind: string; text: string; refused?: number }>;
    const words = lessons.find((l) => l.kind === "words")!;
    assert.equal(words.refused, 2);
    assert.equal(words.text, 'the app did not show "Changi", "Airport" for "the map flies to Singapore Changi Airport" (refused 2 times); it showed: text "1.35N 103.99E"; text "Serangoon, Singapore"');

    // the owner: "This was done" on it, then Delete the agent's failed way
    const acc = await call("POST", "/accept", { app: APP, id: words.id });
    assert.equal(acc.status, 200, JSON.stringify(acc.body));
    const way = lessons.find((l) => l.kind === "way")!;
    const del = await call("POST", "/delete", { app: APP, id: way.id });
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const after = (await call("GET")).body.apps[0].lessons as Array<{ id: string; kind: string; accepted?: string }>;
    assert.deepEqual(after.map((l) => [l.id, l.accepted]), [[words.id, "owner"]]);
    // the planner's learned state for a step like this one is now there for the next plan's steps
    assert.equal(new PlanJournalStore(path.join(stateDir, "planner")).learnedShows(APP, SEARCH).length, 1);

    // a remote Live Flights refusal of another mission lands in the same app's journal
    core.emit(progress(1, { task_id: "t-run1", mission_id: "m-run1", step_try: { step: 3, seq: 1, app: APP, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way: { kind: "agent" }, used: "agent", tried: ["agent"], outcome: "refused", evidence: "no ON", page: LIVE_PAGE_76 } }));
    assert.ok(((await call("GET")).body.apps[0].lessons as Array<{ text: string }>).some((l) => l.text.includes('did not show "ON"')));

    // clearing needs the exact words
    assert.equal((await call("POST", "/clear", { confirm: "yes" })).status, 400);
    const cleared = await call("POST", "/clear", { confirm: "delete all planner lessons" });
    assert.equal(cleared.status, 200);
    assert.deepEqual((await call("GET")).body.apps[0].lessons, []);
    assert.ok(!errors.some((e) => /plan_journal/.test(String((e as Error)?.stack ?? e))), errors.map((e) => String((e as Error)?.stack ?? e)).join("\n"));
  });
}

// ---- merged from missions_r158b_journal_ends.test.ts ----------------------------------------------
// R158b (Reach's findings on the R158 planner journal) on the overlord's real wiring, for BOTH ways a step_try reaches the journal:
//  - a step of this machine's OWN minion (n-local / Ryzen: fleet.ts selfRunner -> missions.ts selfProgress), real startMissions + startFleet;
//  - a REMOTE minion's (effibit01): its task.progress envelope on the fleet bus (missions.ts subscribe).
// (1) a stopped step and an unanswered paused question (blocked) leave a journal entry; (2) the owner's Retry then a confirmed step leaves the
// way as worked 1, failed 0. Fakes only at the edge: the core, the app host, the page, the agent.
{
  const test = scoped(nodeTest.test, { approve: approveStarts, noPause: true });

  const SELF = "n-local";

  const SAID = "I switched the Live Flights layer: the data layers panel shows Live Flights: FALLBACK with 69 aircraft. Step done: yes";

  const OFF = ['page "God\'s Eye View"', 'switch "Live Flights: FALLBACK"', 'text "69 aircraft"'];

  const ON = ['page "God\'s Eye View"', 'switch "Live Flights: ON"', 'text "69 aircraft"'];

  const agentWay = (j: PlanJournal): WayLesson | undefined => j.lessons.find((l): l is WayLesson => l.kind === "way" && l.way.kind === "agent");

  /** This machine's own minion runs one Live Flights step; `then` drives the owner's answer to the paused question. */
  async function nLocal(then: (p: { core: FakeMissionsCore; missions: MissionsHandle; id: string; task: string; setPage: (p: string[]) => void; dir: string }) => Promise<void>): Promise<PlanJournal> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-nlocal-"));
    const core = selfCore(SELF);
    const errors: unknown[] = [];
    const onError = (e: unknown) => void errors.push(e);
    let page = [...OFF];
    const steps = [{ instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, assignee: `minion:${SELF}`, app_origin: MAP, kind: "once", way_hint: "agent" }];
    let missions: MissionsHandle | undefined;
    let fleet: FleetHandle | undefined;
    try {
      missions = (await startMissions({
        core: null,
        missionsCore: core as never,
        stateDir: dir,
        configDir: dir,
        pollMs: 60_000,
        abilitiesTimeoutMs: 20,
        runTurn: (async () => ({ text: JSON.stringify({ steps }) })) as never,
        appHost: { open: async () => ({ pane_id: "pane-1" }), close: async () => undefined, closeMission: async () => [] } as never,
        missionAgent: { runTurn: async () => ({ stop_reason: "end", text: SAID }) } as never,
        missionSteps: { look: async () => [...page], confirm: async (_s: unknown, p: string[]) => p.some((l) => /Live Flights: ON/.test(l)) } as never,
        onError,
      })) as MissionsHandle;
      const created = (await missions.web!.createMission({ text: "Live flights", fields: { systems: [MAP] } as never }, "human:cheng")) as { mission: { mission_id: string } };
      const id = created.mission.mission_id;
      await until(() => (missions!.web!.getPlan(id) as { mission: { state: string } } | null)?.mission.state === "planned", "planned");
      await missions.web!.startMission(id, "human:cheng");
      const task = String(core.ledger.find((e) => e.kind === "task_assigned" && e.payload.mission_id === id)!.payload.task_id);
      fleet = (await startFleet({
        core: null,
        fleetCore: core as never,
        stateDir: dir,
        configDir: dir,
        tickMs: 3_600_000,
        agents: { listAgents: async () => [{ agent: "overlord" }], runTurn: async () => ({ stop_reason: "end", text: "not a mission turn" }), cancelTurn: async () => undefined } as never,
        paneController: {} as never,
        missionRunner: missions.runner!,
        onError,
      })) as FleetHandle;
      await fleet.tick();
      // the step is refused and the task waits on the owner's question
      await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^I stopped at step 1 of 1/.test(String(e.payload.text))), "the paused question");
      await then({ core, missions, id, task, setPage: (p) => void (page = p), dir });
      await fleet.runner?.idle?.();
      assert.ok(!errors.some((e) => /plan_journal|step_try/.test(String((e as Error)?.stack ?? e))), errors.map((e) => String((e as Error)?.stack ?? e)).join("\n"));
      return new PlanJournalStore(path.join(dir, "planner")).read(MAP);
    } finally {
      await fleet?.close();
      await missions?.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  test("R158b n-local: the owner's Retry, then the step confirms: the planner's way lesson is worked 1, failed 0", async () => {
    const j = await nLocal(async ({ core, missions, id, task, setPage }) => {
      setPage([...ON]);
      await missions.chat!.post(id, { text: "Retry", to: `minion:${SELF}` }, "human:cheng");
      await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^Step 1 of 1 confirmed/.test(String(e.payload.text))), "the step confirms after Retry");
    });
    assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "confirmed"]);
    assert.deepEqual([agentWay(j)?.worked, agentWay(j)?.failed, agentWay(j)?.fails_in_row], [1, 0, 0], JSON.stringify(j.lessons));
  });

  test("R158b n-local: the owner's Stop to the paused question leaves a stopped entry after the refused one, and no extra count", async () => {
    const j = await nLocal(async ({ core, missions, id, task }) => {
      await missions.chat!.post(id, { text: "Stop", to: `minion:${SELF}` }, "human:cheng");
      await until(() => core.ledger.some((e) => e.kind === "task_blocked" && e.payload.task_id === task), "the task ends");
      await until(() => core.ledger.some((e) => e.kind === "task_progress" && e.payload.task_id === task && /^Step 1 of 1 stopped by you/.test(String(e.payload.text))), "the stopped line");
    });
    assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "stopped"]);
    assert.deepEqual([agentWay(j)?.worked ?? 0, agentWay(j)?.failed], [0, 1]);
  });

  // ---- a remote minion (effibit01): its task.progress envelopes on the fleet bus -------------------------------------------------------

  const remote = (seq: number, outcome: string, extra: Record<string, unknown> = {}): FleetDelivery =>
    ({
      from: "n_eff",
      envelope: {
        kind: "task.progress",
        sender: "n_eff",
        payload: {
          task_id: "t-eff",
          run_id: "run-eff",
          mission_id: "m-eff",
          text: `line ${seq}`,
          step_try: { step: 3, seq, app: REMOTE_APP, app_name: APP_NAME, instruction: LIVE.instruction, goal: LIVE.goal, done_when: LIVE.done_when, way: { kind: "agent" }, used: outcome === "stopped" || outcome === "blocked" ? "none" : "agent", tried: outcome === "stopped" ? [] : ["agent"], outcome, evidence: `e${seq}`, page: LIVE_PAGE_76, ...extra },
        },
      },
    }) as unknown as FleetDelivery;

  async function remoteJournal(send: (core: FakeMissionsCore) => void): Promise<PlanJournal> {
    const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "r158b-remote-"));
    const core = selfCore(SELF);
    const errors: unknown[] = [];
    const h = (await startMissions({ core: null, missionsCore: core as never, stateDir, configDir: stateDir, pollMs: 60_000, appHost: { open: async () => ({ pane_id: "p1" }), close: async () => {} } as never, onError: (e: unknown) => void errors.push(e) })) as MissionsHandle;
    try {
      send(core);
      assert.deepEqual(errors, []);
      return new PlanJournalStore(path.join(stateDir, "planner")).read(REMOTE_APP);
    } finally {
      await h.close();
      fs.rmSync(stateDir, { recursive: true, force: true });
    }
  }

  test("R158b remote (effibit01): refused, Retry, confirmed on the fleet bus: worked 1, failed 0", async () => {
    const j = await remoteJournal((core) => {
      core.emit(remote(1, "refused"));
      core.emit(remote(2, "confirmed", { page: ['switch "Live Flights: ON"'] }));
      core.emit(remote(2, "confirmed", { page: ['switch "Live Flights: ON"'] })); // a redelivery
    });
    assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "confirmed"]);
    assert.deepEqual([agentWay(j)?.worked, agentWay(j)?.failed], [1, 0], JSON.stringify(j.lessons));
  });

  test("R158b remote (effibit01): stopped and blocked reach the journal; stopped counts nothing, blocked after its refused question counts nothing more", async () => {
    const j = await remoteJournal((core) => {
      core.emit(remote(1, "refused"));
      core.emit(remote(2, "blocked"));
      core.emit(remote(3, "stopped"));
    });
    assert.deepEqual(j.entries.map((e) => e.outcome), ["refused", "blocked", "stopped"]);
    assert.deepEqual([agentWay(j)?.worked ?? 0, agentWay(j)?.failed], [0, 1]);
  });
}

// ---- v1.2.0 N17: startOverlord split into overlord_*.ts; the mission package exports the port types the casts hid ----------------------
test("N17: missions.ts holds no `never` cast and stays under 1000 lines; the overlord's parts live in overlord_*.ts without one", () => {
  const casts = (src: string) => src.match(/\bas never\b/g)?.length ?? 0;
  const src = fs.readFileSync(new URL("./missions.ts", import.meta.url), "utf8");
  assert.equal(casts(src), 0, "before: 62 casts hid where the node's adapters and the mission package's types drifted");
  assert.ok(src.split("\n").length < 1000, `missions.ts has ${src.split("\n").length} lines (before: 2391)`);
  for (const f of ["overlord_plan.ts", "overlord_judge.ts", "overlord_chat.ts", "overlord_web.ts"]) {
    assert.equal(casts(fs.readFileSync(new URL(`./${f}`, import.meta.url), "utf8")), 0, f);
  }
});

test("N17 pin: the overlord's web service answers a draft mission (list, plan, refusals, update, archive, delete) as before", async () => {
  const core = new FakeMissionsCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, onError: () => {} })) as MissionsHandle;
  type Talk = { runBusy(id: string): string | null; missionName(id: string): string | undefined; missionLineNames(id: string): { run(task?: string): number }; openMissions(): Array<{ mission_id: string }>; liveMissions(): Array<{ mission_id: string }> };
  try {
    const web = h.web!;
    const talk = web as unknown as Talk;
    const created = (await web.createMission({ text: "watch the river", name: "River" }, "human:cheng")) as { mission: { mission_id: string; state: string } };
    const id = created.mission.mission_id;
    assert.equal(created.mission.state, "draft");
    assert.ok((await web.listMissions()).some((m) => m.mission_id === id));
    assert.equal(await web.getPlan("m-none"), null, "an unknown mission has no plan (E_NOT_FOUND answers null)");
    const plan = (await web.getPlan(id))!;
    assert.deepEqual([plan.mission.mission_id, plan.mission.state, plan.plan], [id, "draft", null]);
    await assert.rejects(Promise.resolve().then(() => web.continueMission!(id, "human:cheng")), { name: "MissionWebError", code: "E_CONFLICT", message: /not blocked/ });
    await assert.rejects(Promise.resolve().then(() => web.stopMission!(id, "human:cheng")), { name: "MissionWebError", code: "E_CONFLICT", message: /not running or blocked/ });
    await assert.rejects(Promise.resolve().then(() => web.rerunMission!(id, "human:cheng")), { name: "MissionWebError" });
    assert.equal(await web.stopIfOpen!(id, "human:cheng"), null);
    assert.equal(await web.ownerConfirm!(id, "human:cheng"), null);
    assert.equal(talk.runBusy(id), null);
    assert.equal(talk.missionName(id), "River");
    assert.equal(talk.missionLineNames(id).run(), 1);
    assert.ok(talk.openMissions().some((m) => m.mission_id === id));
    assert.ok(!talk.liveMissions().some((m) => m.mission_id === id));
    const updated = (await web.updateMission!(id, { name: "River two" }, "human:cheng")) as { mission: { name?: string } };
    assert.equal(updated.mission.name, "River two");
    const other = ((await web.createMission({ text: "count the boats" }, "human:cheng")) as { mission: { mission_id: string } }).mission.mission_id;
    assert.deepEqual(await web.cleanupMissions!({ keep: [id] }, "human:cheng"), { archived: 1, count: 1, mission_ids: [other] });
    const archived = (await web.archiveMission!(id, "human:cheng")) as { mission: { archived?: unknown } };
    assert.ok(archived.mission.archived);
    const gone = (await web.deleteArchivedMissions!("human:cheng")) as { deleted: number; mission_ids: string[] };
    assert.deepEqual([gone.deleted, [...gone.mission_ids].sort()], [2, [id, other].sort()]);
  } finally {
    await h.close();
  }
});

test("create through the real router: plan_style and mode reach the store and the ledger", async () => {
  const core = new FakeMissionsCore("overlord");
  const h = (await startMissions({ core: null, missionsCore: core, pollMs: 60_000, onError: () => {} })) as MissionsHandle;
  const { mountMissionRoutes } = await import("../../mission/src/web/index.ts");
  const server = http.createServer();
  try {
    mountMissionRoutes(server, { service: h.web! });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
    const post = async (body: unknown) => {
      const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mission/api/missions`, {
        method: "POST",
        headers: { "content-type": "application/json", "Trellis-Login": "cheng" },
        body: JSON.stringify(body),
      });
      assert.equal(res.status, 201);
      return ((await res.json()) as { mission: { mission_id: string } }).mission.mission_id;
    };
    const modeSets = (id: string) => core.ledger.filter((e) => e.kind === "mission_mode_set" && (e.payload as { mission_id?: string }).mission_id === id);

    const plain = await post({ text: "no mode" });
    assert.deepEqual(modeSets(plain), [], "a mission created without mode records no mission_mode_set");

    const id = await post({ text: "two cards", fields: { plan_style: "cards" }, mode: "operator" });
    const got = (await h.web!.getPlan(id))!;
    assert.equal((got.mission as { plan_style?: string }).plan_style, "cards");
    const first = modeSets(id)[0]?.payload as { scope?: string; to?: string; by?: string } | undefined;
    assert.deepEqual([first?.scope, first?.to, first?.by], ["mission", "operator", "human:cheng"]);
  } finally {
    server.closeAllConnections();
    if (server.listening) await new Promise<void>((r) => server.close(() => r()));
    await h.close();
  }
});

// ---- v1.4.7 nc3: a machine that drops out: the task goes out again from the step that was running ----------------------
{
  const DROP_STEPS = ["Open the form", "Fill in the form", "Check the form", "Note the total", "Write it down"];
  const LEASE_MS = 60_000;

  interface Assign {
    to?: string;
    payload: Record<string, unknown>;
  }

  /** Real startMissions and startFleet on one state dir, fake core and card book; a fake clock for the leases. */
  async function dropWorld(judged = false) {
    const dir = tempDir("nc3-");
    const core = new FakeMissionsCore("overlord");
    const nodes: Array<Record<string, unknown>> = core.nodes as never;
    nodes.push({ node_id: "n1", name: "effibit01", status: "online", scopes: ["work"] });
    const errors: unknown[] = [];
    const onError = (e: unknown) => void errors.push(e);
    let clock = Date.parse("2026-12-24T08:00:00Z");
    let h!: MissionsHandle;
    let fleet!: FleetHandle;
    let open = false;
    // a mission ends by itself only on a main machine with a model turn; this one plans nothing, and a mission with no goals never asks it
    const judging = judged ? { runTurn: (async () => ({ text: "no plan" })) as never } : {};
    const start = async (): Promise<void> => {
      const cardBook = new CardBook();
      h = (await startMissions({ core: null, missionsCore: core as never, stateDir: dir, configDir: dir, pollMs: 60_000, abilitiesTimeoutMs: 20, cardBook, onError, ...judging })) as MissionsHandle;
      fleet = (await startFleet({ core: null, fleetCore: core as never, stateDir: dir, configDir: dir, tickMs: 3_600_000, cardBook, now: () => new Date(clock), onError })) as FleetHandle;
      open = true;
    };
    const stop = async (): Promise<void> => {
      if (!open) return;
      open = false;
      await fleet.close();
      await h.close();
    };
    cleanups.push(stop);
    await start();
    const store = () => fleet.tasks!.store;
    const assigns = (task_id: string): Assign[] => core.sent.filter((m) => m.kind === "task.assign" && m.payload.task_id === task_id) as never;
    const settle = async (cond: () => boolean, what: string): Promise<void> => {
      await waitFor(cond, 1500, what);
      await fleet.tick();
    };
    return {
      dir,
      core,
      nodes,
      errors,
      get h() {
        return h;
      },
      get fleet() {
        return fleet;
      },
      get web() {
        return h.web as any;
      },
      start,
      stop,
      store,
      assigns,
      async mission(): Promise<string> {
        const created = (await (h.web as any).createMission({ text: "Fill in the form on effibit01" }, "human:owner")) as { mission: { mission_id: string } };
        return created.mission.mission_id;
      },
      /** A mission with one five-step task on n1, sent once. */
      async work(): Promise<{ id: string; task_id: string }> {
        const id = await this.mission();
        const r = await this.web.takeWork({ mission_id: id, node: "n1", machine_name: "effibit01", request: { instruction: "Do the form", steps: DROP_STEPS }, by: "human:owner" });
        await h.poll();
        await fleet.tick();
        return { id, task_id: r.task_id as string };
      },
      async claim(task_id: string, from = "n1"): Promise<string> {
        const last = assigns(task_id).at(-1);
        assert.ok(last, `task.assign for ${task_id}`);
        const run_id = String(last.payload.run_id);
        core.deliver("task.claim", from, { task_id, run_id, lease_expires: new Date(clock + LEASE_MS).toISOString() });
        await settle(() => store().runs(task_id).some((x) => x.run_id === run_id), "the claim");
        return run_id;
      },
      async say(task_id: string, run_id: string, ...lines: string[]): Promise<void> {
        for (const text of lines) {
          const seen = () => core.ledger.filter((e) => e.kind === "task_progress" && e.payload.task_id === task_id && e.payload.text === text).length;
          const before = seen();
          core.deliver("task.progress", "n1", { task_id, run_id, text });
          await settle(() => seen() > before, `progress ${text}`);
        }
        await h.poll();
      },
      /** The lease runs out (with the 30 s grace): one reclaim pass, one dispatch pass. */
      async drop(): Promise<void> {
        clock += LEASE_MS + 31_000;
        await fleet.tick();
      },
      pass(): void {
        clock += LEASE_MS + 31_000;
      },
      chat: (id: string): string[] => h.chat!.list(id).map((m) => m.text),
    };
  }

  const bodyOf = (a: Assign): Record<string, any> => JSON.parse(String(a.payload.body));
  const dropLines = (lines: string[]): string[] => lines.filter((l) => /dropped out/.test(l));
  const goingOn = (step: number): string => `effibit01 dropped out. Going on from step ${step} of 5 when it is back.`;

  test("nc3: drop in step 3 of 5: the task goes out again from step 3 and the owner reads one plain line", async () => {
    const w = await dropWorld();
    const { id, task_id } = await w.work();
    const stored = w.store().get(task_id)!.body;
    const run = await w.claim(task_id);
    await w.say(task_id, run, "Step 1 of 5: Open the form", "Step 1 of 5 confirmed (agent): ok", "Step 2 of 5: Fill in the form", "Step 2 of 5 confirmed (agent): ok", "Step 3 of 5: Check the form", "Answer: Step 5 of 5 looks easy");
    await w.drop();
    await w.h.poll();
    const sent = w.assigns(task_id);
    assert.equal(sent.length, 2);
    assert.equal(sent[0]!.payload.body, stored, "the first send is the stored body");
    assert.notEqual(sent[1]!.payload.run_id, sent[0]!.payload.run_id);
    assert.equal(bodyOf(sent[1]!).resume_from_step, 3);
    assert.equal(bodyOf(sent[1]!).resume_after_drop, true);
    assert.deepEqual(bodyOf(sent[1]!).steps, JSON.parse(stored).steps);
    assert.equal(w.store().get(task_id)!.body, stored, "the queue's body is not rewritten");
    assert.deepEqual(dropLines(w.chat(id)), [goingOn(3)]);
    assert.deepEqual(w.chat(id).filter((l) => l.includes("lease_expired")), []);
  });

  test("nc3: drop right after step 2 was confirmed: the task goes on from step 3", async () => {
    const w = await dropWorld();
    const { id, task_id } = await w.work();
    const run = await w.claim(task_id);
    await w.say(task_id, run, "Step 1 of 5: Open the form", "Step 1 of 5 confirmed (agent): ok", "Step 2 of 5: Fill in the form", "Step 2 of 5 confirmed (agent): ok");
    await w.drop();
    await w.h.poll();
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_from_step, 3);
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_after_drop, true);
    assert.deepEqual(dropLines(w.chat(id)), [goingOn(3)]);
  });

  test("nc3: drop before any step: the task goes out from step 1, told it was a drop", async () => {
    const w = await dropWorld();
    const { id, task_id } = await w.work();
    await w.claim(task_id);
    await w.h.poll();
    await w.drop();
    await w.h.poll();
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_from_step, 1);
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_after_drop, true);
    assert.deepEqual(dropLines(w.chat(id)), [goingOn(1)]);
  });

  test("nc3: a card mission that drops gets the warning as an owner note, and no resume_from_step", async () => {
    const w = await dropWorld();
    const id = await w.mission();
    const card = {
      card_version: 1,
      card_id: `${id}/c1`,
      mission_id: id,
      mission_name: "Flight check",
      card_no: 1,
      cards: 1,
      title: "Find the callsign of the flight",
      objective: "One plain sentence.",
      apps: [{ app_id: "fr", source: "web", origin: "https://fr.example", name: "Radar", where: "canvas", owner_tab_rules: false }],
      constraints: [],
      limits: { wall_s: 600, idle_s: 150, soft_requests: 30 },
      information: { inputs: {}, from_cards: {}, skills_hint: [], learned: [], owner_notes: [] },
      gates: [{ id: "G1", says: "The flight is shown on the page", check: "page", expect: ["QFA"], required: true }],
      returns: { callsign: "string" },
      watch: null,
      mode: "operator",
      plan_approved: true,
      after: [],
    };
    const made = (await w.fleet.tasks!.create({ idempotency_key: "nc3-card", title: card.title, assignee: "minion:n1", mission_id: id, body: JSON.stringify({ mission_id: id, card }) } as never)) as { task: { task_id: string } };
    const task_id = made.task.task_id;
    await w.h.poll();
    await w.fleet.tick();
    await w.claim(task_id);
    await w.h.poll();
    await w.drop();
    const sent = w.assigns(task_id);
    assert.equal(sent.length, 2);
    const notes = bodyOf(sent[1]!).card.information.owner_notes as string[];
    assert.equal(notes.filter((n) => /dropped out/.test(n) && /Look at the app first/.test(n)).length, 1, `owner_notes: ${JSON.stringify(notes)}`);
    assert.equal("resume_from_step" in bodyOf(sent[1]!), false);
  });

  test("nc3: the main machine restarted in between: nothing goes out before the ledger is read, then from step 3", async () => {
    const w = await dropWorld();
    const { id, task_id } = await w.work();
    const run = await w.claim(task_id);
    await w.say(task_id, run, "Step 1 of 5: Open the form", "Step 1 of 5 confirmed (agent): ok", "Step 2 of 5: Fill in the form", "Step 2 of 5 confirmed (agent): ok", "Step 3 of 5: Check the form");
    await w.stop();
    w.pass();
    await w.start();
    await w.fleet.tick();
    assert.equal(w.assigns(task_id).length, 1, "nothing is sent before the first ledger read");
    await w.h.poll();
    await w.fleet.tick();
    await w.h.poll();
    assert.equal(w.assigns(task_id).length, 2);
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_from_step, 3);
    assert.equal(bodyOf(w.assigns(task_id)[1]!).resume_after_drop, true);
    assert.deepEqual(dropLines(w.chat(id)), [goingOn(3)]);
  });

  test("nc3: a second drop blocks on the step it had reached; Continue starts there, not as a drop", async () => {
    const w = await dropWorld();
    const { id, task_id } = await w.work();
    const run = await w.claim(task_id);
    await w.say(task_id, run, "Step 1 of 5: Open the form", "Step 1 of 5 confirmed (agent): ok", "Step 2 of 5: Fill in the form", "Step 2 of 5 confirmed (agent): ok", "Step 3 of 5: Check the form");
    await w.drop();
    assert.equal(w.assigns(task_id).length, 2);
    const again = await w.claim(task_id);
    assert.notEqual(again, run);
    await w.say(task_id, again, "Step 3 of 5 confirmed (agent): ok", "Step 4 of 5: Note the total");
    await w.drop();
    assert.equal(w.store().get(task_id)!.state, "blocked");
    assert.equal(w.store().get(task_id)!.block_reason, "failure_breaker");
    assert.equal(w.assigns(task_id).length, 2, "no third assign");
    await w.h.poll();
    assert.equal(w.web.getPlan(id).mission.block?.step, 4);
    const before = w.core.ledger.length;
    await w.web.continueMission(id, "human:owner");
    const made = w.core.ledger.slice(before).filter((e) => e.kind === "task_assigned");
    assert.equal(made.length, 1);
    const body = JSON.parse(String(made[0]!.payload.body));
    assert.equal(body.resume_from_step, 4);
    assert.equal("resume_after_drop" in body, false);
  });

  test("nc3: a capability task that goes to another machine starts as planned", async () => {
    const w = await dropWorld();
    const health: Array<Record<string, unknown>> = [{ node_id: "n1", state: "online" }, { node_id: "n2", state: "offline" }];
    w.nodes.push({ node_id: "n2", name: "effibit02", status: "online", scopes: ["work"] });
    (w.core as unknown as { health: unknown[] }).health = health;
    w.core.deliver("hello", "n1", { agents: [{ agent: "a", capabilities: ["web"] }] });
    w.core.deliver("hello", "n2", { agents: [{ agent: "a", capabilities: ["web"] }] });
    const id = await w.mission();
    const made = (await w.fleet.tasks!.create({ idempotency_key: "nc3-cap", title: "Do the form", assignee: "capability:web", mission_id: id, body: JSON.stringify({ mission_id: id, instruction: "Do the form", steps: DROP_STEPS }) } as never)) as { task: { task_id: string } };
    const task_id = made.task.task_id;
    const stored = w.store().get(task_id)!.body;
    await w.h.poll();
    await w.fleet.tick();
    assert.equal(w.assigns(task_id).at(-1)?.to, "n1");
    const run = await w.claim(task_id);
    await w.say(task_id, run, "Step 1 of 5: Open the form", "Step 1 of 5 confirmed (agent): ok", "Step 2 of 5: Fill in the form");
    health[0]!.state = "offline";
    health[1]!.state = "online";
    await w.drop();
    const sent = w.assigns(task_id);
    assert.equal(sent.length, 2);
    assert.equal(sent[1]!.to, "n2");
    assert.equal(sent[1]!.payload.body, stored, "the other machine has none of that work");
  });

  // ---- the results of the steps that ended before a drop reach the end report --------------------------------------

  const result = (n: number, over: Record<string, unknown> = {}) => ({ step: n, instruction: DROP_STEPS[n - 1]!, way: "agent", tried: ["agent"], confirmed: true, evidence: `seen ${n}`, ...over });
  const stepTryOf = (n: number, outcome: "confirmed" | "doubt") => ({ step: n, seq: n, app: "form", instruction: DROP_STEPS[n - 1]!, goal: DROP_STEPS[n - 1]!, done_when: DROP_STEPS[n - 1]!, way: { kind: "agent" }, used: "agent", tried: ["agent"], outcome, evidence: `seen ${n}`, page: [] });
  const stepLine = (n: number, over: string = "confirmed (agent): ok") => `Step ${n} of 5 ${over}`;
  type World = Awaited<ReturnType<typeof dropWorld>>;
  type Claimed = { id: string; task_id: string; run_id: string };

  /** One task.progress from n1 with the fields the runner puts beside the line. */
  async function progress(w: World, c: Claimed, text: string, extra: Record<string, unknown> = {}): Promise<void> {
    const seen = () => w.core.ledger.filter((e) => e.kind === "task_progress" && e.payload.task_id === c.task_id && e.payload.text === text).length;
    const before = seen();
    w.core.deliver("task.progress", "n1", { task_id: c.task_id, run_id: c.run_id, mission_id: c.id, text, ...extra });
    await waitFor(() => seen() > before, 1500, `progress ${text}`);
    await w.fleet.tick();
    await w.h.poll();
  }

  /** n1 ends the task; polls until the mission's end report is in the ledger. */
  async function finish(w: World, c: Claimed, step_results: unknown[]): Promise<{ steps: number[]; text: string }> {
    w.core.deliver("task.result", "n1", { task_id: c.task_id, run_id: c.run_id, mission_id: c.id, outcome: "done", text: "Done.", step_results });
    await waitFor(() => w.store().get(c.task_id)?.state === "done", 1500, "the task is done");
    const report = () => w.core.ledger.find((e) => e.kind === "mission_msg" && e.payload.msg_id === `report:${c.id}`);
    try {
      await waitFor(async () => (await w.h.poll(), report() !== undefined), 1500, "the end report");
    } catch {
      assert.fail(`no end report; the mission is ${w.web.getPlan(c.id).mission.state}`);
    }
    const p = report()!.payload as { text: string; report: { steps: Array<{ step: number }> } };
    return { steps: p.report.steps.map((s) => s.step), text: p.text };
  }

  async function started(w: World): Promise<Claimed> {
    const { id, task_id } = await w.work();
    return { id, task_id, run_id: await w.claim(task_id) };
  }

  /** Steps 1 and 2 (doubted) end, step 3 starts, the machine drops out, the task goes out again and n1 claims it. */
  async function dropAtStep3(w: World, line: (n: 1 | 2) => Record<string, unknown>): Promise<Claimed> {
    const c = await started(w);
    await progress(w, c, stepLine(1), line(1));
    await progress(w, c, stepLine(2, "not fully checked: the page is unclear. I am going on."), line(2));
    await progress(w, c, "Step 3 of 5: Check the form");
    await w.drop();
    assert.equal(w.assigns(c.task_id).length, 2, "the task goes out again");
    assert.equal(bodyOf(w.assigns(c.task_id)[1]!).resume_from_step, 3);
    return { ...c, run_id: await w.claim(c.task_id) };
  }

  const withResults = (n: 1 | 2) => ({ step_results: [result(n, n === 2 ? { doubt: true } : {})] });
  const rest = () => [result(3), result(4), result(5)];
  const assertAll = (r: { steps: number[]; text: string }) => {
    assert.deepEqual(r.steps, [1, 2, 3, 4, 5], r.text);
    assert.match(r.text, /step 2 \(Fill in the form\) was not fully checked/);
  };

  test("nc3: the end report after a drop still has the steps before it, and names the one not fully checked", async () => {
    const w = await dropWorld(true);
    const c = await dropAtStep3(w, withResults);
    assertAll(await finish(w, c, rest()));
  });

  test("nc3: the steps before a drop are still in the end report when the main machine restarted after the drop", async () => {
    const w = await dropWorld(true);
    const c = await dropAtStep3(w, withResults);
    await w.stop();
    await w.start();
    await w.h.poll();
    assertAll(await finish(w, c, rest()));
  });

  test("nc3: an older minion's step_try lines are enough to keep the steps before a drop", async () => {
    const w = await dropWorld(true);
    const c = await dropAtStep3(w, (n) => ({ step_try: stepTryOf(n, n === 2 ? "doubt" : "confirmed") }));
    assertAll(await finish(w, c, rest()));
  });

  test("nc3: a run that went back reports only the steps that stand at its end", async () => {
    const w = await dropWorld(true);
    const c = await started(w);
    for (const n of [1, 2, 3]) await progress(w, c, stepLine(n), { step_results: [result(n)] });
    assert.deepEqual((await finish(w, c, [result(1)])).steps, [1]);
  });
}
