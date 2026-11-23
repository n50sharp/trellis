// Test fakes for the live loop: a manual clock, a fake core (live.publish + live.subscribe) and a fake CDP.

import type { CdpLike, Clock, LiveCore, LiveMessage, LivePublishHeader, LiveSubscriber } from "./types.ts";

export class FakeClock implements Clock {
  t: number;
  private timers: Array<{ at: number; fn: () => void; id: number }> = [];
  private nextId = 1;

  constructor(start = Date.parse("2026-11-23T10:00:00.000Z")) {
    this.t = start;
  }
  now(): number {
    return this.t;
  }
  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.push({ at: this.t + Math.max(0, ms), fn, id });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== h);
  }
  /** Advances time, firing due timers in order. */
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      this.timers.sort((a, b) => a.at - b.at || a.id - b.id);
      const due = this.timers[0];
      if (!due || due.at > end) break;
      this.timers.shift();
      this.t = due.at;
      due.fn();
    }
    this.t = end;
  }
  get pending(): number {
    return this.timers.length;
  }
}

export interface Published { header: LivePublishHeader; body: Uint8Array; json?: Record<string, unknown> }

export class FakeCore implements LiveCore, LiveSubscriber {
  published: Published[] = [];
  /** When set, publish waits on this gate before resolving. */
  gate: Promise<void> | undefined;
  inFlight = 0;
  maxInFlight = 0;
  log: string[] = [];
  private subs: Array<{ kinds: string[]; fn: (m: LiveMessage) => void }> = [];

  async publish(header: LivePublishHeader, body: Uint8Array) {
    this.inFlight++;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    this.log.push(`publish:${header.kind}`);
    try {
      if (this.gate) await this.gate;
      await Promise.resolve();
      const p: Published = { header, body };
      if (header.body_type === "application/json") p.json = JSON.parse(Buffer.from(body).toString("utf8"));
      this.published.push(p);
      this.log.push(`published:${header.kind}`);
      return { dropped: false };
    } finally {
      this.inFlight--;
    }
  }

  subscribe(kinds: string[], fn: (m: LiveMessage) => void): () => void {
    const s = { kinds, fn };
    this.subs.push(s);
    return () => {
      this.subs = this.subs.filter((x) => x !== s);
    };
  }

  deliver(kind: string, body: unknown, header: Record<string, unknown> = {}): void {
    const raw = Buffer.from(JSON.stringify(body)).toString("base64"); // Go []byte arrives as base64
    for (const s of this.subs) if (s.kinds.includes(kind)) s.fn({ header: { kind, ...header }, body: raw });
  }

  get subscriptions(): number {
    return this.subs.length;
  }
}

export class FakeCdp implements CdpLike {
  calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  handlers = new Map<string, Set<(p: Record<string, unknown>) => void>>();
  responses = new Map<string, (params: Record<string, unknown>) => unknown>();
  log: string[] | undefined;

  async send<T>(method: string, params: Record<string, unknown> = {}): Promise<T> {
    this.calls.push({ method, params });
    this.log?.push(`cdp:${method}`);
    const r = this.responses.get(method);
    return (r ? await r(params) : {}) as T;
  }
  on(method: string, handler: (p: Record<string, unknown>) => void): () => void {
    let set = this.handlers.get(method);
    if (!set) this.handlers.set(method, (set = new Set()));
    set.add(handler);
    return () => set.delete(handler);
  }
  emit(method: string, params: Record<string, unknown>): void {
    for (const h of this.handlers.get(method) ?? []) h(params);
  }
  callsOf(method: string) {
    return this.calls.filter((c) => c.method === method);
  }
}

/** A minimal JPEG byte string with an SOF0 marker for the given size, padded to `bytes`. */
export function fakeJpeg(w: number, h: number, bytes = 64, fill = 0): Uint8Array {
  const head = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08,
    (h >> 8) & 0xff, h & 0xff, (w >> 8) & 0xff, w & 0xff, 0x01, 0x01, 0x11, 0x00];
  const out = new Uint8Array(Math.max(bytes, head.length + 2)).fill(fill);
  out.set(head, 0);
  out[out.length - 2] = 0xff;
  out[out.length - 1] = 0xd9;
  return out;
}

export function flush(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
