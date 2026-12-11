// A8 Fleet services, minion side: task runner intake (docs/spec/03-architecture.md A8 and flow 6.2 steps
// deliver → claim → start → progress → result; docs/spec/05-design.md section 4 rows task.assign, task.cancel,
// task.claim/progress/result/blocked; specs/009-missions/spec.md decision 1: minions carry only the task).
//
// - task.assign (verified by the core) for an unknown agent is refused with task.blocked reason unknown_agent; a
//   malformed one that still names task_id and run_id is refused with task.blocked reason invalid_task.
// - Redelivery is idempotent on (task_id, run_id). A new run_id for a held task_id is a reclaim (flow 6.2, E31-S02):
//   the stale run is stopped without reporting and the new run is claimed.
// - body is the task text or a task object (mission task); an object becomes JSON turn text unless a hook rewrites it.
// - A known task is claimed at once (task.claim with lease_expires), then queued in its lane (R205-A below); at most one
//   task runs per lane, the rest wait locally in arrival order.
// - The turn runs through the existing agents API (turn.run, trigger "fleet" so the body is fenced as untrusted);
//   the lease is renewed every lease/3 while it runs, also across a cut link (orphan mode).
// - end → task.result(result_ref); cancelled → task.blocked "cancelled"; any other stop_reason → task.blocked
//   with that reason. task.cancel stops a running turn or drops a queued task, reporting blocked "cancelled".
// - onTask(hook) lets a wrapper (T107 mission tasks) see every task before its turn and adjust the turn text.
// - R205-A (v1.1.2; research/v1.1-memory-skills/07-r205-one-agent-per-minion.md 2.1): every task of ONE mission runs in that mission's
//   session, mission:<mission_id> (TaskRunner.missionSessionId), so every run of the mission on this machine talks to the same agent
//   session; other tasks keep a fresh session each (sessionFor option overrides both). Tasks queue per lane: a mission task in the lane
//   of its agent and session (two missions run at once, two tasks of one mission one after the other), any other task in its agent's lane
//   (one at a time per agent, as before).

import crypto from "node:crypto";
import { LeaseKeeper } from "./lease.ts";
import { BLOCK_CANCELLED, BLOCK_INVALID_TASK, BLOCK_UNKNOWN_AGENT, createReporter, type Reporter } from "./report.ts";
import type { AgentsPort, FleetSender, ScheduleEvery, TaskAssign, TaskCancel, TurnOutcome } from "./types.ts";
import { generateUuidV7, missionSessionId } from "@trellis/aux-sdk";

/** What a hook may change about the turn; returning nothing keeps the task as delivered. */
export interface TaskHookResult {
  /** Replaces the turn text (default: the task body). */
  text?: string;
  /** R87: this turn's wall-time limit in seconds; passed to the agent as turn.run wall_s. */
  wall_s?: number;
  /** Block the task instead of running it (e.g. a wrapper finds its app missing). */
  block?: string;
}

export interface TaskContext {
  readonly agent: string;
  readonly session_id: string;
  readonly report: Reporter;
  /** Aborted when the task is cancelled. */
  readonly signal: AbortSignal;
}

export type TaskHook = (task: Readonly<TaskAssign>, ctx: TaskContext) => void | TaskHookResult | Promise<void | TaskHookResult>;

const globalHooks: TaskHook[] = [];

/**
 * Process-wide runner hook: every TaskRunner calls it (before its own hooks) with each task before the turn.
 * T107 wraps mission tasks (task.mission_id) here without editing this file. Returns an unregister function.
 */
export function onTask(hook: TaskHook): () => void {
  globalHooks.push(hook);
  return () => {
    const i = globalHooks.indexOf(hook);
    if (i >= 0) globalHooks.splice(i, 1);
  };
}

export interface TaskRunnerOptions {
  sender: FleetSender;
  agents: AgentsPort;
  /** Lease length; renewed every leaseMs/3. Default 90 s. */
  leaseMs?: number;
  /** Agent for a task that names none. Without it such a task is refused as unknown_agent. */
  defaultAgent?: string;
  /**
   * R205-A: the agent session a task runs in. Undefined (or no option): a mission task uses mission:<mission_id>, any other task a fresh
   * uuid. Steer and cancel follow the session chosen here.
   */
  sessionFor?: (task: Readonly<TaskAssign>) => string | undefined;
  /** Turns a final agent text into a result_ref (`sha256:` blob ref). Default: sha256 of the text. */
  storeResult?: (task: Readonly<TaskAssign>, text: string) => Promise<string>;
  now?: () => number;
  scheduleEvery?: ScheduleEvery;
  onError?: (err: unknown) => void;
}

export type TaskState = "queued" | "running" | "done" | "blocked";

interface Entry {
  task: TaskAssign;
  agent: string;
  session_id: string;
  /** R205-A: the queue this task waits in and runs from (one task at a time per lane). */
  lane: string;
  state: TaskState;
  abort: AbortController;
  cancelled: boolean;
}

export const DEFAULT_LEASE_MS = 90_000;

export function sha256Ref(text: string): string {
  return "sha256:" + crypto.createHash("sha256").update(text, "utf8").digest("hex");
}

function hasIds(p: unknown): p is { task_id: string; run_id: string } {
  if (typeof p !== "object" || p === null) return false;
  const o = p as Record<string, unknown>;
  return typeof o["task_id"] === "string" && o["task_id"] !== "" && typeof o["run_id"] === "string" && o["run_id"] !== "";
}

function isAssign(p: unknown): p is TaskAssign {
  if (!hasIds(p)) return false;
  const o = p as Record<string, unknown>;
  const body = o["body"];
  return (
    (typeof body === "string" || (typeof body === "object" && body !== null && !Array.isArray(body))) &&
    (o["agent"] === undefined || typeof o["agent"] === "string")
  );
}

/** Default turn text: a text body as is, a task object as JSON (a hook such as T107's may rewrite it). */
export function turnText(body: TaskAssign["body"]): string {
  return typeof body === "string" ? body : JSON.stringify(body);
}

/** R205-A: a task's mission, or undefined for a task that is not a mission's. */
function missionOf(task: Readonly<TaskAssign>): string | undefined {
  return typeof task.mission_id === "string" && task.mission_id !== "" ? task.mission_id : undefined;
}

export class TaskRunner {
  /** R205-A: the one agent session of a mission on this machine (the mission runner's MissionSession uses the same id). */
  static missionSessionId(mission_id: string): string {
    return missionSessionId(mission_id);
  }

  readonly report: Reporter;
  readonly lease: LeaseKeeper;
  readonly #sender: FleetSender;
  readonly #agents: AgentsPort;
  readonly #defaultAgent: string | undefined;
  readonly #sessionFor: ((task: Readonly<TaskAssign>) => string | undefined) | undefined;
  readonly #storeResult: (task: Readonly<TaskAssign>, text: string) => Promise<string>;
  readonly #onError: (err: unknown) => void;
  readonly #hooks: TaskHook[] = [];
  readonly #tasks = new Map<string, Entry>();
  /** Waiting task ids per lane (R205-A: an agent, or an agent's mission session). */
  readonly #queues = new Map<string, string[]>();
  /** Lanes with a task running. */
  readonly #busy = new Set<string>();
  readonly #idle = new Set<() => void>();
  #paused = false;

  constructor(opts: TaskRunnerOptions) {
    this.#sender = opts.sender;
    this.#agents = opts.agents;
    this.#defaultAgent = opts.defaultAgent;
    this.#sessionFor = opts.sessionFor;
    this.#storeResult = opts.storeResult ?? (async (_t, text) => sha256Ref(text));
    this.#onError = opts.onError ?? (() => {});
    this.report = createReporter({
      sender: opts.sender,
      runIdOf: (id) => this.#tasks.get(id)?.task.run_id,
    });
    this.lease = new LeaseKeeper({
      leaseMs: opts.leaseMs ?? DEFAULT_LEASE_MS,
      renew: (id, exp) => this.report.claim(id, exp),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.scheduleEvery ? { scheduleEvery: opts.scheduleEvery } : {}),
    });
  }

  /** Registers a hook run before every task's turn. Returns an unregister function. */
  onTask(hook: TaskHook): () => void {
    this.#hooks.push(hook);
    return () => {
      const i = this.#hooks.indexOf(hook);
      if (i >= 0) this.#hooks.splice(i, 1);
    };
  }

  state(task_id: string): TaskState | undefined {
    return this.#tasks.get(task_id)?.state;
  }

  /** Link state from the core; forwarded to the lease keeper (orphan mode while offline). */
  setOnline(online: boolean): void {
    this.lease.setOnline(online);
  }

  /** Delivery entry point for a verified fleet message. Unknown kinds are ignored. */
  async handle(kind: string, payload: unknown): Promise<void> {
    if (kind === "task.assign") await this.assign(payload);
    else if (kind === "task.cancel") await this.cancel(payload);
    else if (kind === "task.steer") await this.steer(payload);
  }

  /**
   * task.steer (E28 steer): owner text for a task of ours goes to its agent session; the agent adds it before the next
   * model call of the running turn, or keeps it as a follow-up when no turn runs. Mission tasks are the mission
   * runner's (it paces steers by tool batch), so they are skipped here.
   */
  async steer(payload: unknown): Promise<boolean> {
    if (typeof payload !== "object" || payload === null) return false;
    const { task_id, text, by } = payload as { task_id?: unknown; text?: unknown; by?: unknown };
    if (typeof task_id !== "string" || typeof text !== "string" || text === "") return false;
    const e = this.#tasks.get(task_id);
    if (!e || e.state === "done" || e.state === "blocked" || e.cancelled) return false;
    if (typeof e.task.mission_id === "string" && e.task.mission_id !== "") return false;
    if (!this.#agents.steerTurn) return false;
    try {
      await this.#agents.steerTurn(e.agent, e.session_id, text, typeof by === "string" && by !== "" ? by : "owner");
    } catch (err) {
      this.#onError(err);
      return false;
    }
    return true;
  }

  /** task.assign intake: refuse unknown agent, else claim at once and queue (one running task per agent). */
  async assign(payload: unknown): Promise<"claimed" | "duplicate" | "refused" | "invalid"> {
    if (!isAssign(payload)) {
      // Malformed but addressable: tell the overlord instead of dropping it silently.
      if (hasIds(payload)) {
        const { task_id, run_id } = payload;
        await this.#emitDetached({ task_id, run_id, body: "" }, (r) => r.blocked(task_id, BLOCK_INVALID_TASK));
      }
      return "invalid";
    }
    const task = payload;
    if (this.#paused) return "refused"; // updating: claim nothing, the overlord redelivers after the lease
    const held = this.#tasks.get(task.task_id);
    if (held && held.task.run_id === task.run_id) return "duplicate"; // redelivery of the run we already hold
    const agent = task.agent ?? this.#defaultAgent;
    const known = agent !== undefined && (await this.#knownAgent(agent));
    if (!known || agent === undefined) {
      // Not accepted: report against the delivered run_id, then forget the task.
      await this.#emitDetached(task, (r) => r.blocked(task.task_id, BLOCK_UNKNOWN_AGENT));
      return "refused";
    }
    if (held) await this.#supersede(held); // reclaim: a new run of a task_id we held
    const session_id = this.#sessionOf(task);
    const entry: Entry = {
      task,
      agent,
      session_id,
      // R205-A: a mission's tasks share its session, so they share a lane (one turn at a time in a session); other missions run beside it
      lane: missionOf(task) !== undefined ? `${agent}\0${session_id}` : agent,
      state: "queued",
      abort: new AbortController(),
      cancelled: false,
    };
    this.#tasks.set(task.task_id, entry);
    await this.report.claim(task.task_id, this.lease.expiresAt());
    this.lease.hold(task.task_id); // a queued task is claimed too, so its lease is kept alive
    const q = this.#queues.get(entry.lane) ?? [];
    q.push(task.task_id);
    this.#queues.set(entry.lane, q);
    this.#pump(entry.lane);
    return "claimed";
  }

  /** task.cancel: stop the running turn or drop the queued task; reports blocked "cancelled". */
  async cancel(payload: unknown): Promise<boolean> {
    if (typeof payload !== "object" || payload === null) return false;
    const { task_id, reason } = payload as TaskCancel;
    if (typeof task_id !== "string") return false;
    const e = this.#tasks.get(task_id);
    if (!e || e.state === "done" || e.state === "blocked" || e.cancelled) return false;
    e.cancelled = true;
    e.abort.abort(typeof reason === "string" && reason.trim() ? reason.trim() : undefined);
    if (e.state === "queued") {
      const q = this.#queues.get(e.lane);
      if (q) this.#queues.set(e.lane, q.filter((id) => id !== task_id));
      await this.#finish(e, "blocked", () => this.report.blocked(task_id, BLOCK_CANCELLED));
      return true;
    }
    try {
      await this.#agents.cancelTurn(e.agent, e.session_id);
    } catch (err) {
      this.#onError(err);
    }
    // The running turn resolves with stop_reason cancelled (or anything); #run reports blocked "cancelled".
    return true;
  }

  /** T176 update drain: stop starting queued tasks (running ones finish). */
  pause(): void {
    this.#paused = true;
  }

  /** Ends a pause and starts queued tasks again. */
  resume(): void {
    this.#paused = false;
    for (const lane of this.#queues.keys()) this.#pump(lane);
  }

  /** Number of tasks running now. */
  running(): number {
    let n = 0;
    for (const e of this.#tasks.values()) if (e.state === "running") n++;
    return n;
  }

  /** Cancels every running task the way task.cancel does; returns how many. */
  async cancelRunning(): Promise<number> {
    const ids = [...this.#tasks.values()].filter((e) => e.state === "running").map((e) => e.task.task_id);
    let n = 0;
    for (const id of ids) if (await this.cancel({ task_id: id })) n++;
    return n;
  }

  /** Resolves once no task is queued or running. */
  idle(): Promise<void> {
    if (this.#busy.size === 0 && [...this.#queues.values()].every((q) => q.length === 0)) return Promise.resolve();
    return new Promise((resolve) => this.#idle.add(resolve));
  }

  /** Stops lease renewal for every held task (shutdown). Running turns are left to the agents API. */
  close(): void {
    this.lease.releaseAll();
  }

  /** Drops a stale run of a reclaimed task: no report for it, its lease and queue slot go, a running turn stops. */
  async #supersede(e: Entry): Promise<void> {
    this.#tasks.delete(e.task.task_id);
    this.lease.release(e.task.task_id);
    if (e.state === "done" || e.state === "blocked") return;
    e.cancelled = true;
    e.abort.abort();
    if (e.state === "queued") {
      const q = this.#queues.get(e.lane);
      if (q) this.#queues.set(e.lane, q.filter((id) => id !== e.task.task_id));
      e.state = "blocked";
      return;
    }
    try {
      await this.#agents.cancelTurn(e.agent, e.session_id);
    } catch (err) {
      this.#onError(err);
    }
  }

  /** R205-A: the session a task runs in: the sessionFor option, else mission:<mission_id> for a mission task, else a fresh uuid. */
  #sessionOf(task: Readonly<TaskAssign>): string {
    let chosen: string | undefined;
    try {
      chosen = this.#sessionFor?.(task);
    } catch (err) {
      this.#onError(err);
    }
    if (typeof chosen === "string" && chosen !== "") return chosen;
    const mission_id = missionOf(task);
    return mission_id !== undefined ? TaskRunner.missionSessionId(mission_id) : generateUuidV7();
  }

  #current(e: Entry): boolean {
    return this.#tasks.get(e.task.task_id) === e;
  }

  async #knownAgent(agent: string): Promise<boolean> {
    try {
      const list = await this.#agents.listAgents();
      return list.some((a) => a.agent === agent);
    } catch (err) {
      this.#onError(err);
      return false;
    }
  }

  async #emitDetached(task: TaskAssign, fn: (r: Reporter) => Promise<boolean>): Promise<void> {
    // A refused task is not in #tasks, so stamp its run_id through a one-off reporter.
    await fn(createReporter({ sender: this.#sender, runIdOf: () => task.run_id }));
  }

  #pump(lane: string): void {
    if (this.#busy.has(lane) || this.#paused) return;
    const q = this.#queues.get(lane);
    const next = q?.shift();
    if (next === undefined) {
      if (q) this.#queues.delete(lane); // a mission's lane goes once empty (a machine sees many missions over time)
      this.#maybeIdle();
      return;
    }
    const e = this.#tasks.get(next);
    if (!e || e.cancelled || e.state !== "queued") {
      this.#pump(lane);
      return;
    }
    this.#busy.add(lane);
    void this.#run(e)
      .catch((err) => this.#onError(err))
      .finally(() => {
        this.#busy.delete(lane);
        this.#pump(lane);
      });
  }

  async #run(e: Entry): Promise<void> {
    const { task } = e;
    e.state = "running";
    const ctx: TaskContext = { agent: e.agent, session_id: e.session_id, report: this.report, signal: e.abort.signal };
    let text = turnText(task.body);
    let wall_s: number | undefined;
    for (const hook of [...globalHooks, ...this.#hooks]) {
      let out: void | TaskHookResult;
      try {
        out = await hook(task, ctx);
      } catch (err) {
        this.#onError(err);
        await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, "hook_error"));
        return;
      }
      if (out?.block) {
        await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, out.block!));
        return;
      }
      if (typeof out?.text === "string") text = out.text;
      if (typeof out?.wall_s === "number" && Number.isFinite(out.wall_s) && out.wall_s > 0) wall_s = out.wall_s;
    }
    if (e.cancelled) {
      await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, BLOCK_CANCELLED));
      return;
    }
    let outcome: TurnOutcome;
    try {
      outcome = await this.#agents.runTurn({
        agent: e.agent,
        session_id: e.session_id,
        turn_id: generateUuidV7(),
        text,
        trigger: "fleet",
        ...(wall_s !== undefined ? { wall_s } : {}),
        ...(task.model ? { model: task.model } : {}),
        ...(task.skills && task.skills.length > 0 ? { skills: task.skills } : {}),
      });
    } catch (err) {
      this.#onError(err);
      outcome = { stop_reason: e.cancelled ? "cancelled" : "error" };
    }
    if (e.cancelled || outcome.stop_reason === "cancelled") {
      await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, BLOCK_CANCELLED));
      return;
    }
    if (outcome.stop_reason !== "end") {
      await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, outcome.stop_reason));
      return;
    }
    let ref: string;
    try {
      ref = await this.#storeResult(task, outcome.text ?? "");
    } catch (err) {
      this.#onError(err);
      await this.#finish(e, "blocked", () => this.report.blocked(task.task_id, "result_store_failed"));
      return;
    }
    await this.#finish(e, "done", () => this.report.result(task.task_id, ref));
  }

  async #finish(e: Entry, state: TaskState, send: () => Promise<boolean>): Promise<void> {
    e.state = state;
    if (!this.#current(e)) return; // superseded by a reclaim: the stale run reports nothing
    this.lease.release(e.task.task_id);
    await send();
  }

  #maybeIdle(): void {
    if (this.#busy.size > 0) return;
    for (const q of this.#queues.values()) if (q.length > 0) return;
    const waiters = [...this.#idle];
    this.#idle.clear();
    for (const w of waiters) w();
  }
}
