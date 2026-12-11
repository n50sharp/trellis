// R113m / R198-C2: the owner can stop a RUNNING mission on the Operation page, and there is only one #estop on the page.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { renderModeControl } from "./mode.mjs";
import { mountOperate, startAvailability } from "./operate.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakeWindow() {
  const listeners = new Map();
  const dispatched = [];
  return {
    location: { search: "", hash: "", origin: "http://localhost:8080" },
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
      const type = typeof ev === "string" ? ev : ev?.type;
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
}

function makeOperateDom() {
  const doc = new FakeDocument();
  const docListeners = new Map();
  doc.activeElement = null;
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => {
    docListeners.get(type)?.delete(fn);
  };
  doc.querySelector = (sel) => doc.body.querySelector(sel);
  doc.querySelectorAll = (sel) => doc.body.querySelectorAll(sel);
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      doc.activeElement = el;
    };
    return el;
  };

  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };

  const flowSlot = make("div", "flow-slot");
  const header = make("header", "", "topbar card");
  const missionState = make("span", "mission-state", "status-pill");
  const sampleTag = make("span", "sample-tag", "sample-tag");
  sampleTag.hidden = true;
  const missionPicker = make("select", "mission-picker");
  const goalCheckSlot = make("div", "goal-check-slot", "goal-check");
  goalCheckSlot.hidden = true;
  const modeSlot = make("div", "mode-slot", "mode-slot");
  modeSlot.hidden = true;
  const drawerToggleBtn = make("button", "drawer-toggle-btn");
  drawerToggleBtn.setAttribute("aria-expanded", "false");
  const ownerLogin = make("span", "owner-login");
  const menuWrap = make("div", "menu-wrap", "menu-wrap");
  const menuToggleBtn = make("button", "menu-toggle-btn");
  menuToggleBtn.setAttribute("aria-expanded", "false");
  const operateMenu = make("div", "operate-menu", "operate-menu card");
  operateMenu.hidden = true;
  menuWrap.append(menuToggleBtn, operateMenu);
  header.append(missionState, sampleTag, modeSlot, missionPicker, goalCheckSlot, drawerToggleBtn, ownerLogin, menuWrap);

  const stageWrap = make("div", "", "stagebar card");
  const stageBar = make("div", "stage-bar", "stage-slot");
  const stopSlot = make("div", "stop-slot");
  stageWrap.append(stageBar, stopSlot);

  const startBar = make("div", "start-bar", "start-bar card");
  const startBtn = make("button", "start-mission-btn", "btn btn-primary");
  startBtn.textContent = "Start mission";
  const startState = make("span", "start-state", "start-state");
  const startReason = make("span", "start-reason", "start-reason");
  const continueBtn = make("button", "continue-mission-btn", "btn btn-primary");
  continueBtn.hidden = true;
  const newMissionBtn = make("a", "canvas-new-mission-btn", "btn");
  newMissionBtn.hidden = true;
  startBar.append(startBtn, startState, startReason, continueBtn, newMissionBtn);

  const feedback = make("p", "operate-feedback", "feedback-line");
  feedback.hidden = true;

  const main = make("main", "operate-root", "operate-shell");
  const canvasMain = make("section", "canvas-main", "card panel canvas-panel");
  const panePickerMain = make("select", "pane-picker-main");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.hidden = true;
  const emptyMain = make("div", "canvas-empty-main");
  const noMissionMain = make("div", "canvas-no-mission-main");
  noMissionMain.hidden = true;
  const shotMain = make("img", "canvas-shot-main");
  shotMain.hidden = true;
  const shotNoteMain = make("div", "canvas-shot-note-main");
  shotNoteMain.hidden = true;
  const terminalSlot = make("div", "terminal-slot");
  canvasMain.append(panePickerMain, frameMain, shotMain, shotNoteMain, emptyMain, noMissionMain, terminalSlot);
  const assistSlot = make("div", "assist-slot");
  main.append(canvasMain, assistSlot);

  const opsDrawer = make("aside", "ops-drawer", "ops-drawer");
  opsDrawer.hidden = true;
  const kanban = make("section", "kanban");
  const opsTabs = make("div", "ops-tabs");
  opsDrawer.append(kanban, opsTabs);

  doc.body.append(flowSlot, header, stageWrap, startBar, feedback, main, opsDrawer);
  return doc;
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (handler) {
      const res = await handler(body);
      return {
        ok: res.status >= 200 && res.status < 300,
        status: res.status,
        json: async () => res.body,
        text: async () => JSON.stringify(res.body),
      };
    }
    if (method === "GET") {
      return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" };
    }
    return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
  };
  return { fetch, calls };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

test("a running mission can be stopped, not continued or started", () => {
  const a = startAvailability({ mission_id: "m1", state: "running" });
  assert.equal(a.canStop, true);
  assert.equal(a.canContinue, false);
  assert.equal(a.canStart, false);
  assert.match(a.reason, /already running/);
});

test("a planned or finished mission has no Stop", () => {
  for (const state of ["draft", "planned", "done", "failed"]) {
    assert.ok(!startAvailability({ mission_id: "m1", state }).canStop, state);
  }
});

test("R198-C2: Operation page boot has exactly one #estop across mountOperate and #mode-slot", async () => {
  const doc = makeOperateDom();
  const fakeWin = makeFakeWindow();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "cheng", missions: [{ mission_id: "m-1", objective: "Order printer paper", state: "running" }] },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mission_id: "m-1", mode: "operator", sops: [], minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "POST /mission/api/selected": () => ({ status: 200, body: { ok: true } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    feedPollMs: 0,
  });
  await op.ready;

  const modeCtrl = renderModeControl(doc.getElementById("mode-slot"), {
    missionId: "m-1",
    fetch,
    EventSource: null,
    autoRefresh: false,
  });
  await flushMicrotasks();

  assert.equal(doc.querySelectorAll("#estop").length, 1);

  modeCtrl.destroy();
  op.close();
});

test("R198-C2: selecting a running mission on Operation page makes #estop stop that mission at once with Resume and Stop everything too", async () => {
  const doc = makeOperateDom();
  const fakeWin = makeFakeWindow();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "cheng", missions: [{ mission_id: "m-1", objective: "Order printer paper", state: "running" }] },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mission_id: "m-1", mode: "operator", sops: [], minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "POST /mission/api/selected": () => ({ status: 200, body: { ok: true } }),
    "POST /mission/api/m-1/stop": () => ({ status: 200, body: { ok: true, mission_id: "m-1", state: "failed" } }),
    "POST /mission/api/assist/approval": () => ({ status: 200, body: { cancelled: 0 } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    feedPollMs: 0,
  });
  await op.ready;

  assert.equal(doc.getElementById("mission-picker")?.value, "m-1");

  const stopBtn = doc.querySelector("#estop");
  const modal = doc.querySelector("#stop-confirm-overlay");
  const banner = doc.querySelector("#stop-banner");
  assert.ok(stopBtn);
  assert.ok(modal);
  assert.ok(banner);

  stopBtn.click();
  assert.equal(modal.hidden, true, "no scope or confirm modal before stopping the running mission");
  await flushMicrotasks();

  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/stop"), true);
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/ops/stop"), false);
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Stopped:\s*Order printer paper/);
  assert.equal(banner.querySelector(".stop-resume-btn")?.textContent, "Resume");
  assert.equal(banner.querySelector(".stop-all-btn")?.textContent, "Stop everything too");

  op.close();
});

test("R198-C2: switching to another running mission via kheira:mission-selected makes #estop stop that mission at once", async () => {
  const doc = makeOperateDom();
  const fakeWin = makeFakeWindow();
  doc.defaultView = fakeWin;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        login: "cheng",
        missions: [
          { mission_id: "m-1", objective: "Order printer paper", state: "running" },
          { mission_id: "m-2", objective: "Check backup", state: "running" },
        ],
      },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mission_id: "m-1", mode: "operator", sops: [], minions: [] } }),
    "GET /mission/api/m-2/kanban": () => ({ status: 200, body: { mission_id: "m-2", columns: {}, minions: [] } }),
    "GET /mission/api/m-2/mode": () => ({ status: 200, body: { mission_id: "m-2", mode: "operator", sops: [], minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false, nodes: [] } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "POST /mission/api/selected": () => ({ status: 200, body: { ok: true } }),
    "POST /mission/api/m-2/stop": () => ({ status: 200, body: { ok: true, mission_id: "m-2", state: "failed" } }),
    "POST /mission/api/assist/approval": () => ({ status: 200, body: { cancelled: 0 } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    window: fakeWin,
    statePollMs: 0,
    canvasPollMs: 0,
    feedPollMs: 0,
  });
  await op.ready;

  assert.equal(doc.getElementById("mission-picker")?.value, "m-1");

  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "m-2", missionName: "Check backup", source: "picker" },
  });

  const stopBtn = doc.querySelector("#estop");
  const modal = doc.querySelector("#stop-confirm-overlay");
  const banner = doc.querySelector("#stop-banner");
  assert.ok(stopBtn);
  assert.ok(modal);
  assert.ok(banner);

  stopBtn.click();
  assert.equal(modal.hidden, true, "no scope or confirm modal before stopping the switched mission");
  await flushMicrotasks();

  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-2/stop"), true);
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/stop"), false);
  assert.equal(calls.some((c) => c.method === "POST" && c.url === "/ops/stop"), false);
  assert.equal(banner.hidden, false);
  assert.match(banner.textContent, /Stopped:\s*Check backup/);
  assert.equal(banner.querySelector(".stop-resume-btn")?.textContent, "Resume");
  assert.equal(banner.querySelector(".stop-all-btn")?.textContent, "Stop everything too");

  op.close();
});
