// Tab driver over chrome.debugger (CDP 1.3) for opted-in tabs only.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)
// (browser-control-browser-adapters.mjs, browser-control-executor.mjs).

import { resolveKeyPress } from "./keys.ts";
import { ExtNetCapture } from "./netcapture.ts";
import {
  type AttachedTabInfo,
  type BrowserAction,
  type ExtApiCall,
  type ExtApiCaptureSummary,
  ExtError,
  type ExtRecEvent,
  validateNavUrl,
} from "./protocol.ts";
import { compactText, isSensitiveTarget } from "./sensitive.ts";
import {
  type BoundRef,
  ensureFlutterSemantics,
  isInteractiveRole,
  isRefFormat,
  normalizeRef,
  pointerOnlyElements,
  RefStore,
  type RenderedSnapshot,
  renderSnapshot,
  type SnapshotBudgetKind,
  type SnapshotElementInput,
  type SnapshotHeading,
} from "./snapshot.ts";

const CDP_VERSION = "1.3";
const FRAME_MIN_INTERVAL_MS = 500; // max 2 fps
/** How long an attached tab is kept painting after the agent's last read or act on it (2 min). */
const KEEP_LIVE_MS = 120_000;
const STALE_NODE_RE =
  /could not find node|no node with given id|node with given id|node is detached|does not belong to the document|no node found for given backend id|could not find object/i;

const NO_BOX_RE = /could not compute box model/i;

/** The node exists but has no layout box (hidden or being redrawn): the act heals like a stale ref, then says this. */
class NoBoxError extends ExtError {
  constructor(ref: string) {
    super(
      "stale_ref",
      `Element ${ref} has no place on the page right now (hidden or being redrawn), so nothing was clicked or typed. Read the page again with pane_snapshot and use the ref it gives, or focus the field with the keyboard (key Tab) and type, or use another element.`,
    );
  }
}

const WATCH_ME_BINDING = "__trellisLearnRec";
const WATCH_ME_SCRIPT = `(() => {
  window.__trellisLearnRecActive = true;
  if (window.__trellisLearnRecInstalled) return;
  window.__trellisLearnRecInstalled = true;
  const SENS_RE = /pass(word|wd|code)?|\\bpin\\b|secret|token|otp|2fa|cvv|cvc|card[-_ ]?(number|no)|cc-/i;
  const isSens = (el) => {
    if (!el || el.nodeType !== 1) return false;
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "input" && String(el.type || "").toLowerCase() === "password") return true;
    const ac = String(el.getAttribute && el.getAttribute("autocomplete") || "");
    if (/password|one-time-code|cc-/i.test(ac)) return true;
    const blob = [el.getAttribute && el.getAttribute("name"), el.id, el.getAttribute && el.getAttribute("aria-label"), el.getAttribute && el.getAttribute("placeholder")].filter(Boolean).join(" ");
    return SENS_RE.test(blob);
  };
  const roleOf = (el) => {
    if (!el || el.nodeType !== 1) return "";
    const r = el.getAttribute && el.getAttribute("role");
    if (r) return String(r);
    const tag = (el.tagName || "").toLowerCase();
    if (tag === "a") return "link";
    if (tag === "button") return "button";
    if (tag === "select") return "combobox";
    if (tag === "textarea") return "textbox";
    if (tag === "input") {
      const t = String(el.type || "text").toLowerCase();
      if (t === "checkbox") return "checkbox";
      if (t === "radio") return "radio";
      if (t === "submit" || t === "button" || t === "reset") return "button";
      return "textbox";
    }
    return tag;
  };
  const metaOf = (raw) => {
    const el = raw && raw.closest ? (raw.closest("button,a,input,select,textarea,[role]") || raw) : raw;
    if (!el || el.nodeType !== 1) return { role: "", name: "", sensitive: false };
    const sens = isSens(el);
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    const aria = el.getAttribute && el.getAttribute("aria-label");
    const lbl = el.labels && el.labels[0] && el.labels[0].innerText;
    const txt = (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT") ? "" : el.innerText;
    const name = String(aria || lbl || txt || (el.getAttribute && el.getAttribute("placeholder")) || el.title || el.name || "").replace(/\\s+/g, " ").trim().slice(0, 200);
    return {
      role: roleOf(el),
      name,
      box: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) },
      sensitive: sens,
    };
  };
  const emit = (ev) => {
    if (!window.__trellisLearnRecActive) return;
    const fn = window.${WATCH_ME_BINDING};
    if (typeof fn === "function") fn(JSON.stringify(ev));
  };
  window.addEventListener("mousedown", (e) => {
    emit({
      type: "down",
      x: Math.round(e.clientX),
      y: Math.round(e.clientY),
      button: e.button === 2 ? "right" : e.button === 1 ? "middle" : "left",
      clicks: e.detail || 1,
      target: metaOf(e.target),
      vw: window.innerWidth,
      vh: window.innerHeight,
      url: location.href,
    });
  }, { capture: true, passive: true });
  window.addEventListener("keydown", (e) => {
    if (!window.__trellisLearnRecActive) return;
    if (["Shift", "Control", "Alt", "Meta", "CapsLock"].includes(e.key)) return;
    const mods = (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    const sens = isSens(e.target);
    if (sens) {
      if (e.key.length === 1 && !(e.ctrlKey || e.altKey || e.metaKey)) {
        emit({ type: "text", text: "", secret: true, chars: 1, target: metaOf(e.target), vw: window.innerWidth, vh: window.innerHeight, url: location.href });
      } else {
        emit({ type: "key_down", key: e.key, mods, secret: true });
      }
      return;
    }
    if (e.key.length === 1 && !(e.ctrlKey || e.altKey || e.metaKey)) {
      emit({ type: "key_down", key: e.key, text: e.key, mods, target: metaOf(e.target), vw: window.innerWidth, vh: window.innerHeight, url: location.href });
    } else {
      emit({ type: "key_down", key: e.key, mods });
    }
  }, { capture: true, passive: true });
  window.addEventListener("change", (e) => {
    const el = e.target;
    if (!el || el.tagName !== "SELECT") return;
    const rect = el.getBoundingClientRect ? el.getBoundingClientRect() : { left: 0, top: 0, width: 0, height: 0 };
    const opt = el.options && el.selectedIndex >= 0 ? el.options[el.selectedIndex] : null;
    const name = String((opt && opt.text) || el.value || "").replace(/\\s+/g, " ").trim().slice(0, 200);
    emit({
      type: "select",
      x: Math.round(rect.left + rect.width / 2),
      y: Math.round(rect.top + rect.height / 2),
      target: { role: "option", name, box: { x: Math.round(rect.left), y: Math.round(rect.top), w: Math.round(rect.width), h: Math.round(rect.height) }, sensitive: false },
      vw: window.innerWidth,
      vh: window.innerHeight,
      url: location.href,
    });
  }, { capture: true, passive: true });
  window.addEventListener("wheel", (e) => {
    emit({ type: "wheel", x: Math.round(e.clientX), y: Math.round(e.clientY), dx: Math.round(e.deltaX), dy: Math.round(e.deltaY) });
  }, { capture: true, passive: true });
})();`;

export interface ChromeDebuggerLike {
  attach(target: { tabId: number }, version: string): Promise<void>;
  detach(target: { tabId: number }): Promise<void>;
  sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  onDetach?: { addListener(fn: (source: { tabId?: number }, reason: string) => void): void };
  onEvent?: { addListener(fn: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void): void };
}

export interface ChromeTabsLike {
  get(tabId: number): Promise<{ id?: number; title?: string; url?: string; status?: string }>;
  /** Opens a normal tab in the owner's browser (optional so older fakes still fit). */
  create?(props: { url: string; active?: boolean }): Promise<{ id?: number; title?: string; url?: string; status?: string }>;
  /** Closes a tab that Kheira opened (optional so older fakes still fit). */
  remove?(tabIds: number | number[]): Promise<void>;
  onRemoved?: { addListener(fn: (tabId: number) => void): void };
  onUpdated?: { addListener(fn: (tabId: number, changeInfo: { title?: string; url?: string }) => void): void };
}

export interface ChromeApiLike {
  debugger: ChromeDebuggerLike;
  tabs: ChromeTabsLike;
}

export interface ScreencastFrame {
  tab_id: number;
  jpeg_b64: string;
  w: number;
  h: number;
}

export interface DriverOptions {
  chrome: ChromeApiLike;
  now?: () => number;
  onFrame?: (frame: ScreencastFrame) => void;
  onTabAttached?: (tab: AttachedTabInfo) => void;
  /** An attached tab's page title or address changed (the title often arrives after the tab was attached). */
  onTabUpdated?: (tab: AttachedTabInfo) => void;
  onTabDetached?: (tabId: number, reason?: string) => void;
  onLearnApiCall?: (tabId: number, call: ExtApiCall) => void;
  onLearnRecEvent?: (tabId: number, event: ExtRecEvent) => void;
  /** Re-encode a screencast frame (base64 JPEG) at `quality` (1-100) within `maxChars`; default uses OffscreenCanvas. */
  recompress?: (jpegB64: string, quality: number, maxChars: number, opts?: RecompressOptions) => Promise<string>;
  /** How long shot() waits for the first screencast frame of a tab (ms; default 3000). */
  shotWaitMs?: number;
  /** How long one re-encode may take before it is given up (ms; default 4000): a stalled one held every later picture back. */
  recompressTimeoutMs?: number;
  /** A tab whose screencast said nothing for this long has its screencast restarted when a picture is asked (ms; default 8000). */
  staleFrameMs?: number;
  /**
   * While an agent reads or acts on a tab it is kept painting (CDP focus emulation), so the canvas shows the agent's work
   * even when the tab is in the background; it is let go this long after the agent's last read or act (ms; default 120000).
   */
  keepLiveMs?: number;
  /** Test seam: the timer that lets a kept-live tab go (default setTimeout / clearTimeout). */
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/** How a picture is lowered: `step` points of quality at a time down to `floor`, then the size shrinks (default: 15 down to 5, and from 10 on). */
export interface RecompressOptions {
  step?: number;
  floor?: number;
}

/** The core takes 512 KiB per publish; a live frame is kept under 480 KiB (as base64 characters) before it leaves the add-on. */
const FRAME_MAX_CHARS = Math.ceil((480 * 1024) / 3) * 4;
const FRAME_START_QUALITY = 60; // the live screencast's own quality
const FRAME_SHRINK: RecompressOptions = { step: 10, floor: 20 };
const SHOT_MAX_CHARS = 100000; // the fleet refuses a picture over 100k base64 characters
const SHOT_WAIT_MS = 3000;
const RECOMPRESS_TIMEOUT_MS = 4000;
const STALE_FRAME_MS = 8000;

interface LastFrame {
  data: string;
  w: number;
  h: number;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

/**
 * Re-encode one screencast frame in the add-on (OffscreenCanvas) so the tab is never asked to draw again.
 * Keeps the frame's own size; only if the JPEG is still over the limit at the lowest quality does it shrink the picture.
 */
export async function recompressJpeg(jpegB64: string, quality: number, maxChars: number, opts: RecompressOptions = {}): Promise<string> {
  const OC = (globalThis as { OffscreenCanvas?: new (w: number, h: number) => any }).OffscreenCanvas;
  const mk = (globalThis as { createImageBitmap?: (b: Blob) => Promise<any> }).createImageBitmap;
  if (!OC || !mk) return jpegB64;
  const bin = atob(jpegB64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const bmp = await mk(new Blob([bytes], { type: "image/jpeg" }));
  try {
    let scale = 1;
    let q = Math.min(100, Math.max(1, quality));
    let out = "";
    for (let i = 0; i < 16; i++) {
      const canvas = new OC(Math.max(1, Math.round(bmp.width * scale)), Math.max(1, Math.round(bmp.height * scale)));
      const ctx = canvas.getContext("2d");
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      const blob: Blob = await canvas.convertToBlob({ type: "image/jpeg", quality: q / 100 });
      out = bytesToB64(new Uint8Array(await blob.arrayBuffer()));
      if (out.length <= maxChars) return out;
      if (q > (opts.floor ?? 10)) q = Math.max(opts.floor ?? 5, q - (opts.step ?? 15));
      else scale *= 0.8;
    }
    return out;
  } finally {
    bmp.close?.();
  }
}

interface AXNode {
  role?: { value?: string };
  name?: { value?: string };
  value?: { value?: unknown };
  backendDOMNodeId?: number;
  ignored?: boolean;
  properties?: Array<{ name?: string; value?: { value?: unknown } }>;
}

function axProp(node: AXNode, propName: string): unknown {
  return node.properties?.find((p) => p.name === propName)?.value?.value;
}

/** An on/off/mixed state (checked, pressed): Chrome sends it as the words "true", "false" and "mixed". */
function axTristate(node: AXNode, propName: string): boolean | "mixed" | undefined {
  const raw = axProp(node, propName);
  if (raw === true || raw === "true") return true;
  if (raw === false || raw === "false") return false;
  return raw === "mixed" ? "mixed" : undefined;
}

function parseAttributes(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!Array.isArray(raw)) return out;
  for (let i = 0; i + 1 < raw.length; i += 2) {
    out[String(raw[i]).toLowerCase()] = String(raw[i + 1] ?? "");
  }
  return out;
}

export class DebuggerTabDriver {
  private chrome: ChromeApiLike;
  private now: () => number;
  private onFrame?: (frame: ScreencastFrame) => void;
  private onTabAttached?: (tab: AttachedTabInfo) => void;
  private onTabUpdated?: (tab: AttachedTabInfo) => void;
  private onTabDetached?: (tabId: number, reason?: string) => void;
  private onLearnApiCall?: (tabId: number, call: ExtApiCall) => void;
  private onLearnRecEvent?: (tabId: number, event: ExtRecEvent) => void;
  private attached = new Map<number, AttachedTabInfo>();
  /** Tabs Kheira opened itself via openRealTab; only these are closed on node release (owner-attached tabs are only detached). */
  private opened = new Set<number>();
  private lastFrameAt = new Map<number, number>();
  private lastFrames = new Map<number, LastFrame>();
  private frameWaiters = new Map<number, Array<{ ok: (f: LastFrame) => void; fail: (e: unknown) => void }>>();
  private recompress: (jpegB64: string, quality: number, maxChars: number, opts?: RecompressOptions) => Promise<string>;
  private shrinking = new Set<number>();
  private shotWaitMs: number;
  private recompressTimeoutMs: number;
  private staleFrameMs: number;
  /** When each tab's screencast last sent a frame, and when shot() last restarted it. */
  private lastSeenAt = new Map<number, number>();
  private revivedAt = new Map<number, number>();
  private netCaptures = new Map<number, ExtNetCapture>();
  private replacedCaptures = new WeakSet<ExtNetCapture>();
  private watchMeTabs = new Map<number, { scriptId?: string }>();
  private refStore = new RefStore();
  /** Tabs kept painting for the agent, with the timer that lets each go. */
  private keptLive = new Map<number, unknown>();
  private keepLiveMs: number;
  private setTimer: (fn: () => void, ms: number) => unknown;
  private clearTimer: (id: unknown) => void;

  constructor(opts: DriverOptions) {
    this.chrome = opts.chrome;
    this.now = opts.now ?? (() => Date.now());
    this.recompress = opts.recompress ?? recompressJpeg;
    this.shotWaitMs = opts.shotWaitMs ?? SHOT_WAIT_MS;
    this.recompressTimeoutMs = opts.recompressTimeoutMs ?? RECOMPRESS_TIMEOUT_MS;
    this.staleFrameMs = opts.staleFrameMs ?? STALE_FRAME_MS;
    this.keepLiveMs = opts.keepLiveMs ?? KEEP_LIVE_MS;
    this.setTimer = opts.setTimer ?? ((fn, ms) => {
      const t = setTimeout(fn, ms);
      (t as { unref?: () => void }).unref?.();
      return t;
    });
    this.clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
    this.onFrame = opts.onFrame;
    this.onTabAttached = opts.onTabAttached;
    this.onTabUpdated = opts.onTabUpdated;
    this.onTabDetached = opts.onTabDetached;
    this.onLearnApiCall = opts.onLearnApiCall;
    this.onLearnRecEvent = opts.onLearnRecEvent;

    this.chrome.debugger.onDetach?.addListener((source, reason) => {
      const tabId = source.tabId;
      if (typeof tabId === "number" && this.attached.has(tabId)) {
        this.cleanupTab(tabId, reason);
      }
    });

    this.chrome.debugger.onEvent?.addListener((source, method, params) => {
      const tabId = source.tabId;
      if (typeof tabId !== "number") return;
      if (method === "Page.screencastFrame") {
        void this.handleScreencastFrame(tabId, params ?? {});
      } else if (method.startsWith("Network.")) {
        this.netCaptures.get(tabId)?.handleCdpEvent(method, params ?? {});
      } else if (method === "Runtime.bindingCalled" && params?.name === WATCH_ME_BINDING && this.watchMeTabs.has(tabId)) {
        try {
          const ev = JSON.parse(String(params.payload ?? "")) as ExtRecEvent;
          if (ev && typeof ev === "object" && typeof ev.type === "string") {
            this.onLearnRecEvent?.(tabId, ev);
          }
        } catch {
          /* ignore malformed binding payload */
        }
      }
    });

    this.chrome.tabs.onRemoved?.addListener((tabId) => {
      this.opened.delete(tabId);
      if (this.attached.has(tabId)) {
        void this.detachTab(tabId, "tab_closed");
      }
    });

    this.chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
      const cur = this.attached.get(tabId);
      if (!cur) return;
      let changed = false;
      if (typeof changeInfo.title === "string") {
        cur.title = changeInfo.title;
        changed = true;
      }
      if (typeof changeInfo.url === "string") {
        cur.url = changeInfo.url;
        this.refStore.nextGeneration(tabId);
        changed = true;
      }
      // Tell the node, or it keeps naming the app after the address the tab had when it was attached
      if (changed) this.onTabUpdated?.({ ...cur });
    });
  }

  isAttached(tabId: number): boolean {
    return this.attached.has(tabId);
  }

  getAttachedTabs(): AttachedTabInfo[] {
    return Array.from(this.attached.values()).map((t) => ({ ...t }));
  }

  async attachTab(tabId: number): Promise<AttachedTabInfo> {
    if (this.attached.has(tabId)) {
      return { ...this.attached.get(tabId)! };
    }
    const tab = await this.chrome.tabs.get(tabId);
    const info: AttachedTabInfo = {
      tab_id: tabId,
      title: compactText(tab.title ?? "", 200),
      url: String(tab.url ?? ""),
    };

    await this.chrome.debugger.attach({ tabId }, CDP_VERSION);
    try {
      await this.send(tabId, "Page.enable");
      await this.send(tabId, "DOM.enable");
      await this.send(tabId, "Accessibility.enable");
      await this.send(tabId, "Runtime.enable");
      await this.startScreencast(tabId);
    } catch (err) {
      await this.chrome.debugger.detach({ tabId }).catch(() => {});
      throw err;
    }

    this.attached.set(tabId, info);
    this.onTabAttached?.({ ...info });
    return { ...info };
  }

  private startScreencast(tabId: number): Promise<Record<string, unknown>> {
    return this.send(tabId, "Page.startScreencast", {
      format: "jpeg",
      quality: FRAME_START_QUALITY,
      maxWidth: 1280,
      maxHeight: 800,
      everyNthFrame: 1,
    });
  }

  /**
   * The add-on is connected to a node again (the node restarted, or the link came back): every attached tab's live picture starts
   * again. The screencast is stopped and started (Chrome paints a fresh frame for a new screencast, even for a page that did not change),
   * and what could hold the first picture back is forgotten: the 500 ms gap since the last picture and a shrink that never ended.
   * The tab itself is not touched: no reload, no redraw of its own size, no new attach. A tab that cannot restart is left as it is.
   */
  async resumeLive(): Promise<void> {
    for (const tabId of Array.from(this.attached.keys())) {
      this.lastFrameAt.delete(tabId);
      this.shrinking.delete(tabId);
      try {
        await this.send(tabId, "Page.stopScreencast").catch(() => {});
        await this.startScreencast(tabId);
      } catch {
        /* the tab went away or the browser refused: the attached list is cleaned by the detach event, the others carry on */
      }
    }
  }

  markOpened(tabId: number): void {
    this.opened.add(tabId);
  }

  /**
   * Drops a tab at the node's request (`detach_tab`): detaches the debugger and, only when Kheira opened the tab itself
   * (`markOpened` via `openRealTab`), closes it with `chrome.tabs.remove`. Owner-attached tabs are only detached; an unknown
   * or already-closed tab is a no-op.
   */
  async releaseTab(tabId: number, reason = "node_released"): Promise<void> {
    const wasOpened = this.opened.delete(tabId);
    await this.detachTab(tabId, reason);
    if (wasOpened && this.chrome.tabs.remove) {
      await Promise.resolve(this.chrome.tabs.remove(tabId)).catch(() => {});
    }
  }

  async detachTab(tabId: number, reason = "user_detached"): Promise<void> {
    if (!this.attached.has(tabId)) return;
    await this.stopNetCapture(tabId).catch(() => {});
    await this.stopWatchMe(tabId).catch(() => {});
    await this.send(tabId, "Page.stopScreencast").catch(() => {});
    await this.chrome.debugger.detach({ tabId }).catch(() => {});
    this.cleanupTab(tabId, reason);
  }

  async detachAll(reason = "disconnected"): Promise<void> {
    for (const tabId of Array.from(this.attached.keys())) {
      await this.detachTab(tabId, reason);
    }
  }

  private cleanupTab(tabId: number, reason?: string): void {
    const cap = this.netCaptures.get(tabId);
    if (cap) {
      this.netCaptures.delete(tabId);
      void cap.stop(false).catch(() => {});
    }
    this.watchMeTabs.delete(tabId);
    const keep = this.keptLive.get(tabId);
    if (keep !== undefined) this.clearTimer(keep);
    this.keptLive.delete(tabId);
    this.attached.delete(tabId);
    this.opened.delete(tabId);
    this.lastFrameAt.delete(tabId);
    this.lastFrames.delete(tabId);
    this.lastSeenAt.delete(tabId);
    this.revivedAt.delete(tabId);
    const waiters = this.frameWaiters.get(tabId);
    this.frameWaiters.delete(tabId);
    for (const w of waiters ?? []) w.fail(new ExtError("detached", `Tab ${tabId} is not attached`));
    this.refStore.clearTab(tabId);
    this.onTabDetached?.(tabId, reason);
  }

  async startNetCapture(tabId: number, origin: string): Promise<void> {
    const info = this.assertAttached(tabId);
    // Kheira itself refuses a second learn on one pane (apilearn.ts E_CONFLICT), so a capture still here is an orphan
    // from a start Kheira gave up on. Drop it, send none of its calls, start fresh. Network stays on for the new one.
    const orphan = this.netCaptures.get(tabId);
    if (orphan) {
      this.netCaptures.delete(tabId);
      this.replacedCaptures.add(orphan);
      void orphan.stop(false).catch(() => {});
    }
    const resolvedOrigin = origin || (() => {
      try {
        return new URL(info.url).origin;
      } catch {
        return info.url;
      }
    })();
    const cap: ExtNetCapture = new ExtNetCapture(
      { send: (method, params) => this.send(tabId, method, params) },
      {
        origin: resolvedOrigin,
        now: this.now,
        onCall: (call) => {
          if (!this.replacedCaptures.has(cap)) this.onLearnApiCall?.(tabId, call);
        },
      },
    );
    this.netCaptures.set(tabId, cap);
    try {
      await cap.start();
    } catch (err) {
      // an old start that fails late must not remove the capture that replaced it
      if (this.netCaptures.get(tabId) === cap) this.netCaptures.delete(tabId);
      throw err;
    }
  }

  async stopNetCapture(tabId: number): Promise<ExtApiCaptureSummary> {
    const cap = this.netCaptures.get(tabId);
    if (!cap) {
      return { origin: "", started_at: this.now(), stopped_at: this.now(), seen: 0, dropped: {}, calls: [] };
    }
    this.netCaptures.delete(tabId);
    return cap.stop(this.attached.has(tabId));
  }

  async startWatchMe(tabId: number): Promise<void> {
    this.assertAttached(tabId);
    if (this.watchMeTabs.has(tabId)) {
      throw new ExtError("E_BAD_REQUEST", `Watch me is already running on tab ${tabId}`);
    }
    await this.send(tabId, "Runtime.addBinding", { name: WATCH_ME_BINDING });
    const res = await this.send(tabId, "Page.addScriptToEvaluateOnNewDocument", { source: WATCH_ME_SCRIPT });
    const scriptId = typeof res.identifier === "string" ? res.identifier : undefined;
    this.watchMeTabs.set(tabId, { scriptId });
    try {
      await this.send(tabId, "Runtime.evaluate", { expression: WATCH_ME_SCRIPT });
    } catch (err) {
      this.watchMeTabs.delete(tabId);
      if (scriptId) await this.send(tabId, "Page.removeScriptToEvaluateOnNewDocument", { identifier: scriptId }).catch(() => {});
      await this.send(tabId, "Runtime.removeBinding", { name: WATCH_ME_BINDING }).catch(() => {});
      throw err;
    }
  }

  async stopWatchMe(tabId: number): Promise<void> {
    const entry = this.watchMeTabs.get(tabId);
    if (!entry) return;
    this.watchMeTabs.delete(tabId);
    if (!this.attached.has(tabId)) return;
    await this.send(tabId, "Runtime.evaluate", { expression: "window.__trellisLearnRecActive = false;" }).catch(() => {});
    if (entry.scriptId) {
      await this.send(tabId, "Page.removeScriptToEvaluateOnNewDocument", { identifier: entry.scriptId }).catch(() => {});
    }
    await this.send(tabId, "Runtime.removeBinding", { name: WATCH_ME_BINDING }).catch(() => {});
  }

  /**
   * Chrome does not paint a tab that is not
   * in front (requestAnimationFrame stops and Page.startScreencast sends nothing), and the owner watches the Kheira page in the same
   * browser, so the agent's clicks on an attached tab never reached the canvas (and a WebGL app like God's Eye View did not even draw
   * its map). While an agent reads or acts on a tab, focus emulation makes Chrome render it as if it were in front; it is let go
   * keepLiveMs after the agent's last read or act. No tab is switched, focused or moved, and a refusal never fails the agent's work.
   */
  private async keepLive(tabId: number): Promise<void> {
    const prev = this.keptLive.get(tabId);
    if (prev !== undefined) this.clearTimer(prev);
    const timer = this.setTimer(() => {
      if (this.keptLive.get(tabId) !== timer) return;
      this.keptLive.delete(tabId);
      if (this.attached.has(tabId)) void this.send(tabId, "Emulation.setFocusEmulationEnabled", { enabled: false }).catch(() => {});
    }, this.keepLiveMs);
    this.keptLive.set(tabId, timer);
    if (prev !== undefined) return;
    try {
      await this.send(tabId, "Emulation.setFocusEmulationEnabled", { enabled: true });
    } catch (err) {
      if ((err as { code?: string })?.code === "detached") throw err;
      /* a browser that does not allow it: the agent still works, the canvas shows what the browser paints */
    }
  }

  /**
   * One picture of the tab at `quality` for the overlord (the live screencast stays at its own quality).
   * It never touches the page: Page.captureScreenshot with clip.scale made Chrome redraw the real tab at a scaled size
   * (the canvases flipped between 1252x846 and 1184x800). Instead the last screencast frame is re-encoded here, at the
   * tab's own size and within 100k characters. With no frame yet it waits for the next one (max 3 s).
   */
  async shot(tabId: number, quality: number): Promise<{ jpeg_b64: string; w: number; h: number }> {
    if (!this.attached.has(tabId)) throw new ExtError("detached", `Tab ${tabId} is not attached`);
    const q = Math.min(100, Math.max(1, Math.round(Number(quality) || 12)));
    let frame = this.lastFrames.get(tabId);
    // The screencast went quiet (Chrome stopped sending frames, a shrink that never ended held them back): it is restarted now,
    // at most once per staleFrameMs, and the fresh frame Chrome paints for a new screencast is waited for. Before, nothing but the
    // add-on reconnecting restarted it, so every picture the node asked for was the same old one while the tab kept changing.
    const t = this.now();
    if (frame && t - (this.lastSeenAt.get(tabId) ?? 0) > this.staleFrameMs && t - (this.revivedAt.get(tabId) ?? 0) > this.staleFrameMs) {
      this.revivedAt.set(tabId, t);
      this.lastFrameAt.delete(tabId);
      this.shrinking.delete(tabId);
      try {
        await this.send(tabId, "Page.stopScreencast").catch(() => {});
        await this.startScreencast(tabId);
        const old = frame;
        frame = await this.waitForFrame(tabId).catch(() => old);
      } catch {
        /* the tab could not restart: the newest frame there is */
      }
    }
    frame ??= await this.waitForFrame(tabId);
    let out: string;
    try {
      out = await this.squeeze(frame.data, q, SHOT_MAX_CHARS);
    } catch {
      out = frame.data;
    }
    if (!out) out = frame.data;
    if (out.length > SHOT_MAX_CHARS) throw new ExtError("E_INTERNAL", "the picture of the tab is too big to send");
    return { jpeg_b64: out, w: frame.w, h: frame.h };
  }

  /** A re-encode with a time limit: one that stalls (the service worker's canvas) is given up, never holding the pictures back. */
  private squeeze(data: string, quality: number, maxChars: number, opts?: RecompressOptions): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("the picture took too long to re-encode")), this.recompressTimeoutMs);
      this.recompress(data, quality, maxChars, opts).then(
        (v) => (clearTimeout(timer), resolve(v)),
        (e: unknown) => (clearTimeout(timer), reject(e)),
      );
    });
  }

  private waitForFrame(tabId: number): Promise<LastFrame> {
    return new Promise<LastFrame>((resolve, reject) => {
      const list = this.frameWaiters.get(tabId) ?? [];
      this.frameWaiters.set(tabId, list);
      const timer = setTimeout(() => {
        const i = list.indexOf(waiter);
        if (i >= 0) list.splice(i, 1);
        reject(new ExtError("E_INTERNAL", "the tab has no picture yet"));
      }, this.shotWaitMs);
      const waiter = {
        ok: (f: LastFrame) => { clearTimeout(timer); resolve(f); },
        fail: (e: unknown) => { clearTimeout(timer); reject(e); },
      };
      list.push(waiter);
    });
  }

  private async handleScreencastFrame(tabId: number, params: Record<string, unknown>): Promise<void> {
    const sessionId = params.sessionId;
    const ackPromise =
      typeof sessionId === "number"
        ? this.send(tabId, "Page.screencastFrameAck", { sessionId }).catch(() => {})
        : Promise.resolve();

    if (!this.attached.has(tabId)) {
      await ackPromise;
      return;
    }
    const data = typeof params.data === "string" ? params.data : "";
    if (!data) {
      await ackPromise;
      return;
    }

    const fw = typeof (params.metadata as Record<string, unknown> | undefined)?.deviceWidth === "number" ? Number((params.metadata as Record<string, unknown>).deviceWidth) : 0;
    const fh = typeof (params.metadata as Record<string, unknown> | undefined)?.deviceHeight === "number" ? Number((params.metadata as Record<string, unknown>).deviceHeight) : 0;
    const latest: LastFrame = { data, w: fw, h: fh };
    this.lastFrames.set(tabId, latest); // D84: kept even when the live feed drops it, so shot() has the newest picture
    this.lastSeenAt.set(tabId, this.now());
    const waiting = this.frameWaiters.get(tabId);
    if (waiting?.length) {
      this.frameWaiters.delete(tabId);
      for (const w of waiting) w.ok(latest);
    }

    const ts = this.now();
    const prev = this.lastFrameAt.get(tabId) ?? 0;
    if (prev > 0 && ts - prev < FRAME_MIN_INTERVAL_MS) {
      await ackPromise;
      return;
    }
    this.lastFrameAt.set(tabId, ts);

    const meta = (params.metadata ?? {}) as Record<string, unknown>;
    const w = typeof meta.deviceWidth === "number" ? meta.deviceWidth : 0;
    const h = typeof meta.deviceHeight === "number" ? meta.deviceHeight : 0;
    let out = data;
    if (data.length > FRAME_MAX_CHARS) {
      // A big or busy screen (a 3D globe) gives pictures up to 1.5 MB, over what the core takes; shrink it here (lower quality
      // step by step, then smaller, same aspect) so the overlord still gets it. Never touches the tab: only the frame is re-encoded.
      if (this.shrinking.has(tabId)) {
        await ackPromise;
        return; // the last big frame of this tab is still being shrunk: this one is skipped like one inside the 500 ms gap
      }
      this.shrinking.add(tabId);
      try {
        out = (await this.squeeze(data, FRAME_START_QUALITY, FRAME_MAX_CHARS, FRAME_SHRINK)) || data;
      } catch {
        out = data; // the node re-encodes as a last resort
      } finally {
        this.shrinking.delete(tabId);
      }
      if (!this.attached.has(tabId)) {
        await ackPromise;
        return;
      }
    }
    this.onFrame?.({ tab_id: tabId, jpeg_b64: out, w, h });
    await ackPromise;
  }

  private async send(tabId: number, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      return await this.chrome.debugger.sendCommand({ tabId }, method, params);
    } catch (err) {
      const msg = (err as Error)?.message ?? String(err);
      if (/not attached/i.test(msg)) {
        this.cleanupTab(tabId, "not_attached");
        throw new ExtError("detached", `Tab ${tabId} is not attached`);
      }
      if (STALE_NODE_RE.test(msg)) {
        throw new ExtError("stale_ref", msg);
      }
      throw err;
    }
  }

  private assertAttached(tabId: number): AttachedTabInfo {
    const tab = this.attached.get(tabId);
    if (!tab) {
      throw new ExtError("detached", `Tab ${tabId} is not attached`);
    }
    return tab;
  }

  async snapshot(tabId: number, budget?: number | SnapshotBudgetKind): Promise<RenderedSnapshot> {
    const tabInfo = this.assertAttached(tabId);
    await this.keepLive(tabId);

    // A Flutter web app paints its own buttons; turn its semantics tree on first so they appear with names.
    await ensureFlutterSemantics((method, params) => this.send(tabId, method, params as Record<string, unknown> | undefined), tabInfo);

    const axRes = await this.send(tabId, "Accessibility.getFullAXTree");
    const rawNodes = Array.isArray(axRes.nodes) ? (axRes.nodes as AXNode[]) : [];

    const evalRes = await this.send(tabId, "Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => ({
        url: location.href,
        title: document.title,
        text: (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 20000),
        viewport: { w: window.innerWidth, h: window.innerHeight },
        headings: Array.from(document.querySelectorAll("h1,h2,h3")).slice(0, 40).map(h => ({
          level: Number(h.tagName.slice(1)) || 1,
          name: (h.textContent || "").trim()
        }))
      }))()`,
    });

    const pageVal = ((evalRes.result as Record<string, unknown> | undefined)?.value ?? {}) as Record<string, unknown>;
    const url = typeof pageVal.url === "string" && pageVal.url ? pageVal.url : tabInfo.url;
    const title = typeof pageVal.title === "string" && pageVal.title ? pageVal.title : tabInfo.title;
    const excerpt = typeof pageVal.text === "string" ? pageVal.text : "";
    const headings = Array.isArray(pageVal.headings) ? (pageVal.headings as SnapshotHeading[]) : [];
    const vp = (pageVal.viewport ?? {}) as { w?: unknown; h?: unknown };
    const viewport = typeof vp.w === "number" && typeof vp.h === "number" && vp.w > 0 && vp.h > 0 ? { w: vp.w, h: vp.h } : undefined;

    tabInfo.url = url;
    tabInfo.title = title;

    const elements: SnapshotElementInput[] = [];
    let lastHeading = "";
    for (const node of rawNodes) {
      if (node.ignored) continue;
      const role = compactText(node.role?.value ?? "", 60).toLowerCase();
      if (role === "heading") {
        const h = compactText(node.name?.value ?? "", 160);
        if (h) lastHeading = h;
        continue;
      }
      if (!isInteractiveRole(role)) continue;
      const autocomplete = axProp(node, "autocomplete");
      const inputType = axProp(node, "inputType");
      const disabled = axProp(node, "disabled") === true;
      const focused = axProp(node, "focused") === true;
      const editable = axProp(node, "editable") === true;
      const checked = axTristate(node, "checked");
      const pressed = axTristate(node, "pressed");
      const expanded = axProp(node, "expanded") as boolean | undefined;
      const selected = axProp(node, "selected") === true;
      const rawVal = node.value?.value ?? axProp(node, "value");
      const val = compactText(typeof rawVal === "string" ? rawVal : rawVal != null ? String(rawVal) : "", 300);
      const hasValue = val !== "" || axProp(node, "hasValue") === true;
      elements.push({
        backendDOMNodeId: typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : undefined,
        role,
        name: compactText(node.name?.value ?? "", 300),
        ...(lastHeading ? { heading: lastHeading } : {}),
        inputType: typeof inputType === "string" ? inputType : undefined,
        autocomplete: typeof autocomplete === "string" ? autocomplete : undefined,
        disabled,
        focused,
        editable,
        hasValue,
        ...(val !== "" ? { value: val } : {}),
        checked,
        pressed,
        expanded,
        selected,
      });
    }

    // Custom menus: cursor:pointer, click handlers or tabindex on elements the accessibility tree calls generic.
    const axIds = new Set(elements.flatMap((e) => (typeof e.backendDOMNodeId === "number" ? [e.backendDOMNodeId] : [])));
    const domSnap = await this.send(tabId, "DOMSnapshot.captureSnapshot", { computedStyles: ["cursor"] }).catch((err) => {
      if ((err as { code?: string })?.code === "detached") throw err;
      return {};
    });
    for (const p of pointerOnlyElements(domSnap, axIds)) {
      elements.push({ backendDOMNodeId: p.backendDOMNodeId, role: "clickable", name: p.name });
    }

    const { generation, refs } = this.refStore.bind(tabId, elements);
    return renderSnapshot({
      viewport,
      url,
      title,
      refs,
      headings,
      excerpt,
      budget,
      documentGeneration: generation,
    });
  }

  /**
   * Finds the element an act names: a ref in any spelling, or the visible text of the element. A stale ref
   * (unknown now, or its node is gone) is re-found by role, name and nearest heading in a fresh snapshot when exactly one
   * element matches; otherwise stale_ref carries an excerpt of that snapshot so the agent can pick.
   */
  private async acquire(
    tabId: number,
    action: BrowserAction,
  ): Promise<{ bound: BoundRef; center: { x: number; y: number }; healed?: { from: string; to: string } }> {
    const label = (r: BoundRef) => `${r.ref} ${r.role}${r.name ? ` "${compactText(r.name, 80)}"` : ""}`;
    if (action.ref === undefined && action.kind === "click" && typeof action.text === "string" && action.text.trim()) {
      const want = compactText(action.text, 200);
      await this.snapshot(tabId);
      const all = this.refStore.list(tabId).filter((r) => !r.sensitive);
      const lower = want.toLowerCase();
      const hits =
        [
          all.filter((r) => compactText(r.name, 300) === want),
          all.filter((r) => compactText(r.name, 300).toLowerCase() === lower),
          all.filter((r) => compactText(r.name, 300).toLowerCase().includes(lower)),
        ].find((t) => t.length > 0) ?? [];
      if (hits.length === 0) {
        throw new ExtError("target_not_found", `No interactive or clickable element shows "${want}". Elements now: ${all.slice(0, 12).map(label).join("; ") || "(none)"}`);
      }
      if (hits.length > 1) {
        throw new ExtError("ambiguous_target", `"${want}" matches ${hits.length} elements: ${hits.slice(0, 12).map(label).join("; ")}. Click one by ref.`);
      }
      const bound = hits[0]!;
      return { bound, center: await this.getElementCenter(tabId, bound.backendDOMNodeId ?? 0, bound.ref) };
    }

    const canonical = normalizeRef(action.ref);
    if (!isRefFormat(canonical)) throw new ExtError("stale_ref", `Missing or invalid ref: ${String(action.ref ?? "")}`);
    let old = this.refStore.resolve(tabId, canonical);
    let noBox: NoBoxError | undefined;
    if (old) {
      if (!old.backendDOMNodeId) throw new ExtError("stale_ref", `Ref ${old.ref} has no DOM node`);
      try {
        return { bound: old, center: await this.getElementCenter(tabId, old.backendDOMNodeId, canonical) };
      } catch (err) {
        if ((err as ExtError)?.code !== "stale_ref") throw err;
        if (err instanceof NoBoxError) noBox = err;
      }
    } else {
      old = this.refStore.lookupBound(tabId, canonical) ?? undefined;
      if (!old) throw new ExtError("stale_ref", `Stale or unknown ref ${canonical}; take a new snapshot`);
    }

    const fresh = await this.snapshot(tabId);
    const oldName = compactText(old.name, 300);
    let cands = old.sensitive || !oldName ? [] : this.refStore.list(tabId).filter((r) => !r.sensitive && r.role === old!.role && compactText(r.name, 300) === oldName);
    if (cands.length > 1 && old.heading) {
      const near = cands.filter((r) => r.heading === old!.heading);
      if (near.length >= 1) cands = near;
    }
    if (cands.length === 1 && cands[0]!.backendDOMNodeId) {
      try {
        return { bound: cands[0]!, center: await this.getElementCenter(tabId, cands[0]!.backendDOMNodeId, canonical), healed: { from: canonical, to: cands[0]!.ref } };
      } catch (err) {
        if ((err as ExtError)?.code !== "stale_ref") throw err;
        if (err instanceof NoBoxError) noBox = err;
        cands = [];
      }
    }
    if (noBox) throw noBox;
    const why = cands.length === 0 ? "no element has that role and name now" : `${cands.length} elements have that role and name now (${cands.slice(0, 8).map(label).join("; ")})`;
    throw new ExtError("stale_ref", `Ref ${canonical} (${old.role}${oldName ? ` "${compactText(oldName, 80)}"` : ""}) is stale and ${why}. Pick a ref from this fresh snapshot:\n${fresh.text.slice(0, 2500)}`);
  }

  private async assertNotSensitiveDomNode(tabId: number, bound: BoundRef): Promise<void> {
    if (bound.sensitive) {
      throw new ExtError("approval_denied", "Refused: sensitive field (password, payment, or one-time code)");
    }
    if (bound.backendDOMNodeId) {
      const desc = await this.send(tabId, "DOM.describeNode", { backendNodeId: bound.backendDOMNodeId });
      const node = (desc.node ?? {}) as { nodeName?: string; attributes?: string[] };
      const attrs = parseAttributes(node.attributes);
      if (
        isSensitiveTarget({
          tagName: node.nodeName,
          type: attrs.type,
          inputType: attrs.type,
          autocomplete: attrs.autocomplete,
          name: attrs.name,
          placeholder: attrs.placeholder,
          label: attrs["aria-label"],
        })
      ) {
        throw new ExtError("approval_denied", "Refused: sensitive field (password, payment, or one-time code)");
      }
    }
  }

  private async assertNotSensitiveAtPoint(tabId: number, x: number, y: number): Promise<void> {
    let backendNodeId: number | undefined;
    try {
      const hit = await this.send(tabId, "DOM.getNodeForLocation", { x: Math.round(x), y: Math.round(y) });
      backendNodeId = typeof hit.backendNodeId === "number" ? hit.backendNodeId : undefined;
    } catch (err) {
      if ((err as { code?: string })?.code === "detached") throw err;
      return; // nothing to inspect (a canvas, or no node there): the click is aimed at pixels, not at a field
    }
    if (!backendNodeId) return;
    await this.assertNotSensitiveDomNode(tabId, { sensitive: false, backendDOMNodeId: backendNodeId } as BoundRef);
  }

  private async getElementCenter(tabId: number, backendNodeId: number, ref: string): Promise<{ x: number; y: number }> {
    await this.send(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
    const box = await this.send(tabId, "DOM.getBoxModel", { backendNodeId }).catch((err) => {
      if (NO_BOX_RE.test((err as Error)?.message ?? "")) throw new NoBoxError(ref);
      throw err;
    });
    const content = (box.model as { content?: number[] } | undefined)?.content;
    if (!Array.isArray(content) || content.length < 8) throw new NoBoxError(ref);
    const x = (content[0] + content[2] + content[4] + content[6]) / 4;
    const y = (content[1] + content[3] + content[5] + content[7]) / 4;
    return { x: Math.round(x), y: Math.round(y) };
  }

  async act(tabId: number, action: BrowserAction): Promise<Record<string, unknown>> {
    this.assertAttached(tabId);
    await this.keepLive(tabId);
    const kind = action?.kind;

    switch (kind) {
      case "click": {
        if (action.ref === undefined && !(typeof action.text === "string" && action.text.trim()) && typeof action.x === "number" && typeof action.y === "number") {
          // A point in CSS pixels, for menus drawn on a canvas. A sensitive field under the point is refused.
          const { x, y } = action;
          if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0) throw new ExtError("E_BAD_REQUEST", "x and y must be non-negative numbers in CSS pixels");
          await this.assertNotSensitiveAtPoint(tabId, x, y);
          await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
          await this.send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
          await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
          return { ok: true, kind, point: { x, y }, tier: "raw", summary: `clicked at (${Math.round(x)}, ${Math.round(y)})` };
        }
        const { bound, center, healed } = await this.acquire(tabId, action);
        const { x, y } = center;
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
        return {
          ok: true,
          kind,
          ref: bound.ref,
          point: { x, y },
          ...(healed ? { healed, summary: `ref ${healed.from} was stale; clicked ${bound.ref} ${bound.role} "${compactText(bound.name, 80)}"` } : {}),
        };
      }

      case "type": {
        const known = this.refStore.resolve(tabId, normalizeRef(action.ref));
        if (known) await this.assertNotSensitiveDomNode(tabId, known);
        const { bound, center } = await this.acquire(tabId, action);
        await this.assertNotSensitiveDomNode(tabId, bound);
        if (!bound.backendDOMNodeId) throw new ExtError("stale_ref", `Ref ${bound.ref} has no DOM node`);
        const text = String(action.text ?? "");
        const { x, y } = center;
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "DOM.focus", { backendNodeId: bound.backendDOMNodeId }).catch(() => {});
        await this.send(tabId, "Input.insertText", { text });
        return { ok: true, kind, ref: bound.ref, typed_chars: text.length };
      }

      case "select": {
        const known = this.refStore.resolve(tabId, normalizeRef(action.ref));
        if (known) await this.assertNotSensitiveDomNode(tabId, known);
        const bound = (await this.acquire(tabId, action)).bound;
        await this.assertNotSensitiveDomNode(tabId, bound);
        if (!bound.backendDOMNodeId) throw new ExtError("stale_ref", `Ref ${bound.ref} has no DOM node`);
        const value = String(action.value ?? action.text ?? "");
        const resolved = await this.send(tabId, "DOM.resolveNode", { backendNodeId: bound.backendDOMNodeId });
        const objectId = (resolved.object as { objectId?: string } | undefined)?.objectId;
        if (!objectId) throw new ExtError("stale_ref", `Could not resolve ${bound.ref}`);
        await this.send(tabId, "Runtime.callFunctionOn", {
          objectId,
          arguments: [{ value }],
          returnByValue: true,
          functionDeclaration: `function(val) {
            this.value = val;
            this.dispatchEvent(new Event("input", { bubbles: true }));
            this.dispatchEvent(new Event("change", { bubbles: true }));
            return { ok: true, value: this.value };
          }`,
        });
        return { ok: true, kind, ref: bound.ref, value };
      }

      case "key": {
        const resolved = resolveKeyPress(action.key ?? "");
        await this.send(tabId, "Input.dispatchKeyEvent", {
          type: "keyDown",
          key: resolved.descriptor.key,
          code: resolved.descriptor.code,
          windowsVirtualKeyCode: resolved.descriptor.windowsVirtualKeyCode,
          text: resolved.descriptor.text,
          modifiers: resolved.mask,
        });
        await this.send(tabId, "Input.dispatchKeyEvent", {
          type: "keyUp",
          key: resolved.descriptor.key,
          code: resolved.descriptor.code,
          windowsVirtualKeyCode: resolved.descriptor.windowsVirtualKeyCode,
          modifiers: resolved.mask,
        });
        return { ok: true, kind, key: action.key };
      }

      case "scroll": {
        const dir = action.direction ?? "down";
        const deltaX = dir === "left" ? -480 : dir === "right" ? 480 : 0;
        const deltaY = dir === "up" ? -480 : dir === "down" ? 480 : 0;
        await this.send(tabId, "Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: 200,
          y: 200,
          deltaX,
          deltaY,
        });
        return { ok: true, kind, direction: dir };
      }

      case "navigate": {
        const safeUrl = validateNavUrl(action.url ?? "");
        await this.send(tabId, "Page.navigate", { url: safeUrl });
        this.refStore.nextGeneration(tabId);
        return { ok: true, kind, url: safeUrl };
      }

      default:
        throw new ExtError("E_BAD_REQUEST", `Unsupported action kind: ${String(kind)}`);
    }
  }
}
