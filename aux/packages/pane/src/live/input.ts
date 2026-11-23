// A10 human input forwarding (architecture A10 'Input forwarding'; docs/spec/05-design.md 10.6;
// specs/008-app-control-slice design decisions 7 and 9, scenario 6). Only core-verified live.input deliveries
// (origin core, realm-signed) reach here. A batch is dropped whole, and counted, when its lease_id is not the
// current human lease, its seq is not higher than the last, or sent_at is older than 2 s. Accepted events map 1:1
// to Input.dispatchMouseEvent / dispatchKeyEvent / insertText. Ledger first: per batch, clicks become
// pane_action {actor: human:<login>, kind: click, point, box?} and key/text runs {kind: type, chars: N}, NEVER the
// characters; then the CDP calls; then overlay items with the event_id. Every accepted batch feeds the 30 s
// silence timer (human-held lease with no input goes to paused, never to agent).

import { keyDescriptor } from "../driver/keys.ts";
import type { InputEvent, LeaseState } from "../index.ts";
import type { OverlayPublisher } from "./overlay.ts";
import { type CdpLike, type Clock, decodeJsonBody, type LiveMessage, type LiveSubscriber, parseTime, systemClock } from "./types.ts";

export const INPUT_MAX_EVENTS = 64;
export const INPUT_MAX_BYTES = 8 * 1024;
export const INPUT_MAX_TEXT_BYTES = 4 * 1024;
export const INPUT_MAX_AGE_MS = 2_000;
export const SILENCE_MS = 30_000;

export interface InputBatch {
  pane_id: string;
  lease_id: string;
  login: string;
  seq: number;
  sent_at: string | number;
  events: InputEvent[];
}

export type InputDropReason = "bad_origin" | "bad_batch" | "wrong_pane" | "stale_lease" | "old_seq" | "too_old"
  | "too_big" | "ledger_failed";

export type InputResult = { ok: true; events: number } | { ok: false; reason: InputDropReason };

/** pane_action payload for a human action (design 10.3 action fields). Never carries typed characters. */
export interface HumanPaneAction {
  pane_id: string;
  step: number;
  t_ms: number;
  actor: string; // human:<login>
  kind: "click" | "type";
  tier: "raw";
  point?: { x: number; y: number };
  box?: { x: number; y: number; w: number; h: number };
  label?: string;
  chars?: number;
  summary: string;
  secret: false;
  irreversible: false;
  result: "ok";
}

export interface HitResult { box?: { x: number; y: number; w: number; h: number }; label?: string }

export interface InputForwarderOptions {
  cdp: CdpLike;
  paneId: string;
  /** Current lease (the controller's PaneLease.state()). */
  lease: () => { state: LeaseState; holder: string; leaseId?: string };
  /** ledger.append of a pane_action; resolves with the event id. */
  append: (ev: HumanPaneAction) => Promise<{ event_id: string }>;
  /** Next pane_action step (shared with the controller). */
  nextStep: () => number;
  paneClock: () => number;
  overlay?: OverlayPublisher;
  /** Called for each accepted batch: feeds the 30 s silence timer. */
  onActivity?: () => void;
  /** Element box under a click point; defaults to DOM.getNodeForLocation + DOM.getBoxModel. */
  hitTest?: (x: number, y: number) => Promise<HitResult | undefined>;
  clock?: Clock;
}

export interface CdpCall { method: string; params: Record<string, unknown> }

/** Maps one 10.6 event to its CDP calls (the 10.6 mapping table). */
export function toCdp(ev: InputEvent): CdpCall[] {
  const mods = "mods" in ev && typeof ev.mods === "number" ? ev.mods : 0;
  const mouse = (type: string, extra: Record<string, unknown>): CdpCall =>
    ({ method: "Input.dispatchMouseEvent", params: { type, modifiers: mods, ...extra } });
  switch (ev.type) {
    case "move":
      return [mouse("mouseMoved", { x: ev.x, y: ev.y })];
    case "down":
      return [mouse("mousePressed", { x: ev.x, y: ev.y, button: ev.button, clickCount: ev.clicks })];
    case "up":
      return [mouse("mouseReleased", { x: ev.x, y: ev.y, button: ev.button, clickCount: ev.clicks })];
    case "wheel":
      return [mouse("mouseWheel", { x: ev.x, y: ev.y, deltaX: ev.dx, deltaY: ev.dy })];
    case "key_down":
    case "key_up": {
      const params: Record<string, unknown> = { type: ev.type === "key_down" ? "keyDown" : "keyUp", key: ev.key,
        code: ev.code, modifiers: mods };
      const vk = virtualKey(ev.key);
      if (vk !== undefined) params.windowsVirtualKeyCode = vk;
      if (ev.type === "key_down" && typeof ev.text === "string" && ev.text !== "") params.text = ev.text;
      return [{ method: "Input.dispatchKeyEvent", params }];
    }
    case "text":
      return [{ method: "Input.insertText", params: { text: ev.text } }];
    case "tap":
      return [
        mouse("mousePressed", { x: ev.x, y: ev.y, button: "left", clickCount: 1 }),
        mouse("mouseReleased", { x: ev.x, y: ev.y, button: "left", clickCount: 1 }),
      ];
  }
}

function virtualKey(key: string): number | undefined {
  try {
    return keyDescriptor(key).windowsVirtualKeyCode;
  } catch {
    return undefined;
  }
}

const isNum = (v: unknown) => typeof v === "number" && Number.isFinite(v);
const BUTTONS = new Set(["left", "middle", "right"]);

function validEvent(ev: unknown): ev is InputEvent {
  if (!ev || typeof ev !== "object") return false;
  const e = ev as Record<string, unknown>;
  if (e.mods !== undefined && !isNum(e.mods)) return false;
  switch (e.type) {
    case "move":
    case "tap":
      return isNum(e.x) && isNum(e.y);
    case "down":
    case "up":
      return isNum(e.x) && isNum(e.y) && BUTTONS.has(e.button as string) && isNum(e.clicks);
    case "wheel":
      return isNum(e.x) && isNum(e.y) && isNum(e.dx) && isNum(e.dy);
    case "key_down":
    case "key_up":
      return typeof e.key === "string" && typeof e.code === "string" && (e.text === undefined || typeof e.text === "string");
    case "text":
      return typeof e.text === "string";
    default:
      return false;
  }
}

const cpLen = (s: string) => Array.from(s).length;

export class InputForwarder {
  private readonly o: InputForwarderOptions;
  private readonly clock: Clock;
  private lastSeq = Number.NEGATIVE_INFINITY;
  private seqLease: string | undefined;
  private chain: Promise<unknown> = Promise.resolve();
  readonly dropped: Record<InputDropReason, number> = { bad_origin: 0, bad_batch: 0, wrong_pane: 0, stale_lease: 0,
    old_seq: 0, too_old: 0, too_big: 0, ledger_failed: 0 };
  accepted = 0;

  constructor(opts: InputForwarderOptions) {
    this.o = opts;
    this.clock = opts.clock ?? systemClock;
  }

  /** Subscribes to live.input through the core; returns the unsubscribe function. */
  attach(sub: LiveSubscriber): () => void {
    return sub.subscribe(["live.input"], (m) => void this.onMessage(m));
  }

  onMessage(m: LiveMessage): Promise<InputResult> {
    if (m.header.kind !== "live.input") return Promise.resolve(this.drop("bad_batch"));
    if (m.header.origin !== undefined && m.header.origin !== "core") return Promise.resolve(this.drop("bad_origin"));
    let body: unknown;
    try {
      body = decodeJsonBody(m.body);
    } catch {
      return Promise.resolve(this.drop("bad_batch"));
    }
    return this.handle(body as InputBatch);
  }

  /** Checks one batch now (drop rules), then forwards it after every earlier batch. */
  handle(b: InputBatch): Promise<InputResult> {
    if (!b || typeof b !== "object" || !Array.isArray(b.events) || !isNum(b.seq) || typeof b.lease_id !== "string"
      || typeof b.login !== "string" || b.login === "") return Promise.resolve(this.drop("bad_batch"));
    if (b.pane_id !== this.o.paneId) return Promise.resolve(this.drop("wrong_pane"));
    if (!this.hasHumanLease(b.lease_id)) {
      return Promise.resolve(this.drop("stale_lease"));
    }
    if (this.seqLease !== b.lease_id) {
      this.seqLease = b.lease_id;
      this.lastSeq = Number.NEGATIVE_INFINITY;
    }
    if (b.seq <= this.lastSeq) return Promise.resolve(this.drop("old_seq"));
    const sent = parseTime(b.sent_at);
    if (!Number.isFinite(sent)) return Promise.resolve(this.drop("bad_batch"));
    if (this.clock.now() - sent > INPUT_MAX_AGE_MS) return Promise.resolve(this.drop("too_old"));
    if (b.events.length > INPUT_MAX_EVENTS || Buffer.byteLength(JSON.stringify(b)) > INPUT_MAX_BYTES) {
      return Promise.resolve(this.drop("too_big"));
    }
    if (!b.events.every(validEvent)) return Promise.resolve(this.drop("bad_batch"));
    if (b.events.some((e) => e.type === "text" && Buffer.byteLength(e.text) > INPUT_MAX_TEXT_BYTES)) {
      return Promise.resolve(this.drop("too_big"));
    }
    this.lastSeq = b.seq;
    this.o.onActivity?.();
    const run = this.chain.then(() => this.forward(b));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private hasHumanLease(leaseId: string): boolean {
    const lease = this.o.lease();
    return lease.state === "human" && Boolean(lease.leaseId) && leaseId === lease.leaseId;
  }

  private drop(reason: InputDropReason): InputResult {
    this.dropped[reason]++;
    return { ok: false, reason };
  }

  private async forward(b: InputBatch): Promise<InputResult> {
    if (!this.hasHumanLease(b.lease_id)) return this.drop("stale_lease");
    const events = coalesceMoves(b.events);
    const actor = `human:${b.login}`;
    // Ledger records for this batch, computed before dispatch (the hit test reads the element under the point).
    const records: HumanPaneAction[] = [];
    let run: HumanPaneAction | undefined;
    for (const ev of events) {
      if (ev.type === "down" || ev.type === "tap") {
        run = undefined;
        const hit = await this.hit(ev.x, ev.y);
        const rec = this.record(actor, "click", { point: { x: ev.x, y: ev.y }, ...hit });
        rec.summary = hit?.label ? `Clicked ${hit.label}` : `Clicked at (${Math.round(ev.x)}, ${Math.round(ev.y)})`;
        records.push(rec);
      } else if (ev.type === "key_down" || ev.type === "key_up" || ev.type === "text") {
        const n = ev.type === "text" ? cpLen(ev.text) : ev.type === "key_down" && ev.text ? cpLen(ev.text) : 0;
        if (!run) {
          run = this.record(actor, "type", { chars: 0 });
          records.push(run);
        }
        run.chars = (run.chars ?? 0) + n;
      } else if (ev.type === "wheel") {
        run = undefined;
      }
    }
    for (const r of records) if (r.kind === "type") r.summary = `Typed ${r.chars} characters`;
    if (!this.hasHumanLease(b.lease_id)) return this.drop("stale_lease");
    const ids: string[] = [];
    try {
      for (const r of records) {
        r.step = this.o.nextStep();
        ids.push((await this.o.append(r)).event_id);
      }
    } catch {
      return this.drop("ledger_failed");
    }
    if (!this.hasHumanLease(b.lease_id)) return this.drop("stale_lease");
    for (const ev of events) for (const c of toCdp(ev)) await this.o.cdp.send(c.method, c.params).catch(() => undefined);
    this.accepted++;
    if (this.o.overlay) {
      for (let i = 0; i < records.length; i++) {
        const r = records[i]!;
        await this.o.overlay.action({ ...r, event_id: ids[i]! }).catch(() => undefined);
      }
    }
    return { ok: true, events: events.length };
  }

  private record(actor: string, kind: "click" | "type", extra: Partial<HumanPaneAction>): HumanPaneAction {
    return { pane_id: this.o.paneId, step: 0, t_ms: Math.round(this.o.paneClock()), actor, kind, tier: "raw",
      summary: "", secret: false, irreversible: false, result: "ok", ...extra };
  }

  private async hit(x: number, y: number): Promise<HitResult | undefined> {
    try {
      return await (this.o.hitTest ?? ((px, py) => cdpHitTest(this.o.cdp, px, py)))(x, y);
    } catch {
      return undefined;
    }
  }
}

/** Collapses each run of consecutive moves to its last move (with 50 ms batches, at most 20 moves/s, under 30/s). */
export function coalesceMoves(events: InputEvent[]): InputEvent[] {
  return events.filter((e, i) => !(e.type === "move" && events[i + 1]?.type === "move"));
}

/** Box of the element under (x, y) in viewport CSS px, from DOM.getNodeForLocation + DOM.getBoxModel. */
export async function cdpHitTest(cdp: CdpLike, x: number, y: number): Promise<HitResult | undefined> {
  const n = await cdp.send<{ backendNodeId?: number }>("DOM.getNodeForLocation",
    { x: Math.round(x), y: Math.round(y), includeUserAgentShadowDOM: false });
  if (!n.backendNodeId) return undefined;
  const bm = await cdp.send<{ model?: { border?: number[] } }>("DOM.getBoxModel", { backendNodeId: n.backendNodeId });
  const q = bm.model?.border;
  if (!q || q.length < 8) return undefined;
  const xs = [q[0]!, q[2]!, q[4]!, q[6]!];
  const ys = [q[1]!, q[3]!, q[5]!, q[7]!];
  const bx = Math.min(...xs);
  const by = Math.min(...ys);
  return { box: { x: bx, y: by, w: Math.max(...xs) - bx, h: Math.max(...ys) - by } };
}

/**
 * The 30 s silence timer: while a human holds the lease, no input for 30 s calls onSilence (the controller moves
 * the lease to paused, never to agent). feed() on each accepted batch; stop() when the lease leaves human.
 */
export class SilenceTimer {
  private handle: unknown = undefined;
  private readonly clock: Clock;
  private readonly ms: number;
  private readonly onSilence: () => void;

  constructor(onSilence: () => void, opts: { ms?: number; clock?: Clock } = {}) {
    this.onSilence = onSilence;
    this.ms = opts.ms ?? SILENCE_MS;
    this.clock = opts.clock ?? systemClock;
  }

  feed(): void {
    this.stop();
    this.handle = this.clock.setTimeout(() => {
      this.handle = undefined;
      this.onSilence();
    }, this.ms);
  }

  stop(): void {
    if (this.handle !== undefined) this.clock.clearTimeout(this.handle);
    this.handle = undefined;
  }

  get armed(): boolean {
    return this.handle !== undefined;
  }
}
