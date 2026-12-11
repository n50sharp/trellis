// Cron scheduler wiring, aux.v1 cron.* handlers, dispatch over the agent bus, and blob run output.
// Specification references:
// - docs/spec/01-prd.md E06-S02 (cron jobs, at-most-once, grace/catch-up, run history/output), E06-S05, E08-S05
// - docs/spec/03-architecture.md A7 (Scheduler)
// - docs/spec/05-design.md sections 3.2 (cron_job, cron_run, model_change), 3.4 (node.db cron_jobs), 5.1 (errors)
// - specs/005-m1-agent-works-unattended/plan.md Design Decision 5 (cron lives in aux, grace 10m default)
// - schema/v1/aux-api.json (cron.* methods, bus turn.run)
// - docs/78-v110-design.md 6.2, 6.3 (C17): every bus event also reaches the machine gate (background_gate.ts), and the
//   service attaches the background job queue (background.ts) with this node's agent manager, node.db and core

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { CoreError, generateUuidV7 } from "@trellis/aux-sdk";
import type { CoreClient, LedgerAppendEventInput, LedgerAppendReceipt } from "@trellis/aux-sdk";

import {
  DEFAULT_GRACE_S,
  DEFAULT_OVERLAP_POLICY,
  parseSchedule,
  ScheduleError,
  Scheduler,
  type CronJob,
  type CronRun,
  type DispatchFn,
  type DispatchResult,
  type LedgerAppendFn,
  type OverlapPolicy,
  type SchedulerClock,
} from "../../scheduler/src/index.ts";
import type { AgentManager, BusEventPayload } from "./agents.ts";
import { loadAgentProfile, validateAgentName } from "./config.ts";
import type { MemLog, MemoryService } from "./memory.ts";
import { attachBackground, nodeBackground } from "./background.ts";
import { BG_DAILY_JOB_ID } from "../../memory/src/projection.ts";

export const HANDOVER_DAY_JOB_ID = "system:handover:day";
export const HANDOVER_WEEK_JOB_ID = "system:handover:week";
/** C17: the daily run whose cron_run record makes the curator, health_sweep and failure_notes background jobs. */
export const BACKGROUND_DAILY_JOB_ID = BG_DAILY_JOB_ID;
export const SYSTEM_JOB_IDS: ReadonlySet<string> = new Set([HANDOVER_DAY_JOB_ID, HANDOVER_WEEK_JOB_ID, BACKGROUND_DAILY_JOB_ID]);

const SHA256_REF_RE = /^sha256:[0-9a-f]{64}$/;
const MAX_TIMER_MS = 2_147_483_647;
const DEFAULT_RUNS_LIMIT = 50;
const MAX_RUNS_LIMIT = 1000;
const AGENT_START_TIMEOUT_MS = 30_000;
const AGENT_START_POLL_MS = 25;

export interface CronJobView extends CronJob {
  name: string;
}

export interface CronServiceOptions {
  core: CoreClient;
  memory: MemoryService;
  agents: AgentManager;
  configDir: string;
  stateDir: string;
  clock?: SchedulerClock;
  dispatch?: DispatchFn;
  log?: MemLog;
}

interface CoreInvoker {
  invoke<R>(method: string, params: Record<string, unknown>, callOpts: Record<string, unknown>): Promise<R>;
}

interface TurnCollector {
  messages: string[];
  deltas: string[];
  errorMessage?: string;
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

function asObj(params: unknown, method: string): Record<string, unknown> {
  if (params === undefined || params === null) return {};
  if (typeof params !== "object" || Array.isArray(params)) {
    throw bad(`${method}: params must be a JSON object`);
  }
  return params as Record<string, unknown>;
}

function reqStr(p: Record<string, unknown>, key: string, method: string): string {
  const v = p[key];
  if (typeof v !== "string" || v.trim().length === 0) {
    throw bad(`${method}: ${key} must be a non-empty string`);
  }
  return v.trim();
}

function reqJobId(p: Record<string, unknown>, method: string): string {
  const raw = p.job_id !== undefined ? p.job_id : p.name;
  if (typeof raw !== "string" || raw.trim().length === 0) {
    throw bad(`${method}: job_id must be a non-empty string`);
  }
  return raw.trim();
}

function optStr(p: Record<string, unknown>, key: string, method: string): string | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") {
    throw bad(`${method}: ${key} must be a string`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function optNullableStr(p: Record<string, unknown>, key: string, method: string): string | null | undefined {
  if (!(key in p) || p[key] === undefined) return undefined;
  const v = p[key];
  if (v === null) return null;
  if (typeof v !== "string") {
    throw bad(`${method}: ${key} must be a string or null`);
  }
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optBool(p: Record<string, unknown>, key: string, method: string): boolean | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "boolean") {
    throw bad(`${method}: ${key} must be a boolean`);
  }
  return v;
}

function optNonNegInt(p: Record<string, unknown>, key: string, method: string): number | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 0) {
    throw bad(`${method}: ${key} must be a non-negative integer`);
  }
  return v;
}

function optLimit(p: Record<string, unknown>, key: string, method: string): number {
  const v = p[key];
  if (v === undefined || v === null) return DEFAULT_RUNS_LIMIT;
  if (typeof v !== "number" || !Number.isInteger(v) || v < 1 || v > MAX_RUNS_LIMIT) {
    throw bad(`${method}: ${key} must be an integer in 1..${MAX_RUNS_LIMIT}`);
  }
  return v;
}

function optOverlap(p: Record<string, unknown>, key: string, method: string): OverlapPolicy | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (v !== "skip" && v !== "allow") {
    throw bad(`${method}: ${key} must be "skip" or "allow"`);
  }
  return v;
}

function optStrArray(p: Record<string, unknown>, key: string, method: string): string[] | undefined {
  const v = p[key];
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.trim().length === 0)) {
    throw bad(`${method}: ${key} must be an array of non-empty strings`);
  }
  return v.map((x) => x.trim());
}

function toJobView(job: CronJob): CronJobView {
  return { ...job, name: job.job_id, skills: [...job.skills] };
}

function extractTextContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block && typeof block === "object" && !Array.isArray(block)) {
      const b = block as Record<string, unknown>;
      if (b.type === "text" && typeof b.text === "string" && b.text.length > 0) {
        parts.push(b.text);
      }
    }
  }
  return parts.join("");
}

function normalizeSha256Ref(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim().toLowerCase();
  if (SHA256_REF_RE.test(s)) return s;
  if (/^[0-9a-f]{64}$/.test(s)) return `sha256:${s}`;
  return null;
}

export class CronService {
  readonly scheduler: Scheduler;
  readonly #core: CoreClient;
  readonly #memory: MemoryService;
  readonly #agents: AgentManager;
  readonly #configDir: string;
  readonly #blobsDir: string;
  readonly #clock: SchedulerClock;
  readonly #log: MemLog;
  readonly #turnCollectors = new Map<string, TurnCollector>();
  readonly #externalDispatch?: DispatchFn;
  #handoverDispatch?: (job: Readonly<CronJob>, run: Readonly<CronRun>) => Promise<DispatchResult>;
  #wakeupTimer: unknown = null;
  #stopped = false;
  #started = false;
  #tickInFlight: Promise<void> = Promise.resolve();

  constructor(opts: CronServiceOptions) {
    this.#core = opts.core;
    this.#memory = opts.memory;
    this.#agents = opts.agents;
    this.#configDir = opts.configDir;
    this.#blobsDir = path.join(opts.stateDir, "blobs");
    this.#log = opts.log ?? (() => {});
    this.#externalDispatch = opts.dispatch;

    this.#clock = opts.clock ?? {
      now: () => Date.now(),
      setTimeout: (fn, ms) => {
        const t = setTimeout(fn, ms);
        t.unref();
        return t;
      },
      clearTimeout: (h) => clearTimeout(h as NodeJS.Timeout),
    };

    const initialJobs = this.#memory.schedulerProjection
      .listJobs()
      .filter((j) => j.last_outcome !== "deleted");

    const ledgerAppend: LedgerAppendFn = async (events) => {
      // core/internal/ledger/ledger.go forbids both blob_ref and payload on the same event;
      // projection.ts reads output_ref from payload.output_ref when blob_ref is omitted.
      const wireEvents = events.map((ev) => {
        if (ev.blob_ref != null && ev.payload !== undefined && ev.payload !== null) {
          const { blob_ref: _drop, ...rest } = ev;
          return rest;
        }
        return ev;
      });
      const receipts = await this.#core.ledgerAppend(wireEvents);
      await this.#memory.syncScheduler().catch(() => {});
      return receipts;
    };

    this.scheduler = new Scheduler({
      clock: this.#clock,
      ledger: ledgerAppend,
      jobs: initialJobs,
      dispatch: (job, run) => this.#dispatchJob(job, run),
    });

    // C17: the background job queue of this node (one per process; the last CronService made wins)
    attachBackground({
      db: () => {
        try {
          const d = this.#memory.db;
          return d && !d.closed ? d : null;
        } catch {
          return null;
        }
      },
      sync: () => this.#memory.sync(),
      append: (events) => this.#core.ledgerAppend(events as LedgerAppendEventInput[]),
      agents: this.#agents,
      configDir: this.#configDir,
      stateDir: opts.stateDir,
      log: (level, msg, fields) => this.#log(level, msg, fields),
    });
  }

  /** Register a handler for built-in system handover jobs (`system:handover:*`). */
  setHandoverDispatch(
    fn: (job: Readonly<CronJob>, run: Readonly<CronRun>) => Promise<DispatchResult>,
  ): void {
    this.#handoverDispatch = fn;
  }

  /** Forward agent bus events here so active cron turns collect assistant output. */
  handleBusEvent(ev: BusEventPayload): void {
    nodeBackground().gate.onBusEvent(ev); // C17: a turn_start stops background work at once
    if (!ev.turn_id) return;
    const collector = this.#turnCollectors.get(ev.turn_id);
    if (!collector) return;

    if (ev.type === "message_end") {
      const txt = extractTextContent(ev.data?.content);
      if (txt.length > 0) collector.messages.push(txt);
    } else if (ev.type === "message_update") {
      if (typeof ev.data?.delta === "string" && ev.data.delta.length > 0) {
        collector.deltas.push(ev.data.delta);
      }
    } else if (ev.type === "error") {
      const msg = typeof ev.data?.message === "string" && ev.data.message.length > 0 ? ev.data.message : "turn failed";
      collector.errorMessage = msg;
    }
  }

  /** Run startup catch-up / missed evaluation and arm the next-due wakeup timer. */
  async start(): Promise<CronRun[]> {
    if (this.#stopped) return [];
    this.#started = true;
    const runs = await this.scheduler.start();
    await this.#memory.syncScheduler().catch(() => {});
    this.#armWakeup();
    return runs;
  }

  async stop(): Promise<void> {
    if (this.#stopped) return;
    this.#stopped = true;
    this.#clearWakeup();
    await this.scheduler.stop();
    await this.#tickInFlight.catch(() => {});
  }

  /** Trigger a scheduler tick manually (useful in tests or after clock changes) and re-arm wakeup. */
  async tick(): Promise<CronRun[]> {
    try {
      return await this.scheduler.tick();
    } finally {
      this.#armWakeup();
    }
  }

  /** Arm a single timer for the earliest enabled job's `next_run_at`. */
  armWakeup(): void {
    this.#armWakeup();
  }

  #clearWakeup(): void {
    if (this.#wakeupTimer !== null && this.#clock.clearTimeout) {
      this.#clock.clearTimeout(this.#wakeupTimer);
      this.#wakeupTimer = null;
    }
  }

  #armWakeup(): void {
    this.#clearWakeup();
    if (this.#stopped || !this.#started || !this.#clock.setTimeout) return;

    const nowMs = this.#clock.now();
    let earliestMs: number | null = null;
    for (const job of this.scheduler.listJobs()) {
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
      const p = this.tick()
        .then(() => undefined)
        .catch((err: unknown) => {
          this.#log("warn", "cron scheduler tick failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
      this.#tickInFlight = this.#tickInFlight.then(() => p, () => p);
      return p;
    }, delayMs);
  }

  async #appendRawLedger(events: ReadonlyArray<LedgerAppendEventInput>): Promise<LedgerAppendReceipt[]> {
    const receipts = await this.#core.ledgerAppend(events);
    await this.#memory.syncScheduler().catch(() => {});
    return receipts;
  }

  /**
   * Store run output as a content-addressed blob via core `blob.put`, falling back to
   * `<stateDir>/blobs/<hex>` only when the core returns `E_NOT_FOUND` (unimplemented slice).
   */
  async putOutputBlob(text: string): Promise<string> {
    const buf = Buffer.from(text, "utf8");
    const hex = createHash("sha256").update(buf).digest("hex");
    const fallbackRef = `sha256:${hex}`;

    try {
      const res = await (this.#core as unknown as CoreInvoker).invoke<Record<string, unknown>>(
        "blob.put",
        {
          data: text,
          encoding: "utf8",
          content_type: "text/plain; charset=utf-8",
        },
        {},
      );
      const ref = normalizeSha256Ref(res?.blob_ref ?? res?.sha256 ?? res?.hash);
      if (ref) return ref;
    } catch (err: unknown) {
      if (!(err instanceof CoreError) || err.code !== "E_NOT_FOUND") {
        throw err;
      }
    }

    fs.mkdirSync(this.#blobsDir, { recursive: true, mode: 0o700 });
    const blobPath = path.join(this.#blobsDir, hex);
    if (!fs.existsSync(blobPath)) {
      fs.writeFileSync(blobPath, buf, { mode: 0o600 });
    }
    return fallbackRef;
  }

  /** Fetch run output blob by `sha256:<hex>` via core `blob.get`, falling back to `<stateDir>/blobs/<hex>`. */
  async getOutputBlob(ref: string): Promise<string | null> {
    const norm = normalizeSha256Ref(ref);
    if (!norm) {
      throw bad(`invalid blob_ref ${JSON.stringify(ref)}`);
    }

    try {
      const res = await (this.#core as unknown as CoreInvoker).invoke<unknown>(
        "blob.get",
        { ref: norm },
        {},
      );
      if (typeof res === "string") return res;
      if (res && typeof res === "object") {
        const obj = res as Record<string, unknown>;
        if (typeof obj.data === "string") {
          return obj.encoding === "base64" ? Buffer.from(obj.data, "base64").toString("utf8") : obj.data;
        }
        if (typeof obj.content === "string") return obj.content;
      }
    } catch (err: unknown) {
      if (!(err instanceof CoreError) || err.code !== "E_NOT_FOUND") {
        throw err;
      }
    }

    const hex = norm.slice("sha256:".length);
    const blobPath = path.join(this.#blobsDir, hex);
    try {
      return fs.readFileSync(blobPath, "utf8");
    } catch (err: unknown) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        return null;
      }
      throw err;
    }
  }

  async #ensureAgentRunning(agent: string): Promise<ReturnType<AgentManager["getRunningEntry"]>> {
    let timedOut = false;
    let timeoutHandle: unknown = null;
    let resolveTimeout!: () => void;
    const timeoutPromise = new Promise<never>((_, reject) => {
      resolveTimeout = () => {
        timedOut = true;
        reject(new Error("agent start timed out"));
      };
    });
    timeoutPromise.catch(() => {});

    const setTimer = this.#clock.setTimeout
      ? (fn: () => void, ms: number) => this.#clock.setTimeout!(fn, ms)
      : (fn: () => void, ms: number) => {
          const t = setTimeout(fn, ms);
          t.unref();
          return t;
        };
    const clearTimer = this.#clock.clearTimeout
      ? (h: unknown) => this.#clock.clearTimeout!(h)
      : (h: unknown) => clearTimeout(h as NodeJS.Timeout);

    timeoutHandle = setTimer(resolveTimeout, AGENT_START_TIMEOUT_MS);

    try {
      const startP = this.#agents.startAgent(agent);
      startP.catch(() => {});
      await Promise.race([startP, timeoutPromise]);

      while (!timedOut && !this.#stopped) {
        const entry = this.#agents.getRunningEntry(agent);
        if (entry) {
          return entry;
        }
        await Promise.race([
          new Promise<void>((resolve) => {
            const t = setTimeout(resolve, AGENT_START_POLL_MS);
            t.unref();
          }),
          timeoutPromise,
        ]);
      }
      return null;
    } catch {
      return null;
    } finally {
      if (timeoutHandle !== null) {
        clearTimer(timeoutHandle);
      }
    }
  }

  async #dispatchJob(job: Readonly<CronJob>, run: Readonly<CronRun>): Promise<DispatchResult | void> {
    if (this.#externalDispatch) {
      return this.#externalDispatch(job, run);
    }
    if (SYSTEM_JOB_IDS.has(job.job_id)) {
      // C17: the daily background run does nothing itself; its cron_run record makes the jobs (memory projection.ts applyBg)
      if (job.job_id === BACKGROUND_DAILY_JOB_ID) return { ok: true };
      if (this.#handoverDispatch) {
        return this.#handoverDispatch(job, run);
      }
      return { ok: true };
    }

    const agent = job.agent_id;
    if (!agent) {
      return { ok: false, error: "agent_not_running" };
    }

    try {
      await this.#agents.checkStopStatus(agent);
    } catch {
      return { ok: false, error: "agent_not_running" };
    }

    let running = this.#agents.getRunningEntry(agent);
    if (running?.state === "paused") {
      return { ok: false, error: "agent_not_running" };
    }

    if (!running || running.state !== "running") {
      running = await this.#ensureAgentRunning(agent);
      if (!running) {
        return { ok: false, error: "agent_start_failed" };
      }
      if (running.state === "paused") {
        return { ok: false, error: "agent_not_running" };
      }
    }

    const sessionId = generateUuidV7();
    const turnId = run.run_id;

    if (job.model) {
      const profile = loadAgentProfile(this.#configDir, agent);
      const fromModel = profile?.model ?? "";
      await this.#appendRawLedger([
        {
          kind: "model_change",
          agent_id: agent,
          session_id: sessionId,
          turn_id: turnId,
          sensitivity: "internal",
          payload: {
            scope: "job",
            from: fromModel,
            to: job.model,
          },
        },
      ]);
    }

    const collector: TurnCollector = { messages: [], deltas: [] };
    this.#turnCollectors.set(turnId, collector);

    try {
      const turnParams: Record<string, unknown> = {
        session_id: sessionId,
        turn_id: turnId,
        text: job.prompt ?? "",
        trigger: "cron",
      };
      if (job.model) {
        turnParams.model = job.model;
      }
      if (job.skills.length > 0) {
        turnParams.skills = [...job.skills];
      }

      const res = await running.peer.call<Record<string, unknown>>("turn.run", turnParams, { timeoutMs: 0 });
      const rawOutput =
        collector.messages.length > 0
          ? collector.messages.join("\n")
          : collector.deltas.length > 0
            ? collector.deltas.join("")
            : typeof res?.output === "string"
              ? res.output
              : typeof res?.text === "string"
                ? res.text
                : "";

      const outputRef = await this.putOutputBlob(rawOutput);
      const stopReason = typeof res?.stop_reason === "string" ? res.stop_reason : "end";
      if (stopReason === "error" || collector.errorMessage) {
        return {
          ok: false,
          sessionId,
          model: job.model,
          outputRef,
          error: collector.errorMessage ?? "turn ended with error",
        };
      }

      return {
        ok: true,
        sessionId,
        model: job.model,
        outputRef,
      };
    } catch (err: unknown) {
      return {
        ok: false,
        sessionId,
        model: job.model,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      this.#turnCollectors.delete(turnId);
    }
  }

  #getActiveJobOrThrow(jobId: string): CronJob {
    const job = this.#memory.schedulerProjection.getJob(jobId);
    if (!job || job.last_outcome === "deleted") {
      throw new CoreError({
        code: "E_NOT_FOUND",
        message: `cron job "${jobId}" not found`,
      });
    }
    return job;
  }

  // ---- aux.v1 handlers ----

  async create(rawParams: unknown): Promise<{ job: CronJobView }> {
    const m = "cron.create";
    const p = asObj(rawParams, m);
    const name = reqStr(p, "name", m);
    if (SYSTEM_JOB_IDS.has(name)) {
      throw new CoreError({ code: "E_CONFLICT", message: `cron job "${name}" is reserved`, existing_id: name });
    }
    const spec = reqStr(p, "spec", m);
    const tz = optStr(p, "tz", m) ?? "UTC";
    const agentId = reqStr(p, "agent_id", m);
    validateAgentName(agentId);
    const prompt = reqStr(p, "prompt", m);
    const model = optStr(p, "model", m) ?? null;
    const skills = optStrArray(p, "skills", m) ?? [];
    const graceS = optNonNegInt(p, "grace_s", m) ?? DEFAULT_GRACE_S;
    const overlap = optOverlap(p, "overlap", m) ?? DEFAULT_OVERLAP_POLICY;
    const catchUp = optBool(p, "catch_up", m) ?? true;
    const enabled = optBool(p, "enabled", m) ?? true;

    try {
      parseSchedule(spec, tz);
    } catch (err: unknown) {
      if (err instanceof ScheduleError) throw bad(err.message);
      throw err;
    }

    await this.#memory.syncScheduler();
    const existing = this.#memory.schedulerProjection.getJob(name);
    if (existing && existing.last_outcome !== "deleted") {
      throw new CoreError({
        code: "E_CONFLICT",
        message: `cron job "${name}" already exists`,
        existing_id: name,
      });
    }

    const job = await this.scheduler.upsertJob({
      job_id: name,
      agent_id: agentId,
      spec,
      tz,
      model,
      skills,
      prompt,
      grace_s: graceS,
      overlap,
      catch_up: catchUp,
      enabled,
    });
    this.#armWakeup();
    return { job: toJobView(job) };
  }

  async list(rawParams: unknown): Promise<{ jobs: CronJobView[] }> {
    const m = "cron.list";
    const p = asObj(rawParams, m);
    const agentId = optStr(p, "agent_id", m);
    if (agentId !== undefined) validateAgentName(agentId);
    const enabled = optBool(p, "enabled", m);

    await this.#memory.syncScheduler();
    const filter: { agent_id?: string; enabled?: boolean } = {};
    if (agentId !== undefined) filter.agent_id = agentId;
    if (enabled !== undefined) filter.enabled = enabled;
    const jobs = this.#memory.schedulerProjection
      .listJobs(filter)
      .filter((j) => j.last_outcome !== "deleted");
    return { jobs: jobs.map(toJobView) };
  }

  async get(rawParams: unknown): Promise<{ job: CronJobView }> {
    const m = "cron.get";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    await this.#memory.syncScheduler();
    return { job: toJobView(this.#getActiveJobOrThrow(jobId)) };
  }

  async update(rawParams: unknown): Promise<{ job: CronJobView }> {
    const m = "cron.update";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    if (SYSTEM_JOB_IDS.has(jobId)) {
      throw new CoreError({
        code: "E_FORBIDDEN",
        message: `built-in cron job "${jobId}" cannot be modified`,
      });
    }

    await this.#memory.syncScheduler();
    const existing = this.#getActiveJobOrThrow(jobId);

    const spec = optStr(p, "spec", m) ?? existing.spec;
    const tz = optStr(p, "tz", m) ?? existing.tz;
    const agentIdPatch = optStr(p, "agent_id", m);
    if (agentIdPatch !== undefined) validateAgentName(agentIdPatch);
    const agentId = agentIdPatch ?? existing.agent_id;
    const prompt = "prompt" in p ? reqStr(p, "prompt", m) : existing.prompt;
    const modelPatch = optNullableStr(p, "model", m);
    const model = modelPatch !== undefined ? modelPatch : existing.model;
    const skills = optStrArray(p, "skills", m) ?? existing.skills;
    const graceS = optNonNegInt(p, "grace_s", m) ?? existing.grace_s;
    const overlap = optOverlap(p, "overlap", m) ?? existing.overlap;
    const catchUp = optBool(p, "catch_up", m) ?? existing.catch_up;
    const enabled = optBool(p, "enabled", m) ?? existing.enabled;

    try {
      parseSchedule(spec, tz);
    } catch (err: unknown) {
      if (err instanceof ScheduleError) throw bad(err.message);
      throw err;
    }

    const scheduleChanged = spec !== existing.spec || tz !== existing.tz || enabled !== existing.enabled;
    const updated = await this.scheduler.upsertJob({
      job_id: jobId,
      agent_id: agentId,
      spec,
      tz,
      model,
      skills,
      prompt,
      grace_s: graceS,
      overlap,
      catch_up: catchUp,
      enabled,
      ...(scheduleChanged ? {} : { next_run_at: existing.next_run_at }),
    });
    this.#armWakeup();
    return { job: toJobView(updated) };
  }

  async delete(rawParams: unknown): Promise<{ ok: boolean; job_id: string }> {
    const m = "cron.delete";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    if (SYSTEM_JOB_IDS.has(jobId)) {
      throw new CoreError({
        code: "E_FORBIDDEN",
        message: `built-in cron job "${jobId}" cannot be deleted`,
      });
    }

    await this.#memory.syncScheduler();
    const existing = this.#getActiveJobOrThrow(jobId);

    if (this.scheduler.isRunning(jobId)) {
      throw new CoreError({
        code: "E_CONFLICT",
        message: `cron job "${jobId}" has an active run`,
        existing_id: jobId,
      });
    }

    await this.#appendRawLedger([
      {
        kind: "cron_job",
        agent_id: existing.agent_id,
        sensitivity: "internal",
        payload: {
          job_id: jobId,
          spec: existing.spec,
          next_run_at: "",
          outcome: "deleted",
          enabled: false,
        },
      },
    ]);

    this.scheduler.loadJobs(this.scheduler.listJobs().filter((j) => j.job_id !== jobId));
    this.#armWakeup();
    return { ok: true, job_id: jobId };
  }

  async pause(rawParams: unknown): Promise<{ job: CronJobView }> {
    const m = "cron.pause";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    await this.#memory.syncScheduler();
    this.#getActiveJobOrThrow(jobId);
    const updated = await this.scheduler.disableJob(jobId);
    this.#armWakeup();
    return { job: toJobView(updated) };
  }

  async resume(rawParams: unknown): Promise<{ job: CronJobView }> {
    const m = "cron.resume";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    await this.#memory.syncScheduler();
    this.#getActiveJobOrThrow(jobId);
    const updated = await this.scheduler.enableJob(jobId);
    this.#armWakeup();
    return { job: toJobView(updated) };
  }

  async runNow(rawParams: unknown): Promise<{ run: CronRun }> {
    const m = "cron.run_now";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    await this.#memory.syncScheduler();
    this.#getActiveJobOrThrow(jobId);
    const run = await this.scheduler.trigger(jobId);
    await this.#memory.syncScheduler();
    return { run };
  }

  async runs(rawParams: unknown): Promise<{ runs: CronRun[] }> {
    const m = "cron.runs";
    const p = asObj(rawParams, m);
    const jobId = reqJobId(p, m);
    const limit = optLimit(p, "limit", m);
    await this.#memory.syncScheduler();
    this.#getActiveJobOrThrow(jobId);
    return { runs: this.#memory.schedulerProjection.listRuns(jobId, limit) };
  }

  async runOutput(rawParams: unknown): Promise<{ run_id: string; output_ref: string | null; output: string | null }> {
    const m = "cron.run_output";
    const p = asObj(rawParams, m);
    const runId = reqStr(p, "run_id", m);
    await this.#memory.syncScheduler();
    const row = this.#memory.db
      .stmt("SELECT run_id, output_ref FROM cron_runs WHERE run_id = ?")
      .get(runId) as { run_id: string; output_ref: string | null } | undefined;
    if (!row) {
      throw new CoreError({
        code: "E_NOT_FOUND",
        message: `cron run "${runId}" not found`,
      });
    }
    const output = row.output_ref ? await this.getOutputBlob(row.output_ref) : null;
    return { run_id: row.run_id, output_ref: row.output_ref, output };
  }
}
