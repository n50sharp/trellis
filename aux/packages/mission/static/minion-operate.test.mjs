// Minion Operation page tests (T218), DOM-free; run through src/minionui/static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { FLOW_STEPS, mountFlowNav } from "../src/minionui/flow-nav.mjs";
import { mountLearn } from "./learn.mjs";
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
    clearBtn: add("button", "tasks-clear"),
    older: add("button", "tasks-older"),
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
    learnSlot: add("span", "learn-slot-main"),
    appName: add("input", "open-app-name"),
    modePill: add("span", "mode-pill"),
  };
  d.modePill.hidden = true;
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
  assert.doesNotMatch(html, /Mission Plan|Plan &amp; approvals|new-mission/i);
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
  assert.match(opts[1].textContent, /My app · you/);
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
  // opened: the new pane is selected at once; R96: any pane on this machine (owner, overlord, mission) is closable
  state.panes = [{ pane_id: "p9", node_id: "n-1", title: "Nine", url: "http://127.0.0.1:9/", opened_by: "owner" }, ...PANES];
  await mounted.o.onOpened({ pane_id: "p9", node_id: "n-1" });
  assert.equal(page.state().selected, "n-1\0p9");
  assert.equal(mounted.closable, true);
  d.picker.value = "n-1\0p2"; // the overlord's pane: R96 shows Close app and posts close-app with p2
  d.picker.dispatch("change");
  assert.equal(mounted.closable, true);
  await mounted.o.onClose();
  assert.ok(f.calls.some((c) => c.url === "/mission/api/minion/close-app" && c.body.pane_id === "p2"));
  d.picker.value = "n-1\0p3";
  d.picker.dispatch("change");
  assert.equal(mounted.closable, true);
  await mounted.o.onClose();
  assert.ok(f.calls.some((c) => c.url === "/mission/api/minion/close-app" && c.body.pane_id === "p3"));
});

test("R81: minion adapter forwards desktop_app (no url) and onOpened adds no desktop pane to the picker", async () => {
  const d = makeDom();
  const state = { panes: PANES };
  const f = canvasFetch({
    ...state,
  });
  const baseFetch = async (url, init = {}) => {
    if ((init.method ?? "GET") === "POST" && url === "/mission/api/minion/open-app") {
      const b = JSON.parse(init.body || "{}");
      f.calls.push({ method: "POST", url, body: b });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pane_id: "desktop:7",
          node_id: "n-1",
          title: "Untitled - Notepad",
          desktop_app: b.desktop_app,
          window: { title: "Untitled - Notepad", process: "notepad.exe", pid: 7 },
        }),
      };
    }
    return f(url, init);
  };

  let mounted;
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: baseFetch,
    pollMs: 0,
    mountOpenApp: (doc, slot, o) => {
      mounted = { slot, o, closable: null };
      return { setClosable: (on) => (mounted.closable = on), close() {} };
    },
  });
  await page.ready;
  const prevSelected = page.state().selected;

  const res = await mounted.o.fetch("/mission/api/missions/local/open-app", {
    method: "POST",
    body: JSON.stringify({ node_id: "n-1", desktop_app: "notepad", canvas: "main" }),
  });
  assert.equal(res.ok, true);
  const post = f.calls.find((c) => c.method === "POST" && c.url === "/mission/api/minion/open-app");
  assert.deepEqual(post.body, { desktop_app: "notepad" });
  assert.equal("url" in post.body, false);

  await mounted.o.onOpened({
    pane_id: "desktop:7",
    node_id: "n-1",
    desktop_app: "notepad",
    title: "Untitled - Notepad",
    window: { title: "Untitled - Notepad", process: "notepad.exe", pid: 7 },
  });
  assert.equal(page.state().selected, prevSelected, "desktop start does not change the selected canvas pane");
  assert.equal(
    f.calls.some((c) => c.method === "POST" && c.url === "/mission/api/minion/canvas"),
    false,
    "desktop start does not share a desktop pane to the canvas",
  );
  const values = d.picker.querySelectorAll("option").map((o) => o.value);
  assert.equal(values.some((v) => v.includes("desktop:")), false, "picker has no desktop row");
});

test("helpers: pane key, embed href, label and the local open-app fetch passes other calls through", async () => {
  assert.equal(paneKey({ node_id: "n", pane_id: "p" }), "n\0p");
  assert.equal(paneKey({}), "");
  assert.equal(embedHref(""), "");
  assert.equal(paneLabel({ pane_id: "p", title: "T", url: "http://a/", opened_by: "overlord" }), "T · overlord");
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

test("D88: existing Main Canvas picker shows attached browser_ext panes from /mission/api/minion/panes and keeps them closable (detachable)", async () => {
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
  assert.match(opts[1].textContent, /Inbox · owner tab/); // R180
  assert.equal(d.picker.value, "n-1\0x-42-112233");
  assert.equal(closable, true);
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
    mountOpenApp: () => ({ setClosable() {}, close() {} }),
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

test("R46/R66: minion-operate.css keeps the 16:9 canvas-view scroll (R37) and the Main Canvas fills its nested-grid cell", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /\.canvas-view\s*\{[^}]*flex:\s*1/s);
  assert.match(css, /\.canvas-view\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*height:\s*auto/s);
  assert.match(css, /\.operate-left\s*>\s*#canvas-main\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
});

test("D22/R66/R192: html/body/shell keep a definite height chain; the shell is the 2-column grid (1fr + fixed chat) with 24px gap and padding", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(css, /html,\s*body\s*\{[^}]*height:\s*100%/s);
  assert.match(css, /body\s*\{[^}]*height:\s*100vh[^}]*display:\s*flex[^}]*flex-direction:\s*column/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*flex:\s*1[^}]*min-height:\s*0/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+var\(--chat-w,\s*420px\)/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(css, /\.operate-shell\s*\{[^}]*gap:\s*24px[^}]*padding:\s*24px/s);
  assert.match(css, /\.terminal-slot\s*>\s*\.term-root\s*\{[^}]*height:\s*100%[^}]*min-height:\s*0/s);
});

/** the R66/R192 grid contract, read from the page itself: two areas only, the right one is Agent Chat from row 1 to the last */
test("R66/R192: grid areas - LEFT column 1 holds the nested grid (1fr), RIGHT column 2 is #assist-panel alone (var(--chat-w, 420px)), rows 1 / -1", () => {
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(css, /#assist-panel\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-left\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-left\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^}]*gap:\s*24px/s);
  // the shell has exactly two direct children: .operate-left and #assist-panel
  const main = html.slice(html.indexOf('<main id="operate-root"'), html.indexOf("</main>"));
  const topLevel = [...main.matchAll(/\n {6}<(div|aside|section) ([^>]*)>/g)].map((m) => m[2]);
  assert.equal(topLevel.length, 2, `shell children: ${topLevel.join(" | ")}`);
  assert.match(topLevel[0], /class="operate-left"/);
  assert.match(topLevel[1], /id="assist-panel"/);
  // Main Canvas on top, then Terminal + Assigned tasks as the bottom row, all inside .operate-left
  const left = main.slice(0, main.indexOf('<aside id="assist-panel"'));
  for (const id of ["canvas-main", "terminal-panel", "tasks-panel"]) assert.ok(left.includes(`id="${id}"`), `${id} inside the left area`);
  assert.ok(left.indexOf('id="canvas-main"') < left.indexOf('id="terminal-panel"'));
  assert.ok(left.indexOf('id="terminal-panel"') < left.indexOf('id="tasks-panel"'));
  // mobile: one column below ~900px
  assert.match(css, /@media\s*\(max-width:\s*899px\)/);
  // the page keeps the shared startup picture: no bg-human / bg-shapes files are linked by the page
  assert.doesNotMatch(html + css, /bg-human|bg-shapes/);
  assert.match(html, /\.\/background\.css/);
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

function addPanels(d) {
  const { doc } = d;
  const mk = (tag, id, cls = "", parent = doc.body) => {
    const e = doc.createElement(tag);
    if (id) e.id = id;
    if (cls) e.className = cls;
    parent.appendChild(e);
    return e;
  };
  const left = mk("div", "", "operate-left");
  const strip = mk("div", "operate-minimized-strip", "minimized-strip", left);
  strip.hidden = true;
  const main = mk("section", "canvas-main", "card panel", left);
  const mainSlot = mk("span", "card-size-slot-main", "card-size-actions", main);
  const bottom = mk("div", "", "operate-bottom", left);
  const term = mk("section", "terminal-panel", "card panel terminal-panel", bottom);
  const termSlot = mk("div", "terminal-slot", "terminal-slot", term);
  const tasks = mk("section", "tasks-panel", "card panel tasks-panel", bottom);
  const tasksSlot = mk("span", "card-size-slot-tasks", "card-size-actions", tasks);
  const chat = mk("aside", "assist-panel", "card panel assist-panel");
  return { left, strip, main, mainSlot, bottom, term, termSlot, tasks, tasksSlot, chat };
}

test("R64: Main Canvas, Terminal and Assigned tasks get the overlord's minimize / maximize buttons (card-size.mjs); Agent Chat gets only a maximize (D35)", async () => {
  const d = makeDom();
  const p = addPanels(d);
  const page = mountMinionOperate({ doc: d.doc, pollMs: 0, fetch: fakeFetch({}) });
  await page.ready;
  const btns = (el) => el.querySelectorAll(".card-size-btn");
  assert.deepEqual(btns(p.main).map((b) => b.dataset.cardAction), ["minimize", "maximize"]);
  assert.deepEqual(btns(p.tasks).map((b) => b.dataset.cardAction), ["minimize", "maximize"]);
  assert.deepEqual(btns(p.chat).map((b) => b.dataset.cardAction), ["maximize"], "Agent Chat has a maximize button and no minimize (D35)");
  // icon-only buttons carry a name for tooltips and screen readers, and the tasks card is called by its own name
  for (const b of [...btns(p.main), ...btns(p.tasks)]) {
    assert.ok(b.getAttribute("title") && b.getAttribute("aria-label"), "icon-only button needs title and aria-label");
  }
  assert.match(btns(p.tasks)[0].getAttribute("aria-label"), /^Minimize Assigned tasks$/);
  assert.match(btns(p.tasks)[1].getAttribute("title"), /^Maximize Assigned tasks$/);
  // Terminal: card-size's actions are the terminal bar's, appended to .term-controls once terminal.mjs has drawn it
  const bar = d.doc.createElement("div");
  bar.className = "term-controls";
  p.termSlot.appendChild(bar);
  const actions = page.cardSize.terminalActions;
  assert.ok(actions, "the terminal card has an actions slot");

  // minimize Assigned tasks: the panel goes, a chip in the strip brings it back, the layout classes follow
  btns(p.tasks)[0].click();
  assert.equal(p.tasks.hidden, true);
  assert.ok(p.tasks.classList.contains("is-minimized"));
  assert.equal(p.strip.hidden, false);
  const chip = p.strip.querySelector(".card-size-chip");
  assert.match(chip.getAttribute("aria-label"), /^Restore Assigned tasks$/);
  assert.ok(p.left.classList.contains("has-strip"));
  assert.ok(p.bottom.classList.contains("single-visible"), "Terminal takes the whole bottom row");
  chip.click();
  assert.equal(p.tasks.hidden, false);
  assert.equal(p.strip.hidden, true);

  // maximize Main Canvas: Terminal and tasks fold into the strip; the second click restores
  btns(p.main)[1].click();
  assert.ok(p.left.classList.contains("has-maximized"));
  assert.equal(p.tasks.hidden, true);
  assert.equal(p.term.hidden, true);
  assert.match(p.strip.querySelectorAll(".card-size-chip").map((c) => c.textContent).join(" "), /Assigned tasks/);
  assert.doesNotMatch(p.strip.querySelectorAll(".card-size-chip").map((c) => c.textContent).join(" "), /Canvas 2/);
  btns(p.main)[1].click();
  assert.equal(p.tasks.hidden, false);
  assert.equal(p.term.hidden, false);
  assert.equal(page.cardSize.getState().maximized, null);
  page.close();
});

test("R64: the minion page runs the overlord's code - it imports card-size.mjs and carries no second copy of the min/max logic", () => {
  const js = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  const css = readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8");
  assert.match(js, /import \{ mountCardSize \} from "\.\/card-size\.mjs"/);
  // D35: only the Agent Chat's own two-state toggle (mountAssistMaximize) names is-maximized here; the three cards' logic is card-size.mjs's
  const rest = js.replace(/export function mountAssistMaximize[\s\S]*?\n}\n/, "");
  assert.doesNotMatch(rest, /is-minimized|is-maximized|has-maximized/);
  for (const cls of [".card-size-actions", ".card-size-btn", ".card-size-chip", ".minimized-strip"]) assert.ok(css.includes(cls), `${cls} styled`);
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

test("every module the minion page imports is on the minion page server whitelist (R64 card-size.mjs)", () => {
  // A static import the minion server answers 404 aborts the whole module graph, so nothing on the page would run.
  const pagesSrc = readFileSync(new URL("../../aux-node/src/minion_pages.ts", import.meta.url), "utf8");
  const served = new Set([...pagesSrc.matchAll(/^\s*"([^"]+)":\s*"[^"]+",/gm)].map((m) => m[1]));
  const src = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  const imports = [...src.matchAll(/^import\s[^;]*?from\s+"\.\/([^"]+)";/gms)].map((m) => m[1]);
  assert.ok(imports.includes("card-size.mjs"), "minion-operate.mjs imports card-size.mjs");
  for (const name of imports) assert.ok(served.has(name), `${name} is imported by minion-operate.mjs but not served by minion_pages.ts`);
});

// D35 (v0.10.15): Agent Chat gets a maximize button (no minimize) on the minion page too.
test("D35: #assist-panel on the minion page has one maximize button (no minimize) that spans the shell and restores", async () => {
  const d = makeDom();
  const shell = d.doc.createElement("main");
  shell.id = "operate-root";
  shell.className = "operate-shell";
  const panel = d.doc.createElement("aside");
  panel.id = "assist-panel";
  panel.className = "card panel assist-panel";
  shell.append(panel);
  d.doc.body.appendChild(shell);
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, mountAssist: () => ({ close() {} }) });
  await page.ready;
  assert.equal(panel.querySelectorAll(".card-size-maximize").length, 1);
  assert.equal(panel.querySelectorAll(".card-size-minimize").length, 0);
  const btn = panel.querySelector(".card-size-maximize");
  assert.equal(btn.getAttribute("aria-label"), "Maximize Agent Chat");
  btn.click();
  assert.equal(panel.classList.contains("is-maximized"), true);
  assert.equal(shell.classList.contains("assist-maximized"), true);
  assert.equal(btn.getAttribute("aria-label"), "Restore Agent Chat");
  btn.click();
  assert.equal(panel.classList.contains("is-maximized"), false);
  assert.equal(shell.classList.contains("assist-maximized"), false);
  page.close();
});

test("D35: minion-operate.html carries the maximize layout rules inline (the minion server only serves its own files)", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /\.operate-shell\.assist-maximized > #assist-panel\s*\{[^}]*grid-column:\s*1 \/ -1/);
  assert.match(html, /\.operate-shell\.assist-maximized > \.operate-left\s*\{[^}]*display:\s*none/);
  assert.doesNotMatch(html, /start-bar\.css/, "start-bar.css is not on the minion page whitelist");
  assert.match(html, /id="assist-panel"/);
});

// R73 (Cheng 30 Nov): the mode is chosen on the overlord; the minion page only SHOWS it, and Apprentice tasks wait here.
test("R73 the page shows the current mode read-only: a pill with no buttons and no mode request", async () => {
  for (const [mode, label] of [["advisor", "Apprentice"], ["operator", "Operator"], ["supervisor", "Supervisor"]]) {
    const d = makeDom();
    const f = fakeFetch({
      "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode, label, rule: `rule for ${mode}` } }),
    });
    const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
    await page.ready;
    assert.equal(d.modePill.hidden, false);
    assert.equal(d.modePill.textContent, `Mode: ${label}`);
    assert.equal(d.modePill.dataset.mode, mode);
    assert.match(d.modePill.getAttribute("title"), /chosen on the overlord/);
    assert.deepEqual(d.modePill.querySelectorAll("button"), [], "no mode buttons on the minion");
    assert.deepEqual(f.calls.filter((c) => /\/mode$/.test(c.url) && c.method !== "GET"), [], "the page never sets the mode");
    page.close();
  }
});

test("R73 no mode yet: the pill stays hidden", async () => {
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode: null, label: "" } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  assert.equal(d.modePill.hidden, true);
  page.close();
});

// R80 (v0.11.1): an Apprentice approval is an Agent Chat message with Approve / Deny inside; the page has no panel of its own.
test("R80 the minion page has no run-approvals panel and never asks for one", async () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /id="run-approvals/, "no separate approvals panel");
  assert.doesNotMatch(html, /Waiting for your approval/);
  assert.match(html, /id="mode-pill"/);
  assert.match(html, /id="assist-panel"/, "the Agent Chat holds the approvals");
  assert.doesNotMatch(html, /id="mode-(advisor|operator|supervisor)/, "no mode buttons on the minion");
  const src = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /run-approvals/, "the page code does not read or decide run approvals itself");
  const d = makeDom();
  const f = fakeFetch({ "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode: "advisor", label: "Apprentice", rule: "x" } }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  assert.deepEqual(f.calls.filter((c) => /run-approvals/.test(c.url)), []);
  assert.equal(d.doc.getElementById("run-approvals"), null);
  assert.equal("approvals" in page.state(), false);
  page.close();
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

// ---- D41: "Watch me" on the minion page ---------------------------------------------------------------------------

test("R96/R97 minion-operate.html: Main Canvas header follows the overlord's order (picker, Watch/Learn, name, Open app, size) and links learn.css", () => {
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.match(html, /<span id="learn-slot-main" class="learn-slot" hidden><\/span>/);
  assert.match(html, /href="\.\/learn\.css"/);
  const pickerIdx = html.indexOf('id="pane-picker"');
  const learnIdx = html.indexOf('id="learn-slot-main"');
  const nameIdx = html.indexOf('id="open-app-name"');
  const openIdx = html.indexOf('id="open-app-slot"');
  const sizeIdx = html.indexOf('id="card-size-slot-main"');
  const viewIdx = html.indexOf('id="canvas-view-main"');
  assert.ok(pickerIdx > 0 && pickerIdx < learnIdx && learnIdx < nameIdx && nameIdx < openIdx && openIdx < sizeIdx && sizeIdx < viewIdx, "header order: picker, learn-slot, name, open-app-slot, size");
  assert.match(readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8"), /import\("\.\/learn\.mjs"\)/);
});

test("D41: Watch me mounts on the minion page with this machine's mode, and watches the pane shown in the canvas (an attached Chrome tab cannot be watched)", async () => {
  const d = makeDom();
  const state = { panes: [...PANES, { pane_id: "x1", node_id: "n-1", title: "My Chrome tab", url: "https://a.test/", source: "browser_ext", lease: { state: "agent", holder: "agent" } }] };
  const f = canvasFetch(state);
  let mounted;
  let destroyed = 0;
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    mountLearn: (doc, slot, o) => {
      mounted = { slot, o };
      return { refresh: async () => {}, destroy: () => destroyed++ };
    },
  });
  await page.ready;
  assert.equal(mounted.slot, d.learnSlot);
  assert.equal(mounted.o.apiBase, "/mission/api");
  assert.equal(mounted.o.missionId(), "minion", "mountLearn reads GET /mission/api/minion/mode, the mode of the mission on this machine");
  assert.equal(mounted.o.fetch, f);
  // the newest pane is shown first (p3): that is the one that is watched
  assert.deepEqual({ ...mounted.o.getPane(), frame: undefined }, { pane_id: "p3", label: "My app", frame: undefined });
  assert.equal(mounted.o.getPane().frame, d.frame, "the canvas frame is told the session (postMessage)");
  d.picker.value = "n-1\0x1";
  d.picker.dispatch("change");
  assert.deepEqual({ ...mounted.o.getPane(), frame: undefined }, { pane_id: "x1", label: "My Chrome tab", source: "browser_ext", frame: undefined }, "D59: a tab attached from Chrome returns its pane with source browser_ext");
  d.picker.value = "";
  d.picker.dispatch("change");
  assert.equal(mounted.o.getPane(), null, "no pane shown, nothing to watch");
  page.close();
  assert.equal(destroyed, 1);
});

test("D41: with the real learn.mjs the control shows in Apprentice mode only and starts a recording on the pane in the canvas", async () => {
  const d = makeDom();
  let mode = { mode: "advisor", label: "Apprentice", mission_id: "m-1", rule: "r", run_approval: true };
  const state = { panes: PANES };
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes: state.panes } }),
    "GET /mission/api/minion/mode": () => ({ status: 200, body: mode }),
    "GET /mission/api/learn/skills": () => ({ status: 200, body: { skills: [{ id: "learned-my-app-open", title: "My app: open", name: "open", app: { name: "My app" }, steps: 2 }] } }),
    "POST /mission/api/learn/start": () => ({ status: 200, body: { session: { id: "lr-1", name: "show cloud layer", steps: 0, secrets: 0 } } }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0, mountLearn: (doc, slot, o) => mountLearn(doc, slot, { ...o, pollMs: 0 }) });
  await page.ready;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(d.learnSlot.hidden, false, "Apprentice mode: Watch me is there");
  const toggle = d.learnSlot.querySelector(".learn-toggle");
  assert.equal(toggle.textContent, "Watch/Learn", "R84: one Watch/Learn button");
  assert.equal(d.learnSlot.querySelector(".learn-api-toggle"), null, "R84: no separate Learn API button");
  // R84: one Watch/Learn press with an app in the canvas starts both captures at once, named after the app (renamed in the review card).
  toggle.click();
  await new Promise((r) => setTimeout(r, 0));
  const start = f.calls.find((c) => c.url === "/mission/api/learn/start");
  assert.deepEqual(start.body, { name: "My app task", pane_id: "p3" });
  assert.ok(f.calls.some((c) => c.url === "/mission/api/learn/api/start"), "the data-call capture starts with the same press");
  assert.match(d.learnSlot.querySelector(".learn-rec-status").textContent, /Watching: /);
  page.close();

  // R97: another mode (or empty mode): the control stays visible and can watch
  const d2 = makeDom();
  mode = { mode: "operator", label: "Operator", mission_id: "m-1", rule: "r", run_approval: false };
  const page2 = mountMinionOperate({ doc: d2.doc, fetch: f, pollMs: 0, mountLearn: (doc, slot, o) => mountLearn(doc, slot, { ...o, pollMs: 0 }) });
  await page2.ready;
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(d2.learnSlot.hidden, false, "R97: Watch/Learn is visible in Operator mode too");
  // No pane selected: clicking Watch/Learn keeps it visible and says why
  d2.picker.value = "";
  d2.picker.dispatch("change");
  d2.learnSlot.querySelector(".learn-toggle").click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(d2.learnSlot.hidden, false);
  assert.match(d2.learnSlot.querySelector(".learn-app").textContent, /Open an app on this machine in the canvas first/);
  page2.close();
});

test("D50: minion-served modules (minion-operate, assist-panel, learn) do not import live-feed.mjs", async () => {
  const fs = await import("node:fs");
  for (const name of ["minion-operate.mjs", "assist-panel.mjs", "learn.mjs"]) {
    const src = fs.readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /live-feed\.mjs/, `${name} is whitelisted in minion_pages.ts and must not import live-feed.mjs`);
  }
});

// R83 (v0.11.2): Clear finished + the cap of 20 finished tasks with "Show older (N)".
const FIN = (n) => Array.from({ length: n }, (_, i) => ({ task_id: `f${i}`, title: `Finished ${i}`, state: i % 2 ? "blocked" : "done", assigned_at: `2026-11-30T10:${String(59 - i).padStart(2, "0")}:00Z` }));

test("R83: at most 20 finished tasks show (newest first), running ones always; Show older (N) reveals the rest", async () => {
  const d = makeDom();
  const tasks = [{ task_id: "r1", title: "Running one", state: "running" }, { task_id: "r2", title: "Running two", state: "queued" }, ...FIN(30)];
  const f = fakeFetch({ "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }), "GET /mission/api/flow": () => ({ status: 200, body: FLOW }) });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  assert.equal(d.list.querySelectorAll(".task-card").length, 22, "2 running + 20 finished");
  assert.equal(d.list.querySelectorAll(".task-card")[2].dataset.taskId, "f0", "newest finished first");
  assert.equal(d.older.hidden, false);
  assert.equal(d.older.textContent, "Show older (10)");
  assert.equal(d.count.textContent, "32");
  d.older.click();
  assert.equal(d.list.querySelectorAll(".task-card").length, 32);
  assert.equal(d.older.hidden, true);
});

test("R83: Clear finished posts to /tasks/clear, then the list holds only the running tasks; the button is off when nothing is finished", async () => {
  const d = makeDom();
  let tasks = [{ task_id: "r1", title: "Running one", state: "running" }, ...FIN(30)];
  const f = fakeFetch({
    "GET /mission/api/minion/tasks": () => ({ status: 200, body: { tasks } }),
    "POST /mission/api/minion/tasks/clear": () => { tasks = tasks.filter((t) => t.state === "running"); return { status: 200, body: { cleared: 30 } }; },
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
  });
  const page = mountMinionOperate({ doc: d.doc, fetch: f, pollMs: 0 });
  await page.ready;
  assert.equal(d.clearBtn.disabled, false);
  d.clearBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(f.calls.filter((c) => c.method === "POST" && c.url === "/mission/api/minion/tasks/clear").length, 1);
  const cards = d.list.querySelectorAll(".task-card");
  assert.deepEqual(cards.map((c) => c.dataset.taskId), ["r1"]);
  assert.equal(d.count.textContent, "1");
  assert.equal(d.clearBtn.disabled, true, "nothing finished is left to clear");
  assert.equal(d.older.hidden, true);
});

test("R99b: localOpenAppFetch forwards real_browser true to /mission/api/minion/open-app when ticked", async () => {
  const posts = [];
  const f = localOpenAppFetch(
    async (u, init) => {
      posts.push({ url: u, body: JSON.parse(init?.body || "{}") });
      return { ok: true, status: 200, json: async () => ({ pane_id: "x-1-s1" }) };
    },
    () => "n1",
    () => "Mail",
  );
  await f("/mission/api/missions/local/open-app", { method: "POST", body: JSON.stringify({ node_id: "n1", url: "https://mail.example/", real_browser: true }) });
  assert.deepEqual(posts[0], { url: "/mission/api/minion/open-app", body: { url: "https://mail.example/", title: "Mail", real_browser: true } });

  await f("/mission/api/missions/local/open-app", { method: "POST", body: JSON.stringify({ node_id: "n1", url: "https://mail.example/" }) });
  assert.deepEqual(posts[1], { url: "/mission/api/minion/open-app", body: { url: "https://mail.example/", title: "Mail" } });

  await f("/mission/api/missions/local/open-app", { method: "POST", body: JSON.stringify({ node_id: "n1", url: "https://mail.example/", real_browser: false }) });
  assert.deepEqual(posts[2], { url: "/mission/api/minion/open-app", body: { url: "https://mail.example/", title: "Mail", real_browser: false } });

  await f("/mission/api/missions/local/open-app", { method: "POST", body: JSON.stringify({ node_id: "n1", desktop_app: "msedge --app=https://mail.example/", real_browser: false }) });
  assert.deepEqual(posts[3], { url: "/mission/api/minion/open-app", body: { desktop_app: "msedge --app=https://mail.example/", real_browser: false } });
});

test("D59 & D60: minion page Watch/Learn works on a browser_ext pane and matches overlord button highlights", async () => {
  const { mountOpenApp } = await import("./open-app.mjs");
  const { mountLearn } = await import("./learn.mjs");
  const d = makeDom();
  const panes = [
    { pane_id: "x-42-tab", title: "Attached Tab", url: "https://app.example/", source: "browser_ext" },
    { pane_id: "p-local", title: "Local App", url: "http://127.0.0.1:3000", source: "owner_open_app" },
  ];
  const f = fakeFetch({
    "GET /mission/api/flow": () => ({ status: 200, body: FLOW }),
    "GET /mission/api/minion/panes": () => ({ status: 200, body: { node_id: "n-1", panes } }),
    "GET /mission/api/minion/mode": () => ({ status: 200, body: { mode: "advisor", label: "Apprentice", mission_id: "m-1", rule: "r", run_approval: false } }),
    "GET /mission/api/learn/skills": () => ({ status: 200, body: { skills: [] } }),
    "GET /mission/api/browser/learn/status": () => ({ status: 200, body: { attached: true, api: { learning: false, session: null }, rec: { recording: false, session: null } } }),
    "POST /mission/api/browser/learn/rec/start": (b) => ({ status: 200, body: { session: { id: "lr-ext", name: b.name, state: "recording", steps: 0, secrets: 0 } } }),
    "POST /mission/api/browser/learn/watch/start": () => ({ status: 200, body: { rec: { session: { id: "lr-ext", name: "task", state: "recording", steps: 0, secrets: 0 } }, api: { session: { id: "la-ext", pane_id: "x-42-tab", state: "learning" } } } }),
    "POST /mission/api/browser/learn/api/start": () => ({ status: 200, body: { session: { id: "la-ext", pane_id: "x-42-tab", state: "learning" } } }),
    "POST /mission/api/browser/learn/rec/stop": () => ({ status: 200, body: { skill: { id: "s1", title: "Attached Tab: task", name: "task", app: { name: "Attached Tab", origin: "https://app.example" }, steps: 1 } } }),
    "POST /mission/api/browser/learn/api/stop": () => ({ status: 200, body: { endpoints: [] } }),
    "POST /mission/api/learn/start": (b) => ({ status: 200, body: { session: { id: "lr-loc", name: b.name, steps: 0, secrets: 0 } } }),
    "POST /mission/api/learn/api/start": () => ({ status: 200, body: { session: { id: "la-loc", pane_id: "p-local" } } }),
  });

  const page = mountMinionOperate({
    doc: d.doc,
    fetch: f,
    pollMs: 0,
    mountOpenApp: (doc, slot, o) => mountOpenApp(doc, slot, o),
    mountLearn: (doc, slot, o) => mountLearn(doc, slot, { ...o, pollMs: 0 }),
  });
  await page.ready;
  await new Promise((r) => setTimeout(r, 0));

  // D60: Open app button is plain until clicked, btn-primary while open, plain when closed
  const openBtn = d.openSlot.querySelector(".open-app-btn");
  assert.equal(openBtn.classList.contains("btn-primary"), false, "Open app starts plain");
  openBtn.click();
  assert.equal(openBtn.classList.contains("btn-primary"), true, "Open app highlighted while open");
  d.openSlot.querySelector(".open-app-cancel").click();
  assert.equal(openBtn.classList.contains("btn-primary"), false, "Open app plain when closed");

  // D59 / R106: browser_ext pane selected -> Watch/Learn calls /mission/api/browser/learn/watch/start once and highlights
  const learnBtn = d.learnSlot.querySelector(".learn-toggle");
  assert.equal(learnBtn.classList.contains("btn-primary"), false, "Watch/Learn starts plain");
  learnBtn.click();
  for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0));
  // R106: one combined start request (one approval), not rec/start + api/start
  assert.equal(f.calls.filter((c) => c.url === "/mission/api/browser/learn/watch/start" && c.body.pane_id === "x-42-tab").length, 1);
  assert.equal(f.calls.some((c) => c.url === "/mission/api/browser/learn/rec/start" || c.url === "/mission/api/browser/learn/api/start"), false);
  assert.equal(learnBtn.classList.contains("btn-primary"), true, "Watch/Learn highlighted while recording");
  assert.equal(learnBtn.classList.contains("learn-live"), true, "Watch/Learn has learn-live while recording");

  // Stop recording -> returns to review; dismiss review, switch to local pane -> uses /mission/api/learn/start
  d.learnSlot.querySelector(".learn-stop").click();
  await new Promise((r) => setTimeout(r, 20));
  d.learnSlot.querySelector(".learn-review-dismiss")?.click();
  d.learnSlot.querySelector(".learn-toggle").click(); // close panel
  d.picker.value = "n-1\0p-local";
  d.picker.dispatch("change");
  await new Promise((r) => setTimeout(r, 20));
  learnBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(f.calls.some((c) => c.url === "/mission/api/learn/start" && c.body.pane_id === "p-local"), "local pane keeps old path");
  page.close();
});
