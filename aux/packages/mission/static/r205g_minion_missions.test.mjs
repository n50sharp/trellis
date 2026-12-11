// R205-G: overlord view of a minion lists its missions, each opening its mission chat (run through src/ui/r205g_minion_missions.static.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { missionsForMachine, mountOperate } from "./operate.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeFakeWindow(doc) {
  const listeners = new Map();
  const win = {
    addEventListener(type, fn) {
      const list = listeners.get(type) ?? [];
      list.push(fn);
      listeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    },
    dispatchEvent(ev) {
      for (const fn of [...(listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };
  doc.defaultView = win;
  return win;
}

function makeDom() {
  const doc = new FakeDocument();
  makeFakeWindow(doc);
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };
  const header = make("header", "", "topbar card");
  const missionSelect = make("div", "mission-select", "mission-select");
  const missionPicker = make("button", "mission-picker", "mission-select-btn");
  missionPicker.type = "button";
  const missionSelectName = make("span", "mission-select-name", "mission-select-name");
  missionPicker.append(missionSelectName);
  const missionList = make("div", "mission-list", "mission-list card");
  missionList.setAttribute("role", "listbox");
  missionList.hidden = true;
  missionSelect.append(missionPicker, missionList);
  const missionState = make("span", "mission-state", "status-pill");
  const sampleTag = make("span", "sample-tag", "sample-tag");
  sampleTag.hidden = true;
  header.append(missionSelect, missionState, sampleTag);

  const stageBar = make("div", "stage-bar", "stage-slot");
  const stopSlot = make("div", "stop-slot");
  const feedback = make("p", "operate-feedback", "feedback-line");
  feedback.hidden = true;

  const root = make("main", "operate-root", "operate-shell");
  const canvasMain = make("section", "canvas-main", "card panel canvas-panel");
  const sourceSelect = make("div", "canvas-source-select", "canvas-source-select");
  const sourceBtn = make("button", "canvas-source-btn", "canvas-source-btn");
  sourceBtn.type = "button";
  sourceBtn.setAttribute("aria-haspopup", "listbox");
  sourceBtn.setAttribute("aria-expanded", "false");
  sourceBtn.setAttribute("aria-controls", "canvas-source-list");
  const sourceLabel = make("span", "canvas-source-label", "canvas-source-label");
  sourceBtn.append(sourceLabel);
  const sourceList = make("div", "canvas-source-list", "canvas-source-list card");
  sourceList.setAttribute("role", "listbox");
  sourceList.hidden = true;
  sourceSelect.append(sourceBtn, sourceList);

  const pickerMain = make("select", "pane-picker-main");
  const startBar = make("div", "start-bar", "start-bar");
  const startState = make("span", "start-state");
  const startReason = make("span", "start-reason");
  const startBtn = make("button", "start-mission-btn");
  const continueBtn = make("button", "continue-mission-btn");
  startBar.append(startState, startReason, startBtn, continueBtn);

  const canvasView = make("div", "canvas-view-main", "canvas-view");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.hidden = true;
  const shotMain = make("img", "canvas-shot-main", "canvas-shot");
  shotMain.hidden = true;
  const shotNoteMain = make("div", "canvas-shot-note-main", "canvas-shot-note");
  shotNoteMain.hidden = true;
  const emptyMain = make("div", "canvas-empty-main", "canvas-empty");
  const noMissionMain = make("div", "canvas-no-mission-main", "canvas-no-mission");
  noMissionMain.hidden = true;
  const tasksMain = make("div", "canvas-tasks-main", "canvas-tasks");
  tasksMain.hidden = true;
  const planMain = make("div", "canvas-plan-main", "canvas-plan");
  planMain.hidden = true;
  const terminalSlot = make("div", "terminal-slot", "terminal-slot");
  terminalSlot.hidden = true;
  canvasView.append(frameMain, shotMain, shotNoteMain, emptyMain, noMissionMain, tasksMain, planMain, terminalSlot);
  const nowMain = make("p", "canvas-now-main", "canvas-now");
  canvasMain.append(sourceSelect, pickerMain, startBar, canvasView, nowMain);

  const assistPanel = make("aside", "assist-panel", "card panel assist-panel");
  const assistSlot = make("div", "assist-slot", "assist-slot");
  assistPanel.append(assistSlot);
  root.append(canvasMain, assistPanel);

  const drawer = make("aside", "ops-drawer");
  drawer.hidden = true;
  const kanban = make("section", "kanban");
  const opsTabs = make("div", "ops-tabs");
  drawer.append(kanban, opsTabs);

  doc.body.append(header, stageBar, stopSlot, feedback, root, drawer);
  return doc;
}

const settle = () => new Promise((r) => setTimeout(r, 20));

test("R205-G: missionsForMachine finds open missions on a minion via machines, minionPanes, current, or board, and excludes closed ones", () => {
  const machines = [
    { node_id: "n-ryzen", name: "ryzen", role: "overlord", online: true },
    { node_id: "n-eff", name: "effibit01", host: "effibit01.tail", role: "minion", online: true, current: { mission_id: "m-2", task_id: "t-2", progress: "Step 1" } },
  ];
  const missions = [
    { mission_id: "m-1", name: "Watch flights", state: "running", machines: ["effibit01"] },
    { mission_id: "m-2", name: "Order paper", state: "running" },
    { mission_id: "m-3", name: "Done job", state: "done", machines: ["effibit01"] },
    { mission_id: "m-4", name: "Archived job", state: "running", archived: true, machines: ["n-eff"] },
    { mission_id: "m-5", name: "Overlord only", state: "running", machines: ["ryzen"] },
  ];
  const minionPanes = [{ node_id: "n-eff", pane_id: "p-1", mission_id: "m-2", session_id: "mission:m-2" }];
  const got = missionsForMachine("n-eff", { machines, missions, minionPanes });
  assert.deepEqual(
    got.map((m) => m.mission_id),
    ["m-1", "m-2"],
  );
});

test("R205-G: overlord view of effibit01 lists both running missions and clicking one opens its mission chat", async () => {
  const doc = makeDom();
  const chatSelections = [];
  const busEvents = [];
  doc.defaultView.addEventListener("kheira:mission-selected", (ev) => busEvents.push(ev.detail));

  const routes = {
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        login: "cheng",
        missions: [
          { mission_id: "m-1", name: "Watch flights", objective: "Watch flights", state: "running", machines: ["effibit01"] },
          { mission_id: "m-2", name: "Order paper", objective: "Order paper", state: "running", machines: ["effibit01"] },
        ],
      },
    }),
    "GET /mission/api/machines": () => ({
      status: 200,
      body: {
        machines: [
          { node_id: "n-ryzen", name: "ryzen", role: "overlord", online: true },
          { node_id: "n-eff", name: "effibit01", role: "minion", online: true, current: { mission_id: "m-1", task_id: "t-1", progress: "Step 1 of 3" } },
        ],
      },
    }),
    "GET /mission/api/m-1/kanban": () => ({
      status: 200,
      body: { mission_id: "m-1", columns: { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] }, minions: [] },
    }),
    "GET /mission/api/m-2/kanban": () => ({
      status: 200,
      body: { mission_id: "m-2", columns: { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] }, minions: [] },
    }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /mission/api/minion-panes": () => ({
      status: 200,
      body: {
        panes: [
          { pane_id: "p-1", title: "Arrivals", mission_id: "m-1", session_id: "mission:m-1" },
          { pane_id: "p-2", title: "Orders", mission_id: "m-2", session_id: "mission:m-2" },
        ],
      },
    }),
    "GET /mission/api/missions/m-1/canvas-state": () => ({ status: 200, body: { rev: "r-1", slots: {}, owner_panes: [], agent_panes: [] } }),
    "GET /mission/api/missions/m-2/canvas-state": () => ({ status: 200, body: { rev: "r-2", slots: {}, owner_panes: [], agent_panes: [] } }),
  };

  const op = mountOperate(doc, {
    window: doc.defaultView,
    storage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    pollMs: 0,
    minionListMs: 0,
    canvasPollMs: 0,
    fetch: async (url, init = {}) => {
      const method = (init.method || "GET").toUpperCase();
      const pathname = new URL(url, "http://127.0.0.1").pathname;
      const fn = routes[`${method} ${pathname}`];
      const out = fn ? fn() : { status: 200, body: {} };
      return { ok: out.status < 400, status: out.status, json: async () => out.body, text: async () => JSON.stringify(out.body) };
    },
    mountStageBar: () => ({ update() {}, close() {} }),
    mountMode: () => ({ close() {} }),
    mountStop: () => ({ controller: { refresh: async () => {}, state: () => ({ stopped: false }) }, close() {} }),
    mountGoalCheck: () => ({ setMission: async () => {}, close() {} }),
    mountKanban: () => ({ close() {} }),
    mountAssist: (_slot, opts) => {
      chatSelections.push(opts.missionId);
      return {
        ready: Promise.resolve(),
        setMission: async (id) => void chatSelections.push(id),
        setJudgement() {},
        setDraft() {},
        close() {},
      };
    },
  });

  await op.ready;
  await settle();

  const btn = doc.getElementById("canvas-source-btn");
  const list = doc.getElementById("canvas-source-list");
  btn.click();
  assert.equal(list.hidden, false);

  const effGroup = list.querySelectorAll(".canvas-source-group").find((g) => g.getAttribute("aria-label") === "effibit01");
  assert.ok(effGroup, "effibit01 machine group exists in #canvas-source-list");

  const missionBtns = effGroup.querySelectorAll(".canvas-source-mission");
  assert.deepEqual(
    missionBtns.map((b) => b.dataset.missionId),
    ["m-1", "m-2"],
    "two missions listed for effibit01",
  );
  assert.match(missionBtns[0].textContent, /Watch flights/);
  assert.match(missionBtns[1].textContent, /Order paper/);

  // Clicking the second mission opens its mission chat on the overlord
  missionBtns[1].click();
  for (let i = 0; i < 50 && !busEvents.some((e) => e.missionId === "m-2" && e.source === "picker"); i++) {
    await settle();
  }

  assert.equal(list.hidden, true, "picking a mission closes the source list");
  assert.equal(op.state().selectedId, "m-2", "selected mission switches to m-2");
  assert.equal(chatSelections.at(-1), "m-2", "assist panel opens m-2's mission chat");
  assert.ok(busEvents.some((e) => e.missionId === "m-2" && e.source === "picker"), "kheira:mission-selected announced for m-2");

  op.close();
});
