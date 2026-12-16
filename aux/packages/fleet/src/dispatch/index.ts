// @trellis/fleet dispatch: A9 overlord dispatch (E31-S02). See send.ts, consume.ts and reclaim.ts for the
// specification references. The node wiring registers it: queue = FleetTasks, fleet = core fleet.send,
// minions = fleet.status nodes joined with the last hello per node, events = minion m.<id>.evt.task.*.
// bodyFor (optional, DispatcherOptions) gives the body of each assign: the overlord fills a mission card's from_cards and
// return notes there (docs/v1.3.0/mission-cards-design.md 8.3); without it every assign carries the stored body.

export * from "./types.ts";
export * from "./send.ts";
export * from "./consume.ts";
export * from "./reclaim.ts";

import { reclaimStale, type ReclaimOutcome } from "./reclaim.ts";
import { Dispatcher, type DispatchOutcome, type DispatcherOptions } from "./send.ts";
import { LeaseBook } from "./types.ts";

export interface DispatchLoopOptions extends DispatcherOptions {
  graceMs?: number;
  maxFailures?: number;
}

/** One dispatch tick: reclaim stale leases first (so a requeued task can go out in the same pass), then send. */
export class DispatchLoop {
  readonly dispatcher: Dispatcher;
  /** Pass to consumeTaskEvent({leases}) so progress lease renewals reach reclaim. */
  readonly leases = new LeaseBook();
  private readonly opts: DispatchLoopOptions;
  constructor(opts: DispatchLoopOptions) {
    this.opts = opts;
    this.dispatcher = new Dispatcher(opts);
  }

  async tick(): Promise<{ reclaim: ReclaimOutcome; dispatch: DispatchOutcome }> {
    const reclaim = await reclaimStale({
      queue: this.opts.queue,
      dispatcher: this.dispatcher,
      leases: this.leases,
      ...(this.opts.now ? { now: this.opts.now } : {}),
      ...(this.opts.graceMs !== undefined ? { graceMs: this.opts.graceMs } : {}),
      ...(this.opts.maxFailures !== undefined ? { maxFailures: this.opts.maxFailures } : {}),
    });
    const dispatch = await this.dispatcher.dispatchReady();
    return { reclaim, dispatch };
  }
}
