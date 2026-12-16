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


// ---- v1.3.0 look: 13 px text, chat bubbles, composer strip, open fonts, text size, Stop while working ----

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";

// sidepanel.ts puts the Stop button right after Send with Element.after(); give the harness that method.
(FakeElement.prototype as unknown as { after: (...nodes: FakeElement[]) => void }).after = function (this: FakeElement, ...nodes: FakeElement[]) {
  const parent = this.parentNode;
  if (!parent) return;
  for (const n of nodes) n.parentNode = parent;
  parent.children.splice(parent.children.indexOf(this) + 1, 0, ...nodes);
};

const repoRoot = resolve(import.meta.dirname, "../../../..");
const pkgDir = resolve(import.meta.dirname, "..");
const missionStaticDir = resolve(pkgDir, "../mission/static");
const FONT_HASHES: Record<string, string> = {
  "SpaceGrotesk-latin.woff2": "0640890476fc1198ab4de571fb658de443c4d85b66466ec09534a8737ab1ce9d",
  "JetBrainsMono-latin.woff2": "14425ba9c695763c1547f48a206b7aa60350a33ae23de09f0407877f3fcd89eb",
};
const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

/** Bodies of every rule whose selector list matches `sel`, joined. */
function ruleBodies(css: string, sel: RegExp): string {
  const out: string[] = [];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (m[1]!.split(",").some((s) => sel.test(s.trim()))) out.push(m[2]!);
  }
  return out.join("\n");
}
const exactClass = (cls: string): RegExp => new RegExp(`(^|[\\s>])\\.${cls}$`);

function assertLookShape(css: string, name: string): void {
  const msg = ruleBodies(css, exactClass("assist-msg"));
  assert.match(msg, /font-size:\s*var\(--kh-text\)/, `${name} .assist-msg font-size`);
  assert.match(msg, /line-height:\s*1\.46\b/, `${name} .assist-msg line-height`);
  assert.match(ruleBodies(css, exactClass("assist-log")), /(^|[\s;])gap:\s*10px/, `${name} .assist-log gap`);
  const owner = ruleBodies(css, exactClass("assist-msg-owner"));
  assert.match(owner, /max-width:\s*85%/, `${name} owner max-width`);
  assert.match(owner, /border-radius:\s*18px 18px 4px 18px/, `${name} owner radius`);
  assert.match(ruleBodies(css, exactClass("assist-msg-agent")), /border-radius:\s*18px 18px 18px 4px/, `${name} agent radius`);
  const label = ruleBodies(css, /\.assist-msg-agent[^,]*::?before$/);
  assert.match(label, /content:\s*"Kheira"/, `${name} agent ::before content`);
  assert.match(label, /font-size:\s*10px/, `${name} agent ::before font-size`);
  assert.match(label, /text-transform:\s*uppercase/, `${name} agent ::before uppercase`);
}

test("v1.3.0 look: sidepanel.css has 13 px text size variable with 12 and 14 overrides", () => {
  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  assert.match(ruleBodies(css, /^:root$/), /--kh-text:\s*13px/);
  assert.match(ruleBodies(css, /^:root\[data-text-size="12"\]$/), /--kh-text:\s*12px/);
  assert.match(ruleBodies(css, /^:root\[data-text-size="14"\]$/), /--kh-text:\s*14px/);
});

test("v1.3.0 look: sidepanel.css message, bubble and label shapes", () => {
  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  assertLookShape(css, "sidepanel.css");
  assert.match(ruleBodies(css, exactClass("assist-msg-agent")), /align-self:\s*stretch/);
});

test("v1.3.0 look: sidepanel.css composer strip is 44 px with a top border", () => {
  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  const b = ruleBodies(css, exactClass("assist-form-actions"));
  assert.match(b, /(^|[\s;])height:\s*44px/);
  assert.match(b, /border-top:/);
});

test("v1.3.0 look: assist-panel.css has the same message, bubble and label shapes", () => {
  const css = readFileSync(resolve(missionStaticDir, "assist-panel.css"), "utf8");
  assert.match(css, /--kh-text:\s*13px/);
  assertLookShape(css, "assist-panel.css");
});

test("v1.3.0 fonts: the add-on ships exactly the two open fonts with the pinned hashes", () => {
  const dir = resolve(staticDir, "fonts");
  assert.ok(fs.existsSync(dir), "static/fonts/ is missing");
  assert.deepEqual(fs.readdirSync(dir).sort(), Object.keys(FONT_HASHES).sort());
  for (const [f, h] of Object.entries(FONT_HASHES)) assert.equal(sha256(fs.readFileSync(resolve(dir, f))), h, f);
});

test("v1.3.0 fonts: sidepanel.css @font-face loads the two fonts locally, never over http(s)", () => {
  const css = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  for (const f of Object.keys(FONT_HASHES)) assert.ok(faces.some((b) => b.includes(`url("fonts/${f}")`)), `@font-face for ${f}`);
  for (const b of faces) assert.doesNotMatch(b, /https?:\/\//);
});

test("v1.3.0 fonts: assist-panel.css embeds the two fonts as data: URLs with the pinned hashes", () => {
  const css = readFileSync(resolve(missionStaticDir, "assist-panel.css"), "utf8");
  const faces = css.match(/@font-face\s*\{[^}]*\}/g) ?? [];
  assert.equal(faces.length, 2);
  const got = faces.map((b) => {
    const m = b.match(/url\(\s*["']?data:font\/woff2;base64,([A-Za-z0-9+/=]+)/);
    assert.ok(m, "src must be url(data:font/woff2;base64,...)");
    return sha256(Buffer.from(m[1]!, "base64"));
  });
  assert.deepEqual(got.sort(), Object.values(FONT_HASHES).sort());
});

test("v1.3.0 fonts: THIRD_PARTY_NOTICES.md records both hashes and the OFL", () => {
  const txt = readFileSync(resolve(repoRoot, "THIRD_PARTY_NOTICES.md"), "utf8");
  for (const h of Object.values(FONT_HASHES)) assert.ok(txt.includes(h), h);
  assert.ok(txt.includes("SIL OPEN FONT LICENSE"));
});

test("v1.3.0 fonts: no Rules / Sigurd / Collapse font file anywhere in the tree", () => {
  let files: string[] = [];
  try {
    files = execFileSync("git", ["ls-files", "-z"], { cwd: repoRoot, encoding: "utf8", maxBuffer: 256 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] }).split("\0").filter(Boolean);
  } catch {
    const walk = (d: string): void => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (e.isDirectory()) {
          if (!["node_modules", "dist", ".git"].includes(e.name)) walk(resolve(d, e.name));
        } else files.push(resolve(d, e.name));
      }
    };
    walk(resolve(repoRoot, "aux"));
  }
  assert.ok(files.length > 0);
  const bad = files.filter((f) => /^(Rules|Sigurd|Collapse)[-._ ].*\.(woff2?|ttf|otf)$/i.test(f.split(/[\\/]/).pop()!));
  assert.deepEqual(bad, []);
});

test("v1.3.0 fonts: the zip build copies both fonts into the unpacked add-on and the zip", () => {
  const tmp = fs.mkdtempSync(resolve(os.tmpdir(), "ext-v130-"));
  try {
    const pkg = resolve(tmp, "browser-ext");
    for (const d of ["scripts", "src", "static"]) fs.cpSync(resolve(pkgDir, d), resolve(pkg, d), { recursive: true });
    fs.copyFileSync(resolve(pkgDir, "package.json"), resolve(pkg, "package.json"));
    fs.mkdirSync(resolve(tmp, "mission/static"), { recursive: true });
    for (const f of ["chat-cards.mjs", "page-kit.mjs", "assist-status.mjs", "chat-render.mjs", "chat-render-purify.mjs"]) fs.copyFileSync(resolve(missionStaticDir, f), resolve(tmp, "mission/static", f));
    execFileSync(process.execPath, [resolve(pkg, "scripts/build.mjs")], { cwd: pkg, stdio: "pipe" });
    const zip = fs.readFileSync(resolve(pkg, "dist/trellis-browser-ext.zip"));
    for (const f of Object.keys(FONT_HASHES)) {
      assert.ok(fs.existsSync(resolve(pkg, "dist/trellis-browser-ext/fonts", f)), `${f} missing from the unpacked add-on`);
      assert.ok(zip.includes(Buffer.from(`fonts/${f}`)), `${f} missing from the zip`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

interface SizeFake {
  tagName: string;
  className: string;
  textContent: string;
  type: string;
  children: SizeFake[];
  attrs: Record<string, string>;
  handlers: Record<string, Array<(ev: unknown) => void>>;
  append(...n: SizeFake[]): void;
  appendChild(n: SizeFake): SizeFake;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  addEventListener(t: string, fn: (ev: unknown) => void): void;
}

function sizeFake(tag: string): SizeFake {
  const el: SizeFake = {
    tagName: tag.toUpperCase(),
    className: "",
    textContent: "",
    type: "",
    children: [],
    attrs: {},
    handlers: {},
    append(...n) {
      el.children.push(...n);
    },
    appendChild(n) {
      el.children.push(n);
      return n;
    },
    setAttribute(k, v) {
      el.attrs[k] = String(v);
    },
    getAttribute(k) {
      return el.attrs[k] ?? null;
    },
    addEventListener(t, fn) {
      (el.handlers[t] ??= []).push(fn);
    },
  };
  return el;
}

async function mountSize(saved: string | null, withStorage = true) {
  const spec = "./sidepanel_text_size.ts";
  const { mountTextSize } = (await import(spec)) as { mountTextSize: (doc: unknown, menu: unknown, storage: unknown) => void };
  const root = sizeFake("html");
  const doc = { documentElement: root, createElement: (t: string) => sizeFake(t) };
  const menu = sizeFake("div");
  const store = new Map<string, string>();
  if (saved !== null) store.set("trellis.sidepanel.textSize", saved);
  const storage = withStorage
    ? { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) }
    : null;
  mountTextSize(doc, menu, storage);
  const all: SizeFake[] = [];
  const walk = (n: SizeFake): void => {
    for (const c of n.children) {
      all.push(c);
      walk(c);
    }
  };
  walk(menu);
  const buttons = all.filter((e) => e.tagName === "BUTTON");
  const click = (label: string): void => {
    const b = buttons.find((e) => e.textContent === label)!;
    for (const fn of b.handlers.click ?? []) fn({ preventDefault() {}, stopPropagation() {} });
  };
  return { root, menu, store, buttons, click, size: () => root.getAttribute("data-text-size") };
}

test("v1.3.0 text size: menu row has 12 / 13 / 14 buttons and the default is 13", async () => {
  const m = await mountSize(null);
  assert.deepEqual(m.buttons.map((b) => b.textContent), ["12", "13", "14"]);
  for (const b of m.buttons) assert.ok(b.className.split(/\s+/).includes("sp-text-size-btn"));
  assert.equal(m.menu.children.length, 1, "one row appended to the menu");
  assert.equal(m.size(), "13");
});

test("v1.3.0 text size: clicking 12, 14 and 13 saves, applies and marks the pressed button", async () => {
  const m = await mountSize(null);
  for (const n of ["12", "14", "13"]) {
    m.click(n);
    assert.equal(m.store.get("trellis.sidepanel.textSize"), n);
    assert.equal(m.size(), n);
    assert.deepEqual(m.buttons.map((b) => b.getAttribute("aria-pressed")), ["12", "13", "14"].map((x) => String(x === n)));
  }
});

test("v1.3.0 text size: a saved 14 applies on mount", async () => {
  const m = await mountSize("14");
  assert.equal(m.size(), "14");
});

test("v1.3.0 text size: an invalid saved value falls back to 13", async () => {
  const m = await mountSize("banana");
  assert.equal(m.size(), "13");
});

test("v1.3.0 text size: null storage still mounts and clicks apply", async () => {
  const m = await mountSize(null, false);
  assert.equal(m.size(), "13");
  m.click("12");
  assert.equal(m.size(), "12");
});

test("v1.3.0 Stop button: shows while the agent works with an empty box, hides otherwise, and sends /stop", async () => {
  const doc = new FakeDocument();
  const chatForm = doc.createElement("form");
  chatForm.id = "chat-form";
  doc.body.append(chatForm);
  const chatInput = doc.createElement("textarea");
  chatInput.id = "chat-input";
  const chatSend = doc.createElement("button");
  chatSend.id = "chat-send";
  chatForm.append(chatInput, chatSend);

  const commands: Array<Record<string, unknown>> = [];
  const stored = new Map<string, string>();
  const define = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  define("document", doc);
  define("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  });
  define("setInterval", (() => ({ unref() {} })) as unknown as typeof setInterval);
  define("fetch", async (input: string | URL, init?: { body?: unknown }) => {
    const url = String(input);
    if (url.includes("/mission/api/assist/command")) {
      commands.push(JSON.parse(String(init?.body)));
      return { ok: true, status: 200, json: async () => ({ msg_id: `m${commands.length}`, say: "Stopped." }) };
    }
    return { ok: true, status: 200, json: async () => ({ messages: [], working: false, mission: null, session_id: "s1", skills: [] }) };
  });
  const state = { status: "connected", nodeOrigin: "http://127.0.0.1:4480", nodeId: "n1", sessionToken: "tok-1", expiresAt: "", attachedTabs: [] };
  define("chrome", {
    runtime: {
      getManifest: () => ({ version: "1.3.0" }),
      sendMessage: async () => ({ ok: true, state }),
      onMessage: { addListener() {} },
    },
    tabs: { query: async () => [], onActivated: { addListener() {} } },
    permissions: { contains: async () => true, request: async () => true },
  });

  const spec = "./sidepanel.ts?v130-stop";
  const mod = (await import(spec)) as { applyPoll: (v: { messages: unknown[]; working: boolean; session_id?: string }) => void };
  await flush();

  const stop = (doc.querySelector("#assist-stop-btn") ?? doc.querySelector(".assist-stop-btn"))!;
  assert.ok(stop, "the Stop button exists");
  assert.equal(stop.textContent, "Stop");
  assert.equal(chatForm.children[chatForm.children.indexOf(chatSend) + 1], stop, "Stop sits right after Send");
  assert.equal(stop.hidden, true, "idle: Stop hidden");
  assert.equal(chatSend.hidden, false, "idle: Send visible");

  mod.applyPoll({ messages: [], working: true, session_id: "s1" });
  assert.equal(stop.hidden, false, "working, empty box: Stop visible");
  assert.equal(chatSend.hidden, true, "working, empty box: Send hidden");

  chatInput.value = "go left";
  chatInput.dispatch("input");
  assert.equal(chatSend.hidden, false, "working, typing: Send visible");
  assert.equal(stop.hidden, true, "working, typing: Stop hidden");

  chatInput.value = "";
  chatInput.dispatch("input");
  assert.equal(stop.hidden, false, "working, box cleared: Stop visible again");

  mod.applyPoll({ messages: [], working: false, session_id: "s1" });
  assert.equal(chatSend.hidden, false, "idle again: Send visible");
  assert.equal(stop.hidden, true, "idle again: Stop hidden");

  // Typing /stop is the reference request; clicking Stop must send the same one.
  chatInput.value = "/stop";
  chatForm.requestSubmit();
  await flush();
  assert.equal(commands.length, 1, "typed /stop sends one command");
  mod.applyPoll({ messages: [], working: true, session_id: "s1" });
  stop.click();
  await flush();
  assert.equal(commands.length, 2, "clicking Stop sends one command");
  assert.equal(commands[1]!.command, "stop");
  assert.deepEqual(commands[1], commands[0]);
});

// ---- V13S: Talk in the add-on side panel ----

const v13sDefine = (name: string, value: unknown) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });

interface TalkFakeCtrl {
  opts: any;
  calls: string[];
  talking: boolean;
  toggle(): void;
  stop(): void;
  mute(): void;
  close(): void;
  speakReply(text: string): void;
  onReply(text: string): void;
  onAgentBusy(b: boolean): void;
  loadStatus(): Promise<{ available: boolean; reason: string }>;
}

const microFlush = async (): Promise<void> => {
  for (let i = 0; i < 8; i++) await new Promise<void>((r) => setImmediate(r));
};

async function setupPanelTalk(o: { bundle?: "ok" | "404" | "reject"; status?: unknown; permission?: string } = {}) {
  const spec = "./sidepanel_talk.ts";
  const mod = (await import(spec)) as { createPanelTalk: (deps: any) => any };
  const doc = new FakeDocument();
  (doc as any).visibilityState = "visible";
  const winListeners: Record<string, Array<() => void>> = {};
  const fetched: string[] = [];
  const tabs: Array<{ url: string; active?: boolean }> = [];
  const perm = { state: o.permission ?? "granted" };
  const bundle = o.bundle ?? "ok";
  const win = {
    fetch: async (input: string | URL) => {
      const url = String(input);
      fetched.push(url);
      if (url === "chrome-extension://abc/voice/bundle.min.js") {
        if (bundle === "reject") throw new Error("no file");
        return { ok: bundle === "ok", status: bundle === "ok" ? 200 : 404, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => (o.status ?? { available: true }) };
    },
    navigator: { permissions: { query: async () => ({ state: perm.state }) }, userAgent: "Chrome" },
    speechSynthesis: {},
    SpeechSynthesisUtterance: function () {},
    addEventListener: (t: string, fn: () => void) => void (winListeners[t] ??= []).push(fn),
    open: () => null,
  };
  const extension = {
    runtime: { getURL: (p: string) => `chrome-extension://abc/${p}` },
    tabs: { create: async (opts: { url: string; active?: boolean }) => void tabs.push(opts) },
  };
  const ctrls: TalkFakeCtrl[] = [];
  const createTalk = (opts: any): TalkFakeCtrl => {
    const calls: string[] = [];
    const c: TalkFakeCtrl = {
      opts,
      calls,
      talking: false,
      toggle: () => void calls.push("toggle"),
      stop: () => void calls.push("stop"),
      mute: () => void calls.push("mute"),
      close: () => void calls.push("close"),
      speakReply: (t) => void calls.push(`speakReply:${t}`),
      onReply: (t) => void calls.push(`onReply:${t}`),
      onAgentBusy: (b) => void calls.push(`busy:${b}`),
      loadStatus: async () => {
        const res = await opts.fetchStatus();
        const data = res && typeof res.json === "function" ? (res.ok ? await res.json() : null) : res;
        return data?.available ? { available: true, reason: "" } : { available: false, reason: String(data?.reason ?? "Voice is not available") };
      },
    };
    ctrls.push(c);
    return c;
  };
  const submitted: string[] = [];
  const talk = mod.createPanelTalk({ doc, win, extension, createTalk, submit: (t: string) => void submitted.push(t) });
  const el = (id: string) => doc.getElementById(id);
  return { doc, win, winListeners, fetched, tabs, perm, extension, ctrls, submitted, talk, el };
}

const TALK_ORIGIN = "https://node.example:4480";

test("v13s talk: no node origin hides the button and makes no request", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync("");
  assert.equal(h.el("talk-btn").hidden, true);
  assert.equal(h.el("talk-btn").title, "Connect to a node first.");
  assert.deepEqual(h.fetched, []);
});

for (const bundle of ["reject", "404"] as const) {
  test(`v13s talk: a build without voice files (${bundle}) hides the button and asks no status`, async () => {
    const h = await setupPanelTalk({ bundle });
    await h.talk.sync(TALK_ORIGIN);
    await microFlush();
    assert.equal(h.fetched[0], "chrome-extension://abc/voice/bundle.min.js");
    assert.ok(!h.fetched.some((u) => u.includes("voice/status")));
    assert.equal(h.el("talk-btn").hidden, true);
    assert.equal(h.el("talk-btn").title, "This add-on build has no voice files.");
  });
}

test("v13s talk: an unavailable node hides the button with the node's reason", async () => {
  const h = await setupPanelTalk({ status: { available: false, reason: "voice pack not installed on ryzen" } });
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  assert.deepEqual(h.fetched, ["chrome-extension://abc/voice/bundle.min.js", `${TALK_ORIGIN}/mission/api/voice/status`]);
  assert.equal(h.el("talk-btn").hidden, true);
  assert.equal(h.el("talk-btn").title, "voice pack not installed on ryzen");
});

test("v13s talk: an available node shows the Talk button", async () => {
  const h = await setupPanelTalk();
  h.el("talk-btn").hidden = true;
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  assert.equal(h.el("talk-btn").hidden, false);
  assert.equal(h.el("talk-btn").title, "Talk");
});

test("v13s talk: createTalk gets wss voiceOpts, the window speech objects, no createVoice, and submit", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  assert.equal(h.ctrls.length, 1);
  const opts = h.ctrls[0]!.opts;
  assert.deepEqual(opts.voiceOpts, { doc: h.doc, win: h.win, wsUrl: "wss://node.example:4480/mission/api/voice", assetsBase: "chrome-extension://abc/voice" });
  assert.equal(opts.synth, h.win.speechSynthesis);
  assert.equal(opts.Utterance, h.win.SpeechSynthesisUtterance);
  assert.ok(!("createVoice" in opts));
  opts.submit("open the inbox");
  assert.deepEqual(h.submitted, ["open the inbox"]);
});

test("v13s talk: an http origin uses a ws:// voice socket", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync("http://127.0.0.1:4480");
  await microFlush();
  assert.equal(h.ctrls[0]!.opts.voiceOpts.wsUrl, "ws://127.0.0.1:4480/mission/api/voice");
});

test("v13s talk: same origin keeps the controller, another origin replaces it, no origin closes it", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  assert.equal(h.ctrls.length, 1);
  await h.talk.sync("https://other.example:4480");
  await microFlush();
  assert.equal(h.ctrls.length, 2);
  assert.ok(h.ctrls[0]!.calls.includes("close"));
  assert.ok(!h.ctrls[1]!.calls.includes("close"));
  await h.talk.sync("");
  await microFlush();
  assert.ok(h.ctrls[1]!.calls.includes("close"));
});

test("v13s talk: clicking Talk toggles and clicking Mute mutes", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  h.el("talk-btn").click();
  await microFlush();
  assert.equal(h.ctrls[0]!.calls.filter((c) => c === "toggle").length, 1);
  h.el("talk-mute").click();
  assert.equal(h.ctrls[0]!.calls.filter((c) => c === "mute").length, 1);
});

test("v13s talk: onUi draws listening, error and off", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  const onUi = h.ctrls[0]!.opts.onUi;
  onUi({ state: "listening", text: "Listening", error: false, talking: true, muted: false });
  assert.equal(h.el("talk-state").hidden, false);
  assert.equal(h.el("talk-state").textContent, "Listening");
  assert.equal(h.el("chat-hint").hidden, true);
  assert.equal(h.el("talk-mute").hidden, false);
  assert.equal(h.el("talk-btn").getAttribute("aria-pressed"), "true");
  assert.equal(h.el("talk-btn").title, "Stop talking");

  const msg = "Voice did not start on this machine. Try again.";
  onUi({ state: "error", text: msg, error: true, talking: false, muted: false });
  assert.equal(h.el("talk-note").hidden, false);
  assert.equal(h.el("talk-note").dataset.tone, "red");
  assert.equal(h.el("talk-note").textContent, msg);
  assert.equal(h.el("talk-state").hidden, true);
  assert.equal(h.el("chat-hint").hidden, false);

  onUi({ state: "off", text: "", error: false, talking: false, muted: false });
  assert.equal(h.el("talk-state").hidden, true);
  assert.equal(h.el("chat-hint").hidden, false);
  assert.equal(h.el("talk-note").hidden, true);
  assert.equal(h.el("talk-mute").hidden, true);
  assert.equal(h.el("talk-btn").getAttribute("aria-pressed"), "false");
});

test("v13s talk: stop(), a hidden document and pagehide all stop the controller", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  const c = h.ctrls[0]!;
  const stops = () => c.calls.filter((x) => x === "stop").length;
  h.talk.stop();
  assert.equal(stops(), 1);
  h.doc.body.dispatch("visibilitychange");
  assert.equal(stops(), 1, "a visible document does not stop Talk");
  (h.doc as any).visibilityState = "hidden";
  h.doc.body.dispatch("visibilitychange");
  assert.equal(stops(), 2);
  for (const fn of h.winListeners.pagehide ?? []) fn();
  assert.equal(stops(), 3);
});

test("v13s talk: setBusy reports only changes", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  const c = h.ctrls[0]!;
  c.calls.length = 0;
  h.talk.setBusy(true);
  h.talk.setBusy(true);
  h.talk.setBusy(false);
  h.talk.setBusy(false);
  h.talk.setBusy(true);
  assert.deepEqual(c.calls.filter((x) => x.startsWith("busy:")), ["busy:true", "busy:false", "busy:true"]);
});

test("v13s talk: reply speaks spoken replies, passes text on, and does nothing to speech when not talking", async () => {
  const h = await setupPanelTalk();
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  const c = h.ctrls[0]!;
  c.talking = true;
  const run = (text: string, spoken: boolean) => {
    c.calls.length = 0;
    h.talk.reply(text, spoken);
    return c.calls.filter((x) => /^(onReply|speakReply):/.test(x)).sort();
  };
  assert.deepEqual(run("done", true), ["onReply:done", "speakReply:done"]);
  assert.deepEqual(run("done", false), ["onReply:done", "speakReply:"]);
  assert.deepEqual(run("", true), ["speakReply:"]);
  c.talking = false;
  assert.ok(!run("done", true).some((x) => x.startsWith("speakReply:")));
});

test("v13s talk: beforeStart with a granted microphone resolves true without opening a tab", async () => {
  const h = await setupPanelTalk({ permission: "granted" });
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  assert.equal(await h.ctrls[0]!.opts.beforeStart(), true);
  assert.deepEqual(h.tabs, []);
});

async function startWaiting(t: any) {
  const h = await setupPanelTalk({ permission: "prompt" });
  await h.talk.sync(TALK_ORIGIN);
  await microFlush();
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  let result: boolean | undefined;
  void (h.ctrls[0]!.opts.beforeStart() as Promise<boolean>).then((v) => {
    result = v;
  });
  await microFlush();
  const advance = async (ms: number) => {
    for (let done = 0; done < ms; done += 500) {
      t.mock.timers.tick(500);
      await microFlush();
    }
  };
  return { h, advance, result: () => result };
}

test("v13s talk: beforeStart opens the permission tab, shows the amber note and resolves true once granted", async (t) => {
  const { h, advance, result } = await startWaiting(t);
  const { MIC_WAITING } = (await import("./mic_permission.ts" as string)) as { MIC_WAITING: string };
  assert.deepEqual(h.tabs.map((x) => x.url), ["chrome-extension://abc/mic-permission.html"]);
  assert.equal(h.el("talk-note").hidden, false);
  assert.equal(h.el("talk-note").dataset.tone, "amber");
  assert.equal(h.el("talk-note").textContent, MIC_WAITING);
  assert.equal(h.el("talk-btn").getAttribute("aria-pressed"), "true");
  await advance(2000);
  assert.equal(result(), undefined);
  h.perm.state = "granted";
  await advance(1500);
  assert.equal(result(), true);
  assert.equal(h.el("talk-note").hidden, true);
});

test("v13s talk: beforeStart resolves false with the red note after 60 s without permission", async (t) => {
  const { h, advance, result } = await startWaiting(t);
  const { MIC_DENIED } = (await import("./mic_permission.ts" as string)) as { MIC_DENIED: string };
  await advance(62_000);
  assert.equal(result(), false);
  assert.equal(h.el("talk-note").hidden, false);
  assert.equal(h.el("talk-note").dataset.tone, "red");
  assert.equal(h.el("talk-note").textContent, MIC_DENIED);
  assert.equal(h.el("talk-btn").getAttribute("aria-pressed"), "false");
});

test("v13s talk: stop() during the microphone wait resolves false without a red note", async (t) => {
  const { h, advance, result } = await startWaiting(t);
  h.talk.stop();
  await advance(1000);
  assert.equal(result(), false);
  assert.notEqual(h.el("talk-note").dataset.tone, "red");
});

test("v13s talk: clicking Talk during the microphone wait ends the wait and does not toggle", async (t) => {
  const { h, advance, result } = await startWaiting(t);
  h.el("talk-btn").click();
  await advance(1000);
  assert.equal(result(), false);
  assert.ok(!h.ctrls[0]!.calls.includes("toggle"));
});

// sidepanel.ts wiring, each test on its own fresh instance of the module
async function mountSidepanel(tag: string) {
  const doc = new FakeDocument();
  const stored = new Map<string, string>();
  const posts: Array<{ url: string; body: any }> = [];
  let onStateUpdate: (msg: Record<string, unknown>) => void = () => {};
  const json = (v: unknown) => ({ ok: true, status: 200, json: async () => v });
  v13sDefine("document", doc);
  v13sDefine("window", globalThis);
  v13sDefine("addEventListener", () => {});
  v13sDefine("speechSynthesis", undefined);
  v13sDefine("navigator", {
    userAgent: "Chrome",
    permissions: { query: async () => ({ state: "granted" }) },
    mediaDevices: { getUserMedia: () => new Promise(() => {}) },
  });
  v13sDefine("localStorage", {
    getItem: (k: string) => stored.get(k) ?? null,
    setItem: (k: string, v: string) => void stored.set(k, v),
    removeItem: (k: string) => void stored.delete(k),
  });
  v13sDefine("setInterval", (() => ({ unref() {} })) as unknown as typeof setInterval);
  v13sDefine("fetch", async (input: string | URL, init?: { method?: string; body?: unknown }) => {
    const url = String(input);
    if (init?.method === "POST" && url === "http://127.0.0.1:4480/mission/api/assist") {
      posts.push({ url, body: JSON.parse(String(init.body)) });
      return json({ msg_id: "r1", say: "fake reply from the node" });
    }
    if (url.includes("/mission/api/voice/status")) return json({ available: true });
    if (url.includes("/session/new") || url.includes("/assist/new")) return json({ session_id: "s2" });
    return json({ messages: [], working: false, mission: null, session_id: "s1", skills: [] });
  });
  const state = (status: string) => ({
    type: "state_update",
    status,
    nodeId: status === "connected" ? "n1" : "",
    nodeOrigin: status === "connected" ? "http://127.0.0.1:4480" : "",
    sessionToken: status === "connected" ? "tok-1" : "",
    expiresAt: "",
    attachedTabs: [],
  });
  v13sDefine("chrome", {
    runtime: {
      getManifest: () => ({ version: "1.3.0" }),
      getURL: (p: string) => `chrome-extension://abc/${p}`,
      sendMessage: async () => ({ ok: true, state: state("disconnected") }),
      onMessage: {
        addListener: (fn: (msg: Record<string, unknown>) => void) => {
          onStateUpdate = fn;
        },
      },
    },
    tabs: { query: async () => [], create: async () => ({}), onActivated: { addListener() {} } },
    permissions: { contains: async () => true, request: async () => true },
  });
  const el = (id: string) => doc.getElementById(id);
  el("talk-btn").hidden = true;
  el("talk-state").hidden = true;
  await import(`./sidepanel.ts?${tag}`);
  await flush();
  const send = async (status: string) => {
    onStateUpdate(state(status));
    await flush();
  };
  return { el, posts, send };
}

test("v13s pin: a typed chat message is POSTed once to the node and its reply shows in the chat", async () => {
  const h = await mountSidepanel("talk0");
  await h.send("connected");
  h.el("chat-input").value = "hello there";
  h.el("chat-form").dispatch("submit");
  await flush();
  await flush();
  assert.equal(h.posts.length, 1);
  assert.equal(h.posts[0]!.body.text, "hello there");
  assert.equal(h.posts[0]!.body.screen, "browser");
  assert.equal(h.el("chat-input").value, "");
  assert.ok(h.el("chat-log").textContent.includes("fake reply from the node"), h.el("chat-log").textContent);
});

test("v13s wiring: Talk shows when connected, starts the shared voice, and stops on Learn, New chat and disconnect", async () => {
  const h = await mountSidepanel("talk1");
  await h.send("connected");
  assert.equal(h.el("talk-btn").hidden, false, "Talk button shows when connected");
  const start = async () => {
    h.el("talk-btn").click();
    await flush();
    assert.equal(h.el("talk-state").hidden, false);
    assert.equal(h.el("talk-state").textContent, "Starting voice...");
  };
  const assertStopped = (why: string) => {
    assert.equal(h.el("talk-btn").getAttribute("aria-pressed"), "false", why);
    assert.equal(h.el("talk-state").hidden, true, why);
  };
  await start();
  h.el("nav-learn-btn").click();
  await flush();
  assertStopped("Learn view stops Talk");
  h.el("nav-chat-btn").click();
  await start();
  h.el("new-chat-btn").click();
  await flush();
  assertStopped("New chat stops Talk");
  await start();
  await h.send("disconnected");
  assert.equal(h.el("talk-btn").hidden, true, "disconnect hides Talk");
});

test("v13s static: the composer strip holds steps, hint, state, mute, Talk and Send in order, with the note below", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const strip = html.match(/<div class="assist-form-actions">([\s\S]*?)<\/div>/);
  assert.ok(strip, "the .assist-form-actions strip exists");
  const ids = ["verbose-btn", "chat-hint", "talk-state", "talk-mute", "talk-btn", "chat-send"];
  const at = ids.map((id) => strip[1]!.indexOf(`id="${id}"`));
  ids.forEach((id, i) => assert.ok(at[i]! >= 0, `#${id} is in the strip`));
  assert.deepEqual(at, [...at].sort((a, b) => a - b));
  const form = html.match(/<form id="chat-form"[\s\S]*?<\/form>/);
  assert.ok(form);
  const stripEnd = form[0].indexOf(strip[0]) + strip[0].length;
  assert.ok(form[0].indexOf('id="talk-note"') > stripEnd, "#talk-note is after the strip and inside the form");
});

test("v13s static: the header has no Talk controls", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const header = html.match(/<header\b[\s\S]*?<\/header>/);
  assert.ok(header);
  assert.ok(!header[0].includes("talk-"));
});

test("v13s static: the side panel uses the shared createTalk and never voice.mjs directly", () => {
  const srcDir = import.meta.dirname;
  const files = fs.readdirSync(srcDir).filter((f) => /^sidepanel.*\.ts$/.test(f) && !f.endsWith(".test.ts"));
  assert.ok(files.length > 0);
  for (const f of files) {
    const txt = fs.readFileSync(resolve(srcDir, f), "utf8");
    assert.ok(!txt.includes("createVoice"), `${f} must not mention createVoice`);
    assert.doesNotMatch(txt, /(from|import\()\s*["'][^"']*voice\.mjs["']/, `${f} must not import voice.mjs`);
  }
  const main = fs.readFileSync(resolve(srcDir, "sidepanel.ts"), "utf8");
  assert.match(main, /import\s*\{[^}]*\bcreateTalk\b[^}]*\}\s*from\s*["']\.\.\/\.\.\/mission\/static\/talk-control\.mjs["']/);
});

// The Ryzen run packs HEAD without docs/, so this one can only check where docs/ is present.
test("v13s static: docs/voice.md documents Talk in the add-on side panel", { skip: !fs.existsSync(resolve(repoRoot, "docs")) && "docs/ is not in this checkout" }, () => {
  assert.match(fs.readFileSync(resolve(repoRoot, "docs/voice.md"), "utf8"), /^## Talk in the add-on side panel$/m);
});

test("v13s static: THIRD_PARTY_NOTICES.md credits Jon Komet", () => {
  assert.ok(readFileSync(resolve(repoRoot, "THIRD_PARTY_NOTICES.md"), "utf8").includes("Jon Komet"));
});
