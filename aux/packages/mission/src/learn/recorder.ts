// Records what the owner does by hand in an app on the canvas (R72). The canvas page sends each batch of the owner's
// input events (the same events the pane forwards: down/up, wheel, key_down, text) BEFORE the pane receives them; a click
// is matched against a fresh snapshot of the pane, so the element under the pointer is the one the owner meant.
// Kept steps: click (role, name, point), type (text; never for a secret field), key, scroll, select, navigate.

import { secretField, secretText } from "./redact.ts";
import type { Box, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

/** The pane's input event shape (pane/src/index.ts InputEvent), structurally, as the canvas sends it. */
export type RecInputEvent =
  | { type: "move"; x: number; y: number }
  | { type: "down" | "up" | "tap"; x: number; y: number; button?: "left" | "middle" | "right"; clicks?: number; mods?: number }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number; mods?: number }
  | { type: "key_down" | "key_up"; key: string; code?: string; mods?: number; text?: string }
  | { type: "text"; text: string };

export const MAX_STEPS = 200;
const MAX_TEXT = 500;
const MAX_EVENTS_PER_BATCH = 128;
/** Roles whose click is a choice from a list. */
const CHOICE_ROLES = new Set(["option", "menuitem", "menuitemradio", "menuitemcheckbox", "treeitem", "listitem-option"]);

function contains(b: Box, x: number, y: number): boolean {
  return x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h;
}

/** The element under (x, y): the smallest box that holds the point (a button inside a card, not the card). */
export function elementAt(refs: PaneRef[], x: number, y: number): PaneRef | undefined {
  let best: PaneRef | undefined;
  let area = Infinity;
  for (const r of refs) {
    if (!r.box || !contains(r.box, x, y)) continue;
    const a = r.box.w * r.box.h;
    if (a <= area) {
      area = a;
      best = r;
    }
  }
  return best;
}

export function modNames(mods: number | undefined): string[] {
  const m = typeof mods === "number" ? mods : 0;
  const out: string[] = [];
  if (m & 2) out.push("Control");
  if (m & 1) out.push("Alt");
  if (m & 4) out.push("Meta");
  return out; // Shift alone is part of the typed character
}

export interface RecorderState {
  steps: number;
  secrets: number;
  last: string;
}

export class Recorder {
  readonly steps: LearnStep[] = [];
  /** Epoch ms each kept step was recorded at (parallel to steps); the Learn API session links captured calls to steps by it (R75-2). */
  readonly times: number[] = [];
  startUrl = "";
  private lastUrl = "";
  private chain: Promise<unknown> = Promise.resolve();
  private buf = { text: "", chars: 0, secret: false, target: undefined as LearnTarget | undefined };
  private lastClick: { target: LearnTarget; secret: boolean; at: number } | undefined;
  private wheel: { point: { x: number; y: number }; dx: number; dy: number } | undefined;
  /** What the previous step could have done to the address: a click or an Enter leads to a new page by itself. */
  private mayNavigate = false;
  dropped = 0;

  private readonly port: LearnPanePort;
  private readonly paneId: string;
  private readonly now: () => number;

  constructor(port: LearnPanePort, paneId: string, now: () => number = Date.now) {
    this.port = port;
    this.paneId = paneId;
    this.now = now;
  }

  /** Starts: remembers the page the owner starts on (the replay goes there first when it is elsewhere). */
  async begin(): Promise<void> {
    const v = await this.port.view(this.paneId);
    this.startUrl = v.url;
    this.lastUrl = v.url;
  }

  state(): RecorderState {
    const last = this.steps[this.steps.length - 1];
    return {
      steps: this.steps.length + (this.buf.chars > 0 ? 1 : 0),
      secrets: this.steps.filter((s) => s.kind === "type" && s.secret).length + (this.buf.secret && this.buf.chars > 0 ? 1 : 0),
      last: last ? last.kind : "",
    };
  }

  /** Feeds one batch; resolves when every event of it was looked at (so the canvas may deliver the batch). */
  feed(events: RecInputEvent[]): Promise<void> {
    const run = this.chain.then(async () => {
      for (const ev of events.slice(0, MAX_EVENTS_PER_BATCH)) await this.one(ev);
      if (events.length > MAX_EVENTS_PER_BATCH) this.dropped += events.length - MAX_EVENTS_PER_BATCH;
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Ends the recording: the last typed text and scroll become steps. */
  async finish(): Promise<LearnStep[]> {
    await this.chain;
    this.flushText();
    this.flushWheel();
    return this.steps.slice();
  }

  private push(step: LearnStep): void {
    if (this.steps.length >= MAX_STEPS) {
      this.dropped++;
      return;
    }
    this.steps.push(step);
    this.times.push(this.now());
  }

  private async one(ev: RecInputEvent): Promise<void> {
    switch (ev.type) {
      case "down":
      case "tap":
        return this.click(ev);
      case "wheel":
        this.flushText();
        if (this.wheel) {
          this.wheel.dx += ev.dx;
          this.wheel.dy += ev.dy;
        } else this.wheel = { point: { x: Math.round(ev.x), y: Math.round(ev.y) }, dx: ev.dx, dy: ev.dy };
        return;
      case "key_down":
        return this.key(ev);
      case "text":
        this.flushWheel();
        this.addText(ev.text);
        return;
      default:
        return; // move, up, key_up carry nothing a replay needs
    }
  }

  private async click(ev: Extract<RecInputEvent, { type: "down" | "tap" }>): Promise<void> {
    this.flushText();
    this.flushWheel();
    const clicks = ev.clicks ?? 1;
    const prev = this.steps[this.steps.length - 1];
    // the second down of a double click joins the first click
    if (clicks > 1 && prev?.kind === "click" && Math.abs(prev.target.point.x - ev.x) < 6 && Math.abs(prev.target.point.y - ev.y) < 6) {
      prev.clicks = clicks;
      return;
    }
    let view: PaneView | undefined;
    try {
      view = await this.port.view(this.paneId);
    } catch {
      view = undefined;
    }
    if (view) this.noteUrl(view.url, true);
    const hit = view ? elementAt(view.refs, ev.x, ev.y) : undefined;
    const target: LearnTarget = {
      role: hit?.role ?? "",
      name: (hit?.name ?? "").slice(0, 200),
      point: { x: Math.round(ev.x), y: Math.round(ev.y) },
      vw: view?.viewport.w ?? 0,
      vh: view?.viewport.h ?? 0,
    };
    const secret = hit ? secretField(hit) : false;
    this.lastClick = { target, secret, at: this.now() };
    this.mayNavigate = true;
    const button = ev.button && ev.button !== "left" ? ev.button : undefined;
    if (CHOICE_ROLES.has(target.role) && target.name) this.push({ kind: "select", target });
    else this.push({ kind: "click", target, ...(button ? { button } : {}), ...(clicks > 1 ? { clicks } : {}) });
  }

  private key(ev: Extract<RecInputEvent, { type: "key_down" }>): void {
    const mods = modNames(ev.mods);
    if (ev.text !== undefined && ev.text !== "" && mods.length === 0 && ev.key.length === 1) {
      this.flushWheel();
      this.addText(ev.text);
      return;
    }
    if (ev.key === "Backspace" && mods.length === 0 && this.buf.chars > 0) {
      this.buf.text = Array.from(this.buf.text).slice(0, -1).join("");
      this.buf.chars = Math.max(0, this.buf.chars - 1);
      return;
    }
    if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(ev.key)) return;
    this.flushText();
    this.flushWheel();
    this.push({ kind: "key", key: ev.key, ...(mods.length ? { modifiers: mods } : {}) });
    if (ev.key === "Enter") this.mayNavigate = true;
  }

  private addText(text: string): void {
    if (text === "") return;
    if (this.buf.chars === 0) {
      this.buf.target = this.lastClick?.target;
      this.buf.secret = this.lastClick?.secret ?? false;
    }
    const n = Array.from(text).length;
    this.buf.chars += n;
    // text typed into a secret field is never kept, not even in memory until the step is made
    if (!this.buf.secret && this.buf.text.length < MAX_TEXT) this.buf.text += text;
  }

  private flushText(): void {
    if (this.buf.chars === 0) return;
    const b = this.buf;
    this.buf = { text: "", chars: 0, secret: false, target: undefined };
    const target = b.target;
    const secret = b.secret || secretText(b.text) || (target ? secretField({ name: target.name }) : false);
    if (secret) this.push({ kind: "type", ...(target ? { target } : {}), secret: true, chars: b.chars });
    else this.push({ kind: "type", ...(target ? { target } : {}), text: b.text, chars: b.chars });
    this.mayNavigate = false; // typing does not change the address (an Enter after it does, and says so)
  }

  private flushWheel(): void {
    if (!this.wheel) return;
    const w = this.wheel;
    this.wheel = undefined;
    if (Math.abs(w.dx) < 1 && Math.abs(w.dy) < 1) return;
    this.push({ kind: "scroll", point: w.point, dx: Math.round(w.dx), dy: Math.round(w.dy) });
    this.mayNavigate = false; // scrolling does not change the address
  }

  /** A page change nobody caused (no click or Enter before it) was a navigation by the owner. */
  private noteUrl(url: string, beforeClick: boolean): void {
    if (url && this.lastUrl && url !== this.lastUrl && beforeClick && !this.mayNavigate) {
      this.push({ kind: "navigate", url });
    }
    this.lastUrl = url || this.lastUrl;
    this.mayNavigate = false;
  }
}
