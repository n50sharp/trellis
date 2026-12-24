// @trellis/pane: App Canvas pane contracts (specs/008-app-control-slice O8f; docs/spec/05-design.md section 10.9,
// with the wire shapes of 10.5 and 10.6). Types and constants only; the CDP driver is in driver/, the A10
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

export {
  PANE_ERROR_CODES,
  isPaneErrorCode,
  type PaneErrorCode,
  type ActInfo,
  type ModeDecision,
  type ModeGate,
} from "./driver/actions.ts";
export { modeDecision } from "./controller/trust.ts";

export * from "./controller/index.ts";
