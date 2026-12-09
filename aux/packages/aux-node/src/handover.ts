// Daily and weekly handover capsule jobs on @trellis/scheduler (replaces sprint-4 standalone timer).
// Specification references:
// - docs/spec/01-prd.md E08-S05 (day and week handover capsules on the scheduler)
// - docs/spec/05-design.md section 8 (context.toml handover.daily = "03:00")
// - schema/v1/aux-api.json bus context.handover, transport.aux_state.test_hooks (TRELLIS_AUX_HANDOVER_EVERY_S)
// - docs/78-v110-design.md 6.1, 6.2 (C17): once the background agent's runtime is installed, the 03:00 job no longer
//   calls context.handover in the agents; its cron_run record makes one handover job per agent that spoke in the period
//   (memory projection.ts applyBg) and the background agent does them. Also registers system:background:daily (30 min
//   later), whose cron_run makes the curator, health_sweep and failure_notes jobs.
// - C18: the runtime is installed (agent-runtime/src/background/main.ts, jobs.ts runHandoverJobKind = the body of the
//   agent's old handleHandover), so by default no agent is called here any more; the agent path below is only the
//   fallback of an install without the runtime file.

import {
  Scheduler,
  validateTimeZone,
  type CronJob,
  type CronRun,
  type DispatchResult,
  type SchedulerClock,
} from "../../scheduler/src/index.ts";
import fs from "node:fs";

import { BACKGROUND_DAILY_JOB_ID, HANDOVER_DAY_JOB_ID, HANDOVER_WEEK_JOB_ID } from "./cron.ts";
import { BACKGROUND_ENTRYPOINT } from "./background.ts";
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

export interface RegisterHandoverOptions {
  scheduler: Scheduler;
  daily: string;
  everySeconds?: number;
  getRunningAgents: () => HandoverTarget[];
  clock?: SchedulerClock;
  log?: MemLog;
  /**
   * C17: true = the handover jobs are queued for the background agent (the cron_run record is the hand-off) and no
   * agent is called. Default: true once the background runtime (BACKGROUND_ENTRYPOINT, card C18) is installed.
   */
  useBackground?: () => boolean;
}

const HHMM_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const HANDOVER_GRACE_S = 86_400; // 24 hours catch-up window matching sprint-4 semantics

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

  // C17: the daily background run, 30 min after the handover (the scheduler's cron_run record makes the jobs)
  const bgTotal = (hour * 60 + minute + 30) % 1440;
  const bgSpec = everyMs !== null ? `every ${everyMs}ms` : `${bgTotal % 60} ${Math.floor(bgTotal / 60)} * * *`;
  const existingBg = opts.scheduler.getJob(BACKGROUND_DAILY_JOB_ID);
  if (!existingBg || existingBg.spec !== bgSpec || existingBg.tz !== tz || existingBg.grace_s !== graceS) {
    await opts.scheduler.upsertJob({
      job_id: BACKGROUND_DAILY_JOB_ID,
      agent_id: null,
      spec: bgSpec,
      tz,
      grace_s: graceS,
      catch_up: true,
      enabled: true,
      overlap: "skip",
      ...(everyMs !== null ? { next_run_at: everyNextRun } : {}),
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
    // C17: the daily background run is not a handover; its cron_run record is the hand-off (projection.ts applyBg)
    if (job.job_id === BACKGROUND_DAILY_JOB_ID) return { ok: true };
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
      const useBackground = opts.useBackground ?? (() => fs.existsSync(BACKGROUND_ENTRYPOINT));
      if (useBackground()) {
        // C17: the cron_run record of this run is the hand-off: one handover job per agent (projection.ts applyBg)
        log("info", "handover queued for the background agent", { level, run_id: run.run_id });
        return { ok: true };
      }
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
