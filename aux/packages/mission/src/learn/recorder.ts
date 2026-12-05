// Records what the owner does by hand in an app on the canvas (R72). The canvas page sends each batch of the owner's
// input events (the same events the pane forwards: down/up, wheel, key_down, text) BEFORE the pane receives them; a click
// is matched against a fresh snapshot of the pane, so the element under the pointer is the one the owner meant.
// Kept steps: click (role, name, point), type (text; never for a secret field), key, scroll, select, navigate.

import { secretField, secretText } from "./redact.ts";
import { directChange } from "./direct.ts";
import { switchPlan, type SwitchPlan } from "./goal.ts";
import { showsEnd } from "./replay.ts";
import { learnVocabFromChange } from "./vocab.ts";
import type { AddressVocabEntry, Box, DirectWay, LearnPanePort, LearnStep, LearnTarget, PaneRef, PaneView } from "./types.ts";

export interface RecTargetHint {
  role?: string;
  name?: string;
  sensitive?: boolean;
  box?: Box;
  /** D94: the on/off state the page shows for a switch (aria-checked / aria-pressed) */
  checked?: boolean | "mixed";
  pressed?: boolean;
  /** D108d: the page showed the control closed (aria-expanded false), and the role|name of everything on the page before the click */
  expanded?: boolean;
  seen?: string[];
}

/** D108d: how a control is told apart from the others on a page (role and name, lower case). */
export const controlKey = (role: string | undefined, name: string | undefined): string => `${(role ?? "").toLowerCase()}|${(name ?? "").trim().toLowerCase()}`;

/** The pane's input event shape (pane/src/index.ts InputEvent), structurally, plus optional page-listener hints (R79). */
export type RecInputEvent =
  | { type: "move"; x: number; y: number }
  | { type: "down" | "up" | "tap"; x: number; y: number; button?: "left" | "middle" | "right"; clicks?: number; mods?: number; target?: RecTargetHint; vw?: number; vh?: number; url?: string }
  | { type: "select"; x: number; y: number; target?: RecTargetHint; vw?: number; vh?: number; url?: string }
  | { type: "wheel"; x: number; y: number; dx: number; dy: number; mods?: number }
  | { type: "key_down" | "key_up"; key: string; code?: string; mods?: number; text?: string; secret?: boolean; target?: RecTargetHint; vw?: number; vh?: number; url?: string }
  | { type: "text"; text: string; secret?: boolean; chars?: number; target?: RecTargetHint; vw?: number; vh?: number; url?: string };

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

/** D96: how long after a switch click the recorder keeps looking for the address change (ms), how often, and the most looks. */
export const DIRECT_LOOK_WINDOW_MS = 1500;
const DIRECT_LOOK_EVERY_MS = 300;
const DIRECT_LOOK_MAX = 6;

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
  /** D95 + R118: the direct way (1 to 3 address parameters) of a control step whose end state showed afterwards, by step index. */
  readonly direct = new Map<number, DirectWay>();
  /** R118: address vocabulary entries learned from control steps, by step index. */
  readonly vocab = new Map<number, AddressVocabEntry[]>();
  /** D95 + R118: a control step just recorded: the address before it, looked at again when the next input arrives (the pane has not yet received that one). */
  /** D108d: the last click that opened a popover (the page showed it closed): its step index and what the page held before it */
  private opener: { index: number; seen: Set<string> } | undefined;
  private pending: { index: number; before: string; plan: SwitchPlan | null; target: LearnTarget; at: number } | undefined;

  private readonly port: LearnPanePort;
  private readonly paneId: string;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(port: LearnPanePort, paneId: string, now: () => number = Date.now, sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms))) {
    this.port = port;
    this.paneId = paneId;
    this.now = now;
    this.sleep = sleep;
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
  private overrideAt: number | undefined;

  feed(events: RecInputEvent[], at?: number): Promise<void> {
    const run = this.chain.then(async () => {
      this.overrideAt = at;
      try {
        for (const ev of events.slice(0, MAX_EVENTS_PER_BATCH)) await this.one(ev);
        if (events.length > MAX_EVENTS_PER_BATCH) this.dropped += events.length - MAX_EVENTS_PER_BATCH;
      } finally {
        this.overrideAt = undefined;
      }
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /** Ends the recording: the last typed text and scroll become steps. */
  async finish(): Promise<LearnStep[]> {
    await this.chain;
    await this.checkPending(true);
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
    this.times.push(this.overrideAt ?? this.now());
  }

  /**
   * D95: did the switch step change the address in one spot while the page then showed the end state? Then that address change is
   * the skill's direct way. Looks at the page structure only (the end state by role, name and on/off state, never pixels).
   */
  private async checkPending(_final = false): Promise<void> {
    const p = this.pending;
    if (!p) return;
    this.pending = undefined;
    // D96 (D95 review): an app may change its address a moment after the click, and the next input can come right away. So the
    // looking goes on for up to DIRECT_LOOK_WINDOW_MS after the click (a few short looks) before deciding there is no direct way.
    // A look count caps it as well, so a frozen clock cannot spin.
    const maxLooks = p.plan ? DIRECT_LOOK_MAX : 1;
    for (let n = 0; n < maxLooks; n++) {
      if (n > 0) {
        if (this.now() - p.at >= DIRECT_LOOK_WINDOW_MS) return;
        await this.sleep(DIRECT_LOOK_EVERY_MS);
      }
      let v: PaneView;
      try {
        v = await this.port.view(this.paneId);
      } catch {
        return;
      }
      if (p.plan && !showsEnd(p.plan, p.target, v)) continue;
      const entries = learnVocabFromChange(p.before, v.url, p.target.name);
      if (entries.length > 0) this.vocab.set(p.index, entries);
      const way = directChange(p.before, v.url);
      if (way) {
        this.direct.set(p.index, way);
        return;
      }
      if (!p.plan) return;
    }
  }

  private async one(ev: RecInputEvent): Promise<void> {
    if (ev.type !== "move" && ev.type !== "up" && ev.type !== "key_up") await this.checkPending();
    switch (ev.type) {
      case "down":
      case "tap":
        return this.click(ev);
      case "select":
        return this.select(ev);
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
        this.addText(ev.text, ev.secret, ev.chars, ev.target, ev.vw, ev.vh);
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
    let hit: { role?: string; name?: string; sensitive?: boolean; checked?: boolean | "mixed"; pressed?: boolean; expanded?: boolean } | undefined;
    let vw = 0;
    let vh = 0;
    let seenUrl: string | undefined;
    let seenKeys: Set<string> | undefined;
    if (ev.target) {
      if (ev.url) {
        this.noteUrl(ev.url, true);
        seenUrl = ev.url;
      }
      hit = ev.target;
      if (ev.target.seen) seenKeys = new Set(ev.target.seen);
      vw = ev.vw ?? 0;
      vh = ev.vh ?? 0;
    } else {
      let view: PaneView | undefined;
      try {
        view = await this.port.view(this.paneId);
      } catch {
        view = undefined;
      }
      if (view) {
        this.noteUrl(view.url, true);
        seenUrl = view.url;
      }
      hit = view ? elementAt(view.refs, ev.x, ev.y) : undefined;
      if (view) seenKeys = new Set(view.refs.map((r) => controlKey(r.role, r.name)));
      vw = view?.viewport.w ?? 0;
      vh = view?.viewport.h ?? 0;
    }
    const target: LearnTarget = {
      role: hit?.role ?? "",
      name: (hit?.name ?? "").slice(0, 200),
      point: { x: Math.round(ev.x), y: Math.round(ev.y) },
      vw,
      vh,
      ...(typeof hit?.pressed === "boolean" ? { on: hit.pressed } : typeof hit?.checked === "boolean" ? { on: hit.checked } : {}),
    };
    const secret = hit ? secretField(hit) : false;
    // D95 + R118: remember the address before a control click to see after the click whether the address moved
    let before: string | undefined = seenUrl;
    const plan = !secret && target.name ? switchPlan(target) : null;
    if (plan && !before) {
      try {
        before = (await this.port.view(this.paneId)).url;
      } catch {
        before = undefined;
      }
    }
    this.lastClick = { target, secret, at: this.now() };
    this.mayNavigate = true;
    const button = ev.button && ev.button !== "left" ? ev.button : undefined;
    const had = this.steps.length;
    // D108d: the step right after a popover opener that was already on the page before the opener was clicked: the opener led nowhere
    const op = this.opener;
    this.opener = undefined;
    if (op && had === op.index + 1 && target.name && op.seen.has(controlKey(target.role, target.name))) {
      const prevStep = this.steps[op.index];
      if (prevStep && (prevStep.kind === "click" || prevStep.kind === "select")) prevStep.target.idleOpener = true;
    }
    if (CHOICE_ROLES.has(target.role) && target.name) this.push({ kind: "select", target });
    else this.push({ kind: "click", target, ...(button ? { button } : {}), ...(clicks > 1 ? { clicks } : {}) });
    if (hit?.expanded === false && target.name && seenKeys && this.steps.length > had) this.opener = { index: had, seen: seenKeys };
    if (!secret && target.name && before && this.steps.length > had) this.pending = { index: had, before, plan, target, at: this.now() };
  }

  private select(ev: Extract<RecInputEvent, { type: "select" }>): void {
    this.flushText();
    this.flushWheel();
    if (ev.url) this.noteUrl(ev.url, true);
    const target: LearnTarget = {
      role: ev.target?.role || "option",
      name: (ev.target?.name ?? "").slice(0, 200),
      point: { x: Math.round(ev.x), y: Math.round(ev.y) },
      vw: ev.vw ?? 0,
      vh: ev.vh ?? 0,
    };
    this.mayNavigate = false;
    this.push({ kind: "select", target });
  }

  private key(ev: Extract<RecInputEvent, { type: "key_down" }>): void {
    const mods = modNames(ev.mods);
    if (ev.text !== undefined && ev.text !== "" && mods.length === 0 && ev.key.length === 1) {
      this.flushWheel();
      this.addText(ev.text, ev.secret, undefined, ev.target, ev.vw, ev.vh);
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

  private addText(text: string, secretFlag?: boolean, explicitChars?: number, targetHint?: RecTargetHint, vw?: number, vh?: number): void {
    const isSecret = secretFlag === true || (targetHint ? secretField(targetHint) : false);
    if (!isSecret && text === "") return;
    if (this.buf.chars === 0) {
      if (targetHint && !this.lastClick) {
        const bx = targetHint.box;
        this.buf.target = {
          role: targetHint.role ?? "",
          name: (targetHint.name ?? "").slice(0, 200),
          point: bx ? { x: Math.round(bx.x + bx.w / 2), y: Math.round(bx.y + bx.h / 2) } : { x: 0, y: 0 },
          vw: vw ?? 0,
          vh: vh ?? 0,
        };
      } else {
        this.buf.target = this.lastClick?.target;
      }
      this.buf.secret = isSecret || (this.lastClick?.secret ?? false);
    } else if (isSecret) {
      this.buf.secret = true;
    }
    const n = typeof explicitChars === "number" && explicitChars > 0 ? explicitChars : Array.from(text).length;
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
