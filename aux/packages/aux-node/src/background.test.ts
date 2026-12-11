// C17 (Kheira v1.1.0, docs/78-v110-design.md 6.2, 6.3, 6.7): the background job queue and the background agent's launch.
// One job at a time (bg.next / bg.done), bg.stop at once, 3 failures -> gave_up with nothing in chat, launched with
// proc.launch caps {cpu_pct} and listed last with its machine label, sessions from bg_job_run, the job heartbeat.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import type { LedgerEvent } from "@trellis/aux-sdk";

import { Projector, bgJob, fleetShareOf, shareInput } from "../../memory/src/projection.ts";
import { SHARE_CHECKED_KIND, setFleetProposer } from "../../memory/src/propose.ts";
import { remember } from "../../memory/src/remember.ts";
import { fixture, type FakeLedger } from "../../memory/src/testdata/helpers.ts";
import { AgentManager } from "./agents.ts";
import { attachBackground, BackgroundService, resetNodeBackground, SCHEDULED_KINDS, type BackgroundAgentsPort } from "./background.ts";
import { BackgroundGate, type GateClock } from "./background_gate.ts";
import { getSessionHistory, listSessions } from "./sessions.ts";

const HOUR = 3_600_000;

function ledgerClock(ledger: FakeLedger): GateClock {
  return {
    now: () => ledger.clock,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 10)),
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
}

function review(ledger: FakeLedger, turn: string, session: string, agent = "overlord"): void {
  ledger.push({
    kind: "turn_outcome",
    agent_id: agent,
    session_id: session,
    payload: { turn_id: turn, session_id: session, agent_id: agent, goal: "g", result: "done", steps: 1, tools_failed: 0, owner_signal: "none", ms: 5, review: "3 tool calls" },
  });
}

interface Harness {
  ledger: FakeLedger;
  svc: BackgroundService;
  gate: BackgroundGate;
  logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }>;
  notified: Array<{ method: string; params: unknown }>;
  launches: Array<{ agent: string; opts: unknown }>;
  db: import("../../memory/src/db.ts").NodeDb;
  dir: string;
}

async function harness(t: Parameters<typeof fixture>[0], over: { entrypoint?: string; running?: () => boolean } = {}): Promise<Harness> {
  const { db, ledger, dir } = await fixture(t, { vectors: false });
  ledger.clock = Date.parse("2026-12-09T10:00:00.000Z");
  const proj = new Projector({ db, read: ledger.read });
  const gate = new BackgroundGate({ settleMs: 0, claimFile: path.join(dir, "job.claim") });
  const logs: Harness["logs"] = [];
  const notified: Harness["notified"] = [];
  const launches: Harness["launches"] = [];
  const agents: BackgroundAgentsPort = {
    async startAgent(agent, opts) {
      launches.push({ agent, opts });
      return { launch_id: "L-1" };
    },
    getRunningEntry: () => (over.running?.() ?? true ? { peer: { notify: (method: string, params?: unknown) => void notified.push({ method, params }), isClosed: false }, pid: 4242 } : null),
    async signalAgent() {
      return { ok: true };
    },
    async launchCaps() {
      return { enforced: false, note: "caps not enforced: no cgroup v2" };
    },
  };
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  fs.writeFileSync(path.join(configDir, "agents", "overlord.toml"), 'persona = "P"\nrole = "planner"\nmodel = "m-1"\n');
  const svc = new BackgroundService({
    gate,
    db: () => db,
    sync: () => proj.sync(),
    append: ledger.append,
    agents,
    configDir,
    stateDir: dir,
    machine: () => "ryzen",
    clock: ledgerClock(ledger),
    log: (level, msg, fields) => logs.push({ level, msg, ...(fields ? { fields } : {}) }),
    ...(over.entrypoint ? { entrypoint: over.entrypoint } : {}),
  });
  t.after(() => {
    svc.close();
    gate.close();
  });
  return { ledger, svc, gate, logs, notified, launches, db, dir };
}

test("one job is handed out at a time; bg.stop reaches the background agent at once and a stopped try keeps its attempt", async (t) => {
  const h = await harness(t);
  review(h.ledger, "t-1", "s-1");
  review(h.ledger, "t-2", "s-2");
  const first = await h.svc.next({ wait_ms: 0 });
  assert.equal(first.job?.kind, "review");
  assert.equal(first.job?.ref, "t-1");
  assert.equal(first.job?.attempt, 1);
  assert.equal(h.gate.held, true);
  await assert.rejects(() => h.svc.next({ wait_ms: 0 }), /still running/);

  // a turn starts: bg.stop to the background agent at once
  h.gate.onBusEvent({ agent: "overlord", turn_id: "x1", session_id: "s", type: "turn_start" });
  assert.deepEqual(h.notified.map((n) => n.method), ["bg.stop"]);
  assert.equal((h.notified[0]!.params as { job_id: string }).job_id, first.job!.job_id);
  await h.svc.done({ job_id: first.job!.job_id, status: "stopped" });
  assert.equal(h.gate.held, false);
  const row = bgJob(h.db, first.job!.job_id)!;
  assert.equal(row.state, "waiting", "the stopped job waits for the next idle window");
  assert.equal(row.attempts, 0, "stopped is not failed");

  // nothing is handed out while the turn runs; it is once the turn ended
  const waiting = h.svc.next({ wait_ms: 500 });
  setTimeout(() => h.gate.onBusEvent({ agent: "overlord", turn_id: "x1", session_id: "s", type: "turn_end" }), 50);
  const again = await waiting;
  assert.equal(again.job?.job_id, first.job!.job_id);
  assert.equal(again.job?.attempt, 1, "the same attempt after a stop");
  await h.svc.done({ job_id: again.job!.job_id, status: "done", changes: ["saved fact item:1"], model_calls: 2, cost_usd: 0.001 });
  assert.equal(bgJob(h.db, first.job!.job_id)!.state, "done");
});

test("a job that fails 3 times is gave_up: retried after 1 h and 6 h, a warn log line each time, nothing in chat", async (t) => {
  const h = await harness(t);
  review(h.ledger, "t-1", "s-1");
  for (let i = 1; i <= 3; i++) {
    const got = await h.svc.next({ wait_ms: 0 });
    assert.equal(got.job?.attempt, i, `try ${i}`);
    const r = await h.svc.done({ job_id: got.job!.job_id, status: "failed", error: "model said no; key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcd" });
    assert.equal(r.status, i < 3 ? "failed" : "gave_up");
    const row = bgJob(h.db, got.job!.job_id)!;
    if (i < 3) {
      assert.equal(row.state, "waiting");
      assert.equal((await h.svc.next({ wait_ms: 0 })).job, null, "not before the retry time");
      h.ledger.clock += (i === 1 ? 1 : 6) * HOUR + 1000;
    } else {
      assert.equal(row.state, "gave_up");
    }
  }
  assert.equal(h.logs.filter((l) => l.level === "warn" && l.msg === "background job").length, 3);
  assert.ok(!h.logs.some((l) => JSON.stringify(l).includes("ABCDEFGHIJKLMNOP")), "the error is masked");
  const kinds = new Set(h.ledger.events.map((e: LedgerEvent) => e.kind));
  for (const k of ["user_msg", "assistant_msg", "guard_notice"]) assert.equal(kinds.has(k), false, `no ${k}`);
  const runs = h.ledger.events.filter((e) => e.kind === "bg_job_run");
  assert.ok(runs.every((e) => e.agent_id === "background"));
  assert.deepEqual(runs.map((e) => (e.payload as { status: string }).status), ["started", "failed", "started", "failed", "started", "gave_up"]);
  assert.ok(runs.every((e) => String((e.payload as { error?: string }).error ?? "").length <= 300));
});

test("a review older than 7 days is dropped as skipped", async (t) => {
  const h = await harness(t);
  review(h.ledger, "t-old", "s-old");
  h.ledger.clock += 8 * 24 * HOUR;
  assert.equal((await h.svc.next({ wait_ms: 0 })).job, null);
  assert.equal(bgJob(h.db, "review:t-old")!.state, "skipped");
});

test("the background agent is launched with caps.cpu_pct when work waits, its unenforced cap is logged and shown on its row", async (t) => {
  const entry = path.join((await fixture(t, { vectors: false })).dir, "bg-main.ts");
  fs.writeFileSync(entry, "// fake C18 runtime\n");
  let running = false;
  const h = await harness(t, { entrypoint: entry, running: () => running });
  await h.svc.tick();
  assert.equal(h.launches.length, 0, "nothing waits: no launch");
  review(h.ledger, "t-1", "s-1");
  await h.svc.tick();
  assert.equal(h.launches.length, 1);
  assert.equal(h.launches[0]!.agent, "background");
  assert.deepEqual(h.launches[0]!.opts, { caps: { cpu_pct: 50 }, entrypoint: entry });
  assert.ok(h.logs.some((l) => l.level === "warn" && l.msg === "background agent CPU cap not enforced"));
  const profile = fs.readFileSync(path.join(h.dir, "config", "agents", "background.toml"), "utf8");
  assert.match(profile, /role = "background"/);
  assert.match(profile, /label = "Background work · ryzen"/);
  assert.match(profile, /model = "m-1"/);
  assert.match(profile, /toolsets = \["memory", "notes", "skills"\]/);
  assert.match(profile, /review = false/);
  running = true;
  const st = h.svc.status();
  assert.equal(st.label, "Background work · ryzen");
  assert.ok(st.issues.some((i) => i.startsWith("CPU cap not enforced")), st.line);
  assert.match(st.line, /^idle · 1 waiting/);
});

test("AgentManager passes caps and the background runtime to proc.launch, and lists the background agent last with its label", async (t) => {
  const { dir } = await fixture(t, { vectors: false });
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  for (const a of ["overlord", "background"]) fs.writeFileSync(path.join(configDir, "agents", `${a}.toml`), `persona = "P"\nrole = "r"\nmodel = "m"\n`);
  const calls: Array<{ m: string; p: Record<string, unknown> }> = [];
  const runs: LedgerEvent[] = [];
  const run = (seq: number, ts: string, payload: Record<string, unknown>): LedgerEvent =>
    ({ seq, event_id: `e${seq}`, node_id: "n", ts, agent_id: "background", session_id: "bg", turn_id: null, kind: "bg_job_run", principal: "aux", sensitivity: "internal", payload, payload_hash: "", prev_hash: "", hash: "" }) as LedgerEvent;
  runs.push(run(1, "2026-12-09T10:00:00.000Z", { job_id: "j1", kind: "review", for_agent: "overlord", status: "started", attempt: 1 }));
  runs.push(run(2, "2026-12-09T10:00:03.000Z", { job_id: "j1", kind: "review", for_agent: "overlord", status: "done", attempt: 1, ms: 3000, cost_usd: 0.001, changes: ["saved 1 fact"] }));
  runs.push(run(3, "2026-12-09T11:00:00.000Z", { job_id: "j2", kind: "curator", status: "gave_up", attempt: 3, error: "no model" }));
  const core = {
    endpoint: path.join(dir, "no-core.sock"),
    async invoke(m: string, p: Record<string, unknown>): Promise<unknown> {
      calls.push({ m, p });
      if (m === "proc.launch") return { launch_id: "L-1", endpoint: "x", pid: 7, os_user: "u" };
      if (m === "proc.signal") return { ok: true };
      if (m === "proc.list") return { launches: [] };
      throw new Error(`unexpected ${m}`);
    },
    async ledgerRead(req: { filter?: { kinds?: string[]; agent_id?: string } }): Promise<{ events: LedgerEvent[] }> {
      const f = req.filter ?? {};
      return { events: runs.filter((e) => (!f.kinds || f.kinds.includes(e.kind)) && (!f.agent_id || e.agent_id === f.agent_id)) };
    },
  };
  const mgr = new AgentManager({ core: core as never, configDir, busAttachTimeoutMs: 300 });
  await assert.rejects(() => mgr.startAgent("background", { caps: { cpu_pct: 50 }, entrypoint: "/opt/kheira/bg-main.ts" }));
  const launch = calls.find((c) => c.m === "proc.launch")!;
  assert.deepEqual(launch.p.caps, { cpu_pct: 50 });
  assert.equal((launch.p.argv as string[])[1], "/opt/kheira/bg-main.ts");
  assert.equal(launch.p.owner_agent, "background");

  // listed last, labelled with the machine, with its status line; sessions from bg_job_run (one per day)
  const { db } = await fixture(t, { vectors: false });
  attachBackground({ db: () => db, append: async () => [], machine: () => "ryzen" });
  t.after(() => resetNodeBackground());
  const list = await mgr.listAgents();
  assert.deepEqual(list.map((i) => i.agent), ["overlord", "background"], "the background agent is last (never a node's default agent)");
  assert.equal(list[1]!.label, "Background work · ryzen");
  assert.match(list[1]!.status ?? "", /^sleeping · 0 waiting/);
  assert.equal(list[1]!.sessions, 1);

  const sessions = await listSessions(core as never, "background");
  assert.deepEqual(sessions.map((s) => s.session_id), ["bg-2026-12-09"]);
  assert.equal(sessions[0]!.title, "Background work 2026-12-09: 2 jobs");
  const lines = (await getSessionHistory(core as never, "background", "bg-2026-12-09")).map((m) => (m.content[0] as { text: string }).text);
  assert.deepEqual(lines, [
    "10:00 Reviewed overlord's turn: done: saved 1 fact · 3 s · $0.001",
    "11:00 Looked after the skills: gave up after 3 tries: no model",
  ]);
  assert.ok((await getSessionHistory(core as never, "background", "bg-2026-12-09")).every((m) => m.kind === "assistant_msg"));
});

test("heartbeat: a scheduled kind with no run for 26 h is reported on the row; a kind never seen is seeded, not reported", async (t) => {
  const h = await harness(t);
  h.ledger.push({ kind: "cron_run", payload: { job_id: "system:background:daily", run_id: "r1", outcome: "ok" } });
  await h.svc.next({ wait_ms: 0 }).then((r) => h.svc.done({ job_id: r.job!.job_id, status: "done" })); // curator first (oldest)
  assert.deepEqual(h.svc.staleKinds(), [], "fresh: nothing stale, the other kinds are seeded");
  assert.ok(fs.existsSync(path.join(h.dir, "background-heartbeat.json")));
  h.ledger.clock += 27 * HOUR;
  const stale = h.svc.staleKinds();
  assert.ok(stale.some((s) => /^curator has not run since 2026-12-09 \d\d:\d\d$/.test(s)), JSON.stringify(stale));
  assert.equal(stale.length, 6, "the seeded kinds are stale too after 27 h (v1.1.2 M11: workflow is one of them; M12: share too)");
});

// v1.1.2 M11 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 3): the daily `workflow` job is a scheduled kind and
// is handed out with its input: the step fingerprints whose second ok run came since the job before (workflow_seen).
test("M11: bg.next hands the workflow job the fingerprints with a second ok run, after the other daily kinds", async (t) => {
  const h = await harness(t);
  assert.ok(SCHEDULED_KINDS.includes("workflow"));
  for (const [turn, agent] of [["t-1", "overlord"], ["t-2", "coder"]] as const) {
    for (const [i, tool] of ["browser", "read_file", "shell", "send_message"].entries()) {
      h.ledger.push({ kind: "tool_call", agent_id: agent, session_id: `s-${turn}`, turn_id: turn, payload: { tool_call_id: `${turn}-${i}`, tool, args: { path: `/tmp/${turn}-${i}` } } });
    }
    h.ledger.push({ kind: "turn_outcome", agent_id: agent, session_id: `s-${turn}`, turn_id: turn, payload: { turn_id: turn, session_id: `s-${turn}`, agent_id: agent, goal: "g", result: "done", steps: 4, tools_failed: 0, owner_signal: "none", ms: 5 } });
  }
  h.ledger.push({ kind: "cron_run", payload: { job_id: "system:background:daily", run_id: "r1", outcome: "ok" } });
  const kinds: string[] = [];
  let wf: Awaited<ReturnType<BackgroundService["next"]>>["job"] = null;
  for (let i = 0; i < 20 && !wf; i++) {
    const got = (await h.svc.next({ wait_ms: 0 })).job;
    if (!got) break;
    kinds.push(got.kind);
    if (got.kind === "workflow") wf = got;
    else await h.svc.done({ job_id: got.job_id, status: "done" });
  }
  assert.ok(wf, `no workflow job handed out: ${kinds.join(", ")}`);
  assert.equal(kinds.at(-1), "workflow", "after the other daily kinds");
  const runs = (wf.input as { runs: Array<{ first: unknown; second: unknown; steps: string[] }> }).runs;
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0]!.first, { turn_id: "t-1", agent: "overlord" });
  assert.deepEqual(runs[0]!.second, { turn_id: "t-2", agent: "coder" });
  assert.equal(runs[0]!.steps.length, 4);
  await h.svc.done({ job_id: wf.job_id, status: "done" });
  assert.equal(bgJob(h.db, wf.job_id)!.state, "done");
});

// v1.1.2 M12 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 5): the daily `share` job is a scheduled kind, handed
// out last with its input (shareInput); when it reports done, aux-node checks each lesson again and proposes only the clean
// ones through the minion's fleet.send (propose.ts fleetProposer), with from_node (this machine) and revision.
test("M12: the share job proposes ONLY the clean lesson; the owner's name, a key and a path never leave the machine", async (t) => {
  const h = await harness(t);
  assert.ok(SCHEDULED_KINDS.includes("share"));
  const sent: Array<{ kind: string; payload: Record<string, unknown> }> = [];
  setFleetProposer((m) => void sent.push(JSON.parse(JSON.stringify(m))));
  t.after(() => setFleetProposer(null));
  const plant = async (text: string, extra: { subject?: string; kind?: string } = {}): Promise<string> => {
    const src = h.ledger.userMsg("remember this", { agent_id: "overlord" });
    const r = await remember(h.db, { text, agent_id: "overlord", scope: "node", source_event_ids: [src.event_id], ...extra }, { append: h.ledger.append, now: () => h.ledger.clock });
    return r.item_id;
  };
  await plant("The owner's name is Cheng Ngom", { subject: "owner", kind: "name" });
  const ids = {
    owner: await plant("Lesson: ask Cheng before a deploy"),
    key: await plant("Lesson: use token sk-abc123def456ghi789jkl0 for the release"),
    path: await plant("Lesson: the build output lives in /home/ngom/projects/x"),
    clean: await plant("Lesson: run the tests before a deploy"),
  };
  h.ledger.push({ kind: "cron_run", payload: { job_id: "system:background:daily", run_id: "r1", outcome: "ok" } });
  const kinds: string[] = [];
  let share: Awaited<ReturnType<BackgroundService["next"]>>["job"] = null;
  for (let i = 0; i < 30 && !share; i++) {
    const got = (await h.svc.next({ wait_ms: 0 })).job;
    if (!got) break;
    kinds.push(got.kind);
    if (got.kind === "share") share = got;
    else await h.svc.done({ job_id: got.job_id, status: "done" });
  }
  assert.ok(share, `no share job handed out: ${kinds.join(", ")}`);
  assert.equal(kinds.at(-1), "share");
  assert.ok(kinds.indexOf("workflow") >= 0 && kinds.indexOf("workflow") < kinds.indexOf("share"), "share after workflow");
  assert.equal(sent.length, 0, "nothing is sent before the job reports done");
  const input = share.input as { lessons: Array<{ item_id: string; revision: number }>; private: string[] };
  assert.deepEqual(input.lessons.map((l) => l.item_id).sort(), Object.values(ids).sort());
  assert.ok(input.private.includes("cheng") && input.private.includes("ngom"), JSON.stringify(input.private));

  await h.svc.done({ job_id: share.job_id, status: "done" });
  assert.equal(bgJob(h.db, share.job_id)!.state, "done");
  // exactly ONE memory.propose, for the clean lesson, with this machine's name and the lesson's revision
  assert.equal(sent.length, 1, JSON.stringify(sent));
  assert.equal(sent[0]!.kind, "memory.propose");
  assert.equal(sent[0]!.payload.item_id, ids.clean);
  assert.equal(sent[0]!.payload.from_node, "ryzen");
  assert.equal(sent[0]!.payload.revision, 1);
  assert.equal(sent[0]!.payload.text, "Lesson: run the tests before a deploy");
  const wire = JSON.stringify(sent);
  for (const bad of ["Cheng", "Ngom", "ngom", "sk-abc", "/home/", ids.owner, ids.key, ids.path]) assert.ok(!wire.includes(bad), `${bad} never leaves: ${wire}`);
  // the three that stay: memory_share_checked (verdict node) on the ledger, and the reasons never quote the term
  const checked = h.ledger.events.filter((e) => e.kind === SHARE_CHECKED_KIND).map((e) => e.payload as Record<string, unknown>);
  assert.deepEqual(checked.map((c) => c.item_id).sort(), [ids.owner, ids.key, ids.path].sort());
  assert.ok(checked.every((c) => c.verdict === "node" && c.revision === 1), JSON.stringify(checked));
  assert.ok(!JSON.stringify(checked).toLowerCase().includes("cheng"));
  const proposed = h.ledger.events.filter((e) => e.kind === "memory_proposed").map((e) => e.payload as Record<string, unknown>);
  assert.deepEqual(proposed.map((p) => [p.item_id, p.from_node, p.revision]), [[ids.clean, "ryzen", 1]]);
  // the job's changes say what happened
  const run = h.ledger.events.filter((e) => e.kind === "bg_job_run" && (e.payload as { job_id?: string }).job_id === share!.job_id && (e.payload as { status?: string }).status === "done");
  const changes = ((run.at(-1)?.payload as { changes?: string[] } | undefined)?.changes ?? []).join("\n");
  assert.match(changes, /1 lesson shared with the other machines \(from ryzen\)/);
  assert.match(changes, /3 lessons stay on this machine/);
  // after sync: nothing left to offer; the clean lesson is shared at revision 1 and fleet scope, the rest stay node
  await new Projector({ db: h.db, read: h.ledger.read }).sync();
  assert.deepEqual(shareInput(h.db).lessons, []);
  assert.equal(fleetShareOf(h.db, ids.clean)?.state, "shared");
  assert.equal(fleetShareOf(h.db, ids.owner)?.state, "node");
  assert.equal((h.db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(ids.clean) as { scope: string }).scope, "fleet");
  assert.equal((h.db.stmt("SELECT scope FROM memory_items WHERE item_id = ?").get(ids.path) as { scope: string }).scope, "node");
});

test("M12: no fleet link -> the share job sends nothing and the clean lesson waits; a send error offers it again", async (t) => {
  const h = await harness(t);
  setFleetProposer(null);
  t.after(() => setFleetProposer(null));
  const src = h.ledger.userMsg("remember this", { agent_id: "overlord" });
  const { item_id } = await remember(h.db, { text: "Lesson: run the tests before a deploy", agent_id: "overlord", scope: "node", source_event_ids: [src.event_id] }, { append: h.ledger.append, now: () => h.ledger.clock });
  const runShareJob = async (): Promise<void> => {
    h.ledger.clock += 24 * HOUR;
    h.ledger.push({ kind: "cron_run", payload: { job_id: "system:background:daily", run_id: `r-${h.ledger.clock}`, outcome: "ok" } });
    for (let i = 0; i < 30; i++) {
      const got = (await h.svc.next({ wait_ms: 0 })).job;
      if (!got) break;
      await h.svc.done({ job_id: got.job_id, status: "done" });
      if (got.kind === "share") return;
    }
    assert.fail("no share job handed out");
  };
  await runShareJob();
  assert.equal(h.ledger.events.filter((e) => e.kind === "memory_proposed").length, 0);
  assert.deepEqual(shareInput(h.db).lessons.map((l) => l.item_id), [item_id], "still offered");

  // a send that fails: memory_proposed is on the ledger, then a retry check; the lesson is offered again
  setFleetProposer(() => {
    throw new Error("fleet down");
  });
  await runShareJob();
  await new Projector({ db: h.db, read: h.ledger.read }).sync();
  const retry = h.ledger.events.filter((e) => e.kind === SHARE_CHECKED_KIND).map((e) => e.payload as Record<string, unknown>);
  assert.deepEqual(retry.map((r) => [r.item_id, r.verdict]), [[item_id, "retry"]]);
  assert.deepEqual(shareInput(h.db).lessons.map((l) => l.item_id), [item_id], "offered again");
  const row = h.db.db.prepare("SELECT scope FROM memory_items WHERE item_id = ?").get(item_id) as { scope: string };
  assert.equal(row.scope, "node", "it never left: back to node scope");
});
