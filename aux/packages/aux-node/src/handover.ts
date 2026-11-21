// Daily and weekly handover capsule jobs on @trellis/scheduler (replaces sprint-4 standalone timer).
// Specification references:
// - docs/spec/01-prd.md E08-S05 (day and week handover capsules on the scheduler)
// - docs/spec/05-design.md section 8 (context.toml handover.daily = "03:00")
// - schema/v1/aux-api.json bus context.handover, transport.aux_state.test_hooks (TRELLIS_AUX_HANDOVER_EVERY_S)

import fs from "node:fs";
import path from "node:path";

import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import {
  Scheduler,
  validateTimeZone,
  type CronJob,
  type CronRun,
  type DispatchResult,
  type SchedulerClock,
} from "../../scheduler/src/index.ts";
import { HANDOVER_DAY_JOB_ID, HANDOVER_WEEK_JOB_ID } from "./cron.ts";
import type { MemLog } from "./memory.ts";

export type HandoverLevel = "day" | "week";

export interface HandoverClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export interface HandoverTarget {
  agent: string;
  peer: {
    call<R = unknown>(method: string, params?: unknown): Promise<R>;
  };
}

export interface HandoverTimerOptions {
  /** Local wall-clock time "HH:MM" from context.toml handover.daily. */
  daily: string;
  /** Override for env TRELLIS_AUX_HANDOVER_EVERY_S (test hook). */
  everySeconds?: number;
  /** Optional path to persist scheduler job state across restarts when used standalone. */
  stateFile?: string;
  /** Returns currently running agent bus targets. */
  getRunningAgents: () => HandoverTarget[];
  /** Injectable clock for unit tests; defaults to Date.now + unref'd setTimeout. */
  clock?: HandoverClock;
  /** Structured logger; errors from agents are logged, never fatal. */
  log?: MemLog;
}

export interface RegisterHandoverOptions {
  scheduler: Scheduler;
  daily: string;
  everySeconds?: number;
  getRunningAgents: () => HandoverTarget[];
  clock?: SchedulerClock;
  log?: MemLog;
}

const DEFAULT_CLOCK: HandoverClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => {
    const t = setTimeout(fn, ms);
    t.unref();
    return t;
  },
  clearTimeout: (handle) => {
    clearTimeout(handle as NodeJS.Timeout);
  },
};

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HANDOVER_GRACE_S = 86_400; // 24 hours catch-up window matching sprint-4 semantics
const MAX_TIMER_MS = 2_147_483_647;

export function parseDailyTime(daily: string): { hour: number; minute: number } {
  const m = HHMM_RE.exec(daily);
  if (!m) {
    throw new Error(`handover.daily must be "HH:MM" (24 h local time), got ${JSON.stringify(daily)}`);
  }
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

export function parseHandoverEverySeconds(raw = process.env.TRELLIS_AUX_HANDOVER_EVERY_S): number | undefined {
  if (raw === undefined) return undefined;
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n <= 0) {
    throw new Error(`TRELLIS_AUX_HANDOVER_EVERY_S must be a positive number, got ${JSON.stringify(raw)}`);
  }
  return n;
}

export function resolveLocalTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) {
      validateTimeZone(tz);
      return tz;
    }
  } catch {
    // Fall back to UTC if environment timezone is unrecognised.
  }
  return "UTC";
}

async function sendHandoverLevel(
  target: HandoverTarget,
  level: HandoverLevel,
  until: string,
  trigger: string,
  log: MemLog,
): Promise<void> {
  try {
    const res = await target.peer.call<{ capsule_id?: string; skipped?: string }>("context.handover", {
      level,
      until,
    });
    log("info", "context.handover sent", {
      agent: target.agent,
      level,
      until,
      trigger,
      ...(res?.capsule_id ? { capsule_id: res.capsule_id } : {}),
      ...(res?.skipped ? { skipped: res.skipped } : {}),
    });
  } catch (err: unknown) {
    log("warn", "context.handover failed", {
      agent: target.agent,
      level,
      until,
      trigger,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Registers the two built-in handover system jobs (`system:handover:day` and `system:handover:week`)
 * on `opts.scheduler` and returns the dispatch handler for them. Week handovers always wait for
 * any concurrent day handover to complete first.
 */
export async function registerHandoverJobs(
  opts: RegisterHandoverOptions,
): Promise<(job: Readonly<CronJob>, run: Readonly<CronRun>) => Promise<DispatchResult>> {
  const { hour, minute } = parseDailyTime(opts.daily);
  const everyS = opts.everySeconds ?? parseHandoverEverySeconds();
  if (everyS !== undefined && (!Number.isFinite(everyS) || everyS <= 0)) {
    throw new Error(`everySeconds must be a positive number, got ${everyS}`);
  }
  const everyMs = everyS !== undefined ? Math.max(1, Math.round(everyS * 1000)) : null;
  const tz = resolveLocalTimeZone();
  const log = opts.log ?? (() => {});
  const nowMs = opts.clock?.now() ?? Date.now();

  const daySpec = everyMs !== null ? `every ${everyMs}ms` : `${minute} ${hour} * * *`;
  const weekSpec = everyMs !== null ? `every ${everyMs}ms` : `${minute} ${hour} * * 1`;
  const graceS = everyMs !== null ? Math.max(1, Math.ceil(everyMs / 1000)) : HANDOVER_GRACE_S;
  const triggerLabel = everyMs !== null ? "test_hook" : "daily";

  const nowDate = new Date(nowMs);
  const todaySlot = new Date(
    nowDate.getFullYear(),
    nowDate.getMonth(),
    nowDate.getDate(),
    hour,
    minute,
    0,
    0,
  );

  const existingDay = opts.scheduler.getJob(HANDOVER_DAY_JOB_ID);
  const everyNextRun = everyMs !== null ? new Date(nowMs + everyMs).toISOString() : undefined;
  if (!existingDay || existingDay.spec !== daySpec || existingDay.tz !== tz || existingDay.grace_s !== graceS) {
    const initDayNext =
      everyMs !== null
        ? everyNextRun
        : !existingDay && nowMs >= todaySlot.getTime()
          ? todaySlot.toISOString()
          : undefined;
    await opts.scheduler.upsertJob({
      job_id: HANDOVER_DAY_JOB_ID,
      agent_id: null,
      spec: daySpec,
      tz,
      grace_s: graceS,
      catch_up: true,
      enabled: true,
      overlap: "skip",
      ...(initDayNext !== undefined ? { next_run_at: initDayNext } : {}),
    });
  }

  const existingWeek = opts.scheduler.getJob(HANDOVER_WEEK_JOB_ID);
  if (!existingWeek || existingWeek.spec !== weekSpec || existingWeek.tz !== tz || existingWeek.grace_s !== graceS) {
    const initWeekNext =
      everyMs !== null
        ? everyNextRun
        : !existingWeek && nowDate.getDay() === 1 && nowMs >= todaySlot.getTime()
          ? todaySlot.toISOString()
          : undefined;
    await opts.scheduler.upsertJob({
      job_id: HANDOVER_WEEK_JOB_ID,
      agent_id: null,
      spec: weekSpec,
      tz,
      grace_s: graceS,
      catch_up: true,
      enabled: true,
      overlap: "skip",
      ...(initWeekNext !== undefined ? { next_run_at: initWeekNext } : {}),
    });
  }

  const dayDoneWaiters: Array<() => void> = [];
  const finishedDayRuns = new Set<string>();
  const notifyDayDone = (): void => {
    while (dayDoneWaiters.length > 0) {
      dayDoneWaiters.shift()!();
    }
  };

  return async (job, run): Promise<DispatchResult> => {
    const level: HandoverLevel = job.job_id === HANDOVER_WEEK_JOB_ID ? "week" : "day";

    if (level === "week") {
      for (;;) {
        const dayRunning = opts.scheduler.isRunning(HANDOVER_DAY_JOB_ID);
        const dayRunId = opts.scheduler.getJob(HANDOVER_DAY_JOB_ID)?.last_run_id;
        if (!dayRunning || (dayRunId && finishedDayRuns.has(dayRunId))) {
          break;
        }
        await new Promise<void>((resolve) => dayDoneWaiters.push(resolve));
      }
    }

    try {
      const targets = opts.getRunningAgents();
      if (targets.length === 0) {
        return { ok: true };
      }
      const until = new Date(opts.clock?.now() ?? Date.now()).toISOString();
      const trigger = everyMs !== null ? triggerLabel : run.trigger === "catchup" ? "missed" : triggerLabel;
      await Promise.allSettled(
        targets.map((target) => sendHandoverLevel(target, level, until, trigger, log)),
      );
      return { ok: true };
    } finally {
      if (level === "day") {
        finishedDayRuns.add(run.run_id);
        notifyDayDone();
      }
    }
  };
}

function readJobsState(stateFile?: string): CronJob[] {
  if (!stateFile) return [];
  try {
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as CronJob[]) : [];
  } catch {
    return [];
  }
}

function writeJobsState(stateFile: string | undefined, jobs: CronJob[], log: MemLog): void {
  if (!stateFile) return;
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(jobs) + "\n", { mode: 0o600 });
  } catch (err: unknown) {
    log("warn", "failed to persist handover state", {
      state_file: stateFile,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * Standalone scheduler-backed handover runner (used by sprint-4 unit tests).
 * In production, `CronService` hosts the same built-in `system:handover:day` and
 * `system:handover:week` jobs on the shared node `Scheduler`.
 */
export class HandoverTimer {
  readonly #opts: HandoverTimerOptions;
  readonly #clock: HandoverClock;
  readonly #log: MemLog;
  readonly #scheduler: Scheduler;
  #handoverDispatch: ((job: Readonly<CronJob>, run: Readonly<CronRun>) => Promise<DispatchResult>) | null = null;
  #wakeupTimer: unknown = null;
  #started = false;
  #stopped = false;
  #startPromise: Promise<void> | null = null;
  #tickChain: Promise<void> = Promise.resolve();
  #seq = 0;

  constructor(opts: HandoverTimerOptions) {
    parseDailyTime(opts.daily);
    const everyS = opts.everySeconds ?? parseHandoverEverySeconds();
    if (everyS !== undefined && (!Number.isFinite(everyS) || everyS <= 0)) {
      throw new Error(`everySeconds must be a positive number, got ${everyS}`);
    }
    this.#opts = opts;
    this.#clock = opts.clock ?? DEFAULT_CLOCK;
    this.#log = opts.log ?? (() => {});

    const persistedJobs = readJobsState(opts.stateFile);
    const ledger = async (events: ReadonlyArray<LedgerAppendEventInput>): Promise<LedgerAppendReceipt[]> => {
      const nowIso = new Date(this.#clock.now()).toISOString();
      const receipts = events.map(() => {
        const s = ++this.#seq;
        return {
          event_id: `handover-${s}`,
          seq: s,
          hash: `sha256:${String(s).padStart(64, "0")}`,
          ts: nowIso,
        };
      });
      return receipts;
    };

    this.#scheduler = new Scheduler({
      clock: this.#clock,
      ledger,
      jobs: persistedJobs,
      dispatch: async (job, run) => {
        if (!this.#handoverDispatch) return { ok: true };
        return this.#handoverDispatch(job, run);
      },
    });
  }

  start(): Promise<void> {
    if (this.#started || this.#stopped) {
      return this.#startPromise ?? Promise.resolve();
    }
    this.#started = true;
    this.#startPromise = (async () => {
      this.#handoverDispatch = await registerHandoverJobs({
        scheduler: this.#scheduler,
        daily: this.#opts.daily,
        everySeconds: this.#opts.everySeconds,
        getRunningAgents: this.#opts.getRunningAgents,
        clock: this.#clock,
        log: this.#log,
      });
      await this.#scheduler.start();
      writeJobsState(this.#opts.stateFile, this.#scheduler.listJobs(), this.#log);
      this.#armWakeup();
    })();
    return this.#startPromise;
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    if (this.#startPromise) {
      await this.#startPromise.catch(() => {});
    }
    this.#stopped = true;
    if (this.#wakeupTimer !== null) {
      this.#clock.clearTimeout(this.#wakeupTimer);
      this.#wakeupTimer = null;
    }
    await this.#scheduler.stop();
    await this.#tickChain.catch(() => {});
    writeJobsState(this.#opts.stateFile, this.#scheduler.listJobs(), this.#log);
  }

  #armWakeup(): void {
    if (this.#wakeupTimer !== null) {
      this.#clock.clearTimeout(this.#wakeupTimer);
      this.#wakeupTimer = null;
    }
    if (this.#stopped) return;

    const nowMs = this.#clock.now();
    let earliestMs: number | null = null;
    for (const job of this.#scheduler.listJobs()) {
      if (!job.enabled || !job.next_run_at) continue;
      const ms = Date.parse(job.next_run_at);
      if (!Number.isFinite(ms)) continue;
      if (earliestMs === null || ms < earliestMs) {
        earliestMs = ms;
      }
    }
    if (earliestMs === null) return;

    const delayMs = Math.max(0, Math.min(MAX_TIMER_MS, earliestMs - nowMs));
    this.#wakeupTimer = this.#clock.setTimeout(() => {
      this.#wakeupTimer = null;
      if (this.#stopped) return;
      const p = (async () => {
        await this.#scheduler.tick();
        writeJobsState(this.#opts.stateFile, this.#scheduler.listJobs(), this.#log);
        this.#armWakeup();
      })();
      this.#tickChain = this.#tickChain.then(() => p, () => p);
    }, delayMs);
  }
}
