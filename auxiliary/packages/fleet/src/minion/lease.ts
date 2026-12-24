// A8 minion side, task lease (docs/spec/03-architecture.md flow 6.2 "claim": lease renewed by heartbeat; E31-S02).
// While a turn runs the lease is renewed every lease/3 by re-sending task.claim with a fresh lease_expires.
// A cut link keeps the task working (orphan mode): renewals that cannot be sent are skipped and one renewal per
// held lease goes out as soon as the link is back.

import { defaultScheduleEvery, type ScheduleEvery } from "./types.ts";

export interface LeaseKeeperOptions {
  leaseMs: number;
  /** Sends task.claim(task_id, lease_expires); resolves false (or rejects) when the link is down. */
  renew: (task_id: string, lease_expires: string) => Promise<boolean>;
  now?: () => number;
  scheduleEvery?: ScheduleEvery;
}

export class LeaseKeeper {
  readonly leaseMs: number;
  readonly #renew: LeaseKeeperOptions["renew"];
  readonly #now: () => number;
  readonly #every: ScheduleEvery;
  readonly #held = new Map<string, () => void>();
  #online = true;
  /** Tasks whose last renewal did not go out; renewed first on reconnect. */
  readonly #missed = new Set<string>();

  constructor(opts: LeaseKeeperOptions) {
    if (!(opts.leaseMs > 0)) throw new Error("leaseMs must be > 0");
    this.leaseMs = opts.leaseMs;
    this.#renew = opts.renew;
    this.#now = opts.now ?? Date.now;
    this.#every = opts.scheduleEvery ?? defaultScheduleEvery;
  }

  /** RFC 3339 expiry for a lease taken now. */
  expiresAt(): string {
    return new Date(this.#now() + this.leaseMs).toISOString();
  }

  get online(): boolean {
    return this.#online;
  }

  held(): string[] {
    return [...this.#held.keys()];
  }

  /** Starts renewing an already-claimed lease every leaseMs/3. Idempotent per task. */
  hold(task_id: string): void {
    if (this.#held.has(task_id)) return;
    const stop = this.#every(() => void this.#tick(task_id), Math.max(1, Math.floor(this.leaseMs / 3)));
    this.#held.set(task_id, stop);
  }

  release(task_id: string): void {
    this.#held.get(task_id)?.();
    this.#held.delete(task_id);
    this.#missed.delete(task_id);
  }

  releaseAll(): void {
    for (const id of [...this.#held.keys()]) this.release(id);
  }

  /** Link state from the core (fleet.status / delivery errors). Going online renews every held lease at once. */
  setOnline(online: boolean): void {
    const was = this.#online;
    this.#online = online;
    if (online && !was) {
      for (const id of this.#held.keys()) void this.#tick(id);
    }
  }

  async #tick(task_id: string): Promise<void> {
    if (!this.#held.has(task_id)) return;
    if (!this.#online) {
      this.#missed.add(task_id);
      return;
    }
    let ok = false;
    try {
      ok = await this.#renew(task_id, this.expiresAt());
    } catch {
      ok = false;
    }
    if (ok) this.#missed.delete(task_id);
    else if (this.#held.has(task_id)) this.#missed.add(task_id);
  }

  /** Tasks whose last renewal did not reach the overlord (for status/tests). */
  missed(): string[] {
    return [...this.#missed];
  }
}
