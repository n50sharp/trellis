// Desktop apps through Windows UI Automation (docs/spikes/r75-uia-spike.md, proposal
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
  /** cu45: only on the window list, for a dialog an app opened (Save As, Open): the handle of the listed window that owns it. */
  owner?: string;
}

/**
 * Which window an op works in: the window that matches every given part. v1.4.0 cu27 (Hermes's target rule): `handle` names one
 * exact window; snapshot and act refuse a query that matches more than one (uia_ambiguous_window) instead of taking the first.
 */
export interface UiaWindowQuery {
  /** cu27: this exact window (the handle desktop_snapshot gives); no other window matches it. */
  handle?: string;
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
  /** cu27: the window query matches more than one window; the message lists their handles and processes (never their titles). */
  | "uia_ambiguous_window"
  | "uia_elevated"
  | "uia_stale"
  | "uia_not_supported"
  | "uia_failed"
  | "uia_timeout"
  /** v1.4.7 nc4: the helper did not answer an act (or the link dropped) after the request was written; it may have happened. */
  | "uia_outcome_unknown"
  /** cu6a: the background routes (UIA pattern, window message) cannot reach this window or this part of it; level 2/1 (cu6b) may. */
  | "background_unavailable"
  /** cu6a: an input point is not inside the window. */
  | "uia_outside_window"
  /** cu6b: a foreground act was refused because the owner touched the keyboard or mouse in the last second (UIA_QUIET_MS). */
  | "user_active"
  /** cu6b: the screen is locked (the input desktop is not the owner's): nothing was sent, no picture was taken. */
  | "desktop_locked"
  /** cu6b: a Windows administrator prompt (UAC, the secure desktop) is up: nothing was sent, and Kheira never answers it. */
  | "secure_desktop";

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

/** What to start. Exactly one of `exe` (a built-in, by bare file name) or `appId` (an installed app). */
export interface UiaLaunchRequest {
  exe?: string;
  appId?: string;
  /** The app's name as its window title shows it; the helper matches the new window by it as well as by process id. */
  title?: string;
}

/**
 * v1.4.0 cu24: what became of a window Kheira asked to close. `closed`: it is gone. `already_closed`: it was gone before.
 * `asks_to_save`: the app asks to save and its window stays open; Kheira never presses Save or Don't save, the owner answers.
 */
export interface UiaCloseResult {
  state: "closed" | "already_closed" | "asks_to_save";
}

/** One picture of a window: a JPEG as base64, and its size in pixels. */
export interface UiaShot {
  jpeg: string;
  w: number;
  h: number;
}

/**
 * v1.4.0 cu6a: where a pointer verb lands. A point in window pixels (0,0 is the top-left corner of the window's frame, the
 * same box the window's picture shows at full size: a point on a scaled picture is multiplied by window width / picture
 * width first), or the centre of an element of the window's last snapshot, by its runtimeId (a ref's runtimeId).
 */
export type UiaInputTarget = { x: number; y: number } | { runtimeId: string };

/**
 * What carried an input: level 4 (a UIA pattern), level 3 (window messages posted to the child window under the point), or,
 * cu6b, level 1 (system keyboard/mouse input, SendInput, to the window in front; it moves the real pointer).
 */
export type UiaInputRoute = "uia_pattern" | "window_message" | "system_input";

/** The design's input ladder (section 4): 4 UIA pattern, 3 window messages, 2 brought to the front first, 1 SendInput. */
export type UiaInputLevel = 1 | 2 | 3 | 4;

/**
 * The answer of a background input verb. `delivered` means Windows took it: the pattern call returned, or every message was
 * posted. It does not prove the app reacted (cu2: read back with a snapshot or a picture before trusting it).
 */
export interface UiaInputResult {
  delivered: true;
  route: UiaInputRoute;
  /** What carried it: Invoke, Toggle, ExpandCollapse, SelectionItem, WM_LBUTTONDOWN/UP, WM_CHAR, WM_KEYDOWN/UP, WM_MOUSEWHEEL... */
  via: string;
  /** Window class of the child the messages went to (route window_message). */
  child?: string;
  /** The foreground window was not the same after the act (a UIA pattern can bring the app to the front, cu2). */
  focusChanged: boolean;
  /** cu6b: the helper brought the window to the front for this act (route foreground, level 2 or 1). */
  front: boolean;
  /** cu6b: the ladder level that delivered it (inputLevel in helper.ts). */
  level: UiaInputLevel;
  /** cu41: set when the focused control could not be read before typing without a point or ref; cu45: or when a box reads unchanged after a typed new line. */
  focusWarning?: string;
}

/** A key with its modifiers, as virtual-key codes (parseKeyCombo in helper.ts makes it from text such as "ctrl+shift+Left"). */
export interface UiaKeyCombo {
  mods: number[];
  vk: number;
}

export interface UiaInputOpts {
  /** Cancels the input: the call rejects and anything the helper still holds is released. */
  signal?: AbortSignal;
  /**
   * cu6b. `background` (the default): levels 4 and 3, the focus and the real pointer are never touched. `foreground`: the
   * helper first checks the owner is not using the machine (UIA_QUIET_MS, else user_active), brings the window to the front
   * (level 2), then delivers by a UIA pattern or window messages. Off by default: the CALLER asks for it only after the owner's
   * yes for this mission and app (cu8, owner Q8); the helper never goes to the front by itself.
   */
  route?: "background" | "foreground";
  /** cu6b, level 1: system keyboard/mouse input (SendInput) to the window in front. Only with route foreground. */
  system?: boolean;
}

/** cu6b: the input desktop, read before every act and picture. `name` is "" when Windows would not let the helper read it. */
export interface UiaDesktop {
  name: string;
  state: "ok" | "desktop_locked" | "secure_desktop";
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
  /** The Start menu apps, for picking an installed program by name. Absent on a layer that cannot list them. */
  apps?(): Promise<UiaStartApp[]>;
  /** Starts an app in the signed-in user's session and returns its new window (uia_no_window when none appeared). */
  launch?(req: UiaLaunchRequest): Promise<UiaWindow>;
  /**
   * v1.4.0 cu24: closes the window with this handle and program id through UI Automation (like its X). Throws uia_stale when the
   * handle now belongs to another program, uia_not_supported for shells, system tools, the desktop and the taskbar, uia_elevated
   * for an administrator's program, uia_failed when the window stays open without a save question. It does not know who opened the
   * window: the CALLER closes only what Kheira opened (a window launch() answered as reused was there before). Absent on a layer
   * that cannot close.
   */
  closeWindow?(win: UiaWindow): Promise<UiaCloseResult>;
  /** One JPEG of the window (read only: it never moves, restores or clicks it). Absent on a layer that cannot take pictures. */
  capture?(win: UiaWindow, opts?: { maxW?: number; quality?: number }): Promise<UiaShot>;
  // --- v1.4.0 cu6a: background input (levels 4 and 3), cu6b: foreground (2) and system (1) input on request. Absent on a layer
  // that cannot send input. Each answers delivered or throws a UiaError: background_unavailable, uia_elevated, uia_no_window,
  // uia_outside_window, uia_not_supported, uia_stale; cu6b adds user_active, desktop_locked and secure_desktop (the last two
  // also from act, closeCreated, closeWindow and capture).
  /** Left click: a UIA pattern (Invoke, Toggle, ExpandCollapse, SelectionItem) for an element that has one, else window messages. */
  click?(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult>;
  doubleClick?(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult>;
  /** Window messages only: no UIA pattern opens a context menu (cu2). */
  rightClick?(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult>;
  /** WM_CHAR per character to the child under `at`, or to the window's focused child. */
  typeText?(win: UiaWindow, text: string, opts?: UiaInputOpts & { at?: UiaInputTarget }): Promise<UiaInputResult>;
  /** One key with modifiers, "Enter", "ctrl+a", "shift+Tab" (see parseKeyCombo). */
  key?(win: UiaWindow, key: string, opts?: UiaInputOpts & { at?: UiaInputTarget }): Promise<UiaInputResult>;
  /** Wheel notches at the point: dy > 0 scrolls down, dx > 0 right. */
  scroll?(win: UiaWindow, at: UiaInputTarget, by: { dy?: number; dx?: number }, opts?: UiaInputOpts): Promise<UiaInputResult>;
  /** Left button down at `from`, moved in steps, up at `to`. */
  drag?(win: UiaWindow, from: UiaInputTarget, to: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult>;
  /** Lets go of every key and button the helper still holds (error, cancel, helper stop, mission stop); answers how many. */
  releaseInput?(): Promise<number>;
  /** cu6b: which desktop takes the input now (locked screen, UAC prompt or the owner's). */
  inputDesktop?(): Promise<UiaDesktop>;
  /** Starts the event recording (Invoke, Value, Selection, Toggle, ExpandCollapse, TextChanged, Focus, Name). */
  record(win: UiaWindow, onEvent: (e: UiaEvent) => void): Promise<{ stop(): Promise<void> }>;
}

export const UIA_SHOT_MAX_W = 1280;
export const UIA_SHOT_QUALITY = 70;
export const UIA_MAX_NODES = 500;
export const UIA_MAX_DEPTH = 24;
/** Default pause after each step: Calculator dropped clicks at 150 ms and was exact at 350 ms (spike section 5). */
export const UIA_DEFAULT_SETTLE_MS = 350;
/** cu6b: a foreground act needs the owner to have touched neither keyboard nor mouse for this long (design section 4, DSH inputGap). */
export const UIA_QUIET_MS = 1000;
export const ELEVATED_REASON = "app runs as administrator; Kheira cannot drive it";
