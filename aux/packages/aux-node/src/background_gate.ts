// C17 (Kheira v1.1.0): the machine gate for background work. One gate per aux-node process, used by the background
// agent's job queue (background.ts) and by the node's own background runners (R141 skill trials, R142 arrival test).
// Specification references:
// - docs/78-v110-design.md 6.3 (idle = no turn of any agent but background, no mission / plan step, no exploring,
//   recording, Watch/Learn or Learn API session; 60 s settle; stop at once; one job per machine; CPU cap), 6.4 (inUse)
// - CHANGELOG R187 (Cheng 9 Dec: "All these need to work in the background and not disrupt the operation")
// Sources (MIT, attribution kept):
// - Hermes agent/review_idle_queue.py: the quiet clock (live-turn count, quiet_since reset by every turn start) held
//   for a settle window before anything runs. Unlike Hermes there is no defer_max_age_s: an old job never forces its
//   way in during work (owner rule, design 6.3).
// - Hermes agent/idle_schedule.py claim_run / release_run: the cross-process run claim (O_EXCL create of a claim file
//   holding the owner pid, host and image; taken over when the owner is provably dead, or when it is older than 1 h
//   and the owner cannot be checked).
// - owner ~/.local/bin/load-guard: machine load rules HIGH/LOW (high_pct 85 / busy_pct 70), MINBUSY (the background
//   process itself must use > 30 % of one core before load stops it), MAXPAUSE (never kept waiting by load alone more
//   than 30 min per idle window: then it runs at the cap), COOLDOWN (60 s between stops), top-5 processes logged.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { BusEventPayload } from "./agents.ts";

export const BACKGROUND_AGENT = "background";

export interface GateClock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

/** One CPU look over the last window: machinePct = % of the whole machine; bgPct = the background process, % of ONE core (like ps). */
export interface CpuSample {
  machinePct: number;
  bgPct: number;
}
export type CpuSampler = () => CpuSample | null | Promise<CpuSample | null>;

export type GateLog = (level: "info" | "warn", msg: string, fields?: Record<string, unknown>) => void;

export interface GateLoadConfig {
  /** Wait while the machine is at or above this % (and resume below it). */
  busyPct: number;
  /** Stop a running job when the machine is above this %... */
  highPct: number;
  /** ...and the background process uses more than this % of one core. */
  bgBusyPct: number;
  /** Never kept waiting by load alone longer than this per idle window (then it runs at the cap). */
  maxWaitMs: number;
  /** Least time between two load stops (and between a resume and the next stop). */
  cooldownMs: number;
  /** How often the sampler is read (its window). */
  sampleEveryMs: number;
}

export const DEFAULT_LOAD: GateLoadConfig = Object.freeze({
  busyPct: 70,
  highPct: 85,
  bgBusyPct: 30,
  maxWaitMs: 30 * 60_000,
  cooldownMs: 60_000,
  sampleEveryMs: 10_000,
});

export const DEFAULT_SETTLE_MS = 60_000;
export const CLAIM_STALE_MS = 3_600_000;

export interface GateOptions {
  /** Quiet time after the last turn / busy source before the gate opens ([background] settle_s; default 60 s). */
  settleMs?: number;
  clock?: GateClock;
  /** Machine CPU sampler; null = no load rules (a machine that cannot measure is not held back by them). */
  sampler?: CpuSampler | null;
  load?: Partial<GateLoadConfig>;
  /** Cross-process claim file (one job per machine); null = in-process mutex only. */
  claimFile?: string | null;
  claimStaleMs?: number;
  /** The top processes, logged with each load stop / resume. */
  topProcesses?: () => Promise<string[]>;
  log?: GateLog;
  /** How often busy sources are looked at while a job runs or someone waits (ms, default 500). */
  pollMs?: number;
}

/** A held slot: the one background job of this machine. `signal` aborts the moment the gate closes. */
export interface GateLease {
  readonly holder: string;
  readonly signal: AbortSignal;
  /** Why it was stopped (set when the signal aborted). */
  readonly stoppedFor: string | undefined;
  release(): void;
}

export type StopListener = (reason: string, holder: string) => void;

function realClock(): GateClock {
  return {
    now: () => Date.now(),
    setTimeout: (fn, ms) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    },
    clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
  };
}

// --- cross-process claim (Hermes agent/idle_schedule.py claim_run / release_run) ---

const IMAGE = randomUUID();

interface ClaimOwner {
  pid: number;
  host: string;
  image: string;
  holder: string;
}

function readOwner(file: string): ClaimOwner | null {
  try {
    const o = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ClaimOwner>;
    return typeof o.pid === "number" && typeof o.host === "string" ? (o as ClaimOwner) : null;
  } catch {
    return null;
  }
}

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM"; // exists, another user's
  }
}

/** Whether the claim's owner still runs; undefined when that cannot be proven (another host, unreadable record). */
function ownerAlive(o: ClaimOwner | null): boolean | undefined {
  if (!o || o.host !== os.hostname()) return undefined;
  if (o.pid === process.pid) return o.image === IMAGE; // this pid, but an earlier image of this process: abandoned
  return pidAlive(o.pid);
}

function createClaim(file: string, holder: string): boolean {
  try {
    fs.writeFileSync(file, JSON.stringify({ pid: process.pid, host: os.hostname(), image: IMAGE, holder }), { flag: "wx", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

/** One run at a time across processes: the exclusive create wins; a dead owner's claim (or a 1 h old unprovable one) is taken over. */
export function claimRun(file: string, holder: string, staleMs = CLAIM_STALE_MS, nowMs = Date.now()): boolean {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
  } catch {
    return true; // no claim dir: run anyway (Hermes does the same)
  }
  if (createClaim(file, holder)) return true;
  const raw = (() => {
    try {
      return fs.readFileSync(file, "utf8");
    } catch {
      return null;
    }
  })();
  if (raw === null) return createClaim(file, holder); // released meanwhile
  const owner = readOwner(file);
  const alive = ownerAlive(owner);
  let abandoned: boolean;
  if (alive !== undefined) abandoned = !alive;
  else {
    try {
      abandoned = nowMs - fs.statSync(file).mtimeMs > staleMs;
    } catch {
      abandoned = true;
    }
  }
  if (!abandoned) return false;
  try {
    // remove only the claim judged abandoned (a claim another process took meanwhile has other bytes)
    if (fs.readFileSync(file, "utf8") !== raw) return false;
    fs.unlinkSync(file);
  } catch {
    /* gone already */
  }
  return createClaim(file, holder);
}

/** Drops this process's claim; a claim another process took over stays. */
export function releaseRun(file: string): void {
  const o = readOwner(file);
  if (o === null || (o.pid === process.pid && o.image === IMAGE)) {
    try {
      fs.unlinkSync(file);
    } catch {
      /* gone */
    }
  }
}

/** The machine-wide default claim file (both aux-nodes of a machine, e.g. Ryzen's overlord and its local minion, share it). */
export function defaultClaimFile(): string {
  return process.env.TRELLIS_BG_CLAIM_FILE || path.join(os.tmpdir(), "trellis-background", "job.claim");
}

// --- default CPU sampler (os.cpus deltas; the background process from /proc/<pid>/stat on Linux) ---

/** Machine % from os.cpus() deltas; bg % of one core from /proc/<pid>/stat (0 where that cannot be read, e.g. Windows). */
export function osCpuSampler(bgPid: () => number | undefined): CpuSampler {
  let last: { idle: number; total: number; at: number; bgTicks: number } | null = null;
  const ticks = (): { idle: number; total: number } => {
    let idle = 0;
    let total = 0;
    for (const c of os.cpus()) {
      const t = c.times;
      idle += t.idle;
      total += t.user + t.nice + t.sys + t.idle + t.irq;
    }
    return { idle, total };
  };
  const bgTicks = (): number => {
    const pid = bgPid();
    if (!pid || process.platform !== "linux") return 0;
    try {
      const f = fs.readFileSync(`/proc/${pid}/stat`, "utf8");
      const rest = f.slice(f.lastIndexOf(")") + 2).split(" ");
      return Number(rest[11]) + Number(rest[12]); // utime + stime, clock ticks (100 Hz)
    } catch {
      return 0;
    }
  };
  return () => {
    const now = { ...ticks(), at: Date.now(), bgTicks: bgTicks() };
    const prev = last;
    last = now;
    if (!prev) return null;
    const dTotal = now.total - prev.total;
    const dt = (now.at - prev.at) / 1000;
    const machinePct = dTotal > 0 ? (100 * (dTotal - (now.idle - prev.idle))) / dTotal : 0;
    const bgPct = dt > 0 && now.bgTicks >= prev.bgTicks ? ((now.bgTicks - prev.bgTicks) / 100 / dt) * 100 : 0;
    return { machinePct, bgPct };
  };
}

/** The top 5 processes by CPU (ps on Linux/macOS, nothing elsewhere), for the load stop / resume log line. */
export function topProcesses(): Promise<string[]> {
  if (process.platform === "win32") return Promise.resolve([]);
  return new Promise((resolve) => {
    execFile("ps", ["-eo", "pcpu,comm", "--sort=-pcpu"], { timeout: 2000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(
        String(out)
          .split("\n")
          .slice(1, 6)
          .map((l) => l.trim().replace(/\s+/g, " "))
          .filter(Boolean),
      );
    });
  });
}

/**
 * The machine gate. Open = no turn of any agent but background is running, no busy source is on, both held for the
 * settle window, and the load rules allow it. One slot (lease) per machine: an in-process mutex plus the claim file.
 * When the gate closes while a lease is held, the lease's signal aborts and every stop listener runs at once
 * (synchronously inside onBusEvent for a turn_start).
 */
export class BackgroundGate {
  readonly settleMs: number;
  readonly load: GateLoadConfig;
  readonly #clock: GateClock;
  #sampler: CpuSampler | null;
  readonly #claimFile: string | null;
  readonly #claimStaleMs: number;
  readonly #top: () => Promise<string[]>;
  readonly #log: GateLog;
  readonly #pollMs: number;

  readonly #openTurns = new Map<string, string>();
  readonly #busy = new Map<string, () => boolean>();
  readonly #inUse = new Set<(ref: string) => boolean>();
  readonly #stopListeners = new Set<StopListener>();
  readonly #waiters = new Set<() => void>();
  #quietSince: number;
  #lease: { holder: string; ctl: AbortController; stoppedFor?: string } | null = null;
  #pollTimer: unknown = null;
  #sampleTimer: unknown = null;
  #lastSample: CpuSample | null = null;
  /** When the current idle window opened (settle done); load waiting is counted from here. */
  #windowStart: number | null = null;
  #loadHeld = false;
  #lastLoadStop = -Infinity;
  #lastLoadResume = -Infinity;
  readonly #stopLatencies: number[] = [];

  constructor(opts: GateOptions = {}) {
    this.settleMs = opts.settleMs ?? DEFAULT_SETTLE_MS;
    this.load = { ...DEFAULT_LOAD, ...(opts.load ?? {}) };
    this.#clock = opts.clock ?? realClock();
    this.#sampler = opts.sampler ?? null;
    this.#claimFile = opts.claimFile === undefined ? null : opts.claimFile;
    this.#claimStaleMs = opts.claimStaleMs ?? CLAIM_STALE_MS;
    this.#top = opts.topProcesses ?? topProcesses;
    this.#log = opts.log ?? (() => {});
    this.#pollMs = opts.pollMs ?? 500;
    // a fresh start counts as the end of work: nothing runs in the first settle window (Hermes interval_due seeds the clock)
    this.#quietSince = this.#clock.now();
  }

  // --- what makes the machine busy ---

  /** Every agent bus event of this machine (AgentManager.onBusEvent through CronService.handleBusEvent). */
  onBusEvent(ev: Pick<BusEventPayload, "agent" | "turn_id" | "session_id" | "type">): void {
    if (ev.agent === BACKGROUND_AGENT) return;
    const key = ev.turn_id || `${ev.agent}:${ev.session_id}`;
    if (ev.type === "turn_start") {
      const t0 = this.#clock.now();
      this.#openTurns.set(key, ev.agent);
      this.#quietSince = t0;
      this.#windowStart = null;
      if (this.#lease) {
        this.#stop("turn_start");
        this.#stopLatencies.push(this.#clock.now() - t0);
        if (this.#stopLatencies.length > 200) this.#stopLatencies.shift();
      }
    } else if (ev.type === "turn_end" || ev.type === "error") {
      if (this.#openTurns.delete(key) && this.#openTurns.size === 0) {
        this.#quietSince = this.#clock.now();
        this.#windowStart = null;
        this.#wake(); // a zero settle window (tests) opens at once
      }
    }
  }

  /** A named busy source (mission step, plan, exploring / recording / Watch-Learn / Learn API). Looked at while waiting or running. */
  addBusy(name: string, fn: () => boolean): () => void {
    this.#busy.set(name, fn);
    return () => {
      if (this.#busy.get(name) === fn) this.#busy.delete(name);
    };
  }

  /** A source that says whether a ref (skill:<name>, item:<id>, agent:<name>) is in use (design 6.4). */
  addInUse(fn: (ref: string) => boolean): () => void {
    this.#inUse.add(fn);
    return () => void this.#inUse.delete(fn);
  }

  /** Design 6.4: a risky change to ref waits while it is in use. An agent (its MEMORY.md) is in use while it has a turn running. */
  inUse(ref: string): boolean {
    if (ref.startsWith("agent:")) {
      const agent = ref.slice("agent:".length);
      for (const a of this.#openTurns.values()) if (a === agent) return true;
    }
    for (const f of this.#inUse) {
      try {
        if (f(ref)) return true;
      } catch {
        return true; // cannot tell: treat as in use (no lost update)
      }
    }
    return false;
  }

  /** Called when a stop must reach the background agent (bg.stop). */
  onStop(fn: StopListener): () => void {
    this.#stopListeners.add(fn);
    return () => void this.#stopListeners.delete(fn);
  }

  /** Names of what keeps the machine busy now (turns and busy sources); empty = quiet. */
  busyReasons(): string[] {
    const out: string[] = [];
    if (this.#openTurns.size > 0) out.push("turn");
    for (const [name, fn] of this.#busy) {
      let on = false;
      try {
        on = fn();
      } catch {
        on = true;
      }
      if (on) out.push(name);
    }
    return out;
  }

  /** Re-reads the busy sources; a source that turned on stops the job at once and restarts the settle clock. */
  refresh(): void {
    const now = this.#clock.now();
    if (this.busyReasons().length > 0) {
      this.#quietSince = now;
      this.#windowStart = null;
      if (this.#lease) this.#stop(this.busyReasons().join(","));
      return;
    }
    if (this.#windowStart === null && now - this.#quietSince >= this.settleMs) this.#windowStart = this.#quietSince + this.settleMs;
    if (this.#lease && this.#loadShouldStop(now)) {
      this.#lastLoadStop = now;
      this.#loadHeld = true;
      void this.#logLoad("background work stopped: machine busy", this.#lastSample);
      this.#stop("machine_load");
    }
  }

  // --- load rules (owner load-guard) ---

  /** Feed one CPU sample (the sampler timer does this; tests call it directly). */
  sample(s: CpuSample | null): void {
    this.#lastSample = s;
    const now = this.#clock.now();
    if (this.#loadHeld && s && s.machinePct < this.load.busyPct) {
      this.#loadHeld = false;
      this.#lastLoadResume = now;
      void this.#logLoad("background work may go on: machine calm", s);
    }
    this.refresh();
    this.#wake();
  }

  #overMaxWait(now: number): boolean {
    return this.#windowStart !== null && now - this.#windowStart >= this.load.maxWaitMs;
  }

  /** Load alone keeps the gate shut: machine >= busy_pct (or held after a load stop), unless this idle window already waited max_wait. */
  #loadBlocks(now: number): boolean {
    if (!this.#sampler && !this.#lastSample) return false;
    const s = this.#lastSample;
    if (!s) return false;
    if (this.#overMaxWait(now)) return false;
    return this.#loadHeld || s.machinePct >= this.load.busyPct;
  }

  #loadShouldStop(now: number): boolean {
    const s = this.#lastSample;
    if (!s || this.#overMaxWait(now)) return false;
    if (now - this.#lastLoadStop < this.load.cooldownMs || now - this.#lastLoadResume < this.load.cooldownMs) return false;
    return s.machinePct > this.load.highPct && s.bgPct > this.load.bgBusyPct;
  }

  async #logLoad(msg: string, s: CpuSample | null): Promise<void> {
    let top: string[] = [];
    try {
      top = await this.#top();
    } catch {
      /* best effort */
    }
    this.#log("info", msg, { machine_pct: Math.round(s?.machinePct ?? 0), background_pct: Math.round(s?.bgPct ?? 0), top });
  }

  // --- open / slot ---

  /** Open = quiet for the settle window and the load rules allow it (the slot may still be held). */
  isOpen(): boolean {
    this.refresh();
    const now = this.#clock.now();
    if (this.busyReasons().length > 0) return false;
    if (now - this.#quietSince < this.settleMs) return false;
    return !this.#loadBlocks(now);
  }

  /** What the R141 trials / R142 arrival test look at: true unless the gate is open and no background job holds the slot. */
  runnersBusy(): boolean {
    return !this.isOpen() || this.#lease !== null;
  }

  /** Whether a background job holds the slot now. */
  get held(): boolean {
    return this.#lease !== null;
  }

  /** Takes the machine's one slot when the gate is open; null otherwise. */
  acquire(holder: string): GateLease | null {
    if (this.#lease || !this.isOpen()) return null;
    if (this.#claimFile && !claimRun(this.#claimFile, holder, this.#claimStaleMs)) return null;
    const entry: { holder: string; ctl: AbortController; stoppedFor?: string } = { holder, ctl: new AbortController() };
    this.#lease = entry;
    this.#ensurePoll();
    let released = false;
    return {
      holder,
      signal: entry.ctl.signal,
      get stoppedFor() {
        return entry.stoppedFor;
      },
      release: () => {
        if (released) return;
        released = true;
        if (this.#lease === entry) this.#lease = null;
        if (this.#claimFile) releaseRun(this.#claimFile);
        this.#wake();
      },
    };
  }

  /** Waits until the gate is open (true) or until timeoutMs / signal (false). */
  waitOpen(timeoutMs: number, signal?: AbortSignal): Promise<boolean> {
    if (this.isOpen()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let done = false;
      let timer: unknown = null;
      const finish = (v: boolean): void => {
        if (done) return;
        done = true;
        this.#waiters.delete(check);
        if (timer !== null) this.#clock.clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        resolve(v);
      };
      const check = (): void => {
        if (this.isOpen()) finish(true);
      };
      const onAbort = (): void => finish(false);
      signal?.addEventListener("abort", onAbort, { once: true });
      timer = this.#clock.setTimeout(() => finish(this.isOpen()), timeoutMs);
      this.#waiters.add(check);
      this.#ensurePoll();
    });
  }

  /** Stop latencies (ms from turn_start to the stop listeners) for the MEMEVAL line. */
  stopLatencyP95(): number {
    if (this.#stopLatencies.length === 0) return 0;
    const sorted = [...this.#stopLatencies].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)]!;
  }

  /** Sets the CPU sampler (production: osCpuSampler of the background agent's pid). */
  setSampler(s: CpuSampler | null): void {
    this.#sampler = s;
  }

  /** Start reading the CPU sampler every sampleEveryMs (no-op without a sampler). */
  startSampling(): void {
    if (!this.#sampler || this.#sampleTimer !== null) return;
    const tick = (): void => {
      this.#sampleTimer = this.#clock.setTimeout(tick, this.load.sampleEveryMs);
      Promise.resolve()
        .then(() => this.#sampler!())
        .then((s) => this.sample(s ?? null))
        .catch(() => {});
    };
    tick();
  }

  close(): void {
    if (this.#sampleTimer !== null) this.#clock.clearTimeout(this.#sampleTimer);
    if (this.#pollTimer !== null) this.#clock.clearTimeout(this.#pollTimer);
    this.#sampleTimer = null;
    this.#pollTimer = null;
    for (const w of [...this.#waiters]) w();
  }

  #stop(reason: string): void {
    const lease = this.#lease;
    if (!lease || lease.ctl.signal.aborted) return;
    lease.stoppedFor = reason;
    for (const fn of this.#stopListeners) {
      try {
        fn(reason, lease.holder);
      } catch {
        /* a listener never blocks the stop */
      }
    }
    lease.ctl.abort(new Error(`background work stopped: ${reason}`));
  }

  #wake(): void {
    for (const w of [...this.#waiters]) w();
  }

  #ensurePoll(): void {
    if (this.#pollTimer !== null) return;
    const tick = (): void => {
      this.#pollTimer = null;
      this.refresh();
      this.#wake();
      if (this.#lease || this.#waiters.size > 0) this.#pollTimer = this.#clock.setTimeout(tick, this.#pollMs);
    };
    this.#pollTimer = this.#clock.setTimeout(tick, this.#pollMs);
  }
}
