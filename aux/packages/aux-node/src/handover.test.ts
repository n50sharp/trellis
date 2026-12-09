// Handover tests on the cron path (fake clock: daily, Monday week after day, missed run, error isolation) plus the
// real-bus test hook. The jobs are the ones api.ts registers on the node Scheduler (registerHandoverJobs).
// Specification references:
// - docs/spec/01-prd.md E08-S05 (day and week handover capsules on the scheduler)
// - schema/v1/aux-api.json bus context.handover, transport.aux_state.test_hooks (TRELLIS_AUX_HANDOVER_EVERY_S)

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { Scheduler, type CronJob, type DispatchResult } from "../../scheduler/src/index.ts";
import { startAuxApiServer } from "./api.ts";
import { BACKGROUND_ENTRYPOINT } from "./background.ts";
import { registerHandoverJobs, type HandoverClock, type HandoverTarget } from "./handover.ts";
import type { MemLog } from "./memory.ts";
import { Projector } from "../../memory/src/projection.ts";
import { fixture } from "../../memory/src/testdata/helpers.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";

/** A clock the test moves by hand; it never fires timers (the harness below ticks the scheduler itself). */
class FakeClock implements HandoverClock {
  #now: number;

  constructor(initialLocalIso: string) {
    this.#now = new Date(initialLocalIso).getTime();
  }

  now(): number {
    return this.#now;
  }

  set(ms: number): void {
    this.#now = ms;
  }

  setTimeout(): number {
    return 0;
  }

  clearTimeout(): void {}
}

const settle = async (): Promise<void> => {
  await new Promise((r) => setImmediate(r));
  await new Promise((r) => setImmediate(r));
};

/** The same wiring api.ts does: a Scheduler whose dispatch is the handover handler from registerHandoverJobs. */
class CronHandover {
  readonly clock: FakeClock;
  readonly scheduler: Scheduler;

  private constructor(clock: FakeClock, scheduler: Scheduler) {
    this.clock = clock;
    this.scheduler = scheduler;
  }

  static async start(opts: {
    daily: string;
    clock: FakeClock;
    getRunningAgents: () => HandoverTarget[];
    log?: MemLog;
    jobs?: CronJob[];
    useBackground?: boolean;
    onLedger?: (events: ReadonlyArray<{ kind: string; payload?: unknown }>, ts: string) => void;
  }): Promise<CronHandover> {
    let seq = 0;
    let dispatch: ((job: Readonly<CronJob>, run: never) => Promise<DispatchResult>) | null = null;
    const scheduler = new Scheduler({
      clock: opts.clock,
      jobs: opts.jobs ?? [],
      ledger: async (events) => {
        opts.onLedger?.(events as never, new Date(opts.clock.now()).toISOString());
        return events.map(() => {
          const s = ++seq;
          return { event_id: `handover-${s}`, seq: s, hash: `sha256:${String(s).padStart(64, "0")}`, ts: new Date(opts.clock.now()).toISOString() };
        });
      },
      dispatch: async (job, run) => (dispatch ? dispatch(job, run as never) : { ok: true }),
    });
    dispatch = (await registerHandoverJobs({
      scheduler,
      daily: opts.daily,
      getRunningAgents: opts.getRunningAgents,
      clock: opts.clock,
      ...(opts.log ? { log: opts.log } : {}),
      // the legacy path (agents called) unless a test asks for the background queue (C17)
      useBackground: () => opts.useBackground === true,
    })) as never;
    await scheduler.start();
    return new CronHandover(opts.clock, scheduler);
  }

  jobs(): CronJob[] {
    return this.scheduler.listJobs();
  }

  /** Move the clock forward, ticking the scheduler at every job slot passed on the way. */
  async advanceBy(ms: number): Promise<void> {
    const target = this.clock.now() + ms;
    for (let guard = 0; guard < 1000; guard++) {
      let earliest: number | null = null;
      for (const job of this.scheduler.listJobs()) {
        if (!job.enabled || !job.next_run_at) continue;
        const t = Date.parse(job.next_run_at);
        if (Number.isFinite(t) && t <= target && (earliest === null || t < earliest)) earliest = t;
      }
      if (earliest === null) break;
      this.clock.set(Math.max(this.clock.now(), earliest));
      await this.scheduler.tick();
      await settle();
    }
    this.clock.set(target);
  }

  async stop(): Promise<void> {
    await this.scheduler.stop();
  }
}

const recorder = (calls: string[], capsule: string): (() => HandoverTarget[]) => () => [
  {
    agent: "coder",
    peer: {
      async call(_m, params) {
        calls.push((params as { level: string }).level);
        return { capsule_id: capsule } as never;
      },
    },
  },
];

test("cron handover sends day at daily local time, and on Mondays sends week after day", async () => {
  // 2026-11-15 is a Sunday (local time, no Z suffix).
  const clock = new FakeClock("2026-11-15T02:59:00");
  const calls: Array<{ agent: string; level: string; until: string }> = [];
  let dayCompleted = false;

  const cron = await CronHandover.start({
    daily: "03:00",
    clock,
    getRunningAgents: () => [
      {
        agent: "coder",
        peer: {
          async call(_m, params) {
            const p = params as { level: string; until: string };
            if (p.level === "day") {
              await new Promise((r) => setImmediate(r));
              dayCompleted = true;
            } else if (p.level === "week") {
              assert.equal(dayCompleted, true, "week handover must run after day handover completes");
            }
            calls.push({ agent: "coder", level: p.level, until: p.until });
            return { capsule_id: `cap-${calls.length}` } as never;
          },
        },
      },
    ],
  });
  assert.equal(calls.length, 0, "before daily time on fresh start nothing fires");

  // Advance 1 minute -> Sunday 03:00 -> day only.
  await cron.advanceBy(60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day"],
  );
  assert.equal(calls[0]!.until, new Date("2026-11-15T03:00:00").toISOString());

  // Advance 24 hours -> Monday 03:00 -> day then week.
  dayCompleted = false;
  await cron.advanceBy(24 * 60 * 60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day", "day", "week"],
  );

  // Advance 24 hours -> Tuesday 03:00 -> day only.
  await cron.advanceBy(24 * 60 * 60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day", "day", "week", "day"],
  );

  await cron.stop();
});

test("cron handover: a missed run runs once at start and the saved jobs stop it repeating after a restart", async () => {
  // Monday 2026-11-16 at 09:00 local (after 03:00).
  const calls1: string[] = [];
  const cron1 = await CronHandover.start({
    daily: "03:00",
    clock: new FakeClock("2026-11-16T09:00:00"),
    getRunningAgents: recorder(calls1, "c1"),
  });
  await settle();
  await cron1.stop();
  assert.deepEqual(calls1, ["day", "week"], "missed Monday run fires day then week once at start");
  const saved1 = cron1.jobs();

  // Restart 5 minutes later -> already ran for Monday, must not fire again.
  const calls2: string[] = [];
  const cron2 = await CronHandover.start({
    daily: "03:00",
    clock: new FakeClock("2026-11-16T09:05:00"),
    getRunningAgents: recorder(calls2, "c2"),
    jobs: saved1,
  });
  await settle();
  await cron2.stop();
  assert.deepEqual(calls2, [], "same day restart must not duplicate missed run");
  const saved2 = cron2.jobs();

  // Restart Wednesday 01:00 (missed Tuesday 03:00 while down) -> fires missed Tuesday day at start, then Wednesday 03:00.
  const calls3: string[] = [];
  const cron3 = await CronHandover.start({
    daily: "03:00",
    clock: new FakeClock("2026-11-18T01:00:00"),
    getRunningAgents: recorder(calls3, "c3"),
    jobs: saved2,
  });
  await settle();
  assert.deepEqual(calls3, ["day"], "missed yesterday slot fires once at start");
  await cron3.advanceBy(2 * 60 * 60_000);
  assert.deepEqual(calls3, ["day", "day"], "today's 03:00 still fires on schedule");
  await cron3.stop();
});

test("cron handover: errors from agents are logged, not fatal, and other agents still receive handover", async () => {
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const okCalls: string[] = [];

  const cron = await CronHandover.start({
    daily: "03:00",
    clock: new FakeClock("2026-11-17T08:00:00"),
    log: (level, msg, fields) => logs.push({ level, msg, fields }),
    getRunningAgents: () => [
      {
        agent: "broken",
        peer: {
          async call() {
            throw new CoreError({ code: "E_UNAVAILABLE", message: "agent busy" });
          },
        },
      },
      {
        agent: "healthy",
        peer: {
          async call(_m, params) {
            okCalls.push((params as { level: string }).level);
            return { skipped: "nothing new" } as never;
          },
        },
      },
    ],
  });
  await settle();
  await cron.stop();

  assert.deepEqual(okCalls, ["day"]);
  assert.ok(logs.some((l) => l.level === "warn" && l.msg === "context.handover failed" && l.fields?.agent === "broken"));
  assert.ok(logs.some((l) => l.level === "info" && l.msg === "context.handover sent" && l.fields?.agent === "healthy"));
});

// C18: the background runtime (agent-runtime/src/background/main.ts) is installed, so the default path over the real bus
// calls no agent: each run is a cron_run record, the hand-off to the background agent's `handover` jobs.
test("TRELLIS_AUX_HANDOVER_EVERY_S runs day then week every n seconds over the real bus and calls no agent (C18)", async (t) => {
  assert.ok(fs.existsSync(BACKGROUND_ENTRYPOINT), "the background runtime is installed with this version");
  const dir = tempDir(t);
  const configDir = writeConfig(dir, {
    "agents/coder.toml": `schema_version = 1\npersona = "Coder"\nrole = "coder"\nmodel = "claude-sonnet-4-6"\n`,
  });

  const received: Array<{ level: string; until: string }> = [];
  const core = await startFakeCore(dir, {
    onAgent: helloAgent(
      () => {},
      (ctx) => {
        ctx.peer.handle("context.handover", (params) => {
          const p = params as { level: string; until: string };
          received.push(p);
          return { capsule_id: `cap-${received.length}` };
        });
      },
    ),
  });
  const client = new CoreClient({ endpoint: core.endpoint });

  const prevEnv = process.env.TRELLIS_AUX_HANDOVER_EVERY_S;
  process.env.TRELLIS_AUX_HANDOVER_EVERY_S = "0.05";
  let srv: Awaited<ReturnType<typeof startAuxApiServer>> | null = null;
  let cli: Awaited<ReturnType<typeof connect>> | null = null;
  const runsOf = (job: string) =>
    core.ledger.filter((e) => e.kind === "cron_run" && (e.payload as { job_id?: string }).job_id === job && (e.payload as { outcome?: string }).outcome !== "skipped");

  try {
    srv = await startAuxApiServer({
      core: client,
      socketPath: tempEndpoint(dir, "aux"),
      configDir,
      stateDir: path.join(dir, "state"),
    });
    cli = await connect(srv.socketPath);
    await cli.call("agent.start", { agent: "coder" });

    await waitFor(() => runsOf("system:handover:day").length >= 2 && runsOf("system:handover:week").length >= 2, 3000, "two day+week handover runs");
    assert.deepEqual(received, [], "no agent is called: the handover is the background agent's job");
  } finally {
    if (prevEnv === undefined) delete process.env.TRELLIS_AUX_HANDOVER_EVERY_S;
    else process.env.TRELLIS_AUX_HANDOVER_EVERY_S = prevEnv;
    cli?.close();
    await srv?.close();
    await client.close();
    await core.close();
  }
});

// C17 (docs/78-v110-design.md 6.1, 6.2): with the background runtime installed, 03:00 calls no agent; the cron_run record
// of the run makes one handover job per agent that spoke in the last day (memory projection.ts applyBg).
test("C17: the 03:00 handover enqueues one handover job per agent and no longer calls context.handover", async (t) => {
  const { db, ledger } = await fixture(t, { vectors: false });
  // two agents spoke during Saturday night, the background agent too (it never gets a handover job)
  for (const agent of ["overlord", "coder", "background"]) ledger.userMsg("hello", { agent_id: agent, ts: new Date("2026-11-15T01:00:00").toISOString() });
  const calls: string[] = [];
  const logs: string[] = [];
  const cron = await CronHandover.start({
    daily: "03:00",
    clock: new FakeClock("2026-11-15T02:59:00"),
    getRunningAgents: recorder(calls, "never"),
    useBackground: true,
    log: (_l, msg) => logs.push(msg),
    onLedger: (events, ts) => {
      for (const ev of events) ledger.push({ kind: ev.kind, payload: ev.payload as never, agent_id: null as never, ts });
    },
  });
  await cron.advanceBy(60_000);
  await cron.stop();
  assert.deepEqual(calls, [], "no agent is called for the handover");
  assert.ok(logs.includes("handover queued for the background agent"));
  assert.ok(cron.jobs().some((j) => j.job_id === "system:background:daily"), "the daily background job is registered");
  await new Projector({ db, read: ledger.read }).sync();
  const jobs = db.db.prepare("SELECT kind, for_agent, ref FROM bg_jobs WHERE kind = 'handover' ORDER BY for_agent").all() as Array<{ for_agent: string; ref: string }>;
  assert.deepEqual(jobs.map((j) => [j.for_agent, j.ref]), [["coder", "day"], ["overlord", "day"]]);
});
