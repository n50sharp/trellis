// A10 overlay items (docs/spec/05-design.md 10.3; specs/008-app-control-slice design decision 9 "ledger first,
// then CDP, then overlay", scenario 4 "each overlay action item carries the same event_id as the ledger event").
// The controller calls these AFTER the ledger append, passing the appended event_id. One live.overlay message per
// item, body JCS JSON, published one at a time per pane through SerialPublisher.

import { canonicalJson } from "../driver/safety.ts";
import type { LeaseState } from "../index.ts";
import type { SerialPublisher } from "./publish.ts";
import type { LivePublishResult } from "./types.ts";

export type OverlayResult = "ok" | "failed" | "waiting" | "denied";

export interface OverlayAction {
  event_id: string;
  step: number;
  t_ms?: number;
  actor: string; // "agent" | "human:<login>"
  kind: "click" | "type" | "key" | "scroll" | "navigate" | "select" | "page_tool" | "wait" | "screenshot";
  /** "API": a learned op called straight from the agent (R75-4, rung 0 of the driver ladder). */
  tier: "page_tool" | "ax" | "raw" | "vision" | "API";
  point?: { x: number; y: number };
  box?: { x: number; y: number; w: number; h: number };
  label?: string;
  summary: string;
  text_preview?: string;
  chars?: number;
  secret: boolean;
  irreversible: boolean;
  approval_request_id?: string;
  result: OverlayResult;
  scroll?: { dx: number; dy: number };
}

export interface OverlayActionUpdate {
  event_id: string;
  step: number;
  t_ms?: number;
  result: OverlayResult;
  approval_state?: "pending" | "approved" | "denied" | "expired";
  after_hash?: string;
}

export interface OverlayLease {
  event_id: string;
  t_ms?: number;
  state: LeaseState;
  holder: string;
  lease_id?: string;
}

export interface OverlayPublisherOptions {
  publisher: SerialPublisher;
  paneId: string;
  paneClock: () => number;
}

/** Truncates to at most n code points (never splits a surrogate pair). */
export function clip(s: string, n: number): string {
  const cps = Array.from(s);
  return cps.length <= n ? s : cps.slice(0, n).join("");
}

export class OverlayPublisher {
  private readonly o: OverlayPublisherOptions;

  constructor(opts: OverlayPublisherOptions) {
    this.o = opts;
  }

  /** Publishes an `action` item; call after the pane_action append with its event_id. */
  action(a: OverlayAction): Promise<LivePublishResult> {
    const item: Record<string, unknown> = { item: "action", ...a, t_ms: this.t(a.t_ms), summary: clip(a.summary, 160) };
    if (a.label !== undefined) item.label = clip(a.label, 120);
    if (a.text_preview !== undefined) item.text_preview = a.secret ? "••••" : clip(a.text_preview, 80);
    return this.send(item);
  }

  /** Publishes an `action_update` item; call after the follow-up pane_action (update_of) append. */
  actionUpdate(u: OverlayActionUpdate): Promise<LivePublishResult> {
    return this.send({ item: "action_update", ...u, t_ms: this.t(u.t_ms) });
  }

  /** Publishes a `lease` item; call after the lease_change append. */
  lease(l: OverlayLease): Promise<LivePublishResult> {
    return this.send({ item: "lease", ...l, t_ms: this.t(l.t_ms) });
  }

  /** Publishes `nav_error`: the pane's address could not be reached (the canvas shows the message, not a blank frame).
   * Not a ledger action, so it carries no event_id. */
  navError(n: { code: string; message: string; url: string; t_ms?: number }): Promise<LivePublishResult> {
    return this.sendBare({ item: "nav_error", code: n.code, url: n.url, message: clip(n.message, 300), t_ms: this.t(n.t_ms) });
  }

  /** Publishes `nav_ok`: a later navigation landed; clears a nav_error. */
  navOk(t_ms?: number): Promise<LivePublishResult> {
    return this.sendBare({ item: "nav_ok", t_ms: this.t(t_ms) });
  }

  private sendBare(item: Record<string, unknown>): Promise<LivePublishResult> {
    const body = Buffer.from(canonicalJson(item), "utf8");
    return this.o.publisher.publish({ kind: "live.overlay", pane_id: this.o.paneId, body_type: "application/json" }, body);
  }

  private t(v: number | undefined): number {
    return Math.round(v ?? this.o.paneClock());
  }

  private send(item: Record<string, unknown>): Promise<LivePublishResult> {
    if (typeof item.event_id !== "string" || item.event_id === "") {
      return Promise.reject(new Error("overlay item needs the ledger event_id (append first)"));
    }
    for (const k of Object.keys(item)) if (item[k] === undefined) delete item[k];
    const body = Buffer.from(canonicalJson(item), "utf8");
    return this.o.publisher.publish({ kind: "live.overlay", pane_id: this.o.paneId, body_type: "application/json" }, body);
  }
}
