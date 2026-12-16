import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

const staticDir = resolve(import.meta.dirname, "../static");

test("browser add-on sidepanel chat input has rows >= 3 and 3-line min-height", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const textareaMatch = html.match(/<textarea[^>]*id="chat-input"[^>]*>/);
  assert.ok(textareaMatch, "chat-input textarea should exist");
  const rowsMatch = textareaMatch[0].match(/rows="(\d+)"/);
  assert.ok(rowsMatch, "chat-input textarea should have rows attribute");
  assert.ok(Number(rowsMatch[1]) >= 3, `expected rows >= 3, got ${rowsMatch[1]}`);

  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  const inputBlock = css.match(/\.assist-input\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(inputBlock, /min-height:\s*calc\(1\.4em\s*\*\s*3\b/);
});

test("v13n static HTML & CSS: compact header, status bar/drawer, and Learn sibling view", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");

  const headerMatch = html.match(/<header\b[^>]*id="sp-header"[^>]*>([\s\S]*?)<\/header>/);
  assert.ok(headerMatch, "sidepanel.html should have <header id=\"sp-header\">");
  assert.match(headerMatch[0], /<header\b[^>]*\bclass="[^"]*\bsp-header\b/);
  for (const id of ["nav-chat-btn", "nav-learn-btn", "nav-learn-dot", "new-chat-btn", "menu-btn", "sp-menu"]) {
    assert.ok(headerMatch[1].includes(`id="${id}"`), `#sp-header should contain #${id}`);
  }

  const headerCss = css.match(/\.sp-header\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(headerCss, /\bheight:\s*42px\b/, ".sp-header should have height: 42px");
  const statusBarCss = css.match(/\.sp-status-bar\s*\{[^}]*\}/)?.[0] ?? "";
  assert.match(statusBarCss, /\bheight:\s*28px\b/, ".sp-status-bar should have height: 28px");

  assert.match(html, /<button\b[^>]*\bid="status-row"[^>]*\bclass="[^"]*\bsp-status-bar\b|<button\b[^>]*\bclass="[^"]*\bsp-status-bar\b[^>]*\bid="status-row"/);
  assert.match(html, /<section\b[^>]*\bid="status-drawer"/);

  const chatViewMatch = html.match(/<main\b[^>]*id="chat-view"[^>]*>([\s\S]*?)<\/main>/);
  assert.ok(chatViewMatch, "sidepanel.html should have <main id=\"chat-view\">");
  assert.ok(!chatViewMatch[1].includes('id="learn-section"'), "#chat-view must NOT contain #learn-section");

  const learnSectionMatch = html.match(/<section\b[^>]*id="learn-section"[^>]*>([\s\S]*?)<\/section>/);
  assert.ok(learnSectionMatch, "sidepanel.html should have sibling <section id=\"learn-section\">");
  assert.ok(learnSectionMatch[1].includes('id="learn-back-btn"'), "#learn-section should contain #learn-back-btn");
});

interface FakeListener {
  (ev: FakeEvent): unknown;
}

interface FakeEvent {
  type: string;
  target: FakeElement;
  currentTarget: FakeElement;
  key?: string;
  shiftKey?: boolean;
  isComposing?: boolean;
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

async function flush(): Promise<void> {
  for (let i = 0; i < 6; i++) {
    await new Promise((r) => setTimeout(r, 0));
  }
}

test("v13n runtime DOM behavior: connection states, drawer toggle, Learn view switch, and preserved handlers", async () => {
  const doc = new FakeDocument();
  const make = (tag: string, id: string, cls = "", parent = doc.body): FakeElement => {
    const e = doc.createElement(tag);
    e.id = id;
    if (cls) e.className = cls;
    parent.append(e);
    return e;
  };

  const spHeader = make("header", "sp-header", "sp-header");
  make("button", "nav-chat-btn", "sp-nav-btn", spHeader);
  const navLearnBtn = make("button", "nav-learn-btn", "sp-nav-btn", spHeader);
  const navLearnDot = make("span", "nav-learn-dot", "sp-nav-dot", navLearnBtn);
  navLearnDot.hidden = true;
  make("button", "new-chat-btn", "sp-btn", spHeader);
  make("button", "menu-btn", "sp-btn", spHeader);
  const spMenu = make("div", "sp-menu", "sp-menu", spHeader);
  spMenu.hidden = true;
  make("button", "verbose-btn", "sp-btn", spMenu);

  const statusRow = make("button", "status-row", "sp-status-bar");
  make("span", "conn-dot", "assist-dot", statusRow);
  const connStatus = make("span", "conn-status", "", statusRow);

  const statusDrawer = make("section", "status-drawer", "sp-drawer");
  const connWhy = make("p", "conn-why", "", statusDrawer);
  const reconnectBtn = make("button", "reconnect-btn", "sp-btn", statusDrawer);
  reconnectBtn.hidden = true;
  const disconnectBtn = make("button", "disconnect-btn", "sp-btn", statusDrawer);
  disconnectBtn.hidden = true;
  const connectForm = make("form", "connect-form", "sp-fields", statusDrawer);
  const nodeInput = make("input", "node-input", "sp-input", connectForm);
  const ticketInput = make("input", "ticket-input", "sp-input", connectForm);
  make("button", "connect-btn", "sp-btn", connectForm);
  make("p", "conn-error", "assist-error", statusDrawer);
  const attachBtn = make("button", "attach-btn", "sp-btn", statusDrawer);
  const tabList = make("ul", "tab-list", "sp-tab-list", statusDrawer);
  make("div", "tab-empty", "sp-empty", statusDrawer);
  make("p", "mission-line", "sp-mission", statusDrawer);

  const chatView = make("main", "chat-view", "sp-chat-view");
  make("span", "chat-dot", "assist-dot", chatView);
  make("div", "chat-log", "assist-log", chatView);
  make("div", "chat-status", "assist-status", chatView);
  make("p", "chat-error", "assist-error", chatView);
  const chatForm = make("form", "chat-form", "assist-form", chatView);
  const chatSlash = make("ul", "chat-slash", "sp-slash", chatForm);
  chatSlash.hidden = true;
  make("textarea", "chat-input", "assist-input", chatForm);
  make("button", "chat-send", "assist-send", chatForm);

  const learnSection = make("section", "learn-section", "sp-learn");
  learnSection.hidden = true;
  const learnBackBtn = make("button", "learn-back-btn", "sp-btn", learnSection);
  make("div", "learn-review-slot", "", learnSection);
  make("div", "learn-can-card", "", learnSection);
  make("div", "learn-approvals", "", learnSection);
  make("input", "rec-name-input", "", learnSection);
  make("button", "watch-learn-btn", "", learnSection);
  make("div", "learn-timer", "", learnSection);
  make("p", "learn-msg", "", learnSection);
  make("p", "learn-error", "", learnSection);

  const stored = new Map<string, string>();
  const sentMessages: Array<Record<string, unknown>> = [];
  let onStateUpdate: (msg: Record<string, unknown>) => void = () => {};
  let onTabActivated: () => void = () => {};
  let activeTabs: Array<{ id?: number; title?: string; url?: string }> = [
    { id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" },
  ];

  let currentLearnStatus: Record<string, unknown> = {
    attached: true,
    pane_id: "x-7",
    mode: "advisor",
    api: { learning: false, session: null },
    rec: { recording: false, session: null },
    approvals: [],
  };

  const define = (name: string, value: unknown) =>
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

  define("document", doc);
  define("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  });
  define("setInterval", (() => ({ unref() {} })) as unknown as typeof setInterval);
  define("fetch", async (input: string | URL) => {
    const url = String(input);
    if (url.includes("/mission/api/browser/learn/status")) {
      return { ok: true, status: 200, json: async () => currentLearnStatus };
    }
    if (url.includes("/mission/api/assist/learn-reviews")) {
      return { ok: true, status: 200, json: async () => ({ messages: [] }) };
    }
    if (url.includes("/mission/api/learn/skills")) {
      return { ok: true, status: 200, json: async () => ({ skills: [] }) };
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ messages: [], working: false, mission: null, session_id: "s1" }),
    };
  });
  define("chrome", {
    runtime: {
      getManifest: () => ({ version: "1.2.0" }),
      sendMessage: async (msg: Record<string, unknown>) => {
        sentMessages.push(msg);
        if (msg.type === "get_state") {
          return {
            ok: true,
            state: {
              status: "disconnected",
              nodeOrigin: "",
              nodeId: "",
              sessionToken: "",
              expiresAt: "",
              attachedTabs: [],
            },
          };
        }
        return {
          ok: true,
          state: {
            status: msg.type === "disconnect" ? "disconnected" : "connected",
            nodeOrigin: "http://127.0.0.1:4480",
            nodeId: "EffiBit01",
            sessionToken: msg.type === "disconnect" ? "" : "tok-1",
            expiresAt: "2026-12-31T00:00:00Z",
            attachedTabs: msg.type === "detach_tab" || msg.type === "disconnect"
              ? []
              : [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
          },
        };
      },
      onMessage: {
        addListener: (fn: (msg: Record<string, unknown>) => void) => {
          onStateUpdate = fn;
        },
      },
    },
    tabs: {
      query: async () => activeTabs,
      onActivated: {
        addListener: (fn: () => void) => {
          onTabActivated = fn;
        },
      },
    },
    permissions: {
      contains: async () => true,
      request: async () => true,
    },
  });

  await import("./sidepanel.ts");
  await flush();

  // Connected
  onStateUpdate({
    type: "state_update",
    status: "connected",
    nodeId: "EffiBit01",
    nodeOrigin: "http://127.0.0.1:4480",
    sessionToken: "tok-1",
    expiresAt: "2026-12-31T00:00:00Z",
    attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
  });
  await flush();

  assert.equal(statusDrawer.hidden, true, "drawer collapses when connected");
  assert.equal(statusRow.getAttribute("aria-expanded"), "false");
  assert.ok(
    connStatus.textContent.includes("Connected, EffiBit01, 1 tab: OSIRIS"),
    `expected connected summary, got ${JSON.stringify(connStatus.textContent)}`,
  );

  // Chevron toggle
  statusRow.click();
  assert.equal(statusDrawer.hidden, false);
  assert.equal(statusRow.getAttribute("aria-expanded"), "true");
  statusRow.click();
  assert.equal(statusDrawer.hidden, true);
  assert.equal(statusRow.getAttribute("aria-expanded"), "false");

  // Disconnected
  onStateUpdate({
    type: "state_update",
    status: "disconnected",
    nodeId: "",
    nodeOrigin: "",
    sessionToken: "",
    expiresAt: "",
    attachedTabs: [],
  });
  await flush();

  assert.equal(statusDrawer.hidden, false, "drawer opens when disconnected");
  assert.ok(connStatus.textContent.includes("Not connected"), `got ${JSON.stringify(connStatus.textContent)}`);
  assert.ok(connWhy.textContent.includes("Paste the node address and a pairing ticket"), `got ${JSON.stringify(connWhy.textContent)}`);
  assert.equal(connectForm.hidden, false);

  // Reconnecting
  onStateUpdate({
    type: "state_update",
    status: "connecting",
    nodeId: "EffiBit01",
    nodeOrigin: "http://127.0.0.1:4480",
    sessionToken: "tok-1",
    expiresAt: "2026-12-31T00:00:00Z",
    detail: "Reconnecting in 4s",
    attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
  });
  await flush();

  assert.equal(statusDrawer.hidden, false, "drawer opens when reconnecting");
  assert.equal(connStatus.textContent, "The Kheira add-on is reconnecting");
  assert.ok(connWhy.textContent.includes("The Kheira add-on is reconnecting"), `got ${JSON.stringify(connWhy.textContent)}`);
  assert.equal(reconnectBtn.hidden, false);

  // Learn view switch & red dot & no Learn card in chat
  activeTabs = [{ id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }];
  onTabActivated();
  onStateUpdate({
    type: "state_update",
    status: "connected",
    nodeId: "EffiBit01",
    nodeOrigin: "http://127.0.0.1:4480",
    sessionToken: "tok-1",
    expiresAt: "2026-12-31T00:00:00Z",
    attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
  });
  await flush();

  assert.equal(chatView.hidden, false);
  assert.equal(learnSection.hidden, true);
  assert.equal(navLearnDot.hidden, true);
  assert.equal(chatView.querySelector("#learn-section"), null, "no Learn card inside chat view");

  currentLearnStatus = {
    attached: true,
    pane_id: "x-7",
    mode: "advisor",
    api: { learning: false, session: null },
    rec: { recording: true, session: { id: "lr-1", name: "Check inbox", started_at: new Date().toISOString(), steps: 2, secrets: 0 } },
    approvals: [],
  };
  navLearnBtn.click();
  onTabActivated();
  await flush();

  assert.equal(chatView.hidden, true);
  assert.equal(learnSection.hidden, false);
  assert.equal(navLearnDot.hidden, false, "red recording dot appears while recording");

  learnBackBtn.click();
  assert.equal(chatView.hidden, false);
  assert.equal(learnSection.hidden, true);

  // Handlers preserved
  sentMessages.length = 0;
  nodeInput.value = "http://127.0.0.1:4480";
  ticketInput.value = "t1";
  connectForm.requestSubmit();
  await flush();
  assert.ok(
    sentMessages.some((m) => m.type === "pair" && m.nodeOrigin === "http://127.0.0.1:4480" && m.ticket === "t1"),
    "connect-form sends pair message",
  );

  sentMessages.length = 0;
  onStateUpdate({
    type: "state_update",
    status: "connected",
    nodeId: "EffiBit01",
    nodeOrigin: "http://127.0.0.1:4480",
    sessionToken: "tok-1",
    expiresAt: "2026-12-31T00:00:00Z",
    attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
  });
  await flush();

  attachBtn.click();
  await flush();
  assert.ok(
    sentMessages.some((m) => (m.type === "attach_tab" || m.type === "detach_tab") && m.tabId === 7),
    "attach-btn sends attach_tab or detach_tab",
  );

  sentMessages.length = 0;
  onStateUpdate({
    type: "state_update",
    status: "connected",
    nodeId: "EffiBit01",
    nodeOrigin: "http://127.0.0.1:4480",
    sessionToken: "tok-1",
    expiresAt: "2026-12-31T00:00:00Z",
    attachedTabs: [{ tab_id: 7, title: "OSIRIS", url: "http://127.0.0.1:3000/" }],
  });
  await flush();

  const rowDetachBtn = tabList.querySelectorAll("button").find((b) => b.textContent === "Detach");
  assert.ok(rowDetachBtn, "tab-list should have a Detach button");
  rowDetachBtn.click();
  await flush();
  assert.ok(
    sentMessages.some((m) => m.type === "detach_tab" && m.tabId === 7),
    "tab-list Detach button sends detach_tab",
  );

  sentMessages.length = 0;
  disconnectBtn.click();
  await flush();
  assert.ok(
    sentMessages.some((m) => m.type === "disconnect"),
    "disconnect-btn sends disconnect",
  );
});

