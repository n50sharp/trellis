// A9 dispatch, send side: resolve the assignee of each ready task and send task.assign through fleet.send.
// Specification references:
// - docs/spec/03-architecture.md flow 6.2 (OA->>OC: send assign; OC->>MC: cmd.task)
// - docs/spec/05-design.md section 4 row task.assign (`m.<id>.cmd.task.assign`, O→M, X:
//   task_id, run_id, agent?, body, model?, skills[], caps, request_id)
// - specs/009-missions/spec.md design decisions 2 (the app is the task's record, passed through) and 4
//   (`minion:<id>` as named; `capability:<c>` = any capable minion)
//
// Simple capability match only (E31-S02): the first online minion advertising c in hello.agents[].capabilities
// with the fewest running tasks, ties by node id. Load scoring and explanations are E31-S04, not here.
// A task stays `ready` until the minion's task.claim lands (consume.ts); an assign not claimed within
// assignTimeoutMs is sent again with a fresh run_id.
// docs/v1.3.0/mission-cards-design.md 8.3 "from_cards is filled at send time": the optional bodyFor hook gives the body of one
// assign (a mission card with its parents' results); the queue's stored body is never rewritten.

import { randomBytes } from "node:crypto";
import { ACTIVE_STATES, type DispatchQueue, type DispatchTask, type FleetSendPort, type MinionInfo, type MinionsFn } from "./types.ts";

export interface Resolved {
  node_id: string;
  /** Local agent on the minion that advertises the capability; absent for a named minion (runner default). */
  agent?: string;
}

/** Resolve an assignee against the online minions; null when nobody fits right now (the task stays ready). */
const canWork = (m: MinionInfo): boolean => m.online && (m.scopes === undefined || m.scopes.includes("work"));

export function resolveAssignee(assignee: string, minions: readonly MinionInfo[], running: ReadonlyMap<string, number>): Resolved | null {
  const i = assignee.indexOf(":");
  if (i <= 0) return null;
  const form = assignee.slice(0, i);
  const value = assignee.slice(i + 1);
  if (value === "") return null;
  if (form === "minion") {
    const m = minions.find((x) => x.node_id === value);
    return m && canWork(m) ? { node_id: m.node_id } : null;
  }
  if (form !== "capability") return null;
  let best: { node_id: string; agent: string; load: number } | null = null;
  for (const m of minions) {
    if (!canWork(m)) continue;
    const agent = (m.agents ?? []).find((a) => Array.isArray(a.capabilities) && a.capabilities.includes(value));
    if (!agent) continue;
    const load = running.get(m.node_id) ?? 0;
    if (best === null || load < best.load || (load === best.load && m.node_id < best.node_id)) {
      best = { node_id: m.node_id, agent: agent.agent, load };
    }
  }
  return best ? { node_id: best.node_id, agent: best.agent } : null;
}

/** Open runs of claimed/running tasks, per minion node id. */
export function runningCounts(queue: DispatchQueue): Map<string, number> {
  const counts = new Map<string, number>();
  for (const t of queue.store.list({ state: [...ACTIVE_STATES] })) {
    for (const r of queue.store.runs(t.task_id)) {
      if (r.state === "ended") continue;
      counts.set(r.claimed_by, (counts.get(r.claimed_by) ?? 0) + 1);
    }
  }
  return counts;
}

/** The task.assign payload for a task (design section 4), app record passed through untouched. `body` overrides the stored one. */
export function assignPayload(task: DispatchTask, run_id: string, request_id: string, agent?: string, body?: string): Record<string, unknown> {
  const p: Record<string, unknown> = {
    task_id: task.task_id,
    run_id,
    body: body ?? (task.body !== "" ? task.body : task.title),
    skills: [...task.skills],
    caps: task.caps ? { ...task.caps } : {},
    request_id,
  };
  if (agent !== undefined) p.agent = agent;
  if (task.model !== null) p.model = task.model;
  if (task.mission_id !== null) p.mission_id = task.mission_id;
  if (task.app !== null) {
    p.app = task.app;
    if (typeof task.app.app_id === "string") p.app_id = task.app.app_id;
  }
  return p;
}

/** UUIDv7 (RFC 9562): 48-bit ms timestamp, version 7, variant 10, random rest. */
export function uuidV7(now: Date = new Date()): string {
  const b = randomBytes(16);
  let ms = BigInt(now.getTime());
  for (let i = 5; i >= 0; i--) {
    b[i] = Number(ms & 0xffn);
    ms >>= 8n;
  }
  b[6] = (b[6]! & 0x0f) | 0x70;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export interface InFlight {
  run_id: string;
  node_id: string;
  sent_at: number;
}

export interface DispatchOutcome {
  sent: Array<{ task_id: string; run_id: string; node_id: string; agent?: string }>;
  /** Ready tasks nobody can take right now (named minion offline, no online minion with the capability). */
  skipped: Array<{ task_id: string; assignee: string; reason?: string }>;
  /** fleet.send refused or the link is down; retried on the next pass. */
  failed: Array<{ task_id: string; node_id: string; error: string }>;
}

/**
 * The body one assign of a ready task goes out with: a string replaces the stored body for this send only, undefined keeps
 * today's body, null holds the task in ready for a later pass (its inputs are not known yet). `node_id` is the machine it goes to.
 */
export type BodyFor = (task: DispatchTask, node_id: string) => string | null | undefined | Promise<string | null | undefined>;

/** Why a task bodyFor held back stays ready. */
export const BODY_WAIT_REASON = "waits for what its earlier cards found";

export interface DispatcherOptions {
  queue: DispatchQueue;
  fleet: FleetSendPort;
  minions: MinionsFn;
  now?: () => Date;
  newId?: () => string;
  /** Re-send an unclaimed assign after this long (default 30 s). */
  assignTimeoutMs?: number;
  /** The body of each assign (default: the task's stored body). */
  bodyFor?: BodyFor;
}

export const DEFAULT_ASSIGN_TIMEOUT_MS = 30_000;

export class Dispatcher {
  private readonly queue: DispatchQueue;
  private readonly fleet: FleetSendPort;
  private readonly minions: MinionsFn;
  private readonly now: () => Date;
  private readonly newId: () => string;
  private readonly assignTimeoutMs: number;
  private readonly bodyFor: BodyFor | undefined;
  private readonly pending = new Map<string, InFlight>();

  constructor(opts: DispatcherOptions) {
    this.queue = opts.queue;
    this.fleet = opts.fleet;
    this.minions = opts.minions;
    this.now = opts.now ?? (() => new Date());
    this.newId = opts.newId ?? (() => uuidV7(this.now()));
    this.assignTimeoutMs = opts.assignTimeoutMs ?? DEFAULT_ASSIGN_TIMEOUT_MS;
    this.bodyFor = opts.bodyFor;
  }

  /** The assign sent for a task that has not been claimed yet. */
  inFlight(taskId: string): InFlight | undefined {
    return this.pending.get(taskId);
  }

  /** Forget an in-flight assign (claim landed, task left ready, or reclaimed). */
  settle(taskId: string): void {
    this.pending.delete(taskId);
  }

  /** One pass: send task.assign for every ready task that can be resolved and is not already in flight. */
  async dispatchReady(): Promise<DispatchOutcome> {
    const out: DispatchOutcome = { sent: [], skipped: [], failed: [] };
    const ready = this.queue.store
      .list({ state: "ready" })
      .sort((a, b) => b.priority - a.priority || a.created_seq - b.created_seq || (a.task_id < b.task_id ? -1 : 1));
    const readyIds = new Set(ready.map((t) => t.task_id));
    for (const id of [...this.pending.keys()]) if (!readyIds.has(id)) this.pending.delete(id);
    if (ready.length === 0) return out; // cu43: this pass runs every 5 s; the machine list is asked only when a task needs one
    const minions = await this.minions();
    const load = runningCounts(this.queue);
    for (const p of this.pending.values()) load.set(p.node_id, (load.get(p.node_id) ?? 0) + 1);
    const nowMs = this.now().getTime();
    for (const task of ready) {
      // The list was taken before the awaits above (minions(), earlier fleet.send): a claim that landed since has
      // settled its in-flight assign, and re-sending would start a second run the overlord then refuses.
      if (this.queue.store.get(task.task_id)?.state !== "ready") continue;
      const prev = this.pending.get(task.task_id);
      if (prev && nowMs - prev.sent_at < this.assignTimeoutMs) continue;
      if (prev) {
        load.set(prev.node_id, Math.max(0, (load.get(prev.node_id) ?? 1) - 1));
        this.pending.delete(task.task_id);
      }
      const to = resolveAssignee(task.assignee, minions, load);
      if (!to) {
        const lacksWork = minions.some((m) => m.online && m.scopes !== undefined && !m.scopes.includes("work") && (task.assignee === `minion:${m.node_id}` || (task.assignee.startsWith("capability:") && (m.agents ?? []).some((a) => a.capabilities?.includes(task.assignee.slice(11))))));
        out.skipped.push({ task_id: task.task_id, assignee: task.assignee, ...(lacksWork ? { reason: "no minion with the work scope can do this step" } : {}) });
        continue;
      }
      let body: string | null | undefined;
      try {
        body = this.bodyFor ? await this.bodyFor(task, to.node_id) : undefined;
      } catch (err) {
        out.failed.push({ task_id: task.task_id, node_id: to.node_id, error: err instanceof Error ? err.message : String(err) });
        continue;
      }
      // bodyFor may have awaited: a late claim of an earlier assign could have taken the task meanwhile
      if (this.queue.store.get(task.task_id)?.state !== "ready") continue;
      if (body === null) {
        out.skipped.push({ task_id: task.task_id, assignee: task.assignee, reason: BODY_WAIT_REASON });
        continue;
      }
      const run_id = this.newId();
      // One assign is one request: request_id correlates core acks/replies with this run.
      const payload = assignPayload(task, run_id, run_id, to.agent, body);
      try {
        await this.fleet.send({ kind: "task.assign", to: to.node_id, payload });
      } catch (err) {
        out.failed.push({ task_id: task.task_id, node_id: to.node_id, error: err instanceof Error ? err.message : String(err) });
        continue;
      }
      this.pending.set(task.task_id, { run_id, node_id: to.node_id, sent_at: nowMs });
      load.set(to.node_id, (load.get(to.node_id) ?? 0) + 1);
      const sent: DispatchOutcome["sent"][number] = { task_id: task.task_id, run_id, node_id: to.node_id };
      if (to.agent !== undefined) sent.agent = to.agent;
      out.sent.push(sent);
    }
    return out;
  }
}
