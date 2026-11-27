// Minion Operation page tests (T218), DOM-free; run through src/minionui/static.test.ts.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { FLOW_STEPS, mountFlowNav } from "../src/minionui/flow-nav.mjs";
import { mountMinionOperate, taskStateLabel } from "./minion-operate.mjs";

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
    resetBtn: add("button", "reset-btn"),
    list: add("ul", "tasks-list"),
    empty: add("p", "tasks-empty"),
    count: add("span", "tasks-count"),
    assistSlot: add("div", "assist-slot"),
    dialog: add("div", "reset-dialog"),
    dialogError: add("p", "reset-error"),
    cancel: add("button", "reset-cancel"),
    confirm: add("button", "reset-confirm"),
  };
  d.menu.hidden = true;
  d.dialog.hidden = true;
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
  assert.match(html, /Reset setup/);
  assert.match(html, /Owner and AI/);
  assert.doesNotMatch(html, /Mission Plan|Plan &amp; approvals|new-mission|Canvas|Terminal/i);
  assert.doesNotMatch(readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8"), /innerHTML/);
  assert.doesNotMatch(readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8"), /url\(|#[0-9a-f]{3,6}\b/i);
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
