// The one test kit for the mission page tests (v1.2 card N41, research/v1.2/03-thermo-nuclear.md):
// fake fetch, host, storage, window, timers, waitFor and DOM. Tests import it instead of keeping copies.
import { FakeDocument } from "../src/kanban/fakedom.ts";

/* ---------------- waiting ---------------- */

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** One turn of the event loop. */
export const tick = () => sleep(0);

/** waitFor(fn), waitFor(fn, timeoutMs) or waitFor(fn, "what", timeoutMs). */
export async function waitFor(fn, a, b) {
  const what = typeof a === "string" ? `: ${a}` : "";
  const deadline = Date.now() + ((typeof a === "number" ? a : b) ?? 3000);
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out${what}`);
    await sleep(5);
  }
}

/* ---------------- fetch ---------------- */

export const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

/**
 * Routes are "METHOD url" -> (body, calls) => ({ status, body }). Anything else is a 404,
 * or with anyGet an empty 200 for a GET.
 */
export function makeFakeFetch(routes, { anyGet = false } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      if (anyGet && method === "GET") return jsonResponse(200, {});
      return jsonResponse(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
    }
    const res = await handler(body, calls);
    return jsonResponse(res.status, res.body);
  };
  return { fetch, calls };
}

/* ---------------- storage, window, timers ---------------- */

export function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
    dump: () => Object.fromEntries(map),
  };
}

/** A window that only has events (every one is also kept in `dispatched`), plus whatever `props` adds. */
export function makeFakeWindow(props = {}) {
  const listeners = new Map();
  const dispatched = [];
  return {
    dispatched,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      dispatched.push(ev);
      for (const fn of [...(listeners.get(typeof ev === "string" ? ev : ev?.type) ?? [])]) fn(ev);
      return true;
    },
    ...props,
  };
}

/** A clock that only moves on advanceBy(ms); it runs every timeout that falls due on the way. */
export function makeFakeTimers() {
  let nextId = 1;
  let nowMs = 0;
  const tasks = new Map();
  return {
    now: () => nowMs,
    setTimeout: (fn, ms = 0) => {
      const id = nextId++;
      tasks.set(id, { id, fn, at: nowMs + Math.max(0, Number(ms) || 0) });
      return { id, unref() {} };
    },
    clearTimeout: (handle) => {
      tasks.delete(typeof handle === "object" && handle !== null ? handle.id : handle);
    },
    advanceBy: async (ms) => {
      const target = nowMs + ms;
      for (;;) {
        let next = null;
        for (const t of tasks.values()) if (t.at <= target && (!next || t.at < next.at)) next = t;
        if (!next) break;
        nowMs = next.at;
        tasks.delete(next.id);
        await next.fn();
        for (let i = 0; i < 10; i++) await Promise.resolve();
      }
      nowMs = target;
    },
  };
}

/* ---------------- DOM ---------------- */

/** A document with its own listeners (dispatchDoc fires them) and activeElement following focus(). */
export function makeDoc() {
  const doc = new FakeDocument();
  const listeners = new Map();
  doc.activeElement = null;
  doc.addEventListener = (type, fn) => {
    if (!listeners.has(type)) listeners.set(type, new Set());
    listeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
  };
  doc.dispatchDoc = (type, extra = {}) => {
    const ev = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const fn of listeners.get(type) ?? []) fn(ev);
    return ev;
  };
  const create = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = create(tag);
    el.focus = () => {
      doc.activeElement = el;
    };
    return el;
  };
  return doc;
}

/** The side panel the Agent Chat mounts into. */
export function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

/** Only the canvas parts of the Operation page, flat in the body; `second` adds a second canvas card. */
export function makeCanvasDom({ second = false } = {}) {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
  };
  add("select", "mission-picker");
  for (const slot of second ? ["main", "second"] : ["main"]) {
    add("select", `pane-picker-${slot}`);
    add("iframe", `canvas-frame-${slot}`);
    add("div", `canvas-empty-${slot}`);
    add("img", `canvas-shot-${slot}`);
    add("p", `canvas-shot-note-${slot}`);
    add("div", `learn-slot-${slot}`);
    add("div", `open-app-slot-${slot}`);
  }
  add("p", "canvas-ext-note-main");
  add("p", "canvas-agent-note-main");
  return doc;
}

/**
 * The whole Operation page as operate.html draws it. `second` adds the second canvas card under the
 * terminal (R138); `memory` adds the Memory button slot.
 */
export function makeOperateDom({ second = false, memory = false } = {}) {
  const doc = new FakeDocument();
  // el("tag#id classes", ...children); a leading "!" starts the element hidden
  const el = (spec, ...children) => {
    const [, hidden, tag, id, cls] = spec.match(/^(!?)(\w+)(?:#([\w-]+))?(?: (.*))?$/);
    const node = doc.createElement(tag);
    if (id) node.id = id;
    if (cls) node.className = cls;
    if (hidden) node.hidden = true;
    node.value = "";
    node.append(...children);
    return node;
  };
  const canvas = (slot, extra = []) =>
    el(
      `section#canvas-${slot} card panel canvas-panel`,
      el(`span#learn-slot-${slot} learn-slot`),
      ...extra,
      el(`select#pane-picker-${slot}`),
      el(`span#open-app-slot-${slot} open-app-slot`),
      el(`span#card-size-slot-${slot} card-size-actions`),
      el(`!iframe#canvas-frame-${slot}`),
      el(`!img#canvas-shot-${slot}`),
      el(`!div#canvas-shot-note-${slot}`),
      el(`div#canvas-empty-${slot}`),
    );
  const dialog = (backdrop, name, ...children) =>
    el(`!div#${backdrop} dialog-backdrop`, el(`section#${name} card confirm-dialog`, ...children));
  const confirmDialog = (kind, ...first) =>
    dialog(
      `${kind}-dialog-backdrop`,
      `${kind}-dialog`,
      ...first,
      el(`p#${kind}-dialog-message`),
      el(`!p#${kind}-dialog-error feedback-line`),
      el(`button#${kind}-cancel-btn`),
      el(`button#${kind}-confirm-btn`),
    );

  doc.body.append(
    el("div#flow-slot"),
    el(
      "header topbar card",
      el("span#mission-state status-pill"),
      el("!span#sample-tag sample-tag"),
      el("div#stage-bar stage-slot"),
      el("!div#mode-slot mode-slot"),
      el("select#mission-picker"),
      el("!div#goal-check-slot goal-check"),
      el("input#show-archived-toggle"),
      el("!button#restore-mission-btn"),
      el("button#refresh-missions-btn"),
      el("button#drawer-toggle-btn"),
      el("span#owner-login"),
      el(
        "div#menu-wrap menu-wrap",
        el("button#menu-toggle-btn"),
        el(
          "!div#operate-menu operate-menu card",
          el("a#menu-new-mission menu-item"),
          el("button#menu-archive-mission-btn menu-item"),
          el("button#menu-cleanup-missions-btn menu-item"),
          el("button#menu-delete-mission-btn menu-item"),
          el("button#menu-delete-archived-btn menu-item"),
          el("a#menu-settings-owner menu-item"),
          el("a#menu-settings-missions menu-item"),
          el("a#menu-settings-team menu-item"),
          el("button#menu-connect-browser-btn menu-item"),
          el("button#menu-reset-btn menu-item"),
        ),
      ),
      el("div#stop-slot"),
    ),
    el(
      "div#start-bar start-bar card",
      el("button#start-mission-btn btn btn-primary"),
      el("span#start-state start-state"),
      el("span#start-reason start-reason"),
      el("!button#continue-mission-btn btn btn-primary"),
      el("!button#stop-mission-btn btn"),
    ),
    el("!p#operate-feedback feedback-line"),
    el(
      "main#operate-root operate-shell",
      el(
        "div operate-left",
        el("!div#operate-minimized-strip minimized-strip"),
        canvas("main", memory ? [el("span#memory-slot-main memory-slot")] : []),
        el("div operate-bottom", el("section#terminal-panel card panel terminal-panel", el("div#terminal-slot")), ...(second ? [canvas("second")] : [])),
      ),
      el("aside#assist-panel assist-panel", el("div#assist-slot")),
    ),
    el("!aside#ops-drawer ops-drawer", el("button#drawer-close-btn"), el("section#kanban"), el("div#ops-tabs")),
    confirmDialog("archive"),
    confirmDialog("cleanup"),
    confirmDialog("delete", el("h2#delete-dialog-title")),
    dialog("reset-dialog-backdrop", "reset-dialog", el("!p#reset-dialog-error feedback-line"), el("button#reset-cancel-btn"), el("button#reset-confirm-btn")),
    dialog(
      "browser-dialog-backdrop",
      "browser-dialog",
      el("a#browser-download"),
      el("code#browser-address"),
      el("code#browser-ticket"),
      el("span#browser-timer"),
      el("p#browser-status"),
      el("ul#browser-tabs"),
      el("!p#browser-error feedback-line"),
      el("button#browser-new-btn"),
      el("button#browser-close-btn"),
    ),
    dialog("stop-mission-dialog-backdrop", "stop-mission-dialog", el("p#stop-mission-dialog-message"), el("button#stop-mission-cancel-btn"), el("button#stop-mission-confirm-btn")),
  );

  const set = (id, props) => Object.assign(doc.getElementById(id), props);
  set("show-archived-toggle", { type: "checkbox", checked: false });
  set("menu-new-mission", { href: "./mission-setup.html?new=1" });
  set("menu-settings-owner", { href: "./welcome.html" });
  set("menu-settings-missions", { href: "./mission-setup.html" });
  set("menu-settings-team", { href: "./team.html" });
  set("start-mission-btn", { textContent: "Start mission" });
  set("continue-mission-btn", { textContent: "Continue" });
  set("stop-mission-btn", { textContent: "Stop mission" });
  set("stop-mission-dialog-message", { textContent: "Stop this mission? Its steps end and you get its report. Your own tabs and apps stay open." });
  for (const id of ["drawer-toggle-btn", "menu-toggle-btn"]) doc.getElementById(id).setAttribute("aria-expanded", "false");
  doc.getElementById("ops-drawer").setAttribute("aria-hidden", "true");
  return doc;
}

/* ---------------- reading the DOM and CSS ---------------- */

export function collectButtons(root) {
  const out = [];
  const walk = (el) => {
    if (!el) return;
    if (String(el.tagName || "").toUpperCase() === "BUTTON") out.push(el);
    for (const c of el.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

/** Every [property, value] the stylesheet gives exactly this selector. */
export function declsFor(css, selector) {
  const out = [];
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!m[1].split(",").map((s) => s.trim().replace(/\s+/g, " ")).includes(selector)) continue;
    for (const part of m[2].split(";")) {
      const i = part.indexOf(":");
      if (i >= 0) out.push([part.slice(0, i).trim().toLowerCase(), part.slice(i + 1).trim().replace(/\s+/g, " ")]);
    }
  }
  return out;
}

/** One property's value inside a rule body. */
export const decl = (body, prop) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();
