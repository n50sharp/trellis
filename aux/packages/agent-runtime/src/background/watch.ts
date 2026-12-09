// v1.1.0 C18 V4 (docs/78-v110-design.md 6.2 "Failures", 6.3): the background job watchdog. Pure: no IO.
// Source: VAOS mission-control apps/factory-control/watchdog.py evaluate(card, now, cfg, exit_code, alive) and
// Watcher.trigger (block with a reason, kill the worker, keep the work). Translated: a job instead of a card, no exit
// code (the job runs in this process), "worker_died" becomes process_lost (aux-node, the only one who can record the
// try, is gone). Spend is never a trigger (R189: no token or money limit for the helpers).

export type WatchTrigger = "wall_clock" | "stalled" | "process_lost";

export interface WatchConfig {
  /** A job running longer than this is stopped (default 20 min). */
  wallMs: number;
  /** A job with no model call, tool run or bus answer for this long is stopped (default 5 min). */
  stallMs: number;
}

export const DEFAULT_WATCH: Readonly<WatchConfig> = Object.freeze({ wallMs: 20 * 60_000, stallMs: 5 * 60_000 });

export interface WatchedJob {
  startedAt: number;
}

/**
 * Which trigger fires for a running job now, or null. Order as in the VAOS watchdog: the wall clock first, then a lost
 * process, then a stall (no activity since lastActivity).
 */
export function evaluate(job: WatchedJob, now: number, cfg: WatchConfig, lastActivity: number | undefined, alive: boolean): WatchTrigger | null {
  if (now - job.startedAt > cfg.wallMs) return "wall_clock";
  if (!alive) return "process_lost";
  if (now - (lastActivity ?? job.startedAt) > cfg.stallMs) return "stalled";
  return null;
}

/** The plain reason written with the failed try. */
export function triggerReason(t: WatchTrigger, cfg: WatchConfig): string {
  switch (t) {
    case "wall_clock":
      return `stopped by the watchdog: the job ran longer than ${Math.round(cfg.wallMs / 60_000)} min`;
    case "stalled":
      return `stopped by the watchdog: no progress for ${Math.round(cfg.stallMs / 60_000)} min`;
    case "process_lost":
      return "stopped by the watchdog: the node service is gone";
  }
}
