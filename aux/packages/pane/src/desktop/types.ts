// Desktop apps through Windows UI Automation (R75-8, v0.11.0; docs/spikes/r75-uia-spike.md, proposal
// docs/research/api-anything-proposal.md section 3). Shared types. The UIA layer is the one seam: a real one talks to the
// user-session helper (helper.ts, uia-helper.ps1), a stub one (fake.ts) serves the offline tests.

export interface UiaRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** One element of a window's tree, as a snapshot lists it (flat, parent first). */
export interface UiaNode {
  /** e1..eN, valid for the snapshot that made it. */
  ref: string;
  /** UIA RuntimeId joined with dots: stable while the element lives. */
  runtimeId: string;
  /** ref of the parent, absent for the window itself. */
  parent?: string;
  depth: number;
  controlType: string;
  name: string;
  automationId: string;
  className: string;
  enabled: boolean;
  offscreen: boolean;
  /** Supported patterns: Invoke, Value, Text, Toggle, SelectionItem, ExpandCollapse... */
  patterns: string[];
  rect?: UiaRect;
  /** SelectionItem state, when the element has that pattern. */
  selected?: boolean;
  /** An IsPassword edit: its value is never read or recorded. */
  password?: boolean;
}

export interface UiaWindow {
  /** Native window handle as text; what the helper uses to find it again. */
  handle: string;
  title: string;
  className: string;
  pid: number;
  process: string;
}

/** Which window an op works in: the first that matches every given part. */
export interface UiaWindowQuery {
  /** Title contains this (case-insensitive). */
  name?: string;
  cls?: string;
  /** Process name without .exe (a frame host such as Calculator's ApplicationFrameHost does not match it). */
  process?: string;
}

/** How a step finds a control: AutomationId first, then Name + ControlType, then ClassName. */
export interface UiaLocator {
  id?: string;
  name?: string;
  type?: string;
  cls?: string;
}

export interface UiaSnapshot {
  window: UiaWindow;
  nodes: UiaNode[];
  /** The tree was longer than the node cap. */
  truncated: boolean;
  ms?: number;
}

export type UiaActVerb = "invoke" | "toggle" | "select" | "expand" | "collapse" | "focus" | "setvalue";
export type UiaReadWhat = "Name" | "Value" | "Text";

/** A UIA event the helper raised while recording (already reduced to what a step needs). */
export interface UiaEvent {
  /** Epoch ms from the helper. Several events can share one millisecond: order inside a burst is not reliable. */
  t: number;
  kind: "invoke" | "value" | "select" | "toggle" | "expand" | "textchanged" | "focus" | "name";
  controlType: string;
  automationId: string;
  name: string;
  className: string;
  runtimeId?: string;
  /** For `value` events: the new value (absent for a password field). */
  value?: string;
  password?: boolean;
}

export type UiaErrorCode =
  | "uia_unavailable"
  | "uia_no_window"
  | "uia_elevated"
  | "uia_stale"
  | "uia_not_supported"
  | "uia_failed"
  | "uia_timeout";

export class UiaError extends Error {
  readonly code: UiaErrorCode;
  constructor(code: UiaErrorCode, message: string) {
    super(message);
    this.name = "UiaError";
    this.code = code;
  }
}

/** One program of the Start menu (Get-StartApps): what the owner would click to start it. */
export interface UiaStartApp {
  name: string;
  /** The Start menu AppID: a package id such as Microsoft.WindowsCalculator_8wekyb3d8bbwe!App, or a {folder guid}\\program.exe path. */
  appId: string;
}

/** R81: what to start. Exactly one of `exe` (a built-in, by bare file name) or `appId` (an installed app). */
export interface UiaLaunchRequest {
  exe?: string;
  appId?: string;
  /** The app's name as its window title shows it; the helper matches the new window by it as well as by process id. */
  title?: string;
}

/** R100a: one picture of a window: a JPEG as base64, and its size in pixels. */
export interface UiaShot {
  jpeg: string;
  w: number;
  h: number;
}

/** What the desktop source needs of Windows UI Automation. Every call can throw a UiaError. */
export interface UiaLayer {
  windows(): Promise<UiaWindow[]>;
  snapshot(win: UiaWindow, opts?: { maxNodes?: number; maxDepth?: number }): Promise<UiaSnapshot>;
  /** Acts through a UIA pattern (never mouse or keyboard input). `runtimeId` is from a snapshot of that window. */
  act(win: UiaWindow, runtimeId: string, verb: UiaActVerb, value?: string): Promise<void>;
  read(win: UiaWindow, runtimeId: string, what: UiaReadWhat): Promise<string>;
  /** Closes the element the op opened itself (a scratch tab or window); the helper refuses anything else. */
  closeCreated(win: UiaWindow, runtimeId: string): Promise<void>;
  /** The window's process token is elevated; undefined when the helper cannot tell. */
  isElevated?(win: UiaWindow): Promise<boolean | undefined>;
  /** R81: the Start menu apps, for picking an installed program by name. Absent on a layer that cannot list them. */
  apps?(): Promise<UiaStartApp[]>;
  /** R81: starts an app in the signed-in user's session and returns its new window (uia_no_window when none appeared). */
  launch?(req: UiaLaunchRequest): Promise<UiaWindow>;
  /** R100a: one JPEG of the window (read only: it never moves, restores or clicks it). Absent on a layer that cannot take pictures. */
  capture?(win: UiaWindow, opts?: { maxW?: number; quality?: number }): Promise<UiaShot>;
  /** Starts the event recording (Invoke, Value, Selection, Toggle, ExpandCollapse, TextChanged, Focus, Name). */
  record(win: UiaWindow, onEvent: (e: UiaEvent) => void): Promise<{ stop(): Promise<void> }>;
}

export const UIA_SHOT_MAX_W = 1280;
export const UIA_SHOT_QUALITY = 70;
export const UIA_MAX_NODES = 500;
export const UIA_MAX_DEPTH = 24;
/** Default pause after each step: Calculator dropped clicks at 150 ms and was exact at 350 ms (spike section 5). */
export const UIA_DEFAULT_SETTLE_MS = 350;
export const ELEVATED_REASON = "app runs as administrator; Trellis cannot drive it";
