// Per-viewer framed live stream queue (newest frame wins) and live.watch renewal loop
// (specs/008-app-control-slice design decisions 5, 6; docs/spec/05-design.md 10.4, 10.7).

import { randomBytes } from "node:crypto";
import type http from "node:http";

import { encodeFrameMessage } from "../../static/lib/stream-parser.mjs";
import type { CoreBridge, LiveMessage, WatchProfile } from "./types.ts";

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const MAX_CONTROL_QUEUE = 256;

/** Generate a 26-char Crockford base32 ULID for viewer_id. */
export function generateUlid(nowMs = Date.now()): string {
  const chars = new Array<string>(26);
  let t = Math.max(0, Math.floor(nowMs));
  for (let i = 9; i >= 0; i--) {
    chars[i] = CROCKFORD[t % 32];
    t = Math.floor(t / 32);
  }
  const rand = randomBytes(10);
  let bits = 0;
  let acc = 0;
  let idx = 10;
  for (const b of rand) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5 && idx < 26) {
      bits -= 5;
      chars[idx++] = CROCKFORD[(acc >>> bits) & 31];
    }
  }
  while (idx < 26) {
    chars[idx++] = "0";
  }
  return chars.join("");
}

/**
 * Per-viewer backpressure-aware framed writer where control/overlay items stay ordered
 * and at most one pending frame is queued (newest frame wins).
 */
export class FrameQueue {
  readonly #res: http.ServerResponse;
  readonly #controlQueue: Uint8Array[] = [];
  #pendingFrame: Uint8Array | null = null;
  #waitingDrain = false;
  #closed = false;

  constructor(res: http.ServerResponse) {
    this.#res = res;
  }

  pushFrame(header: Record<string, unknown>, body: Uint8Array): void {
    if (this.#closed || this.#res.destroyed || this.#res.writableEnded) return;
    this.#pendingFrame = encodeFrameMessage(header, body);
    this.#pump();
  }

  pushOverlay(header: Record<string, unknown>): void {
    if (this.#closed || this.#res.destroyed || this.#res.writableEnded) return;
    const encoded = encodeFrameMessage(header, new Uint8Array(0));
    if (this.#controlQueue.length >= MAX_CONTROL_QUEUE) {
      this.#controlQueue.shift();
    }
    this.#controlQueue.push(encoded);
    this.#pump();
  }

  pushWithheld(header: Record<string, unknown>): void {
    if (this.#closed || this.#res.destroyed || this.#res.writableEnded) return;
    // Withheld replaces any pending unmasked frame.
    this.#pendingFrame = null;
    const encoded = encodeFrameMessage(header, new Uint8Array(0));
    if (this.#controlQueue.length >= MAX_CONTROL_QUEUE) {
      this.#controlQueue.shift();
    }
    this.#controlQueue.push(encoded);
    this.#pump();
  }

  close(): void {
    this.#closed = true;
    this.#controlQueue.length = 0;
    this.#pendingFrame = null;
  }

  #pump(): void {
    if (this.#closed || this.#waitingDrain || this.#res.destroyed || this.#res.writableEnded) {
      return;
    }

    while (this.#controlQueue.length > 0 || this.#pendingFrame !== null) {
      const next =
        this.#controlQueue.length > 0 ? this.#controlQueue.shift()! : this.#takePendingFrame()!;
      const ok = this.#res.write(next);
      if (!ok) {
        this.#waitingDrain = true;
        this.#res.once("drain", () => {
          this.#waitingDrain = false;
          this.#pump();
        });
        return;
      }
    }
  }

  #takePendingFrame(): Uint8Array | null {
    const f = this.#pendingFrame;
    this.#pendingFrame = null;
    return f;
  }
}

export interface ViewerSession {
  readonly nodeId: string;
  readonly paneId: string;
  readonly viewerId: string;
  deliver(msg: LiveMessage): void;
  close(): void;
}

export class ViewerRegistry {
  readonly #sessions = new Set<ViewerSession>();

  get size(): number {
    return this.#sessions.size;
  }

  openStream(opts: {
    nodeId: string;
    paneId: string;
    profile: WatchProfile;
    req: http.IncomingMessage;
    res: http.ServerResponse;
    core: CoreBridge;
    watchIntervalMs: number;
    watchTtlMs: number;
    onError?: (err: Error) => void;
    /** D66: true once the pane is known (a frame or overlay for it was seen). Needed with unknownPaneGraceMs. */
    knownPane?: () => boolean;
    /** D66: a pane nobody has heard of gets this long to show a frame or overlay, then the stream ends with pane_closed. */
    unknownPaneGraceMs?: number;
    /** D92: the newest frame of the pane, sent to this stream as soon as it is open (a page that comes after the last frame). */
    latestFrame?: () => LiveMessage | undefined;
    /** D92: a canvas of one machine (a minion page): frames are matched to the pane, whatever node name the address used. */
    anyNode?: boolean;
  }): ViewerSession {
    const { nodeId, paneId, profile, req, res, core, watchIntervalMs, watchTtlMs, onError, knownPane, unknownPaneGraceMs, latestFrame, anyNode } = opts;
    const viewerId = generateUlid();

    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });
    res.flushHeaders();

    const queue = new FrameQueue(res);
    let closed = false;
    let timer: NodeJS.Timeout | null = null;
    let graceTimer: NodeJS.Timeout | null = null;
    let delivered = false;

    const sendWatch = (): void => {
      if (closed) return;
      const until = new Date(Date.now() + watchTtlMs).toISOString();
      core
        .publishWatch(nodeId, {
          viewer_id: viewerId,
          pane_id: paneId,
          profile,
          until,
        })
        .catch((err) => {
          if (!closed && onError) {
            onError(err instanceof Error ? err : new Error(String(err)));
          }
        });
    };

    const close = (): void => {
      if (closed) return;
      closed = true;
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
      if (graceTimer !== null) {
        clearTimeout(graceTimer);
        graceTimer = null;
      }
      queue.close();
      this.#sessions.delete(session);
      if (!res.destroyed && !res.writableEnded) {
        res.end();
      }
    };

    const session: ViewerSession = {
      nodeId,
      paneId,
      viewerId,
      deliver(msg: LiveMessage) {
        if (closed) return;
        const msgNode = msg.from || msg.header.sender || "";
        if ((!anyNode && msgNode !== nodeId) || msg.header.pane_id !== paneId) return;
        delivered = true;

        if (msg.header.kind === "live.frame") {
          const header: Record<string, unknown> = {
            ...msg.header,
            kind: "live.frame",
            body_len: msg.body.byteLength,
          };
          queue.pushFrame(header, msg.body);
          return;
        }
        if (msg.header.kind === "live.overlay" && msg.jsonBody) {
          const closedNow = msg.jsonBody.item === "pane_closed";
          queue.pushOverlay({
            kind: "live.overlay",
            pane_id: msg.header.pane_id,
            ...(typeof msg.header.seq === "number" ? { seq: msg.header.seq } : {}),
            body_len: 0,
            overlay: msg.jsonBody,
          });
          // The app was closed: tell the viewer, then end the stream so it does not hold a connection (D66).
          if (closedNow) close();
          return;
        }
        if (msg.header.kind === "live.withheld" && msg.jsonBody) {
          queue.pushWithheld({
            ...msg.jsonBody,
            kind: "live.withheld",
            pane_id: msg.header.pane_id,
            body_len: 0,
          });
        }
      },
      close,
    };

    this.#sessions.add(session);
    req.on("close", close);
    res.on("close", close);
    res.on("error", close);

    const first = latestFrame?.();
    if (first) session.deliver(first);

    sendWatch();
    timer = setInterval(sendWatch, watchIntervalMs);
    timer.unref?.();

    if (knownPane && unknownPaneGraceMs !== undefined && unknownPaneGraceMs >= 0 && !knownPane()) {
      graceTimer = setTimeout(() => {
        graceTimer = null;
        if (closed || delivered || knownPane()) return;
        queue.pushOverlay({ kind: "live.overlay", pane_id: paneId, body_len: 0, overlay: { item: "pane_closed", reason: "unknown_pane" } });
        close();
      }, unknownPaneGraceMs);
      graceTimer.unref?.();
    }

    return session;
  }

  broadcast(msg: LiveMessage): void {
    for (const s of this.#sessions) {
      s.deliver(msg);
    }
  }

  closeAll(): void {
    for (const s of [...this.#sessions]) {
      s.close();
    }
  }
}
