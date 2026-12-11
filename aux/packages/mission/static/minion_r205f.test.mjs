// R205-F: Minion page mission picker, per-mission chat & canvas filtering, drafts, waiting states, and browser check.
// Run through src/minionui/static.test.ts.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, extname, join, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { MISSION_SELECTED } from "./talk-to.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const CHROME = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";
const read = (name) => readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
const flush = (ms = 10) => new Promise((r) => setTimeout(r, ms));

async function waitFor(fn, what = "condition", timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function makeStorage(initial = {}) {
  const map = new Map(Object.entries(initial).map(([k, v]) => [k, String(v)]));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    clear: () => map.clear(),
  };
}

function makeDoc(storage = makeStorage()) {
  const doc = new FakeDocument();
  const bus = new EventTarget();
  bus.sessionStorage = storage;
  bus.localStorage = storage;
  doc.defaultView = bus;

  const docListeners = new Map();
  doc.activeElement = null;
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => {
    docListeners.get(type)?.delete(fn);
  };
  doc.dispatchEvent = (ev) => {
    for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
    return true;
  };
  doc.dispatchDoc = (type, extra = {}) => {
    const ev = { type, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...extra };
    for (const fn of docListeners.get(type) ?? []) fn(ev);
    return ev;
  };
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      doc.activeElement = el;
    };
    el.scrollIntoView = () => {};
    el.contains = (t) => t === el || el.all().includes(t);
    return el;
  };
  return { doc, bus, storage };
}

function makeDom(storage = makeStorage()) {
  const { doc, bus } = makeDoc(storage);
  const add = (tag, id, cls = "", parent = doc.body) => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.focus = () => {
      doc.activeElement = el;
    };
    el.scrollIntoView = () => {};
    el.contains = (t) => t === el || el.all().includes(t);
    parent.appendChild(el);
    return el;
  };

  const header = add("header", "", "topbar card");
  const brand = add("div", "", "topbar-brand", header);
  const missionSelect = add("div", "mission-select", "mission-select", brand);
  const missionPicker = add("button", "mission-picker", "mission-select-btn", missionSelect);
  missionPicker.type = "button";
  missionPicker.setAttribute("aria-haspopup", "listbox");
  missionPicker.setAttribute("aria-expanded", "false");
  missionPicker.setAttribute("aria-controls", "mission-list");
  const missionSelectName = add("span", "mission-select-name", "mission-select-name", missionPicker);
  missionSelectName.textContent = "This machine";
  const missionPickerDot = add("span", "mission-picker-dot", "pdot", missionPicker);
  missionPickerDot.hidden = true;
  const missionList = add("div", "mission-list", "mission-list card", missionSelect);
  missionList.setAttribute("role", "listbox");
  missionList.hidden = true;

  const controls = add("div", "", "topbar-controls", header);
  const needsWrap = add("div", "", "needs-you-wrap", controls);
  const needsChip = add("button", "needs-you-chip", "needs-you-chip", needsWrap);
  needsChip.type = "button";
  needsChip.hidden = true;
  const needsList = add("div", "needs-you-list", "needs-you-list card", needsWrap);
  needsList.hidden = true;

  const stopSlot = add("span", "minion-stop-slot", "minion-stop-slot", controls);
  const login = add("span", "owner-login", "owner-badge", controls);
  const menuBtn = add("button", "menu-btn", "btn btn-small", controls);
  const menu = add("nav", "menu", "menu card", controls);
  menu.hidden = true;

  const stepsbar = add("div", "", "stepsbar card");
  const chip = add("span", "mode-chip", "mode-chip minion-mode-chip", stepsbar);
  chip.setAttribute("aria-readonly", "true");
  chip.hidden = true;
  const linkState = add("span", "link-state", "status-pill state-none", stepsbar);

  const stopBanner = add("section", "stop-banner", "card stop-banner");
  stopBanner.hidden = true;
  const stopOverlay = add("div", "stop-confirm-overlay", "stop-modal-ov");
  stopOverlay.hidden = true;
  add("div", "", "card stop-modal", stopOverlay).setAttribute("role", "dialog");

  const main = add("main", "operate-root", "operate-shell");
  const left = add("div", "", "operate-left", main);
  const canvasMain = add("section", "canvas-main", "card panel canvas-panel", left);
  canvasMain.setAttribute("aria-label", "Main Canvas");
  const canvasBar = add("div", "", "panel-header canvas-bar", canvasMain);
  const canvasControls = add("div", "", "canvas-controls", canvasBar);
  const sourceSelect = add("div", "canvas-source-select", "canvas-source-select", canvasControls);
  const sourceBtn = add("button", "canvas-source-btn", "canvas-source-btn", sourceSelect);
  sourceBtn.type = "button";
  sourceBtn.setAttribute("aria-haspopup", "listbox");
  sourceBtn.setAttribute("aria-expanded", "false");
  sourceBtn.setAttribute("aria-controls", "canvas-source-list");
  const sourceLabel = add("span", "canvas-source-label", "canvas-source-label", sourceBtn);
  const sourceList = add("div", "canvas-source-list", "canvas-source-list card", sourceSelect);
  sourceList.setAttribute("role", "listbox");
  sourceList.hidden = true;
  const picker = add("select", "pane-picker", "", canvasControls);
  const canvasOwner = add("span", "canvas-owner", "canvas-owner", canvasBar);

  const extNote = add("p", "canvas-ext-note", "canvas-ext-note", canvasMain);
  extNote.hidden = true;
  const agentNote = add("p", "canvas-agent-note", "canvas-agent-note", canvasMain);
  agentNote.hidden = true;
  const canvasView = add("div", "canvas-view-main", "canvas-view", canvasMain);
  const frame = add("iframe", "canvas-frame", "", canvasView);
  frame.hidden = true;
  const canvasEmpty = add("div", "canvas-empty", "canvas-empty", canvasView);
  const canvasTasks = add("div", "canvas-tasks", "canvas-tasks", canvasView);
  canvasTasks.hidden = true;
  const count = add("span", "tasks-count", "count-pill", canvasTasks);
  const list = add("ul", "tasks-list", "tasks-list", canvasTasks);
  const older = add("p", "tasks-older-note", "tasks-older-note", canvasTasks);
  older.hidden = true;
  const empty = add("p", "tasks-empty", "tasks-empty", canvasTasks);
  const canvasTerminal = add("div", "canvas-terminal", "canvas-terminal", canvasView);
  canvasTerminal.hidden = true;
  const canvasNow = add("p", "canvas-now", "canvas-now", canvasMain);

  const assistPanel = add("aside", "assist-panel", "card panel assist-panel", main);
  assistPanel.setAttribute("aria-label", "Agent Chat");
  const chatTo = add("div", "chat-to", "chat-to", assistPanel);
  const waitingLine = add("p", "waiting-line", "waiting-line", assistPanel);
  waitingLine.setAttribute("role", "status");
  waitingLine.setAttribute("aria-live", "polite");
  waitingLine.hidden = true;
  const assistSlot = add("div", "assist-slot", "assist-slot", assistPanel);

  return {
    doc,
    bus,
    storage,
    missionSelect,
    missionPicker,
    missionSelectName,
    missionPickerDot,
    missionList,
    needsChip,
    needsList,
    stopSlot,
    login,
    menuBtn,
    menu,
    chip,
    linkState,
    stopBanner,
    stopOverlay,
    canvasMain,
    sourceSelect,
    sourceBtn,
    sourceLabel,
    sourceList,
    picker,
    canvasOwner,
    frame,
    canvasEmpty,
    canvasTasks,
    count,
    list,
    older,
    empty,
    canvasTerminal,
    canvasNow,
    assistPanel,
    chatTo,
    waitingLine,
    assistSlot,
  };
}

const FLOW = { login: "sam", step: "operate", setup_complete: true, join: { state: "joined", overlord: "overlord-1" } };

function makeNode({ missions = [], tasks = [], panes = [], chats = {}, mode = "advisor", assistPostHook = null } = {}) {
  const st = { missions, tasks, panes, chats, mode, gets: [], posts: [] };
  const reply = (status, body) => ({
    ok: status < 400,
    status,
    json: async () => JSON.parse(JSON.stringify(body)),
    text: async () => JSON.stringify(body),
  });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(String(url), "http://127.0.0.1");
    st.gets.push(`${method} ${u.pathname}${u.search}`);
    if (method === "GET" && u.pathname === "/mission/api/flow") return reply(200, FLOW);
    if (method === "GET" && u.pathname === "/ops/stop") return reply(200, { stopped: false });
    if (method === "GET" && u.pathname === "/mission/api/minion/mode") return reply(200, { mode: st.mode });
    if (method === "GET" && u.pathname === "/mission/api/minion/missions") return reply(200, { missions: st.missions });
    if (method === "GET" && u.pathname === "/mission/api/minion/tasks") return reply(200, { tasks: st.tasks });
    if (method === "GET" && u.pathname === "/mission/api/minion/panes") {
      return reply(200, { node_id: "n-1", node_name: "effibit01", panes: st.panes });
    }
    if (method === "GET" && u.pathname === "/mission/api/minion/canvas") return reply(200, { main: "", owner_pick: false });
    if (method === "POST" && u.pathname === "/mission/api/minion/canvas") return reply(200, { ok: true });
    if (method === "GET" && u.pathname === "/mission/api/browser/status") return reply(200, { connected: false, tabs: [] });
    if (method === "GET" && u.pathname === "/mission/api/assist/talk") {
      return reply(200, {
        talk: [
          { kind: "overlord", name: "This machine" },
          ...st.missions.map((m) => ({
            kind: "mission",
            name: m.name,
            mission_id: m.mission_id,
            state: m.state,
            ...(m.waiting ? { waiting: true } : {}),
          })),
        ],
        targets: [],
        offline: [],
      });
    }
    if (method === "GET" && u.pathname === "/mission/api/assist") {
      const mid = u.searchParams.get("mission_id") || "";
      return reply(200, { messages: st.chats[mid] ?? [], session_id: `s-${mid || "machine"}`, live: false });
    }
    if (method === "POST" && u.pathname === "/mission/api/assist") {
      const body = init.body ? JSON.parse(String(init.body)) : {};
      st.posts.push(body);
      if (assistPostHook) {
        const out = await assistPostHook(body);
        if (out) return reply(out.status ?? 200, out.body ?? {});
      }
      return reply(200, { msg_id: `reply-${st.posts.length}`, say: `Reply for ${body.mission_id || "machine"}`, patch: null });
    }
    if (method === "GET" && u.pathname === "/mission/api/assist/mission-chat") return reply(200, { messages: [] });
    return reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };
  return { st, fetch };
}

const rowId = (row) => row.getAttribute("data-id") ?? row.dataset?.id ?? "";
const listRows = (d) => d.missionList.querySelectorAll('[role="option"]');

// ---- 1. Static HTML & CSS contract ---------------------------------------------------------------------------------

test("R205-F HTML & CSS: #mission-select, #mission-picker, #mission-list, #needs-you-chip, #canvas-owner, #chat-to, #waiting-line, hidden .assist-talk", () => {
  const html = read("minion-operate.html");
  const css = read("minion-operate.css");

  assert.match(html, /id="mission-select"/);
  const pickerMatch = html.match(/<button[^>]*id="mission-picker"[^>]*>([\s\S]*?)<\/button>/);
  assert.ok(pickerMatch, "#mission-picker is a button");
  assert.match(pickerMatch[0], /aria-haspopup="listbox"/);
  assert.match(pickerMatch[0], /aria-expanded=/);
  assert.match(pickerMatch[0], /aria-controls="mission-list"/);
  assert.match(pickerMatch[1], /id="mission-select-name"/);
  assert.match(pickerMatch[1], /id="mission-picker-dot"[^>]*class="[^"]*\bpdot\b/);
  assert.match(html, /id="mission-list"[^>]*role="listbox"[^>]*hidden|role="listbox"[^>]*id="mission-list"[^>]*hidden/);

  assert.match(html, /class="[^"]*\bneeds-you-wrap\b[^"]*"[\s\S]*id="needs-you-chip"[\s\S]*id="needs-you-list"/);
  assert.match(html, /class="[^"]*\bcanvas-bar\b[^"]*"[\s\S]*id="canvas-owner"/);

  const aside = html.slice(html.indexOf('<aside id="assist-panel"'), html.indexOf("</aside>"));
  assert.match(aside, /id="chat-to"/);
  const waitingMatch = aside.match(/<p[^>]*id="waiting-line"[^>]*>/);
  assert.ok(waitingMatch, "#waiting-line is a <p> inside #assist-panel");
  assert.match(waitingMatch[0], /class="[^"]*\bwaiting-line\b/);
  assert.match(waitingMatch[0], /role="status"/);
  assert.match(waitingMatch[0], /aria-live="polite"/);
  assert.match(waitingMatch[0], /\bhidden\b/);

  assert.match(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#assist-panel\s+\.assist-talk\s*\{[^}]*display\s*:\s*none/s);
});

// ---- 2. Header mission picker rows, sorting, pills, no raw ids -----------------------------------------------------

test("R205-F header mission picker: This machine first without pill, waiting missions sorted first, pills, and never raw mission_id", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  const node = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", mode: "advisor", step: "Step 2" },
      { mission_id: "m2", name: "Check invoices", state: "blocked", waiting: true, mode: "operator" },
      { mission_id: "m3", name: "Price check", state: "running", waiting_app: "Edge" },
      { mission_id: "m4", name: "Paused job", state: "blocked" },
      { mission_id: "m5", name: "Finished job", state: "done" },
      { mission_id: "m6", name: "Broken job", state: "failed" },
    ],
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    assert.equal(d.missionSelectName.textContent, "This machine");
    assert.equal(d.missionPicker.getAttribute("aria-expanded"), "false");
    assert.equal(d.missionList.hidden, true);

    d.missionPicker.click();
    assert.equal(d.missionPicker.getAttribute("aria-expanded"), "true");
    assert.equal(d.missionList.hidden, false);

    const rows = listRows(d);
    assert.equal(rows.length, 7);
    assert.equal(rowId(rows[0]), "machine");
    assert.match(rows[0].textContent, /This machine/);
    assert.match(rows[0].textContent, /Your chat with Kheira here · not a mission/);
    assert.equal(rows[0].querySelector(".mission-row-pill"), null, "This machine row has no right pill");

    // Waiting missions sort first among missions
    assert.equal(rowId(rows[1]), "m2");
    const m2Pill = rows[1].querySelector(".mission-row-pill");
    assert.ok(m2Pill, "waiting mission has right pill");
    assert.match(m2Pill.textContent, /needs you/i);
    assert.ok(m2Pill.querySelector(".pdot") || m2Pill.querySelector(".mission-row-dot") || m2Pill.children.length > 0, "needs you pill includes a dot");

    const byId = Object.fromEntries(rows.slice(1).map((r) => [rowId(r), r]));
    assert.match(byId.m3.querySelector(".mission-row-pill").textContent, /waiting for Edge/i);
    assert.match(byId.m1.querySelector(".mission-row-pill").textContent, /running/i);
    assert.match(byId.m4.querySelector(".mission-row-pill").textContent, /paused/i);
    assert.match(byId.m5.querySelector(".mission-row-pill").textContent, /done/i);
    assert.match(byId.m6.querySelector(".mission-row-pill").textContent, /failed/i);

    for (const r of rows) {
      assert.doesNotMatch(r.textContent, /\bm[1-6]\b/, "never show raw mission_id in visible textContent");
    }
  } finally {
    page.close();
  }
});

// ---- 3. .pdot visibility -----------------------------------------------------------------------------------------

test("R205-F #mission-picker-dot (.pdot): visible ONLY when a mission OTHER than the currently picked one has waiting: true", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  const node = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: false },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: true },
    ],
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    assert.equal(d.missionPickerDot.hidden, false, "visible when m2 waits while This machine is picked");

    // Pick m2: now ONLY the currently picked mission waits -> dot hides
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m2").click();
    await flush(15);
    assert.equal(d.missionPickerDot.hidden, true, "hidden when only the currently picked mission waits");

    // Pick m1 while m2 waits -> dot shows again
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m1").click();
    await flush(15);
    assert.equal(d.missionPickerDot.hidden, false, "visible when another mission waits");

    // No missions waiting -> dot hides
    node.st.missions = [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: false },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: false },
    ];
    await page.refresh();
    assert.equal(d.missionPickerDot.hidden, true, "hidden when no mission waits");
  } finally {
    page.close();
  }
});

// ---- 4. #needs-you-chip & #needs-you-list --------------------------------------------------------------------------

test("R205-F #needs-you-chip & #needs-you-list: 1 waiting switches directly; 2+ opens list and picking switches", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  const node = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: false },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: true },
    ],
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    assert.equal(d.needsChip.hidden, false);
    assert.equal(d.needsChip.textContent, "1 needs you");

    d.needsChip.click();
    await flush(15);
    assert.equal(d.missionSelectName.textContent, "Check invoices");
    assert.equal(d.needsList.hidden, true);

    // Now 2 missions wait
    node.st.missions = [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: true },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: true },
    ];
    await page.refresh();
    assert.equal(d.needsChip.hidden, false);
    assert.equal(d.needsChip.textContent, "2 need you");

    d.needsChip.click();
    assert.equal(d.needsList.hidden, false);
    const items = d.needsList.querySelectorAll("button");
    assert.equal(items.length, 2);
    assert.doesNotMatch(d.needsList.textContent, /\bm[12]\b/);

    items.find((b) => b.textContent.includes("Order paper")).click();
    await flush(15);
    assert.equal(d.needsList.hidden, true);
    assert.equal(d.missionSelectName.textContent, "Order paper");
  } finally {
    page.close();
  }
});

// ---- 5. #mode-chip -------------------------------------------------------------------------------------------------

test("R205-F #mode-chip: hidden when This machine is picked, visible with picked mission's mode otherwise", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  const node = makeNode({
    mode: "supervisor",
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", mode: "advisor" },
      { mission_id: "m2", name: "Check invoices", state: "running", mode: "operator" },
    ],
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    assert.equal(d.chip.hidden, true, "#mode-chip is hidden on This machine");

    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m1").click();
    await flush(15);
    assert.equal(d.chip.hidden, false);
    assert.match(d.chip.textContent, /Apprentice/);

    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m2").click();
    await flush(15);
    assert.equal(d.chip.hidden, false);
    assert.match(d.chip.textContent, /Operator/);

    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "machine").click();
    await flush(15);
    assert.equal(d.chip.hidden, true);
  } finally {
    page.close();
  }
});

// ---- 6. Chat panel: #chat-to, #waiting-line, placeholder, scoped GET/POST, drafts, in-flight isolation -------------

test("R205-F chat panel: #chat-to, #waiting-line, placeholder, scoped GET/POST /mission/api/assist, drafts, and no in-flight reply leak", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  let releaseM1Post = null;
  const node = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running" },
      { mission_id: "m2", name: "Check invoices", state: "running" },
      { mission_id: "m3", name: "Price check", state: "running", waiting_app: "Edge", waiting_app_by: "Weekly price check" },
    ],
    chats: {
      "": [{ msg_id: "c0", role: "agent", text: "Machine chat greeting", at: "2026-12-11T09:00:00Z" }],
      m1: [{ msg_id: "c1", role: "agent", text: "M1 line only", at: "2026-12-11T09:01:00Z" }],
      m2: [{ msg_id: "c2", role: "agent", text: "M2 line only", at: "2026-12-11T09:02:00Z" }],
      m3: [],
    },
    assistPostHook: (body) => {
      if (body.mission_id === "m1" && body.text === "question for m1") {
        return new Promise((resolve) => {
          releaseM1Post = () => resolve({ status: 200, body: { msg_id: "late-m1", say: "LEAKED_REPLY_FROM_M1" } });
        });
      }
      return null;
    },
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    await waitFor(() => !!d.assistSlot.querySelector(".assist-input"), "assist input mounted");
    const input = d.assistSlot.querySelector(".assist-input");
    const form = d.assistSlot.querySelector(".assist-form");
    const log = d.assistSlot.querySelector(".assist-log");

    // Machine target
    assert.match(d.chatTo.textContent, /Talking to/);
    assert.match(d.chatTo.textContent, /This machine/);
    assert.equal(d.waitingLine.hidden, true);
    assert.equal(input.placeholder, "Message to This machine…");
    await waitFor(() => log.textContent.includes("Machine chat greeting"));

    // Type draft on machine
    input.value = "draft for machine";
    input.dispatch("input");
    assert.equal(storage.getItem("kheira.minion.draft.machine"), "draft for machine");

    // Switch to m2
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m2").click();
    await waitFor(() => log.textContent.includes("M2 line only"), "m2 lines shown");
    assert.doesNotMatch(log.textContent, /Machine chat greeting|M1 line only/);
    assert.ok(node.st.gets.some((g) => g.startsWith("GET /mission/api/assist?") && g.includes("mission_id=m2")));
    assert.match(d.chatTo.textContent, /Talking to/);
    assert.match(d.chatTo.textContent, /Check invoices/);
    assert.doesNotMatch(d.chatTo.textContent, /\bm2\b/);
    assert.equal(input.placeholder, "Message to Check invoices…");
    assert.equal(input.value, "", "m2 starts with empty draft");

    // Draft for m2, then submit
    input.value = "draft for m2";
    input.dispatch("input");
    assert.equal(storage.getItem("kheira.minion.draft.m2"), "draft for m2");
    form.dispatch("submit");
    await waitFor(() => node.st.posts.some((p) => p.mission_id === "m2" && p.text === "draft for m2"));
    assert.equal(storage.getItem("kheira.minion.draft.m2") || "", "", "submitted draft cleared");

    // Switch back to machine: draft restored
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "machine").click();
    await waitFor(() => log.textContent.includes("Machine chat greeting"));
    assert.equal(input.value, "draft for machine");

    // Switch to m3 (waiting_app: Edge) -> #waiting-line visible
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m3").click();
    await flush(15);
    assert.equal(d.waitingLine.hidden, false);
    assert.match(d.waitingLine.textContent, /Waiting.*Edge/i);
    assert.doesNotMatch(d.waitingLine.textContent, /\bm3\b/);

    // In-flight isolation: start POST on m1, switch to m2 before reply arrives, then resolve m1 POST
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m1").click();
    await waitFor(() => log.textContent.includes("M1 line only"));
    assert.equal(d.waitingLine.hidden, true);
    input.value = "question for m1";
    input.dispatch("input");
    form.dispatch("submit");
    await waitFor(() => typeof releaseM1Post === "function", "m1 POST is in flight");

    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m2").click();
    await waitFor(() => log.textContent.includes("M2 line only"));
    releaseM1Post();
    await flush(25);
    assert.doesNotMatch(log.textContent, /LEAKED_REPLY_FROM_M1/, "late m1 reply does not leak into m2 chat");
    assert.doesNotMatch(log.textContent, /question for m1/);
    assert.match(log.textContent, /M2 line only/);
  } finally {
    page.close();
  }
});

// ---- 7. Canvas filtering & owner labels ------------------------------------------------------------------------------

test("R205-F canvas: #canvas-owner, #canvas-main aria-label, panes/tasks filtered by pick, and waiting_app empty state", async () => {
  const storage = makeStorage({ "kheira.minion.picked": "machine" });
  const d = makeDom(storage);
  const node = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running" },
      { mission_id: "m2", name: "Check invoices", state: "running" },
      { mission_id: "m3", name: "Price check", state: "running", waiting_app: "Edge" },
    ],
    panes: [
      { pane_id: "p-owner", node_id: "n-1", title: "Owner Notepad" },
      { pane_id: "p-m1", node_id: "n-1", title: "M1 Sheet", mission_id: "m1" },
      { pane_id: "p-m2", node_id: "n-1", title: "M2 Browser", mission_id: "m2" },
    ],
    tasks: [
      { task_id: "t-1", title: "Buy reams", state: "running", mission_id: "m1" },
      { task_id: "t-2", title: "Verify invoice", state: "running", mission_id: "m2" },
    ],
  });
  const page = mountMinionOperate({
    doc: d.doc,
    fetch: node.fetch,
    window: d.bus,
    sessionStorage: storage,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await page.ready;
    // Machine picked: only owner pane, no mission panes
    assert.match(d.canvasOwner.textContent, /This machine/);
    assert.match(d.canvasMain.getAttribute("aria-label"), /This machine/);
    const machinePaneKeys = d.sourceList.querySelectorAll('[role="option"]').map((o) => o.getAttribute("data-key") ?? o.dataset?.key ?? "");
    assert.ok(machinePaneKeys.includes("n-1\0p-owner"));
    assert.equal(machinePaneKeys.includes("n-1\0p-m1"), false);
    assert.equal(machinePaneKeys.includes("n-1\0p-m2"), false);
    const machineSelectVals = d.picker.querySelectorAll("option").map((o) => o.value);
    assert.ok(machineSelectVals.includes("n-1\0p-owner"));
    assert.equal(machineSelectVals.includes("n-1\0p-m1"), false);
    assert.equal(machineSelectVals.includes("n-1\0p-m2"), false);
    assert.match(d.frame.getAttribute("src") ?? "", /p-owner/);

    // Pick m2: only m2's pane and m2's tasks
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m2").click();
    await flush(15);
    assert.match(d.canvasOwner.textContent, /Check invoices/);
    assert.doesNotMatch(d.canvasOwner.textContent, /\bm2\b/);
    assert.match(d.canvasMain.getAttribute("aria-label"), /Check invoices/);
    const m2PaneKeys = d.sourceList.querySelectorAll('[role="option"]').map((o) => o.getAttribute("data-key") ?? o.dataset?.key ?? "");
    assert.ok(m2PaneKeys.includes("n-1\0p-m2"));
    assert.equal(m2PaneKeys.includes("n-1\0p-owner"), false);
    assert.equal(m2PaneKeys.includes("n-1\0p-m1"), false);
    const m2SelectVals = d.picker.querySelectorAll("option").map((o) => o.value);
    assert.ok(m2SelectVals.includes("n-1\0p-m2"));
    assert.equal(m2SelectVals.includes("n-1\0p-owner"), false);
    assert.equal(m2SelectVals.includes("n-1\0p-m1"), false);
    assert.match(d.frame.getAttribute("src") ?? "", /p-m2/);
    assert.equal(d.list.querySelectorAll(".task-card").length, 1);
    assert.match(d.list.textContent, /Verify invoice/);
    assert.doesNotMatch(d.list.textContent, /Buy reams/);

    // Pick m3 (waiting for Edge, no panes yet): #canvas-empty says "No window yet" and names Edge
    d.missionPicker.click();
    listRows(d).find((r) => rowId(r) === "m3").click();
    await flush(15);
    assert.equal(d.frame.hidden, true);
    assert.equal(d.canvasEmpty.hidden, false);
    assert.match(d.canvasEmpty.textContent, /No window yet/i);
    assert.match(d.canvasEmpty.textContent, /Edge/);
  } finally {
    page.close();
  }
});

// ---- 8. Events, persistence, poll stability, keyboard navigation ---------------------------------------------------

test("R205-F events & persistence: kheira:mission-selected, kheira.minion.picked defaults, poll stability, and keyboard nav", async () => {
  // 8a. First load with no stored pick and 1 waiting -> auto-picks the waiting mission
  const s1 = makeStorage();
  const d1 = makeDom(s1);
  const events1 = [];
  d1.bus.addEventListener(MISSION_SELECTED, (ev) => events1.push({ ...ev.detail }));
  const n1 = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: false },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: true },
    ],
  });
  const p1 = mountMinionOperate({
    doc: d1.doc,
    fetch: n1.fetch,
    window: d1.bus,
    sessionStorage: s1,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d1.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await p1.ready;
    assert.equal(d1.missionSelectName.textContent, "Check invoices", "auto-picks the sole waiting mission");
    assert.equal(s1.getItem("kheira.minion.picked"), "m2");

    // Picking This machine in picker dispatches { missionId: "", source: "picker" } and persists "machine"
    events1.length = 0;
    d1.missionPicker.click();
    listRows(d1).find((r) => rowId(r) === "machine").click();
    await flush(15);
    assert.equal(s1.getItem("kheira.minion.picked"), "machine");
    assert.deepEqual(events1, [{ missionId: "", source: "picker" }]);

    // Receiving kheira:mission-selected with source: "chat-words" switches without re-dispatching
    events1.length = 0;
    d1.bus.dispatchEvent(new CustomEvent(MISSION_SELECTED, { detail: { missionId: "m1", source: "chat-words" } }));
    await flush(15);
    assert.equal(d1.missionSelectName.textContent, "Order paper");
    assert.deepEqual(events1.filter((e) => e.source !== "chat-words"), [], "chat-words event is not re-dispatched");

    // New waiting mission arriving on poll does NOT steal current view
    n1.st.missions = [
      ...n1.st.missions,
      { mission_id: "m3", name: "Urgent task", state: "running", waiting: true },
    ];
    await p1.refresh();
    assert.equal(d1.missionSelectName.textContent, "Order paper", "poll does not steal view");

    // Picked mission leaving open missions falls back to This machine
    n1.st.missions = n1.st.missions.filter((m) => m.mission_id !== "m1");
    await p1.refresh();
    assert.equal(d1.missionSelectName.textContent, "This machine");
    assert.equal(s1.getItem("kheira.minion.picked"), "machine");

    // Keyboard navigation on #mission-picker and #mission-list
    const active = () => d1.missionList.getAttribute("aria-activedescendant");
    const activeRow = () => listRows(d1).find((r) => r.id === active());
    d1.missionPicker.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(d1.missionList.hidden, false);
    assert.equal(d1.doc.activeElement, d1.missionList);
    const startId = rowId(activeRow());
    d1.missionList.dispatch("keydown", { key: "ArrowDown" });
    assert.notEqual(rowId(activeRow()), startId);
    d1.missionList.dispatch("keydown", { key: "ArrowUp" });
    assert.equal(rowId(activeRow()), startId);
    d1.missionList.dispatch("keydown", { key: "Escape" });
    assert.equal(d1.missionList.hidden, true);
    assert.equal(d1.doc.activeElement, d1.missionPicker);

    d1.missionPicker.dispatch("keydown", { key: "Enter" });
    assert.equal(d1.missionList.hidden, false);
    // Move down to Check invoices (m2) and press Enter
    while (rowId(activeRow()) !== "m2") d1.missionList.dispatch("keydown", { key: "ArrowDown" });
    d1.missionList.dispatch("keydown", { key: "Enter" });
    await flush(15);
    assert.equal(d1.missionList.hidden, true);
    assert.equal(d1.missionSelectName.textContent, "Check invoices");
    assert.deepEqual(events1.at(-1), { missionId: "m2", source: "picker" });
  } finally {
    p1.close();
  }

  // 8b. First load with 2 waiting and no stored pick -> defaults to "machine"
  const s2 = makeStorage();
  const d2 = makeDom(s2);
  const n2 = makeNode({
    missions: [
      { mission_id: "m1", name: "Order paper", state: "running", waiting: true },
      { mission_id: "m2", name: "Check invoices", state: "running", waiting: true },
    ],
  });
  const p2 = mountMinionOperate({
    doc: d2.doc,
    fetch: n2.fetch,
    window: d2.bus,
    sessionStorage: s2,
    pollMs: 0,
    stopSetTimer: () => null,
    mountAssist: (slot, o) => mountAssist(slot, { ...o, doc: d2.doc, pollMs: 0, idlePollMs: 0 }),
  });
  try {
    await p2.ready;
    assert.equal(d2.missionSelectName.textContent, "This machine");
  } finally {
    p2.close();
  }
});

// ---- 9. Real headless Chrome browser check --------------------------------------------------------------------------

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".woff2": "font/woff2",
};

test("R205-F real browser check (1440x900): 3 picker rows, switch to m2 scopes chat/pane/placeholder/POST, 420px chat width, zero console errors", { skip: !existsSync(CHROME), timeout: 30_000 }, async () => {
  const posts = [];
  const missions = [
    { mission_id: "m1", name: "Order paper", state: "running", waiting: true, mode: "advisor" },
    { mission_id: "m2", name: "Check invoices", state: "running", mode: "operator" },
  ];
  const panes = [
    { pane_id: "p-owner", node_id: "n-1", title: "Owner Notes" },
    { pane_id: "p-m2", node_id: "n-1", title: "Invoices App", mission_id: "m2" },
  ];
  const chats = {
    "": [{ msg_id: "cm", role: "agent", text: "Machine greeting line", at: "2026-12-11T09:00:00Z" }],
    m1: [{ msg_id: "c1", role: "agent", text: "M1 waiting line", at: "2026-12-11T09:01:00Z" }],
    m2: [{ msg_id: "c2", role: "agent", text: "M2 invoice ready", at: "2026-12-11T09:02:00Z" }],
  };

  const srv = http.createServer(async (req, res) => {
    const u = new URL(req.url || "/", "http://127.0.0.1");
    if (u.pathname === "/canvas/" || u.pathname === "/canvas") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body>Canvas</body></html>");
      return;
    }
    if (u.pathname.startsWith("/mission/api/") || u.pathname.startsWith("/ops/") || u.pathname.startsWith("/api/")) {
      const json = (body) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (u.pathname === "/mission/api/flow") return json(FLOW);
      if (u.pathname === "/mission/api/version") return json({ version: "0.0.0-test", label: "Kheira beta" });
      if (u.pathname === "/mission/api/machines") return json({ machines: [] });
      if (u.pathname === "/mission/api/team") return json({ team: [] });
      if (u.pathname === "/mission/api/context") return json({ used: 0, budget: 0 });
      if (u.pathname === "/ops/stop") return json({ stopped: false });
      if (u.pathname === "/mission/api/minion/mode") return json({ mode: "advisor" });
      if (u.pathname === "/mission/api/minion/missions") return json({ missions });
      if (u.pathname === "/mission/api/minion/tasks") return json({ tasks: [{ task_id: "t-2", title: "Review invoice", state: "running", mission_id: "m2" }] });
      if (u.pathname === "/mission/api/minion/panes") return json({ node_id: "n-1", node_name: "effibit01", panes });
      if (u.pathname === "/mission/api/minion/canvas") return json({ main: "", owner_pick: false });
      if (u.pathname === "/mission/api/browser/status") return json({ connected: false, tabs: [] });
      if (u.pathname === "/mission/api/assist/talk") {
        return json({
          talk: [
            { kind: "overlord", name: "This machine" },
            ...missions.map((m) => ({ kind: "mission", name: m.name, mission_id: m.mission_id, state: m.state, ...(m.waiting ? { waiting: true } : {}) })),
          ],
          targets: [],
          offline: [],
        });
      }
      if (u.pathname === "/mission/api/assist" && req.method === "GET") {
        const mid = u.searchParams.get("mission_id") || "";
        return json({ messages: chats[mid] ?? [], session_id: `s-${mid || "machine"}`, live: false });
      }
      if (u.pathname === "/mission/api/assist" && req.method === "POST") {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const body = raw ? JSON.parse(raw) : {};
        posts.push(body);
        return json({ msg_id: `r-${posts.length}`, say: "Acknowledged", patch: null });
      }
      if (u.pathname === "/mission/api/assist/mission-chat") return json({ messages: [] });
      return json({});
    }

    const rel = u.pathname.replace(/^\/mission\/static\//, "").replace(/^\/+/, "");
    let file;
    if (rel === "flow-nav.mjs") {
      file = resolve(HERE, "../src/minionui/flow-nav.mjs");
    } else if (rel.startsWith("theme/")) {
      file = resolve(HERE, "../../canvas/static/theme", rel.slice("theme/".length));
    } else {
      file = resolve(HERE, rel);
    }
    if (!existsSync(file)) {
      res.writeHead(404);
      res.end("not found");
      return;
    }
    res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
    res.end(readFileSync(file));
  });

  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const prof = mkdtempSync(join(tmpdir(), "r205f-chrome-"));
  const ch = spawn(
    CHROME,
    ["--no-sandbox", "--headless", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${prof}`, "about:blank"],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  let sock;
  try {
    const wsUrl = await new Promise((resolveWs, rejectWs) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolveWs(m[1]);
      };
      ch.stderr.on("data", onData);
      ch.stdout.on("data", onData);
      ch.on("exit", (c) => rejectWs(new Error(`chrome exited ${c}: ${buf}`)));
    });
    const list = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const target = list.find((x) => x.type === "page");
    assert.ok(target, "page target exists");

    sock = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((r) => sock.addEventListener("open", r));
    let nextId = 0;
    const pend = new Map();
    const runtimeErrors = [];
    sock.addEventListener("message", (ev) => {
      const m = JSON.parse(String(ev.data));
      if (m.id && pend.has(m.id)) {
        pend.get(m.id)(m);
        pend.delete(m.id);
      } else if (m.method === "Runtime.exceptionThrown") {
        runtimeErrors.push(m.params?.exceptionDetails?.text || "exceptionThrown");
      } else if (m.method === "Runtime.consoleAPICalled" && m.params?.type === "error") {
        runtimeErrors.push((m.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" "));
      }
    });
    const send = (method, params = {}) =>
      new Promise((r) => {
        const id = ++nextId;
        pend.set(id, r);
        sock.send(JSON.stringify({ id, method, params }));
      });
    const evalJs = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true }))?.result?.result?.value;

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `${base}/mission/static/minion-operate.html` });

    const deadline = Date.now() + 8000;
    while (Date.now() < deadline) {
      const ready = await evalJs(`(() => {
        const picker = document.getElementById("mission-picker");
        const input = document.querySelector("#assist-panel .assist-input");
        return Boolean(picker && input && document.querySelectorAll('#mission-list [role="option"]').length === 3);
      })()`);
      if (ready) break;
      await flush(50);
    }

    const rowCount = await evalJs(`document.querySelectorAll('#mission-list [role="option"]').length`);
    assert.equal(rowCount, 3, "3 entries in #mission-list (This machine + 2 missions)");

    // Open picker and click m2
    await evalJs(`(() => {
      document.getElementById("mission-picker").click();
      const m2Row = document.querySelector('#mission-list [role="option"][data-id="m2"]');
      if (m2Row) m2Row.click();
    })()`);

    const m2Deadline = Date.now() + 5000;
    let state = null;
    while (Date.now() < m2Deadline) {
      state = await evalJs(`(() => {
        const chatTo = document.getElementById("chat-to")?.textContent || "";
        const input = document.querySelector("#assist-panel .assist-input");
        const log = document.querySelector("#assist-panel .assist-log")?.textContent || "";
        const paneVals = [...document.querySelectorAll("#pane-picker option")].map((o) => o.value);
        const sourceKeys = [...document.querySelectorAll('#canvas-source-list [role="option"]')].map((o) => o.dataset?.key || o.getAttribute("data-key") || "");
        const panelWidth = Math.round(document.getElementById("assist-panel").getBoundingClientRect().width);
        return { chatTo, placeholder: input?.placeholder || "", log, paneVals, sourceKeys, panelWidth };
      })()`);
      if (state?.log?.includes("M2 invoice ready")) break;
      await flush(50);
    }

    assert.match(state.chatTo, /Check invoices/);
    assert.equal(state.placeholder, "Message to Check invoices…");
    assert.match(state.log, /M2 invoice ready/);
    assert.doesNotMatch(state.log, /M1 waiting line|Machine greeting line/);
    assert.ok(state.paneVals.includes("n-1\0p-m2"));
    assert.equal(state.paneVals.includes("n-1\0p-owner"), false);
    assert.ok(state.sourceKeys.includes("n-1\0p-m2"));
    assert.equal(state.sourceKeys.includes("n-1\0p-owner"), false);
    assert.equal(state.panelWidth, 420);

    // Type message and send
    await evalJs(`(() => {
      const input = document.querySelector("#assist-panel .assist-input");
      input.value = "hello from browser";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      document.querySelector("#assist-panel .assist-form").dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    })()`);

    await waitFor(() => posts.some((p) => p.mission_id === "m2" && p.text === "hello from browser"), "POST /mission/api/assist with mission_id m2");
    assert.deepEqual(runtimeErrors, [], `zero runtime/console errors, got: ${JSON.stringify(runtimeErrors)}`);
  } finally {
    try { sock?.close(); } catch {}
    try { ch.kill("SIGKILL"); } catch {}
    try { srv.close(); } catch {}
    try { rmSync(prof, { recursive: true, force: true }); } catch {}
  }
});
