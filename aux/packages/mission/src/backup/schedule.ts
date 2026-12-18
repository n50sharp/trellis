// Backup schedule (spec 013 design decision 5, scenario 4, tasks.md Contracts).

export interface BackupSchedule {
  start(): void;
  stop(): void;
  nextRun(): string | null;
  runNow(): Promise<unknown>;
}

/** `schedule = "off"` (any case): no timer is ever armed; the Run now button still works. */
export function isBackupOff(schedule: string): boolean {
  return schedule.trim().toLowerCase() === "off";
}

const DAILY_RE = /^(?:daily\s+)?([01]?\d|2[0-3]):([0-5]\d)$/i;
const MAX_TIMER_MS = 2_147_483_647;

/** Parse "daily HH:MM" or "HH:MM" (24 h local time); empty defaults to 03:00. */
export function parseBackupSchedule(schedule: string): { hour: number; minute: number } {
  const raw = schedule.trim() || "daily 03:00";
  const m = DAILY_RE.exec(raw);
  if (!m) {
    throw new Error(`backup.schedule must be "daily HH:MM" or "HH:MM" (24 h local time), got ${JSON.stringify(schedule)}`);
  }
  return { hour: Number(m[1]), minute: Number(m[2]) };
}

function nextOccurrence(from: Date, hour: number, minute: number): Date {
  const next = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute, 0, 0);
  if (next.getTime() <= from.getTime()) {
    next.setDate(next.getDate() + 1);
  }
  return next;
}

/**
 * Daily backup schedule calling `backup.run` at the configured local time.
 * Guards against concurrent runs so `backup.run` never executes twice at once.
 */
export function createBackupSchedule(opts: {
  call: (method: string, params?: unknown) => Promise<unknown>;
  schedule: string;
  now: () => Date;
  setTimer: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  target?: string;
  keep?: number;
}): BackupSchedule {
  const off = isBackupOff(opts.schedule);
  const { hour, minute } = off ? { hour: 0, minute: 0 } : parseBackupSchedule(opts.schedule);
  const runParams: Record<string, unknown> = {};
  if (opts.target) runParams.target = opts.target;
  if (typeof opts.keep === "number" && opts.keep > 0) runParams.keep = opts.keep;

  let running = false;
  let nextAt: Date | null = null;
  let timerHandle: unknown = null;
  let inFlight: Promise<unknown> | null = null;

  function arm(): void {
    if (!running) return;
    const current = opts.now();
    nextAt = nextOccurrence(current, hour, minute);
    const delayMs = Math.min(Math.max(1, nextAt.getTime() - current.getTime()), MAX_TIMER_MS);
    timerHandle = opts.setTimer(() => {
      timerHandle = null;
      if (!running) return;
      void runNow().catch(() => {});
      arm();
    }, delayMs);
  }

  function runNow(): Promise<unknown> {
    if (inFlight) return inFlight;
    inFlight = (async () => opts.call("backup.run", runParams))().finally(() => {
      inFlight = null;
    });
    return inFlight;
  }

  function start(): void {
    if (running || off) return;
    running = true;
    arm();
  }

  function stop(): void {
    running = false;
    nextAt = null;
    if (timerHandle !== null) {
      if (opts.clearTimer) {
        opts.clearTimer(timerHandle);
      } else if (typeof globalThis.clearTimeout === "function") {
        globalThis.clearTimeout(timerHandle as ReturnType<typeof setTimeout>);
      }
      timerHandle = null;
    }
  }

  function nextRun(): string | null {
    return nextAt ? nextAt.toISOString() : null;
  }

  return { start, stop, nextRun, runNow };
}
