// Daily and weekly handover capsule timer for trellis-aux.
// Specification references:
// - docs/spec/01-prd.md E08-S05 (day and week handover capsules on an aux timer)
// - docs/spec/05-design.md section 8 (context.toml handover.daily = "03:00")
// - schema/v1/aux-api.json bus context.handover, transport.aux_state.test_hooks (TRELLIS_AUX_HANDOVER_EVERY_S)

import fs from "node:fs";
import path from "node:path";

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
  /** Optional path to persist the last run day/week slot across restarts. */
  stateFile?: string;
  /** Returns currently running agent bus targets. */
  getRunningAgents: () => HandoverTarget[];
  /** Injectable clock for unit tests; defaults to Date.now + unref'd setTimeout. */
  clock?: HandoverClock;
  /** Structured logger; errors from agents are logged, never fatal. */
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

function localDateKey(d: Date): string {
  const y = String(d.getFullYear()).padStart(4, "0");
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

interface PersistedState {
  lastDaySlot?: string;
  lastWeekSlot?: string;
}

function readState(stateFile?: string): PersistedState {
  if (!stateFile) return {};
  try {
    const raw = fs.readFileSync(stateFile, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const obj = parsed as Record<string, unknown>;
    const out: PersistedState = {};
    if (typeof obj.lastDaySlot === "string") out.lastDaySlot = obj.lastDaySlot;
    if (typeof obj.lastWeekSlot === "string") out.lastWeekSlot = obj.lastWeekSlot;
    return out;
  } catch {
    return {};
  }
}

function writeState(stateFile: string | undefined, state: PersistedState, log: MemLog): void {
  if (!stateFile) return;
  try {
    fs.mkdirSync(path.dirname(stateFile), { recursive: true });
    fs.writeFileSync(stateFile, JSON.stringify(state) + "\n", { mode: 0o600 });
  } catch (err: unknown) {
    log("warn", "failed to persist handover state", {
      state_file: stateFile,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

export class HandoverTimer {
  readonly #hour: number;
  readonly #minute: number;
  readonly #everyMs: number | null;
  readonly #stateFile?: string;
  readonly #getRunningAgents: () => HandoverTarget[];
  readonly #clock: HandoverClock;
  readonly #log: MemLog;
  #state: PersistedState;
  #timer: unknown = null;
  #started = false;
  #stopped = false;
  #inFlight: Promise<void> = Promise.resolve();

  constructor(opts: HandoverTimerOptions) {
    const { hour, minute } = parseDailyTime(opts.daily);
    this.#hour = hour;
    this.#minute = minute;
    const everyS = opts.everySeconds ?? parseHandoverEverySeconds();
    if (everyS !== undefined && (!Number.isFinite(everyS) || everyS <= 0)) {
      throw new Error(`everySeconds must be a positive number, got ${everyS}`);
    }
    this.#everyMs = everyS !== undefined ? Math.max(1, Math.round(everyS * 1000)) : null;
    this.#stateFile = opts.stateFile;
    this.#getRunningAgents = opts.getRunningAgents;
    this.#clock = opts.clock ?? DEFAULT_CLOCK;
    this.#log = opts.log ?? (() => {});
    this.#state = readState(this.#stateFile);
  }

  start(): void {
    if (this.#started || this.#stopped) return;
    this.#started = true;

    if (this.#everyMs !== null) {
      this.#scheduleTestHook();
      return;
    }

    const nowMs = this.#clock.now();
    const nowDate = new Date(nowMs);
    const todaySlot = new Date(
      nowDate.getFullYear(),
      nowDate.getMonth(),
      nowDate.getDate(),
      this.#hour,
      this.#minute,
      0,
      0,
    );
    const mostRecentSlot =
      nowMs >= todaySlot.getTime()
        ? todaySlot
        : new Date(
            nowDate.getFullYear(),
            nowDate.getMonth(),
            nowDate.getDate() - 1,
            this.#hour,
            this.#minute,
            0,
            0,
          );
    const mostRecentKey = localDateKey(mostRecentSlot);

    const missed =
      this.#state.lastDaySlot !== undefined
        ? mostRecentKey > this.#state.lastDaySlot
        : nowMs >= todaySlot.getTime();

    if (missed) {
      const sendWeek = mostRecentSlot.getDay() === 1 && this.#state.lastWeekSlot !== mostRecentKey;
      this.#markSlot(mostRecentKey, sendWeek);
      this.#enqueue(() => this.#dispatch(sendWeek, "missed"));
    }

    this.#scheduleNextDaily();
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    if (this.#timer !== null) {
      this.#clock.clearTimeout(this.#timer);
      this.#timer = null;
    }
    await this.#inFlight.catch(() => {});
  }

  #enqueue(fn: () => Promise<void>): void {
    this.#inFlight = this.#inFlight.then(fn, fn);
  }

  #markSlot(dayKey: string, includeWeek: boolean): void {
    this.#state.lastDaySlot = dayKey;
    if (includeWeek) {
      this.#state.lastWeekSlot = dayKey;
    }
    writeState(this.#stateFile, this.#state, this.#log);
  }

  #scheduleTestHook(): void {
    if (this.#stopped || this.#everyMs === null) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      if (this.#stopped) return;
      this.#enqueue(async () => {
        await this.#dispatch(true, "test_hook");
        if (!this.#stopped) {
          this.#scheduleTestHook();
        }
      });
    }, this.#everyMs);
  }

  #scheduleNextDaily(): void {
    if (this.#stopped) return;
    const nowMs = this.#clock.now();
    const d = new Date(nowMs);
    const next = new Date(d.getFullYear(), d.getMonth(), d.getDate(), this.#hour, this.#minute, 0, 0);
    while (
      next.getTime() <= nowMs ||
      (this.#state.lastDaySlot !== undefined && localDateKey(next) <= this.#state.lastDaySlot)
    ) {
      next.setDate(next.getDate() + 1);
      next.setHours(this.#hour, this.#minute, 0, 0);
    }

    const delayMs = Math.max(1, next.getTime() - nowMs);
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      if (this.#stopped) return;
      if (this.#clock.now() < next.getTime()) {
        this.#scheduleNextDaily();
        return;
      }
      const key = localDateKey(next);
      const sendWeek = next.getDay() === 1 && this.#state.lastWeekSlot !== key;
      this.#markSlot(key, sendWeek);
      this.#enqueue(() => this.#dispatch(sendWeek, "daily"));
      this.#scheduleNextDaily();
    }, delayMs);
  }

  async #dispatch(includeWeek: boolean, trigger: string): Promise<void> {
    const targets = this.#getRunningAgents();
    if (targets.length === 0) return;

    const until = new Date(this.#clock.now()).toISOString();
    await Promise.allSettled(
      targets.map(async (target) => {
        await this.#sendLevel(target, "day", until, trigger);
        if (includeWeek) {
          await this.#sendLevel(target, "week", until, trigger);
        }
      }),
    );
  }

  async #sendLevel(
    target: HandoverTarget,
    level: HandoverLevel,
    until: string,
    trigger: string,
  ): Promise<void> {
    try {
      const res = await target.peer.call<{ capsule_id?: string; skipped?: string }>("context.handover", {
        level,
        until,
      });
      this.#log("info", "context.handover sent", {
        agent: target.agent,
        level,
        until,
        trigger,
        ...(res?.capsule_id ? { capsule_id: res.capsule_id } : {}),
        ...(res?.skipped ? { skipped: res.skipped } : {}),
      });
    } catch (err: unknown) {
      this.#log("warn", "context.handover failed", {
        agent: target.agent,
        level,
        until,
        trigger,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
