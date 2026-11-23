// @trellis/pane: App Canvas pane contracts (specs/008-app-control-slice O8f; docs/spec/05-design.md section 10.9,
// with the wire shapes of 10.5 and 10.6). Types and constants only; the CDP driver is card T090, the A10
// controller and live loop are wave 2.

/** Watch profile of a frame or a viewer demand (design 10.4). */
export type WatchProfile = "full" | "phone" | "thumb";

/** A rectangle in viewport CSS pixels, origin top-left (design 10). */
export interface Box { x: number; y: number; w: number; h: number; }

/** One captured frame before masking and publishing (design 10.9). */
export interface RawFrame { jpeg: Uint8Array; w: number; h: number; cssW: number; cssH: number;
  scale: number; scrollX: number; scrollY: number; tMs: number; cdpTs?: number; }

/** CDP modifier bitmask: Alt 1, Ctrl 2, Meta 4, Shift 8 (design 10.6). */
export type Mods = number;

/** One human input event of a live.input batch (design 10.6). */
export type InputEvent =
  | { type: "move"; x: number; y: number; mods?: Mods }
  | { type: "down" | "up"; x: number; y: number; button: "left" | "middle" | "right"; clicks: number; mods?: Mods }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number; mods?: Mods }
  | { type: "key_down" | "key_up"; key: string; code: string; mods?: Mods; text?: string }
  | { type: "text"; text: string }
  | { type: "tap"; x: number; y: number };

/** Frame source behind the App Canvas (ADR-007: one viewer, two sources; design 10.9). */
export interface FrameSource {
  kind: "cdp" | "desktop";
  start(profile: WatchProfile, onFrame: (f: RawFrame) => Promise<void>): Promise<void>; // onFrame resolves = ack
  stop(): Promise<void>;
  thumb(widthPx: number): Promise<RawFrame>;
  input(ev: InputEvent[]): Promise<void>; // called only by PaneLease holder checks
  maskBoxes(): Promise<Box[] | "unknown">; // CSS px; "unknown" withholds the frame
}

export type LeaseState = "agent" | "human" | "paused";
export type LeaseOp = "take_over" | "hand_back" | "pause" | "resume_agent" | "resume_human";

/** live.lease request body, verified by the core as realm-signed (design 10.5). */
export interface LeaseRequest {
  pane_id: string; op: LeaseOp; login: string; role: string;
  note?: string; // at most 2000 chars, hand_back only
  lease_id?: string; // current lease, for hand_back and pause
}

/** live.lease reply body, sent with live.reply (design 10.5). */
export type LeaseReply =
  | { ok: true; state: LeaseState; holder: string; lease_id: string; since: string; event_id: string }
  | { ok: false; error: "E_CONFLICT" | "E_EXPIRED" | "E_FORBIDDEN" | "E_NOT_FOUND"; holder?: string };

/** The lease of one pane, held by A10 (architecture A10 lease table; design 10.9). */
export interface PaneLease {
  state(): { state: LeaseState; holder: string; leaseId?: string };
  apply(req: LeaseRequest): Promise<LeaseReply>;
  yieldToPaused(by: "agent" | "a10", reason: string): Promise<void>;
}

/**
 * Error codes of pane actions returned to the agent (E16-S02; vocabulary adapted from hermes-browser-extension
 * browser-control, MIT, see THIRD_PARTY_NOTICES.md). Core API failures keep the shared E_* enum.
 */
export const PANE_ERROR_CODES = [
  "stale_ref", // ref taken before a navigation or a lease change
  "unknown_ref", // ref never issued for this pane
  "invalid_ref", // malformed ref
  "page_changed", // document changed between snapshot and action
  "navigation_failed",
  "url_blocked", // metadata address, secret in URL, or a host the policy refuses
  "action_blocked", // BLOCKED class: agent typing into a password, payment or one-time-code field
  "action_disabled", // target is disabled or not interactable
  "unsupported_action",
  "approval_denied",
  "approval_expired",
  "approval_timeout", // no decision within 120 s
  "controller_paused", // a human took over or A10 paused; a running batch ends
  "controller_busy", // another action or batch is running
  "deadline_expired",
  "snapshot_failed",
  "snapshot_timeout",
  "screenshot_unavailable",
  "pane_closed", // browser exited or the CDP pipe closed
] as const;

export type PaneErrorCode = (typeof PANE_ERROR_CODES)[number];

export function isPaneErrorCode(code: string): code is PaneErrorCode {
  return (PANE_ERROR_CODES as readonly string[]).includes(code);
}
