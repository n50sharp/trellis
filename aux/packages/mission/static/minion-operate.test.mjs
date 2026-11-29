// Minion Operation page tests (T218), DOM-free; run through src/minionui/static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { FLOW_STEPS, mountFlowNav } from "../src/minionui/flow-nav.mjs";
import { embedHref, localOpenAppFetch, mountMinionOperate, paneKey, paneLabel, taskStateLabel } from "./minion-operate.mjs";

function makeDom() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  const d = {
    doc,
    linkState: add("span", "link-state"),
    login: add("span", "owner-login"),
    menuBtn: add("button", "menu-btn"),
    menu: add("nav", "menu"),
    menuConnectBrowserBtn: add("button", "menu-connect-browser-btn"),
    resetBtn: add("button", "reset-btn"),
    list: add("ul", "tasks-list"),
    empty: add("p", "tasks-empty"),
    count: add("span", "tasks-count"),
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
    openSlot: add("span", "open-app-slot"),
    appName: add("input", "open-app-name"),
  };
  d.menu.hidden = true;
  d.dialog.hidden = true;
  d.browserBackdrop.hidden = true;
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
    return { ok: out.status < 400, status: out.status, json: async () => out.body };
  };
  fn.calls = calls;
  return fn;
}

const FLOW = { login: "sam", step: "operate", setup_complete: true, join: { state: "joined", overlord: "overlord-1" } };

test("lists the assigned tasks with their state, and nothing of the overlord's board", async () => {
  const d = makeDom();
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: TASKS } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, navigate: () => {}, pollMs: 0 });
  await page.ready;
  const cards = d.list.querySelectorAll(".task-card");
  assert.equal(cards.length, 3);
  assert.match(cards[0].textContent, /Build the report/);
  assert.match(cards[0].textContent, /Working/);
  assert.match(cards[0].textContent, /mission m1/);
  assert.match(cards[1].textContent, /Done/);
  assert.match(cards[2].textContent, /Blocked/);
  assert.equal(d.count.textContent, "3");
  assert.equal(d.empty.hidden, true);
  assert.equal(d.linkState.textContent, "Joined · overlord-1");
  assert.equal(d.login.textContent, "sam");
  assert.equal(d.doc.body.all().some((e) => e.innerHTMLWrites > 0), false);
});

test("no tasks: the empty line shows", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  assert.equal(d.empty.hidden, false);
  assert.equal(d.count.textContent, "0");
});

test("the Agent Chat mounts into its slot for the operate screen", async () => {
  const d = makeDom();
  let mounted;
  const f = fakeFetch({});
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    mountAssist: (el, o) => {
      mounted = { el, o };
      return { close() {} };
    },
  });
  await page.ready;
  assert.equal(mounted.el, d.assistSlot);
  assert.equal(mounted.o.screen, "operate");
  assert.equal(mounted.o.apiBase, "/mission/api");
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

test("minion-operate.html: ember theme, assist-panel.css, no plan board, team or fleet controls", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /theme\/ember\.css/);
  assert.match(html, /assist-panel\.css/);
  assert.match(html, /Agent Chat/);
  assert.match(html, /Main Canvas/);
  assert.match(html, /id="pane-picker"/);
  assert.match(html, /id="open-app-slot"/);
  assert.match(html, /<iframe id="canvas-frame"/);
  assert.match(html, /id="menu-connect-browser-btn"[^>]*>\s*Connect my browser\.\.\./);
  assert.match(html, /href="\/get\/trellis-browser-ext\.zip"/);
  assert.match(html, /Reset setup/);
  assert.match(html, /Owner and AI/);
  assert.doesNotMatch(html, /Mission Plan|Plan &amp; approvals|new-mission|Terminal/i);
  assert.doesNotMatch(readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8"), /innerHTML/);
  assert.doesNotMatch(readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8"), /url\(|#[0-9a-f]{3,6}\b/i);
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
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: state.panes } }),
    "POST /mission/api/minion/open-app": () => ({ status: 200, body: { pane_id: "p9", node_id: "n-1", url: "http://127.0.0.1:9/", title: "Nine" } }),
    "POST /mission/api/minion/close-app": () => ({ status: 200, body: { pane_id: "p3" } }),
  });
}

test("the picker lists every pane on this machine with who opened it, and the newest shows in the canvas", async () => {
  const d = makeDom();
  const f = canvasFetch({ panes: PANES });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  const opts = d.picker.querySelectorAll("option");
  assert.deepEqual(opts.map((o) => o.value), ["", "n-1\0p3", "n-1\0p2", "n-1\0p1"]);
  assert.match(opts[1].textContent, /My app · http:\/\/127\.0\.0\.1:5000\/ · by owner/);
  assert.match(opts[2].textContent, /by overlord/);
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

test("Open app... mounts open-app.mjs on a local adapter: this machine only, the address (and name) goes to the local open-app", async () => {
  const d = makeDom();
  const state = { panes: PANES };
  const f = canvasFetch(state);
  let mounted;
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    mountOpenApp: (doc, slot, o) => {
      mounted = { slot, o, closable: null };
      return { setClosable: (on) => (mounted.closable = on), close() {} };
    },
  });
  await page.ready;
  assert.equal(mounted.slot, d.openSlot);
  assert.equal(mounted.o.getMissionId(), "local");
  // one machine, this one
  const machines = await (await mounted.o.fetch("/mission/api/machines")).json();
  assert.deepEqual(machines.machines.map((m) => [m.node_id, m.online]), [["n-1", true]]);
  assert.equal((await (await mounted.o.fetch("/mission/api/missions/local/open-app?node_id=n-1")).json()).open, true);
  d.appName.value = "Nine";
  const out = await mounted.o.fetch("/mission/api/missions/local/open-app", { method: "POST", body: JSON.stringify({ node_id: "n-1", url: "http://127.0.0.1:9/", canvas: "main" }) });
  assert.equal(out.ok, true);
  const post = f.calls.find((c) => c.method === "POST" && c.url === "/mission/api/minion/open-app");
  assert.deepEqual(post.body, { url: "http://127.0.0.1:9/", title: "Nine" });
  // opened: the new pane is selected at once; owner panes are closable, the overlord's are not
  state.panes = [{ pane_id: "p9", node_id: "n-1", title: "Nine", url: "http://127.0.0.1:9/", opened_by: "owner" }, ...PANES];
  await mounted.o.onOpened({ pane_id: "p9", node_id: "n-1" });
  assert.equal(page.state().selected, "n-1\0p9");
  assert.equal(mounted.closable, true);
  d.picker.value = "n-1\0p2"; // the overlord's pane: no Close app
  d.picker.dispatch("change");
  assert.equal(mounted.closable, false);
  d.picker.value = "n-1\0p3";
  d.picker.dispatch("change");
  assert.equal(mounted.closable, true);
  await mounted.o.onClose();
  assert.ok(f.calls.some((c) => c.url === "/mission/api/minion/close-app" && c.body.pane_id === "p3"));
});

test("helpers: pane key, embed href, label and the local open-app fetch passes other calls through", async () => {
  assert.equal(paneKey({ node_id: "n", pane_id: "p" }), "n\0p");
  assert.equal(paneKey({}), "");
  assert.equal(embedHref(""), "");
  assert.equal(paneLabel({ pane_id: "p", title: "T", url: "http://a/", opened_by: "overlord" }), "T · http://a/ · by overlord");
  const seen = [];
  const f = localOpenAppFetch(async (u) => (seen.push(u), { ok: true }), () => "n", () => "");
  await f("/mission/api/other");
  assert.deepEqual(seen, ["/mission/api/other"]);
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

test("existing Main Canvas picker shows attached browser_ext panes from /mission/api/minion/panes and keeps them non-closable", async () => {
  const d = makeDom();
  let closable = null;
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
    mountOpenApp: () => ({ setClosable: (on) => (closable = on), close() {} }),
  });
  await page.ready;
  const opts = d.picker.querySelectorAll("option");
  assert.equal(opts.length, 2);
  assert.equal(opts[0].value, "");
  assert.equal(opts[1].value, "n-1\0x-42-112233");
  assert.match(opts[1].textContent, /Inbox · https:\/\/mail\.example\/ · browser_ext/);
  assert.equal(d.picker.value, "n-1\0x-42-112233");
  assert.equal(closable, false);
  assert.equal(d.frame.getAttribute("src"), "/canvas/?pane=n-1%00x-42-112233&embed=1");
  page.close();
});

test("minion pages are titled Trellis minion beta (owner 27 Nov)", () => {
  for (const name of ["minion-operate.html", "join.html"]) {
    const html = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.match(html, /<title>Trellis minion beta · /, name);
    assert.match(html, /<h1>Trellis minion beta<span>\.<\/span><\/h1>/, name);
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
    mountOpenApp: () => ({ setClosable() {}, close() {} }),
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

test("R34: minion-operate.html menu has Restart agents and Restart Trellis with confirm dialog and reconnect", async () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /id="menu-restart-aux-btn"/);
  assert.match(html, /id="menu-restart-all-btn"/);
  assert.match(html, /Restart agents/);
  assert.match(html, /Restart Trellis/);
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
    mountOpenApp: () => ({ setClosable() {}, close() {} }),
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
  assert.match(title.textContent, /Restart Trellis/);

  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reconnected, true);
  assert.deepEqual(f.calls.find((c) => c.method === "POST" && c.url === "/ops/restart")?.body, { target: "all" });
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

test("R46: minion-operate.css stretches Main Canvas card to full row height like Agent Chat while keeping 16:9 canvas-view scroll (R37)", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*align-items:\s*stretch/s);
  assert.match(css, /\.canvas-panel\s*\{[^}]*height:\s*100%/s);
  assert.match(css, /\.canvas-panel\s*\{[^}]*align-self:\s*stretch/s);
  assert.match(css, /\.canvas-view\s*\{[^}]*flex:\s*1/s);
  assert.match(css, /\.canvas-view\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*height:\s*auto/s);
});

test("D22: minion-operate.css keeps html/body/shell definite height chain and spans Main Canvas + Agent Chat full height even when Terminal is injected", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  // Definite height chain: html/body 100% -> body 100vh flex column -> .operate-shell flex:1 min-height:0
  assert.match(css, /html,\s*body\s*\{[^}]*height:\s*100%/s);
  assert.match(css, /body\s*\{[^}]*height:\s*100vh[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-auto-rows:\s*minmax\(0,\s*1fr\)/s);

  // When R38 injects #terminal-panel as 4th child of .operate-shell, Tasks + Terminal share col 1 (2 bounded 1fr rows)
  // while Main Canvas (col 2) and Agent Chat (col 3) span grid-row: 1 / -1 so Terminal never squashes row 1.
  assert.match(css, /\.operate-shell:has\(>\s*\.terminal-panel\)\s*\{[^}]*grid-template-rows:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)/s);
  assert.match(css, /\.operate-shell:has\(>\s*\.terminal-panel\)\s*>\s*\.terminal-panel\s*\{[^}]*grid-column:\s*1[^}]*grid-row:\s*2[^}]*min-height:\s*0/s);
  assert.match(css, /\.operate-shell:has\(>\s*\.terminal-panel\)\s*>\s*\.terminal-panel\s*>\s*\.terminal-slot[^{]*\{[^}]*display:\s*flex[^}]*flex-direction:\s*column[^}]*flex:\s*1[^}]*min-height:\s*0/s);
  assert.match(css, /\.terminal-slot\s*>\s*\.term-root\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/s);
  assert.match(css, /\.operate-shell:has\(>\s*\.terminal-panel\)\s*>\s*\.canvas-panel\s*\{[^}]*grid-column:\s*2[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-shell:has\(>\s*\.terminal-panel\)\s*>\s*\.assist-panel\s*\{[^}]*grid-column:\s*3[^}]*grid-row:\s*1\s*\/\s*-1/s);
});

test("R58: Menu stays secondary, .btn-primary and .btn:disabled rules exist, and canvas inputs match small button height", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  const menuMatch = html.match(/<button[^>]*id="menu-btn"[^>]*>/);
  assert.ok(menuMatch, "#menu-btn exists in minion-operate.html");
  assert.match(menuMatch[0], /class="[^"]*\bbtn\b[^"]*\bbtn-small\b[^"]*"/);
  assert.doesNotMatch(menuMatch[0], /\bbtn-primary\b/);

  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /\.btn-primary\s*\{[^}]*background:\s*var\(--grad-btn\)[^}]*border-color:\s*var\(--accent\)[^}]*color:\s*var\(--text\)/s);
  assert.match(css, /\.btn:disabled\s*\{[^}]*opacity:\s*0?\.45[^}]*cursor:\s*not-allowed/s);
  assert.match(css, /\.btn:disabled:hover\s*\{[^}]*border-color:\s*var\(--border-2\)/s);
  assert.match(css, /\.canvas-controls\s+select,\s*\.canvas-controls\s+input\s*\{[^}]*font-size:\s*13px[^}]*padding:\s*4px\s+10px/s);
});
