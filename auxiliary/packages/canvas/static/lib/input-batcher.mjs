// @trellis/canvas human input batcher (docs/spec/05-design.md section 10.6;
// specs/008-app-control-slice design decision 5).
// Plain ES module, no DOM access, no dependencies.
// Maps canvas px to CSS px from css_w and css_h, computes CDP modifier bitmask,
// coalesces mouse moves to 30/s, caps batches at 64 events / 8 KB, flushes every 50 ms.

export const CDP_MODS = Object.freeze({
  ALT: 1,
  CTRL: 2,
  META: 4,
  SHIFT: 8,
});

export const MAX_BATCH_EVENTS = 64;
export const MAX_BATCH_BYTES = 8192;
export const MAX_TEXT_EVENT_BYTES = 4096;
export const FLUSH_INTERVAL_MS = 50;
export const MOVE_MAX_HZ = 30;

const utf8Encoder = new TextEncoder();

/** Compute CDP modifier bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8. */
export function cdpMods(mods = {}) {
  if (typeof mods === "number") return mods & 0x0f;
  return (
    (mods.altKey ? CDP_MODS.ALT : 0) |
    (mods.ctrlKey ? CDP_MODS.CTRL : 0) |
    (mods.metaKey ? CDP_MODS.META : 0) |
    (mods.shiftKey ? CDP_MODS.SHIFT : 0)
  );
}

/** Map DOM MouseEvent.button (0/1/2) or name to live.input button string. */
export function mouseButton(button) {
  if (button === "left" || button === "middle" || button === "right") return button;
  if (button === 1) return "middle";
  if (button === 2) return "right";
  return "left";
}

/** Map canvas pixel coordinates `(canvasX, canvasY)` to viewport CSS pixels `[0..cssW, 0..cssH]`. */
export function canvasToCss(canvasX, canvasY, canvasW, canvasH, cssW, cssH) {
  if (canvasW <= 0 || canvasH <= 0 || cssW <= 0 || cssH <= 0) {
    return { x: 0, y: 0 };
  }
  const rawX = (canvasX / canvasW) * cssW;
  const rawY = (canvasY / canvasH) * cssH;
  const x = Math.round(Math.max(0, Math.min(cssW, rawX)) * 100) / 100;
  const y = Math.round(Math.max(0, Math.min(cssH, rawY)) * 100) / 100;
  return { x, y };
}

/** Split text into strings each at most `maxBytes` UTF-8 bytes without breaking surrogate pairs. */
export function splitTextByUtf8Bytes(text, maxBytes = MAX_TEXT_EVENT_BYTES) {
  if (typeof text !== "string" || text.length === 0) return [];
  if (utf8Encoder.encode(text).byteLength <= maxBytes) return [text];

  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = start;
    let bytes = 0;
    while (end < text.length) {
      const cp = text.codePointAt(end);
      const charLen = cp > 0xffff ? 2 : 1;
      const charBytes = cp <= 0x7f ? 1 : cp <= 0x7ff ? 2 : cp <= 0xffff ? 3 : 4;
      if (bytes + charBytes > maxBytes) break;
      bytes += charBytes;
      end += charLen;
    }
    if (end === start) {
      throw new RangeError(`single character exceeds maxBytes (${maxBytes})`);
    }
    chunks.push(text.slice(start, end));
    start = end;
  }
  return chunks;
}

const VALID_TYPES = new Set(["move", "down", "up", "wheel", "key_down", "key_up", "text", "tap"]);

/**
 * Batches live.input events with move coalescing (30/s), 64 events / 8 KB limits, and 50 ms flush timer.
 */
export class InputBatcher {
  #paneId;
  #leaseId;
  #login;
  #seq;
  #onBatch;
  #flushIntervalMs;
  #maxEvents;
  #maxBytes;
  #minMoveIntervalMs;
  #now;
  #setTimer;
  #clearTimer;
  #queue = [];
  #pendingMove = null;
  #lastMoveQueuedAt = null;
  #timerId = null;

  constructor(options = {}) {
    if (typeof options.onBatch !== "function") {
      throw new TypeError("InputBatcher requires an onBatch callback");
    }
    this.#paneId = options.paneId ?? "";
    this.#leaseId = options.leaseId ?? "";
    this.#login = options.login;
    this.#seq = options.startSeq ?? 1;
    this.#onBatch = options.onBatch;
    this.#flushIntervalMs = options.flushIntervalMs ?? FLUSH_INTERVAL_MS;
    this.#maxEvents = options.maxEvents ?? MAX_BATCH_EVENTS;
    this.#maxBytes = options.maxBytes ?? MAX_BATCH_BYTES;
    const moveMaxHz = options.moveMaxHz ?? MOVE_MAX_HZ;
    this.#minMoveIntervalMs = moveMaxHz > 0 ? 1000 / moveMaxHz : 0;
    this.#now = options.now ?? (() => Date.now());
    this.#setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.#clearTimer = options.clearTimer ?? ((id) => clearTimeout(id));
  }

  /** Current pending event count (queued + deferred move). */
  get pendingCount() {
    return this.#queue.length + (this.#pendingMove ? 1 : 0);
  }

  /** Next batch sequence number. */
  get nextSeq() {
    return this.#seq;
  }

  /** Update pane/lease metadata. */
  setLease({ paneId, leaseId, login } = {}) {
    if (paneId !== undefined) this.#paneId = paneId;
    if (leaseId !== undefined) this.#leaseId = leaseId;
    if (login !== undefined) this.#login = login;
  }

  /** Push one `live.input` event into the batcher. */
  push(event) {
    if (!event || typeof event !== "object" || !VALID_TYPES.has(event.type)) {
      throw new TypeError(`unsupported input event type: ${event?.type}`);
    }
    const nowMs = this.#now();

    if (event.type === "move") {
      const last = this.#queue.length > 0 ? this.#queue[this.#queue.length - 1] : null;
      if (last && last.type === "move") {
        // Coalesce consecutive moves already at the tail of the queue.
        this.#queue[this.#queue.length - 1] = event;
        this.#pendingMove = null;
        this.#lastMoveQueuedAt = nowMs;
      } else if (
        this.#lastMoveQueuedAt !== null &&
        nowMs - this.#lastMoveQueuedAt < this.#minMoveIntervalMs
      ) {
        this.#pendingMove = event;
      } else {
        // The newer sample supersedes any parked move; emitting the parked one later would
        // move the pointer backwards (10.6 coalescing keeps the newest sample).
        this.#pendingMove = null;
        this.#enqueue(event);
        this.#lastMoveQueuedAt = nowMs;
      }
      this.#ensureTimer();
      return;
    }

    // Flush any deferred move before a discrete pointer/key event so position stays accurate.
    if (this.#pendingMove) {
      this.#enqueue(this.#pendingMove);
      this.#pendingMove = null;
      this.#lastMoveQueuedAt = nowMs;
    }

    if (event.type === "text") {
      const parts = splitTextByUtf8Bytes(event.text, MAX_TEXT_EVENT_BYTES);
      for (const part of parts) {
        this.#enqueue({ type: "text", text: part });
      }
    } else {
      this.#enqueue(event);
    }

    this.#ensureTimer();
  }

  /** Flush queued events (and any due coalesced move) via `onBatch`. Returns emitted batch count. */
  flush() {
    this.#cancelTimer();
    const nowMs = this.#now();

    if (
      this.#pendingMove &&
      (this.#lastMoveQueuedAt === null || nowMs - this.#lastMoveQueuedAt >= this.#minMoveIntervalMs)
    ) {
      this.#enqueue(this.#pendingMove);
      this.#pendingMove = null;
      this.#lastMoveQueuedAt = nowMs;
    }

    let emitted = 0;
    if (this.#queue.length > 0) {
      this.#emitQueue(nowMs);
      emitted += 1;
    }

    if (this.#pendingMove) {
      this.#ensureTimer();
    }
    return emitted;
  }

  /** Drop queued events and cancel any scheduled flush timer. */
  clear() {
    this.#cancelTimer();
    this.#queue = [];
    this.#pendingMove = null;
  }

  /** Alias for clear() when tearing down the viewer. */
  destroy() {
    this.clear();
  }

  #enqueue(ev) {
    if (this.#queue.length >= this.#maxEvents) {
      this.#emitQueue(this.#now());
    }
    const candidate = [...this.#queue, ev];
    if (this.#queue.length > 0 && this.#batchByteLength(candidate, this.#now()) > this.#maxBytes) {
      this.#emitQueue(this.#now());
    }
    if (this.#batchByteLength([ev], this.#now()) > this.#maxBytes) {
      throw new RangeError(`single event exceeds maxBytes (${this.#maxBytes})`);
    }
    this.#queue.push(ev);
  }

  #buildBatch(events, nowMs) {
    const batch = {
      pane_id: this.#paneId,
      lease_id: this.#leaseId,
      ...(this.#login !== undefined ? { login: this.#login } : {}),
      seq: this.#seq,
      sent_at: new Date(nowMs).toISOString(),
      events,
    };
    return batch;
  }

  #batchByteLength(events, nowMs) {
    return utf8Encoder.encode(JSON.stringify(this.#buildBatch(events, nowMs))).byteLength;
  }

  #emitQueue(nowMs) {
    if (this.#queue.length === 0) return;
    const events = this.#queue;
    this.#queue = [];
    const batch = this.#buildBatch(events, nowMs);
    this.#seq += 1;
    this.#onBatch(batch);
  }

  #ensureTimer() {
    if (this.#timerId !== null) return;
    this.#timerId = this.#setTimer(() => {
      this.#timerId = null;
      this.flush();
    }, this.#flushIntervalMs);
  }

  #cancelTimer() {
    if (this.#timerId === null) return;
    this.#clearTimer(this.#timerId);
    this.#timerId = null;
  }
}
