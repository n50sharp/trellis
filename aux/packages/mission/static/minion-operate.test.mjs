// Minion Operation page tests (T218, R198-E), DOM-free; run by the static glob in package.json.
// R198-E: the page lost Open app, Watch/Learn, Memory, card min/max, the chat Maximize, Clear finished, Show older, the Terminal and the
// mode pill button; Stop acts on this machine only; the mode is a read-only chip; no card shows a raw id.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { FLOW_STEPS, mountFlowNav } from "../src/minionui/flow-nav.mjs";
import * as pageMod from "./minion-operate.mjs";
import { MODE_CHIP_SCOPE, describeTask, embedHref, mountMinionOperate, mountMinionStop, paneKey, paneLabel, taskStateLabel } from "./minion-operate.mjs";
import { APPROVALS_ROUTE } from "./stop.mjs";
import { mountAssist } from "./assist-panel.mjs";
import { createPageActions } from "./chat-cards.mjs";
import { makeDoc, waitFor } from "./test-kit.mjs";

const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");

/** source without comment lines: a removed module named in a comment is not an import */
const code = (name) => read(name).replace(/^\s*(\/\/|\/\*|\*).*$/gm, "");

const flush = (ms = 5) => new Promise((r) => setTimeout(r, ms));

/** a FakeDocument with document-level listeners (Escape closes the Resume question) and focus(), like stop.test.mjs */

function makeDom(doc = makeDoc()) {
  const add = (tag, id, cls = "", parent = doc.body) => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    parent.appendChild(el);
    return el;
  };
  const d = {
    doc,
    stopSlot: add("span", "minion-stop-slot", "minion-stop-slot"),
    linkState: add("span", "link-state"),
    login: add("span", "owner-login"),
    chip: add("span", "mode-chip", "mode-chip minion-mode-chip"),
    stopBanner: add("section", "stop-banner", "card stop-banner"),
    stopOverlay: add("div", "stop-confirm-overlay", "stop-modal-ov"),
    menuBtn: add("button", "menu-btn"),
    menu: add("nav", "menu"),
    menuConnectBrowserBtn: add("button", "menu-connect-browser-btn"),
    resetBtn: add("button", "reset-btn"),
    list: add("ul", "tasks-list"),
    empty: add("p", "tasks-empty"),
    count: add("span", "tasks-count"),
    older: add("p", "tasks-older-note"),
    assistSlot: add("div", "assist-slot"),
    browserBackdrop: add("div", "browser-dialog-backdrop"),
    browserAddress: add("code", "browser-address"),
    browserTicket: add("code", "browser-ticket"),
    browserTimer: add("span", "browser-timer"),
    browserDownload: add("a", "browser-download"),
    browserStatus: add("p", "browser-status"),
    browserTabs: add("ul", "browser-tabs"),
    browserError: add("p", "browser-error"),
    browserNewBtn: add("button", "browser-new-btn"),
    browserCloseBtn: add("button", "browser-close-btn"),
    dialog: add("div", "reset-dialog"),
    dialogError: add("p", "reset-error"),
    cancel: add("button", "reset-cancel"),
    confirm: add("button", "reset-confirm"),
    picker: add("select", "pane-picker"),
    frame: add("iframe", "canvas-frame"),
    canvasEmpty: add("div", "canvas-empty"),
  };
  add("div", "", "card stop-modal", d.stopOverlay).setAttribute("role", "dialog");
  d.chip.setAttribute("aria-readonly", "true");
  d.chip.hidden = true;
  d.stopBanner.hidden = true;
  d.stopOverlay.hidden = true;
  d.menu.hidden = true;
  d.dialog.hidden = true;
  d.browserBackdrop.hidden = true;
  d.older.hidden = true;
  return d;
}

const TASKS = [
  { task_id: "t1", title: "Build the report", state: "running", mission_id: "m1", assigned_at: "2026-11-26T10:00:00Z" },
  { task_id: "t2", title: "Check the logs", state: "done" },
  { task_id: "t3", title: "Wait for data", state: "blocked" },
];

function fakeFetch(handlers) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method, body: init.body ? JSON.parse(init.body) : undefined });
    const out = handlers[`${method} ${url}`]?.() ?? { status: 404, body: {} };
    return { ok: out.status < 400, status: out.status, json: async () => out.body, text: async () => JSON.stringify(out.body) };
  };
  fn.calls = calls;
  return fn;
}

const FLOW = { login: "sam", step: "operate", setup_complete: true, join: { state: "joined", overlord: "overlord-1" } };

const pad2 = (n) => String(n).padStart(2, "0");

const localHHMM = (iso) => {
  const d = new Date(iso);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
};

// ---- the tasks list ---------------------------------------------------------------------------------------------

test("lists the assigned tasks with their state, and nothing of the overlord's board", async () => {
  const d = makeDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Build the report/);
  assert.match(cards[0].textContent, /Working/);
  assert.match(cards[1].textContent, /Done/);
  assert.match(cards[2].textContent, /Blocked/);
  assert.equal(d.count.textContent, "3");
  assert.equal(d.empty.hidden, true);
  assert.equal(d.linkState.textContent, "Joined · overlord-1");
  assert.equal(d.login.textContent, "sam");
  assert.equal(d.doc.body.all().some((e) => e.innerHTMLWrites > 0), false);
  page.close();
});

test("no tasks: the empty line shows", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.equal(d.empty.hidden, false);
  assert.equal(d.count.textContent, "0");
  page.close();
});

test("the Agent Chat mounts into its slot for the operate screen", async () => {
  const d = makeDom();
  let mounted;
  const f = fakeFetch({});
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (el, o) => {
      mounted = { el, o };
      return { close() {} };
    },
  });
  await page.ready;
  assert.equal(mounted.el, d.assistSlot);
  assert.equal(mounted.o.screen, "operate");
  assert.equal(mounted.o.apiBase, "/mission/api");
  page.close();
});

test("menu opens and the reset dialog asks before it posts the confirm word", async () => {
  const d = makeDom();
  let went = "";
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "POST /mission/api/flow/reset": () => ({ status: 200, body: { step: "welcome" } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: (u) => (went = u), pollMs: 0 });
  await page.ready;
  d.menuBtn.click();
  assert.equal(d.menu.hidden, false);
  d.resetBtn.click();
  assert.equal(d.dialog.hidden, false, "the dialog opens first");
  assert.equal(d.menu.hidden, true);
  assert.equal(f.calls.some((c) => c.url === "/mission/api/flow/reset"), false, "nothing posted before the confirm");
  d.cancel.click();
  assert.equal(d.dialog.hidden, true);
  d.resetBtn.click();
  d.confirm.click();
  await new Promise((r) => setTimeout(r, 5));
  const post = f.calls.find((c) => c.url === "/mission/api/flow/reset");
  assert.deepEqual(post.body, { confirm: "reset" });
  assert.equal(went, "/mission/");
});

test("a failed reset shows the message and stays", async () => {
  const d = makeDom();
  let went = "";
  const f = fakeFetch({ "POST /mission/api/flow/reset": () => ({ status: 400, body: { error: { code: "E_BAD_REQUEST", message: "nope" } } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: (u) => (went = u), pollMs: 0 });
  await page.ready;
  assert.equal(await page.reset(), false);
  assert.match(d.dialogError.textContent, /nope/);
  assert.equal(went, "");
  assert.equal(d.confirm.disabled, false);
});

test("state labels are plain words", () => {
  assert.equal(taskStateLabel("queued"), "Waiting");
  assert.equal(taskStateLabel("running"), "Working");
  assert.equal(taskStateLabel("done"), "Done");
  assert.equal(taskStateLabel("blocked"), "Blocked");
  assert.equal(taskStateLabel("??"), "Waiting");
});

test("minion flow bar: Welcome, Join, Operation only, with done marks from the flow", async () => {
  assert.deepEqual(FLOW_STEPS.map((s) => s.key), ["welcome", "join", "operate"]);
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const bar = mountFlowNav(slot, {
    doc,
    css: false,
    current: "join",
    fetch: async () => ({ ok: true, json: async () => ({ welcome_done: true, join: { state: "pending" }, setup_complete: false }) }),
  });
  await bar.ready;
  assert.equal(slot.querySelectorAll(".flow-step").length, 3);
  assert.equal(bar.links.welcome.classList.contains("done"), true);
  assert.equal(bar.links.join.classList.contains("current"), true);
  assert.equal(bar.links.operate.classList.contains("todo"), true);
  assert.match(bar.links.operate.textContent, /Operation/);
});

// ---- the Main Canvas box (card t_b1f33ebd) ----------------------------------------------------------------------

const PANES = [
  { pane_id: "p3", node_id: "n-1", title: "My app", url: "http://127.0.0.1:5000/", opened_by: "owner", lease: { state: "agent", holder: "agent" } },
  { pane_id: "p2", node_id: "n-1", title: "Grafana", url: "http://127.0.0.1:3000/", opened_by: "overlord", lease: { state: "agent", holder: "agent" } },
  { pane_id: "p1", node_id: "n-1", title: "tool", url: "http://127.0.0.1:8000/", opened_by: "mission", lease: { state: "agent", holder: "agent" } },
];

function canvasFetch(state) {
  return fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", node_name: "effibit01", panes: state.panes } }),
  });
}

test("the picker lists every pane on this machine with who opened it, and the newest shows in the canvas", async () => {
  const d = makeDom();
  const f = canvasFetch({ panes: PANES });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  const opts = d.picker.querySelectorAll("option");
  assert.deepEqual(opts.map((o) => o.value), ["", "n-1\0p3", "n-1\0p2", "n-1\0p1"]);
  assert.match(opts[1].textContent, /My app · effibit01 · you/, "R180: the entry names this machine and who opened it");
  assert.match(opts[2].textContent, /overlord/);
  assert.match(opts[3].textContent, /by mission/);
  assert.equal(d.frame.getAttribute("src"), "/canvas/?pane=n-1%00p3&embed=1");
  assert.equal(d.frame.hidden, false);
  assert.equal(d.canvasEmpty.hidden, true);
  assert.equal(d.doc.body.all().some((e) => e.innerHTMLWrites > 0), false);
});

test("choosing another pane (the overlord's) embeds its canvas; No pane shows the empty box", async () => {
  const d = makeDom();
  const page = mountMinionOperate({ doc: d.doc, fetch: canvasFetch({ panes: PANES }), pollMs: 0 });
  await page.ready;
  d.picker.value = "n-1\0p2";
  d.picker.dispatch("change");
  await page.refresh();
  assert.equal(page.state().selected, "n-1\0p2");
  assert.equal(d.frame.getAttribute("src"), "/canvas/?pane=n-1%00p2&embed=1");
  d.picker.value = "";
  d.picker.dispatch("change");
  await page.refresh();
  assert.equal(d.frame.hidden, true);
  assert.equal(d.canvasEmpty.hidden, false);
});

test("a refresh picks up a pane the overlord opened since, without moving the chosen pane", async () => {
  const d = makeDom();
  const state = { panes: PANES.slice(1) };
  const page = mountMinionOperate({ doc: d.doc, fetch: canvasFetch(state), pollMs: 0 });
  await page.ready;
  assert.equal(d.picker.querySelectorAll("option").length, 3);
  state.panes = PANES;
  await page.refresh();
  assert.equal(d.picker.querySelectorAll("option").length, 4);
  assert.equal(page.state().selected, "n-1\0p2");
});

test("minion page Menu drop-down stacks above the Agent Chat and Tasks columns", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  const m = css.match(/(?:^|\n)\.topbar\s*\{([^}]*)\}/);
  assert.ok(m, "missing CSS rule for .topbar");
  const topbar = m[1];
  assert.match(topbar, /position\s*:\s*relative\s*;/);
  assert.match(topbar, /overflow\s*:\s*visible\s*;/);
  const z = Number((topbar.match(/z-index\s*:\s*(\d+)\s*;/) || [])[1]);
  assert.ok(z > 1, "topbar must sit above ember.css body > * z-index:1 siblings");
});

// ---- Connect my browser & browser_ext panes in the existing Main Canvas picker --------------------------------

test("Menu -> Connect my browser: shows ticket, loopback address, download link, attached tabs, and stops polling on close", async () => {
  const d = makeDom();
  let n = 0;
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: [] } }),
    "POST /mission/api/browser/ticket": () => ({
      status: 200,
      body: { ticket: n++ === 0 ? "ABCD-2345" : "WXYZ-6789", ttl_s: 30, node_id: "minion-1", address: "http://127.0.0.1:4480", download: "/get/trellis-browser-ext.zip" },
    }),
    "GET /mission/api/browser/status": () => ({
      status: 200,
      body: { connected: true, browser: "Chrome 140", tabs: [{ pane_id: "x-5-abc", title: "Inbox", url: "https://mail.example/", source: "browser_ext" }] },
    }),
  });
  const intervals = [];
  const cleared = [];
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    setInterval: (fn, ms) => {
      const id = { fn, ms };
      intervals.push(id);
      return id;
    },
    clearInterval: (id) => cleared.push(id),
    now: () => 1_000_000,
  });
  await page.ready;

  d.menuConnectBrowserBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.browserBackdrop.hidden, false);
  assert.equal(d.browserTicket.textContent, "ABCD-2345");
  assert.equal(d.browserAddress.textContent, "http://127.0.0.1:4480");
  assert.equal(d.browserDownload.href, "/get/trellis-browser-ext.zip");
  assert.match(d.browserStatus.textContent, /Connected \(Chrome 140\): 1 tab attached\./);
  assert.match(d.browserTabs.textContent, /Inbox/);

  d.browserNewBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(d.browserTicket.textContent, "WXYZ-6789");

  d.browserCloseBtn.click();
  assert.equal(d.browserBackdrop.hidden, true);
  assert.equal(cleared.length, intervals.length);
  page.close();
});

test("D88: existing Main Canvas picker shows attached browser_ext panes from /mission/api/minion/panes (no Close app button on the minion page any more)", async () => {
  const d = makeDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({
      status: 200,
      body: {
        node_id: "n-1",
        panes: [
          { pane_id: "x-42-112233", source: "browser_ext", opened_by: "owner", title: "Inbox", app: "mail.example", url: "https://mail.example/" },
        ],
      },
    }),
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
  });
  await page.ready;
  const opts = d.picker.querySelectorAll("option");
  assert.equal(opts.length, 2);
  assert.equal(opts[0].value, "");
  assert.equal(opts[1].value, "n-1\0x-42-112233");
  assert.match(opts[1].textContent, /Inbox · owner tab/); // R180
  assert.equal(d.picker.value, "n-1\0x-42-112233");
  assert.equal(d.frame.getAttribute("src"), "/canvas/?pane=n-1%00x-42-112233&embed=1");
  page.close();
});

test("minion pages are titled Kheira minion beta (owner 27 Nov)", () => {
  for (const name of ["minion-operate.html", "join.html"]) {
    const html = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.match(html, /<title>Kheira minion beta · /, name);
    assert.match(html, /<h1>Kheira minion beta<span>\.<\/span><\/h1>/, name);
  }
});

test("R37: minion-operate resizes canvas iframe height from trellis-canvas-height postMessage", async () => {
  const d = makeDom();
  const listeners = new Map();
  const fakeWin = {
    location: { origin: "http://localhost:8080" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", finish_unlocked: true } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: [] } }),
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    window: fakeWin,
  });
  await page.ready;

  const frameWin = {};
  d.frame.style = d.frame.style ?? {};
  d.frame.contentWindow = frameWin;
  for (const fn of listeners.get("message") ?? []) {
    fn({ origin: "http://localhost:8080", source: frameWin, data: { type: "trellis-canvas-height", height: 598.4 } });
  }
  assert.equal(d.frame.style.height, "599px");
  page.close();
});

test("R34: minion-operate.html menu has Restart agents and Restart Kheira with confirm dialog and reconnect", async () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /id="menu-restart-aux-btn"/);
  assert.match(html, /id="menu-restart-all-btn"/);
  assert.match(html, /Restart agents/);
  assert.match(html, /Restart Kheira/);
  assert.match(html, /id="restart-dialog-backdrop"/);

  const d = makeDom();
  const add = (tag, id) => {
    const el = d.doc.createElement(tag);
    el.id = id;
    d.doc.body.appendChild(el);
    return el;
  };
  add("button", "menu-restart-aux-btn");
  const allBtn = add("button", "menu-restart-all-btn");
  const backdrop = add("div", "restart-dialog-backdrop");
  backdrop.hidden = true;
  const title = add("h2", "restart-dialog-title");
  add("p", "restart-dialog-message");
  const errEl = add("p", "restart-dialog-error");
  errEl.hidden = true;
  add("button", "restart-cancel-btn");
  const confirmBtn = add("button", "restart-confirm-btn");

  let reconnected = false;
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", finish_unlocked: true } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: [] } }),
    "POST /ops/restart": () => ({ status: 200, body: { ok: true, target: "all" } }),
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    restartInitialDelayMs: 0,
    restartPollMs: 1,
    onRestartReconnected: () => {
      reconnected = true;
    },
  });
  await page.ready;

  allBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(backdrop.hidden, false);
  assert.match(title.textContent, /Restart Kheira/);

  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reconnected, true);
  assert.deepEqual(f.calls.find((c) => c.method === "POST" && c.url === "/ops/restart")?.body, { target: "all" });
  page.close();
});

test("D51: minion operate page reloads at most once even if Restart reconnects twice", async () => {
  const d = makeDom();
  const add = (tag, id) => {
    const el = d.doc.createElement(tag);
    el.id = id;
    d.doc.body.appendChild(el);
    return el;
  };
  add("button", "menu-restart-aux-btn");
  const allBtn = add("button", "menu-restart-all-btn");
  const backdrop = add("div", "restart-dialog-backdrop");
  backdrop.hidden = true;
  add("h2", "restart-dialog-title");
  add("p", "restart-dialog-message");
  const errEl = add("p", "restart-dialog-error");
  errEl.hidden = true;
  add("button", "restart-cancel-btn");
  const confirmBtn = add("button", "restart-confirm-btn");

  let reloadCount = 0;
  d.doc.defaultView = { location: { reload: () => { reloadCount += 1; } } };
  let taskCalls = 0;
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => {
      taskCalls += 1;
      if (taskCalls === 2) return { status: 503, body: {} };
      return { status: 200, body: { tasks: [] } };
    },
    "GET /mission/api/flow": () => ({ status: 200, body: { step: "operate", finish_unlocked: true } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: [] } }),
    "POST /ops/restart": () => ({ status: 200, body: { ok: true, target: "all" } }),
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    restartInitialDelayMs: 0,
    restartPollMs: 1,
  });
  await page.ready;

  allBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloadCount, 1);

  allBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloadCount, 1, "reloadedOnce prevents a second location.reload()");
  page.close();
});

// R44 item 4: the minion page's canvas shows the same pane on every screen; an agent's pane (canvas main) is picked up too.
test("R44: two screens on the minion page follow one shared canvas pane; an agent's main-canvas pane shows on both", async () => {
  const shared = { main: undefined };
  const panes = { panes: PANES };
  const mkFetch = () => async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (url === "/mission/api/minion/canvas") {
      if (method === "POST") shared.main = JSON.parse(init.body).key;
      return { ok: true, status: 200, json: async () => (shared.main === undefined ? {} : { main: shared.main }) };
    }
    return canvasFetch(panes)(url, init);
  };
  const a = makeDom();
  const b = makeDom();
  const pa = mountMinionOperate({ doc: a.doc, fetch: mkFetch(), pollMs: 0 });
  const pb = mountMinionOperate({ doc: b.doc, fetch: mkFetch(), pollMs: 0 });
  await pa.ready;
  await pb.ready;
  assert.equal(pb.state().selected, "n-1\0p3", "no shared choice yet: both show the newest");

  a.picker.value = "n-1\0p2";
  a.picker.dispatch("change");
  await pb.refresh();
  assert.equal(shared.main, "n-1\0p2", "kept on the machine");
  assert.equal(pb.state().selected, "n-1\0p2");
  assert.equal(b.frame.getAttribute("src"), "/canvas/?pane=n-1%00p2&embed=1", "B shows what A chose");

  // an agent opens a pane straight into the canvas: the machine names it by pane id only
  shared.main = "\0p1";
  await pa.refresh();
  await pb.refresh();
  for (const [p, d] of [[pa, a], [pb, b]]) {
    assert.equal(p.state().selected, "n-1\0p1");
    assert.equal(d.frame.getAttribute("src"), "/canvas/?pane=n-1%00p1&embed=1");
  }

  // No pane on one screen empties the other
  b.picker.value = "";
  b.picker.dispatch("change");
  await pa.refresh();
  assert.equal(a.frame.hidden, true);
  pa.close();
  pb.close();
});

test("R46/R66: minion-operate.css keeps the 16:9 canvas-view scroll (R37) ", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /\.canvas-view\s*\{[^}]*flex:\s*1/s);
  assert.match(css, /\.canvas-view\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*height:\s*auto/s);
});

test("D22/R66/R192: html/body/shell keep a definite height chain; the shell is the 2-column grid (1fr + fixed chat) with 24px gap and padding", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /html,\s*body\s*\{[^}]*height:\s*100%/s);
  assert.match(css, /body\s*\{[^}]*height:\s*100vh[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+var\(--chat-w,\s*420px\)/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*gap:\s*24px[^}]*padding:\s*24px/s);
});

test("R63: minion header is two rows - the title alone on line 1 (64px, no wrap), Welcome / Join / Operation steps on line 2 (40px)", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(css, /\.topbar\s*\{[^}]*height:\s*64px[^}]*flex-wrap:\s*nowrap/s);
  assert.match(css, /\.stepsbar\s*\{[^}]*height:\s*40px/s);
  const brand = html.slice(html.indexOf('<div class="topbar-brand">'), html.indexOf("</div>", html.indexOf('<div class="topbar-brand">')));
  assert.match(brand, /<h1>Kheira minion beta/);
  assert.doesNotMatch(brand, /role-pill|status-pill|link-state|Minion<\/span>/, "nothing but the dot and the title next to it");
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.doesNotMatch(header, /id="flow-slot"|id="link-state"/);
  const steps = html.slice(html.indexOf('<div class="stepsbar'), html.indexOf("</div>", html.indexOf('id="link-state"')));
  assert.match(steps, /id="flow-slot"/);
  assert.match(steps, /id="link-state"/);
  assert.ok(html.indexOf("</header>") < html.indexOf('<div class="stepsbar'), "steps row sits below the title row");
});

test("R63: no unlabelled '-' pill - the owner badge is hidden until the login is known, then shows it", async () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /id="owner-login"[^>]*\bhidden\b[^>]*><\/span>/);
  assert.doesNotMatch(html, /id="owner-login"[^>]*>\s*[—-]\s*</);
  const d = makeDom();
  d.login.hidden = true;
  const noLogin = mountMinionOperate({ doc: d.doc, pollMs: 0, fetch: fakeFetch({ "GET /mission/api/flow": () => ({ status: 200, body: { join: { state: "none" } } }) }) });
  await noLogin.ready;
  assert.equal(d.login.hidden, true);
  assert.equal(d.login.textContent ?? "", "");
  noLogin.close();
  const d2 = makeDom();
  d2.login.hidden = true;
  const withLogin = mountMinionOperate({ doc: d2.doc, pollMs: 0, fetch: fakeFetch({ "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) }) });
  await withLogin.ready;
  assert.equal(d2.login.hidden, false);
  assert.equal(d2.login.textContent, "sam");
  withLogin.close();
});

test("R65/R67: panel look - 14px radius, 20px padding, glass from the shared theme, no page-local .btn", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /\.panel\s*\{[^}]*border-radius:\s*var\(--rad\)/s);
  assert.match(css, /\.panel-header\s*\{[^}]*padding:\s*14px\s+20px/s);
  assert.doesNotMatch(css, /(^|\n)\.btn\s*\{/, "buttons come from ember.css");
  assert.doesNotMatch(css, /backdrop-filter/, "glass comes from ember.css");
});

test("R58: Menu stays secondary, .btn-primary and .btn:disabled rules exist, and canvas inputs match small button height", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  const menuMatch = html.match(/<button[^>]*id="menu-btn"[^>]*>/);
  assert.ok(menuMatch, "#menu-btn exists in minion-operate.html");
  assert.match(menuMatch[0], /class="[^"]*\bbtn\b[^"]*\bbtn-small\b[^"]*"/);
  assert.doesNotMatch(menuMatch[0], /\bbtn-primary\b/);

  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  const theme = readFileSync(new URL("../../canvas/static/theme/ember.css", import.meta.url), "utf8");
  assert.match(theme, /\.btn\.btn-primary\s*\{[^}]*background:\s*linear-gradient/s);
  assert.match(theme, /\.btn:disabled\s*\{[^}]*opacity:\s*0?\.45[^}]*cursor:\s*not-allowed/s);
  assert.match(css, /\.canvas-controls\s+select,\s*\.canvas-controls\s+input\s*\{[^}]*font-size:\s*13px[^}]*height:\s*32px/s);
});

test("R80 the Agent Chat on the minion page keeps polling while idle, so a new approval message shows up by itself", async () => {
  const d = makeDom();
  const seen = [];
  const f = fakeFetch({});
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 60_000, mountAssist: (slot, o) => { seen.push(o); return { close() {} }; } });
  await page.ready;
  assert.equal(seen.length, 1);
  assert.equal(seen[0].screen, "operate");
  assert.equal(seen[0].idlePollMs, 8000);
  page.close();
});

// ---- the page markup and the layout (R198-E) ------------------------------------------------------------------------

const GONE = [
  "learn-slot-main", "memory-slot-main", "open-app-name", "open-app-slot", "card-size-slot-main", "card-size-slot-tasks",
  "operate-minimized-strip", "terminal-panel", "terminal-slot", "tasks-clear", 'id="tasks-older"', "assist-maximize", "join.html",
  "minion-terminal.mjs", "learn.css", "memory.css", "mode-pill",
];

test("minion-operate.html: ember theme, Agent Chat, Main Canvas, stop.css and mode.css, no inline style and none of the removed controls", () => {
  const html = read("minion-operate.html");
  assert.match(html, /theme\/ember\.css/);
  assert.match(html, /assist-panel\.css/);
  assert.match(html, /href="\.\/stop\.css"/);
  assert.match(html, /href="\.\/mode\.css"/);
  assert.match(html, /href="\.\/minion-operate\.css"/);
  assert.match(html, /Agent Chat/);
  assert.match(html, /Main Canvas/);
  assert.match(html, /id="pane-picker"/);
  assert.match(html, /<iframe id="canvas-frame"/);
  assert.match(html, /id="menu-connect-browser-btn"[^>]*>\s*Connect my browser\.\.\./);
  assert.match(html, /href="\/get\/trellis-browser-ext\.zip"/);
  assert.match(html, /Reset setup/);
  assert.match(html, /Owner and AI/);
  assert.match(html, /href="\.\/welcome\.html"/);
  assert.doesNotMatch(html, /Mission Plan|Plan &amp; approvals|new-mission/i);
  assert.doesNotMatch(html, /<style\b/i, "no inline style block");
  assert.match(html, /src="\.\/context-meter\.mjs"/);
  assert.doesNotMatch(html, /minion-terminal\.mjs/);
  assert.doesNotMatch(html, /join\.html/);
  for (const gone of GONE) assert.ok(!html.includes(gone), `${gone} is gone from minion-operate.html`);
  assert.doesNotMatch(read("minion-operate.mjs"), /innerHTML/);
  assert.doesNotMatch(read("minion-operate.css"), /url\(|#[0-9a-f]{3,6}\b/i);
});

test("minion-operate.html: the Stop slot sits in the header, the stop banner and the Resume dialog are there, and the mode chip is a span, not a button", () => {
  const html = read("minion-operate.html");
  const header = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.match(header, /<span id="minion-stop-slot"/);
  assert.match(html, /<section id="stop-banner"[^>]*role="status"[^>]*\bhidden\b/s);
  assert.match(html, /<div id="stop-confirm-overlay"[^>]*\bhidden\b/);
  assert.match(html, /role="dialog"[^>]*aria-modal="true"|aria-modal="true"[^>]*role="dialog"/);
  const chip = html.match(/<(\w+)\s+id="mode-chip"[^>]*>/);
  assert.ok(chip, "#mode-chip exists");
  assert.equal(chip[1], "span");
  assert.match(chip[0], /aria-readonly="true"/);
  assert.match(chip[0], /class="[^"]*\bmode-chip\b[^"]*\bminion-mode-chip\b/);
  assert.doesNotMatch(chip[0], /tabindex|role=|onclick/);
  assert.doesNotMatch(html, /<button[^>]*id="mode-chip"/);
  // the steps bar holds the flow, the role pill, the chip and the link state, in that order
  const steps = html.slice(html.indexOf('<div class="stepsbar'));
  const order = ['id="flow-slot"', 'class="role-pill"', 'id="mode-chip"', 'id="link-state"'].map((s) => steps.indexOf(s));
  assert.ok(order.every((n) => n > 0) && order.every((n, i) => i === 0 || n > order[i - 1]), `steps bar order: ${order}`);
});

test("minion-operate.mjs: Open app, Watch/Learn, Memory, card min/max and the chat Maximize are gone from the module, its exports and its imports", () => {
  for (const name of ["localOpenAppFetch", "mountMinionCardSize", "mountAssistMaximize"]) assert.equal(pageMod[name], undefined, `${name} is no longer exported`);
  assert.equal(typeof pageMod.describeTask, "function");
  assert.equal(typeof pageMod.mountMinionStop, "function");
  assert.equal(pageMod.MODE_CHIP_SCOPE, "Mode · set on the overlord");
  const src = code("minion-operate.mjs");
  // learn.mjs is back for the learned skills list only, mounted when the chat asks (K15)
  for (const mod of ["card-size.mjs", "memory.mjs", "open-app.mjs"]) assert.ok(!src.includes(mod), `minion-operate.mjs does not import ${mod}`);
  assert.match(src, /from\s+"\.\/stop\.mjs"/, "Stop is the shared createStopController");
  assert.doesNotMatch(src, /tasks\/clear|task-mission-chat|Join link|Show older/);
});

test("R66/R192/R198-D: grid areas - LEFT column 1 is one #canvas-main card containing #canvas-tasks, #canvas-terminal, #canvas-now (no #tasks-panel), RIGHT column 2 is #assist-panel alone", () => {
  const css = read("minion-operate.css");
  const html = read("minion-operate.html");
  assert.match(css, /#assist-panel\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-left\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*1\s*\/\s*-1/s);
  // the shell has exactly two direct children: .operate-left and #assist-panel
  const main = html.slice(html.indexOf('<main id="operate-root"'), html.indexOf("</main>"));
  const topLevel = [...main.matchAll(/\n {6}<(div|aside|section) ([^>]*)>/g)].map((m) => m[2]);
  assert.equal(topLevel.length, 2, `shell children: ${topLevel.join(" | ")}`);
  assert.match(topLevel[0], /class="operate-left"/);
  assert.match(topLevel[1], /id="assist-panel"/);
  const left = main.slice(0, main.indexOf('<aside id="assist-panel"'));
  assert.ok(left.includes('id="canvas-main"'), "canvas-main inside the left area");
  assert.ok(!left.includes('id="tasks-panel"'), "no separate #tasks-panel card");
  assert.equal((left.match(/<section\b/g) ?? []).length, 1, "one card on the left (#canvas-main)");
  for (const id of ["canvas-source-btn", "canvas-source-list", "canvas-tasks", "tasks-list", "canvas-terminal", "canvas-now"]) {
    assert.ok(left.includes(`id="${id}"`), `${id} inside #canvas-main`);
  }
  assert.ok(left.indexOf('id="tasks-list"') > left.indexOf('id="canvas-tasks"'), "#tasks-list inside #canvas-tasks");
  assert.ok(!html.includes('id="terminal-slot"'), "never id=terminal-slot");
  assert.ok(!html.includes('id="terminal-panel"'), "never id=terminal-panel");
  assert.match(css, /@media\s*\(max-width:\s*899px\)/);
  assert.doesNotMatch(html + css, /bg-human|bg-shapes/);
  assert.match(html, /\.\/background\.css/);
});

test("R198-E: .minion-mode-chip does not look pressable: dashed border, transparent background, default cursor", () => {
  const css = read("minion-operate.css").replace(/\/\*[\s\S]*?\*\//g, "");
  const bodies = [...css.matchAll(/(?:^|[},])\s*\.minion-mode-chip\s*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
  assert.ok(bodies, "a .minion-mode-chip rule exists");
  assert.match(bodies, /border-style\s*:\s*dashed/);
  assert.match(bodies, /background\s*:\s*transparent/);
  assert.match(bodies, /cursor\s*:\s*default/);
});

test("every module the minion page imports is on the minion page server whitelist, and none of the removed ones are", () => {
  // A static import the minion server answers 404 aborts the whole module graph, so nothing on the page would run.
  const pagesSrc = readFileSync(new URL("../../aux-node/src/minion_pages.ts", import.meta.url), "utf8");
  const served = new Set([...pagesSrc.matchAll(/^\s*"([^"]+)":\s*"[^"]+",/gm)].map((m) => m[1]));
  const src = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import\s[^;]*?from\s+"\.\/([^"]+)";/gms)].map((m) => m[1]);
  assert.ok(imports.includes("stop.mjs"), "minion-operate.mjs imports stop.mjs");
  assert.ok(!imports.includes("card-size.mjs"));
  for (const name of imports) assert.ok(served.has(name), `${name} is imported by minion-operate.mjs but not served by minion_pages.ts`);
});

test("D50: minion-served modules (minion-operate, assist-panel, stop, mode) do not import live-feed.mjs", () => {
  for (const name of ["minion-operate.mjs", "assist-panel.mjs", "stop.mjs", "mode.mjs"]) {
    assert.doesNotMatch(read(name), /live-feed\.mjs/, `${name} is whitelisted in minion_pages.ts and must not import live-feed.mjs`);
  }
});

// ---- removed controls stay removed ------------------------------------------------------------------------------------

test("R198-E: the page never mounts Open app, Watch/Learn or Memory, even when a mount function is passed, and has no Open app / Learn / Memory element", async () => {
  const d = makeDom();
  let mounted = 0;
  const f = canvasFetch({ panes: PANES });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    stopSetTimer: () => null,
    mountOpenApp: () => (mounted++, { setClosable() {}, close() {} }),
    mountLearn: () => (mounted++, { refresh: async () => {}, destroy() {} }),
    mountMemory: () => (mounted++, { destroy() {} }),
  });
  await page.ready;
  assert.equal(mounted, 0);
  for (const sel of [".open-app-btn", ".open-app-close", ".learn-toggle", ".memory-toggle", ".card-size-btn", ".card-size-chip"]) assert.equal(d.doc.body.querySelectorAll(sel).length, 0, sel);
  assert.equal(f.calls.some((c) => /open-app|close-app|\/learn\/|memory/.test(c.url)), false, "no request for the removed controls");
  for (const name of ["openMissionChat", "chatMission", "cardSize", "assistMaximize"]) assert.equal(name in page, false, `no ${name} on the handle`);
  page.close();
});

test("R198-E: the chat Maximize and the card minimize / maximize buttons are gone from the page", async () => {
  const d = makeDom();
  const shell = d.doc.createElement("main");
  shell.id = "operate-root";
  shell.className = "operate-shell";
  const panel = d.doc.createElement("aside");
  panel.id = "assist-panel";
  panel.className = "card panel assist-panel";
  shell.append(panel);
  d.doc.body.appendChild(shell);
  const page = mountMinionOperate({ doc: d.doc, fetch: fakeFetch({}), pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page.ready;
  assert.equal(d.doc.body.querySelectorAll(".card-size-maximize").length, 0);
  assert.equal(d.doc.body.querySelectorAll(".card-size-minimize").length, 0);
  assert.equal(panel.classList.contains("is-maximized"), false);
  assert.equal(shell.classList.contains("assist-maximized"), false);
  page.close();
});

test("helpers: pane key, embed href and label", () => {
  assert.equal(paneKey({ node_id: "n", pane_id: "p" }), "n\0p");
  assert.equal(paneKey({}), "");
  assert.equal(embedHref(""), "");
  assert.equal(paneLabel({ pane_id: "p", title: "T", url: "http://a/", opened_by: "overlord" }), "T · overlord");
});

// ---- no raw ids on a task card ------------------------------------------------------------------------------------------

test("no raw ids: describeTask names the mission, the machine and the time in words, and keeps the ids in the tooltip only", () => {
  const at = "2026-11-26T10:07:00Z";
  const missions = [{ mission_id: "m-a", name: "Find flights" }, { mission_id: "m-n" }];
  const full = describeTask({ task_id: "t-7f3a", title: "Build the report", mission_id: "m-a", assigned_at: at }, { missions, machineName: "effibit01" });
  assert.equal(full.title, "Build the report");
  assert.equal(full.meta, `Mission: Find flights · on effibit01 · assigned ${localHHMM(at)}`);
  assert.equal(full.tooltip, "Task t-7f3a · mission m-a");
  for (const text of [full.title, full.meta]) assert.doesNotMatch(text, /t-7f3a|m-a/);

  const unknown = describeTask({ task_id: "t1", title: "X", mission_id: "m-zzz" }, { missions });
  assert.equal(unknown.meta, "Mission: name not known yet");
  assert.equal(unknown.tooltip, "Task t1 · mission m-zzz");
  assert.equal(describeTask({ task_id: "t1", title: "X", mission_id: "m-zzz" }).meta, "Mission: name not known yet", "no options at all");

  assert.equal(describeTask({ task_id: "t1", title: "X", mission_id: "m-n" }, { missions }).meta, "Mission: Unnamed mission");

  const none = describeTask({ task_id: "t2", title: "Y" }, { missions });
  assert.equal(none.meta, "", "no mission, no machine, no time: nothing to say");
  assert.equal(none.tooltip, "Task t2");

  assert.equal(describeTask({ task_id: "t3", title: "Z" }, { machineName: "box" }).meta, "on box");
  assert.equal(describeTask({ task_id: "t3", title: "Z", assigned_at: at }).meta, `assigned ${localHHMM(at)}`);
  assert.equal(describeTask({ task_id: "t3", title: "Z", assigned_at: "not a date" }).meta, "", "an unparsable time is left out");
  assert.equal(describeTask({ task_id: "t3", title: "Z", assigned_at: at }, { machineName: "" }).meta, `assigned ${localHHMM(at)}`, "an empty machine name is left out");

  assert.equal(describeTask({ task_id: "t-9" }).title, "Untitled task", "never the id");
  assert.equal(describeTask({ task_id: "t-9", title: "" }).title, "Untitled task");
});

test("no raw ids: no task card shows a task or mission id; the list item's title carries them", async () => {
  const d = makeDom();
  const tasks = [
    { task_id: "t-7f3a", title: "Open the map", state: "running", mission_id: "m-a", assigned_at: "2026-11-26T10:00:00Z" },
    { task_id: "t-8b21", state: "queued", mission_id: "m-b" },
    { task_id: "t-9c00", title: "Old job", state: "done" },
  ];
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m-a", name: "Find flights", state: "running" }] } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", node_name: "effibit01", panes: [] } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  for (const c of cards) assert.doesNotMatch(c.textContent, /t-7f3a|t-8b21|t-9c00|m-a|m-b/, `no id in "${c.textContent}"`);
  assert.equal(cards[0].querySelector(".task-title").textContent, "Open the map");
  assert.match(cards[0].querySelector(".task-meta").textContent, /^Mission: Find flights · on effibit01 · assigned \d\d:\d\d$/);
  assert.equal(cards[1].querySelector(".task-title").textContent, "Untitled task");
  assert.match(cards[1].querySelector(".task-meta").textContent, /Mission: name not known yet/);
  assert.equal(cards[0].getAttribute("title"), "Task t-7f3a · mission m-a");
  assert.equal(cards[1].getAttribute("title"), "Task t-8b21 · mission m-b");
  assert.equal(cards[2].getAttribute("title"), "Task t-9c00");
  assert.equal(cards[0].dataset.taskId, "t-7f3a");
  assert.ok(cards[0].querySelector(".status-pill").classList.contains("state-running"));
  page.close();
});

// R83 (v0.11.2), R198-E: the cap of 20 finished tasks stays; Clear finished and Show older are gone
const FIN = (n) => Array.from({ length: n }, (_, i) => ({ task_id: `f${i}`, title: `Finished ${i}`, state: i % 2 ? "blocked" : "done", assigned_at: `2026-11-30T10:${String(59 - i).padStart(2, "0")}:00Z` }));

test("R83: at most 20 finished tasks show (newest first), running ones always, and a plain note says how many older ones are not shown", async () => {
  const d = makeDom();
  const tasks = [{ task_id: "r1", title: "Running one", state: "running" }, { task_id: "r2", title: "Running two", state: "queued" }, ...FIN(30)];
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.equal(d.list.querySelectorAll(".task-card").length, 22, "2 running + 20 finished");
  assert.equal(d.list.querySelectorAll(".task-card")[2].dataset.taskId, "f0", "newest finished first");
  assert.equal(d.older.hidden, false);
  assert.equal(d.older.textContent, "10 older finished tasks are not shown.");
  assert.equal(d.older.tagName, "P", "a note, not a button");
  d.older.click();
  assert.equal(d.list.querySelectorAll(".task-card").length, 22, "nothing to click: the older ones stay hidden");
  page.close();
});

test("R83: with 20 finished tasks the older-tasks note stays hidden", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: FIN(20) } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.equal(d.list.querySelectorAll(".task-card").length, 20);
  assert.equal(d.older.hidden, true);
  page.close();
});

test("R198-E: there is no Clear finished: the page never POSTs /mission/api/minion/tasks/clear and no button asks for it", async () => {
  const d = makeDom();
  const tasks = [{ task_id: "r1", title: "Running one", state: "running" }, ...FIN(30)];
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  await page.refresh();
  await flush(10);
  assert.equal(f.calls.some((c) => /tasks\/clear/.test(c.url)), false);
  assert.doesNotMatch(d.list.textContent, /Clear finished|Show older/);
  page.close();
});

// ---- the mode chip is read-only (R73, R198-E) -----------------------------------------------------------------------------

test("the mode chip is not a button: a read-only span showing 'Mode · set on the overlord' and the mode, and clicking it sends nothing", async () => {
  for (const [mode, label] of [["advisor", "Apprentice"], ["operator", "Operator"], ["supervisor", "Supervisor"]]) {
    const d = makeDom();
    const f = fakeFetch({ "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode, rule: `rule for ${mode}.` } }) });
    const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
    await page.ready;
    const chip = d.chip;
    assert.equal(chip.hidden, false);
    assert.equal(chip.tagName, "SPAN");
    assert.equal(chip.getAttribute("aria-readonly"), "true");
    assert.equal(chip.getAttribute("tabindex"), null, "not focusable");
    assert.equal(chip.getAttribute("role"), null, "no button role");
    assert.equal(chip.querySelector(".mode-chip-scope").textContent, "Mode · set on the overlord");
    assert.equal(chip.querySelector(".mode-chip-scope").textContent, MODE_CHIP_SCOPE);
    assert.equal(chip.querySelector(".mode-chip-value").textContent, label);
    assert.ok(chip.classList.contains("mode-chip"));
    assert.ok(chip.classList.contains(`mode-chip-${mode}`));
    assert.equal(chip.dataset.mode, mode);
    assert.equal(chip.getAttribute("title"), `rule for ${mode}. The mode is set on the overlord.`);
    assert.deepEqual(chip.querySelectorAll("button"), [], "no mode buttons on the minion");
    const before = f.calls.length;
    chip.click();
    chip.dispatch("keydown", { key: "Enter" });
    await flush();
    assert.equal(f.calls.length, before, "clicking the chip sends no request");
    assert.deepEqual(f.calls.filter((c) => /\/mode$/.test(c.url) && c.method !== "GET"), [], "the page never sets the mode");
    page.close();
  }
});

test("the mode chip stays hidden when there is no mode yet, or the mode is unknown", async () => {
  for (const body of [{ mode: null, label: "" }, { mode: "wizard" }, {}]) {
    const d = makeDom();
    const f = fakeFetch({ "GET /mission/api/minion/mode": () => ({ status: 200, body }) });
    const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
    await page.ready;
    assert.equal(d.chip.hidden, true, JSON.stringify(body));
    page.close();
  }
  const d = makeDom();
  const page = mountMinionOperate({ doc: d.doc, fetch: fakeFetch({}), pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.equal(d.chip.hidden, true, "a node without the mode route");
  page.close();
});

// R80 (v0.11.1): an Apprentice approval is an Agent Chat message with Approve / Deny inside; the page has no panel of its own.
test("R80 the minion page has no run-approvals panel and never asks for one", async () => {
  const html = read("minion-operate.html");
  assert.doesNotMatch(html, /id="run-approvals/, "no separate approvals panel");
  assert.doesNotMatch(html, /Waiting for your approval/);
  assert.match(html, /id="mode-chip"/);
  assert.match(html, /id="assist-panel"/, "the Agent Chat holds the approvals");
  assert.doesNotMatch(html, /id="mode-(advisor|operator|supervisor)/, "no mode buttons on the minion");
  assert.doesNotMatch(read("minion-operate.mjs"), /run-approvals/, "the page code does not read or decide run approvals itself");
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode: "advisor", label: "Apprentice", rule: "x" } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.deepEqual(f.calls.filter((c) => /run-approvals/.test(c.url)), []);
  assert.equal(d.doc.getElementById("run-approvals"), null);
  assert.equal("approvals" in page.state(), false);
  page.close();
});

// ---- Stop stops this machine only (R198-E) ------------------------------------------------------------------------------------

const STOPPED_AT = "2026-12-11T09:30:15.000Z";

/** a node that remembers Stop: GET/POST/DELETE /ops/stop and the approvals route, every call recorded */
function stopNode({ stopped = false, failPost = false } = {}) {
  const st = { stopped };
  const answer = () => (st.stopped ? { stopped: true, local: true, scope: "machine", by: "sam", at: STOPPED_AT, closed: 1 } : { stopped: false, local: true, scope: "machine" });
  return {
    st,
    fetch: fakeFetch({
      "GET /ops/stop": () => ({ status: 200, body: answer() }),
      "POST /ops/stop": () => {
        if (failPost) return { status: 500, body: { error: { message: "core down" } } };
        st.stopped = true;
        return { status: 200, body: answer() };
      },
      "DELETE /ops/stop": () => {
        st.stopped = false;
        return { status: 200, body: answer() };
      },
      [`POST ${APPROVALS_ROUTE}`]: () => ({ status: 200, body: { cancelled: 1 } }),
      "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
      "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    }),
  };
}

const posts = (f) => f.calls.filter((c) => c.method === "POST").map((c) => ({ url: c.url, body: c.body }));

/** the shared checks of a Stop click: one /ops/stop, then the approvals, nothing aimed at a mission or another machine */
async function checkStopClick(d, f) {
  const estop = d.stopSlot.querySelector("#estop");
  assert.ok(estop, "Stop button #estop is drawn into the slot");
  assert.ok(estop.classList.contains("stop-btn"));
  assert.equal(estop.getAttribute("title"), "Stop this machine at once");
  assert.equal(estop.getAttribute("aria-label"), "Stop this machine at once");
  assert.equal(estop.querySelector(".stop-label").textContent, "Stop");
  assert.equal(d.stopBanner.hidden, true, "nothing stopped yet");
  estop.click();
  await flush(10);
  assert.deepEqual(posts(f), [
    { url: "/ops/stop", body: { kill_inflight: true } },
    { url: APPROVALS_ROUTE, body: { decision: "cancel", all: true } },
  ]);
  assert.equal(f.calls.filter((c) => c.method === "POST" && c.url === "/ops/stop").length, 1, "exactly one /ops/stop per click");
  assert.equal(f.calls.some((c) => /\/mission\/api\/[^/]+\/stop/.test(c.url)), false, "never a mission stop route");
  assert.equal(f.calls.some((c) => /\/(nodes?|fleet|machines)\b/.test(c.url)), false, "never a node or fleet route");
  assert.equal(d.stopBanner.hidden, false);
  assert.ok(d.stopBanner.classList.contains("is-stopped"));
  assert.equal(d.stopBanner.querySelector(".stop-banner-title").textContent, `Stopped on this machine at ${localHHMM(STOPPED_AT)}`);
  assert.match(d.stopBanner.querySelector(".stop-banner-sub").textContent, /Other machines keep running/);
  assert.equal(d.stopBanner.querySelector(".stop-resume-btn").textContent, "Resume");
  assert.equal(d.stopBanner.querySelector(".stop-all-btn"), null, "'Stop everything too' is not on a minion");
  assert.equal(estop.disabled, true);
  assert.equal(estop.querySelector(".stop-label").textContent, "Stopped");
  return estop;
}

/** Resume: the question, Cancel and Escape keep the stop, Confirm sends DELETE and clears it */
async function checkResume(d, f, estop) {
  const resume = () => d.stopBanner.querySelector(".stop-resume-btn");
  resume().click();
  assert.equal(d.stopOverlay.hidden, false, "the Resume question opens");
  assert.equal(d.stopOverlay.querySelector(".stop-modal-title").textContent, "Resume this machine?");
  assert.equal(d.stopOverlay.querySelector(".stop-cancel-btn").textContent, "Cancel");
  assert.equal(d.stopOverlay.querySelector(".stop-confirm-resume-btn").textContent, "Resume");
  d.stopOverlay.querySelector(".stop-cancel-btn").click();
  await flush();
  assert.equal(d.stopOverlay.hidden, true, "Cancel closes the question");
  assert.equal(d.stopBanner.hidden, false, "and the banner stays");
  resume().click();
  assert.equal(d.stopOverlay.hidden, false);
  d.doc.dispatchDoc("keydown", { key: "Escape" });
  await flush();
  assert.equal(d.stopOverlay.hidden, true, "Escape closes the question");
  assert.equal(d.stopBanner.hidden, false);
  assert.equal(f.calls.some((c) => c.method === "DELETE"), false, "nothing resumed yet");
  resume().click();
  d.stopOverlay.querySelector(".stop-confirm-resume-btn").click();
  await flush(10);
  assert.equal(f.calls.filter((c) => c.method === "DELETE" && c.url === "/ops/stop").length, 1);
  assert.equal(d.stopBanner.hidden, true, "resumed: the banner goes");
  assert.equal(d.stopOverlay.hidden, true);
  assert.equal(estop.disabled, false);
  assert.equal(estop.querySelector(".stop-label").textContent, "Stop");
}

test("Stop stops this machine only: mountMinionStop - one /ops/stop {kill_inflight:true}, then the approvals are closed, banner and button say so", async () => {
  const d = makeDom();
  const node = stopNode();
  const stop = mountMinionStop(d.doc, { slot: d.stopSlot, banner: d.stopBanner, overlay: d.stopOverlay, fetch: node.fetch, setTimer: () => null, clearTimer: () => {}, autoRefresh: false });
  assert.ok(stop.controller, "the handle exposes the controller");
  assert.equal(typeof stop.destroy, "function");
  await checkStopClick(d, node.fetch);
  stop.destroy();
});

test("Stop stops this machine only: Resume asks first, Cancel and Escape keep it stopped, Confirm sends DELETE /ops/stop (mountMinionStop)", async () => {
  const d = makeDom();
  const node = stopNode();
  const stop = mountMinionStop(d.doc, { slot: d.stopSlot, banner: d.stopBanner, overlay: d.stopOverlay, fetch: node.fetch, setTimer: () => null, clearTimer: () => {}, autoRefresh: false });
  const estop = await checkStopClick(d, node.fetch);
  await checkResume(d, node.fetch, estop);
  assert.equal(node.st.stopped, false);
  stop.destroy();
});

test("Stop stops this machine only: through mountMinionOperate the Stop button, the banner and Resume work the same", async () => {
  const d = makeDom();
  const node = stopNode();
  const page = mountMinionOperate({ doc: d.doc, fetch: node.fetch, pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page.ready;
  await flush();
  node.fetch.calls.length = 0;
  const estop = await checkStopClick(d, node.fetch);
  await checkResume(d, node.fetch, estop);
  assert.equal(typeof page.stop, "object", "the handle carries the Stop");
  page.close();
});

test("Stop stops this machine only: a stopped machine shows the banner at load (GET /ops/stop), a running one keeps it hidden", async () => {
  const d = makeDom();
  const node = stopNode({ stopped: true });
  const page = mountMinionOperate({ doc: d.doc, fetch: node.fetch, pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page.ready;
  await flush(10);
  assert.ok(node.fetch.calls.some((c) => c.method === "GET" && c.url === "/ops/stop"));
  assert.equal(d.stopBanner.hidden, false);
  assert.equal(d.stopBanner.querySelector(".stop-banner-title").textContent, `Stopped on this machine at ${localHHMM(STOPPED_AT)}`);
  assert.equal(d.stopSlot.querySelector("#estop").disabled, true);
  assert.equal(d.stopBanner.querySelector(".stop-all-btn"), null);
  assert.deepEqual(posts(node.fetch), [], "looking at the state posts nothing");
  page.close();

  const d2 = makeDom();
  const running = stopNode({ stopped: false });
  const page2 = mountMinionOperate({ doc: d2.doc, fetch: running.fetch, pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page2.ready;
  await flush(10);
  assert.equal(d2.stopBanner.hidden, true);
  assert.equal(d2.stopSlot.querySelector("#estop").disabled, false);
  page2.close();
});

test("Stop stops this machine only: a failed Stop (500 core down) shows the error in the banner and leaves Stop pressable", async () => {
  const d = makeDom();
  const node = stopNode({ failPost: true });
  const page = mountMinionOperate({ doc: d.doc, fetch: node.fetch, pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page.ready;
  await flush();
  d.stopSlot.querySelector("#estop").click();
  await flush(10);
  const err = d.stopBanner.querySelector(".stop-banner-error");
  assert.ok(err, "an error row");
  assert.match(err.textContent, /core down/);
  assert.equal(d.stopSlot.querySelector("#estop").disabled, false);
  assert.equal(d.stopBanner.querySelector(".stop-all-btn"), null);
  assert.equal(node.st.stopped, false);
  page.close();
});

test("Stop stops this machine only: with pollMs 0 a stopped machine starts no Stop poll timer", async () => {
  const d = makeDom();
  const node = stopNode({ stopped: true });
  const timers = [];
  const page = mountMinionOperate({ doc: d.doc, fetch: node.fetch, pollMs: 0, stopSetTimer: (fn, ms) => (timers.push(ms), null), mountAssist: () => ({ close() {} }) });
  await page.ready;
  await flush(10);
  assert.equal(d.stopBanner.hidden, false, "it is stopped");
  assert.deepEqual(timers, [], "pollMs 0 turns the Stop poll off too");
  page.close();
});

test("K4: minion page shows #estop in #minion-stop-slot whenever the picked mission is running or blocked, and labels stopped missions 'stopped'", async () => {
  const d = makeDom();
  for (const tag of ["div", "div"]) {
    void tag;
  }
  const add = (tag, id, parent = d.doc.body, hidden = false) => {
    const el = d.doc.createElement(tag);
    el.id = id;
    el.hidden = hidden;
    parent.appendChild(el);
    return el;
  };
  const select = add("div", "mission-select");
  add("button", "mission-picker", select);
  add("span", "mission-select-name", select);
  add("div", "mission-list", d.doc.body, true);
  const missions = [
    { mission_id: "m-run", name: "Run flights", state: "running" },
    { mission_id: "m-app", name: "Wait approval", state: "blocked" },
    { mission_id: "m-stop", name: "Stopped flights", state: "failed", stopped: true, state_reason: "stopped by cheng: stopped" },
  ];
  const f = fakeFetch({
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/flow": () => ({ status: 200, body: { login: "cheng", join: { state: "joined", overlord: "ov" } } }),
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", node_name: "effibit01", panes: [] } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null, mountAssist: () => ({ close() {} }) });
  await page.ready;
  await flush();

  for (let i = 1; i <= 3; i++) {
    d.doc.getElementById(`minion-opt-${i}`).click();
    const estop = d.stopSlot.querySelector("#estop");
    assert.ok(estop && !estop.hidden && !estop.disabled, `estop visible and enabled on minion page for row ${i}`);
  }
  const stopPill = d.doc.getElementById("minion-opt-3").querySelector(".mission-row-pill");
  assert.equal(stopPill.textContent, "stopped", "stopped mission pill reads stopped, not failed");
  page.close();
});

// ---- R198-D: unified canvas source picker, embedded Tasks & calls-only Terminal, and #canvas-now ----

function makeD198MinionDom(doc = makeDoc()) {
  const d = makeDom(doc);
  const add = (tag, id, cls = "", parent = doc.body) => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    parent.appendChild(el);
    return el;
  };
  d.canvasMain = add("section", "canvas-main", "card panel canvas-panel");
  d.sourceSelect = add("div", "canvas-source-select", "canvas-source-select", d.canvasMain);
  d.sourceBtn = add("button", "canvas-source-btn", "canvas-source-btn", d.sourceSelect);
  d.sourceBtn.type = "button";
  d.sourceBtn.setAttribute("aria-haspopup", "listbox");
  d.sourceBtn.setAttribute("aria-expanded", "false");
  d.sourceBtn.setAttribute("aria-controls", "canvas-source-list");
  d.sourceLabel = add("span", "canvas-source-label", "canvas-source-label", d.sourceBtn);
  d.sourceList = add("div", "canvas-source-list", "canvas-source-list card", d.sourceSelect);
  d.sourceList.setAttribute("role", "listbox");
  d.sourceList.hidden = true;
  d.canvasMain.appendChild(d.picker);

  d.canvasView = add("div", "canvas-view-main", "canvas-view", d.canvasMain);
  d.frame.hidden = true;
  d.canvasView.appendChild(d.frame);
  d.canvasView.appendChild(d.canvasEmpty);

  d.canvasTasks = add("div", "canvas-tasks", "canvas-tasks", d.canvasView);
  d.canvasTasks.hidden = true;
  d.canvasTasks.append(d.count, d.list, d.older, d.empty);

  d.canvasTerminal = add("div", "canvas-terminal", "canvas-terminal", d.canvasView);
  d.canvasTerminal.hidden = true;

  d.canvasNow = add("p", "canvas-now", "canvas-now", d.canvasMain);
  return d;
}

test("R198-D: minion-operate.html has #canvas-source-btn, #canvas-source-list, #canvas-tasks, #canvas-terminal, #canvas-now and no #tasks-panel", () => {
  const html = read("minion-operate.html");
  assert.match(html, /id="canvas-source-btn"/);
  assert.match(html, /id="canvas-source-list"[^>]*role="listbox"/);
  assert.match(html, /id="canvas-tasks"/);
  assert.match(html, /id="canvas-terminal"/);
  assert.match(html, /id="canvas-now"/);
  assert.doesNotMatch(html, /id="tasks-panel"/);
  assert.doesNotMatch(html, /id="terminal-slot"/);
  assert.doesNotMatch(html, /id="terminal-panel"/);
});

test("R198-D: minion source picker lists this machine's panes/tabs + Terminal + Assigned tasks (no Plan)", async () => {
  const d = makeD198MinionDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m1", name: "Watch logs", state: "running" }] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({
      status: 200,
      body: {
        node_id: "n-1",
        node_name: "effibit01",
        panes: [
          { pane_id: "p1", node_id: "n-1", title: "Grafana", url: "http://127.0.0.1:3000/" },
          { pane_id: "x-1", node_id: "n-1", title: "Inbox", source: "browser_ext" },
        ],
      },
    }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;

  d.sourceBtn.click();
  assert.equal(d.sourceList.hidden, false);
  const options = d.sourceList.querySelectorAll('[role="option"]');
  const keys = options.map((o) => o.dataset?.key || o.getAttribute("data-key") || "");
  assert.ok(keys.includes("n-1\0p1"));
  assert.ok(keys.includes("n-1\0x-1"));
  assert.ok(keys.includes("src:terminal:n-1"));
  assert.ok(keys.includes("src:tasks"));
  assert.equal(keys.includes("src:plan"), false, "minion picker has no Plan");
  page.close();
});

test("R198-D: picking Terminal on minion shows #canvas-terminal (callsOnly) and hides #canvas-frame and #canvas-tasks", async () => {
  const d = makeD198MinionDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({
      status: 200,
      body: { node_id: "n-1", node_name: "effibit01", panes: [{ pane_id: "p1", node_id: "n-1", title: "Grafana" }] },
    }),
    "GET /mission/api/terminal/calls?lite=1": () => ({
      status: 200,
      body: {
        calls: [
          { call_id: "c1", node: "n-1", agent: "worker", tool: "bash", args_summary: "ls", state: "ok", excerpt: "ok", at: "2026-12-11T10:00:00Z", seq: 1 },
        ],
      },
    }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;

  d.sourceBtn.click();
  const termOpt = d.sourceList.querySelectorAll('[role="option"]').find((o) => (o.dataset?.key || o.getAttribute("data-key")) === "src:terminal:n-1");
  assert.ok(termOpt);
  termOpt.click();
  await flush(15);

  assert.equal(d.canvasTerminal.hidden, false);
  assert.equal(d.frame.hidden, true);
  assert.equal(d.canvasEmpty.hidden, true);
  assert.equal(d.canvasTasks.hidden, true);
  assert.equal(d.canvasTerminal.querySelector(".term-form")?.hidden, true, "callsOnly hides the command form");
  assert.ok(d.canvasTerminal.querySelectorAll(".term-call").length >= 1, "tool calls render inside #canvas-terminal");
  page.close();
});

test("R198-D: picking Assigned tasks on minion shows #canvas-tasks and hides #canvas-frame and #canvas-terminal", async () => {
  const d = makeD198MinionDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m1", name: "Watch logs", state: "running" }] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({
      status: 200,
      body: { node_id: "n-1", node_name: "effibit01", panes: [{ pane_id: "p1", node_id: "n-1", title: "Grafana" }] },
    }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;

  d.sourceBtn.click();
  const tasksOpt = d.sourceList.querySelectorAll('[role="option"]').find((o) => (o.dataset?.key || o.getAttribute("data-key")) === "src:tasks");
  assert.ok(tasksOpt);
  tasksOpt.click();
  await flush(15);

  assert.equal(d.canvasTasks.hidden, false);
  assert.equal(d.frame.hidden, true);
  assert.equal(d.canvasEmpty.hidden, true);
  assert.equal(d.canvasTerminal.hidden, true);
  assert.equal(d.list.querySelectorAll(".task-card").length, 3);
  page.close();
});

test("R198-D: #canvas-now shows a one-line feed under the canvas for running, stopped, and idle states", async () => {
  const d = makeD198MinionDom();
  let stopped = false;
  let tasks = [{ task_id: "t-run-1", title: "Build the report", state: "running" }];
  const f = fakeFetch({
    "GET /ops/stop": () => ({ status: 200, body: { stopped } }),
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", node_name: "effibit01", panes: [] } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;

  assert.match(d.canvasNow.textContent, /Build the report/);
  assert.doesNotMatch(d.canvasNow.textContent, /t-run-1/);

  tasks = [];
  await page.refresh();
  assert.match(d.canvasNow.textContent, /idle|ready|online|no active/i);

  stopped = true;
  await page.stop.controller.refresh();
  assert.match(d.canvasNow.textContent, /stopped/i);
  page.close();
});

// ===== merged from static/minion_r196.test.mjs =====
{
// v1.1.1 D20 (R196) + R198-E: the mission chat of a minion lives in Agent Chat's Talk to, not in a per-task link.
// Each assigned task names its mission in plain words (never an id) and carries no "Mission chat" button; Talk to lists the
// machine's own chat and one entry per open mission (GET /mission/api/assist/talk), and picking one reads GET /mission/api/assist?mission_id=<id>.
// Run by the static glob in package.json.
function makeDom() {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  return { doc, list: add("ul", "tasks-list"), empty: add("p", "tasks-empty"), count: add("span", "tasks-count"), assistSlot: add("div", "assist-slot") };
}

const TASKS = [
  { task_id: "ta", title: "Open the map", state: "running", mission_id: "m-a" },
  { task_id: "tb", title: "Open the order list", state: "running", mission_id: "m-b" },
  { task_id: "tc", title: "Old job", state: "done" },
];

test("each task names its mission in words, has no Mission chat button and no id; a new mission shows on the next poll", async () => {
  const d = makeDom();
  let missions = [{ mission_id: "m-a", name: "Find flights", state: "running" }];
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, mountAssist: () => ({ close() {} }), pollMs: 0 });
  await page.ready;
  let cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[0].textContent, /Mission: Find flights/);
  assert.equal(cards[0].querySelector(".task-mission-chat"), null, "the mission chat is in Talk to, not a task button");
  assert.equal(d.list.querySelectorAll(".task-mission-chat").length, 0);
  assert.doesNotMatch(d.list.textContent, /Mission chat/);
  for (const c of cards) assert.doesNotMatch(c.textContent, /\bm-[ab]\b|\bt[abc]\b/, "no raw id on a card");
  assert.doesNotMatch(cards[0].textContent, /m-a/);
  // a task without a mission names none
  assert.doesNotMatch(cards[2].textContent, /Mission/);

  missions = [...missions, { mission_id: "m-b", name: "Order paper", state: "running" }];
  await page.refresh();
  cards = d.list.querySelectorAll(".task-card");
  assert.match(cards[1].textContent, /Mission: Order paper/);
  assert.deepEqual(page.state().missions.map((m) => m.name), ["Find flights", "Order paper"]);
  assert.equal("openMissionChat" in page, false, "the page handle has no per-task chat opener");
  assert.equal("chatMission" in page.state(), false);
  page.close();
});

test("the mission chat exists in Agent Chat's Talk to: the mission is listed by name and picking it reads that mission's chat", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  const gets = [];
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => body });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist/talk")) {
      return reply(200, {
        talk: [
          { kind: "overlord", name: "This machine" },
          { kind: "mission", name: "Find flights", mission_id: "m-a", state: "running" },
        ],
        targets: [],
        offline: [],
      });
    }
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      gets.push(url);
      return reply(200, { messages: [], session_id: "s1", live: true });
    }
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  const p = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0, idlePollMs: 60_000 });
  try {
    await p.ready;
    await waitFor(() => !!host.querySelector(".at-select"));
    const sel = host.querySelector(".at-select");
    const opts = sel.querySelectorAll("option");
    assert.deepEqual(opts.map((o) => o.textContent), ["This machine", "Find flights"]);
    for (const o of opts) assert.doesNotMatch(o.textContent, /m-a|mission:/);
    sel.value = "mission:m-a";
    sel.dispatch("change");
    await waitFor(() => gets.some((u) => new URL(u, "http://x").searchParams.get("mission_id") === "m-a"));
  } finally {
    p.close();
  }
});

test("minion-operate.mjs keeps no Mission chat button and hands Agent Chat its slot", async () => {
  const src = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /task-mission-chat|Mission chat/);
  const d = makeDom();
  let mounted;
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: fakeFetch({}),
    pollMs: 0,
    mountAssist: (el, o) => ((mounted = { el, o }), { close() {} }),
  });
  await page.ready;
  assert.equal(mounted.el, d.assistSlot);
  assert.equal(mounted.o.screen, "operate");
  page.close();
});

test("a node without the missions route keeps the task list, and says the mission name is not known yet instead of showing an id", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Mission: name not known yet/);
  assert.doesNotMatch(cards[0].textContent, /m-a/);
  page.close();
});

test("K11: minion page: a pane a mission opened shows in the pull-down when that mission is selected, and owner panes stay under the machine", async () => {
  const d = makeDom();
  const missionPicker = d.doc.createElement("button");
  missionPicker.id = "mission-picker";
  d.doc.body.appendChild(missionPicker);
  const missionList = d.doc.createElement("div");
  missionList.id = "mission-list";
  d.doc.body.appendChild(missionList);
  const panePicker = d.doc.createElement("select");
  panePicker.id = "pane-picker";
  d.doc.body.appendChild(panePicker);
  const panes = [
    { pane_id: "p-m1", title: "Mission Pane", url: "https://example.com/m1", opened_by: "mission", opened_at: "2026-12-14T10:00:00Z", mission_id: "m-a", lease: { state: "agent", holder: "w1" } },
    { pane_id: "p-own", title: "Owner Pane", url: "https://example.com/own", opened_by: "owner", opened_at: "2026-12-14T09:00:00Z", lease: { state: "human", holder: "owner" } },
  ];
  const f = fakeFetch({
    "GET /mission/api/minion/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m-a", name: "Alpha", state: "running" }] } }),
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { panes } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await page.ready;
  d.doc.getElementById("minion-opt-1").click();
  const picker = d.doc.getElementById("pane-picker");
  const missionOpts = picker.querySelectorAll("option").map((o) => o.value);
  assert.ok(missionOpts.some((v) => v.includes("p-m1")), "mission pane should appear in pull-down under its mission");
  assert.ok(!missionOpts.some((v) => v.includes("p-own")), "owner pane should not appear under mission");
  d.doc.getElementById("minion-opt-0").click();
  const machineOpts = picker.querySelectorAll("option").map((o) => o.value);
  assert.ok(machineOpts.some((v) => v.includes("p-own")), "owner pane should appear under machine");
  assert.ok(!machineOpts.some((v) => v.includes("p-m1")), "mission pane should not appear under machine");
  page.close();
});
}

test("K15: the chat's 'show my skills' mounts the learned skills list here, only then, and starts no watch", async () => {
  const d = makeDom();
  const slot = d.doc.createElement("span");
  slot.id = "learn-slot";
  d.doc.body.appendChild(slot);
  d.doc.dispatchEvent = (ev) => d.doc.dispatchDoc(ev.type, { detail: ev.detail });
  const f = fakeFetch({
    "GET /mission/api/learn/skills": () => ({ status: 200, body: { skills: [{ id: "s1", title: "God's Eye View: clouds", name: "clouds", app: { name: "God's Eye View" }, steps: 2 }] } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, stopSetTimer: () => null });
  await page.ready;
  assert.equal(f.calls.some((c) => c.url.includes("/learn/")), false, "nothing loads before the chat asks");
  const actions = createPageActions({ doc: d.doc, find: (sel) => d.doc.body.querySelector(sel) });
  const r = await actions.run("learn_list");
  assert.deepEqual(r, { state: "done", said: "1 learned skill to review: 1 in God's Eye View. The list is open." });
  assert.equal(d.doc.body.querySelector(".learn-panel").hidden, false);
  assert.equal(d.doc.body.querySelector(".learn-toggle").hidden, true, "no Watch/Learn button appears");
  assert.equal(d.doc.body.querySelectorAll(".learn-item").length, 1);
  assert.equal(f.calls.some((c) => c.method === "POST" && c.url.includes("/learn/")), false, "nothing started");
  await actions.run("learn_list");
  assert.equal(d.doc.body.querySelectorAll(".learn-panel").length, 1, "mounted once");
  page.close();
});

test("K15: minion-operate.html has the slot the list opens in", () => {
  assert.match(read("minion-operate.html"), /<span id="learn-slot" class="learn-slot" hidden><\/span>/);
});
