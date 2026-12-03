// A stub UIA layer for the offline tests: a small in-memory desktop with a Calculator and a Notepad that behave like the
// ones of the spike (Invoke order matters, Notepad restores the owner's tabs, the Document takes a value, a scratch tab is
// closed with a "Don't save" prompt). Nothing here touches Windows.

import {
  UiaError,
  type UiaActVerb,
  type UiaEvent,
  type UiaLaunchRequest,
  type UiaLayer,
  type UiaNode,
  type UiaReadWhat,
  type UiaShot,
  type UiaSnapshot,
  type UiaStartApp,
  type UiaWindow,
} from "./types.ts";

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
}

interface FakeNode extends FakeNodeInit {
  runtimeId: string;
}

/** A 1x1 JPEG (real file bytes), the picture the fake takes of every window. */
export const FAKE_JPEG_B64 =
  "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=";

export class FakeWindowState {
  win: UiaWindow;
  /** R100a: a minimised window cannot be pictured (the real helper says so and does not restore it). */
  minimised = false;
  nodes: FakeNode[] = [];
  elevated = false;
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
  /** D67: every launch request the layer received (program path and arguments included). */
  readonly launches: Array<UiaLaunchRequest & { args?: string[] }> = [];
  /** Throw `uia_stale` from the next N acts (a control that vanished mid-walk). */
  staleActs = 0;
  /** Events the next record() delivers when `emit` is called. */
  private sinks: ((e: UiaEvent) => void)[] = [];
  /** true: the helper reports the token; undefined: it cannot tell. */
  tokenKnown = true;

  /** R81: the Start menu list `apps()` answers. */
  startApps: UiaStartApp[] = [];
  /** R81: what a launch opens, by built-in file name (lower case, `notepad.exe`) or by AppID; the window appears on launch. A launch with no entry opens nothing. */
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
    this.calls.push(`closeCreated ${runtimeId}`);
    const w = this.state(win);
    w.remove(runtimeId);
    w.onClose?.(w, runtimeId);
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

  /** R100a: the picture the helper takes; `shotSize` is the window's size, scaled down to `maxW` like the real helper does. */
  shotSize = { w: 1600, h: 900 };
  async capture(win: UiaWindow, opts: { maxW?: number; quality?: number } = {}): Promise<UiaShot> {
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
