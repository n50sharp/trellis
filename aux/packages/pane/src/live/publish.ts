// Serial live.publish (specs/008-app-control-slice tasks T094; T088 review note): the core assigns seq before it
// enqueues, so two concurrent calls for the same (pane_id, kind) can arrive out of order and the receiver drops
// the older one. SerialPublisher runs calls ONE AT A TIME per (pane_id, kind), each awaiting the previous.

import { createHash } from "node:crypto";

import type { LiveCore, LivePublishHeader, LivePublishResult } from "./types.ts";

/** Header fields the caller gives; v, origin, ts, corr_id, body_len and body_sha256 are filled here. */
export interface PublishFields {
  kind: LivePublishHeader["kind"];
  pane_id: string;
  body_type: LivePublishHeader["body_type"];
  [extra: string]: unknown;
}

export function bodySha256(body: Uint8Array): string {
  return `sha256:${createHash("sha256").update(body).digest("hex")}`;
}

export class SerialPublisher {
  private readonly core: LiveCore;
  private readonly now: () => number;
  private readonly tails = new Map<string, Promise<unknown>>();
  /** Sees every message right before it goes to the core: a minion's own page shows its panes without a core round trip (card t_c814f8a1). */
  tap: ((header: LivePublishHeader, body: Uint8Array) => void) | null = null;

  constructor(core: LiveCore, now: () => number = Date.now) {
    this.core = core;
    this.now = now;
  }

  /** Publishes after every earlier call for the same (pane_id, kind) has settled. */
  publish(fields: PublishFields, body: Uint8Array): Promise<LivePublishResult> {
    const key = `${fields.pane_id}\u0000${fields.kind}`;
    const prev = this.tails.get(key) ?? Promise.resolve();
    const run = prev.then(() => {
      const header: LivePublishHeader = {
        ...fields,
        v: 1,
        origin: "aux",
        ts: new Date(this.now()).toISOString(),
        corr_id: null,
        body_len: body.byteLength,
        body_sha256: bodySha256(body),
      };
      try {
        this.tap?.(header, body);
      } catch {
        // a broken local viewer never stops the publish to the core
      }
      return this.core.publish(header, body);
    });
    const tail = run.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return run;
  }
}
