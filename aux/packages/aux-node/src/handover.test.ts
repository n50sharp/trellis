// T033 step 5: HandoverTimer tests (fake clock: daily, Monday week after day, missed run, test hook, error isolation).
// Specification references:
// - docs/spec/01-prd.md E08-S05 (day and week handover capsules on an aux timer)
// - schema/v1/aux-api.json bus context.handover, transport.aux_state.test_hooks (TRELLIS_AUX_HANDOVER_EVERY_S)

import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";

import { CoreClient, CoreError } from "@trellis/aux-sdk";

import { startAuxApiServer } from "./api.ts";
import { HandoverTimer, type HandoverClock } from "./handover.ts";
import { connect, helloAgent, startFakeCore, tempDir, tempEndpoint, waitFor, writeConfig } from "./testutil.ts";

class FakeClock implements HandoverClock {
  #now: number;
  #nextId = 1;
  #timers = new Map<number, { at: number; fn: () => void }>();

  constructor(initialLocalIso: string) {
    this.#now = new Date(initialLocalIso).getTime();
  }

  now(): number {
    return this.#now;
  }

  setTimeout(fn: () => void, ms: number): number {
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
      let soonest: { id: number; at: number; fn: () => void } | null = null;
      for (const [id, t] of this.#timers) {
        if (t.at <= target && (!soonest || t.at < soonest.at)) {
          soonest = { id, ...t };
        }
      }
      if (!soonest) break;
      this.#timers.delete(soonest.id);
      this.#now = soonest.at;
      soonest.fn();
      // Let async dispatch chains settle before advancing further.
      await new Promise((r) => setImmediate(r));
      await new Promise((r) => setImmediate(r));
    }
    this.#now = target;
  }
}

test("HandoverTimer sends day at daily local time, and on Mondays sends week after day", async () => {
  // 2026-11-15 is a Sunday (local time, no Z suffix).
  const clock = new FakeClock("2026-11-15T02:59:00");
  const calls: Array<{ agent: string; level: string; until: string }> = [];
  let dayCompleted = false;

  const timer = new HandoverTimer({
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

  timer.start();
  assert.equal(calls.length, 0, "before daily time on fresh start nothing fires");

  // Advance 1 minute -> Sunday 03:00 -> day only.
  await clock.advanceBy(60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day"],
  );
  assert.equal(calls[0]!.until, new Date("2026-11-15T03:00:00").toISOString());

  // Advance 24 hours -> Monday 03:00 -> day then week.
  dayCompleted = false;
  await clock.advanceBy(24 * 60 * 60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day", "day", "week"],
  );

  // Advance 24 hours -> Tuesday 03:00 -> day only.
  await clock.advanceBy(24 * 60 * 60_000);
  assert.deepEqual(
    calls.map((c) => c.level),
    ["day", "day", "week", "day"],
  );

  await timer.stop();
});

test("HandoverTimer missed run runs once at start and persists across restart", async (t) => {
  const dir = tempDir(t);
  const stateFile = path.join(dir, "handover.json");
  // Monday 2026-11-16 at 09:00 local (after 03:00).
  const clock1 = new FakeClock("2026-11-16T09:00:00");
  const calls1: string[] = [];

  const timer1 = new HandoverTimer({
    daily: "03:00",
    stateFile,
    clock: clock1,
    getRunningAgents: () => [
      {
        agent: "coder",
        peer: {
          async call(_m, params) {
            calls1.push((params as { level: string }).level);
            return { capsule_id: "c1" } as never;
          },
        },
      },
    ],
  });
  timer1.start();
  await timer1.stop();
  assert.deepEqual(calls1, ["day", "week"], "missed Monday run fires day then week once at start");

  // Restart 5 minutes later -> already ran for Monday, must not fire again.
  const clock2 = new FakeClock("2026-11-16T09:05:00");
  const calls2: string[] = [];
  const timer2 = new HandoverTimer({
    daily: "03:00",
    stateFile,
    clock: clock2,
    getRunningAgents: () => [
      {
        agent: "coder",
        peer: {
          async call(_m, params) {
            calls2.push((params as { level: string }).level);
            return { capsule_id: "c2" } as never;
          },
        },
      },
    ],
  });
  timer2.start();
  await timer2.stop();
  assert.deepEqual(calls2, [], "same day restart must not duplicate missed run");

  // Restart Wednesday 01:00 (missed Tuesday 03:00 while down) -> fires missed Tuesday day at start, then Wednesday 03:00.
  const clock3 = new FakeClock("2026-11-18T01:00:00");
  const calls3: string[] = [];
  const timer3 = new HandoverTimer({
    daily: "03:00",
    stateFile,
    clock: clock3,
    getRunningAgents: () => [
      {
        agent: "coder",
        peer: {
          async call(_m, params) {
            calls3.push((params as { level: string }).level);
            return { capsule_id: "c3" } as never;
          },
        },
      },
    ],
  });
  timer3.start();
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls3, ["day"], "missed yesterday slot fires once at start");
  await clock3.advanceBy(2 * 60 * 60_000);
  assert.deepEqual(calls3, ["day", "day"], "today's 03:00 still fires on schedule");
  await timer3.stop();
});

test("HandoverTimer errors from agents are logged, not fatal, and other agents still receive handover", async () => {
  const clock = new FakeClock("2026-11-17T08:00:00");
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const okCalls: string[] = [];

  const timer = new HandoverTimer({
    daily: "03:00",
    clock,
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

  timer.start();
  await timer.stop();

  assert.deepEqual(okCalls, ["day"]);
  assert.ok(logs.some((l) => l.level === "warn" && l.msg === "context.handover failed" && l.fields?.agent === "broken"));
  assert.ok(logs.some((l) => l.level === "info" && l.msg === "context.handover sent" && l.fields?.agent === "healthy"));
});

test("TRELLIS_AUX_HANDOVER_EVERY_S sends day then week every n seconds over the real bus", async (t) => {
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

  try {
    srv = await startAuxApiServer({
      core: client,
      socketPath: tempEndpoint(dir, "aux"),
      configDir,
      stateDir: path.join(dir, "state"),
    });
    cli = await connect(srv.socketPath);
    await cli.call("agent.start", { agent: "coder" });

    await waitFor(() => received.length >= 4, 2000, "two day+week handover cycles");
    assert.equal(received[0]!.level, "day");
    assert.equal(received[1]!.level, "week");
    assert.equal(received[2]!.level, "day");
    assert.equal(received[3]!.level, "week");
    assert.ok(!Number.isNaN(Date.parse(received[0]!.until)), "until must be RFC 3339");
  } finally {
    if (prevEnv === undefined) delete process.env.TRELLIS_AUX_HANDOVER_EVERY_S;
    else process.env.TRELLIS_AUX_HANDOVER_EVERY_S = prevEnv;
    cli?.close();
    await srv?.close();
    await client.close();
    await core.close();
  }
});
