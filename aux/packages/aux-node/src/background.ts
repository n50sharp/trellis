// C17 (Kheira v1.1.0): the background agent's job queue and launch, one per machine.
// Specification references:
// - docs/78-v110-design.md 6.2 (the background agent, the queue, failures), 6.3 (the gate: background_gate.ts),
//   6.7 (no hidden session: listed, sessions from bg_job_run), 6.9 C17; CHANGELOG R187 (Cheng 9 Dec: "The background
//   tasks should be given to subagent so that the main agent still can respond"), R189 (no token or money limit for
//   the helpers: no day budget here; the CPU cap, one job at a time, stop at once stay).
// Sources:
// - Kheira agent-runtime delegate.ts delegate_start / delegate_end ledger pair -> one bg_job_run per try.
// - Kheira AgentManager.startAgent + core proc.launch caps {cpu_pct} (supervisor launch_linux.go prepareCgroupCaps).
// - VAOS wiki health rule (a job kind with no run for more than 26 h is an issue) -> staleKinds().
// - Hermes agent/idle_schedule.py interval_due (first sight seeds the clock, so an install never reports at once).
// C18 (C17 review findings): readyCount() applies the same 7-day review expiry as #pick(); a job left 'running' by an
// aux-node that died is recovered at start (a failed try: back to waiting with attempt+1 after the retry wait, gave_up
// after the third); [background] settle_s and cpu_pct come from aux.toml when set; agents/background.toml is written at
// node start (the agents list shows the row before the first launch); a stopped or failed try's changes are handed to
// the next try (earlier_changes: "already saved, do not repeat"); outcome_signal jobs are derived from turn_outcome rows
// whose session has a later owner message (the late owner_signal, design 6.1).
// v1.1.1 D3 (research/v1.1-memory-skills/05-v1.1.1-design.md D3): `sleep` is a scheduled kind too. It is queued only for
// agents that spoke (projection.ts DAILY_AGENT_KINDS), so its heartbeat starts at the first sleep job ever queued
// (bgFirstQueued), not at first sight: a machine nobody chats on has nothing to consolidate and is not reported.
// v1.1.2 M11 (research/v1.1-memory-skills/06-v1.1.2-design.md decision 3): `workflow` is a scheduled kind (queued every day,
// machine-wide, so its heartbeat is the normal one). bg.next hands a workflow job its input: job.input.runs = the step
// fingerprints whose second ok run came since the workflow job before it (memory projection.ts workflowCandidates), because
// the background agent never opens node.db; the job (agent-runtime background/jobs/workflow.ts) reads the runs by turn id.
// v1.1.2 M12 (06-v1.1.2-design.md decision 5): `share` is a scheduled kind (daily, machine-wide, handed out last). bg.next
// hands it job.input = projection.ts shareInput (lessons not yet shared at their revision + the private terms of node-scope
// facts). The background agent has no fleet link, so when its share job reports done this file writes: the same privacy
// check (memory propose.ts shareCheck) runs again right before each write; a pass -> proposeFleetMemory (memory_proposed
// with item_id, from_node = this machine, revision, then memory.propose through the minion's fleet.send, propose.ts
// fleetProposer); a fail -> memory_share_checked (the lesson stays node scope at that revision). No fleet link: nothing
// leaves, the lessons wait. A stop (the gate closed) ends it at once.
//
// The jobs live in node.db `bg_jobs` (memory/src/projection.ts applyBg), derived from the ledger. This file hands out
// one job at a time to the background agent over the bus (bg.next long-poll, only while the gate is open; bg.done),
// sends bg.stop the moment the gate closes, records every try as bg_job_run, launches the agent on demand with a CPU
// cap and stops it after 15 min with nothing to do. Nothing here ever reaches a chat: a failed job is a warn log line
// and a bg_job_run record (retried after 1 h, then 6 h; the third failure is gave_up).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CoreError, atomicWriteJsonSync, generateUuidV7, redactForFleet } from "@trellis/aux-sdk";
import type { LedgerAppendEventInput } from "@trellis/aux-sdk";

import { redactSensitiveText } from "../../aux-sdk/src/redact.ts";
import { parseTomlSubset, resolveAuxConfigDir } from "./config.ts";
import type { NodeDb } from "../../memory/src/db.ts";
import { BG_MAX_FAILURES, WORKFLOW_JOB, bgCounts, bgFirstQueued, bgJob, bgLastDone, bgReadyJobs, shareInput, workflowCandidates, type BgJobRow, type ShareInput, type WorkflowCandidate } from "../../memory/src/projection.ts";
import { SHARE_CHECKED_KIND, SHARE_JOB, fleetProposer, proposeFleetMemory, shareCheck } from "../../memory/src/propose.ts";
import { ensureBackgroundProfile } from "./agent_profiles.ts";
import { BACKGROUND_AGENT, BackgroundGate, defaultClaimFile, osCpuSampler, type GateClock, type GateLog } from "./background_gate.ts";

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
/** The background agent's runtime (card C18). Until it exists nothing is launched and handovers stay in the agents. */
export const BACKGROUND_ENTRYPOINT = path.resolve(THIS_DIR, "../../agent-runtime/src/background/main.ts");

export const DEFAULT_CPU_PCT = 50;
export const IDLE_EXIT_MS = 15 * 60_000;
export const STALE_MS = 26 * 3_600_000;
/** A review older than this is dropped as skipped (newer turns of the session cover it). */
export const REVIEW_MAX_AGE_MS = 7 * 24 * 3_600_000;
/** A stop the background agent does not confirm within this time is recorded here, and the slot is freed. */
export const STOP_CONFIRM_MS = 10_000;
/** Kinds the scheduler starts; each must have run within STALE_MS (the heartbeat). */
export const SCHEDULED_KINDS: readonly string[] = Object.freeze(["curator", "handover", "health_sweep", "failure_notes", "sleep", "workflow", SHARE_JOB]);
/** v1.1.1 D3: scheduled kinds made only on a day someone spoke; their heartbeat starts at the first job ever queued. */
export const BUSY_DAY_KINDS: ReadonlySet<string> = new Set(["sleep"]);

/** aux.toml [background] settle_s and cpu_pct, when set (the constants stay the defaults). */
export function loadBackgroundConfig(configDir: string | undefined): { settle_s?: number; cpu_pct?: number } {
  if (!configDir) return {};
  let parsed: Record<string, unknown>;
  try {
    parsed = parseTomlSubset(fs.readFileSync(path.join(configDir, "aux.toml"), "utf8"));
  } catch {
    return {};
  }
  const b = parsed.background && typeof parsed.background === "object" && !Array.isArray(parsed.background) ? (parsed.background as Record<string, unknown>) : {};
  const out: { settle_s?: number; cpu_pct?: number } = {};
  if (typeof b.settle_s === "number" && Number.isFinite(b.settle_s) && b.settle_s >= 0) out.settle_s = b.settle_s;
  if (typeof b.cpu_pct === "number" && Number.isFinite(b.cpu_pct) && b.cpu_pct > 0 && b.cpu_pct <= 100) out.cpu_pct = b.cpu_pct;
  return out;
}

/**
 * A review older than 7 days is never handed out (newer turns of the session cover it); v1.1.2 M10: nor is a lesson of a task
 * older than 7 days (a node.db rebuild queues one for every old turn; agent-runtime jobs/lessons.ts LESSON_MAX_AGE_MS).
 */
function expiredReview(job: Pick<BgJobRow, "kind" | "created_at">, now: number): boolean {
  return (job.kind === "review" || job.kind === "lesson") && now - Date.parse(job.created_at) > REVIEW_MAX_AGE_MS;
}

export function backgroundLabel(machine: string): string {
  return `Background work · ${machine}`;
}

/** What the queue needs of the agent manager (AgentManager satisfies it). */
export interface BackgroundAgentsPort {
  startAgent(agent: string, opts?: { caps?: { cpu_pct?: number }; entrypoint?: string }): Promise<{ launch_id: string }>;
  getRunningEntry(agent: string): { peer: { notify(method: string, params?: unknown): void; isClosed: boolean }; pid?: number } | null;
  signalAgent(agent: string, signal: "stop"): Promise<{ ok: boolean }>;
  /** The caps core applied to the agent's running launch (proc.list), or null. */
  launchCaps?(agent: string): Promise<{ enforced: boolean; note?: string; cpu_pct?: number } | null>;
}

export interface BackgroundServiceOptions {
  gate: BackgroundGate;
  /** node.db (MemoryService.db). */
  db: () => NodeDb | null;
  /** Brings bg_jobs up to the ledger (MemoryService.sync). */
  sync?: () => Promise<unknown>;
  append: (events: LedgerAppendEventInput[]) => Promise<unknown>;
  agents?: BackgroundAgentsPort | null;
  configDir?: string;
  stateDir?: string;
  machine?: () => string;
  /** The background runtime (default BACKGROUND_ENTRYPOINT); nothing is launched while it does not exist. */
  entrypoint?: string;
  cpuPct?: number;
  idleExitMs?: number;
  launchEveryMs?: number;
  clock?: GateClock;
  log?: GateLog;
}

export interface BgHandedJob {
  job_id: string;
  kind: string;
  for_agent?: string;
  ref: string;
  attempt: number;
  /** C18: what earlier tries of this job already wrote ("already saved, do not repeat"). */
  earlier_changes?: string[];
  /** v1.1.2 M11/M12: what the job reads that only node.db knows (workflow: the candidate runs; share: lessons + private terms). */
  input?: { runs: WorkflowCandidate[] } | ShareInput;
}

export interface BackgroundStatus {
  label: string;
  state: "working" | "sleeping" | "idle";
  waiting: number;
  caps_enforced?: boolean;
  caps_note?: string;
  issues: string[];
  /** The plain line on the agents list row. */
  line: string;
}

interface Current {
  job: BgJobRow;
  attempt: number;
  startedAt: number;
  lease: { release(): void; signal: AbortSignal; stoppedFor: string | undefined };
  stopTimer: unknown;
}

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

function obj(params: unknown): Record<string, unknown> {
  return params && typeof params === "object" && !Array.isArray(params) ? (params as Record<string, unknown>) : {};
}

function bad(message: string): CoreError {
  return new CoreError({ code: "E_BAD_REQUEST", message });
}

/** The masked error kept with a failed try (aux-sdk redact, 300 characters). */
export function maskError(e: unknown): string {
  const text = e instanceof Error ? e.message : typeof e === "string" ? e : JSON.stringify(e ?? "");
  return redactSensitiveText(text).replace(/\s+/g, " ").trim().slice(0, 300);
}

export class BackgroundService {
  readonly gate: BackgroundGate;
  readonly #o: BackgroundServiceOptions;
  readonly #clock: GateClock;
  readonly #log: GateLog;
  #current: Current | null = null;
  #lastWorkAt: number;
  #launchTimer: unknown = null;
  #launching: Promise<void> | null = null;
  #caps: { enforced: boolean; note?: string } | null = null;
  #launchError: string | null = null;
  #closed = false;
  #recovered = false;
  /** C18: changes of the stopped / failed tries per job (handed to the next try; lost only when aux-node restarts). */
  readonly #earlier = new Map<string, string[]>();
  readonly #unsubStop: () => void;

  constructor(opts: BackgroundServiceOptions) {
    this.gate = opts.gate;
    this.#o = opts;
    this.#clock = opts.clock ?? realClock();
    this.#log = opts.log ?? (() => {});
    this.#lastWorkAt = this.#clock.now();
    this.#unsubStop = this.gate.onStop((reason, holder) => this.#onGateStop(reason, holder));
    // C18: the row is listed before the first launch (agents/background.toml, overlord and minion alike)
    if (opts.configDir) {
      try {
        ensureBackgroundProfile(opts.configDir, { machine: this.machine });
      } catch (err) {
        this.#log("warn", "background profile not written", { error: maskError(err) });
      }
    }
  }

  get machine(): string {
    return this.#o.machine?.() ?? os.hostname();
  }

  get entrypoint(): string {
    return this.#o.entrypoint ?? BACKGROUND_ENTRYPOINT;
  }

  /** Whether the background runtime (C18) is installed on this machine. */
  runtimeInstalled(): boolean {
    return fs.existsSync(this.entrypoint);
  }

  // --- the queue ---

  async #synced(): Promise<NodeDb | null> {
    await this.#o.sync?.().catch(() => undefined);
    return this.#o.db();
  }

  /**
   * C18: a job left 'running' by an aux-node that died is a failed try (attempt + 1: back to waiting after the retry
   * wait, gave_up after the third). Once per process, before the first hand-out; never the job this process runs.
   */
  async recoverOrphans(): Promise<number> {
    if (this.#recovered) return 0;
    const db = await this.#synced();
    if (!db) return 0;
    this.#recovered = true;
    const rows = db.stmt("SELECT * FROM bg_jobs WHERE state = 'running'").all() as unknown as BgJobRow[];
    let n = 0;
    for (const row of rows) {
      if (this.#current?.job.job_id === row.job_id) continue;
      const attempt = row.attempts + 1;
      await this.#record(row, attempt >= BG_MAX_FAILURES ? "gave_up" : "failed", attempt, { error: "the process running it stopped before it finished" });
      this.#log("warn", "background job", { job_id: row.job_id, kind: row.kind, attempt, status: "recovered" });
      n++;
    }
    return n;
  }

  /**
   * C18: one outcome_signal job per turn whose session has a later owner message (the late owner_signal, outcome.ts
   * ownerSignalUpdate in the background agent). Only turns of the last 7 days, never the background agent's own.
   */
  async deriveOutcomeSignals(): Promise<number> {
    const db = this.#o.db();
    if (!db) return 0;
    const since = new Date(this.#clock.now() - REVIEW_MAX_AGE_MS).toISOString();
    const rows = db
      .stmt(
        "SELECT o.turn_id, o.agent_id FROM outcomes o WHERE o.owner_signal = 'none' AND o.ts > ? AND o.agent_id IS NOT NULL AND o.agent_id <> ? " +
          "AND NOT EXISTS (SELECT 1 FROM bg_jobs j WHERE j.job_id = 'outcome_signal:' || o.turn_id) " +
          "AND EXISTS (SELECT 1 FROM ledger_events e WHERE e.seq > o.seq AND e.kind = 'user_msg' AND e.session_id = o.session_id) " +
          "ORDER BY o.seq LIMIT 50",
      )
      .all(since, BACKGROUND_AGENT) as Array<{ turn_id: string; agent_id: string }>;
    if (rows.length === 0) return 0;
    await this.#o.append(
      rows.map(
        (r) =>
          ({
            kind: "bg_job",
            agent_id: BACKGROUND_AGENT,
            sensitivity: "internal",
            payload: { job_id: `outcome_signal:${r.turn_id}`, kind: "outcome_signal", for_agent: r.agent_id, ref: r.turn_id, dedupe_key: `outcome_signal:${r.turn_id}` },
          }) as LedgerAppendEventInput,
      ),
    );
    await this.#o.sync?.().catch(() => undefined);
    return rows.length;
  }

  /** The next job that may run now, after dropping reviews older than 7 days as skipped. */
  async #pick(): Promise<BgJobRow | null> {
    await this.recoverOrphans();
    const db = await this.#synced();
    if (!db) return null;
    const now = this.#clock.now();
    for (const job of bgReadyJobs(db, new Date(now).toISOString(), 20)) {
      if (expiredReview(job, now)) {
        await this.#record(job, "skipped", job.attempts + 1, { error: "older than 7 days" });
        continue;
      }
      return job;
    }
    return null;
  }

  /** Ready jobs now (for the launcher and the row); an expired review does not count, so it never launches the agent. */
  readyCount(): number {
    const db = this.#o.db();
    const now = this.#clock.now();
    return db ? bgReadyJobs(db, new Date(now).toISOString(), 100).filter((j) => !expiredReview(j, now)).length : 0;
  }

  async #record(job: Pick<BgJobRow, "job_id" | "kind" | "for_agent">, status: string, attempt: number, extra: Record<string, unknown> = {}): Promise<void> {
    const payload: Record<string, unknown> = {
      job_id: job.job_id,
      kind: job.kind,
      ...(job.for_agent ? { for_agent: job.for_agent } : {}),
      status,
      attempt,
      ...extra,
    };
    await this.#o.append([{ kind: "bg_job_run", agent_id: BACKGROUND_AGENT, session_id: `bg-${new Date(this.#clock.now()).toISOString().slice(0, 10)}`, sensitivity: "internal", payload } as LedgerAppendEventInput]);
    await this.#o.sync?.().catch(() => undefined);
  }

  /**
   * bus bg.next {wait_ms?}: one job, handed out only while the gate is open and this machine's slot is free; waits up to
   * wait_ms (default 25 s, at most 60 s) and answers {job: null} when nothing came.
   */
  async next(params: unknown, signal?: AbortSignal): Promise<{ job: BgHandedJob | null }> {
    const p = obj(params);
    const waitMs = typeof p.wait_ms === "number" && p.wait_ms >= 0 ? Math.min(p.wait_ms, 60_000) : 25_000;
    if (this.#current) throw new CoreError({ code: "E_CONFLICT", message: `job ${this.#current.job.job_id} is still running: send bg.done first` });
    const until = this.#clock.now() + waitMs;
    for (;;) {
      if (this.#closed || signal?.aborted) return { job: null };
      const left = until - this.#clock.now();
      const job = await this.#pick();
      if (job && (await this.gate.waitOpen(Math.max(0, left), signal))) {
        const lease = this.gate.acquire(`job:${job.job_id}`);
        if (lease) {
          const fresh = bgJob(this.#o.db()!, job.job_id);
          if (!fresh || fresh.state !== "waiting") {
            lease.release();
            continue;
          }
          const attempt = fresh.attempts + 1;
          this.#current = { job: fresh, attempt, startedAt: this.#clock.now(), lease, stopTimer: null };
          this.#lastWorkAt = this.#clock.now();
          await this.#record(fresh, "started", attempt);
          if (lease.signal.aborted) {
            // the machine got busy while the start was recorded: hand nothing out
            await this.#finishStopped(lease.stoppedFor ?? "busy");
            return { job: null };
          }
          const earlier = this.#earlier.get(fresh.job_id);
          return {
            job: {
              job_id: fresh.job_id,
              kind: fresh.kind,
              ...(fresh.for_agent ? { for_agent: fresh.for_agent } : {}),
              ref: fresh.ref,
              attempt,
              ...(earlier?.length ? { earlier_changes: [...earlier] } : {}),
              ...(fresh.kind === WORKFLOW_JOB ? { input: { runs: workflowCandidates(this.#o.db()!, fresh.job_id) } } : {}),
              ...(fresh.kind === SHARE_JOB ? { input: shareInput(this.#o.db()!) } : {}),
            },
          };
        }
      }
      if (this.#clock.now() >= until) return { job: null };
      await new Promise<void>((r) => this.#clock.setTimeout(r, Math.min(1000, Math.max(1, until - this.#clock.now()))));
    }
  }

  /**
   * bus bg.done {job_id, status: done|failed|stopped|skipped, ms?, model_calls?, cost_usd?, changes?, error?}: records the try
   * and frees the slot. A failure is a warn log line only; the third failure of a job is recorded as gave_up.
   */
  async done(params: unknown): Promise<{ ok: true; status: string }> {
    const p = obj(params);
    const cur = this.#current;
    if (!cur || p.job_id !== cur.job.job_id) throw bad("bg.done: not the job that was handed out");
    const status = p.status;
    if (status !== "done" && status !== "failed" && status !== "stopped" && status !== "skipped") throw bad("bg.done: status must be done, failed, stopped or skipped");
    const changes = Array.isArray(p.changes) ? p.changes.filter((c): c is string => typeof c === "string").map((c) => c.slice(0, 200)).slice(0, 50) : [];
    if (status === "stopped" || status === "failed") {
      // C18: what this try already wrote goes to the next try ("already saved, do not repeat")
      if (changes.length) this.#earlier.set(cur.job.job_id, [...(this.#earlier.get(cur.job.job_id) ?? []), ...changes].slice(-50));
    } else this.#earlier.delete(cur.job.job_id);
    if (status === "stopped") {
      await this.#finishStopped(cur.lease.stoppedFor ?? (typeof p.error === "string" && p.error ? p.error : "stopped by the background agent"), changes);
      return { ok: true, status };
    }
    // v1.1.2 M12: the fleet write of a finished share job, while this job still holds the machine's slot
    if (status === "done" && cur.job.kind === SHARE_JOB) changes.push(...(await this.#shareLessons(cur.lease.signal)));
    let final: string = status;
    const extra: Record<string, unknown> = {
      ms: typeof p.ms === "number" && p.ms >= 0 ? Math.round(p.ms) : this.#clock.now() - cur.startedAt,
      ...(typeof p.model_calls === "number" && p.model_calls >= 0 ? { model_calls: Math.round(p.model_calls) } : {}),
      ...(typeof p.cost_usd === "number" && p.cost_usd >= 0 ? { cost_usd: p.cost_usd } : {}),
      ...(Array.isArray(p.changes) || changes.length ? { changes: changes.slice(0, 50) } : {}),
    };
    if (status === "failed") {
      const error = maskError(p.error ?? "failed");
      extra.error = error;
      if (cur.attempt >= BG_MAX_FAILURES) {
        final = "gave_up";
        this.#earlier.delete(cur.job.job_id);
      }
      this.#log("warn", "background job", { job_id: cur.job.job_id, kind: cur.job.kind, attempt: cur.attempt, status: final, error });
    }
    this.#clear();
    await this.#record(cur.job, final, cur.attempt, extra);
    return { ok: true, status: final };
  }

  /**
   * v1.1.2 M12: shares the lessons the share job may give (shareInput), each checked again right before its write. Returns
   * plain lines for "Changes made in the background". Never throws: a lesson that cannot be sent is offered again tomorrow.
   */
  async #shareLessons(signal: AbortSignal): Promise<string[]> {
    const db = await this.#synced().catch(() => null);
    if (!db) return [];
    const input = shareInput(db);
    if (input.lessons.length === 0) return [];
    const send = fleetProposer();
    const machine = (this.#o.machine?.() || os.hostname()).slice(0, 120);
    let shared = 0;
    let kept = 0;
    let waiting = 0;
    for (const l of input.lessons) {
      if (signal.aborted || this.#closed) break;
      const agent = l.agent_id ?? BACKGROUND_AGENT;
      const v = shareCheck({ kind: "lesson", text: l.text, sensitivity: l.sensitivity }, { privateTerms: input.private });
      if (!v.ok) {
        await this.#o.append([{ kind: SHARE_CHECKED_KIND, agent_id: agent, sensitivity: "internal", payload: { item_id: l.item_id, revision: l.revision, verdict: "node", reason: v.reason } } as LedgerAppendEventInput]);
        kept++;
        continue;
      }
      if (!send) {
        waiting++;
        continue;
      }
      try {
        await proposeFleetMemory(
          { send, append: this.#o.append, redact: (t) => redactForFleet(t) },
          { item_id: l.item_id, text: l.text, agent_id: agent, sensitivity: l.sensitivity === "public" ? "public" : "internal", source_event_ids: [], from_node: machine, revision: l.revision },
        );
        shared++;
      } catch (e) {
        waiting++;
        this.#log("warn", "share: a lesson could not be sent", { item_id: l.item_id, error: maskError(e) });
        // memory_proposed may be on the ledger already: offered again tomorrow (projection drops its fleet_share row)
        await this.#o
          .append([{ kind: SHARE_CHECKED_KIND, agent_id: agent, sensitivity: "internal", payload: { item_id: l.item_id, revision: l.revision, verdict: "retry", scope_before: l.scope } } as LedgerAppendEventInput])
          .catch(() => undefined);
      }
    }
    await this.#o.sync?.().catch(() => undefined);
    const lines: string[] = [];
    if (shared) lines.push(`${shared === 1 ? "1 lesson" : `${shared} lessons`} shared with the other machines (from ${machine})`.slice(0, 200));
    if (kept) lines.push(`${kept === 1 ? "1 lesson stays" : `${kept} lessons stay`} on this machine: the privacy check kept ${kept === 1 ? "it" : "them"} here`);
    if (waiting) lines.push(`${waiting === 1 ? "1 lesson waits" : `${waiting} lessons wait`}: no link to the other machines right now`);
    return lines;
  }

  #clear(): void {
    const cur = this.#current;
    if (!cur) return;
    if (cur.stopTimer !== null) this.#clock.clearTimeout(cur.stopTimer);
    this.#current = null;
    this.#lastWorkAt = this.#clock.now();
    cur.lease.release();
  }

  async #finishStopped(reason: string, changes: string[] = []): Promise<void> {
    const cur = this.#current;
    if (!cur) return;
    this.#clear();
    // stopped is not failed: the attempt number is unchanged and the job waits for the next idle window
    await this.#record(cur.job, "stopped", cur.attempt, { ms: this.#clock.now() - cur.startedAt, error: reason.slice(0, 300), ...(changes.length ? { changes } : {}) });
  }

  /** The gate closed while a job held the slot: bg.stop to the background agent at once; recorded here if it does not answer. */
  #onGateStop(reason: string, holder: string): void {
    const cur = this.#current;
    if (!cur || holder !== `job:${cur.job.job_id}`) return;
    try {
      this.#o.agents?.getRunningEntry(BACKGROUND_AGENT)?.peer.notify("bg.stop", { job_id: cur.job.job_id, reason });
    } catch {
      /* the agent is gone: the timer below records the stop */
    }
    if (cur.stopTimer === null) {
      cur.stopTimer = this.#clock.setTimeout(() => {
        if (this.#current === cur) void this.#finishStopped(reason).catch(() => undefined);
      }, STOP_CONFIRM_MS);
    }
  }

  // --- launch on demand ---

  /** One launcher look: start the agent when work waits and the gate is open; stop it after 15 min with nothing to do. */
  async tick(): Promise<void> {
    if (this.#closed || !this.#o.agents) return;
    const alive = this.#o.agents.getRunningEntry(BACKGROUND_AGENT);
    if (this.#current && (!alive || alive.peer.isClosed)) {
      // the background agent exited (crash, stop, node stop) holding a job: the try is stopped, the job waits
      await this.#finishStopped("the background agent exited").catch(() => undefined);
    }
    if (!alive && !this.runtimeInstalled()) return; // no runtime (before C18): nothing to launch, no ledger reads
    await this.recoverOrphans().catch(() => 0);
    await this.#o.sync?.().catch(() => undefined);
    await this.deriveOutcomeSignals().catch(() => 0);
    const running = this.#o.agents.getRunningEntry(BACKGROUND_AGENT);
    const now = this.#clock.now();
    const ready = this.readyCount();
    if (running && !running.peer.isClosed) {
      if (ready > 0 || this.#current) this.#lastWorkAt = now;
      else if (now - this.#lastWorkAt >= (this.#o.idleExitMs ?? IDLE_EXIT_MS)) {
        this.#lastWorkAt = now;
        await this.#o.agents.signalAgent(BACKGROUND_AGENT, "stop").catch(() => undefined);
        this.#log("info", "background agent stopped: nothing to do for 15 min");
      }
      return;
    }
    if (ready === 0 || !this.gate.isOpen() || this.gate.held || !this.runtimeInstalled()) return;
    await this.launch();
  }

  /** Starts the background agent through AgentManager.startAgent with core proc.launch caps {cpu_pct}. */
  launch(): Promise<void> {
    this.#launching ??= (async () => {
      const agents = this.#o.agents!;
      try {
        if (this.#o.configDir) ensureBackgroundProfile(this.#o.configDir, { machine: this.machine });
        const cpuPct = this.#o.cpuPct ?? loadBackgroundConfig(this.#o.configDir).cpu_pct ?? DEFAULT_CPU_PCT;
        await agents.startAgent(BACKGROUND_AGENT, { caps: { cpu_pct: cpuPct }, entrypoint: this.entrypoint });
        this.#launchError = null;
        this.#lastWorkAt = this.#clock.now();
        const caps = (await agents.launchCaps?.(BACKGROUND_AGENT).catch(() => null)) ?? null;
        if (caps) {
          this.#caps = { enforced: caps.enforced, ...(caps.note ? { note: caps.note } : {}) };
          if (!caps.enforced) this.#log("warn", "background agent CPU cap not enforced", { note: caps.note ?? "" });
        }
      } catch (err) {
        const msg = maskError(err);
        if (msg !== this.#launchError) this.#log("warn", "background agent did not start", { error: msg });
        this.#launchError = msg;
      }
    })().finally(() => {
      this.#launching = null;
    });
    return this.#launching;
  }

  /** Looks every launchEveryMs (default 5 s) whether to launch or stop the agent; also starts the gate's CPU sampler. */
  start(): void {
    if (this.#launchTimer !== null || this.#closed) return;
    const loop = (): void => {
      this.#launchTimer = this.#clock.setTimeout(() => {
        void this.tick()
          .catch(() => undefined)
          .finally(() => {
            if (!this.#closed) loop();
          });
      }, this.#o.launchEveryMs ?? 5_000);
    };
    loop();
  }

  /** Stops the launcher (the services stop); the queue still answers bg.next / bg.done. */
  stop(): void {
    if (this.#launchTimer !== null) this.#clock.clearTimeout(this.#launchTimer);
    this.#launchTimer = null;
  }

  close(): void {
    this.#closed = true;
    this.stop();
    this.#unsubStop();
  }

  /** The running background agent's pid (for the gate's CPU sampler). */
  agentPid(): number | undefined {
    return this.#o.agents?.getRunningEntry(BACKGROUND_AGENT)?.pid;
  }

  // --- heartbeat and the row ---

  #seedFile(): string | null {
    return this.#o.stateDir ? path.join(this.#o.stateDir, "background-heartbeat.json") : null;
  }

  /**
   * VAOS wiki health rule: a scheduled kind with no finished run for more than 26 h is reported ("curator has not run
   * since <date>"). A kind never seen is seeded with now (Hermes interval_due), so a fresh install reports nothing.
   */
  staleKinds(): string[] {
    const db = this.#o.db();
    if (!db) return [];
    const now = this.#clock.now();
    const done = bgLastDone(db);
    const file = this.#seedFile();
    let seeds: Record<string, string> = {};
    if (file) {
      try {
        seeds = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, string>;
      } catch {
        seeds = {};
      }
    }
    let seeded = false;
    const out: string[] = [];
    for (const kind of SCHEDULED_KINDS) {
      if (BUSY_DAY_KINDS.has(kind)) {
        const since = done.get(kind) ?? bgFirstQueued(db, kind);
        if (since && now - Date.parse(since) > STALE_MS) out.push(`${kind} has not run since ${since.slice(0, 16).replace("T", " ")}`);
        continue;
      }
      const last = done.get(kind) ?? seeds[kind];
      if (!last) {
        seeds[kind] = new Date(now).toISOString();
        seeded = true;
        continue;
      }
      if (now - Date.parse(last) > (STALE_MS)) out.push(`${kind} has not run since ${last.slice(0, 16).replace("T", " ")}`);
    }
    if (seeded && file) {
      try {
        atomicWriteJsonSync(file, seeds);
      } catch {
        /* best effort: seeded again next time */
      }
    }
    return out;
  }

  status(): BackgroundStatus {
    const db = this.#o.db();
    const waiting = db ? bgCounts(db).waiting : 0;
    const running = this.#o.agents?.getRunningEntry(BACKGROUND_AGENT);
    const state: BackgroundStatus["state"] = this.#current ? "working" : running && !running.peer.isClosed ? "idle" : "sleeping";
    const issues = [...(this.runtimeInstalled() ? this.staleKinds() : [])];
    if (this.#caps && !this.#caps.enforced) issues.push(`CPU cap not enforced${this.#caps.note ? `: ${this.#caps.note}` : ""}`);
    if (this.#launchError) issues.push(`did not start: ${this.#launchError}`);
    const line = [`${state} · ${waiting} waiting`, ...issues].join(" · ");
    return {
      label: backgroundLabel(this.machine),
      state,
      waiting,
      ...(this.#caps ? { caps_enforced: this.#caps.enforced, ...(this.#caps.note ? { caps_note: this.#caps.note } : {}) } : {}),
      issues,
      line,
    };
  }

  /** Bus methods for the background agent only (BUS_EXTENSION_METHODS in agents.ts). */
  busHandlers(): Record<string, (agent: string, params: unknown) => Promise<unknown>> {
    const only = (agent: string): void => {
      if (agent !== BACKGROUND_AGENT) throw new CoreError({ code: "E_FORBIDDEN", message: "bg.* is for the background agent only" });
    };
    return {
      "bg.next": async (agent, params) => (only(agent), this.next(params)),
      "bg.done": async (agent, params) => (only(agent), this.done(params)),
    };
  }

  /** Writes a bg_job record (only for an owner_change asked for in chat, design 6.5). */
  async enqueueOwnerChange(p: { for_agent?: string; ref: string }): Promise<string> {
    const jobId = `owner:${generateUuidV7()}`;
    await this.#o.append([
      {
        kind: "bg_job",
        agent_id: BACKGROUND_AGENT,
        sensitivity: "internal",
        payload: { job_id: jobId, kind: "owner_change", ...(p.for_agent ? { for_agent: p.for_agent } : {}), ref: p.ref, dedupe_key: jobId },
      } as LedgerAppendEventInput,
    ]);
    return jobId;
  }
}

// --- the node's one background hub (shared by api.ts's agent manager / cron and wire_services.ts's services) ---

export interface BackgroundHub {
  gate: BackgroundGate;
  service: BackgroundService | null;
}

let hub: BackgroundHub | null = null;

/** This aux-node process's gate (and queue, once attached). Made on first use; nothing runs until start(). */
export function nodeBackground(): BackgroundHub {
  if (!hub) {
    // C18: aux.toml [background] settle_s (default 60 s, DEFAULT_SETTLE_MS)
    const settle = loadBackgroundConfig(resolveAuxConfigDir()).settle_s;
    hub = {
      gate: new BackgroundGate({
        claimFile: defaultClaimFile(),
        ...(settle !== undefined ? { settleMs: Math.round(settle * 1000) } : {}),
        log: (level, msg, fields) => process.stderr.write(JSON.stringify({ level, msg, ...(fields ?? {}) }) + "\n"),
      }),
      service: null,
    };
  }
  return hub;
}

/** Tests: forget the hub. */
export function resetNodeBackground(): void {
  hub?.service?.close();
  hub?.gate.close();
  hub = null;
}

/**
 * Attaches the queue to this node's hub (CronService does it: it has the agent manager, node.db and core). Idempotent
 * per process; the last attach wins (tests make several).
 */
export function attachBackground(o: Omit<BackgroundServiceOptions, "gate">): BackgroundService {
  const h = nodeBackground();
  h.service?.close();
  h.service = new BackgroundService({ ...o, gate: h.gate });
  return h.service;
}

/** Starts the launcher and the CPU sampler of this node's hub (wire_services.ts, after the services are up). */
export function startBackground(bgPid: () => number | undefined): void {
  const h = nodeBackground();
  h.service?.start();
  h.gate.setSampler(osCpuSampler(bgPid));
  h.gate.startSampling();
}
