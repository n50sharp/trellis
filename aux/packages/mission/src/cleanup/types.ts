// R111 (Kheira v1.0.4): types for the leftovers finder and the clean-up service.
// A "leftover" is something Kheira still lists that points at nothing (a dead reference: cleared by Kheira itself, no
// approval) or a live app a finished mission opened (never closed automatically, R68: only on the owner's yes).

export type LeftoverKind =
  | "card_pane"
  | "canvas_slot"
  | "minion_pane_row"
  | "explore_session"
  | "watch_session"
  | "approval"
  | "chat_working"
  | "mission_app";

export type OpenedBy = "mission" | "owner" | "attached";

export interface Leftover {
  /** `<machine>:<kind>:<ref>`: what the agent hands back to clean. */
  id: string;
  kind: LeftoverKind;
  machine: string;
  /** true: points at nothing, safe to clear without asking. false: a live app. */
  dead: boolean;
  /** Who opened it. Only "mission" apps can be closed on the owner's yes alone; the rest need to be named. */
  opened_by: OpenedBy;
  /** One plain-words line for the owner. */
  text: string;
  ref: string;
  mission_id?: string;
}

/** A kanban card that carries a window id. */
export interface MissionCardRef {
  card_id: string;
  mission_id: string;
  mission_name?: string;
  finished: boolean;
  pane_id?: string;
  /**
   * Whether that window exists. Left out: judge it against this machine's own windows. A card whose window sits on another
   * machine says true/false from that machine's own list, or null when that machine did not answer (never judged, never cleared).
   */
  pane_live?: boolean | null;
}

/** A stored reference to a window: a canvas slot or a pane row. `label` says where it lives, in plain words. */
export interface PaneRef {
  /** Stable within one listing; the node maps it back to the stored slot or row. */
  slot_id?: string;
  row_id?: string;
  pane_id: string;
  pane_live?: boolean | null;
  label?: string;
}

/** Reads of the node's own stores. Every reader is optional: a node without that store has no such leftovers. */
export interface LeftoverSources {
  machine: string;
  now?(): number;
  /** Ids of the panes that exist right now on this machine. */
  livePanes(): Set<string> | Promise<Set<string>>;
  /** Mission kanban cards that still carry a pane id. `finished`: the card or its mission is over. */
  missionCards?(): MissionCardRef[] | Promise<MissionCardRef[]>;
  /** Canvas slots that name a pane. `pane_live`: as on MissionCardRef (left out = this machine's own windows; null = that machine did not answer, never judged). */
  canvasSlots?(): PaneRef[] | Promise<PaneRef[]>;
  /** The window rows kept for a machine (the owner's apps on a minion). Judged like canvas slots. */
  paneRows?(): PaneRef[] | Promise<PaneRef[]>;
  sessions?(): Array<{ session_id: string; kind: "explore" | "watch"; pane_id?: string; started_ms: number; limit_ms: number }> | Promise<Array<{ session_id: string; kind: "explore" | "watch"; pane_id?: string; started_ms: number; limit_ms: number }>>;
  approvals?(): Array<{ request_id: string; ended: boolean }> | Promise<Array<{ request_id: string; ended: boolean }>>;
  chats?(): Array<{ chat_id: string; working: boolean; running_turn: boolean }> | Promise<Array<{ chat_id: string; working: boolean; running_turn: boolean }>>;
  /** LIVE apps (their pane exists) opened by missions, or by the owner / attached tabs (so the agent can see and keep them). */
  missionApps?(): Array<{ pane_id: string; mission_id: string; finished: boolean; opened_by: OpenedBy; label: string }> | Promise<Array<{ pane_id: string; mission_id: string; finished: boolean; opened_by: OpenedBy; label: string }>>;
}

/** What clears one leftover of each kind. A kind without a clearer is never reported as clearable. */
export type LeftoverClearers = Partial<Record<LeftoverKind, (item: Leftover) => void | Promise<void>>>;

export interface CleanupRecord {
  /** ISO time. */
  at: string;
  /** "kheira" for the automatic sweep, else the actor that asked (e.g. human:cheng). */
  by: string;
  machine: string;
  kind: LeftoverKind;
  id: string;
  text: string;
  auto: boolean;
}

export interface CleanRequest {
  ids: string[];
  by: string;
  /** The owner said yes (through the normal approval) to closing the live apps in this request. */
  approved?: boolean;
  /** Ids the owner named himself: the only way an app he opened, or a tab he attached, can be closed. */
  named?: string[];
}

export interface ClearedItem {
  id: string;
  machine: string;
  kind: LeftoverKind;
  text: string;
}

export interface CleanReport {
  cleared: ClearedItem[];
  skipped: Array<{ id: string; reason: string }>;
}

export interface MachineLeftovers {
  machine: string;
  list(): Promise<Leftover[]>;
  clean(req: CleanRequest): Promise<CleanReport>;
}

export interface LocalLeftovers extends MachineLeftovers {
  /** Clears every dead reference (never a live app) as Kheira itself; each is recorded once. */
  sweep(): Promise<ClearedItem[]>;
  history(): CleanupRecord[];
}

export interface LeftoversReport {
  machines: Array<{ machine: string; ok: boolean; error?: string; items: Leftover[] }>;
}

/** What GET /mission/api/leftovers and POST /mission/api/leftovers/clean call (bound late on the mission service as `cleanup`). */
export interface LeftoversService {
  list(): Promise<LeftoversReport>;
  clean(req: CleanRequest): Promise<CleanReport>;
  history(): CleanupRecord[];
}
