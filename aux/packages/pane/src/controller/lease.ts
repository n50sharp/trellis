// A10 control lease of one pane: states agent, human, paused (architecture A10 lease table; design 10.5, 10.9
// PaneLease; spec 008 design decision 7, scenario 6). Human transitions arrive only as core-verified live.lease
// requests; the agent may only yield to paused; A10 pauses on its own when a human holder is silent for 30 s.
// Each change is a lease_change event (design 3), then the listeners run: they invalidate refs and end a running
// batch with controller_paused.

import type { LeaseReply, LeaseRequest, LeaseState, PaneLease } from "../index.ts";
import { ulid } from "./core.ts";

/** Human input silence that pauses a human-held pane (architecture A10 lease table, target). */
export const HUMAN_IDLE_MS = 30_000;
const ROLES = new Set(["owner", "approver"]);

export interface LeaseInfo {
  state: LeaseState;
  holder: string; // "agent" | "human:<login>" | "none"
  leaseId: string;
  since: string;
}

export interface LeaseChange extends LeaseInfo {
  from: LeaseState;
  by: string;
  eventId: string;
  note?: string;
}

export interface PaneLeaseOptions {
  paneId: string;
  /** Appends lease_change and returns its event_id. */
  record(payload: Record<string, unknown>): Promise<string>;
  idleMs?: number;
}

/** Why the agent may not use a pane whose lease it does not hold, in plain words: who holds it and what ends that (D109d). */
export function heldReason(paneId: string, l: { state: LeaseState; holder: string }): string {
  if (l.state === "paused") return `pane ${paneId} is paused and nobody holds it; wait until the owner hands it back`;
  return `pane ${paneId} is held by the owner, ${l.holder.replace(/^human:/, "")}, who pressed Take over; the agent may act again after Hand back`;
}

export class Lease implements PaneLease {
  readonly paneId: string;
  private cur: LeaseInfo;
  private readonly record: PaneLeaseOptions["record"];
  private readonly idleMs: number;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;
  private listeners: Array<(c: LeaseChange) => void> = [];
  private note: string | undefined;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(opts: PaneLeaseOptions) {
    this.paneId = opts.paneId;
    this.record = opts.record;
    this.idleMs = opts.idleMs ?? HUMAN_IDLE_MS;
    this.cur = { state: "agent", holder: "agent", leaseId: ulid(), since: new Date().toISOString() };
  }

  state(): { state: LeaseState; holder: string; leaseId?: string } {
    return { state: this.cur.state, holder: this.cur.holder, leaseId: this.cur.leaseId };
  }

  info(): LeaseInfo {
    return { ...this.cur };
  }

  onChange(fn: (c: LeaseChange) => void): () => void {
    this.listeners.push(fn);
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn);
    };
  }

  /** The hand-back note for the agent's next snapshot; returned once. */
  takeNote(): string | undefined {
    const n = this.note;
    this.note = undefined;
    return n;
  }

  /** Human input arrived under the current human lease (live loop, T094): restarts the 30 s silence timer. */
  humanInput(): void {
    if (this.cur.state === "human") this.armIdle();
  }

  /** Applies a core-verified live.lease request (design 10.5); serialized so two requests never interleave. */
  apply(req: LeaseRequest): Promise<LeaseReply> {
    const run = this.queue.then(() => this.applyNow(req));
    this.queue = run.catch(() => {});
    return run;
  }

  /** Agent yield or A10 self-pause (lease table row "any to paused"). No-op when already paused. */
  async yieldToPaused(by: "agent" | "a10", reason: string): Promise<void> {
    const run = this.queue.then(async () => {
      if (this.cur.state === "paused") return;
      await this.change("paused", "none", by === "agent" ? "agent" : `a10:${reason}`);
    });
    this.queue = run.catch(() => {});
    await run;
  }

  close(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    this.listeners = [];
  }

  private async applyNow(req: LeaseRequest): Promise<LeaseReply> {
    if (!req || req.pane_id !== this.paneId) return { ok: false, error: "E_NOT_FOUND" };
    if (!ROLES.has(req.role) || !req.login) return { ok: false, error: "E_FORBIDDEN" };
    if (req.lease_id !== undefined && req.lease_id !== this.cur.leaseId) {
      return { ok: false, error: "E_EXPIRED", holder: this.cur.holder };
    }
    const human = `human:${req.login}`;
    const s = this.cur.state;
    const by = human;
    switch (req.op) {
      case "take_over":
        if (s === "human") {
          if (this.cur.holder === human) return this.ok(this.lastEvent);
          return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        }
        if (s === "paused") return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        return this.ok(await this.change("human", human, by));
      case "hand_back":
        if (s !== "human" || this.cur.holder !== human) return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        return this.ok(await this.change("agent", "agent", by, req.note?.slice(0, 2000)));
      case "pause":
        if (s === "paused") return this.ok(this.lastEvent);
        if (s === "human" && this.cur.holder !== human) return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        return this.ok(await this.change("paused", "none", by));
      case "resume_agent":
        if (s !== "paused") return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        return this.ok(await this.change("agent", "agent", by));
      case "resume_human":
        if (s !== "paused") return { ok: false, error: "E_CONFLICT", holder: this.cur.holder };
        return this.ok(await this.change("human", human, by));
      default:
        return { ok: false, error: "E_FORBIDDEN" };
    }
  }

  private lastEvent = "";

  private ok(eventId: string): LeaseReply {
    return { ok: true, state: this.cur.state, holder: this.cur.holder, lease_id: this.cur.leaseId, since: this.cur.since, event_id: eventId };
  }

  private async change(to: LeaseState, holder: string, by: string, note?: string): Promise<string> {
    const from = this.cur.state;
    const next: LeaseInfo = { state: to, holder, leaseId: ulid(), since: new Date().toISOString() };
    // Ledger first: the event is durable before the state is visible.
    const eventId = await this.record({ pane_id: this.paneId, from, to, by, lease_id: next.leaseId, ...(note ? { note } : {}) });
    this.cur = next;
    this.lastEvent = eventId;
    if (to === "agent" && note) this.note = note;
    if (to !== "agent") this.note = undefined;
    if (to === "human") this.armIdle();
    else if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = undefined;
    }
    const change: LeaseChange = { ...next, from, by, eventId, ...(note ? { note } : {}) };
    for (const l of [...this.listeners]) {
      try {
        l(change);
      } catch {
        // a listener never blocks a lease change
      }
    }
    return eventId;
  }

  private armIdle(): void {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    const leaseId = this.cur.leaseId;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      // Never to agent: a silent human pauses the pane (architecture 9.4 rule 9).
      if (this.cur.state === "human" && this.cur.leaseId === leaseId) void this.yieldToPaused("a10", "input_silent").catch(() => {});
    }, this.idleMs);
    this.idleTimer.unref?.();
  }
}
