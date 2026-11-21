// Core cron scheduler with at-most-once dispatch, grace/catch-up, overlap policy, and ledger events.
// Specification references:
// - docs/spec/01-prd.md E06-S02 (next run advanced before dispatch, grace & catch-up, per-job model/skills)
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 5 (cron lives in aux, grace 10m default)
// - schema/v1/events.json kinds cron_job and cron_run

import type { LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";
import { next, parseSchedule, type ParsedSchedule } from "./schedule.ts";
import { generateUuidV7 } from "./uuidv7.ts";

export const DEFAULT_GRACE_S = 600;
export const DEFAULT_OVERLAP_POLICY: OverlapPolicy = "skip";

export type OverlapPolicy = "skip" | "allow";
export type RunOutcome = "queued" | "running" | "ok" | "error" | "missed" | "skipped";
export type RunTrigger = "schedule" | "manual" | "catchup";
export type JobOutcome = "created" | "updated" | "scheduled" | "closed" | "disabled";

export interface CronJob {
  job_id: string;
  agent_id: string | null;
  spec: string;
  tz: string;
  model: string | null;
  skills: string[];
  prompt: string | null;
  next_run_at: string | null;
  grace_s: number;
  catch_up: boolean;
  enabled: boolean;
  overlap: OverlapPolicy;
  one_shot: boolean;
  last_run_id?: string | null;
  last_outcome?: string | null;
  updated_at?: string | null;
}

export interface CreateJobInput {
  job_id?: string;
  agent_id?: string | null;
  spec: string;
  tz?: string;
  model?: string | null;
  skills?: string[];
  prompt?: string | null;
  grace_s?: number;
  catch_up?: boolean;
  enabled?: boolean;
  overlap?: OverlapPolicy;
  next_run_at?: string | null;
}

export interface CronRun {
  run_id: string;
  job_id: string;
  spec: string;
  next_run_at: string;
  outcome: RunOutcome;
  started_at: string;
  finished_at: string | null;
  agent_id: string | null;
  session_id: string | null;
  model: string | null;
  trigger: RunTrigger;
  output_ref: string | null;
  error: string | null;
}

export interface DispatchResult {
  ok: boolean;
  outputRef?: string | null;
  sessionId?: string | null;
  model?: string | null;
  error?: string | null;
}

export type LedgerAppendFn = (
  events: ReadonlyArray<LedgerAppendEventInput>,
) => Promise<LedgerAppendReceipt[]>;

export type DispatchFn = (
  job: Readonly<CronJob>,
  run: Readonly<CronRun>,
) => Promise<DispatchResult | void> | DispatchResult | void;

export interface SchedulerClock {
  now(): number;
  setTimeout?(fn: () => void, ms: number): unknown;
  clearTimeout?(handle: unknown): void;
}

export interface SchedulerOptions {
  clock?: SchedulerClock;
  ledger: LedgerAppendFn;
  dispatch: DispatchFn;
  jobs?: ReadonlyArray<CronJob>;
  /** Optional polling interval in ms when start() runs a background loop (disabled when omitted). */
  pollMs?: number;
  idGenerator?: (nowMs: number) => string;
}

function normalizeJob(raw: CronJob): { job: CronJob; parsed: ParsedSchedule } {
  const tz = raw.tz || "UTC";
  const parsed = parseSchedule(raw.spec, tz);
  const job: CronJob = {
    job_id: raw.job_id,
    agent_id: raw.agent_id ?? null,
    spec: raw.spec,
    tz,
    model: raw.model ?? null,
    skills: [...(raw.skills ?? [])],
    prompt: raw.prompt ?? null,
    next_run_at: raw.next_run_at ?? null,
    grace_s: Number.isFinite(raw.grace_s) && raw.grace_s >= 0 ? raw.grace_s : DEFAULT_GRACE_S,
    catch_up: raw.catch_up ?? true,
    enabled: raw.enabled ?? true,
    overlap: raw.overlap ?? DEFAULT_OVERLAP_POLICY,
    one_shot: raw.one_shot ?? parsed.kind === "once",
    last_run_id: raw.last_run_id ?? null,
    last_outcome: raw.last_outcome ?? null,
    updated_at: raw.updated_at ?? null,
  };
  return { job, parsed };
}

function advanceNextRun(parsed: ParsedSchedule, tz: string, dueMs: number, nowMs: number): string | null {
  if (parsed.kind === "once") return null;
  const fromDue = next(dueMs, parsed, tz);
  if (fromDue !== null && fromDue.getTime() > nowMs) {
    return fromDue.toISOString();
  }
  const fromNow = next(nowMs, parsed, tz);
  return fromNow !== null ? fromNow.toISOString() : null;
}

function findLatestInGrace(
  parsed: ParsedSchedule,
  tz: string,
  dueMs: number,
  nowMs: number,
  graceMs: number,
): number | null {
  if (nowMs - dueMs <= graceMs) return dueMs;
  if (parsed.kind === "once") return null;
  if (parsed.kind === "interval") {
    const steps = Math.floor((nowMs - dueMs) / parsed.intervalMs);
    const latest = dueMs + steps * parsed.intervalMs;
    return nowMs - latest <= graceMs ? latest : null;
  }
  // Cron: probe from max(dueMs - 1, nowMs - graceMs - 1) so we inspect at most ~graceMs minutes.
  let cursor = Math.max(dueMs - 1, nowMs - graceMs - 1);
  let latest: number | null = null;
  for (let i = 0; i < 10_000; i++) {
    const candidate = next(cursor, parsed, tz);
    if (candidate === null) break;
    const ms = candidate.getTime();
    if (ms > nowMs) break;
    latest = ms;
    cursor = ms;
  }
  return latest !== null && nowMs - latest <= graceMs ? latest : null;
}

export class Scheduler {
  readonly #clock: SchedulerClock;
  readonly #ledger: LedgerAppendFn;
  readonly #dispatch: DispatchFn;
  readonly #pollMs: number | null;
  readonly #genId: (nowMs: number) => string;
  readonly #jobs = new Map<string, { job: CronJob; parsed: ParsedSchedule }>();
  readonly #activeRuns = new Map<string, string>();
  readonly #advancingJobs = new Set<string>();
  readonly #inFlight = new Set<Promise<void>>();
  #timer: unknown = null;
  #started = false;
  #stopped = false;

  constructor(opts: SchedulerOptions) {
    this.#clock = opts.clock ?? {
      now: () => Date.now(),
      setTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref();
        return t;
      },
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };
    this.#ledger = opts.ledger;
    this.#dispatch = opts.dispatch;
    this.#pollMs = opts.pollMs !== undefined && opts.pollMs > 0 ? opts.pollMs : null;
    this.#genId = opts.idGenerator ?? generateUuidV7;
    if (opts.jobs) {
      this.loadJobs(opts.jobs);
    }
  }

  /** Replace or seed in-memory job definitions (e.g. loaded from node.db projection on startup). */
  loadJobs(jobs: ReadonlyArray<CronJob>): void {
    this.#jobs.clear();
    for (const raw of jobs) {
      const entry = normalizeJob(raw);
      this.#jobs.set(entry.job.job_id, entry);
    }
  }

  getJob(jobId: string): CronJob | undefined {
    const entry = this.#jobs.get(jobId);
    return entry ? { ...entry.job, skills: [...entry.job.skills] } : undefined;
  }

  listJobs(): CronJob[] {
    return [...this.#jobs.values()].map((e) => ({ ...e.job, skills: [...e.job.skills] }));
  }

  isRunning(jobId: string): boolean {
    return this.#activeRuns.has(jobId);
  }

  /** Create or update a cron job and append a `cron_job` event to the ledger. */
  async upsertJob(input: CreateJobInput): Promise<CronJob> {
    const nowMs = this.#clock.now();
    const nowIso = new Date(nowMs).toISOString();
    const tz = input.tz ?? "UTC";
    const parsed = parseSchedule(input.spec, tz);
    const jobId = input.job_id ?? this.#genId(nowMs);
    const existing = this.#jobs.get(jobId);
    const enabled = input.enabled ?? true;
    const oneShot = parsed.kind === "once";

    let nextRunAt: string | null = null;
    if (input.next_run_at !== undefined) {
      nextRunAt = input.next_run_at;
    } else if (enabled) {
      const n = next(nowMs, parsed, tz);
      nextRunAt = n !== null ? n.toISOString() : null;
    }

    const job: CronJob = {
      job_id: jobId,
      agent_id: input.agent_id ?? null,
      spec: input.spec.trim(),
      tz,
      model: input.model ?? null,
      skills: [...(input.skills ?? [])],
      prompt: input.prompt ?? null,
      next_run_at: nextRunAt,
      grace_s: input.grace_s ?? DEFAULT_GRACE_S,
      catch_up: input.catch_up ?? true,
      enabled,
      overlap: input.overlap ?? DEFAULT_OVERLAP_POLICY,
      one_shot: oneShot,
      last_run_id: existing?.job.last_run_id ?? null,
      last_outcome: existing?.job.last_outcome ?? null,
      updated_at: nowIso,
    };

    const outcome: JobOutcome = existing ? "updated" : "created";
    await this.#appendJobEvent(job, outcome, { startedAt: nowIso });
    this.#jobs.set(jobId, { job, parsed });
    return { ...job, skills: [...job.skills] };
  }

  /** Disable a job and persist the `cron_job` state change to the ledger. */
  async disableJob(jobId: string): Promise<CronJob> {
    const entry = this.#jobs.get(jobId);
    if (!entry) throw new Error(`unknown cron job: ${jobId}`);
    const nowIso = new Date(this.#clock.now()).toISOString();
    const updated: CronJob = {
      ...entry.job,
      enabled: false,
      next_run_at: null,
      updated_at: nowIso,
    };
    await this.#appendJobEvent(updated, "disabled", { startedAt: nowIso });
    entry.job = updated;
    return { ...updated, skills: [...updated.skills] };
  }

  /** Enable a job, compute its next run after `now`, and persist `cron_job` to the ledger. */
  async enableJob(jobId: string): Promise<CronJob> {
    const entry = this.#jobs.get(jobId);
    if (!entry) throw new Error(`unknown cron job: ${jobId}`);
    const nowMs = this.#clock.now();
    const nowIso = new Date(nowMs).toISOString();
    const n = next(nowMs, entry.parsed, entry.job.tz);
    const updated: CronJob = {
      ...entry.job,
      enabled: true,
      next_run_at: n !== null ? n.toISOString() : null,
      updated_at: nowIso,
    };
    await this.#appendJobEvent(updated, "scheduled", { startedAt: nowIso });
    entry.job = updated;
    return { ...updated, skills: [...updated.skills] };
  }

  /**
   * Startup catch-up and missed-run evaluation, plus optional polling loop if `pollMs` was set.
   * For each enabled job whose `next_run_at <= now`:
   * - Inside grace window (default 10 min) and `catch_up`: runs once with `trigger: "catchup"`.
   * - Outside grace window (or `!catch_up`): records `cron_run` `outcome: "missed"` and advances `next_run_at`
   *   (or closes if one-shot). If a recurring job missed an older slot AND also has a recent slot inside grace,
   *   records `missed` once and runs the recent slot once as `catchup`.
   */
  async start(): Promise<CronRun[]> {
    if (this.#stopped) throw new Error("scheduler has been stopped");
    this.#started = true;
    const nowMs = this.#clock.now();
    const runs: CronRun[] = [];
    const dispatches: Promise<CronRun>[] = [];

    for (const entry of [...this.#jobs.values()]) {
      const { job, parsed } = entry;
      if (!job.enabled || job.next_run_at === null) continue;
      const dueMs = Date.parse(job.next_run_at);
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

      const graceMs = job.grace_s * 1000;
      const dueInsideGrace = nowMs - dueMs <= graceMs;

      if (dueInsideGrace && job.catch_up) {
        dispatches.push(this.#executeScheduledSlot(entry, dueMs, nowMs, "catchup"));
        continue;
      }

      // `dueMs` itself is outside grace (or catch_up is disabled).
      const latestInGrace = job.catch_up ? findLatestInGrace(parsed, job.tz, dueMs, nowMs, graceMs) : null;

      if (latestInGrace !== null) {
        // Older slot missed, but a newer slot exists within grace: record missed for `dueMs`, then run latest once.
        const missedRun = await this.#recordMissed(entry, job.next_run_at, nowMs, false);
        runs.push(missedRun);
        dispatches.push(this.#executeScheduledSlot(entry, latestInGrace, nowMs, "catchup"));
      } else {
        // Everything up to now is outside grace (or catch_up is false): record missed and advance next_run_at.
        const missedRun = await this.#recordMissed(entry, job.next_run_at, nowMs, true);
        runs.push(missedRun);
      }
    }

    const finished = await Promise.all(dispatches);
    runs.push(...finished);

    if (this.#pollMs !== null && !this.#stopped) {
      this.#scheduleNextPoll();
    }
    return runs;
  }

  /** Evaluate all enabled jobs against the injected clock and dispatch any due jobs. */
  async tick(): Promise<CronRun[]> {
    if (this.#stopped) return [];
    const nowMs = this.#clock.now();
    const dispatches: Promise<CronRun>[] = [];

    for (const entry of [...this.#jobs.values()]) {
      const { job } = entry;
      if (!job.enabled || job.next_run_at === null) continue;
      if (this.#advancingJobs.has(job.job_id)) continue;
      const dueMs = Date.parse(job.next_run_at);
      if (!Number.isFinite(dueMs) || dueMs > nowMs) continue;

      dispatches.push(this.#executeScheduledSlot(entry, dueMs, nowMs, "schedule"));
    }

    return Promise.all(dispatches);
  }

  /** Trigger a job manually with `trigger: "manual"` without altering its future `next_run_at`. */
  async trigger(jobId: string): Promise<CronRun> {
    const entry = this.#jobs.get(jobId);
    if (!entry) throw new Error(`unknown cron job: ${jobId}`);
    const nowMs = this.#clock.now();
    return this.#executeManual(entry, nowMs);
  }

  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== null && this.#clock.clearTimeout) {
      this.#clock.clearTimeout(this.#timer);
      this.#timer = null;
    }
    await Promise.allSettled([...this.#inFlight]);
  }

  #scheduleNextPoll(): void {
    if (this.#stopped || this.#pollMs === null || !this.#clock.setTimeout) return;
    this.#timer = this.#clock.setTimeout(() => {
      this.#timer = null;
      if (this.#stopped) return;
      const p = this.tick()
        .catch(() => {})
        .finally(() => {
          this.#inFlight.delete(p);
          if (!this.#stopped && this.#started) {
            this.#scheduleNextPoll();
          }
        }) as Promise<void>;
      this.#inFlight.add(p);
    }, this.#pollMs);
  }

  async #recordMissed(
    entry: { job: CronJob; parsed: ParsedSchedule },
    missedSlotIso: string,
    nowMs: number,
    advanceJob: boolean,
  ): Promise<CronRun> {
    const job = entry.job;
    const nowIso = new Date(nowMs).toISOString();
    const runId = this.#genId(nowMs);

    if (advanceJob) {
      const nextRunAt = job.one_shot ? null : advanceNextRun(entry.parsed, job.tz, Date.parse(missedSlotIso), nowMs);
      const nextEnabled = job.one_shot ? false : job.enabled;
      const jobOutcome: JobOutcome = job.one_shot ? "closed" : "scheduled";
      const updatedJob: CronJob = {
        ...job,
        next_run_at: nextRunAt,
        enabled: nextEnabled,
        last_run_id: runId,
        last_outcome: "missed",
        updated_at: nowIso,
      };
      await this.#appendJobEvent(updatedJob, jobOutcome, {
        runId,
        startedAt: nowIso,
        finishedAt: nowIso,
        trigger: "schedule",
      });
      entry.job = updatedJob;
    }

    const run: CronRun = {
      run_id: runId,
      job_id: job.job_id,
      spec: job.spec,
      next_run_at: missedSlotIso,
      outcome: "missed",
      started_at: nowIso,
      finished_at: nowIso,
      agent_id: job.agent_id,
      session_id: null,
      model: job.model,
      trigger: "schedule",
      output_ref: null,
      error: null,
    };
    await this.#appendRunEvent(run);
    return run;
  }

  async #executeScheduledSlot(
    entry: { job: CronJob; parsed: ParsedSchedule },
    dueMs: number,
    nowMs: number,
    trigger: "schedule" | "catchup",
  ): Promise<CronRun> {
    const job = entry.job;
    const scheduledIso = new Date(dueMs).toISOString();
    const nowIso = new Date(nowMs).toISOString();
    const runId = this.#genId(nowMs);
    const shouldSkip = job.overlap === "skip" && this.#activeRuns.has(job.job_id);

    this.#advancingJobs.add(job.job_id);
    if (!shouldSkip) {
      this.#activeRuns.set(job.job_id, runId);
    }

    let dispatchedJobSnapshot: CronJob;
    try {
      // Compute next_run_at and commit cron_job BEFORE dispatch (at-most-once).
      const nextRunAt = job.one_shot ? null : advanceNextRun(entry.parsed, job.tz, dueMs, nowMs);
      const nextEnabled = job.one_shot ? false : job.enabled;
      const jobOutcome: JobOutcome = job.one_shot ? "closed" : "scheduled";

      dispatchedJobSnapshot = {
        ...job,
        next_run_at: nextRunAt,
        enabled: nextEnabled,
        last_run_id: runId,
        last_outcome: shouldSkip ? "skipped" : "queued",
        updated_at: nowIso,
      };

      const queuedOrSkippedRun: CronRun = {
        run_id: runId,
        job_id: job.job_id,
        spec: job.spec,
        next_run_at: scheduledIso,
        outcome: shouldSkip ? "skipped" : "queued",
        started_at: nowIso,
        finished_at: shouldSkip ? nowIso : null,
        agent_id: job.agent_id,
        session_id: null,
        model: job.model,
        trigger,
        output_ref: null,
        error: null,
      };

      await this.#ledger([
        this.#buildJobEvent(dispatchedJobSnapshot, jobOutcome, {
          runId,
          startedAt: nowIso,
          finishedAt: shouldSkip ? nowIso : undefined,
          trigger,
        }),
        this.#buildRunEvent(queuedOrSkippedRun),
      ]);
      entry.job = dispatchedJobSnapshot;

      if (shouldSkip) {
        return queuedOrSkippedRun;
      }
    } catch (err) {
      if (!shouldSkip) {
        this.#activeRuns.delete(job.job_id);
      }
      throw err;
    } finally {
      this.#advancingJobs.delete(job.job_id);
    }

    return this.#runDispatch(entry, dispatchedJobSnapshot, scheduledIso, runId, nowMs, trigger);
  }

  async #executeManual(entry: { job: CronJob; parsed: ParsedSchedule }, nowMs: number): Promise<CronRun> {
    const job = entry.job;
    const nowIso = new Date(nowMs).toISOString();
    const runId = this.#genId(nowMs);
    const slotRef = job.next_run_at ?? nowIso;

    if (job.overlap === "skip" && this.#activeRuns.has(job.job_id)) {
      const skippedRun: CronRun = {
        run_id: runId,
        job_id: job.job_id,
        spec: job.spec,
        next_run_at: slotRef,
        outcome: "skipped",
        started_at: nowIso,
        finished_at: nowIso,
        agent_id: job.agent_id,
        session_id: null,
        model: job.model,
        trigger: "manual",
        output_ref: null,
        error: null,
      };
      await this.#appendRunEvent(skippedRun);
      return skippedRun;
    }

    this.#activeRuns.set(job.job_id, runId);
    const queuedRun: CronRun = {
      run_id: runId,
      job_id: job.job_id,
      spec: job.spec,
      next_run_at: slotRef,
      outcome: "queued",
      started_at: nowIso,
      finished_at: null,
      agent_id: job.agent_id,
      session_id: null,
      model: job.model,
      trigger: "manual",
      output_ref: null,
      error: null,
    };
    try {
      await this.#appendRunEvent(queuedRun);
    } catch (err) {
      this.#activeRuns.delete(job.job_id);
      throw err;
    }
    return this.#runDispatch(entry, { ...job }, slotRef, runId, nowMs, "manual");
  }

  async #runDispatch(
    entry: { job: CronJob; parsed: ParsedSchedule },
    jobSnapshot: CronJob,
    slotIso: string,
    runId: string,
    startMs: number,
    trigger: RunTrigger,
  ): Promise<CronRun> {
    const startedIso = new Date(startMs).toISOString();
    const runObj: CronRun = {
      run_id: runId,
      job_id: jobSnapshot.job_id,
      spec: jobSnapshot.spec,
      next_run_at: slotIso,
      outcome: "running",
      started_at: startedIso,
      finished_at: null,
      agent_id: jobSnapshot.agent_id,
      session_id: null,
      model: jobSnapshot.model,
      trigger,
      output_ref: null,
      error: null,
    };

    const work = (async (): Promise<CronRun> => {
      try {
        await this.#appendRunEvent(runObj);
        const res = await this.#dispatch(
          { ...jobSnapshot, skills: [...jobSnapshot.skills] },
          { ...runObj },
        );
        const finishedIso = new Date(this.#clock.now()).toISOString();
        const ok = res === undefined ? true : res.ok;
        const finalOutcome: RunOutcome = ok ? "ok" : "error";
        const finalRun: CronRun = {
          ...runObj,
          outcome: finalOutcome,
          finished_at: finishedIso,
          session_id: res?.sessionId ?? null,
          model: res?.model ?? jobSnapshot.model,
          output_ref: res?.outputRef ?? null,
          error: res?.error ?? (ok ? null : "dispatch returned ok=false"),
        };
        entry.job = { ...entry.job, last_run_id: runId, last_outcome: finalOutcome, updated_at: finishedIso };
        await this.#appendRunEvent(finalRun);
        return finalRun;
      } catch (err) {
        const finishedIso = new Date(this.#clock.now()).toISOString();
        const finalRun: CronRun = {
          ...runObj,
          outcome: "error",
          finished_at: finishedIso,
          error: err instanceof Error ? err.message : String(err),
        };
        entry.job = { ...entry.job, last_run_id: runId, last_outcome: "error", updated_at: finishedIso };
        await this.#appendRunEvent(finalRun).catch(() => {});
        return finalRun;
      } finally {
        if (this.#activeRuns.get(jobSnapshot.job_id) === runId) {
          this.#activeRuns.delete(jobSnapshot.job_id);
        }
      }
    })();

    const tracked = work.then(
      () => undefined,
      () => undefined,
    );
    this.#inFlight.add(tracked);
    tracked.finally(() => this.#inFlight.delete(tracked));
    return work;
  }

  #buildJobEvent(
    job: CronJob,
    outcome: JobOutcome,
    extra: { runId?: string; startedAt?: string; finishedAt?: string; trigger?: RunTrigger } = {},
  ): LedgerAppendEventInput {
    return {
      kind: "cron_job",
      agent_id: job.agent_id,
      sensitivity: "internal",
      payload: {
        job_id: job.job_id,
        spec: job.spec,
        next_run_at: job.next_run_at ?? "",
        outcome,
        tz: job.tz,
        grace_s: job.grace_s,
        catch_up: job.catch_up,
        enabled: job.enabled,
        overlap: job.overlap,
        one_shot: job.one_shot,
        skills: job.skills,
        ...(job.prompt !== null ? { prompt: job.prompt } : {}),
        ...(job.model !== null ? { model: job.model } : {}),
        ...(job.agent_id !== null ? { agent_id: job.agent_id } : {}),
        ...(extra.runId !== undefined ? { run_id: extra.runId } : {}),
        ...(extra.startedAt !== undefined ? { started_at: extra.startedAt } : {}),
        ...(extra.finishedAt !== undefined ? { finished_at: extra.finishedAt } : {}),
        ...(extra.trigger !== undefined ? { trigger: extra.trigger } : {}),
      },
    };
  }

  #buildRunEvent(run: CronRun): LedgerAppendEventInput {
    return {
      kind: "cron_run",
      agent_id: run.agent_id,
      session_id: run.session_id,
      blob_ref: run.output_ref,
      sensitivity: "internal",
      payload: {
        job_id: run.job_id,
        spec: run.spec,
        next_run_at: run.next_run_at,
        outcome: run.outcome,
        run_id: run.run_id,
        started_at: run.started_at,
        ...(run.finished_at !== null ? { finished_at: run.finished_at } : {}),
        ...(run.agent_id !== null ? { agent_id: run.agent_id } : {}),
        ...(run.session_id !== null ? { session_id: run.session_id } : {}),
        ...(run.model !== null ? { model: run.model } : {}),
        trigger: run.trigger,
        ...(run.output_ref !== null ? { output_ref: run.output_ref } : {}),
        ...(run.error !== null ? { error: run.error } : {}),
      },
    };
  }

  async #appendJobEvent(
    job: CronJob,
    outcome: JobOutcome,
    extra: { runId?: string; startedAt?: string; finishedAt?: string; trigger?: RunTrigger } = {},
  ): Promise<void> {
    await this.#ledger([this.#buildJobEvent(job, outcome, extra)]);
  }

  async #appendRunEvent(run: CronRun): Promise<void> {
    await this.#ledger([this.#buildRunEvent(run)]);
  }
}
