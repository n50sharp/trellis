// A stub UIA layer for the offline tests: a small in-memory desktop with a Calculator and a Notepad that behave like the
// ones of the spike (Invoke order matters, Notepad restores the owner's tabs, the Document takes a value, a scratch tab is
// closed with a "Don't save" prompt). Nothing here touches Windows.

import {
  ELEVATED_REASON,
  UIA_QUIET_MS,
  UiaError,
  type UiaActVerb,
  type UiaCloseResult,
  type UiaDesktop,
  type UiaEvent,
  type UiaInputOpts,
  type UiaInputResult,
  type UiaInputTarget,
  type UiaLaunchRequest,
  type UiaLayer,
  type UiaNode,
  type UiaReadWhat,
  type UiaShot,
  type UiaSnapshot,
  type UiaStartApp,
  type UiaWindow,
} from "./types.ts";
import { classifyInputDesktop, closeRefusal, inputLevel, parseKeyCombo, routeFields } from "./helper.ts";

export interface FakeNodeInit {
  controlType: string;
  name?: string;
  automationId?: string;
  className?: string;
  patterns?: string[];
  parent?: string; // runtimeId of the parent
  enabled?: boolean;
  offscreen?: boolean;
  selected?: boolean;
  value?: string;
  password?: boolean;
  focused?: boolean;
}

interface FakeNode extends FakeNodeInit {
  runtimeId: string;
}

/** A 1x1 JPEG (real file bytes), the picture the fake takes of every window. */
export const FAKE_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

export class FakeWindowState {
  win: UiaWindow;
  /** A minimised window cannot be pictured (the real helper says so and does not restore it). */
  minimised = false;
  nodes: FakeNode[] = [];
  elevated = false;
  /** cu24: asked to close, the app asks to save and its window stays. */
  asksToSave = false;
  /** The window's size in pixels: an input point must be inside it. */
  rect = { w: 800, h: 600 };
  /** cu6a: set when window messages do not reach this app in the background (the helper answers background_unavailable). */
  backgroundRefused?: string;
  /** Called on every act; may change the tree (that is how the fake apps behave). */
  onAct?: (self: FakeWindowState, n: FakeNode, verb: UiaActVerb, value?: string) => void;
  /** Called after the element `rt` was closed. */
  onClose?: (self: FakeWindowState, rt: string) => void;
  private seq = 0;
  constructor(win: UiaWindow) {
    this.win = win;
  }
  add(init: FakeNodeInit): FakeNode {
    const n: FakeNode = { ...init, runtimeId: `42.${++this.seq}` };
    this.nodes.push(n);
    return n;
  }
  byId(id: string): FakeNode | undefined {
    return this.nodes.find((n) => n.automationId === id);
  }
  remove(rt: string): void {
    this.nodes = this.nodes.filter((n) => n.runtimeId !== rt && n.parent !== rt);
  }
}

export class FakeUia implements UiaLayer {
  readonly wins: FakeWindowState[] = [];
  /** Every call, in order: `snapshot`, `act invoke num7Button`, ... */
  readonly calls: string[] = [];
  /** Every launch request the layer received (program path and arguments included). */
  readonly launches: Array<UiaLaunchRequest & { args?: string[] }> = [];
  /** cu41: the helper cannot read which box has the focus, so a type or key without a point goes out with its warning. */
  focusUnreadable = false;
  private unread(at: UiaInputTarget | undefined): { focusWarning?: string } {
    return !at && this.focusUnreadable ? { focusWarning: "Kheira could not read which box had the focus, so this was sent without the password-box check." } : {};
  }
  /** Throw `uia_stale` from the next N acts (a control that vanished mid-walk). */
  staleActs = 0;
  /** Events the next record() delivers when `emit` is called. */
  private sinks: ((e: UiaEvent) => void)[] = [];
  /** true: the helper reports the token; undefined: it cannot tell. */
  tokenKnown = true;

  /** The Start menu list `apps()` answers. */
  startApps: UiaStartApp[] = [];
  /** What a launch opens, by built-in file name (lower case, `notepad.exe`) or by AppID; the window appears on launch. A launch with no entry opens nothing. */
  launchable: Record<string, () => FakeWindowState> = {};

  addWindow(w: FakeWindowState): FakeWindowState {
    this.wins.push(w);
    return w;
  }
  emit(e: UiaEvent): void {
    for (const s of this.sinks) s(e);
  }
  private state(win: UiaWindow): FakeWindowState {
    const w = this.wins.find((x) => x.win.handle === win.handle);
    if (!w) throw new UiaError("uia_no_window", `window ${win.title} is gone`);
    return w;
  }

  async windows(): Promise<UiaWindow[]> {
    this.calls.push("windows");
    return this.wins.map((w) => ({ ...w.win }));
  }

  async snapshot(win: UiaWindow, opts: { maxNodes?: number } = {}): Promise<UiaSnapshot> {
    this.calls.push("snapshot");
    const w = this.state(win);
    const rtToRef = new Map<string, string>();
    const depthOf = (n: FakeNode): number => (n.parent ? 1 + depthOf(w.nodes.find((x) => x.runtimeId === n.parent)!) : 0);
    const out: UiaNode[] = [];
    const max = opts.maxNodes ?? 500;
    out.push({ ref: "e1", runtimeId: `42.0`, depth: 0, controlType: "Window", name: w.win.title, automationId: "", className: w.win.className, enabled: true, offscreen: false, patterns: ["Window"] });
    rtToRef.set("42.0", "e1");
    for (const n of w.nodes) {
      if (out.length >= max) break;
      const ref = `e${out.length + 1}`;
      rtToRef.set(n.runtimeId, ref);
      out.push({
        ref,
        runtimeId: n.runtimeId,
        parent: rtToRef.get(n.parent ?? "42.0") ?? "e1",
        depth: depthOf(n) + 1,
        controlType: n.controlType,
        name: n.name ?? "",
        automationId: n.automationId ?? "",
        className: n.className ?? "",
        enabled: n.enabled ?? true,
        offscreen: n.offscreen ?? false,
        patterns: n.patterns ?? [],
        ...(n.selected !== undefined ? { selected: n.selected } : {}),
        ...(n.password ? { password: true } : {}),
      });
    }
    return { window: { ...w.win }, nodes: out, truncated: w.nodes.length + 1 > max };
  }

  async act(win: UiaWindow, runtimeId: string, verb: UiaActVerb, value?: string): Promise<void> {
    this.desktopGate();
    this.calls.push(`act ${verb} ${runtimeId}${value !== undefined ? ` ${JSON.stringify(value)}` : ""}`);
    const w = this.state(win);
    if (this.staleActs > 0) {
      this.staleActs--;
      throw new UiaError("uia_stale", "the element is gone");
    }
    const n = w.nodes.find((x) => x.runtimeId === runtimeId);
    if (!n) throw new UiaError("uia_stale", "the element is gone");
    const need: Record<UiaActVerb, string> = { invoke: "Invoke", toggle: "Toggle", select: "SelectionItem", expand: "ExpandCollapse", collapse: "ExpandCollapse", focus: "", setvalue: "Value" };
    const p = need[verb];
    if (p && !(n.patterns ?? []).includes(p)) throw new UiaError("uia_not_supported", `${n.controlType} ${n.name ?? n.automationId} does not support ${p}`);
    if (verb === "setvalue") n.value = value ?? "";
    w.onAct?.(w, n, verb, value);
  }

  async read(win: UiaWindow, runtimeId: string, what: UiaReadWhat): Promise<string> {
    this.calls.push(`read ${what} ${runtimeId}`);
    const w = this.state(win);
    const n = w.nodes.find((x) => x.runtimeId === runtimeId);
    if (!n) throw new UiaError("uia_stale", "the element is gone");
    if (what === "Name") return n.name ?? "";
    if (n.password) throw new UiaError("uia_not_supported", "a password field is never read");
    return n.value ?? "";
  }

  async closeCreated(win: UiaWindow, runtimeId: string): Promise<void> {
    this.desktopGate();
    this.calls.push(`closeCreated ${runtimeId}`);
    const w = this.state(win);
    w.remove(runtimeId);
    w.onClose?.(w, runtimeId);
  }

  /** cu24: like the helper's CloseWindow, in its order; a save question is reported, never answered. */
  async closeWindow(win: UiaWindow): Promise<UiaCloseResult> {
    this.desktopGate();
    this.calls.push(`close ${win.handle} pid=${win.pid}`);
    const w = this.wins.find((x) => x.win.handle === win.handle);
    if (!w) return { state: "already_closed" };
    if (w.win.pid !== win.pid) throw new UiaError("uia_stale", `window ${win.handle} now belongs to another program; nothing was closed`);
    const refused = closeRefusal(w.win);
    if (refused) throw new UiaError("uia_not_supported", refused);
    if (w.elevated) throw new UiaError("uia_elevated", ELEVATED_REASON);
    if (w.asksToSave) return { state: "asks_to_save" };
    this.wins.splice(this.wins.indexOf(w), 1);
    return { state: "closed" };
  }

  async apps(): Promise<UiaStartApp[]> {
    this.calls.push("apps");
    return this.startApps.map((a) => ({ ...a }));
  }

  async launch(req: UiaLaunchRequest & { args?: string[] }): Promise<UiaWindow> {
    this.launches.push({ ...req });
    this.calls.push(`launch ${req.exe ? `exe=${req.exe}` : `appId=${req.appId ?? ""}`}`);
    const make = this.launchable[req.exe ? req.exe.toLowerCase() : (req.appId ?? "")];
    if (!make) throw new UiaError("uia_no_window", "started, but no window appeared in 15 s (it may be asking for administrator rights on the screen)");
    const w = this.addWindow(make());
    return { ...w.win };
  }

  // --- cu6a: background input, like the helper: a UIA pattern first for a click on an element, else window messages -----------
  // --- cu6b: route foreground (quiet-input check, then the window comes to the front) and system input (SendInput) on request,
  // and the input desktop checked before every act and picture, in the helper's order (uia-helper.ps1 InputAct).
  /** Keys and buttons pressed and not yet let go ("left", "ctrl", "vk41"...). */
  readonly held = new Set<string>();
  /** down / up / release (window messages), sendinput down / sendinput up (system input), in order. */
  readonly inputLog: string[] = [];
  /** The next N inputs fail right after their first press (a window that stops taking input mid-drag). */
  failInputAfterPress = 0;
  /** cu6b: the input desktop's name ("" = Windows would not name it, as while locked) and whether a UAC prompt is up. */
  inputDesktopName = "Default";
  consentPrompt = false;
  /** cu6b: milliseconds since the owner last touched keyboard or mouse (GetLastInputInfo). */
  ownerIdleMs = 60_000;
  /** cu6b: the handle of the window in front. */
  foreground?: string;

  private desktopGate(): void {
    const state = classifyInputDesktop(this.inputDesktopName, this.consentPrompt);
    if (state === "desktop_locked") throw new UiaError("desktop_locked", "the screen is locked; nothing was sent and no picture was taken");
    if (state === "secure_desktop") throw new UiaError("secure_desktop", "a Windows administrator prompt (UAC) is on the screen; nothing was sent, and Kheira never answers it");
  }
  async inputDesktop(): Promise<UiaDesktop> {
    return { name: this.inputDesktopName, state: classifyInputDesktop(this.inputDesktopName, this.consentPrompt) };
  }

  /** The checks every input passes first, in the helper's order. Answers how it is delivered and the window that was in front. */
  private begin(win: UiaWindow, verb: string, opts: UiaInputOpts & { at?: UiaInputTarget }): { w: FakeWindowState; system: boolean; front: boolean; prev?: string } {
    this.desktopGate();
    const w = this.state(win);
    if (w.elevated) throw new UiaError("uia_elevated", ELEVATED_REASON);
    const f = routeFields(opts, verb, opts.at !== undefined);
    const prev = this.foreground;
    if (f["route"] !== "foreground") return { w, system: false, front: false, prev };
    if (this.ownerIdleMs < UIA_QUIET_MS) throw new UiaError("user_active", `the owner used the keyboard or mouse in the last ${UIA_QUIET_MS / 1000} s; Kheira does not take the pointer or the focus from the owner`);
    this.calls.push(`front ${w.win.handle}`);
    this.foreground = w.win.handle;
    return { w, system: f["system"] === true, front: true, prev };
  }
  private done(b: { w: FakeWindowState; front: boolean; prev?: string }, route: UiaInputResult["route"], via: string, child?: string): UiaInputResult {
    return { delivered: true, route, via, ...(child ? { child } : {}), focusChanged: this.foreground !== b.prev, front: b.front, level: inputLevel(route, b.front) };
  }
  private spot(w: FakeWindowState, at: UiaInputTarget): string {
    if ("runtimeId" in at) {
      if (!w.nodes.some((n) => n.runtimeId === at.runtimeId)) throw new UiaError("uia_stale", "the element is not in the last snapshot of this window");
      return at.runtimeId;
    }
    if (!Number.isInteger(at.x) || !Number.isInteger(at.y) || at.x < 0 || at.y < 0 || at.x >= w.rect.w || at.y >= w.rect.h) throw new UiaError("uia_outside_window", `the point ${at.x},${at.y} is outside the window (${w.rect.w} x ${w.rect.h})`);
    return `${at.x},${at.y}`;
  }
  /**
   * Window messages (or, system, SendInput): presses the keys or buttons in order, lets them go in reverse; anything still held
   * on the way out is released. A UWP frame (backgroundRefused) takes no window messages even in front; SendInput reaches it.
   */
  private post(b: { w: FakeWindowState; system: boolean; front: boolean; prev?: string }, call: string, press: string[], via: string): UiaInputResult {
    if (!b.system && b.w.backgroundRefused) throw new UiaError("background_unavailable", b.w.backgroundRefused);
    this.calls.push(b.system ? `${call} system` : call);
    const tag = b.system ? "sendinput " : "";
    const mine: string[] = [];
    try {
      for (const k of press) {
        this.held.add(k);
        mine.push(k);
        this.inputLog.push(`${tag}down ${k}`);
        if (this.failInputAfterPress > 0) {
          this.failInputAfterPress--;
          throw new UiaError("uia_failed", "the window stopped taking input");
        }
      }
      for (const k of [...mine].reverse()) {
        this.held.delete(k);
        this.inputLog.push(`${tag}up ${k}`);
      }
      return b.system ? this.done(b, "system_input", "SendInput") : this.done(b, "window_message", via, b.w.win.className);
    } finally {
      for (const k of mine) {
        if (!this.held.delete(k)) continue;
        this.inputLog.push(`release ${k}`);
      }
    }
  }
  private async pointer(win: UiaWindow, at: UiaInputTarget, button: "left" | "right", count: 1 | 2, opts: UiaInputOpts = {}): Promise<UiaInputResult> {
    const b = this.begin(win, "click", { ...opts, at });
    const where = this.spot(b.w, at);
    const call = `input click ${where} ${button} x${count}`;
    if (!b.system && "runtimeId" in at && button === "left" && count === 1) {
      const n = b.w.nodes.find((x) => x.runtimeId === at.runtimeId)!;
      const verb = ([["Invoke", "invoke"], ["Toggle", "toggle"], ["ExpandCollapse", "expand"], ["SelectionItem", "select"]] as const).find(([pat]) => (n.patterns ?? []).includes(pat));
      if (verb) {
        this.calls.push(call);
        await this.act(win, n.runtimeId, verb[1]);
        return this.done(b, "uia_pattern", verb[0]);
      }
    }
    return this.post(b, call, [button], button === "right" ? "WM_RBUTTONDOWN/UP" : count === 2 ? "WM_LBUTTONDBLCLK" : "WM_LBUTTONDOWN/UP");
  }
  click(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult> {
    return this.pointer(win, at, "left", 1, opts);
  }
  doubleClick(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult> {
    return this.pointer(win, at, "left", 2, opts);
  }
  rightClick(win: UiaWindow, at: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult> {
    return this.pointer(win, at, "right", 1, opts);
  }
  private checkFocusedPassword(w: FakeWindowState): void {
    const f = w.nodes.find((n) => n.focused);
    if (f?.password) throw new UiaError("uia_not_supported", "a password field is never written by an agent; the owner types it");
  }
  async typeText(win: UiaWindow, text: string, opts: UiaInputOpts & { at?: UiaInputTarget } = {}): Promise<UiaInputResult> {
    const b = this.begin(win, "type", opts);
    if (opts.at) this.spot(b.w, opts.at);
    else this.checkFocusedPassword(b.w);
    if (!text) throw new UiaError("uia_not_supported", "there is no text to type");
    return { ...this.post(b, `input type ${text.length}`, [], "WM_CHAR"), ...this.unread(opts.at) };
  }
  async key(win: UiaWindow, key: string, opts: UiaInputOpts & { at?: UiaInputTarget } = {}): Promise<UiaInputResult> {
    const combo = parseKeyCombo(key);
    const b = this.begin(win, "key", opts);
    if (opts.at) this.spot(b.w, opts.at);
    else this.checkFocusedPassword(b.w);
    const hex = (v: number) => v.toString(16).padStart(2, "0");
    const mods: Record<number, string> = { 0x11: "ctrl", 0x10: "shift", 0x12: "alt" };
    const name = (v: number) => mods[v] ?? `vk${hex(v)}`;
    const sent = this.post(b, `input key ${[...combo.mods, combo.vk].map(hex).join("+")}`, [...combo.mods, combo.vk].map(name), "WM_KEYDOWN/UP");
    return { ...sent, ...this.unread(opts.at) };
  }
  async scroll(win: UiaWindow, at: UiaInputTarget, by: { dy?: number; dx?: number }, opts?: UiaInputOpts): Promise<UiaInputResult> {
    const b = this.begin(win, "scroll", { ...opts, at });
    const where = this.spot(b.w, at);
    return this.post(b, `input scroll ${where} ${by.dx ? `dx=${by.dx}` : `dy=${by.dy ?? 0}`}`, [], "WM_MOUSEWHEEL");
  }
  async drag(win: UiaWindow, from: UiaInputTarget, to: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult> {
    const b = this.begin(win, "drag", { ...opts, at: from });
    const a = this.spot(b.w, from);
    const z = this.spot(b.w, to);
    return this.post(b, `input drag ${a} -> ${z}`, ["left"], "WM_LBUTTONDOWN/MOUSEMOVE/UP");
  }
  async releaseInput(): Promise<number> {
    const n = this.held.size;
    for (const k of this.held) this.inputLog.push(`release ${k}`);
    this.held.clear();
    return n;
  }

  /** The picture the helper takes; `shotSize` is the window's size, scaled down to `maxW` like the real helper does. */
  shotSize = { w: 1600, h: 900 };
  async capture(win: UiaWindow, opts: { maxW?: number; quality?: number } = {}): Promise<UiaShot> {
    this.desktopGate();
    this.calls.push(`capture ${win.handle} maxW=${opts.maxW ?? ""} q=${opts.quality ?? ""}`);
    const w = this.state(win);
    if (w.minimised) throw new UiaError("uia_failed", "the window is minimised; restore it on the machine to see it");
    const tw = Math.min(this.shotSize.w, opts.maxW ?? 1280);
    return { jpeg: FAKE_JPEG_B64, w: tw, h: Math.max(1, Math.round((this.shotSize.h * tw) / this.shotSize.w)) };
  }

  async isElevated(win: UiaWindow): Promise<boolean | undefined> {
    this.calls.push("isElevated");
    return this.tokenKnown ? this.state(win).elevated : undefined;
  }

  async record(win: UiaWindow, onEvent: (e: UiaEvent) => void): Promise<{ stop(): Promise<void> }> {
    this.calls.push("record");
    this.state(win);
    this.sinks.push(onEvent);
    return {
      stop: async () => {
        this.calls.push("record.stop");
        this.sinks = this.sinks.filter((s) => s !== onEvent);
      },
    };
  }
}

// --- the two apps of the spike --------------------------------------------------------------------------------------

/** Calculator (UWP): buttons that take an Invoke; the display shows what was typed, and `plus`/`equal` work on it. */
export function fakeCalculator(): FakeWindowState {
  const w = new FakeWindowState({ handle: "100", title: "Calculator", className: "ApplicationFrameWindow", pid: 4776, process: "ApplicationFrameHost" });
  // cu2 (14:17:14): in the background Windows suspends Calculator's process; a message posted to its CoreWindow fails
  w.backgroundRefused = "Calculator is a UWP app that Windows suspends in the background; window messages do not reach it (bring it to the front, cu6b)";
  const display = w.add({ controlType: "Text", name: "Display is 0", automationId: "CalculatorResults", patterns: [] });
  for (let d = 0; d <= 9; d++) w.add({ controlType: "Button", name: ["Zero", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine"][d]!, automationId: `num${d}Button`, patterns: ["Invoke"] });
  for (const [id, name] of [["plusButton", "Plus"], ["equalButton", "Equals"], ["clearButton", "Clear"]] as const) w.add({ controlType: "Button", name, automationId: id, patterns: ["Invoke"] });
  let acc = "0";
  let pending: { a: number; op: "+" } | undefined;
  let fresh = true;
  w.onAct = (_s, n) => {
    const id = n.automationId ?? "";
    const digit = /^num(\d)Button$/.exec(id);
    if (digit) {
      acc = fresh || acc === "0" ? digit[1]! : acc + digit[1]!;
      fresh = false;
    } else if (id === "plusButton") {
      pending = { a: Number(acc), op: "+" };
      fresh = true;
    } else if (id === "equalButton") {
      if (pending) acc = String(pending.a + Number(acc));
      pending = undefined;
      fresh = true;
    } else if (id === "clearButton") {
      acc = "0";
      pending = undefined;
      fresh = true;
    }
    display.name = `Display is ${acc}`;
  };
  return w;
}

/**
 * Notepad (Win11, tabbed): it restores the owner's tabs on launch (`owner` tab titles, the first one selected, holding the
 * owner's text). "Add New Tab" opens an empty selected tab. Closing a tab with text asks to save; "Don't save" ends it.
 */
export function fakeNotepad(ownerTabs: { title: string; text: string }[] = [{ title: "owner-notes.txt", text: "private owner text" }]): FakeWindowState {
  const w = new FakeWindowState({ handle: "200", title: `${ownerTabs[0]?.title ?? "Untitled"} - Notepad`, className: "Notepad", pid: 9001, process: "Notepad" });
  const tabs: { rt: string; text: string }[] = [];
  const doc = w.add({ controlType: "Document", name: "Text editor", className: "RichEditD2DPT", patterns: ["Value", "Text"], value: "" });
  w.add({ controlType: "Button", name: "Add New Tab", automationId: "AddButton", patterns: ["Invoke"] });
  const select = (rt: string) => {
    for (const n of w.nodes) if (n.controlType === "TabItem") n.selected = n.runtimeId === rt;
    doc.value = tabs.find((t) => t.rt === rt)?.text ?? "";
  };
  ownerTabs.forEach((t, i) => {
    const n = w.add({ controlType: "TabItem", name: t.title, patterns: ["SelectionItem"], selected: i === 0 });
    tabs.push({ rt: n.runtimeId, text: t.text });
    if (i === 0) doc.value = t.text;
  });
  w.onAct = (_s, n, verb, value) => {
    if (n.automationId === "AddButton" && verb === "invoke") {
      const t = w.add({ controlType: "TabItem", name: "Untitled", patterns: ["SelectionItem"], selected: false });
      tabs.push({ rt: t.runtimeId, text: "" });
      select(t.runtimeId);
    } else if (n === doc && verb === "setvalue") {
      const sel = w.nodes.find((x) => x.controlType === "TabItem" && x.selected);
      const tab = tabs.find((x) => x.rt === sel?.runtimeId);
      if (tab) tab.text = value ?? "";
    } else if (n.controlType === "TabItem" && verb === "select") select(n.runtimeId);
  };
  w.onClose = (_s, rt) => {
    const i = tabs.findIndex((t) => t.rt === rt);
    if (i >= 0) tabs.splice(i, 1);
    const first = tabs[0];
    if (first) select(first.rt);
  };
  return w;
}
