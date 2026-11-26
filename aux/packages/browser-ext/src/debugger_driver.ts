// Tab driver over chrome.debugger (CDP 1.3) for opted-in tabs only.
// Adapted from abundantbeing/hermes-browser-extension@d6ba322 (MIT)
// (browser-control-browser-adapters.mjs, browser-control-executor.mjs).

import { resolveKeyPress } from "./keys.ts";
import {
  type AttachedTabInfo,
  type BrowserAction,
  ExtError,
  validateNavUrl,
} from "./protocol.ts";
import { compactText, isSensitiveTarget } from "./sensitive.ts";
import {
  type BoundRef,
  isInteractiveRole,
  RefStore,
  type RenderedSnapshot,
  renderSnapshot,
  type SnapshotBudgetKind,
  type SnapshotElementInput,
  type SnapshotHeading,
} from "./snapshot.ts";

const CDP_VERSION = "1.3";
const FRAME_MIN_INTERVAL_MS = 500; // max 2 fps
const STALE_NODE_RE =
  /could not find node|no node with given id|node with given id|node is detached|does not belong to the document|no node found for given backend id|could not find object/i;

export interface ChromeDebuggerLike {
  attach(target: { tabId: number }, version: string): Promise<void>;
  detach(target: { tabId: number }): Promise<void>;
  sendCommand(target: { tabId: number }, method: string, params?: Record<string, unknown>): Promise<Record<string, unknown>>;
  onDetach?: { addListener(fn: (source: { tabId?: number }, reason: string) => void): void };
  onEvent?: { addListener(fn: (source: { tabId?: number }, method: string, params?: Record<string, unknown>) => void): void };
}

export interface ChromeTabsLike {
  get(tabId: number): Promise<{ id?: number; title?: string; url?: string }>;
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
  onTabDetached?: (tabId: number, reason?: string) => void;
}

interface AXNode {
  role?: { value?: string };
  name?: { value?: string };
  backendDOMNodeId?: number;
  ignored?: boolean;
  properties?: Array<{ name?: string; value?: { value?: unknown } }>;
}

function axProp(node: AXNode, propName: string): unknown {
  return node.properties?.find((p) => p.name === propName)?.value?.value;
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
  private onTabDetached?: (tabId: number, reason?: string) => void;
  private attached = new Map<number, AttachedTabInfo>();
  private lastFrameAt = new Map<number, number>();
  private refStore = new RefStore();

  constructor(opts: DriverOptions) {
    this.chrome = opts.chrome;
    this.now = opts.now ?? (() => Date.now());
    this.onFrame = opts.onFrame;
    this.onTabAttached = opts.onTabAttached;
    this.onTabDetached = opts.onTabDetached;

    this.chrome.debugger.onDetach?.addListener((source, reason) => {
      const tabId = source.tabId;
      if (typeof tabId === "number" && this.attached.has(tabId)) {
        this.cleanupTab(tabId, reason);
      }
    });

    this.chrome.debugger.onEvent?.addListener((source, method, params) => {
      if (method === "Page.screencastFrame" && typeof source.tabId === "number") {
        void this.handleScreencastFrame(source.tabId, params ?? {});
      }
    });

    this.chrome.tabs.onRemoved?.addListener((tabId) => {
      if (this.attached.has(tabId)) {
        void this.detachTab(tabId, "tab_closed");
      }
    });

    this.chrome.tabs.onUpdated?.addListener((tabId, changeInfo) => {
      const cur = this.attached.get(tabId);
      if (!cur) return;
      if (typeof changeInfo.title === "string") cur.title = changeInfo.title;
      if (typeof changeInfo.url === "string") {
        cur.url = changeInfo.url;
        this.refStore.nextGeneration(tabId);
      }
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
      await this.send(tabId, "Page.startScreencast", {
        format: "jpeg",
        quality: 60,
        maxWidth: 1280,
        maxHeight: 800,
        everyNthFrame: 1,
      });
    } catch (err) {
      await this.chrome.debugger.detach({ tabId }).catch(() => {});
      throw err;
    }

    this.attached.set(tabId, info);
    this.onTabAttached?.({ ...info });
    return { ...info };
  }

  async detachTab(tabId: number, reason = "user_detached"): Promise<void> {
    if (!this.attached.has(tabId)) return;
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
    this.attached.delete(tabId);
    this.lastFrameAt.delete(tabId);
    this.refStore.clearTab(tabId);
    this.onTabDetached?.(tabId, reason);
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
    this.onFrame?.({ tab_id: tabId, jpeg_b64: data, w, h });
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

    const axRes = await this.send(tabId, "Accessibility.getFullAXTree");
    const rawNodes = Array.isArray(axRes.nodes) ? (axRes.nodes as AXNode[]) : [];

    const evalRes = await this.send(tabId, "Runtime.evaluate", {
      returnByValue: true,
      expression: `(() => ({
        url: location.href,
        title: document.title,
        text: (document.body && document.body.innerText ? document.body.innerText : "").slice(0, 20000),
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

    tabInfo.url = url;
    tabInfo.title = title;

    const elements: SnapshotElementInput[] = [];
    for (const node of rawNodes) {
      if (node.ignored) continue;
      const role = compactText(node.role?.value ?? "", 60).toLowerCase();
      if (!isInteractiveRole(role)) continue;
      const autocomplete = axProp(node, "autocomplete");
      const disabled = axProp(node, "disabled") === true;
      const focused = axProp(node, "focused") === true;
      const editable = axProp(node, "editable") === true;
      const checked = axProp(node, "checked") as boolean | "mixed" | undefined;
      const expanded = axProp(node, "expanded") as boolean | undefined;
      const selected = axProp(node, "selected") === true;
      const val = axProp(node, "value");
      elements.push({
        backendDOMNodeId: typeof node.backendDOMNodeId === "number" ? node.backendDOMNodeId : undefined,
        role,
        name: compactText(node.name?.value ?? "", 300),
        autocomplete: typeof autocomplete === "string" ? autocomplete : undefined,
        disabled,
        focused,
        editable,
        hasValue: val !== undefined && val !== "",
        checked,
        expanded,
        selected,
      });
    }

    const { generation, refs } = this.refStore.bind(tabId, elements);
    return renderSnapshot({
      url,
      title,
      refs,
      headings,
      excerpt,
      budget,
      documentGeneration: generation,
    });
  }

  private resolveBoundRef(tabId: number, ref?: string): BoundRef {
    if (!ref || !ref.startsWith("@")) {
      throw new ExtError("stale_ref", `Missing or invalid ref: ${String(ref ?? "")}`);
    }
    const bound = this.refStore.resolve(tabId, ref);
    if (!bound) {
      throw new ExtError("stale_ref", `Stale or unknown ref ${ref}; take a new snapshot`);
    }
    return bound;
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

  private async getElementCenter(tabId: number, backendNodeId: number): Promise<{ x: number; y: number }> {
    await this.send(tabId, "DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
    const box = await this.send(tabId, "DOM.getBoxModel", { backendNodeId });
    const content = (box.model as { content?: number[] } | undefined)?.content;
    if (!Array.isArray(content) || content.length < 8) {
      throw new ExtError("stale_ref", "Element has no layout box");
    }
    const x = (content[0] + content[2] + content[4] + content[6]) / 4;
    const y = (content[1] + content[3] + content[5] + content[7]) / 4;
    return { x: Math.round(x), y: Math.round(y) };
  }

  async act(tabId: number, action: BrowserAction): Promise<Record<string, unknown>> {
    this.assertAttached(tabId);
    const kind = action?.kind;

    switch (kind) {
      case "click": {
        const bound = this.resolveBoundRef(tabId, action.ref);
        if (!bound.backendDOMNodeId) throw new ExtError("stale_ref", `Ref ${bound.ref} has no DOM node`);
        const { x, y } = await this.getElementCenter(tabId, bound.backendDOMNodeId);
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
        return { ok: true, kind, ref: bound.ref, point: { x, y } };
      }

      case "type": {
        const bound = this.resolveBoundRef(tabId, action.ref);
        await this.assertNotSensitiveDomNode(tabId, bound);
        if (!bound.backendDOMNodeId) throw new ExtError("stale_ref", `Ref ${bound.ref} has no DOM node`);
        const text = String(action.text ?? "");
        const { x, y } = await this.getElementCenter(tabId, bound.backendDOMNodeId);
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
        await this.send(tabId, "DOM.focus", { backendNodeId: bound.backendDOMNodeId }).catch(() => {});
        await this.send(tabId, "Input.insertText", { text });
        return { ok: true, kind, ref: bound.ref, typed_chars: text.length };
      }

      case "select": {
        const bound = this.resolveBoundRef(tabId, action.ref);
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
