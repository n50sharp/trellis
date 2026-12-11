// T044 step 5: CronService & aux.v1 cron.* tests (fake core, fake agent bus peer, fake clock).
// Specification references:
// - docs/spec/01-prd.md E06-S02, E06-S05 (rest), E08-S05 (rest)
// - specs/005-m1-agent-works-unattended/spec.md scenario 4
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 5
// - schema/v1/aux-api.json (cron.*), schema/v1/events.json (cron_job, cron_run, model_change)

import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { AgentManager } from "./agents.ts";
import { startAuxApiServer } from "./api.ts";
import { CronService, HANDOVER_DAY_JOB_ID, HANDOVER_WEEK_JOB_ID } from "./cron.ts";
import { coreAppendFn, coreReadFn, MemoryService } from "./memory.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";
import type { SchedulerClock } from "../../scheduler/src/index.ts";

class FakeClock implements SchedulerClock {
  #now: number;
  #nextId = 1;
  #timers = new Map<number, { at: number; fn: () => unknown }>();

  constructor(iso: string) {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) throw new Error(`invalid iso: ${iso}`);
    this.#now = ms;
  }

  now(): number {
    return this.#now;
  }

  setTimeout(fn: () => unknown, ms: number): number {
    const id = this.#nextId++;
    this.#timers.set(id, { at: this.#now + Math.max(0, ms), fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.#timers.delete(handle as number);
  }

  async advanceBy(ms: number): Promise<void> {
    const target = this.#now + ms;
    for (;;) {
      let soonest: { id: number; at: number; fn: () => unknown } | null = null;
      for (const [id, t] of this.#timers) {
        if (t.at <= target && (!soonest || t.at < soonest.at)) {
          soonest = { id, ...t };
        }
      }
      if (!soonest) break;
      this.#timers.delete(soonest.id);
      this.#now = soonest.at;
      await soonest.fn();
      await new Promise((r) => setTimeout(r, 0));
    }
    this.#now = target;
  }
}

const CODER_TOML = `schema_version = 1
persona = "Coder"
role = "coder"
model = "claude-sonnet-4-6"
`;

test("cron.create, list, get, update, pause, resume, delete and validation error codes", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const core = await startFakeCore(dir);
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
  });
  const cli = await connect(srv.socketPath);

  try {
    // Validation errors use errors.json codes only
    await assert.rejects(
      () =>
        cli.call("cron.create", {
          name: "bad-spec",
          spec: "not a cron",
          agent_id: "coder",
          prompt: "hi",
        }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );
    await assert.rejects(
      () =>
        cli.call("cron.create", {
          name: "bad-tz",
          spec: "0 9 * * *",
          tz: "Mars/Olympus",
          agent_id: "coder",
          prompt: "hi",
        }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );
    await assert.rejects(
      () =>
        cli.call("cron.create", {
          name: "bad-overlap",
          spec: "every 5m",
          agent_id: "coder",
          prompt: "hi",
          overlap: "queue",
        }),
      (err: unknown) => err instanceof CoreError && err.code === "E_BAD_REQUEST",
    );
    await assert.rejects(
      () => cli.call("cron.get", { job_id: "missing-job" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );
    await assert.rejects(
      () => cli.call("cron.run_output", { run_id: "missing-run" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );

    // Create
    const created = await cli.call<{ job: { job_id: string; name: string; spec: string; enabled: boolean } }>(
      "cron.create",
      {
        name: "nightly-check",
        spec: "every 15m",
        agent_id: "coder",
        prompt: "Check repo status",
        skills: ["status"],
        grace_s: 300,
        overlap: "skip",
      },
    );
    assert.equal(created.job.job_id, "nightly-check");
    assert.equal(created.job.name, "nightly-check");
    assert.equal(created.job.enabled, true);

    // Duplicate name -> E_CONFLICT
    await assert.rejects(
      () =>
        cli.call("cron.create", {
          name: "nightly-check",
          spec: "every 15m",
          agent_id: "coder",
          prompt: "Duplicate",
        }),
      (err: unknown) => err instanceof CoreError && err.code === "E_CONFLICT",
    );

    // List & Get
    const listed = await cli.call<{ jobs: Array<{ job_id: string }> }>("cron.list", { agent_id: "coder" });
    assert.deepEqual(
      listed.jobs.map((j) => j.job_id),
      ["nightly-check"],
    );
    const fetched = await cli.call<{ job: { prompt: string; skills: string[] } }>("cron.get", {
      job_id: "nightly-check",
    });
    assert.equal(fetched.job.prompt, "Check repo status");
    assert.deepEqual(fetched.job.skills, ["status"]);

    // Update
    const updated = await cli.call<{ job: { prompt: string; spec: string; model: string | null } }>("cron.update", {
      job_id: "nightly-check",
      spec: "every 30m",
      prompt: "Updated check",
      model: "gpt-5",
    });
    assert.equal(updated.job.spec, "every 30m");
    assert.equal(updated.job.prompt, "Updated check");
    assert.equal(updated.job.model, "gpt-5");

    // Pause & Resume
    const paused = await cli.call<{ job: { enabled: boolean; next_run_at: string | null } }>("cron.pause", {
      job_id: "nightly-check",
    });
    assert.equal(paused.job.enabled, false);
    assert.equal(paused.job.next_run_at, null);

    const resumed = await cli.call<{ job: { enabled: boolean; next_run_at: string | null } }>("cron.resume", {
      job_id: "nightly-check",
    });
    assert.equal(resumed.job.enabled, true);
    assert.ok(resumed.job.next_run_at);

    // Delete -> removed from list & get returns E_NOT_FOUND; can recreate same name afterwards
    const del = await cli.call<{ ok: boolean; job_id: string }>("cron.delete", { job_id: "nightly-check" });
    assert.equal(del.ok, true);
    const afterDelList = await cli.call<{ jobs: Array<{ job_id: string }> }>("cron.list", { agent_id: "coder" });
    assert.equal(afterDelList.jobs.length, 0);
    await assert.rejects(
      () => cli.call("cron.get", { job_id: "nightly-check" }),
      (err: unknown) => err instanceof CoreError && err.code === "E_NOT_FOUND",
    );

    const recreated = await cli.call<{ job: { job_id: string } }>("cron.create", {
      name: "nightly-check",
      spec: "every 5m",
      agent_id: "coder",
      prompt: "Recreated",
    });
    assert.equal(recreated.job.job_id, "nightly-check");
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("interval job fires, stores output blob via core, records cron_run transitions, and shows in cron.runs/run_output", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");

  const receivedTurns: Array<{ session_id: string; turn_id: string; text: string; model?: string; skills?: string[] }> =
    [];
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          const p = raw as { session_id: string; turn_id: string; text: string; model?: string; skills?: string[] };
          receivedTurns.push(p);
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: `Report output #${receivedTurns.length}` }] },
          });
          return { stop_reason: "end", usage: { input: 5, output: 3 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    schedulerClock: clock,
  });
  const cli = await connect(srv.socketPath);

  try {
    await cli.call("agent.start", { agent: "coder" });
    await cli.call("cron.create", {
      name: "interval-report",
      spec: "every 5m",
      agent_id: "coder",
      prompt: "Generate status report",
      skills: ["reporting", "metrics"],
    });

    await clock.advanceBy(5 * 60_000);
    await waitFor(() => receivedTurns.length === 1, 2000, "interval job turn.run");
    assert.equal(receivedTurns[0]!.text, "Generate status report");
    assert.deepEqual(receivedTurns[0]!.skills, ["reporting", "metrics"]);

    // The projection is a view over the ledger: wait for the ledger event AND the projected
    // row, otherwise a loaded machine reads the row while it still says "running".
    await waitFor(() => {
      const evs = core.ledger.filter((e) => e.kind === "cron_run");
      return evs.some((e) => (e.payload as { outcome?: string }).outcome === "ok");
    }, 2000, "cron_run ok event");
    await waitFor(async () => {
      const res = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
        job_id: "interval-report",
        limit: 10,
      });
      return res.runs.length === 1 && res.runs[0]!.outcome === "ok";
    }, 5000, "cron.runs projected ok");

    const runsRes = await cli.call<{
      runs: Array<{
        run_id: string;
        outcome: string;
        started_at: string;
        finished_at: string | null;
        agent_id: string | null;
        session_id: string | null;
        trigger: string;
        output_ref: string | null;
      }>;
    }>("cron.runs", { job_id: "interval-report", limit: 10 });
    assert.equal(runsRes.runs.length, 1);
    const run = runsRes.runs[0]!;
    assert.equal(run.outcome, "ok");
    assert.equal(run.agent_id, "coder");
    assert.equal(run.session_id, receivedTurns[0]!.session_id);
    assert.equal(run.trigger, "schedule");
    assert.ok(run.started_at);
    assert.ok(run.finished_at);
    assert.ok(run.output_ref?.startsWith("sha256:"));
    assert.equal(core.blobPuts, 1, "output stored via core blob.put");

    const outRes = await cli.call<{ run_id: string; output_ref: string; output: string }>("cron.run_output", {
      run_id: run.run_id,
    });
    assert.equal(outRes.run_id, run.run_id);
    assert.equal(outRes.output_ref, run.output_ref);
    assert.equal(outRes.output, "Report output #1");
    assert.equal(core.blobGets, 1, "output fetched via core blob.get");

    // Verify ledger run status transitions: queued -> running -> ok
    const runOutcomes = core.ledger
      .filter((e) => e.kind === "cron_run" && (e.payload as { run_id?: string }).run_id === run.run_id)
      .map((e) => (e.payload as { outcome: string }).outcome);
    assert.deepEqual(runOutcomes, ["queued", "running", "ok"]);
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("dispatch killed halfway then restart does not fire twice (at most once)", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");
  const clock1 = new FakeClock("2026-11-21T10:00:00.000Z");

  let turnCalls = 0;
  let holdTurnResolve: (() => void) | null = null;
  let turnEnteredResolve: (() => void) | null = null;
  const turnEntered = new Promise<void>((resolve) => {
    turnEnteredResolve = resolve;
  });

  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", async (raw) => {
          turnCalls++;
          const p = raw as { session_id: string; turn_id: string };
          if (turnCalls === 1) {
            turnEnteredResolve?.();
            await new Promise<void>((resolve) => {
              holdTurnResolve = resolve;
            });
          }
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: "ok" }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  const client1 = new CoreClient({ endpoint: core.endpoint });
  const srv1 = await startAuxApiServer({
    core: client1,
    socketPath: tempEndpoint(dir, "aux1"),
    configDir,
    stateDir,
    schedulerClock: clock1,
  });
  const cli1 = await connect(srv1.socketPath);

  let srv2: Awaited<ReturnType<typeof startAuxApiServer>> | null = null;
  let cli2: Awaited<ReturnType<typeof connect>> | null = null;
  const client2 = new CoreClient({ endpoint: core.endpoint });

  try {
    await cli1.call("agent.start", { agent: "coder" });
    await cli1.call("cron.create", {
      name: "at-most-once-job",
      spec: "every 10m",
      agent_id: "coder",
      prompt: "Run once",
    });

    // Advance to 10:10 -> enters dispatch and stalls mid-turn.
    const advP = clock1.advanceBy(10 * 60_000);
    await turnEntered;
    assert.equal(turnCalls, 1);

    // Simulate kill halfway through dispatch: abort agent bus + close aux server.
    holdTurnResolve?.();
    core.agents.get("coder")?.peer.close();
    await advP;
    cli1.close();
    await srv1.close();
    await client1.close();

    // Restart at 10:11 (before next slot 10:20) -> must NOT fire 10:10 again.
    const clock2 = new FakeClock("2026-11-21T10:11:00.000Z");
    srv2 = await startAuxApiServer({
      core: client2,
      socketPath: tempEndpoint(dir, "aux2"),
      configDir,
      stateDir,
      schedulerClock: clock2,
    });
    cli2 = await connect(srv2.socketPath);
    await cli2.call("agent.start", { agent: "coder" });

    const jobAfterRestart = await cli2.call<{ job: { next_run_at: string } }>("cron.get", {
      job_id: "at-most-once-job",
    });
    assert.equal(jobAfterRestart.job.next_run_at, "2026-11-21T10:20:00.000Z");
    assert.equal(turnCalls, 1, "10:10 slot must not double-fire after crash/restart");

    // Advance to 10:20 -> fires the next scheduled slot.
    await clock2.advanceBy(9 * 60_000);
    await waitFor(() => turnCalls === 2, 2000, "next scheduled slot at 10:20");
  } finally {
    holdTurnResolve?.();
    cli2?.close();
    await srv2?.close();
    await client2.close();
    await core.close();
  }
});

test("missed run inside grace runs once at start; outside grace is recorded as missed", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");

  let turns = 0;
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          turns++;
          const p = raw as { session_id: string; turn_id: string; text: string };
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: `ran:${p.text}` }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });

  // Seed jobs at 10:00 with next_run_at = 10:10, then shut down before 10:10.
  const clock1 = new FakeClock("2026-11-21T10:00:00.000Z");
  const mem1 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents1 = new AgentManager({ core: client, configDir, memory: mem1 });
  const cron1 = new CronService({ core: client, memory: mem1, agents: agents1, configDir, stateDir, clock: clock1 });
  await cron1.start();
  await cron1.create({
    name: "grace-ok",
    spec: "every 1h",
    agent_id: "coder",
    prompt: "inside grace",
    grace_s: 600,
  });
  await cron1.create({
    name: "grace-expired",
    spec: "every 1h",
    agent_id: "coder",
    prompt: "outside grace",
    grace_s: 60,
  });
  await cron1.stop();
  agents1.closeAll();
  await mem1.close();

  // Restart at 11:05 (5 minutes after 11:00 slot -> inside 600s grace, outside 60s grace) with agent running.
  const clock2 = new FakeClock("2026-11-21T11:05:00.000Z");
  const mem2 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents2 = new AgentManager({ core: client, configDir, memory: mem2 });
  await agents2.startAgent("coder");
  const cron2 = new CronService({ core: client, memory: mem2, agents: agents2, configDir, stateDir, clock: clock2 });

  try {
    await cron2.start();
    assert.equal(turns, 1, "only the job inside grace runs once at start");

    const okRuns = (await cron2.runs({ job_id: "grace-ok" })).runs;
    assert.equal(okRuns.length, 1);
    assert.equal(okRuns[0]!.outcome, "ok");
    assert.equal(okRuns[0]!.trigger, "catchup");

    const missedRuns = (await cron2.runs({ job_id: "grace-expired" })).runs;
    assert.equal(missedRuns.length, 1);
    assert.equal(missedRuns[0]!.outcome, "missed");
  } finally {
    await cron2.stop();
    agents2.closeAll();
    await mem2.close();
    await client.close();
    await core.close();
  }
});

test("one-shot job fires once and closes", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");

  let runs = 0;
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          runs++;
          const p = raw as { session_id: string; turn_id: string };
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: "one-shot done" }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    schedulerClock: clock,
  });
  const cli = await connect(srv.socketPath);

  try {
    await cli.call("agent.start", { agent: "coder" });
    await cli.call("cron.create", {
      name: "one-shot-reminder",
      spec: "2026-11-21T10:05:00.000Z",
      agent_id: "coder",
      prompt: "Fire once",
    });

    await clock.advanceBy(5 * 60_000);
    await waitFor(() => runs === 1, 2000, "one-shot fires once");

    await waitFor(async () => {
      const g = await cli.call<{ job: { enabled: boolean; next_run_at: string | null; one_shot: boolean; last_outcome: string } }>(
        "cron.get",
        { job_id: "one-shot-reminder" },
      );
      return g.job.enabled === false && g.job.last_outcome === "ok";
    }, 2000, "one-shot job closed");

    const finalJob = await cli.call<{ job: { enabled: boolean; next_run_at: string | null; one_shot: boolean } }>(
      "cron.get",
      { job_id: "one-shot-reminder" },
    );
    assert.equal(finalJob.job.one_shot, true);
    assert.equal(finalJob.job.enabled, false);
    assert.equal(finalJob.job.next_run_at, null);

    await clock.advanceBy(60 * 60_000);
    assert.equal(runs, 1, "closed one-shot must not fire again");
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("non-UTC time zone, per-job model produces model_change, and agent_not_running records error without silent retry", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  // 2026-11-21T13:59:00Z = 08:59:00 EST (America/New_York, UTC-5)
  const clock = new FakeClock("2026-11-21T13:59:00.000Z");

  const observedTurns: Array<{ model?: string; ledgerLenAtTurn: number }> = [];
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          const p = raw as { session_id: string; turn_id: string; model?: string };
          observedTurns.push({ model: p.model, ledgerLenAtTurn: core.ledger.length });
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: `ran with ${p.model}` }] },
          });
          return { stop_reason: "end", usage: { input: 2, output: 2 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    schedulerClock: clock,
  });
  const cli = await connect(srv.socketPath);

  try {
    // 1. Agent paused (owner-stopped) -> recorded error with agent_not_running, not retried silently
    await cli.call("agent.start", { agent: "coder" });
    await cli.call("agent.signal", { agent: "coder", signal: "pause" });

    await cli.call("cron.create", {
      name: "ny-morning",
      spec: "0 9 * * *",
      tz: "America/New_York",
      agent_id: "coder",
      prompt: "Good morning NY",
      model: "gpt-5",
    });

    const jobInfo = await cli.call<{ job: { next_run_at: string; tz: string } }>("cron.get", { job_id: "ny-morning" });
    assert.equal(jobInfo.job.tz, "America/New_York");
    assert.equal(jobInfo.job.next_run_at, "2026-11-21T14:00:00.000Z", "09:00 EST maps to 14:00 UTC");

    // Advance 1 minute while agent is paused -> fires, records agent_not_running
    await clock.advanceBy(60_000);
    await waitFor(
      async () => {
        const res = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", { job_id: "ny-morning" });
        return res.runs.length === 1 && (res.runs[0]!.outcome === "error" || res.runs[0]!.outcome === "ok");
      },
      2000,
      "agent_not_running recorded",
    );
    const errRuns = (await cli.call<{ runs: Array<{ outcome: string; error: string }> }>("cron.runs", { job_id: "ny-morning" })).runs;
    assert.equal(errRuns[0]!.outcome, "error");
    assert.equal(errRuns[0]!.error, "agent_not_running");
    assert.equal(observedTurns.length, 0);

    // Advance 5 minutes -> not retried silently while waiting for tomorrow
    await clock.advanceBy(5 * 60_000);
    assert.equal((await cli.call<{ runs: unknown[] }>("cron.runs", { job_id: "ny-morning" })).runs.length, 1);

    // 2. Resume agent and trigger run_now -> model_change scope=job appended BEFORE turn.run
    await cli.call("agent.signal", { agent: "coder", signal: "resume" });
    const manualRes = await cli.call<{ run: { outcome: string; model: string; session_id: string } }>("cron.run_now", {
      job_id: "ny-morning",
    });
    assert.equal(manualRes.run.outcome, "ok");
    assert.equal(manualRes.run.model, "gpt-5");
    assert.equal(observedTurns.length, 1);
    assert.equal(observedTurns[0]!.model, "gpt-5");

    const mcIdx = core.ledger.findIndex(
      (e) =>
        e.kind === "model_change" &&
        (e.payload as { scope?: string; from?: string; to?: string }).scope === "job",
    );
    assert.ok(mcIdx >= 0, "expected model_change ledger event with scope=job");
    assert.ok(mcIdx < observedTurns[0]!.ledgerLenAtTurn, "model_change must be appended before turn.run");
    const mcPayload = core.ledger[mcIdx]!.payload as { scope: string; from: string; to: string };
    assert.deepEqual(mcPayload, { scope: "job", from: "claude-sonnet-4-6", to: "gpt-5" });
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

// C18 (docs/78-v110-design.md 6.1, 6.2): with the background runtime installed, the scheduler's 03:00 run queues the
// handover for the background agent (cron_run -> bg_jobs, memory projection.ts applyBg) and calls no agent.
test("handover runs on the shared scheduler in startAuxApiServer and are queued for the background agent", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": CODER_TOML,
    "context.toml": `[handover]\ndaily = "03:00"\n`,
  });
  // Sunday 2026-11-15T02:59:00 local time
  const clock = new FakeClock(new Date("2026-11-15T02:59:00").toISOString());
  const handovers: Array<{ level: string; until: string }> = [];

  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("context.handover", (params) => {
          const p = params as { level: string; until: string };
          handovers.push(p);
          return { capsule_id: `cap-${handovers.length}` };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    schedulerClock: clock,
  });
  const cli = await connect(srv.socketPath);

  try {
    await cli.call("agent.start", { agent: "coder" });
    const agents = await cli.call<{ agents: Array<{ agent: string }> }>("agent.list", {});
    assert.ok(agents.agents.some((a) => a.agent === "background"), "the background agent that runs the handover job is listed");

    const jobsRes = await cli.call<{ jobs: Array<{ job_id: string }> }>("cron.list", {});
    const ids = jobsRes.jobs.map((j) => j.job_id);
    assert.ok(ids.includes(HANDOVER_DAY_JOB_ID), "system:handover:day registered on scheduler");
    assert.ok(ids.includes(HANDOVER_WEEK_JOB_ID), "system:handover:week registered on scheduler");

    // Sunday 03:00 -> day only
    await clock.advanceBy(60_000);
    await waitFor(async () => {
      const res = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
        job_id: HANDOVER_DAY_JOB_ID,
      });
      return res.runs.length === 1 && res.runs[0]!.outcome === "ok";
    }, 2000, "Sunday day handover finished");
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(handovers.length, 0, "no agent is called for the handover; the background agent makes the capsule");

    // Monday 03:00 -> day then week
    await clock.advanceBy(24 * 60 * 60_000);
    await waitFor(async () => {
      const d = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
        job_id: HANDOVER_DAY_JOB_ID,
      });
      const w = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
        job_id: HANDOVER_WEEK_JOB_ID,
      });
      return d.runs.length === 2 && d.runs[0]!.outcome === "ok" && w.runs.length === 1 && w.runs[0]!.outcome === "ok";
    }, 2000, "Monday day + week handovers finished");
    assert.deepEqual(handovers, [], "day and week handovers are queued, not sent to the agent");

    const dayRuns = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
      job_id: HANDOVER_DAY_JOB_ID,
    });
    const weekRuns = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
      job_id: HANDOVER_WEEK_JOB_ID,
    });
    assert.equal(dayRuns.runs.length, 2);
    assert.equal(dayRuns.runs[0]!.outcome, "ok");
    assert.equal(weekRuns.runs.length, 1);
    assert.equal(weekRuns.runs[0]!.outcome, "ok");
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("two jobs due at one tick both have runs before advanceBy resolves", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": CODER_TOML,
    "context.toml": `[handover]\ndaily = "03:00"\n`,
  });
  // Monday 2026-11-16T02:59:00 local time -> both day and week handovers are due at 03:00.
  const clock = new FakeClock(new Date("2026-11-16T02:59:00").toISOString());
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(() => {}),
  });
  const client = new CoreClient({ endpoint: core.endpoint });
  const srv = await startAuxApiServer({
    core: client,
    socketPath: tempEndpoint(dir, "aux"),
    configDir,
    stateDir: path.join(dir, "state"),
    schedulerClock: clock,
  });
  const cli = await connect(srv.socketPath);

  try {
    await clock.advanceBy(60_000);
    const dayRuns = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
      job_id: HANDOVER_DAY_JOB_ID,
    });
    const weekRuns = await cli.call<{ runs: Array<{ outcome: string }> }>("cron.runs", {
      job_id: HANDOVER_WEEK_JOB_ID,
    });
    assert.equal(dayRuns.runs.length, 1);
    assert.equal(dayRuns.runs[0]!.outcome, "ok");
    assert.equal(weekRuns.runs.length, 1);
    assert.equal(weekRuns.runs[0]!.outcome, "ok");
  } finally {
    cli.close();
    await srv.close();
    await client.close();
    await core.close();
  }
});

test("deleting node.db and restarting rebuilds cron_jobs/cron_runs, and blob fallback works when core returns E_NOT_FOUND", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");

  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          const p = raw as { session_id: string; turn_id: string };
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: "fallback-output-1" }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  core.disableBlobs = true;

  const client1 = new CoreClient({ endpoint: core.endpoint });
  let srv1: Awaited<ReturnType<typeof startAuxApiServer>> | null = await startAuxApiServer({
    core: client1,
    socketPath: tempEndpoint(dir, "aux1"),
    configDir,
    stateDir,
  });
  let cli1: Awaited<ReturnType<typeof connect>> | null = await connect(srv1.socketPath);

  let runId = "";
  let outputRef = "";
  let srv2: Awaited<ReturnType<typeof startAuxApiServer>> | null = null;
  let cli2: Awaited<ReturnType<typeof connect>> | null = null;
  const client2 = new CoreClient({ endpoint: core.endpoint });

  try {
    await cli1.call("agent.start", { agent: "coder" });
    await cli1.call("cron.create", {
      name: "rebuild-check",
      spec: "every 10m",
      agent_id: "coder",
      prompt: "Check rebuild",
    });
    const runRes = await cli1.call<{ run: { run_id: string; output_ref: string } }>("cron.run_now", {
      job_id: "rebuild-check",
    });
    runId = runRes.run.run_id;
    outputRef = runRes.run.output_ref;
    assert.ok(outputRef.startsWith("sha256:"));

    cli1.close();
    cli1 = null;
    await srv1.close();
    srv1 = null;
    await client1.close();

    for (const suffix of ["", "-wal", "-shm"]) {
      fs.rmSync(path.join(stateDir, "node.db" + suffix), { force: true });
    }

    srv2 = await startAuxApiServer({
      core: client2,
      socketPath: tempEndpoint(dir, "aux2"),
      configDir,
      stateDir,
    });
    cli2 = await connect(srv2.socketPath);

    const rebuiltJob = await cli2.call<{ job: { job_id: string; last_outcome: string } }>("cron.get", {
      job_id: "rebuild-check",
    });
    assert.equal(rebuiltJob.job.job_id, "rebuild-check");
    assert.equal(rebuiltJob.job.last_outcome, "ok");

    const rebuiltRuns = await cli2.call<{ runs: Array<{ run_id: string; output_ref: string }> }>("cron.runs", {
      job_id: "rebuild-check",
    });
    assert.equal(rebuiltRuns.runs.length, 1);
    assert.equal(rebuiltRuns.runs[0]!.run_id, runId);

    const rebuiltOut = await cli2.call<{ output: string; output_ref: string }>("cron.run_output", { run_id: runId });
    assert.equal(rebuiltOut.output_ref, outputRef);
    assert.equal(rebuiltOut.output, "fallback-output-1");
  } finally {
    cli1?.close();
    await srv1?.close();
    cli2?.close();
    await srv2?.close();
    await client1.close().catch(() => {});
    await client2.close();
    await core.close();
  }
});

test("catch-up run starts a stopped agent and ends outcome ok", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");

  let agentStarts = 0;
  let turns = 0;
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {
        agentStarts++;
      },
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          turns++;
          const p = raw as { session_id: string; turn_id: string; text: string };
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: `catchup-autostart:${p.text}` }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });

  // Seed job at 10:00 (next_run_at = 11:00) while agent is not started, then shut down.
  const clock1 = new FakeClock("2026-11-21T10:00:00.000Z");
  const mem1 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents1 = new AgentManager({ core: client, configDir, memory: mem1 });
  const cron1 = new CronService({ core: client, memory: mem1, agents: agents1, configDir, stateDir, clock: clock1 });
  await cron1.start();
  await cron1.create({
    name: "catchup-autostart",
    spec: "every 1h",
    agent_id: "coder",
    prompt: "wake and run",
    grace_s: 600,
  });
  await cron1.stop();
  agents1.closeAll();
  await mem1.close();

  // Restart at 11:05 (inside 600s grace) WITHOUT calling startAgent beforehand.
  const clock2 = new FakeClock("2026-11-21T11:05:00.000Z");
  const mem2 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  let cron2!: CronService;
  const agents2 = new AgentManager({
    core: client,
    configDir,
    memory: mem2,
    onBusEvent: (ev) => cron2.handleBusEvent(ev),
  });
  cron2 = new CronService({ core: client, memory: mem2, agents: agents2, configDir, stateDir, clock: clock2 });

  try {
    assert.equal(agents2.getRunningEntry("coder"), null, "agent starts stopped");
    const startRuns = await cron2.start();
    assert.equal(startRuns.length, 1);
    assert.equal(agentStarts, 1, "cron dispatch started the stopped agent once");
    assert.equal(turns, 1, "cron turn executed after starting agent");
    assert.equal(agents2.getRunningEntry("coder")?.state, "running");

    const runs = (await cron2.runs({ job_id: "catchup-autostart" })).runs;
    assert.equal(runs.length, 1);
    assert.equal(runs[0]!.outcome, "ok");
    assert.equal(runs[0]!.trigger, "catchup");
    const out = await cron2.runOutput({ run_id: runs[0]!.run_id });
    assert.equal(out.output, "catchup-autostart:wake and run");
  } finally {
    await cron2.stop();
    agents2.closeAll();
    await mem2.close();
    await client.close();
    await core.close();
  }
});

test("start failure and 30s start timeout give outcome error agent_start_failed", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDirFail = path.join(dir, "state-fail");
  const stateDirTimeout = path.join(dir, "state-timeout");

  // Fake core whose agent attaches to bus but never sends bus.hello -> startAgent fails / times out.
  const core = await startFakeCore(dir, {
    onAgent: () => {},
  });
  const client = new CoreClient({ endpoint: core.endpoint });

  // 1. startAgent fails (short helloTimeoutMs) -> outcome=error, error=agent_start_failed
  const clockFail = new FakeClock("2026-11-21T10:00:00.000Z");
  const memFail = await MemoryService.open({
    stateDir: stateDirFail,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agentsFail = new AgentManager({
    core: client,
    configDir,
    memory: memFail,
    helloTimeoutMs: 50,
  });
  const cronFail = new CronService({
    core: client,
    memory: memFail,
    agents: agentsFail,
    configDir,
    stateDir: stateDirFail,
    clock: clockFail,
  });

  // 2. startAgent hangs past 30s bound -> outcome=error, error=agent_start_failed
  const clockTimeout = new FakeClock("2026-11-21T10:00:00.000Z");
  const memTimeout = await MemoryService.open({
    stateDir: stateDirTimeout,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agentsTimeout = new AgentManager({
    core: client,
    configDir,
    memory: memTimeout,
    helloTimeoutMs: 120_000,
  });
  const cronTimeout = new CronService({
    core: client,
    memory: memTimeout,
    agents: agentsTimeout,
    configDir,
    stateDir: stateDirTimeout,
    clock: clockTimeout,
  });

  try {
    await cronFail.start();
    await cronFail.create({
      name: "fail-start",
      spec: "every 5m",
      agent_id: "coder",
      prompt: "should fail start",
    });
    const runRes = await cronFail.runNow({ job_id: "fail-start" });
    assert.equal(runRes.run.outcome, "error");
    assert.equal(runRes.run.error, "agent_start_failed");

    await cronTimeout.start();
    await cronTimeout.create({
      name: "timeout-start",
      spec: "every 5m",
      agent_id: "coder",
      prompt: "should timeout start",
    });
    const runP = cronTimeout.runNow({ job_id: "timeout-start" });
    await waitFor(() => core.agents.has("coder"), 2000, "agent attached before 30s timeout");
    await clockTimeout.advanceBy(30_000);
    const timeoutRes = await runP;
    assert.equal(timeoutRes.run.outcome, "error");
    assert.equal(timeoutRes.run.error, "agent_start_failed");
  } finally {
    await cronFail.stop();
    agentsFail.closeAll();
    await memFail.close();
    await cronTimeout.stop();
    agentsTimeout.closeAll();
    await memTimeout.close();
    await client.close();
    await core.close();
  }
});

test("owner-stopped agent (emergency stop or paused) does not start and still gives agent_not_running", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");

  let agentStarts = 0;
  let turns = 0;
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {
        agentStarts++;
      },
      (ctx) => {
        ctx.peer.handle("turn.run", () => {
          turns++;
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });

  // Real socket proxy at the core edge that overrides stop.status when emergencyStop=true.
  let emergencyStop = true;
  const proxyEndpoint = tempEndpoint(dir, "core-stop-proxy");
  const proxySockets = new Set<net.Socket>();
  const proxy = net.createServer((clientSock) => {
    proxySockets.add(clientSock);
    const upstream = net.createConnection({ path: core.endpoint });
    proxySockets.add(upstream);
    clientSock.on("close", () => {
      proxySockets.delete(clientSock);
      upstream.destroy();
    });
    upstream.on("close", () => {
      proxySockets.delete(upstream);
      clientSock.destroy();
    });
    clientSock.on("error", () => {});
    upstream.on("error", () => {});

    let rawMode = false;
    let buf = Buffer.alloc(0);
    upstream.on("data", (chunk) => clientSock.write(chunk));
    clientSock.on("data", (chunk) => {
      if (rawMode) {
        upstream.write(chunk);
        return;
      }
      buf = Buffer.concat([buf, chunk]);
      let nl: number;
      while ((nl = buf.indexOf(0x0a)) !== -1) {
        const line = buf.subarray(0, nl).toString("utf8");
        buf = buf.subarray(nl + 1);
        if (!line.trim()) continue;
        const msg = JSON.parse(line) as { id?: string; method?: string };
        if (msg.method === "stop.status" && emergencyStop) {
          clientSock.write(
            JSON.stringify({ jsonrpc: "2.0", id: msg.id, result: { local: true, fleet: false, kill_inflight: false } }) +
              "\n",
          );
          continue;
        }
        upstream.write(line + "\n");
        if (msg.method === "bus.attach") {
          rawMode = true;
          if (buf.length > 0) upstream.write(buf);
          buf = Buffer.alloc(0);
          break;
        }
      }
    });
  });
  await new Promise<void>((resolve, reject) => {
    proxy.once("error", reject);
    proxy.listen(proxyEndpoint, () => {
      proxy.removeListener("error", reject);
      resolve();
    });
  });

  const client = new CoreClient({ endpoint: proxyEndpoint });
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");
  const mem = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents = new AgentManager({ core: client, configDir, memory: mem });
  const cron = new CronService({ core: client, memory: mem, agents, configDir, stateDir, clock });

  try {
    await cron.start();
    await cron.create({
      name: "owner-stopped-job",
      spec: "every 5m",
      agent_id: "coder",
      prompt: "should stay stopped",
    });

    // 1. Emergency stop active while agent is not running -> does not start agent, returns agent_not_running
    const stoppedRun = (await cron.runNow({ job_id: "owner-stopped-job" })).run;
    assert.equal(stoppedRun.outcome, "error");
    assert.equal(stoppedRun.error, "agent_not_running");
    assert.equal(agentStarts, 0);
    assert.equal(turns, 0);
    assert.equal(agents.getRunningEntry("coder"), null);

    // 2. Clear emergency stop, start and pause agent -> does not run, returns agent_not_running
    emergencyStop = false;
    await agents.startAgent("coder");
    await waitFor(() => agentStarts === 1, 2000, "agent bus.hello completed");
    await agents.signalAgent("coder", "pause");
    const pausedRun = (await cron.runNow({ job_id: "owner-stopped-job" })).run;
    assert.equal(pausedRun.outcome, "error");
    assert.equal(pausedRun.error, "agent_not_running");
    assert.equal(agentStarts, 1);
    assert.equal(turns, 0);
  } finally {
    await cron.stop();
    agents.closeAll();
    await mem.close();
    await client.close();
    for (const s of proxySockets) s.destroy();
    await new Promise<void>((resolve) => proxy.close(() => resolve()));
    await core.close();
  }
});

test("one run only (no duplicate) when two jobs for the same agent are due together", async (t) => {
  const dir = tempDir(t);
  const configDir = writeConfig(dir, { "agents/coder.toml": CODER_TOML });
  const stateDir = path.join(dir, "state");

  let agentStarts = 0;
  const executedPrompts: string[] = [];
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {
        agentStarts++;
      },
      (ctx) => {
        ctx.peer.handle("turn.run", (raw) => {
          const p = raw as { session_id: string; turn_id: string; text: string };
          executedPrompts.push(p.text);
          ctx.peer.notify("event", {
            agent: ctx.agent,
            session_id: p.session_id,
            turn_id: p.turn_id,
            type: "message_end",
            data: { content: [{ type: "text", text: `done:${p.text}` }] },
          });
          return { stop_reason: "end", usage: { input: 1, output: 1 } };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });

  // Seed two jobs for the same agent due at the exact same slot (11:00:00Z).
  const clock1 = new FakeClock("2026-11-21T10:00:00.000Z");
  const mem1 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents1 = new AgentManager({ core: client, configDir, memory: mem1 });
  const cron1 = new CronService({ core: client, memory: mem1, agents: agents1, configDir, stateDir, clock: clock1 });
  await cron1.start();
  await cron1.create({
    name: "concurrent-job-a",
    spec: "every 1h",
    agent_id: "coder",
    prompt: "job-a",
    grace_s: 600,
  });
  await cron1.create({
    name: "concurrent-job-b",
    spec: "every 1h",
    agent_id: "coder",
    prompt: "job-b",
    grace_s: 600,
  });
  await cron1.stop();
  agents1.closeAll();
  await mem1.close();

  // Restart at 11:05:00Z while agent is stopped -> both catch-up runs dispatch concurrently.
  const clock2 = new FakeClock("2026-11-21T11:05:00.000Z");
  const mem2 = await MemoryService.open({
    stateDir,
    embedder: "off",
    read: coreReadFn(client),
    append: coreAppendFn(client),
  });
  const agents2 = new AgentManager({ core: client, configDir, memory: mem2 });
  const cron2 = new CronService({ core: client, memory: mem2, agents: agents2, configDir, stateDir, clock: clock2 });

  try {
    const runs = await cron2.start();
    assert.equal(runs.length, 2);
    assert.equal(agentStarts, 1, "concurrent due jobs dedupe to one agent start");
    assert.deepEqual(executedPrompts.sort(), ["job-a", "job-b"]);

    const runsA = (await cron2.runs({ job_id: "concurrent-job-a" })).runs;
    const runsB = (await cron2.runs({ job_id: "concurrent-job-b" })).runs;
    assert.equal(runsA.length, 1);
    assert.equal(runsB.length, 1);
    assert.equal(runsA[0]!.outcome, "ok");
    assert.equal(runsB[0]!.outcome, "ok");
  } finally {
    await cron2.stop();
    agents2.closeAll();
    await mem2.close();
    await client.close();
    await core.close();
  }
});
