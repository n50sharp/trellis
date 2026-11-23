// @trellis/canvas overlay scheduler (docs/spec/05-design.md section 10.3;
// specs/008-app-control-slice design decision 11).
// Plain ES module, no DOM access, no dependencies.
//
// Drawing rules (design 10.3):
// - Draw an item on the first frame with t_ms >= item.t_ms
// - Click ripple: 600 ms
// - Type bubble: active until the next action
// - Scroll arrow: 800 ms
// - Nav toast: 3000 ms
// - Lock badge: active while result === "waiting"
// - Agent cursor: eases from previous point to new point over 250 ms

export const RIPPLE_DURATION_MS = 600;
export const CURSOR_EASE_MS = 250;
export const SCROLL_ARROW_DURATION_MS = 800;
export const NAV_TOAST_DURATION_MS = 3000;
export const MASKED_PREVIEW_TEXT = "••••";

function easeOutCubic(t) {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

function anchorPoint(item) {
  if (item.point && typeof item.point.x === "number" && typeof item.point.y === "number") {
    return { x: item.point.x, y: item.point.y };
  }
  if (item.box && typeof item.box.x === "number" && typeof item.box.y === "number") {
    return {
      x: item.box.x + (item.box.w ?? 0) / 2,
      y: item.box.y + (item.box.h ?? 0) / 2,
    };
  }
  return null;
}

function pointInBox(x, y, box, pad = 0) {
  return (
    x >= box.x - pad &&
    x <= box.x + box.w + pad &&
    y >= box.y - pad &&
    y <= box.y + box.h + pad
  );
}

function pointNear(x, y, px, py, radius = 24) {
  const dx = x - px;
  const dy = y - py;
  return dx * dx + dy * dy <= radius * radius;
}

/**
 * Schedules live.overlay items against arriving frame t_ms and animation clock.
 */
export class OverlayScheduler {
  #rippleMs;
  #cursorEaseMs;
  #scrollArrowMs;
  #navToastMs;
  #seq = 0;
  #pending = [];
  #lastFrameTMso = null;
  #lastNowMs = null;
  #actionsByEventId = new Map();
  #pendingUpdates = new Map();
  #ripples = [];
  #typeBubble = null;
  #locks = new Map();
  #scrollArrow = null;
  #navToast = null;
  #dialog = null;
  #lease = null;
  #cursor = null;

  constructor(options = {}) {
    this.#rippleMs = options.rippleMs ?? RIPPLE_DURATION_MS;
    this.#cursorEaseMs = options.cursorEaseMs ?? CURSOR_EASE_MS;
    this.#scrollArrowMs = options.scrollArrowMs ?? SCROLL_ARROW_DURATION_MS;
    this.#navToastMs = options.navToastMs ?? NAV_TOAST_DURATION_MS;
  }

  /** Queue an overlay item. Drawn on the first frame with t_ms >= item.t_ms. */
  push(item) {
    if (!item || typeof item !== "object") {
      throw new TypeError("overlay item must be an object");
    }
    const tMs = typeof item.t_ms === "number" ? item.t_ms : 0;
    this.#pending.push({ item, tMs, order: this.#seq++ });
    this.#pending.sort((a, b) => a.tMs - b.tMs || a.order - b.order);
  }

  /**
   * Advance the frame clock to `frameTMso`, activating all pending items with `item.t_ms <= frameTMso`.
   * `nowMs` is the animation clock (defaults to `frameTMso` for deterministic/replay use).
   */
  onFrame(frameTMso, nowMs = frameTMso) {
    this.#lastFrameTMso = frameTMso;
    this.#lastNowMs = nowMs;

    const due = [];
    const later = [];
    for (const entry of this.#pending) {
      if (entry.tMs <= frameTMso) {
        due.push(entry.item);
      } else {
        later.push(entry);
      }
    }
    this.#pending = later;

    for (const item of due) {
      this.#activate(item, nowMs);
    }

    this.#prune(nowMs);
    return this.stateAt(nowMs);
  }

  /** Return the active overlay primitives at `nowMs`. */
  stateAt(nowMs = this.#lastNowMs ?? 0) {
    this.#lastNowMs = nowMs;
    this.#prune(nowMs);

    const ripples = this.#ripples
      .filter((r) => nowMs >= r.startedAt && nowMs - r.startedAt < r.durationMs)
      .map((r) => ({
        event_id: r.event_id,
        step: r.step,
        x: r.x,
        y: r.y,
        box: r.box,
        label: r.label,
        progress: (nowMs - r.startedAt) / r.durationMs,
      }));

    const locks = Array.from(this.#locks.values()).map((l) => ({ ...l }));

    const scrollArrow =
      this.#scrollArrow && nowMs - this.#scrollArrow.startedAt < this.#scrollArrow.durationMs
        ? {
            ...this.#scrollArrow,
            progress: Math.max(0, (nowMs - this.#scrollArrow.startedAt) / this.#scrollArrow.durationMs),
          }
        : null;

    const navToast =
      this.#navToast && nowMs - this.#navToast.startedAt < this.#navToast.durationMs
        ? {
            ...this.#navToast,
            progress: Math.max(0, (nowMs - this.#navToast.startedAt) / this.#navToast.durationMs),
          }
        : null;

    const cursor = this.#computeCursor(nowMs);

    return {
      frameTMso: this.#lastFrameTMso,
      nowMs,
      ripples,
      typeBubble: this.#typeBubble ? { ...this.#typeBubble } : null,
      locks,
      scrollArrow,
      navToast,
      dialog: this.#dialog ? { ...this.#dialog } : null,
      lease: this.#lease ? { ...this.#lease } : null,
      cursor,
      pendingCount: this.#pending.length,
    };
  }

  /** Hit-test CSS coordinates `(x, y)` against visible overlay items so clicking selects a step. */
  hitTest(x, y, nowMs = this.#lastNowMs ?? 0) {
    const state = this.stateAt(nowMs);

    for (let i = state.locks.length - 1; i >= 0; i--) {
      const lock = state.locks[i];
      if (lock.box && pointInBox(x, y, lock.box, 4)) {
        return { step: lock.step, event_id: lock.event_id, kind: "lock" };
      }
      if (lock.point && pointNear(x, y, lock.point.x, lock.point.y, 28)) {
        return { step: lock.step, event_id: lock.event_id, kind: "lock" };
      }
    }

    if (state.typeBubble) {
      const b = state.typeBubble;
      if (b.box && pointInBox(x, y, b.box, 4)) {
        return { step: b.step, event_id: b.event_id, kind: "type" };
      }
      if (b.point && pointNear(x, y, b.point.x, b.point.y, 28)) {
        return { step: b.step, event_id: b.event_id, kind: "type" };
      }
    }

    for (let i = state.ripples.length - 1; i >= 0; i--) {
      const r = state.ripples[i];
      if (r.box && pointInBox(x, y, r.box, 4)) {
        return { step: r.step, event_id: r.event_id, kind: "click" };
      }
      if (pointNear(x, y, r.x, r.y, 28)) {
        return { step: r.step, event_id: r.event_id, kind: "click" };
      }
    }

    return null;
  }

  /** Clear all scheduled and active overlay state. */
  clear() {
    this.#pending = [];
    this.#actionsByEventId.clear();
    this.#pendingUpdates.clear();
    this.#ripples = [];
    this.#typeBubble = null;
    this.#locks.clear();
    this.#scrollArrow = null;
    this.#navToast = null;
    this.#dialog = null;
    this.#cursor = null;
  }

  #activate(item, nowMs) {
    switch (item.item) {
      case "action":
        this.#activateAction(item, nowMs);
        break;
      case "action_update":
        this.#activateActionUpdate(item, nowMs);
        break;
      case "nav":
        this.#navToast = {
          origin: item.origin ?? "",
          path: item.path ?? "/",
          title: item.title ?? "",
          startedAt: nowMs,
          durationMs: this.#navToastMs,
        };
        break;
      case "dialog":
        this.#dialog = {
          type: item.type ?? "alert",
          message: item.message ?? "",
          startedAt: nowMs,
        };
        break;
      case "lease":
        this.#lease = {
          state: item.state,
          holder: item.holder ?? "",
          lease_id: item.lease_id ?? null,
          event_id: item.event_id ?? null,
          t_ms: item.t_ms,
        };
        if (item.state !== "agent" && this.#cursor) {
          this.#cursor.visible = false;
        }
        break;
      default:
        break;
    }
  }

  #activateAction(rawItem, nowMs) {
    const pendingUpdate = rawItem.event_id ? this.#pendingUpdates.get(rawItem.event_id) : null;
    if (pendingUpdate) {
      this.#pendingUpdates.delete(rawItem.event_id);
    }

    const item = pendingUpdate
      ? {
          ...rawItem,
          result: pendingUpdate.result ?? rawItem.result,
          approval_state: pendingUpdate.approval_state ?? rawItem.approval_state,
          after_hash: pendingUpdate.after_hash ?? rawItem.after_hash,
        }
      : rawItem;

    // A new action ends any prior type bubble ("type bubble until the next action").
    this.#typeBubble = null;
    this.#dialog = null;

    if (item.event_id) {
      this.#actionsByEventId.set(item.event_id, item);
    }

    const point = anchorPoint(item);
    const isAgent = typeof item.actor === "string" && item.actor.startsWith("agent");
    if (isAgent && point) {
      const current = this.#computeCursor(nowMs);
      const from = current ? { x: current.x, y: current.y } : { ...point };
      this.#cursor = {
        from,
        to: { ...point },
        startedAt: nowMs,
        durationMs: this.#cursorEaseMs,
        step: item.step,
        event_id: item.event_id ?? "",
        visible: true,
      };
    }

    if (item.result === "waiting" && item.event_id) {
      this.#locks.set(item.event_id, {
        event_id: item.event_id,
        step: item.step,
        point,
        box: item.box ?? null,
        label: item.label ?? null,
        summary: item.summary ?? "",
        approval_request_id: item.approval_request_id ?? null,
        startedAt: nowMs,
      });
      return;
    }

    if (item.kind === "click" && point) {
      this.#ripples.push({
        event_id: item.event_id ?? "",
        step: item.step,
        x: point.x,
        y: point.y,
        box: item.box ?? null,
        label: item.label ?? null,
        startedAt: nowMs,
        durationMs: this.#rippleMs,
      });
    } else if (item.kind === "type") {
      const text = item.secret
        ? MASKED_PREVIEW_TEXT
        : typeof item.text_preview === "string" && item.text_preview.length > 0
          ? item.text_preview
          : typeof item.chars === "number"
            ? `${item.chars} ${item.chars === 1 ? "char" : "chars"}`
            : "";
      this.#typeBubble = {
        event_id: item.event_id ?? "",
        step: item.step,
        text,
        secret: Boolean(item.secret),
        point,
        box: item.box ?? null,
        label: item.label ?? null,
        startedAt: nowMs,
      };
    } else if (item.kind === "scroll" && item.scroll) {
      this.#scrollArrow = {
        event_id: item.event_id ?? "",
        step: item.step,
        dx: item.scroll.dx,
        dy: item.scroll.dy,
        point,
        startedAt: nowMs,
        durationMs: this.#scrollArrowMs,
      };
    }
  }

  #activateActionUpdate(update, nowMs) {
    if (!update.event_id) return;
    const existing = this.#actionsByEventId.get(update.event_id);
    if (!existing) {
      this.#pendingUpdates.set(update.event_id, update);
      return;
    }

    const wasWaiting = existing.result === "waiting";
    existing.result = update.result;
    if (update.approval_state !== undefined) existing.approval_state = update.approval_state;
    if (update.after_hash !== undefined) existing.after_hash = update.after_hash;

    if (update.result === "waiting") {
      const point = anchorPoint(existing);
      this.#locks.set(update.event_id, {
        event_id: update.event_id,
        step: existing.step,
        point,
        box: existing.box ?? null,
        label: existing.label ?? null,
        summary: existing.summary ?? "",
        approval_request_id: existing.approval_request_id ?? null,
        startedAt: nowMs,
      });
      return;
    }

    this.#locks.delete(update.event_id);
    if (wasWaiting && update.result === "ok" && existing.kind === "click") {
      const point = anchorPoint(existing);
      if (point) {
        this.#ripples.push({
          event_id: existing.event_id,
          step: existing.step,
          x: point.x,
          y: point.y,
          box: existing.box ?? null,
          label: existing.label ?? null,
          startedAt: nowMs,
          durationMs: this.#rippleMs,
        });
      }
    }
  }

  #computeCursor(nowMs) {
    if (!this.#cursor || !this.#cursor.visible) return null;
    const rawT =
      this.#cursor.durationMs <= 0 ? 1 : (nowMs - this.#cursor.startedAt) / this.#cursor.durationMs;
    const progress = Math.max(0, Math.min(1, rawT));
    const eased = easeOutCubic(progress);
    return {
      visible: true,
      x: this.#cursor.from.x + (this.#cursor.to.x - this.#cursor.from.x) * eased,
      y: this.#cursor.from.y + (this.#cursor.to.y - this.#cursor.from.y) * eased,
      from: { ...this.#cursor.from },
      to: { ...this.#cursor.to },
      progress,
      step: this.#cursor.step,
      event_id: this.#cursor.event_id,
    };
  }

  #prune(nowMs) {
    this.#ripples = this.#ripples.filter((r) => nowMs - r.startedAt < r.durationMs);
    if (this.#scrollArrow && nowMs - this.#scrollArrow.startedAt >= this.#scrollArrow.durationMs) {
      this.#scrollArrow = null;
    }
    if (this.#navToast && nowMs - this.#navToast.startedAt >= this.#navToast.durationMs) {
      this.#navToast = null;
    }
  }
}
