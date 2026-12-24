// A10 watch tracker (docs/spec/05-design.md 10.4; architecture A10 'Frame pipeline'; specs/008-app-control-slice
// design decisions 6 and 10). Overlord aux renews live.watch every 5 s per open stream with `until` at most 15 s
// ahead. A `full` watch keeps the screencast running until 15 s after its last renewal (or its `until`, if
// sooner). No watch, no frames. Phone and thumb profiles are deferred (E16-S03) and never start the screencast.

import { type Clock, decodeJsonBody, type LiveMessage, type LiveSubscriber, parseTime, systemClock } from "./types.ts";

export const WATCH_TTL_MS = 15_000;

export interface WatchBody {
  viewer_id: string;
  pane_id: string; // a pane id or "*"
  profile: "full" | "phone" | "thumb";
  until?: string | number;
  stats?: { last_seq?: number; behind?: number; decode_ms?: number; rtt_ms?: number };
}

export interface WatchTrackerOptions {
  paneId: string;
  /** Called with true when the first full watch starts and false when the last one expires. */
  onChange: (active: boolean) => void;
  clock?: Clock;
}

export class WatchTracker {
  private readonly paneId: string;
  private readonly onChange: (active: boolean) => void;
  private readonly clock: Clock;
  private readonly viewers = new Map<string, number>(); // viewer_id -> expiry (wall ms)
  private timer: unknown = undefined;
  private live = false;
  /** Watch messages ignored (wrong pane, bad body, non-full profile). */
  ignored = 0;

  constructor(opts: WatchTrackerOptions) {
    this.paneId = opts.paneId;
    this.onChange = opts.onChange;
    this.clock = opts.clock ?? systemClock;
  }

  /** True while at least one full watch is live. */
  get active(): boolean {
    return this.live;
  }

  /** Subscribes to live.watch through the core; returns the unsubscribe function. */
  attach(sub: LiveSubscriber): () => void {
    return sub.subscribe(["live.watch"], (m) => this.onMessage(m));
  }

  onMessage(m: LiveMessage): void {
    if (m.header.kind !== "live.watch") return;
    let body: unknown;
    try {
      body = decodeJsonBody(m.body);
    } catch {
      this.ignored++;
      return;
    }
    this.handle(body as WatchBody);
  }

  /** Applies one live.watch body. */
  handle(w: WatchBody): void {
    if (!w || typeof w !== "object" || typeof w.viewer_id !== "string" || w.viewer_id === "") {
      this.ignored++;
      return;
    }
    if (w.pane_id !== this.paneId && w.pane_id !== "*") {
      this.ignored++;
      return;
    }
    if (w.profile !== "full") {
      this.ignored++;
      return;
    }
    const now = this.clock.now();
    let expiry = now + WATCH_TTL_MS;
    const until = parseTime(w.until);
    if (Number.isFinite(until) && until < expiry) expiry = until;
    if (expiry <= now) {
      this.viewers.delete(w.viewer_id); // an `until` in the past ends that viewer's watch
    } else {
      this.viewers.set(w.viewer_id, expiry);
    }
    this.reconcile();
  }

  /** Drops every watch (pane closing). */
  close(): void {
    this.viewers.clear();
    this.reconcile();
  }

  private reconcile(): void {
    const now = this.clock.now();
    let next = Number.POSITIVE_INFINITY;
    for (const [id, exp] of this.viewers) {
      if (exp <= now) this.viewers.delete(id);
      else if (exp < next) next = exp;
    }
    if (this.timer !== undefined) {
      this.clock.clearTimeout(this.timer);
      this.timer = undefined;
    }
    if (Number.isFinite(next)) {
      this.timer = this.clock.setTimeout(() => {
        this.timer = undefined;
        this.reconcile();
      }, next - now);
    }
    const live = this.viewers.size > 0;
    if (live !== this.live) {
      this.live = live;
      this.onChange(live);
    }
  }
}
