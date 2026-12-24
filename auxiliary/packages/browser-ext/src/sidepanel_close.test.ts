// Card t_5eaf44e9, v1.3.1 close the add-on panel: X button in the header and Escape-to-close,
// both ending in window.close() and nothing else (no message to the background, no detach).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type FakeListener = (ev: FakeEvent) => unknown;

interface FakeEvent {
  type: string;
  target: FakeElement;
  currentTarget: FakeElement;
  key?: string;
  isComposing?: boolean;
  repeat?: boolean;
  defaultPrevented: boolean;
  propagationStopped: boolean;
  preventDefault(): void;
  stopPropagation(): void;
}

function matchesSimple(el: FakeElement, part: string): boolean {
  let rest = part.trim();
  if (!rest) return false;
  const tagMatch = rest.match(/^[a-zA-Z0-9_-]+/);
  if (tagMatch) {
    if (el.tagName.toLowerCase() !== tagMatch[0].toLowerCase()) return false;
    rest = rest.slice(tagMatch[0].length);
  }
  while (rest.length > 0) {
    if (rest.startsWith("#")) {
      const m = rest.match(/^#([a-zA-Z0-9_-]+)/);
      if (!m || el.id !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith(".")) {
      const m = rest.match(/^\.([a-zA-Z0-9_-]+)/);
      if (!m || !el.classList.contains(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest.startsWith("[")) {
      const m = rest.match(/^\[([^=\]]+)(?:="([^"]*)")?\]/);
      if (!m) return false;
      const val = el.getAttribute(m[1]);
      if (val === null) return false;
      if (m[2] !== undefined && val !== m[2]) return false;
      rest = rest.slice(m[0].length);
    } else {
      return false;
    }
  }
  return true;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  return selector.split(",").some((group) => {
    const parts = group.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    if (!matchesSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (cur && !matchesSimple(cur, parts[i])) cur = cur.parentNode;
      if (!cur) return false;
      cur = cur.parentNode;
    }
    return true;
  });
}

class FakeElement {
  readonly tagName: string;
  readonly ownerDocument: FakeDocument;
  children: FakeElement[] = [];
  parentNode: FakeElement | null = null;
  listeners: Record<string, FakeListener[]> = {};
  attributes: Record<string, string> = {};
  dataset: Record<string, string> = {};
  hidden = false;
  disabled = false;
  value = "";
  type = "";
  title = "";
  placeholder = "";
  scrollHeight = 0;
  clientHeight = 0;
  scrollTop = 0;
  private _text = "";

  constructor(doc: FakeDocument, tag: string) {
    this.ownerDocument = doc;
    this.tagName = tag.toUpperCase();
  }

  get id(): string {
    return this.attributes.id ?? "";
  }
  set id(v: string) {
    this.attributes.id = v;
    if (v) this.ownerDocument.register(this);
  }

  get className(): string {
    return this.attributes.class ?? "";
  }
  set className(v: string) {
    this.attributes.class = v;
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join("");
  }
  set textContent(v: string | null) {
    this._text = v == null ? "" : String(v);
    for (const c of this.children) c.parentNode = null;
    this.children = [];
  }

  get classList() {
    const get = () => new Set(this.className.split(/\s+/).filter(Boolean));
    const put = (s: Set<string>) => {
      this.className = [...s].join(" ");
    };
    return {
      add: (...cls: string[]) => put(new Set([...get(), ...cls])),
      remove: (...cls: string[]) => {
        const s = get();
        for (const c of cls) s.delete(c);
        put(s);
      },
      toggle: (c: string, force?: boolean) => {
        const s = get();
        const want = force ?? !s.has(c);
        if (want) s.add(c);
        else s.delete(c);
        put(s);
        return want;
      },
      contains: (c: string) => get().has(c),
    };
  }

  setAttribute(name: string, value: string): void {
    const s = String(value);
    this.attributes[name] = s;
    if (name === "id") this.ownerDocument.register(this);
  }

  getAttribute(name: string): string | null {
    return Object.prototype.hasOwnProperty.call(this.attributes, name) ? this.attributes[name] : null;
  }

  removeAttribute(name: string): void {
    delete this.attributes[name];
  }

  addEventListener(type: string, fn: FakeListener): void {
    (this.listeners[type] ??= []).push(fn);
  }

  append(...nodes: Array<FakeElement | string>): void {
    for (const n of nodes) {
      if (typeof n === "string") {
        this._text += n;
      } else {
        n.parentNode = this;
        this.children.push(n);
      }
    }
  }

  appendChild(node: FakeElement): FakeElement {
    node.parentNode = this;
    this.children.push(node);
    return node;
  }

  replaceChildren(...nodes: Array<FakeElement | string>): void {
    this._text = "";
    for (const c of this.children) c.parentNode = null;
    this.children = [];
    this.append(...nodes);
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const c of node.children) {
        if (matchesSelector(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  dispatch(type: string, extra: Partial<FakeEvent> = {}): FakeEvent {
    const ev: FakeEvent = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      propagationStopped: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {
        this.propagationStopped = true;
      },
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur && !ev.propagationStopped) {
      ev.currentTarget = cur;
      for (const fn of cur.listeners[type] ?? []) fn(ev);
      cur = cur.parentNode;
    }
    return ev;
  }

  click(): void {
    this.dispatch("click");
  }

  requestSubmit(): void {
    this.dispatch("submit");
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }
}

class FakeDocument {
  title = "";
  activeElement: FakeElement | null = null;
  readonly body: FakeElement;
  private readonly byId = new Map<string, FakeElement>();

  constructor() {
    this.body = new FakeElement(this, "body");
  }

  register(el: FakeElement): void {
    if (el.id) this.byId.set(el.id, el);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(this, tag);
  }

  getElementById(id: string): FakeElement {
    let el = this.byId.get(id);
    if (!el) {
      el = this.createElement("div");
      el.id = id;
      this.body.append(el);
    }
    return el;
  }

  querySelector(selector: string): FakeElement | null {
    return this.body.querySelector(selector);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.body.querySelectorAll(selector);
  }

  addEventListener(type: string, fn: FakeListener): void {
    this.body.addEventListener(type, fn);
  }
}

// sidepanel.ts places the Stop button with Element.after().
(FakeElement.prototype as unknown as { after: (...nodes: FakeElement[]) => void }).after = function (this: FakeElement, ...nodes: FakeElement[]) {
  const parent = this.parentNode;
  if (!parent) return;
  for (const n of nodes) n.parentNode = parent;
  parent.children.splice(parent.children.indexOf(this) + 1, 0, ...nodes);
};

const realSetTimeout = globalThis.setTimeout;

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => realSetTimeout(r, 0));
  }
}

const doc = new FakeDocument();
function make(tag: string, id: string, parent: FakeElement = doc.body): FakeElement {
  const e = doc.createElement(tag);
  e.id = id;
  parent.append(e);
  return e;
}

const header = make("header", "sp-header");
const menuBtn = make("button", "menu-btn", header);
const closeBtn = make("button", "close-panel-btn", header);
const spMenu = make("div", "sp-menu", header);
spMenu.hidden = true;
const tabList = make("ul", "tab-list");
const chatForm = make("form", "chat-form");
const chatSlash = make("ul", "chat-slash", chatForm);
chatSlash.hidden = true;
const chatInput = make("textarea", "chat-input", chatForm);
make("button", "chat-send", chatForm);

let closes = 0;
const sent: Array<Record<string, unknown>> = [];

const define = (name: string, value: unknown) =>
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

async function load(): Promise<void> {
  const close = () => {
    closes++;
  };
  define("document", doc);
  define("window", globalThis);
  define("close", close);
  define("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
  define("setInterval", (() => ({ unref() {} })) as unknown as typeof setInterval);
  // the connected panel polls on timers; they must not keep the test process alive
  define("setTimeout", ((fn: () => void, ms?: number) => realSetTimeout(fn, ms).unref()) as unknown as typeof setTimeout);
  define("fetch", async () => ({
    ok: true,
    status: 200,
    json: async () => ({ messages: [], working: false, mission: null, session_id: "s1", skills: [], approvals: [] }),
  }));
  define("chrome", {
    runtime: {
      getManifest: () => ({ version: "1.3.1" }),
      sendMessage: async (msg: Record<string, unknown>) => {
        sent.push(msg);
        return {
          ok: true,
          state: {
            status: "connected",
            nodeOrigin: "http://127.0.0.1:4480",
            nodeId: "EffiBit01",
            sessionToken: "tok-1",
            expiresAt: "2026-12-31T00:00:00Z",
            attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
          },
        };
      },
      onMessage: { addListener: () => {} },
    },
    tabs: {
      query: async () => [{ id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
      onActivated: { addListener: () => {} },
    },
    permissions: { contains: async () => true, request: async () => true },
  });
  await import("./sidepanel.ts");
  await flush();
}

let loaded: Promise<void> | null = null;
async function panel(): Promise<void> {
  await (loaded ??= load());
  spMenu.hidden = true;
  closes = 0;
}

// dispatched on the body, where the fake document keeps its listeners
function key(k: string, extra: Partial<FakeEvent> = {}, on: FakeElement = doc.body): void {
  on.dispatch("keydown", { key: k, isComposing: false, repeat: false, ...extra });
}

test("close panel: the static header has the X button after the Menu button", () => {
  const html = readFileSync(resolve(import.meta.dirname, "../static/sidepanel.html"), "utf8");
  const inner = html.match(/<header\b[^>]*id="sp-header"[^>]*>([\s\S]*?)<\/header>/)?.[1] ?? "";
  const btn = inner.match(/<button\b([^>]*\bid="close-panel-btn"[^>]*)>([\s\S]*?)<\/button>/);
  assert.ok(btn, "#sp-header should contain <button id=\"close-panel-btn\">");
  assert.match(btn[1]!, /\bclass="sp-icon-btn"/);
  assert.match(btn[1]!, /\btype="button"/);
  assert.match(btn[1]!, /\btitle="Close panel"/);
  assert.match(btn[1]!, /\baria-label="Close panel"/);
  assert.match(btn[2]!, /<svg\b/);
  assert.ok(inner.indexOf('id="close-panel-btn"') > inner.indexOf('id="menu-btn"'), "close button comes after #menu-btn");
});

test("close panel: clicking X calls window.close exactly once", async () => {
  await panel();
  closeBtn.click();
  await flush();
  assert.equal(closes, 1);
});

test("close panel: Escape calls window.close exactly once", async () => {
  await panel();
  key("Escape");
  await flush();
  assert.equal(closes, 1);
});

test("close panel: Escape with the Menu open only hides the Menu, the next Escape closes", async () => {
  await panel();
  menuBtn.click();
  assert.equal(spMenu.hidden, false, "Menu opens");
  key("Escape");
  await flush();
  assert.equal(spMenu.hidden, true, "first Escape hides the Menu");
  assert.equal(closes, 0, "first Escape does not close the panel");
  key("Escape");
  await flush();
  assert.equal(closes, 1, "second Escape closes the panel");
});

test("close panel: defaultPrevented, composing or repeated Escape and other keys do not close", async () => {
  await panel();
  key("Escape", { defaultPrevented: true });
  assert.equal(closes, 0, "defaultPrevented");
  key("Escape", { isComposing: true });
  assert.equal(closes, 0, "isComposing");
  key("Escape", { repeat: true });
  assert.equal(closes, 0, "repeat");
  for (const k of ["Enter", "a", "Tab"]) key(k);
  assert.equal(closes, 0, "other keys");
  // the slash-command list's own Escape (prevented in the input, then bubbles to document)
  chatInput.value = "/";
  chatInput.dispatch("input");
  assert.equal(chatSlash.hidden, false, "slash list opens");
  key("Escape", {}, chatInput);
  assert.equal(chatSlash.hidden, true, "Escape closes the slash list");
  assert.equal(closes, 0, "Escape used by the slash list");
  chatInput.value = "";
  // control: the same listener does close on a plain Escape
  key("Escape");
  await flush();
  assert.equal(closes, 1, "plain Escape");
});

for (const [name, act] of [
  ["X", () => closeBtn.click()],
  ["Escape", () => key("Escape")],
] as const) {
  test(`close panel: ${name} leaves the attached tab listed and sends no message`, async () => {
    await panel();
    assert.ok(tabList.textContent.includes("OSIRIS"), "attached tab is listed before closing");
    sent.length = 0;
    act();
    await flush();
    assert.equal(closes, 1);
    assert.ok(tabList.textContent.includes("OSIRIS"), "attached tab is still listed");
    assert.ok(!sent.some((m) => m.type === "detach_tab" || m.type === "disconnect"), "no detach or disconnect");
    assert.deepEqual(sent, [], "closing sends no message at all");
  });
}
