import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import type { LedgerAppendEventInput, LedgerAppendReceipt, LedgerEvent } from "@trellis/aux-sdk";
import { generateUuidV7 } from "@trellis/aux-sdk";
import { DEFAULT_GRACE_S, DEFAULT_OVERLAP_POLICY, Scheduler, type CronJob } from "./scheduler.ts";

class FakeClock {
  ms: number;
  constructor(iso = "2026-11-21T10:00:00.000Z") {
    this.ms = Date.parse(iso);
  }
  now = (): number => this.ms;
  advance(deltaMs: number): void {
    this.ms += deltaMs;
  }
}

class RecordingLedger {
  readonly events: LedgerEvent[] = [];
  readonly ops: string[] = [];
  failNextAppend = false;

  append = async (inputs: ReadonlyArray<LedgerAppendEventInput>): Promise<LedgerAppendReceipt[]> => {
    if (this.failNextAppend) {
      this.failNextAppend = false;
      this.ops.push("ledger.append:FAIL");
      throw new Error("ledger down");
    }
    return inputs.map((inp) => {
      const seq = this.events.length + 1;
      const ev: LedgerEvent = {
        seq,
        event_id: generateUuidV7(),
        node_id: "node-test",
        ts: new Date().toISOString(),
        agent_id: inp.agent_id ?? null,
        session_id: inp.session_id ?? null,
        turn_id: null,
        kind: inp.kind,
        principal: "aux:scheduler",
        sensitivity: inp.sensitivity,
        payload: inp.payload,
        blob_ref: inp.blob_ref ?? null,
        payload_hash: "sha256:" + "0".repeat(64),
        prev_hash: "sha256:" + "0".repeat(64),
        hash: "sha256:" + String(seq).padStart(64, "0"),
      };
      this.events.push(ev);
      const p = inp.payload as Record<string, unknown>;
      this.ops.push(`ledger:${inp.kind}:${String(p.outcome)}`);
      return { event_id: ev.event_id, seq: ev.seq, hash: ev.hash, ts: ev.ts };
    });
  };
}

function jobsFromLedger(events: LedgerEvent[]): CronJob[] {
  const map = new Map<string, CronJob>();
  for (const ev of events) {
    if (ev.kind !== "cron_job") continue;
    const p = ev.payload as Record<string, unknown>;
    const jobId = String(p.job_id);
    const prev = map.get(jobId);
    map.set(jobId, {
      job_id: jobId,
      agent_id: (p.agent_id as string | undefined) ?? prev?.agent_id ?? null,
      spec: String(p.spec),
      tz: (p.tz as string | undefined) ?? prev?.tz ?? "UTC",
      model: (p.model as string | undefined) ?? prev?.model ?? null,
      skills: Array.isArray(p.skills) ? (p.skills as string[]) : (prev?.skills ?? []),
      prompt: (p.prompt as string | undefined) ?? prev?.prompt ?? null,
      next_run_at: typeof p.next_run_at === "string" && p.next_run_at !== "" ? p.next_run_at : null,
      grace_s: typeof p.grace_s === "number" ? p.grace_s : (prev?.grace_s ?? DEFAULT_GRACE_S),
      catch_up: typeof p.catch_up === "boolean" ? p.catch_up : (prev?.catch_up ?? true),
      enabled: typeof p.enabled === "boolean" ? p.enabled : (prev?.enabled ?? true),
      overlap: (p.overlap as "skip" | "allow" | undefined) ?? prev?.overlap ?? DEFAULT_OVERLAP_POLICY,
      one_shot: typeof p.one_shot === "boolean" ? p.one_shot : (prev?.one_shot ?? false),
    });
  }
  return [...map.values()];
}

test("next_run_at is advanced and appended BEFORE dispatch is called (at-most-once)", async () => {
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");
  const ledger = new RecordingLedger();
  let seenNextInLedgerDuringDispatch: string | null = null;
  let dispatchCalls = 0;

  const scheduler = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async (job, run) => {
      dispatchCalls++;
      ledger.ops.push(`dispatch:${run.run_id}`);
      const latestJobEv = [...ledger.events].reverse().find((e) => e.kind === "cron_job");
      seenNextInLedgerDuringDispatch = (latestJobEv?.payload as Record<string, unknown>).next_run_at as string;
      assert.equal(job.next_run_at, "2026-11-21T10:30:00.000Z");
      assert.equal(run.trigger, "schedule");
      assert.equal(run.model, "claude-sonnet");
      return { ok: true, outputRef: "sha256:abc", sessionId: "sess-1" };
    },
  });

  await scheduler.upsertJob({
    job_id: "j1",
    agent_id: "a1",
    spec: "every 30m",
    model: "claude-sonnet",
    skills: ["summarize"],
    prompt: "Check status",
  });
  assert.equal(scheduler.getJob("j1")?.next_run_at, "2026-11-21T10:30:00.000Z");

  // Not due yet
  clock.advance(29 * 60_000);
  assert.equal((await scheduler.tick()).length, 0);
  assert.equal(dispatchCalls, 0);

  // Advance to 10:30 -> due; next_run_at becomes 11:00 BEFORE dispatch!
  clock.advance(60_000);
  seenNextInLedgerDuringDispatch = null;
  // Wait: next_run_at was 10:30 -> after firing at 10:30, next_run_at advances to 11:00.
  const scheduler2 = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async (job) => {
      dispatchCalls++;
      ledger.ops.push("dispatch");
      const latestJobEv = [...ledger.events].reverse().find((e) => e.kind === "cron_job");
      seenNextInLedgerDuringDispatch = (latestJobEv?.payload as Record<string, unknown>).next_run_at as string;
      assert.equal(job.next_run_at, "2026-11-21T11:00:00.000Z");
      return { ok: true, outputRef: "sha256:out1", sessionId: "s-cron-1" };
    },
    jobs: jobsFromLedger(ledger.events),
  });

  const runs = await scheduler2.tick();
  assert.equal(runs.length, 1);
  assert.equal(dispatchCalls, 1);
  assert.equal(seenNextInLedgerDuringDispatch, "2026-11-21T11:00:00.000Z");
  assert.equal(runs[0]!.outcome, "ok");
  assert.equal(runs[0]!.output_ref, "sha256:out1");
  assert.equal(runs[0]!.session_id, "s-cron-1");

  // Exact event order: cron_job:scheduled & cron_run:queued BEFORE dispatch BEFORE cron_run:ok
  const idxJobAdv = ledger.ops.lastIndexOf("ledger:cron_job:scheduled");
  const idxQueued = ledger.ops.lastIndexOf("ledger:cron_run:queued");
  const idxRunning = ledger.ops.lastIndexOf("ledger:cron_run:running");
  const idxDispatch = ledger.ops.lastIndexOf("dispatch");
  const idxOk = ledger.ops.lastIndexOf("ledger:cron_run:ok");
  assert.ok(idxJobAdv < idxDispatch && idxQueued < idxDispatch && idxRunning < idxDispatch);
  assert.ok(idxDispatch < idxOk);
});

test("at-most-once when dispatch throws, when ledger fails, and across crash + restart", async () => {
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");
  const ledger = new RecordingLedger();
  let calls = 0;

  const s1 = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async () => {
      calls++;
      throw new Error("boom in dispatch");
    },
  });
  await s1.upsertJob({ job_id: "j-throw", agent_id: "a1", spec: "every 10m" });

  // If ledger fails before dispatch, dispatch is NOT called
  clock.advance(10 * 60_000);
  ledger.failNextAppend = true;
  await assert.rejects(() => s1.tick(), /ledger down/);
  assert.equal(calls, 0);

  // Now ledger works, dispatch throws: recorded as error, next_run_at advanced, next tick does NOT retry
  const runs = await s1.tick();
  assert.equal(calls, 1);
  assert.equal(runs[0]!.outcome, "error");
  assert.equal(runs[0]!.error, "boom in dispatch");
  assert.equal(s1.getJob("j-throw")?.next_run_at, "2026-11-21T10:20:00.000Z");
  assert.equal((await s1.tick()).length, 0);
  assert.equal(calls, 1);

  // Simulate crash mid-dispatch (process killed after cron_job advanced, before ok written)
  clock.advance(10 * 60_000); // 10:20
  let crashed = false;
  const sCrash = new Scheduler({
    clock,
    ledger: ledger.append,
    jobs: jobsFromLedger(ledger.events),
    dispatch: async () => {
      calls++;
      crashed = true;
      // Simulate abrupt process exit before cron_run finishes by throwing without touching ledger
      throw new Error("SIGKILL");
    },
  });
  await sCrash.tick();
  assert.equal(crashed, true);
  assert.equal(calls, 2);

  // Restart with a fresh Scheduler hydrated from the ledger at 10:21 (within grace!): must NOT fire 10:20 again!
  clock.advance(60_000); // 10:21
  let restartedCalls = 0;
  const sRestart = new Scheduler({
    clock,
    ledger: ledger.append,
    jobs: jobsFromLedger(ledger.events),
    dispatch: async () => {
      restartedCalls++;
    },
  });
  await sRestart.start();
  await sRestart.tick();
  assert.equal(restartedCalls, 0);
  assert.equal(sRestart.getJob("j-throw")?.next_run_at, "2026-11-21T10:30:00.000Z");
});

test("grace window (default 10m) and catch-up vs missed on start()", async () => {
  // 1. Inside grace (5 min late): runs once as catchup
  const clock1 = new FakeClock("2026-11-21T10:05:00.000Z");
  const ledger1 = new RecordingLedger();
  const dispatched1: string[] = [];
  const s1 = new Scheduler({
    clock: clock1,
    ledger: ledger1.append,
    dispatch: async (job, run) => {
      dispatched1.push(`${job.job_id}:${run.trigger}`);
      return { ok: true };
    },
    jobs: [
      {
        job_id: "inside-grace",
        agent_id: "a1",
        spec: "0 * * * *",
        tz: "UTC",
        model: null,
        skills: [],
        prompt: null,
        next_run_at: "2026-11-21T10:00:00.000Z",
        grace_s: DEFAULT_GRACE_S,
        catch_up: true,
        enabled: true,
        overlap: "skip",
        one_shot: false,
      },
      {
        job_id: "outside-grace",
        agent_id: "a1",
        spec: "0 * * * *",
        tz: "UTC",
        model: null,
        skills: [],
        prompt: null,
        next_run_at: "2026-11-21T09:00:00.000Z", // 65 min ago -> outside 10m grace, 10:00 is next? Wait: next(09:00)=10:00 inside grace!
        grace_s: DEFAULT_GRACE_S,
        catch_up: true,
        enabled: true,
        overlap: "skip",
        one_shot: false,
      },
      {
        job_id: "pure-missed",
        agent_id: "a1",
        spec: "0 8 * * *", // daily 08:00; 2h05m ago, no slot in grace
        tz: "UTC",
        model: null,
        skills: [],
        prompt: null,
        next_run_at: "2026-11-21T08:00:00.000Z",
        grace_s: DEFAULT_GRACE_S,
        catch_up: true,
        enabled: true,
        overlap: "skip",
        one_shot: false,
      },
      {
        job_id: "no-catchup",
        agent_id: "a1",
        spec: "0 * * * *",
        tz: "UTC",
        model: null,
        skills: [],
        prompt: null,
        next_run_at: "2026-11-21T10:00:00.000Z",
        grace_s: DEFAULT_GRACE_S,
        catch_up: false,
        enabled: true,
        overlap: "skip",
        one_shot: false,
      },
    ],
  });

  const startRuns = await s1.start();
  assert.deepEqual(dispatched1.sort(), ["inside-grace:catchup", "outside-grace:catchup"]);

  const missedRuns = startRuns.filter((r) => r.outcome === "missed");
  assert.deepEqual(
    missedRuns.map((r) => r.job_id).sort(),
    ["no-catchup", "outside-grace", "pure-missed"],
  );
  assert.equal(s1.getJob("pure-missed")?.next_run_at, "2026-11-22T08:00:00.000Z");
  assert.equal(s1.getJob("no-catchup")?.next_run_at, "2026-11-21T11:00:00.000Z");
});

test("one-shot job runs once and closes; missed one-shot outside grace closes", async () => {
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");
  const ledger = new RecordingLedger();
  let calls = 0;
  const s = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async () => {
      calls++;
      return { ok: true };
    },
  });

  await s.upsertJob({
    job_id: "once-ok",
    agent_id: "a1",
    spec: "2026-11-21T10:05:00Z",
  });
  assert.equal(s.getJob("once-ok")?.one_shot, true);
  assert.equal(s.getJob("once-ok")?.next_run_at, "2026-11-21T10:05:00.000Z");

  clock.advance(5 * 60_000);
  const runs = await s.tick();
  assert.equal(runs.length, 1);
  assert.equal(runs[0]!.outcome, "ok");
  assert.equal(calls, 1);
  assert.equal(s.getJob("once-ok")?.enabled, false);
  assert.equal(s.getJob("once-ok")?.next_run_at, null);

  // Subsequent ticks do nothing
  clock.advance(60_000);
  assert.equal((await s.tick()).length, 0);
  assert.equal(calls, 1);

  // Missed one-shot outside grace on start() closes with outcome=missed
  const s2 = new Scheduler({
    clock: new FakeClock("2026-11-21T12:00:00.000Z"),
    ledger: ledger.append,
    dispatch: async () => {
      calls++;
    },
    jobs: [
      {
        job_id: "once-missed",
        agent_id: "a1",
        spec: "2026-11-21T10:00:00Z",
        tz: "UTC",
        model: null,
        skills: [],
        prompt: null,
        next_run_at: "2026-11-21T10:00:00.000Z",
        grace_s: 600,
        catch_up: true,
        enabled: true,
        overlap: "skip",
        one_shot: true,
      },
    ],
  });
  const s2Runs = await s2.start();
  assert.equal(calls, 1);
  assert.equal(s2Runs[0]!.outcome, "missed");
  assert.equal(s2.getJob("once-missed")?.enabled, false);
  assert.equal(s2.getJob("once-missed")?.next_run_at, null);
});

test("overlap policy skip (default) skips while running; manual trigger works", async () => {
  const clock = new FakeClock("2026-11-21T10:00:00.000Z");
  const ledger = new RecordingLedger();
  let releaseFirst!: () => void;
  let enteredFirst!: () => void;
  const firstStarted = new Promise<void>((r) => {
    enteredFirst = r;
  });
  const firstGate = new Promise<void>((r) => {
    releaseFirst = r;
  });

  let callCount = 0;
  const s = new Scheduler({
    clock,
    ledger: ledger.append,
    dispatch: async (_job, run) => {
      callCount++;
      if (callCount === 1) {
        enteredFirst();
        await firstGate;
      }
      return { ok: true, outputRef: `sha256:${run.trigger}` };
    },
  });

  await s.upsertJob({ job_id: "j-overlap", agent_id: "a1", spec: "every 1m" });
  assert.equal(s.getJob("j-overlap")?.overlap, "skip");

  clock.advance(60_000); // 10:01
  const p1 = s.tick();
  await firstStarted;
  assert.equal(s.isRunning("j-overlap"), true);

  // While run 1 is still running, advance 1 minute -> 10:02 is skipped!
  clock.advance(60_000);
  const r2 = await s.tick();
  assert.equal(r2.length, 1);
  assert.equal(r2[0]!.outcome, "skipped");
  assert.equal(callCount, 1);
  assert.equal(s.getJob("j-overlap")?.next_run_at, "2026-11-21T10:03:00.000Z");

  // Manual trigger while running is also skipped
  const rManualSkipped = await s.trigger("j-overlap");
  assert.equal(rManualSkipped.outcome, "skipped");
  assert.equal(rManualSkipped.trigger, "manual");

  // Finish run 1
  releaseFirst();
  const [r1] = await p1;
  assert.equal(r1!.outcome, "ok");
  assert.equal(s.isRunning("j-overlap"), false);

  // Manual trigger after finish succeeds without moving next_run_at
  const rManualOk = await s.trigger("j-overlap");
  assert.equal(rManualOk.outcome, "ok");
  assert.equal(rManualOk.trigger, "manual");
  assert.equal(rManualOk.output_ref, "sha256:manual");
  assert.equal(s.getJob("j-overlap")?.next_run_at, "2026-11-21T10:03:00.000Z");
  await s.stop();
});

test("uses @trellis/aux-sdk generateUuidV7 for RFC 9562 UUIDv7 with Date.now() prefix and removes local uuidv7.ts", async () => {
  assert.equal(
    fs.existsSync(new URL("./uuidv7.ts", import.meta.url)),
    false,
    "local ./uuidv7.ts must be deleted in favor of @trellis/aux-sdk",
  );

  const uuidV7Re = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const parseV7Ms = (uuid: string): number => Number.parseInt(uuid.slice(0, 8) + uuid.slice(9, 13), 16);

  const beforeSdkMs = Date.now();
  const sdkUuid = generateUuidV7();
  const afterSdkMs = Date.now();

  assert.equal(sdkUuid.length, 36);
  assert.match(sdkUuid, uuidV7Re);
  const sdkTsMs = parseV7Ms(sdkUuid);
  assert.ok(
    sdkTsMs >= beforeSdkMs && sdkTsMs <= afterSdkMs,
    `expected sdkUuid timestamp ${sdkTsMs} in [${beforeSdkMs}, ${afterSdkMs}]`,
  );

  const ledger = new RecordingLedger();
  const s = new Scheduler({
    ledger: ledger.append,
    dispatch: async () => ({ ok: true }),
  });
  await s.upsertJob({ job_id: "j-uuidv7", agent_id: "a1", spec: "every 5m" });

  const beforeRunMs = Date.now();
  const run = await s.trigger("j-uuidv7");
  const afterRunMs = Date.now();

  assert.equal(run.run_id.length, 36);
  assert.match(run.run_id, uuidV7Re);
  const runTsMs = parseV7Ms(run.run_id);
  assert.ok(
    runTsMs >= beforeRunMs && runTsMs <= afterRunMs,
    `expected run_id timestamp ${runTsMs} in [${beforeRunMs}, ${afterRunMs}]`,
  );

  await s.stop();
});
