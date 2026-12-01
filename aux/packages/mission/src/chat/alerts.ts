// T110 step 2: mission alerts are rows in the fleet.db notifications table, shown as chat messages (E36-S05).
// Specification references:
// - specs/009-missions/spec.md design decision 8 (alerts are notification rows shown as chat messages; Telegram
//   routing comes with E29 in sprint 12, hook left as a no-op), scenario 5 (dedupe per mission + finding id)
// - docs/spec/05-design.md 3.5 notifications {id, event_id, severity, channel, state, sent_at} + mission_id (wave 0)
//
// An alert is raised by a finding with matched_interest, goal_at_risk, or text matching a mission interest
// (case-insensitive whole-word match), and by any task_blocked. One row per dedupe key (mission_id + finding_id, or
// mission_id + task_id). A muted mission raises no alerts. There is no separate alert panel.

import { capDetail } from "../runner/cap_text.ts";
import type { AlertHit, AlertSeverity, AlertStateView, ChatContext, ChatEvent } from "./project.ts";

export type AlertState = "open" | "dismissed" | "redirected" | "asked";

/** A notifications row as the chat uses it (channel chat). */
export interface NotificationRow {
  /** The dedupe key: <mission_id>/finding:<finding_id> or <mission_id>/task:<task_id>; mute:<mission_id> for mute. */
  id: string;
  event_id: string;
  mission_id: string;
  severity: AlertSeverity;
  channel: string;
  state: string;
  sent_at: string;
  by?: string;
  reason?: string;
}

/**
 * The existing notifications table, written through the existing notification event (the core side owns the
 * write). memoryNotifications() is the in-process stand-in until the core route is wired.
 */
export interface NotificationsPort {
  get(id: string): NotificationRow | null;
  put(row: NotificationRow): Promise<void>;
}

export function memoryNotifications(): NotificationsPort & { rows: Map<string, NotificationRow> } {
  const rows = new Map<string, NotificationRow>();
  return {
    rows,
    get: (id) => rows.get(id) ?? null,
    put: async (row) => {
      rows.set(row.id, { ...row });
    },
  };
}

/** E29 routing (Telegram etc.) lands in sprint 12; until then a no-op. */
export function routeAlert(_row: NotificationRow): void {}

type P = Record<string, unknown>;

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Case-insensitive whole-word match of any interest in text. */
export function matchesInterest(text: string, interests: readonly string[]): string | null {
  for (const raw of interests) {
    const words = raw.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0) continue;
    const re = new RegExp(`(^|[^\\p{L}\\p{N}])${words.map(escapeRe).join("\\s+")}(?=$|[^\\p{L}\\p{N}])`, "iu");
    if (re.test(text)) return raw;
  }
  return null;
}

/** Is this event an alert for this mission? Pure: the same events give the same alerts on replay. */
export function alertFor(ev: ChatEvent, mission_id: string, interests: readonly string[] = []): AlertHit | null {
  const p = (ev.payload ?? {}) as P;
  if (ev.kind === "task_blocked") {
    const task_id = typeof p.task_id === "string" ? p.task_id : "";
    if (!task_id) return null;
    return { key: `${mission_id}/task:${task_id}`, severity: "warn", reason: capDetail(p.block_reason, p.detail) ?? `blocked: ${typeof p.block_reason === "string" ? p.block_reason : "blocked"}` };
  }
  if (ev.kind !== "mission_finding") return null;
  const finding_id = typeof p.finding_id === "string" ? p.finding_id : "";
  if (!finding_id) return null;
  const key = `${mission_id}/finding:${finding_id}`;
  if (p.goal_at_risk) return { key, severity: "high", reason: "goal at risk" };
  if (p.matched_interest) return { key, severity: "warn", reason: `matches interest ${typeof p.matched_interest === "string" ? p.matched_interest : ""}`.trim() };
  const hit = typeof p.text === "string" ? matchesInterest(p.text, interests) : null;
  if (hit) return { key, severity: "info", reason: `mentions ${hit}` };
  return null;
}

export interface AlertsOptions {
  notifications: NotificationsPort;
  /** Mission interests (missions.interests). */
  interests: (mission_id: string) => string[];
  now?: () => Date;
  route?: (row: NotificationRow) => void;
}

function muteId(mission_id: string): string {
  return `mute:${mission_id}`;
}

export class Alerts {
  private readonly n: NotificationsPort;
  private readonly interests: (mission_id: string) => string[];
  private readonly now: () => Date;
  private readonly route: (row: NotificationRow) => void;

  constructor(opts: AlertsOptions) {
    this.n = opts.notifications;
    this.interests = opts.interests;
    this.now = opts.now ?? (() => new Date());
    this.route = opts.route ?? routeAlert;
  }

  hit(ev: ChatEvent, mission_id: string): AlertHit | null {
    return alertFor(ev, mission_id, this.interests(mission_id));
  }

  muted(mission_id: string): boolean {
    return this.n.get(muteId(mission_id))?.state === "muted";
  }

  /** Raise the alert row for an event (once per dedupe key; never on a muted mission). Returns the new row. */
  async observe(ev: ChatEvent, mission_id: string): Promise<NotificationRow | null> {
    const hit = this.hit(ev, mission_id);
    if (!hit || this.muted(mission_id) || this.n.get(hit.key)) return null;
    const row: NotificationRow = {
      id: hit.key,
      event_id: ev.event_id,
      mission_id,
      severity: hit.severity,
      channel: "chat",
      state: "open",
      sent_at: this.now().toISOString(),
      reason: hit.reason,
    };
    await this.n.put(row);
    this.route(row);
    return row;
  }

  state(key: string): AlertStateView | null {
    const r = this.n.get(key);
    return r ? { state: r.state, ...(r.by ? { by: r.by } : {}) } : null;
  }

  /** Close an open alert (dismiss, redirect, ask). */
  async close(key: string, state: Exclude<AlertState, "open">, by: string): Promise<NotificationRow> {
    const r = this.n.get(key);
    if (!r) throw new Error(`alert ${key} not found`);
    const row = { ...r, state, by };
    await this.n.put(row);
    return row;
  }

  async mute(mission_id: string, on: boolean, by: string): Promise<void> {
    await this.n.put({
      id: muteId(mission_id),
      event_id: "",
      mission_id,
      severity: "info",
      channel: "chat",
      state: on ? "muted" : "unmuted",
      sent_at: this.now().toISOString(),
      by,
    });
  }

  /** The alert half of a projection context. */
  context(): Pick<ChatContext, "alertFor" | "alertState" | "muted" | "interests"> {
    return {
      alertFor: (ev, mission_id) => this.hit(ev, mission_id),
      alertState: (key) => this.state(key),
      muted: (mission_id) => this.muted(mission_id),
      interests: this.interests,
    };
  }
}
