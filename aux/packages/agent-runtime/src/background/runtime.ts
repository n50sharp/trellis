// v1.1.0 C18 (docs/78-v110-design.md 6.2, 6.3): the background agent's job loop. One job at a time: bg.next (aux-node
// hands one out only while the machine is idle) -> run it (jobs.ts) -> bg.done. bg.stop from aux-node (a turn, a
// mission step, an exploring pass started) aborts the job at once (model fetch and tool calls), the try is recorded as
// stopped (attempt unchanged) with what it already wrote, and the job waits for the next idle window. The watchdog
// (watch.ts) stops a job that runs too long, stalls or loses aux-node: it aborts the model fetch, kills the job's child
// processes and records the try as failed with the trigger (aux-node's retry ladder: 1 h, 6 h, then gave_up).
// R189: no day budget and no token cap; every model call is a `usage` event with lane and job_id.
// Sources: Kheira delegate.ts runOneChild abort chain (sub_agent.ts chainAbort) and its delegate_start / delegate_end
// pair (here bg_job_run, written by aux-node); VAOS mission-control watchdog.py Watcher.trigger (abort, kill, record).
import type { LaneUsage } from "../sub_agent.ts";
import { chainAbort } from "../sub_agent.ts";
import { JOB_RUNNERS, type BgJob, type JobEnv, type JobResult, type JobRunner } from "./jobs.ts";
import { DEFAULT_WATCH, evaluate, triggerReason, type WatchConfig, type WatchTrigger } from "./watch.ts";

/** The part of the bus peer the runtime needs (agent-runtime bus.ts JsonRpcPeer). */
export interface BgPeer {
  request<R = unknown>(method: string, params: unknown): Promise<R>;
  onNotification(handler: (method: string, params: unknown) => void): void;
}

export interface BackgroundRuntimeOptions {
  bus: BgPeer;
  env: JobEnv;
  /** Appends one `usage` ledger event of the background agent (core ledger.append). */
  appendUsage(u: LaneUsage, sessionId: string): Promise<unknown>;
  runners?: Readonly<Record<string, JobRunner>>;
  watch?: WatchConfig;
  /** How often the watchdog looks (default 1 s). */
  watchEveryMs?: number;
  /** bg.next long-poll (default 25 s). */
  waitMs?: number;
  /** False once aux-node is gone (the bus closed). */
  alive?: () => boolean;
  now?: () => number;
  log?: (level: "info" | "warn", msg: string, fields?: Record<string, unknown>) => void;
}

export interface JobRun {
  job: BgJob;
  status: "done" | "failed" | "stopped" | "skipped";
  changes: string[];
  model_calls: number;
  cost_usd: number;
  ms: number;
  error?: string;
  trigger?: WatchTrigger;
}

interface Running {
  job: BgJob;
  startedAt: number;
  lastActivity: number;
  abort: AbortController;
  stopReason?: string;
  trigger?: WatchTrigger;
  children: Set<number>;
}

/** The day's background session (design 6.7: one session per day). */
export function bgSessionId(now: number): string {
  return `bg-${new Date(now).toISOString().slice(0, 10)}`;
}

export class BackgroundRuntime {
  readonly #o: BackgroundRuntimeOptions;
  readonly #runners: Readonly<Record<string, JobRunner>>;
  readonly #watch: WatchConfig;
  readonly #now: () => number;
  readonly #stop = new AbortController();
  #running: Running | null = null;
  #loop: Promise<void> | null = null;
  /** Usage events still being written; a stopped job sends none after its stop (they are awaited before bg.done). */
  readonly #pendingUsage = new Set<Promise<unknown>>();

  constructor(o: BackgroundRuntimeOptions) {
    this.#o = o;
    this.#runners = o.runners ?? JOB_RUNNERS;
    this.#watch = o.watch ?? DEFAULT_WATCH;
    this.#now = o.now ?? Date.now;
    o.bus.onNotification((method, params) => {
      if (method === "bg.stop") this.stopJob(params);
    });
  }

  /** The job running now (tests). */
  get current(): BgJob | null {
    return this.#running?.job ?? null;
  }

  /** bg.stop {job_id?, reason?}: abort the running job at once (stopped, not failed). */
  stopJob(params: unknown): void {
    const r = this.#running;
    if (!r) return;
    const p = params && typeof params === "object" ? (params as { job_id?: unknown; reason?: unknown }) : {};
    if (typeof p.job_id === "string" && p.job_id !== r.job.job_id) return;
    r.stopReason ??= typeof p.reason === "string" && p.reason ? p.reason : "the machine got busy";
    this.#abortRunning(r);
  }

  /** A child process the job started (killed when the job is stopped or the watchdog fires). */
  registerChild(pid: number): void {
    this.#running?.children.add(pid);
  }

  #abortRunning(r: Running): void {
    r.abort.abort();
    for (const pid of r.children) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* already gone */
      }
    }
    r.children.clear();
  }

  /** One watchdog look at the running job (also called by tests). */
  checkWatchdog(): WatchTrigger | null {
    const r = this.#running;
    if (!r || r.abort.signal.aborted) return null;
    const t = evaluate({ startedAt: r.startedAt }, this.#now(), this.#watch, r.lastActivity, this.#o.alive?.() ?? true);
    if (t) {
      r.trigger = t;
      this.#o.log?.("warn", "background job stopped by the watchdog", { job_id: r.job.job_id, kind: r.job.kind, trigger: t });
      this.#abortRunning(r);
    }
    return t;
  }

  /** Runs one job to the end (done / failed / stopped / skipped); does not call bg.done. */
  async runJob(job: BgJob): Promise<JobRun> {
    const outer = chainAbort(this.#stop.signal);
    const r: Running = { job, startedAt: this.#now(), lastActivity: this.#now(), abort: outer.controller, children: new Set() };
    this.#running = r;
    let modelCalls = 0;
    let cost = 0;
    const session = bgSessionId(this.#now());
    const timer = setInterval(() => this.checkWatchdog(), this.#o.watchEveryMs ?? 1000);
    timer.unref?.();
    let res: JobResult;
    try {
      const runner = this.#runners[job.kind];
      if (!runner) res = { status: "skipped", changes: [], error: `no runner for job kind ${job.kind} on this version` };
      else
        res = await runner(this.#o.env, {
          job,
          signal: r.abort.signal,
          touch: () => {
            r.lastActivity = this.#now();
          },
          usage: async (u) => {
            r.lastActivity = this.#now();
            // a call that answered after the stop is not recorded as this job's work (nothing after the stop)
            if (r.abort.signal.aborted) return;
            modelCalls++;
            cost += typeof u.cost === "number" ? u.cost : 0;
            const p = this.#o.appendUsage({ ...(u as LaneUsage), job_id: job.job_id }, session);
            this.#pendingUsage.add(p);
            try {
              await p;
            } finally {
              this.#pendingUsage.delete(p);
            }
          },
        });
    } catch (e) {
      res = { status: "failed", changes: [], error: e instanceof Error ? e.message : String(e) };
    } finally {
      clearInterval(timer);
      outer.dispose();
      for (const pid of r.children) {
        try {
          process.kill(pid, "SIGKILL");
        } catch {
          /* gone */
        }
      }
      this.#running = null;
    }
    await Promise.allSettled([...this.#pendingUsage]);
    const base = { job, changes: res.changes, model_calls: modelCalls, cost_usd: cost, ms: this.#now() - r.startedAt };
    if (r.trigger) return { ...base, status: "failed", trigger: r.trigger, error: triggerReason(r.trigger, this.#watch) };
    if (r.stopReason !== undefined || (r.abort.signal.aborted && !this.#stop.signal.aborted)) return { ...base, status: "stopped", error: r.stopReason ?? "stopped" };
    if (this.#stop.signal.aborted) return { ...base, status: "stopped", error: "the background agent is stopping" };
    return { ...base, status: res.status, ...(res.error ? { error: res.error } : {}) };
  }

  /** One bg.next -> run -> bg.done round; false when nothing was handed out. */
  async once(): Promise<boolean> {
    const got = await this.#o.bus.request<{ job: BgJob | null }>("bg.next", { wait_ms: this.#o.waitMs ?? 25_000 });
    const job = got?.job;
    if (!job) return false;
    const run = await this.runJob(job);
    await this.#o.bus.request("bg.done", {
      job_id: job.job_id,
      status: run.status,
      ms: run.ms,
      model_calls: run.model_calls,
      cost_usd: run.cost_usd,
      changes: run.changes,
      ...(run.error ? { error: run.error } : {}),
    });
    this.#o.log?.(run.status === "failed" ? "warn" : "info", "background job", {
      job_id: job.job_id,
      kind: job.kind,
      status: run.status,
      ms: run.ms,
      model_calls: run.model_calls,
      ...(run.trigger ? { trigger: run.trigger } : {}),
    });
    return true;
  }

  /** The loop until close() (errors are logged and the loop waits a little before asking again). */
  start(): Promise<void> {
    this.#loop ??= (async () => {
      while (!this.#stop.signal.aborted) {
        try {
          await this.once();
        } catch (e) {
          if (this.#stop.signal.aborted || this.#o.alive?.() === false) break;
          this.#o.log?.("warn", "background loop", { error: e instanceof Error ? e.message : String(e) });
          await new Promise<void>((res) => setTimeout(res, 2000).unref?.());
        }
      }
    })();
    return this.#loop;
  }

  /** Stops the loop and the running job (recorded as stopped). */
  async close(): Promise<void> {
    this.#stop.abort();
    const r = this.#running;
    if (r) this.#abortRunning(r);
    await this.#loop?.catch(() => undefined);
  }
}
