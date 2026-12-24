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
    walk(resolve(repoRoot, "auxiliary"));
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

test("v1.3.1: #verbose-btn shares button look/tokens with #chat-send/.sp-btn and has >= 4.5:1 contrast in on and off states", () => {
  const html = readFileSync(resolve(staticDir, "sidepanel.html"), "utf8");
  const formMatch = html.match(/<form\b[^>]*id="chat-form"[^>]*>([\s\S]*?)<\/form>/);
  assert.ok(formMatch, "#chat-form exists in sidepanel.html");
  const actionsMatch = formMatch[1]!.match(/<div\b[^>]*class="[^"]*\bassist-form-actions\b[^"]*"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(actionsMatch, ".assist-form-actions exists inside #chat-form");
  const verboseTag = actionsMatch[1]!.match(/<button\b[^>]*id="verbose-btn"[^>]*>/);
  assert.ok(verboseTag, "#verbose-btn is inside .assist-form-actions inside #chat-form");
  const classMatch = verboseTag[0].match(/\bclass="([^"]*)"/);
  assert.ok(classMatch, "#verbose-btn has class attribute");
  const classes = classMatch[1]!.split(/\s+/).filter(Boolean);
  assert.ok(classes.includes("sp-btn"), "#verbose-btn has sp-btn class");
  assert.ok(classes.includes("sp-btn-sm"), "#verbose-btn has sp-btn-sm class");

  type CssDecl = { prop: string; val: string; rawVal: string; important: boolean };
  type CssRule = { selector: string; decls: CssDecl[]; order: number };
  type RgbaColor = { r: number; g: number; b: number; a: number };

  const stripCssComments = (css: string): string => {
    let out = "";
    let quote = "";
    for (let i = 0; i < css.length; i++) {
      const ch = css[i]!;
      if (quote) {
        out += ch;
        if (ch === "\\" && i + 1 < css.length) out += css[++i]!;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        out += ch;
        continue;
      }
      if (ch === "/" && css[i + 1] === "*") {
        i += 2;
        while (i < css.length && !(css[i] === "*" && css[i + 1] === "/")) i++;
        i++;
        continue;
      }
      out += ch;
    }
    return out;
  };

  const findClosing = (s: string, start: number, openCh: string, closeCh: string): number => {
    let depth = 1;
    let quote = "";
    for (let i = start; i < s.length; i++) {
      const ch = s[i]!;
      if (quote) {
        if (ch === "\\" && i + 1 < s.length) i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === openCh) depth++;
      else if (ch === closeCh) {
        depth--;
        if (depth === 0) return i;
      }
    }
    return s.length;
  };

  const splitTopLevel = (s: string, sep: string): string[] => {
    const out: string[] = [];
    let start = 0;
    let pDepth = 0;
    let bDepth = 0;
    let quote = "";
    for (let i = 0; i < s.length; i++) {
      const ch = s[i]!;
      if (quote) {
        if (ch === "\\" && i + 1 < s.length) i++;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        continue;
      }
      if (ch === "(") pDepth++;
      else if (ch === ")" && pDepth > 0) pDepth--;
      else if (ch === "[") bDepth++;
      else if (ch === "]" && bDepth > 0) bDepth--;
      else if (ch === sep && pDepth === 0 && bDepth === 0) {
        out.push(s.slice(start, i));
        start = i + 1;
      }
    }
    out.push(s.slice(start));
    return out;
  };

  const parseStylesheets = (sheets: string[]): { rootVars: Record<string, string>; rules: CssRule[] } => {
    const rootVars: Record<string, string> = {};
    const rules: CssRule[] = [];
    let order = 0;
    for (const raw of sheets) {
      const css = stripCssComments(raw);
      let i = 0;
      while (i < css.length) {
        while (i < css.length && /\s/.test(css[i]!)) i++;
        if (i >= css.length) break;
        if (css[i] === "@") {
          let quote = "";
          while (i < css.length) {
            const ch = css[i]!;
            if (quote) {
              if (ch === "\\" && i + 1 < css.length) i++;
              else if (ch === quote) quote = "";
              i++;
              continue;
            }
            if (ch === '"' || ch === "'") {
              quote = ch;
              i++;
              continue;
            }
            if (ch === ";") {
              i++;
              break;
            }
            if (ch === "{") {
              i = findClosing(css, i + 1, "{", "}") + 1;
              break;
            }
            i++;
          }
          continue;
        }
        const brace = css.indexOf("{", i);
        if (brace < 0) break;
        const selectorText = css.slice(i, brace).trim();
        const close = findClosing(css, brace + 1, "{", "}");
        const body = css.slice(brace + 1, close);
        i = close + 1;
        const decls: CssDecl[] = [];
        for (const item of splitTopLevel(body, ";")) {
          const colon = item.indexOf(":");
          if (colon < 0) continue;
          const prop = item.slice(0, colon).trim().toLowerCase();
          let val = item.slice(colon + 1).trim();
          let important = false;
          if (/!\s*important\s*$/i.test(val)) {
            important = true;
            val = val.replace(/!\s*important\s*$/i, "").trim();
          }
          if (prop) decls.push({ prop, val, rawVal: val, important });
        }
        const selectors = splitTopLevel(selectorText, ",").map((s) => s.trim()).filter(Boolean);
        for (const sel of selectors) {
          if (sel === ":root") {
            for (const d of decls) {
              if (d.prop.startsWith("--")) rootVars[d.prop] = d.val;
            }
          } else {
            rules.push({ selector: sel, decls, order: order++ });
          }
        }
      }
    }
    return { rootVars, rules };
  };

  const resolveVars = (val: string, vars: Record<string, string>, depth = 0): string => {
    if (depth > 16 || !val.includes("var(")) return val;
    let out = "";
    let i = 0;
    while (i < val.length) {
      const idx = val.indexOf("var(", i);
      if (idx < 0) {
        out += val.slice(i);
        break;
      }
      out += val.slice(i, idx);
      const end = findClosing(val, idx + 4, "(", ")");
      const inner = val.slice(idx + 4, end);
      const parts = splitTopLevel(inner, ",");
      const name = parts[0]!.trim();
      const fallback = parts.length > 1 ? parts.slice(1).join(",").trim() : "";
      const replacement = vars[name] !== undefined && vars[name] !== "" ? vars[name]! : fallback;
      out += resolveVars(replacement, vars, depth + 1);
      i = end + 1;
    }
    return out;
  };

  const hasAttr = (el: FakeElement, name: string): boolean => {
    if (name === "disabled") return Boolean(el.disabled) || el.getAttribute("disabled") !== null;
    if (name === "hidden") return Boolean(el.hidden) || el.getAttribute("hidden") !== null;
    return el.getAttribute(name) !== null;
  };

  const matchCompound = (el: FakeElement, part: string): [number, number, number] | null => {
    let rest = part.trim();
    if (!rest) return null;
    let a = 0;
    let b = 0;
    let c = 0;
    if (rest.startsWith("*")) {
      rest = rest.slice(1);
    } else {
      const tm = /^[a-zA-Z][a-zA-Z0-9_-]*/.exec(rest);
      if (tm) {
        if (el.tagName.toLowerCase() !== tm[0]!.toLowerCase()) return null;
        c += 1;
        rest = rest.slice(tm[0]!.length);
      }
    }
    while (rest.length > 0) {
      if (rest.startsWith("#")) {
        const m = /^#([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || el.id !== m[1]) return null;
        a += 1;
        rest = rest.slice(m[0]!.length);
      } else if (rest.startsWith(".")) {
        const m = /^\.([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m || !el.classList.contains(m[1]!)) return null;
        b += 1;
        rest = rest.slice(m[0]!.length);
      } else if (rest.startsWith("[")) {
        const close = findClosing(rest, 1, "[", "]");
        const inner = rest.slice(1, close).trim();
        rest = rest.slice(close + 1);
        const eq = inner.indexOf("=");
        if (eq < 0) {
          if (!hasAttr(el, inner)) return null;
        } else {
          const attr = inner.slice(0, eq).trim();
          let expected = inner.slice(eq + 1).trim();
          if ((expected.startsWith('"') && expected.endsWith('"')) || (expected.startsWith("'") && expected.endsWith("'"))) {
            expected = expected.slice(1, -1);
          }
          if (el.getAttribute(attr) !== expected) return null;
        }
        b += 1;
      } else if (rest.startsWith("::")) {
        return null;
      } else if (rest.startsWith(":")) {
        const m = /^:([a-zA-Z0-9_-]+)/.exec(rest);
        if (!m) return null;
        const pseudo = m[1]!.toLowerCase();
        rest = rest.slice(m[0]!.length);
        if (rest.startsWith("(")) {
          const close = findClosing(rest, 1, "(", ")");
          const arg = rest.slice(1, close).trim();
          rest = rest.slice(close + 1);
          if (pseudo === "not") {
            const subMatches = splitTopLevel(arg, ",").map((s) => matchCompound(el, s)).filter(Boolean);
            if (subMatches.length > 0) return null;
            const first = splitTopLevel(arg, ",")[0]?.trim() ?? "";
            if (first.startsWith("#")) a += 1;
            else if (first.startsWith(".") || first.startsWith("[") || first.startsWith(":")) b += 1;
            else c += 1;
          } else if (pseudo === "is" || pseudo === "where") {
            const subMatches = splitTopLevel(arg, ",")
              .map((s) => matchCompound(el, s))
              .filter((x): x is [number, number, number] => x !== null);
            if (subMatches.length === 0) return null;
            if (pseudo === "is") {
              subMatches.sort((x, y) => y[0] - x[0] || y[1] - x[1] || y[2] - x[2]);
              a += subMatches[0]![0];
              b += subMatches[0]![1];
              c += subMatches[0]![2];
            }
          } else {
            return null;
          }
        } else if (pseudo === "disabled") {
          if (!hasAttr(el, "disabled")) return null;
          b += 1;
        } else if (pseudo === "root") {
          if (el.tagName.toLowerCase() !== "html") return null;
          b += 1;
        } else {
          return null;
        }
      } else {
        return null;
      }
    }
    return [a, b, c];
  };

  const tokenizeComplex = (selector: string): string[] => {
    const tokens: string[] = [];
    let buf = "";
    let pDepth = 0;
    let bDepth = 0;
    let quote = "";
    const flushBuf = () => {
      if (buf.trim()) tokens.push(buf.trim());
      buf = "";
    };
    for (let i = 0; i < selector.length; i++) {
      const ch = selector[i]!;
      if (quote) {
        buf += ch;
        if (ch === "\\" && i + 1 < selector.length) buf += selector[++i]!;
        else if (ch === quote) quote = "";
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        buf += ch;
        continue;
      }
      if (ch === "(") pDepth++;
      else if (ch === ")" && pDepth > 0) pDepth--;
      else if (ch === "[") bDepth++;
      else if (ch === "]" && bDepth > 0) bDepth--;
      if (pDepth === 0 && bDepth === 0) {
        if (ch === ">" || ch === "+" || ch === "~") {
          flushBuf();
          if (tokens[tokens.length - 1] === " ") tokens.pop();
          tokens.push(ch);
          continue;
        }
        if (/\s/.test(ch)) {
          flushBuf();
          const last = tokens[tokens.length - 1];
          if (last && last !== ">" && last !== "+" && last !== "~" && last !== " ") {
            tokens.push(" ");
          }
          continue;
        }
      }
      buf += ch;
    }
    flushBuf();
    if (tokens[tokens.length - 1] === " ") tokens.pop();
    return tokens;
  };

  const matchComplex = (el: FakeElement, selector: string): [number, number, number] | null => {
    const tokens = tokenizeComplex(selector);
    if (tokens.length === 0) return null;
    const headSpec = matchCompound(el, tokens[tokens.length - 1]!);
    if (!headSpec) return null;
    let [a, b, c] = headSpec;
    let cur: FakeElement | null = el;
    let idx = tokens.length - 2;
    while (idx >= 0) {
      let comb = tokens[idx]!;
      if (comb === " " && idx > 0 && (tokens[idx - 1] === ">" || tokens[idx - 1] === "+" || tokens[idx - 1] === "~")) {
        comb = tokens[--idx]!;
      }
      idx--;
      if (idx < 0) return null;
      const targetPart = tokens[idx]!;
      idx--;
      if (comb === ">") {
        cur = cur.parentNode;
        if (!cur) return null;
        const sp = matchCompound(cur, targetPart);
        if (!sp) return null;
        a += sp[0];
        b += sp[1];
        c += sp[2];
      } else if (comb === " ") {
        let p = cur.parentNode;
        let matched: [number, number, number] | null = null;
        while (p) {
          const sp = matchCompound(p, targetPart);
          if (sp) {
            matched = sp;
            cur = p;
            break;
          }
          p = p.parentNode;
        }
        if (!matched) return null;
        a += matched[0];
        b += matched[1];
        c += matched[2];
      } else if (comb === "+" || comb === "~") {
        const siblings = cur.parentNode?.children ?? [];
        const pos = siblings.indexOf(cur);
        if (pos <= 0) return null;
        if (comb === "+") {
          const prev = siblings[pos - 1]!;
          const sp = matchCompound(prev, targetPart);
          if (!sp) return null;
          cur = prev;
          a += sp[0];
          b += sp[1];
          c += sp[2];
        } else {
          let matched: [number, number, number] | null = null;
          for (let s = pos - 1; s >= 0; s--) {
            const sp = matchCompound(siblings[s]!, targetPart);
            if (sp) {
              matched = sp;
              cur = siblings[s]!;
              break;
            }
          }
          if (!matched) return null;
          a += matched[0];
          b += matched[1];
          c += matched[2];
        }
      } else {
        return null;
      }
    }
    return [a, b, c];
  };

  const extractBorderColor = (val: string): string => {
    if (val === "0" || val === "none") return "transparent";
    const parts = splitTopLevel(val, " ").map((s) => s.trim()).filter(Boolean);
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]!;
      if (/^(#|rgb|rgba|hsl|hsla|transparent|currentcolor)/i.test(p)) return p;
    }
    return val;
  };

  const computeStyle = (el: FakeElement, rules: CssRule[], vars: Record<string, string>) => {
    const matched: Array<{ spec: [number, number, number]; order: number; decls: CssDecl[] }> = [];
    for (const rule of rules) {
      const spec = matchComplex(el, rule.selector);
      if (spec) matched.push({ spec, order: rule.order, decls: rule.decls });
    }
    matched.sort((x, y) => x.spec[0] - y.spec[0] || x.spec[1] - y.spec[1] || x.spec[2] - y.spec[2] || x.order - y.order);
    const style: Record<string, string> = {};
    const rawStyle: Record<string, string> = {};
    const imp: Record<string, boolean> = {};
    const apply = (k: string, v: string, rv: string, isImp: boolean) => {
      if (imp[k] && !isImp) return;
      style[k] = v;
      rawStyle[k] = rv;
      if (isImp) imp[k] = true;
    };
    for (const m of matched) {
      for (const d of m.decls) {
        const val = resolveVars(d.val, vars).replace(/\s+/g, " ").trim();
        const rawVal = d.rawVal.replace(/\s+/g, " ").trim();
        if (d.prop === "background") {
          apply("background", val, rawVal, d.important);
          if (val === "none" || val === "transparent") {
            apply("background-image", "none", "none", d.important);
            apply("background-color", "transparent", "transparent", d.important);
          } else if (/gradient\(/i.test(val)) {
            apply("background-image", val, rawVal, d.important);
            apply("background-color", "transparent", "transparent", d.important);
          } else {
            apply("background-image", "none", "none", d.important);
            apply("background-color", val, rawVal, d.important);
          }
        } else if (d.prop === "background-image") {
          apply("background-image", val, rawVal, d.important);
        } else if (d.prop === "background-color") {
          apply("background-color", val, rawVal, d.important);
        } else if (d.prop === "border") {
          apply("border", val, rawVal, d.important);
          apply("border-color", extractBorderColor(val), extractBorderColor(rawVal), d.important);
        } else if (d.prop === "border-color") {
          apply("border-color", val, rawVal, d.important);
        } else {
          apply(d.prop, val, rawVal, d.important);
        }
      }
    }
    return { style, rawStyle };
  };

  const parseColor = (raw: string): RgbaColor => {
    const s = raw.trim().toLowerCase();
    if (!s || s === "transparent" || s === "none") return { r: 0, g: 0, b: 0, a: 0 };
    if (s.startsWith("#")) {
      const hex = s.slice(1);
      if (hex.length === 3) {
        return {
          r: parseInt(hex[0]! + hex[0]!, 16),
          g: parseInt(hex[1]! + hex[1]!, 16),
          b: parseInt(hex[2]! + hex[2]!, 16),
          a: 1,
        };
      }
      if (hex.length === 6 || hex.length === 8) {
        return {
          r: parseInt(hex.slice(0, 2), 16),
          g: parseInt(hex.slice(2, 4), 16),
          b: parseInt(hex.slice(4, 6), 16),
          a: hex.length === 8 ? parseInt(hex.slice(6, 8), 16) / 255 : 1,
        };
      }
    }
    const rgbm = /^rgba?\((.+)\)$/.exec(s);
    if (rgbm) {
      const nums = rgbm[1]!.replace(/\//g, ",").split(/[\s,]+/).filter(Boolean).map(Number);
      return { r: nums[0]!, g: nums[1]!, b: nums[2]!, a: nums.length >= 4 && !Number.isNaN(nums[3]) ? nums[3]! : 1 };
    }
    throw new Error(`Unsupported CSS color: ${raw}`);
  };

  const compositeOver = (fg: RgbaColor, bg: RgbaColor): RgbaColor => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a,
    };
  };

  const extractGradientStops = (gradVal: string): RgbaColor[] => {
    const idx = gradVal.toLowerCase().indexOf("linear-gradient(");
    const close = findClosing(gradVal, idx + "linear-gradient(".length, "(", ")");
    const args = splitTopLevel(gradVal.slice(idx + "linear-gradient(".length, close), ",").map((s) => s.trim());
    const stops: RgbaColor[] = [];
    for (let i = 0; i < args.length; i++) {
      if (i === 0 && /^(to\s+|-?\d+(\.\d+)?(deg|rad|grad|turn))$/i.test(args[i]!)) continue;
      const colorPart = args[i]!.replace(/\s+\d+(\.\d+)?%\s*$/, "").trim();
      stops.push(parseColor(colorPart));
    }
    return stops;
  };

  const paintedBackgrounds = (el: FakeElement, rules: CssRule[], vars: Record<string, string>): RgbaColor[] => {
    const chain: FakeElement[] = [];
    for (let cur: FakeElement | null = el; cur; cur = cur.parentNode) chain.unshift(cur);
    let colors: RgbaColor[] = [parseColor(resolveVars("var(--bg-ink)", vars))];
    for (const node of chain) {
      if (node.tagName === "BODY") continue;
      const { style } = computeStyle(node, rules, vars);
      const bgVal = style["background-image"] && style["background-image"] !== "none"
        ? style["background-image"]
        : style["background-color"] || style.background || "";
      if (!bgVal || bgVal === "none" || bgVal === "transparent") continue;
      const layers = splitTopLevel(bgVal, ",").reverse();
      for (const layerRaw of layers) {
        const layer = layerRaw.trim();
        if (!layer || layer === "none" || layer === "transparent") continue;
        if (/^linear-gradient\(/i.test(layer)) {
          const stops = extractGradientStops(layer);
          const next: RgbaColor[] = [];
          for (const bg of colors) {
            for (const stop of stops) next.push(compositeOver(stop, bg));
          }
          colors = next;
        } else if (!/gradient\(|url\(/i.test(layer)) {
          const col = parseColor(layer);
          colors = colors.map((bg) => compositeOver(col, bg));
        }
      }
    }
    return colors;
  };

  const luminance = (c: RgbaColor): number => {
    const lin = (v: number): number => {
      const s = v / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * lin(c.r) + 0.7152 * lin(c.g) + 0.0722 * lin(c.b);
  };

  const contrastRatio = (fg: RgbaColor, bg: RgbaColor): number => {
    const f = fg.a < 1 ? compositeOver(fg, bg) : fg;
    const l1 = luminance(f);
    const l2 = luminance(bg);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const emberCss = readFileSync(resolve(staticDir, "ember.css"), "utf8");
  const sidepanelCss = readFileSync(resolve(staticDir, "sidepanel.css"), "utf8");
  const { rootVars, rules } = parseStylesheets([emberCss, sidepanelCss]);

  const doc = new FakeDocument();
  const el = (tag: string, id: string, cls: string): FakeElement => {
    const node = doc.createElement(tag);
    if (id) node.id = id;
    if (cls) node.className = cls;
    return node;
  };
  const spRoot = el("div", "", "sp-root");
  const chatView = el("main", "chat-view", "sp-view-chat");
  const assistPanel = el("section", "", "assist-panel card");
  const chatForm = el("form", "chat-form", "assist-form");
  const inputWrap = el("div", "", "assist-input-wrap");
  const actions = el("div", "", "assist-form-actions");
  const verboseBtn = el("button", "verbose-btn", "sp-btn sp-btn-sm");
  const chatSend = el("button", "chat-send", "assist-send");
  const spBtnRef = el("button", "", "sp-btn sp-btn-sm");
  doc.body.appendChild(spRoot);
  spRoot.appendChild(chatView);
  chatView.appendChild(assistPanel);
  assistPanel.appendChild(chatForm);
  chatForm.appendChild(inputWrap);
  inputWrap.appendChild(actions);
  actions.appendChild(verboseBtn);
  actions.appendChild(chatSend);
  doc.body.appendChild(spBtnRef);

  const themes = [
    { name: "ember dark", vars: rootVars },
    {
      name: "light theme",
      vars: {
        ...rootVars,
        "--bg-ink": "#fbf7f2",
        "--surface-2": "#efe3d5",
        "--inset": "#f6ede2",
        "--line-2": "rgba(28, 18, 13, 0.24)",
        "--text": "#1c120d",
        "--accent": "#f6bc62",
        "--accent-deep": "#e07a4f",
        "--accent-ink": "#261208",
      },
    },
  ];

  for (const theme of themes) {
    const sendComputed = computeStyle(chatSend, rules, theme.vars);
    const spBtnComputed = computeStyle(spBtnRef, rules, theme.vars);
    const expectedOnGrad = resolveVars("linear-gradient(135deg, var(--accent), var(--accent-deep))", theme.vars).replace(/\s+/g, " ").trim();
    const expectedAccentInk = resolveVars("var(--accent-ink)", theme.vars).replace(/\s+/g, " ").trim();
    const expectedSurface2 = resolveVars("var(--surface-2)", theme.vars).replace(/\s+/g, " ").trim();
    const expectedLine2 = resolveVars("var(--line-2)", theme.vars).replace(/\s+/g, " ").trim();
    const expectedText = resolveVars("var(--text)", theme.vars).replace(/\s+/g, " ").trim();

    verboseBtn.setAttribute("aria-pressed", "true");
    const onComputed = computeStyle(verboseBtn, rules, theme.vars);
    assert.equal(onComputed.style["border-radius"], "8px", `${theme.name} ON border-radius === 8px`);
    assert.equal(onComputed.style.height, "32px", `${theme.name} ON height === 32px`);
    assert.equal(onComputed.style["font-weight"], "700", `${theme.name} ON font-weight === 700`);
    assert.equal(onComputed.style["font-weight"], sendComputed.style["font-weight"], `${theme.name} ON font-weight matches #chat-send`);
    const onBg = onComputed.style["background-image"] && onComputed.style["background-image"] !== "none"
      ? onComputed.style["background-image"]
      : onComputed.style.background;
    const sendBg = sendComputed.style["background-image"] && sendComputed.style["background-image"] !== "none"
      ? sendComputed.style["background-image"]
      : sendComputed.style.background;
    assert.equal(onBg, sendBg, `${theme.name} ON background matches #chat-send`);
    assert.equal(onBg, expectedOnGrad, `${theme.name} ON background uses linear-gradient(135deg, var(--accent), var(--accent-deep))`);
    assert.equal(onComputed.style.color, sendComputed.style.color, `${theme.name} ON color matches #chat-send`);
    assert.equal(onComputed.style.color, expectedAccentInk, `${theme.name} ON color uses var(--accent-ink)`);

    const onFg = parseColor(onComputed.style.color!);
    for (const bg of paintedBackgrounds(verboseBtn, rules, theme.vars)) {
      const cr = contrastRatio(onFg, bg);
      assert.ok(cr >= 4.5, `${theme.name} ON contrast ${cr.toFixed(2)}:1 < 4.5:1`);
    }

    verboseBtn.setAttribute("aria-pressed", "false");
    const offComputed = computeStyle(verboseBtn, rules, theme.vars);
    assert.equal(offComputed.style["border-radius"], "8px", `${theme.name} OFF border-radius === 8px`);
    assert.equal(offComputed.style.height, "32px", `${theme.name} OFF height === 32px`);
    assert.equal(offComputed.style["font-weight"], "600", `${theme.name} OFF font-weight === 600`);
    assert.equal(offComputed.style["font-weight"], spBtnComputed.style["font-weight"], `${theme.name} OFF font-weight matches .sp-btn`);
    const offBg = offComputed.style["background-color"] && offComputed.style["background-color"] !== "transparent"
      ? offComputed.style["background-color"]
      : offComputed.style.background;
    assert.equal(offBg, spBtnComputed.style["background-color"], `${theme.name} OFF background matches .sp-btn`);
    assert.equal(offBg, expectedSurface2, `${theme.name} OFF background uses var(--surface-2)`);
    assert.equal(offComputed.style["border-color"], spBtnComputed.style["border-color"], `${theme.name} OFF border-color matches .sp-btn`);
    assert.equal(offComputed.style["border-color"], expectedLine2, `${theme.name} OFF border-color uses var(--line-2)`);
    assert.equal(offComputed.style.color, spBtnComputed.style.color, `${theme.name} OFF color matches .sp-btn`);
    assert.equal(offComputed.style.color, expectedText, `${theme.name} OFF color uses var(--text)`);

    const offFg = parseColor(offComputed.style.color!);
    for (const bg of paintedBackgrounds(verboseBtn, rules, theme.vars)) {
      const cr = contrastRatio(offFg, bg);
      assert.ok(cr >= 4.5, `${theme.name} OFF contrast ${cr.toFixed(2)}:1 < 4.5:1`);
    }
  }
});
