// A10 frame pipeline (architecture A10 'Frame pipeline'; docs/spec/05-design.md 10.2; specs/008-app-control-slice
// design decision 10). Page.startScreencast {jpeg, quality 70, max 1280x720} runs only while a full watch is live.
// Each frame is stamped with the pane clock t_ms, the last step and the lease, published with live.publish, and
// acked with Page.screencastFrameAck only after publish returns (back-pressure: a slow link slows the source, the
// newest frame wins). A frame over 512 KB is re-encoded at lower quality with Page.captureScreenshot. A page that
// never repaints gets a keep-alive frame every 5 s. No masking in the slice (masked: 0).

import type { LeaseState } from "../index.ts";
import type { SerialPublisher } from "./publish.ts";
import { type CdpLike, type Clock, systemClock } from "./types.ts";

export const SCREENCAST_PARAMS = { format: "jpeg", quality: 70, maxWidth: 1280, maxHeight: 720 } as const;
export const FRAME_CAP_BYTES = 512 * 1024;
export const KEEPALIVE_MS = 5_000;
export const REENCODE_QUALITIES = [50, 35, 20] as const;

export interface FrameState {
  step: number;
  lease: { state: LeaseState; holder: string };
}

export interface FrameLoopOptions {
  cdp: CdpLike;
  publisher: SerialPublisher;
  paneId: string;
  /** Pane clock: ms since pane_opened, monotonic (design 10). */
  paneClock: () => number;
  /** Last applied pane_action step and the current lease. */
  state: () => FrameState;
  clock?: Clock;
  maxBytes?: number;
  keepAliveMs?: number;
}

interface Meta { cssW: number; cssH: number; scrollX: number; scrollY: number; cdpTs?: number }

export interface FrameStats { published: number; dropped: number; reencoded: number; oversize: number;
  keepalive: number; errors: number; ignored: number }

export class FrameLoop {
  private readonly o: Required<Omit<FrameLoopOptions, "clock">> & { clock: Clock };
  private running = false;
  private control: Promise<void> = Promise.resolve();
  private frames: Promise<void> = Promise.resolve();
  private busy = 0;
  private keepTimer: unknown = undefined;
  private lastMeta: Meta | undefined;
  private readonly off: () => void;
  readonly stats: FrameStats = { published: 0, dropped: 0, reencoded: 0, oversize: 0, keepalive: 0, errors: 0, ignored: 0 };

  constructor(opts: FrameLoopOptions) {
    this.o = { maxBytes: FRAME_CAP_BYTES, keepAliveMs: KEEPALIVE_MS, ...opts, clock: opts.clock ?? systemClock };
    this.off = this.o.cdp.on("Page.screencastFrame", (p) => {
      this.busy++;
      // Never let one frame's failure poison the chain: later frames and the keep-alive run on it.
      this.frames = this.frames.then(() => this.onFrame(p)).catch(() => {
        this.stats.errors++;
      }).finally(() => this.busy--);
    });
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** Starts or stops the screencast; wire WatchTracker.onChange here. Calls are applied in order. */
  setActive(active: boolean): Promise<void> {
    this.control = this.control.then(async () => {
      if (active === this.running) return;
      this.running = active;
      if (active) {
        await this.o.cdp.send("Page.startScreencast", { ...SCREENCAST_PARAMS });
        this.armKeepAlive();
      } else {
        this.disarmKeepAlive();
        await this.o.cdp.send("Page.stopScreencast", {});
      }
    }).catch(() => {
      this.stats.errors++;
    });
    return this.control;
  }

  /** Resolves when every received frame has been handled (tests, shutdown). */
  idle(): Promise<void> {
    return this.frames;
  }

  async close(): Promise<void> {
    this.off();
    await this.setActive(false);
  }

  private async onFrame(p: Record<string, unknown>): Promise<void> {
    if (!this.running) {
      this.stats.ignored++; // no watch, no frames (a late frame after stopScreencast)
      return;
    }
    const md = (p.metadata ?? {}) as Record<string, number>;
    const meta: Meta = {
      cssW: num(md.deviceWidth), cssH: num(md.deviceHeight),
      scrollX: num(md.scrollOffsetX), scrollY: num(md.scrollOffsetY),
      ...(typeof md.timestamp === "number" ? { cdpTs: md.timestamp } : {}),
    };
    this.lastMeta = meta;
    try {
      const jpeg = Buffer.from(String(p.data ?? ""), "base64");
      await this.emit(jpeg, SCREENCAST_PARAMS.quality, meta);
    } finally {
      // Ack only after publish returned (or failed): the next frame comes only now.
      if (this.running) {
        await this.o.cdp.send("Page.screencastFrameAck", { sessionId: p.sessionId }).catch(() => {
          this.stats.errors++;
        });
      }
      this.armKeepAlive();
    }
  }

  /** Re-encodes when over the cap, then publishes; resolves after live.publish returned. */
  private async emit(jpeg: Uint8Array, quality: number, meta: Meta): Promise<void> {
    let body = jpeg;
    let q = quality;
    if (body.byteLength > this.o.maxBytes) {
      this.stats.reencoded++;
      let fit: Uint8Array | undefined;
      for (const lower of REENCODE_QUALITIES) {
        if (lower >= q) continue;
        let b: Uint8Array;
        try {
          const r = await this.o.cdp.send<{ data?: string }>("Page.captureScreenshot", { format: "jpeg", quality: lower });
          b = Buffer.from(String(r.data ?? ""), "base64");
        } catch {
          this.stats.errors++; // a failed capture: try the next lower quality
          continue;
        }
        if (b.byteLength > 0 && b.byteLength <= this.o.maxBytes) {
          fit = b;
          q = lower;
          break;
        }
      }
      if (!fit) {
        this.stats.oversize++;
        return;
      }
      body = fit;
    }
    if (!this.running) return;
    const size = jpegSize(body);
    const w = size?.w ?? Math.round(meta.cssW);
    const h = size?.h ?? Math.round(meta.cssH);
    const st = this.o.state();
    try {
      const r = await this.o.publisher.publish({
        kind: "live.frame", pane_id: this.o.paneId, body_type: "image/jpeg",
        t_ms: Math.round(this.o.paneClock()),
        ...(meta.cdpTs !== undefined ? { cdp_ts: meta.cdpTs } : {}),
        profile: "full", source: "cdp", w, h, css_w: meta.cssW, css_h: meta.cssH,
        scale: meta.cssW > 0 ? w / meta.cssW : 1, scroll_x: meta.scrollX, scroll_y: meta.scrollY,
        quality: q, step: st.step, masked: 0, lease: { state: st.lease.state, holder: st.lease.holder },
      }, body);
      if (r.dropped) this.stats.dropped++;
      else this.stats.published++;
    } catch {
      this.stats.errors++;
    }
  }

  private armKeepAlive(): void {
    this.disarmKeepAlive();
    if (!this.running) return;
    this.keepTimer = this.o.clock.setTimeout(() => {
      this.keepTimer = undefined;
      this.frames = this.frames.then(() => this.keepAlive()).catch(() => {
        this.stats.errors++;
      });
    }, this.o.keepAliveMs);
  }

  private disarmKeepAlive(): void {
    if (this.keepTimer !== undefined) this.o.clock.clearTimeout(this.keepTimer);
    this.keepTimer = undefined;
  }

  /** A page that never repaints gets one captured frame every keepAliveMs. */
  private async keepAlive(): Promise<void> {
    if (!this.running) return;
    if (this.keepTimer !== undefined || this.busy > 0) return; // a real frame came meanwhile
    try {
      let meta = this.lastMeta;
      if (!meta) {
        const m = await this.o.cdp.send<{ cssVisualViewport?: Record<string, number> }>("Page.getLayoutMetrics", {});
        const v = m.cssVisualViewport ?? {};
        meta = { cssW: num(v.clientWidth), cssH: num(v.clientHeight), scrollX: num(v.pageX), scrollY: num(v.pageY) };
      }
      const r = await this.o.cdp.send<{ data?: string }>("Page.captureScreenshot",
        { format: "jpeg", quality: SCREENCAST_PARAMS.quality });
      this.stats.keepalive++;
      const { cdpTs: _drop, ...noTs } = meta;
      await this.emit(Buffer.from(String(r.data ?? ""), "base64"), SCREENCAST_PARAMS.quality, noTs);
    } catch {
      this.stats.errors++;
    } finally {
      this.armKeepAlive();
    }
  }
}

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

/** Reads the pixel size from a JPEG SOF marker; undefined when not found. */
export function jpegSize(b: Uint8Array): { w: number; h: number } | undefined {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return undefined;
  let i = 2;
  while (i + 3 < b.length) {
    if (b[i] !== 0xff) return undefined;
    const m = b[i + 1]!;
    if (m === 0xff) {
      i++;
      continue;
    }
    if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
      i += 2;
      continue;
    }
    const len = (b[i + 2]! << 8) | b[i + 3]!;
    const sof = m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc;
    if (sof && i + 8 < b.length) return { h: (b[i + 5]! << 8) | b[i + 6]!, w: (b[i + 7]! << 8) | b[i + 8]! };
    if (m === 0xda || len < 2) return undefined;
    i += 2 + len;
  }
  return undefined;
}
