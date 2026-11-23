// @trellis/canvas step list model (docs/spec/05-design.md section 10.3;
// specs/008-app-control-slice design decision 11).
// Plain ES module, no DOM access, no dependencies.
// Formats plain-words numbered steps ('3. Typed 5 characters into Search'),
// tracks tier and result, masks secret previews as '••••', and updates by event_id.

export const MASKED_TEXT = "••••";

/** Return the safe preview string for a step: '••••' when secret, else truncated text_preview. */
export function maskTextPreview(item) {
  if (!item) return "";
  if (item.secret) return MASKED_TEXT;
  if (typeof item.text_preview !== "string") return "";
  return item.text_preview.slice(0, 80);
}

/**
 * Extract a concise target name from an accessible label like `searchbox "Search"` or `button "Delete order"`.
 */
export function extractTargetName(label) {
  if (typeof label !== "string") return "";
  const trimmed = label.trim();
  if (!trimmed) return "";
  const quoted = /^[a-zA-Z_-]+\s+"([^"]+)"$/.exec(trimmed) || /^[a-zA-Z_-]+\s+'([^']+)'$/.exec(trimmed);
  if (quoted) return quoted[1];
  return trimmed;
}

function charCountText(count) {
  return `${count} ${count === 1 ? "character" : "characters"}`;
}

function scrollDirection(scroll) {
  if (!scroll || typeof scroll !== "object") return "";
  const dx = Number(scroll.dx || 0);
  const dy = Number(scroll.dy || 0);
  if (Math.abs(dy) >= Math.abs(dx)) {
    if (dy > 0) return "down";
    if (dy < 0) return "up";
  }
  if (dx > 0) return "right";
  if (dx < 0) return "left";
  return "";
}

/**
 * Format a plain-words numbered step label (e.g. '3. Typed 5 characters into Search').
 */
export function formatStepText(item) {
  const prefix = typeof item.step === "number" ? `${item.step}. ` : "";
  const target = extractTargetName(item.label);

  let body;
  switch (item.kind) {
    case "type": {
      let amount;
      if (typeof item.chars === "number") {
        amount = charCountText(item.chars);
      } else if (item.secret) {
        amount = MASKED_TEXT;
      } else if (typeof item.text_preview === "string" && item.text_preview.length > 0) {
        amount = charCountText(item.text_preview.length);
      } else {
        amount = "text";
      }
      body = target ? `Typed ${amount} into ${target}` : `Typed ${amount}`;
      break;
    }
    case "click": {
      if (target) {
        body = `Clicked ${target}`;
      } else if (item.point && typeof item.point.x === "number" && typeof item.point.y === "number") {
        body = `Clicked (${Math.round(item.point.x)}, ${Math.round(item.point.y)})`;
      } else {
        body = "Clicked";
      }
      break;
    }
    case "key": {
      const keyName = !item.secret && item.text_preview ? item.text_preview : item.summary || "key";
      body = target ? `Pressed ${keyName} on ${target}` : `Pressed ${keyName}`;
      break;
    }
    case "scroll": {
      const dir = scrollDirection(item.scroll);
      body = dir ? `Scrolled ${dir}` : "Scrolled";
      break;
    }
    case "navigate": {
      const dest = target || item.summary || "page";
      body = dest.startsWith("Navigated") ? dest : `Navigated to ${dest}`;
      break;
    }
    case "select": {
      const val = !item.secret && item.text_preview ? item.text_preview : "option";
      body = target ? `Selected ${val} in ${target}` : `Selected ${val}`;
      break;
    }
    case "page_tool": {
      body = target ? `Ran tool ${target}` : item.summary || "Ran page tool";
      break;
    }
    case "wait": {
      body = item.summary ? `Waited: ${item.summary}` : "Waited";
      break;
    }
    case "screenshot": {
      body = "Took screenshot";
      break;
    }
    default: {
      body = item.summary || item.kind || "Action";
      break;
    }
  }

  return `${prefix}${body}`;
}

/**
 * Step list model keyed by `event_id`, ordered by `step` ascending.
 */
export class StepListModel {
  #stepsByEventId = new Map();
  #pendingUpdates = new Map();
  #selectedStep = null;

  get selectedStep() {
    return this.#selectedStep;
  }

  /** Select a step number (or null to clear selection). */
  selectStep(step) {
    this.#selectedStep = step === undefined ? null : step;
    return this.#selectedStep;
  }

  /**
   * Apply a `live.overlay` `action` / `action_update` or a `pane_action` ledger event.
   */
  apply(item) {
    if (!item || typeof item !== "object") return null;

    if (item.item === "action_update" || typeof item.update_of === "string") {
      const targetId = item.update_of ?? item.event_id;
      if (!targetId) return null;
      const existing = this.#stepsByEventId.get(targetId);
      if (!existing) {
        this.#pendingUpdates.set(targetId, item);
        return null;
      }
      this.#mergeUpdate(existing, item);
      return { ...existing };
    }

    if (item.item !== undefined && item.item !== "action") {
      return null;
    }

    const eventId = item.event_id;
    if (!eventId) return null;

    const existing = this.#stepsByEventId.get(eventId);
    const record = existing
      ? {
          ...existing,
          ...item,
          text_preview: maskTextPreview(item),
          text: formatStepText(item),
        }
      : {
          event_id: eventId,
          step: item.step,
          t_ms: item.t_ms,
          actor: item.actor,
          kind: item.kind,
          tier: item.tier,
          result: item.result,
          approval_state: item.approval_state ?? (item.result === "waiting" ? "pending" : undefined),
          approval_request_id: item.approval_request_id,
          irreversible: Boolean(item.irreversible),
          secret: Boolean(item.secret),
          label: item.label,
          summary: item.summary ?? "",
          chars: item.chars,
          point: item.point,
          box: item.box,
          scroll: item.scroll,
          after_hash: item.after_hash,
          text_preview: maskTextPreview(item),
          text: formatStepText(item),
        };

    const pending = this.#pendingUpdates.get(eventId);
    if (pending) {
      this.#pendingUpdates.delete(eventId);
      this.#mergeUpdate(record, pending);
    }

    this.#stepsByEventId.set(eventId, record);
    return { ...record };
  }

  /** Return all steps sorted by step number ascending (then t_ms). */
  steps() {
    return Array.from(this.#stepsByEventId.values())
      .sort((a, b) => (a.step ?? 0) - (b.step ?? 0) || (a.t_ms ?? 0) - (b.t_ms ?? 0))
      .map((s) => ({ ...s }));
  }

  /** Look up one step by `event_id`. */
  getByEventId(eventId) {
    const entry = this.#stepsByEventId.get(eventId);
    return entry ? { ...entry } : null;
  }

  /** Look up one step by `step` number. */
  getByStep(step) {
    for (const entry of this.#stepsByEventId.values()) {
      if (entry.step === step) return { ...entry };
    }
    return null;
  }

  /** Return steps currently waiting for approval. */
  pendingApprovals() {
    return this.steps().filter((s) => s.result === "waiting");
  }

  /** Clear all steps and selection. */
  clear() {
    this.#stepsByEventId.clear();
    this.#pendingUpdates.clear();
    this.#selectedStep = null;
  }

  #mergeUpdate(record, update) {
    if (update.result !== undefined) record.result = update.result;
    if (update.approval_state !== undefined) record.approval_state = update.approval_state;
    if (update.after_hash !== undefined) record.after_hash = update.after_hash;
    if (update.t_ms !== undefined) record.t_ms = update.t_ms;
  }
}
