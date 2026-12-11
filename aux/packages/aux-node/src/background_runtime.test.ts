// C18 (C17 review findings in background.ts, docs/78-v110-design.md 6.2, 6.3): an expired review never launches the
// agent, a job left 'running' is recovered on start, aux.toml [background] settle_s / cpu_pct are read, agents/background.toml
// is written when the node starts, a re-run gets what the earlier try saved, and the late owner_signal becomes a job.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { Projector, bgJob } from "../../memory/src/projection.ts";
import { fixture, type FakeLedger } from "../../memory/src/testdata/helpers.ts";
import { BackgroundService, DEFAULT_CPU_PCT, loadBackgroundConfig, type BackgroundAgentsPort } from "./background.ts";
import { BackgroundGate, type GateClock } from "./background_gate.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function ledgerClock(ledger: FakeLedger): GateClock {
  return { now: () => ledger.clock, setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 10)), clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout) };
}

function review(ledger: FakeLedger, turn: string, session: string, agent = "overlord"): void {
  ledger.push({ kind: "turn_outcome", agent_id: agent, session_id: session, payload: { turn_id: turn, session_id: session, agent_id: agent, goal: "g", result: "done", steps: 1, tools_failed: 0, owner_signal: "none", ms: 5, review: "3 tool calls" } });
}

async function harness(t: Parameters<typeof fixture>[0], o: { auxToml?: string; cpuPct?: number; db?: Awaited<ReturnType<typeof fixture>> } = {}) {
  const fx = o.db ?? (await fixture(t, { vectors: false }));
  const { db, ledger, dir } = fx;
  if (!o.db) ledger.clock = Date.parse("2026-12-09T10:00:00.000Z");
  const proj = new Projector({ db, read: ledger.read });
  const gate = new BackgroundGate({ settleMs: 0, claimFile: path.join(dir, `job-${Math.random()}.claim`) });
  const launches: Array<{ agent: string; opts: { caps?: { cpu_pct?: number } } }> = [];
  let running = false;
  const agents: BackgroundAgentsPort = {
    async startAgent(agent, opts) {
      launches.push({ agent, opts: opts as never });
      running = true;
      return { launch_id: "L-1" };
    },
    getRunningEntry: () => (running ? { peer: { notify: () => undefined, isClosed: false }, pid: 4242 } : null),
    async signalAgent() {
      return { ok: true };
    },
  };
  const configDir = path.join(dir, "config");
  fs.mkdirSync(path.join(configDir, "agents"), { recursive: true });
  if (!fs.existsSync(path.join(configDir, "agents", "overlord.toml"))) fs.writeFileSync(path.join(configDir, "agents", "overlord.toml"), 'persona = "P"\nrole = "planner"\nmodel = "m-1"\n');
  if (o.auxToml !== undefined) fs.writeFileSync(path.join(configDir, "aux.toml"), o.auxToml);
  const entrypoint = path.join(dir, "bg-main.ts");
  fs.writeFileSync(entrypoint, "// stand-in for the C18 runtime\n");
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
    entrypoint,
    ...(o.cpuPct !== undefined ? { cpuPct: o.cpuPct } : {}),
  });
  t.after(() => {
    svc.close();
    gate.close();
  });
  return { fx, ledger, db, svc, gate, launches, configDir, sync: () => proj.sync() };
}

test("agents/background.toml is written when the node starts, before any launch", async (t) => {
  const h = await harness(t);
  const file = path.join(h.configDir, "agents", "background.toml");
  assert.ok(fs.existsSync(file), "listed on the agents page from the start");
  const text = fs.readFileSync(file, "utf8");
  assert.match(text, /role = "background"/);
  assert.match(text, /Background work · ryzen/);
  assert.equal(h.launches.length, 0);
});

test("aux.toml [background] settle_s and cpu_pct are read; the launch uses cpu_pct", async (t) => {
  assert.deepEqual(loadBackgroundConfig(undefined), {});
  const h = await harness(t, { auxToml: "[background]\nsettle_s = 5\ncpu_pct = 20\n" });
  assert.deepEqual(loadBackgroundConfig(h.configDir), { settle_s: 5, cpu_pct: 20 });
  review(h.ledger, "t-1", "s-1");
  await h.svc.tick();
  assert.equal(h.launches.length, 1);
  assert.equal(h.launches[0]!.opts.caps?.cpu_pct, 20);

  const bad = await harness(t, { auxToml: "[background]\nsettle_s = -1\ncpu_pct = 400\n" });
  assert.deepEqual(loadBackgroundConfig(bad.configDir), {}, "out-of-range values are ignored");
  review(bad.ledger, "t-1", "s-1");
  await bad.svc.tick();
  assert.equal(bad.launches[0]!.opts.caps?.cpu_pct, DEFAULT_CPU_PCT);
});

test("readyCount does not count a review older than 7 days, so it never launches the agent", async (t) => {
  const h = await harness(t);
  review(h.ledger, "t-old", "s-1");
  await h.sync();
  assert.equal(h.svc.readyCount(), 1);
  h.ledger.clock += 8 * DAY;
  assert.equal(h.svc.readyCount(), 0, "the same 7-day expiry as the hand-out");
  await h.svc.tick();
  assert.equal(h.launches.length, 0, "nothing to do: no launch");
  assert.equal((await h.svc.next({ wait_ms: 0 })).job, null);
  assert.equal(bgJob(h.db, "review:t-old")!.state, "skipped");
});

test("a job left running by an aux-node that died is a failed try on start: attempt + 1, retried after 1 h", async (t) => {
  const first = await harness(t);
  review(first.ledger, "t-1", "s-1");
  const got = await first.svc.next({ wait_ms: 0 });
  assert.equal(got.job?.attempt, 1);
  assert.equal(bgJob(first.db, got.job!.job_id)!.state, "running");
  first.svc.close(); // aux-node dies holding the job (no bg.done)

  const again = await harness(t, { db: first.fx });
  assert.equal(await again.svc.recoverOrphans(), 1);
  const row = bgJob(again.db, got.job!.job_id)!;
  assert.equal(row.state, "waiting");
  assert.equal(row.attempts, 1, "counted as a failure");
  assert.equal(await again.svc.recoverOrphans(), 0, "once per process");
  assert.equal((await again.svc.next({ wait_ms: 0 })).job, null, "not before the retry wait");
  again.ledger.clock += HOUR + 1000;
  const retry = await again.svc.next({ wait_ms: 0 });
  assert.equal(retry.job?.job_id, got.job!.job_id);
  assert.equal(retry.job?.attempt, 2);
});

test("what a stopped try saved is handed to the next try as earlier_changes; a done try clears it", async (t) => {
  const h = await harness(t);
  review(h.ledger, "t-1", "s-1");
  const a = await h.svc.next({ wait_ms: 0 });
  assert.equal(a.job?.earlier_changes, undefined);
  await h.svc.done({ job_id: a.job!.job_id, status: "stopped", changes: ['saved fact "Owner deploys with pnpm."'] });
  const b = await h.svc.next({ wait_ms: 0 });
  assert.equal(b.job?.attempt, 1, "stopped keeps the attempt");
  assert.deepEqual(b.job?.earlier_changes, ['saved fact "Owner deploys with pnpm."']);
  await h.svc.done({ job_id: b.job!.job_id, status: "failed", error: "x", changes: ["skill create ship-it"] });
  h.ledger.clock += HOUR + 1000;
  const c = await h.svc.next({ wait_ms: 0 });
  assert.deepEqual(c.job?.earlier_changes, ['saved fact "Owner deploys with pnpm."', "skill create ship-it"]);
  await h.svc.done({ job_id: c.job!.job_id, status: "done", changes: [] });
  assert.equal(bgJob(h.db, c.job!.job_id)!.state, "done");
});

test("the late owner_signal: an outcome_signal job per turn whose session has a later owner message, once, never for the background agent", async (t) => {
  const h = await harness(t);
  const outcome = (turn: string, session: string, agent: string) =>
    h.ledger.push({ kind: "turn_outcome", agent_id: agent, session_id: session, payload: { turn_id: turn, session_id: session, agent_id: agent, goal: "g", result: "done", steps: 0, tools_failed: 0, owner_signal: "none", ms: 1 } });
  outcome("t-1", "s-1", "overlord");
  outcome("t-2", "s-2", "overlord"); // no later message
  outcome("t-3", "s-3", "background");
  h.ledger.userMsg("thanks", { agent_id: "overlord", session_id: "s-1" });
  h.ledger.userMsg("hm", { agent_id: "background", session_id: "s-3" });
  await h.sync();
  assert.equal(await h.svc.deriveOutcomeSignals(), 1);
  const row = bgJob(h.db, "outcome_signal:t-1")!;
  assert.equal(row.kind, "outcome_signal");
  assert.equal(row.for_agent, "overlord");
  assert.equal(row.ref, "t-1");
  assert.equal(bgJob(h.db, "outcome_signal:t-2"), undefined);
  assert.equal(bgJob(h.db, "outcome_signal:t-3"), undefined);
  assert.equal(await h.svc.deriveOutcomeSignals(), 0, "one job per turn");
});
