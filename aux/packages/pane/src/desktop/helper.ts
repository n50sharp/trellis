// The real UIA layer: a client for the user-session helper (helper/uia-helper.ps1) and the code that starts it.
//
// Why a helper: TrellisAux and trellisd run as SYSTEM in session 0, which has an empty desktop (spike section 2: 0 top-level
// windows over ssh). UI Automation only sees the desktop of the process that calls it, so the calls are made by a small
// PowerShell process in the owner's session. It connects OUT to a loopback listener of this node (a one-use token proves it
// is the helper we started); nothing else listens, nothing is exposed on the network.
//
// Launch paths: `direct` (aux already runs in the owner's session, for a user-level install) spawns powershell itself; `task`
// (aux is SYSTEM in session 0) registers a ONE-OFF scheduled task whose principal is the logged-in user with LogonType
// Interactive and RunLevel Limited (the PowerShell form of schtasks /IT, proven in the spike: the helper starts in session 1
// about 1.5 s later), and always unregisters it when the helper ends. It never creates or changes TrellisAux or TrellisBoot.
//
// Input (v1.4.0, design docs/v1.4.0/cu0-computer-use-design.md sections 4 and 6.4): cu6a background routes (levels 4 and 3);
// cu6b the foreground route (level 2) and system input (level 1), sent only when the caller asks (owner's yes: cu8), the
// quiet-input check (user_active) and the locked / secure desktop check (desktop_locked / secure_desktop) in the helper.

import net from "node:net";
import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  UiaError,
  UIA_SHOT_MAX_W,
  UIA_SHOT_QUALITY,
  type UiaActVerb,
  type UiaCloseResult,
  type UiaDesktop,
  type UiaErrorCode,
  type UiaEvent,
  type UiaInputLevel,
  type UiaInputOpts,
  type UiaInputResult,
  type UiaInputRoute,
  type UiaInputTarget,
  type UiaKeyCombo,
  type UiaLaunchRequest,
  type UiaLayer,
  type UiaReadWhat,
  type UiaShot,
  type UiaSnapshot,
  type UiaStartApp,
  type UiaWindow,
} from "./types.ts";

export interface HelperHello {
  pid: number;
  session: number;
  user: string;
  elevated: boolean;
}

interface Pending {
  method: string;
  /** v1.4.7 nc4: true once the request line was written to the socket without a write error. */
  written: boolean;
  resolve(v: unknown): void;
  reject(e: unknown): void;
  timer: NodeJS.Timeout;
}

const CODES = new Set<string>(["uia_unavailable", "uia_no_window", "uia_elevated", "uia_stale", "uia_not_supported", "uia_failed", "uia_timeout", "uia_outcome_unknown", "background_unavailable", "uia_outside_window", "user_active", "desktop_locked", "secure_desktop"]);

/** v1.4.7 nc4: helper methods that act on a window or control; losing their answer leaves the outcome unknown. */
const ACT_METHODS = new Set<string>(["act", "input", "closeCreated", "close"]);
const outcomeUnknown = (m: string, why: string): UiaError =>
  new UiaError(
    "uia_outcome_unknown",
    `${why} for ${m}; the action may have happened. Take a new desktop_snapshot and check the window before doing it again.`,
  );

// --- v1.4.0 cu6a: background input (design docs/v1.4.0/cu0-computer-use-design.md section 4; cu2-input-spike.md) -------------

const MOD_VK: Record<string, number> = { ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12 };
const NAMED_VK: Record<string, number> = {
  enter: 0x0d, return: 0x0d, tab: 0x09, esc: 0x1b, escape: 0x1b, backspace: 0x08, space: 0x20, delete: 0x2e, del: 0x2e, insert: 0x2d,
  home: 0x24, end: 0x23, pageup: 0x21, pagedown: 0x22, left: 0x25, up: 0x26, right: 0x27, down: 0x28,
  ctrl: 0x11, control: 0x11, shift: 0x10, alt: 0x12,
};
const keyRefused = (k: string): UiaError => new UiaError("uia_not_supported", `the key "${k}" is not one Kheira sends (a letter, a digit, F1-F24, Enter, Tab, Esc, Backspace, Delete, Insert, Home, End, PageUp, PageDown, arrows, Space, with ctrl/shift/alt)`);

/** "ctrl+shift+Left" to virtual-key codes. The Windows key is refused: posted to one window it means nothing, and it is system input. */
export function parseKeyCombo(text: string): UiaKeyCombo {
  const parts = text.split("+").map((x) => x.trim().toLowerCase());
  const last = parts.pop() ?? "";
  const mods: number[] = [];
  for (const m of parts) {
    const vk = MOD_VK[m];
    if (vk === undefined || mods.includes(vk)) throw keyRefused(text);
    mods.push(vk);
  }
  let vk: number | undefined = NAMED_VK[last];
  if (vk === undefined && /^[a-z0-9]$/.test(last)) vk = last.toUpperCase().charCodeAt(0);
  const f = /^f([1-9]|1[0-9]|2[0-4])$/.exec(last);
  if (vk === undefined && f) vk = 0x6f + Number(f[1]);
  if (vk === undefined) throw keyRefused(text);
  return { mods, vk };
}

const MAX_TEXT = 4000;
const MAX_NOTCHES = 20;
const outside = (why: string): UiaError => new UiaError("uia_outside_window", why);
/** A point is whole, non-negative window pixels (the helper checks the far edges against the window's rect). */
function checkTarget(t: UiaInputTarget): UiaInputTarget {
  if ("runtimeId" in t) {
    if (typeof t.runtimeId !== "string" || !t.runtimeId) throw new UiaError("uia_stale", "no element given");
    return { runtimeId: t.runtimeId };
  }
  if (!Number.isInteger(t.x) || !Number.isInteger(t.y)) throw outside(`the point ${t.x},${t.y} is not whole window pixels`);
  if (t.x < 0 || t.y < 0) throw outside(`the point ${t.x},${t.y} is outside the window`);
  return { x: t.x, y: t.y };
}
// --- v1.4.0 cu6b: foreground (level 2) and system (level 1) input, the quiet-input check and the desktop check ----------------
// (design section 4 and 6.4; the helper does the checks, uia-helper.ps1 TrellisUiaFront; the owner's yes is the driver's, cu8)

/** The design's ladder level of a delivered input: SendInput 1, brought to the front 2, window messages 3, a UIA pattern 4. */
export function inputLevel(route: UiaInputRoute, front: boolean): UiaInputLevel {
  if (route === "system_input") return 1;
  if (front) return 2;
  return route === "window_message" ? 3 : 4;
}

/**
 * The helper's reading of the input desktop (TrellisUiaFront.DesktopState, same table): a UAC prompt (consent.exe in the
 * owner's session) is secure_desktop wherever it shows; else the owner's "Default" desktop is ok; anything else (Winlogon,
 * the screen saver, or a desktop Windows refuses to name, which is what a locked session gives) is desktop_locked.
 */
export function classifyInputDesktop(name: string, consentPrompt: boolean): UiaDesktop["state"] {
  if (consentPrompt) return "secure_desktop";
  return name.toLowerCase() === "default" ? "ok" : "desktop_locked";
}

/** The route fields of an input request: none at all for the background (the default), so the helper cannot go to the front unasked. */
export function routeFields(opts: UiaInputOpts, verb: string, at: boolean): Record<string, unknown> {
  const route = opts.route ?? "background";
  if (route !== "background" && route !== "foreground") throw new UiaError("uia_not_supported", `unknown input route ${String(route)}`);
  if (opts.system && route !== "foreground") throw new UiaError("uia_not_supported", "system keyboard and mouse input (level 1) is only sent with route foreground, after the owner's yes");
  if (opts.system && at && (verb === "type" || verb === "key")) throw new UiaError("uia_not_supported", "system typing goes to the control that has the focus; click the spot first");
  return { ...(route === "foreground" ? { route } : {}), ...(opts.system ? { system: true } : {}) };
}

// --- v1.4.0 cu24: closing a window (uia-helper.ps1 CloseWindow; the web route is cu25) ----------------------------------------

/** Programs whose windows Kheira never closes: what the helper never starts, and the terminal a shell's window belongs to. */
export const CLOSE_REFUSED: ReadonlySet<string> = new Set([
  "cmd", "powershell", "pwsh", "wt", "wscript", "cscript", "mshta", "regedit", "reg", "rundll32", "msiexec", "mmc", "taskmgr", "control", "powershell_ise", "conhost", "bash", "wsl",
  "windowsterminal", "openconsole",
]);

/** Why Kheira does not close this window, or undefined. The helper checks the same again on the window as it is then. */
export function closeRefusal(win: Pick<UiaWindow, "process" | "className">): string | undefined {
  const name = win.process.toLowerCase();
  if (CLOSE_REFUSED.has(name)) return `Kheira does not close ${win.process}: shells and system tools are not allowed`;
  if (name === "explorer" && win.className !== "CabinetWClass") return "Kheira does not close the desktop or the taskbar";
  return undefined;
}

const cancelled = (): UiaError => new UiaError("uia_failed", "the input was cancelled; every key and button the helper held was released");

/** Speaks to one connected helper. Every method can throw a UiaError. */
export class UiaHelperClient implements UiaLayer {
  readonly hello: HelperHello;
  private readonly socket: net.Socket;
  private readonly pending = new Map<number, Pending>();
  private readonly sinks = new Map<string, (e: UiaEvent) => void>();
  private seq = 0;
  private closed = false;
  private onClosed: (() => void)[] = [];
  /** Milliseconds a request may take before it is a `uia_timeout` (a snapshot of a big window can take seconds). */
  timeoutMs = 60_000;

  constructor(socket: net.Socket, hello: HelperHello, rest: string) {
    this.socket = socket;
    this.hello = hello;
    let buf = rest;
    const drain = () => {
      let i: number;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) this.line(line);
      }
    };
    socket.setEncoding("utf8");
    socket.on("data", (d: string) => {
      buf += d;
      drain();
    });
    const end = () => {
      if (this.closed) return;
      this.closed = true;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        if (p.written && ACT_METHODS.has(p.method)) {
          p.reject(outcomeUnknown(p.method, "the link to the UI Automation helper dropped after the request was written"));
        } else {
          p.reject(new UiaError("uia_unavailable", "the UI Automation helper stopped"));
        }
      }
      this.pending.clear();
      for (const f of this.onClosed) f();
    };
    socket.on("close", end);
    socket.on("error", end);
    drain();
  }

  private line(line: string): void {
    let m: { id?: number; ok?: boolean; r?: unknown; e?: { code?: string; message?: string }; ev?: UiaEvent; rec?: string };
    try {
      m = JSON.parse(line);
    } catch {
      return;
    }
    if (m.ev && m.rec) {
      this.sinks.get(m.rec)?.(m.ev);
      return;
    }
    const p = m.id !== undefined ? this.pending.get(m.id) : undefined;
    if (!p) return;
    this.pending.delete(m.id!);
    clearTimeout(p.timer);
    if (m.ok) p.resolve(m.r ?? null);
    else p.reject(new UiaError((CODES.has(m.e?.code ?? "") ? m.e!.code : "uia_failed") as UiaErrorCode, m.e?.message ?? "the helper failed without a message"));
  }

  get alive(): boolean {
    return !this.closed;
  }
  onClose(f: () => void): void {
    if (this.closed) f();
    else this.onClosed.push(f);
  }

  request<T = unknown>(m: string, p: Record<string, unknown> = {}, timeoutMs = this.timeoutMs): Promise<T> {
    if (this.closed || this.socket.destroyed || !this.socket.writable) return Promise.reject(new UiaError("uia_unavailable", "the UI Automation helper is not running"));
    const id = ++this.seq;
    return new Promise<T>((resolve, reject) => {
      const entry: Pending = { method: m, written: false, resolve: resolve as (v: unknown) => void, reject, timer: undefined as unknown as NodeJS.Timeout };
      const timer = setTimeout(() => {
        if (!this.pending.delete(id)) return;
        if (entry.written && ACT_METHODS.has(m)) {
          reject(outcomeUnknown(m, `the UI Automation helper did not answer ${m} within ${Math.round(timeoutMs / 1000)} s`));
        } else {
          reject(new UiaError("uia_timeout", `the UI Automation helper did not answer ${m} within ${Math.round(timeoutMs / 1000)} s`));
        }
      }, timeoutMs);
      timer.unref?.();
      entry.timer = timer;
      this.pending.set(id, entry);
      this.socket.write(JSON.stringify({ id, m, p }) + "\n", (err) => {
        if (err) {
          clearTimeout(timer);
          if (this.pending.delete(id)) reject(new UiaError("uia_unavailable", `cannot reach the UI Automation helper: ${err.message}`));
          return;
        }
        entry.written = true;
      });
    });
  }

  async windows(): Promise<UiaWindow[]> {
    return ((await this.request<UiaWindow[] | null>("windows")) ?? []).map((w) => ({ ...w, pid: Number(w.pid), handle: String(w.handle), ...(w.owner ? { owner: String(w.owner) } : {}) }));
  }
  async snapshot(win: UiaWindow, opts: { maxNodes?: number; maxDepth?: number } = {}): Promise<UiaSnapshot> {
    const s = await this.request<UiaSnapshot>("snapshot", { handle: win.handle, ...opts });
    const nodes = s.nodes.map((n) => ({ ...n, patterns: Array.isArray(n.patterns) ? n.patterns : n.patterns ? [String(n.patterns)] : [] }));
    return { ...s, window: { ...s.window, handle: String(s.window.handle) }, nodes };
  }
  async act(win: UiaWindow, runtimeId: string, verb: UiaActVerb, value?: string): Promise<void> {
    // v1.4.7 nc4: capped at 30 s (matching input/close/closeCreated) so uia_outcome_unknown reaches the agent before desktop_act/app_op's 60 s tool limit.
    await this.request("act", { handle: win.handle, runtimeId, verb, ...(value !== undefined ? { value } : {}) }, Math.min(this.timeoutMs, 30_000));
  }
  async read(win: UiaWindow, runtimeId: string, what: UiaReadWhat): Promise<string> {
    return String((await this.request("read", { handle: win.handle, runtimeId, what })) ?? "");
  }
  async closeCreated(win: UiaWindow, runtimeId: string): Promise<void> {
    await this.request("closeCreated", { handle: win.handle, runtimeId }, 30_000);
  }
  /** The Start menu apps. A one-item answer arrives as the item itself (PowerShell unrolls arrays), so both shapes are read. */
  async apps(): Promise<UiaStartApp[]> {
    const r = await this.request<UiaStartApp[] | UiaStartApp | null>("apps", {}, 30_000);
    const list = Array.isArray(r) ? r : r ? [r] : [];
    return list.filter((a) => a && a.name && a.appId).map((a) => ({ name: String(a.name), appId: String(a.appId) }));
  }
  /** Starts an app in the owner's session and waits (the helper waits up to 15 s) for its new window. */
  async launch(req: UiaLaunchRequest & { args?: string[] }): Promise<UiaWindow> {
    // For a command line `exe` is a full program path and `args` its arguments (the helper tells it from a built-in by the path)
    const w = await this.request<UiaWindow>("launch", { ...(req.exe ? { exe: req.exe } : {}), ...(req.args ? { args: req.args.map(String) } : {}), ...(req.appId ? { appId: req.appId } : {}), ...(req.title ? { title: req.title } : {}) }, 40_000);
    return { ...w, pid: Number(w.pid), handle: String(w.handle) };
  }
  /** cu24: closes the window and says what became of it (the helper watches it for up to 15 s). */
  async closeWindow(win: UiaWindow): Promise<UiaCloseResult> {
    const refused = closeRefusal(win);
    if (refused) throw new UiaError("uia_not_supported", refused);
    if (!win.handle || !Number.isInteger(win.pid) || win.pid <= 0) throw new UiaError("uia_not_supported", "closing a window needs its handle and its program id");
    let r: { state?: unknown } | null;
    try {
      r = await this.request("close", { handle: win.handle, pid: win.pid }, 30_000);
    } catch (e) {
      if (e instanceof UiaError && /unknown method close$/.test(e.message)) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot close windows (it needs the newer helper)");
      throw e;
    }
    const state = r?.state;
    if (state !== "closed" && state !== "already_closed" && state !== "asks_to_save") throw new UiaError("uia_failed", "the helper did not say what became of the window");
    return { state };
  }
  /** One JPEG of the window. A helper started before this op existed answers "unknown method capture". */
  async capture(win: UiaWindow, opts: { maxW?: number; quality?: number } = {}): Promise<UiaShot> {
    let r: { jpeg?: unknown; w?: unknown; h?: unknown } | null;
    try {
      r = await this.request("capture", { handle: win.handle, maxW: opts.maxW ?? UIA_SHOT_MAX_W, quality: opts.quality ?? UIA_SHOT_QUALITY }, 30_000);
    } catch (e) {
      if (e instanceof UiaError && /unknown method capture/.test(e.message)) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot take pictures (it needs the newer helper)");
      throw e;
    }
    if (!r || typeof r.jpeg !== "string" || !r.jpeg) throw new UiaError("uia_failed", "the helper gave no picture of the window");
    return { jpeg: r.jpeg, w: Number(r.w) || 0, h: Number(r.h) || 0 };
  }
  /**
   * One background input. On an error, a timeout or a cancel the helper is asked to release whatever it still holds (it also
   * releases in its own finally; this covers a request it never finished). A cancel rejects at once.
   */
  private async input(win: UiaWindow, p: Record<string, unknown>, opts: UiaInputOpts = {}): Promise<UiaInputResult> {
    const signal = opts.signal;
    const route = routeFields(opts, String(p["verb"]), p["at"] !== undefined);
    if (signal?.aborted) throw cancelled();
    const req = this.request<UiaInputResult | null>("input", { handle: win.handle, ...p, ...route }, 30_000);
    req.catch(() => undefined); // a cancelled call stops listening; its late answer must not become an unhandled rejection
    let onAbort: (() => void) | undefined;
    try {
      const r = signal
        ? await Promise.race([req, new Promise<never>((_, rej) => signal.addEventListener("abort", (onAbort = () => rej(cancelled())), { once: true }))])
        : await req;
      if (!r || r.delivered !== true) throw new UiaError("uia_failed", "the helper did not confirm the input");
      const front = r.front === true;
      return { delivered: true, route: r.route, via: String(r.via ?? ""), ...(r.child ? { child: String(r.child) } : {}), focusChanged: r.focusChanged === true, front, level: inputLevel(r.route, front), ...(r.focusWarning ? { focusWarning: String(r.focusWarning) } : {}) };
    } catch (e) {
      await this.releaseInput().catch(() => 0);
      if (e instanceof UiaError && /unknown method input/.test(e.message)) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot send input (it needs the newer helper)");
      throw e;
    } finally {
      if (onAbort) signal?.removeEventListener("abort", onAbort);
    }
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
  private async pointer(win: UiaWindow, at: UiaInputTarget, button: "left" | "right", count: 1 | 2, opts?: UiaInputOpts): Promise<UiaInputResult> {
    return this.input(win, { verb: "click", at: checkTarget(at), button, count }, opts);
  }
  async typeText(win: UiaWindow, text: string, opts: UiaInputOpts & { at?: UiaInputTarget } = {}): Promise<UiaInputResult> {
    if (typeof text !== "string" || !text) throw new UiaError("uia_not_supported", "there is no text to type");
    if (text.length > MAX_TEXT) throw new UiaError("uia_not_supported", `at most ${MAX_TEXT} characters are typed in one go`);
    return this.input(win, { verb: "type", text, ...(opts.at ? { at: checkTarget(opts.at) } : {}) }, opts);
  }
  async key(win: UiaWindow, key: string, opts: UiaInputOpts & { at?: UiaInputTarget } = {}): Promise<UiaInputResult> {
    const combo = parseKeyCombo(key);
    return this.input(win, { verb: "key", key: combo, ...(opts.at ? { at: checkTarget(opts.at) } : {}) }, opts);
  }
  async scroll(win: UiaWindow, at: UiaInputTarget, by: { dy?: number; dx?: number }, opts?: UiaInputOpts): Promise<UiaInputResult> {
    const dy = by.dy ?? 0;
    const dx = by.dx ?? 0;
    if (!Number.isInteger(dy) || !Number.isInteger(dx) || (dy === 0 && dx === 0) || Math.abs(dy) > MAX_NOTCHES || Math.abs(dx) > MAX_NOTCHES) throw new UiaError("uia_not_supported", `scroll by whole wheel notches, 1 to ${MAX_NOTCHES} each way`);
    return this.input(win, { verb: "scroll", at: checkTarget(at), dy, dx }, opts);
  }
  async drag(win: UiaWindow, from: UiaInputTarget, to: UiaInputTarget, opts?: UiaInputOpts): Promise<UiaInputResult> {
    return this.input(win, { verb: "drag", at: checkTarget(from), to: checkTarget(to) }, opts);
  }
  /** Lets go of every key and button the helper holds; a helper without the op holds nothing (it never sent input). */
  async releaseInput(): Promise<number> {
    try {
      return Number(await this.request("release", {}, 5_000)) || 0;
    } catch (e) {
      if (e instanceof UiaError && /unknown method release/.test(e.message)) return 0;
      throw e;
    }
  }
  /** cu6b: which desktop takes the input now. A helper without the op says it needs the newer one. */
  async inputDesktop(): Promise<UiaDesktop> {
    let r: { name?: unknown; state?: unknown } | null;
    try {
      r = await this.request("desktop", {}, 5_000);
    } catch (e) {
      if (e instanceof UiaError && /unknown method desktop/.test(e.message)) throw new UiaError("uia_not_supported", "this machine's desktop helper cannot read the input desktop (it needs the newer helper)");
      throw e;
    }
    const state = r?.state === "ok" || r?.state === "desktop_locked" || r?.state === "secure_desktop" ? r.state : undefined;
    if (!state) throw new UiaError("uia_failed", "the helper gave no desktop state");
    return { name: String(r?.name ?? ""), state };
  }
  async isElevated(win: UiaWindow): Promise<boolean | undefined> {
    const r = await this.request<boolean | null>("isElevated", { handle: win.handle });
    return r === null ? undefined : r;
  }
  async record(win: UiaWindow, onEvent: (e: UiaEvent) => void): Promise<{ stop(): Promise<void> }> {
    const rec = `r${++this.seq}`;
    this.sinks.set(rec, onEvent);
    try {
      await this.request("recordStart", { handle: win.handle, rec });
    } catch (e) {
      this.sinks.delete(rec);
      throw e;
    }
    return {
      stop: async () => {
        this.sinks.delete(rec);
        await this.request("recordStop", {}, 10_000).catch(() => undefined);
      },
    };
  }
  /** Held-input release first (helper stop), then the helper ends (it also releases on its way out). */
  async quit(): Promise<void> {
    await this.releaseInput().catch(() => 0);
    await this.request("quit", {}, 3_000).catch(() => undefined);
    this.socket.destroy();
  }
}

/**
 * The loopback listener the helper connects to. One helper, one token (generated here, never logged); a connection that does
 * not open with the token is dropped.
 */
export class UiaHelperHub {
  readonly token: string;
  private server: net.Server | undefined;
  private waiters: { resolve(c: UiaHelperClient): void; reject(e: unknown): void; timer: NodeJS.Timeout }[] = [];
  private client: UiaHelperClient | undefined;
  port = 0;

  constructor(token: string = randomBytes(24).toString("hex")) {
    this.token = token;
  }

  async listen(): Promise<number> {
    if (this.server) return this.port;
    const srv = net.createServer((sock) => this.accept(sock));
    this.server = srv;
    await new Promise<void>((res, rej) => {
      srv.once("error", rej);
      srv.listen(0, "127.0.0.1", () => res());
    });
    this.port = (srv.address() as net.AddressInfo).port;
    return this.port;
  }

  private accept(sock: net.Socket): void {
    sock.setEncoding("utf8");
    let buf = "";
    const timer = setTimeout(() => sock.destroy(), 10_000);
    timer.unref?.();
    const onData = (d: string) => {
      buf += d;
      const i = buf.indexOf("\n");
      if (i < 0) return;
      sock.off("data", onData);
      clearTimeout(timer);
      let h: (HelperHello & { hello?: boolean; token?: string }) | undefined;
      try {
        h = JSON.parse(buf.slice(0, i));
      } catch {
        h = undefined;
      }
      const a = Buffer.from(String(h?.token ?? ""));
      const b = Buffer.from(this.token);
      if (!h || h.hello !== true || a.length !== b.length || !timingSafeEqual(a, b) || this.client?.alive) {
        sock.destroy();
        return;
      }
      const c = new UiaHelperClient(sock, { pid: Number(h.pid), session: Number(h.session), user: String(h.user), elevated: h.elevated === true }, buf.slice(i + 1));
      this.client = c;
      for (const w of this.waiters.splice(0)) {
        clearTimeout(w.timer);
        w.resolve(c);
      }
    };
    sock.on("data", onData);
    sock.on("error", () => undefined);
  }

  /** The connected helper (waits for it up to `timeoutMs`). */
  helper(timeoutMs = 20_000): Promise<UiaHelperClient> {
    if (this.client?.alive) return Promise.resolve(this.client);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.waiters = this.waiters.filter((w) => w.timer !== timer);
        reject(new UiaError("uia_unavailable", "the UI Automation helper did not start in the owner's desktop session (is a user logged in at the console?)"));
      }, timeoutMs);
      timer.unref?.();
      this.waiters.push({ resolve, reject, timer });
    });
  }

  async close(): Promise<void> {
    await this.client?.quit().catch(() => undefined);
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
    this.server = undefined;
  }
}

// --- starting the helper in the owner's session --------------------------------------------------------------------------

const psq = (s: string): string => `'${s.replace(/'/g, "''")}'`;

export interface HelperLaunch {
  /** Path of uia-helper.ps1 on this machine. */
  scriptPath: string;
  port: number;
  /** A file holding the token, readable by the user the helper runs as; the helper reads it and deletes it. */
  tokenFile: string;
  /** The logged-in user the task runs as (DOMAIN\\user or user). */
  user: string;
  taskName?: string;
}

/** The PowerShell that registers and starts the one-off /IT task (spike: run-in-session1.ps1). */
export function registerTaskScript(l: HelperLaunch): string {
  const name = l.taskName ?? `trellis-uia-${randomBytes(4).toString("hex")}`;
  const arg = `-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${l.scriptPath}" -Port ${l.port} -TokenFile "${l.tokenFile}"`;
  return [
    "$ErrorActionPreference = 'Stop'",
    `$name = ${psq(name)}`,
    `$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument ${psq(arg)}`,
    `$principal = New-ScheduledTaskPrincipal -UserId ${psq(l.user)} -LogonType Interactive -RunLevel Limited`,
    "$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Seconds 0) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries",
    "Register-ScheduledTask -TaskName $name -Action $action -Principal $principal -Settings $settings | Out-Null",
    "Start-ScheduledTask -TaskName $name",
    "Write-Output $name",
  ].join("\n");
}

/** Removes the one-off task (always, when the helper ends or fails to start). */
export function unregisterTaskScript(taskName: string): string {
  return `Stop-ScheduledTask -TaskName ${psq(taskName)} -ErrorAction SilentlyContinue; Unregister-ScheduledTask -TaskName ${psq(taskName)} -Confirm:$false -ErrorAction SilentlyContinue`;
}

export interface HelperExec {
  /** Runs `powershell.exe -NoProfile -NonInteractive -Command <script>` and returns its output. */
  powershell(script: string): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Starts the helper in this session and returns its pid (direct launch). */
  spawnHelper(args: string[]): { pid?: number; kill(): void };
}

export interface StartedHelper {
  client: UiaHelperClient;
  /** Ends the helper and removes its task. */
  stop(): Promise<void>;
}

/**
 * Starts the helper and waits for it to connect. `mode: "direct"` when this process already runs in the owner's session,
 * `"task"` when it runs as SYSTEM in session 0.
 */
export async function startHelper(o: {
  hub: UiaHelperHub;
  exec: HelperExec;
  mode: "direct" | "task";
  scriptPath: string;
  user?: string;
  writeTokenFile(token: string): Promise<string>;
  timeoutMs?: number;
}): Promise<StartedHelper> {
  const port = await o.hub.listen();
  const tokenFile = await o.writeTokenFile(o.hub.token);
  let taskName: string | undefined;
  let proc: { kill(): void } | undefined;
  const cleanup = async () => {
    if (taskName) await o.exec.powershell(unregisterTaskScript(taskName)).catch(() => undefined);
    proc?.kill();
  };
  try {
    if (o.mode === "direct") {
      proc = o.exec.spawnHelper(["-NoProfile", "-ExecutionPolicy", "Bypass", "-WindowStyle", "Hidden", "-File", o.scriptPath, "-Port", String(port), "-TokenFile", tokenFile]);
    } else {
      if (!o.user) throw new UiaError("uia_unavailable", "no logged-in user to start the helper for");
      const r = await o.exec.powershell(registerTaskScript({ scriptPath: o.scriptPath, port, tokenFile, user: o.user }));
      if (r.code !== 0) throw new UiaError("uia_unavailable", `could not start the helper in the owner's session: ${r.stderr.trim().slice(0, 300) || `exit ${r.code}`}`);
      taskName = r.stdout.trim().split(/\r?\n/).pop();
    }
    const client = await o.hub.helper(o.timeoutMs ?? 20_000);
    client.onClose(() => void cleanup());
    return {
      client,
      stop: async () => {
        await client.quit().catch(() => undefined);
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}
