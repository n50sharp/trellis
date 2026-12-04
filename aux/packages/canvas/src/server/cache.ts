// In-memory cache of active panes, leases, and pane_action steps populated from verified
// live.subscribe messages (specs/008-app-control-slice design decision 11; docs/spec/05-design.md 10.2, 10.3).

import type {
  FleetNodeInfo,
  LeaseInfo,
  LiveMessage,
  PaneActionStep,
  PaneSummary,
  PendingApprovalSummary,
} from "./types.ts";

const DEFAULT_MAX_STEPS_PER_PANE = 1000;
const DEFAULT_APPROVAL_TTL_MS = 120_000;
const IRREVERSIBLE_CLASSES = ["delete", "pay", "send", "accept_terms", "submit_unknown_form"] as const;

export function inferApprovalClass(item: {
  class?: unknown;
  summary?: string;
  label?: string;
}): string {
  if (typeof item.class === "string" && item.class.trim().length > 0) {
    return item.class.trim();
  }
  const haystack = `${item.label ?? ""} ${item.summary ?? ""}`.toLowerCase();
  if (/\b(delete|remove|destroy|erase|purge)\b/.test(haystack)) return "delete";
  if (/\b(pay|purchase|checkout|charge|buy|order)\b/.test(haystack)) return "pay";
  if (/\b(send|email|post|publish|submit)\b/.test(haystack)) return "send";
  if (/\b(accept|terms|agree|consent)\b/.test(haystack)) return "accept_terms";
  return IRREVERSIBLE_CLASSES[4];
}

function inferNonPausedState(holder: string, leaseId?: string): "agent" | "human" | undefined {
  const h = holder.trim();
  if (h === "agent" || h.startsWith("agent:")) return "agent";
  if (h === "human" || h.startsWith("human:") || (h.length > 0 && h !== "paused")) return "human";
  if (leaseId) return "human";
  return undefined;
}

interface PaneRecord {
  nodeId: string;
  paneId: string;
  lease: LeaseInfo;
  hasObservedLease: boolean;
  lastNonPausedState?: "agent" | "human";
  title?: string;
  origin?: string;
  step: number;
  w?: number;
  h?: number;
  cssW?: number;
  cssH?: number;
  lastTMs?: number;
  lastSeq?: number;
  /** D92: the newest frame (header and picture), replayed to a page that opens the stream later. */
  lastFrame?: LiveMessage;
  updatedAt: string;
  stepsByEventId: Map<string, PaneActionStep>;
  stepOrder: string[];
  pendingUpdates: Map<string, Record<string, unknown>>;
  pendingApproval: PendingApprovalSummary | null;
  navError?: { code: string; message: string; url: string };
}

const MAX_CLOSED_PANES = 500;

export class PaneOverlayCache {
  readonly #maxSteps: number;
  readonly #panes = new Map<string, PaneRecord>();
  readonly #nodeNames = new Map<string, string>();
  /** Panes that said pane_closed (D66): a stream for one of these ends at once instead of waiting for frames that never come. */
  readonly #closedPanes = new Set<string>();

  constructor(options: { maxStepsPerPane?: number } = {}) {
    this.#maxSteps = options.maxStepsPerPane ?? DEFAULT_MAX_STEPS_PER_PANE;
  }

  /** Update known node_id -> display name mapping from fleet.status. */
  setFleetNodes(nodes: FleetNodeInfo[] | undefined): void {
    if (!Array.isArray(nodes)) return;
    for (const n of nodes) {
      if (!n || typeof n.node_id !== "string" || !n.node_id) continue;
      const name = typeof n.host === "string" && n.host.trim() ? n.host.trim() : n.node_id;
      this.#nodeNames.set(n.node_id, name);
    }
  }

  /** Apply one verified live.frame, live.overlay, or live.withheld message into the cache. */
  ingest(msg: LiveMessage, nowMs = Date.now()): void {
    const nodeId = msg.from || msg.header.sender || "";
    const paneId = msg.header.pane_id || "";
    if (!nodeId || !paneId) return;

    // A pane that closed (a detached browser tab) leaves the picker: pane_closed overlay item, no pane is made for it.
    if (msg.header.kind === "live.overlay" && msg.jsonBody?.item === "pane_closed") {
      const key = this.#key(nodeId, paneId);
      this.#panes.delete(key);
      this.#closedPanes.delete(key); // re-insert keeps the newest at the end
      this.#closedPanes.add(key);
      if (this.#closedPanes.size > MAX_CLOSED_PANES) {
        const oldest = this.#closedPanes.values().next().value;
        if (oldest !== undefined) this.#closedPanes.delete(oldest);
      }
      return;
    }
    this.#closedPanes.delete(this.#key(nodeId, paneId));

    const rec = this.#getOrCreate(nodeId, paneId, nowMs);
    rec.updatedAt = new Date(nowMs).toISOString();
    if (typeof msg.header.seq === "number") {
      rec.lastSeq = msg.header.seq;
    }

    if (msg.header.kind === "live.frame") {
      rec.lastFrame = msg;
      if (typeof msg.header.t_ms === "number") rec.lastTMs = msg.header.t_ms;
      if (typeof msg.header.w === "number") rec.w = msg.header.w;
      if (typeof msg.header.h === "number") rec.h = msg.header.h;
      if (typeof msg.header.css_w === "number") rec.cssW = msg.header.css_w;
      if (typeof msg.header.css_h === "number") rec.cssH = msg.header.css_h;
      if (typeof msg.header.step === "number" && msg.header.step > rec.step) {
        rec.step = msg.header.step;
      }
      if (msg.header.lease && typeof msg.header.lease === "object") {
        const prevState = rec.lease.state;
        const nextState = msg.header.lease.state;
        const nextHolder = msg.header.lease.holder;
        const nextLeaseId =
          typeof msg.header.lease.lease_id === "string"
            ? msg.header.lease.lease_id || undefined
            : rec.hasObservedLease && nextState === "agent" && prevState !== "agent"
              ? undefined
              : rec.lease.lease_id;
        if (nextState === "agent" || nextState === "human") {
          rec.lastNonPausedState = nextState;
        } else if (nextState === "paused") {
          if (rec.hasObservedLease && (prevState === "agent" || prevState === "human")) {
            rec.lastNonPausedState = prevState;
          } else if (!rec.lastNonPausedState) {
            rec.lastNonPausedState = inferNonPausedState(nextHolder, nextLeaseId);
          }
        }
        rec.hasObservedLease = true;
        rec.lease = {
          ...rec.lease,
          state: nextState,
          holder: nextHolder,
          ...(nextLeaseId !== undefined ? { lease_id: nextLeaseId } : {}),
          ...(nextState === "paused" && rec.lastNonPausedState ? { paused_from: rec.lastNonPausedState } : {}),
        };
        if (nextLeaseId === undefined) delete rec.lease.lease_id;
        if (nextState !== "paused") delete rec.lease.paused_from;
      }
      return;
    }

    if (msg.header.kind === "live.withheld") {
      const payload = msg.jsonBody;
      if (payload && typeof payload.t_ms === "number") {
        rec.lastTMs = payload.t_ms;
      }
      return;
    }

    if (msg.header.kind !== "live.overlay" || !msg.jsonBody) {
      return;
    }

    const item = msg.jsonBody;
    if (typeof item.t_ms === "number") {
      rec.lastTMs = item.t_ms;
    }

    switch (item.item) {
      case "lease": {
        const prevState = rec.lease.state;
        const nextState = (item.state as LeaseInfo["state"]) ?? prevState;
        const nextHolder = typeof item.holder === "string" ? item.holder : rec.lease.holder;
        const nextLeaseId =
          typeof item.lease_id === "string"
            ? item.lease_id || undefined
            : item.lease_id === null || (rec.hasObservedLease && nextState === "agent" && prevState !== "agent")
              ? undefined
              : rec.lease.lease_id;
        if (nextState === "agent" || nextState === "human") {
          rec.lastNonPausedState = nextState;
        } else if (nextState === "paused") {
          if (rec.hasObservedLease && (prevState === "agent" || prevState === "human")) {
            rec.lastNonPausedState = prevState;
          } else if (!rec.lastNonPausedState) {
            rec.lastNonPausedState = inferNonPausedState(nextHolder, nextLeaseId);
          }
        }
        rec.hasObservedLease = true;
        rec.lease = {
          state: nextState,
          holder: nextHolder,
          ...(nextLeaseId !== undefined ? { lease_id: nextLeaseId } : {}),
          ...(nextState === "paused" && rec.lastNonPausedState ? { paused_from: rec.lastNonPausedState } : {}),
          ...(typeof item.event_id === "string"
            ? { event_id: item.event_id }
            : rec.lease.event_id !== undefined
              ? { event_id: rec.lease.event_id }
              : {}),
          ...(typeof item.t_ms === "number"
            ? { t_ms: item.t_ms }
            : rec.lease.t_ms !== undefined
              ? { t_ms: rec.lease.t_ms }
              : {}),
        };
        break;
      }
      case "nav": {
        if (typeof item.origin === "string" && item.origin) rec.origin = item.origin;
        if (typeof item.title === "string") rec.title = item.title;
        break;
      }
      case "nav_error": {
        if (typeof item.message === "string" && item.message) {
          rec.navError = { code: typeof item.code === "string" ? item.code : "E_UNREACHABLE", message: item.message, url: typeof item.url === "string" ? item.url : "" };
        }
        break;
      }
      case "nav_ok": {
        delete rec.navError;
        break;
      }
      case "action": {
        this.#applyAction(rec, item, nowMs);
        break;
      }
      case "action_update": {
        this.#applyActionUpdate(rec, item);
        break;
      }
      default:
        break;
    }
  }

  /** True when this pane is listed (a frame or overlay for it has been seen). */
  hasPane(nodeId: string, paneId: string): boolean {
    return this.#panes.has(this.#key(nodeId, paneId));
  }

  /** True when the pane was closed (pane_closed overlay) and has not shown up again. */
  isClosed(nodeId: string, paneId: string): boolean {
    return this.#closedPanes.has(this.#key(nodeId, paneId));
  }

  /** D92: the newest frame seen for this pane, or undefined (none yet, or the pane closed). */
  lastFrame(nodeId: string, paneId: string): LiveMessage | undefined {
    return this.#panes.get(this.#key(nodeId, paneId))?.lastFrame;
  }

  /** D92: the node that has this pane (listed first, else closed), or undefined. For a canvas that carries one machine's panes. */
  nodeOfPane(paneId: string): string | undefined {
    for (const rec of this.#panes.values()) if (rec.paneId === paneId) return rec.nodeId;
    for (const key of this.#closedPanes) {
      const [node, pane] = key.split("\0");
      if (pane === paneId) return node;
    }
    return undefined;
  }

  listPanes(): PaneSummary[] {
    const out: PaneSummary[] = [];
    for (const rec of this.#panes.values()) {
      out.push({
        node_id: rec.nodeId,
        node_name: this.#nodeNames.get(rec.nodeId) ?? rec.nodeId,
        pane_id: rec.paneId,
        lease: { ...rec.lease },
        ...(rec.title !== undefined ? { title: rec.title } : {}),
        ...(rec.origin !== undefined ? { origin: rec.origin } : {}),
        step: rec.step,
        ...(rec.w !== undefined ? { w: rec.w } : {}),
        ...(rec.h !== undefined ? { h: rec.h } : {}),
        ...(rec.cssW !== undefined ? { css_w: rec.cssW } : {}),
        ...(rec.cssH !== undefined ? { css_h: rec.cssH } : {}),
        ...(rec.lastTMs !== undefined ? { last_t_ms: rec.lastTMs } : {}),
        ...(rec.lastSeq !== undefined ? { last_seq: rec.lastSeq } : {}),
        updated_at: rec.updatedAt,
        pending_approval: rec.pendingApproval ? { ...rec.pendingApproval } : null,
        ...(rec.navError ? { nav_error: { ...rec.navError } } : {}),
      });
    }
    return out.sort((a, b) => a.node_name.localeCompare(b.node_name) || a.pane_id.localeCompare(b.pane_id));
  }

  getSteps(nodeId: string, paneId: string): PaneActionStep[] {
    const rec = this.#panes.get(this.#key(nodeId, paneId));
    if (!rec) return [];
    return Array.from(rec.stepsByEventId.values())
      .sort((a, b) => a.step - b.step || a.t_ms - b.t_ms)
      .map((s) => ({ ...s }));
  }

  #key(nodeId: string, paneId: string): string {
    return `${nodeId}\0${paneId}`;
  }

  #getOrCreate(nodeId: string, paneId: string, nowMs: number): PaneRecord {
    const k = this.#key(nodeId, paneId);
    let rec = this.#panes.get(k);
    if (!rec) {
      rec = {
        nodeId,
        paneId,
        lease: { state: "agent", holder: "agent" },
        hasObservedLease: false,
        step: 0,
        updatedAt: new Date(nowMs).toISOString(),
        stepsByEventId: new Map(),
        stepOrder: [],
        pendingUpdates: new Map(),
        pendingApproval: null,
      };
      this.#panes.set(k, rec);
    }
    return rec;
  }

  #applyAction(rec: PaneRecord, item: Record<string, unknown>, nowMs: number): void {
    const eventId = typeof item.event_id === "string" ? item.event_id : "";
    if (!eventId) return;

    const secret = Boolean(item.secret);
    const rawPreview = typeof item.text_preview === "string" ? item.text_preview.slice(0, 80) : undefined;
    const stepNum = typeof item.step === "number" ? item.step : rec.step + 1;
    if (stepNum > rec.step) rec.step = stepNum;

    const step: PaneActionStep = {
      event_id: eventId,
      pane_id: rec.paneId,
      step: stepNum,
      t_ms: typeof item.t_ms === "number" ? item.t_ms : 0,
      actor: typeof item.actor === "string" ? item.actor : "agent",
      kind: typeof item.kind === "string" ? item.kind : "click",
      tier: typeof item.tier === "string" ? item.tier : "ax",
      ...(item.point && typeof item.point === "object" ? { point: item.point as { x: number; y: number } } : {}),
      ...(item.box && typeof item.box === "object"
        ? { box: item.box as { x: number; y: number; w: number; h: number } }
        : {}),
      ...(typeof item.label === "string" ? { label: item.label } : {}),
      summary: typeof item.summary === "string" ? item.summary : "",
      ...(secret ? { text_preview: "••••" } : rawPreview !== undefined ? { text_preview: rawPreview } : {}),
      ...(typeof item.chars === "number" ? { chars: item.chars } : {}),
      secret,
      irreversible: Boolean(item.irreversible),
      ...(typeof item.approval_request_id === "string" ? { approval_request_id: item.approval_request_id } : {}),
      ...(typeof item.approval_state === "string"
        ? { approval_state: item.approval_state as PaneActionStep["approval_state"] }
        : item.result === "waiting"
          ? { approval_state: "pending" }
          : {}),
      ...(typeof item.after_hash === "string" ? { after_hash: item.after_hash } : {}),
      result: (item.result as PaneActionStep["result"]) ?? "ok",
      ...(item.scroll && typeof item.scroll === "object" ? { scroll: item.scroll as { dx: number; dy: number } } : {}),
      ...(typeof item.origin === "string" ? { origin: item.origin } : rec.origin ? { origin: rec.origin } : {}),
      ...(typeof item.class === "string" ? { class: item.class } : {}),
      ...(typeof item.expires_at === "string" ? { expires_at: item.expires_at } : {}),
    };

    const pending = rec.pendingUpdates.get(eventId);
    if (pending) {
      rec.pendingUpdates.delete(eventId);
      this.#mergeUpdate(step, pending);
    }

    if (!rec.stepsByEventId.has(eventId)) {
      rec.stepOrder.push(eventId);
      while (rec.stepOrder.length > this.#maxSteps) {
        const oldest = rec.stepOrder.shift();
        if (oldest) rec.stepsByEventId.delete(oldest);
      }
    }
    rec.stepsByEventId.set(eventId, step);

    this.#syncPendingApproval(rec, step, nowMs);
  }

  #applyActionUpdate(rec: PaneRecord, update: Record<string, unknown>): void {
    const targetId =
      typeof update.update_of === "string"
        ? update.update_of
        : typeof update.event_id === "string"
          ? update.event_id
          : "";
    if (!targetId) return;

    const existing = rec.stepsByEventId.get(targetId);
    if (!existing) {
      rec.pendingUpdates.set(targetId, update);
      return;
    }

    this.#mergeUpdate(existing, update);
    if (rec.pendingApproval && rec.pendingApproval.event_id === targetId && existing.result !== "waiting") {
      rec.pendingApproval = null;
    }
  }

  #mergeUpdate(step: PaneActionStep, update: Record<string, unknown>): void {
    if (typeof update.result === "string") {
      step.result = update.result as PaneActionStep["result"];
    }
    if (typeof update.approval_state === "string") {
      step.approval_state = update.approval_state as PaneActionStep["approval_state"];
    }
    if (typeof update.after_hash === "string") {
      step.after_hash = update.after_hash;
    }
    if (typeof update.t_ms === "number") {
      step.t_ms = update.t_ms;
    }
  }

  #syncPendingApproval(rec: PaneRecord, step: PaneActionStep, nowMs: number): void {
    if (step.result === "waiting" && step.approval_request_id) {
      const expiresAt =
        step.expires_at ?? new Date(nowMs + DEFAULT_APPROVAL_TTL_MS).toISOString();
      rec.pendingApproval = {
        approval_request_id: step.approval_request_id,
        event_id: step.event_id,
        step: step.step,
        kind: step.kind,
        summary: step.summary,
        ...(step.label !== undefined ? { label: step.label } : {}),
        ...(step.origin !== undefined ? { origin: step.origin } : rec.origin ? { origin: rec.origin } : {}),
        class: inferApprovalClass(step),
        t_ms: step.t_ms,
        received_at: new Date(nowMs).toISOString(),
        expires_at: expiresAt,
      };
    } else if (rec.pendingApproval && rec.pendingApproval.event_id === step.event_id) {
      rec.pendingApproval = null;
    }
  }
}
