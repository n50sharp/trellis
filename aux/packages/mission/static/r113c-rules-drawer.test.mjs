// R113c: Rules tab in Operation page side drawer (DOM-free, run through src/ui/r113c-rules-drawer.static.test.ts).
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountOperate } from "./operate.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function makeOperateDom() {
  const doc = new FakeDocument();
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
  const showArchivedToggle = make("input", "show-archived-toggle");
  showArchivedToggle.type = "checkbox";
  showArchivedToggle.checked = false;
  const restoreMissionBtn = make("button", "restore-mission-btn");
  restoreMissionBtn.hidden = true;
  const refreshBtn = make("button", "refresh-missions-btn");
  const stageBar = make("div", "stage-bar", "stage-slot");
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
  const stopSlot = make("div", "stop-slot");
  header.append(
    missionState,
    sampleTag,
    stageBar,
    modeSlot,
    missionPicker,
    goalCheckSlot,
    showArchivedToggle,
    restoreMissionBtn,
    refreshBtn,
    drawerToggleBtn,
    ownerLogin,
    menuWrap,
    stopSlot,
  );

  const startBar = make("div", "start-bar", "start-bar card");
  const startBtn = make("button", "start-mission-btn", "btn btn-primary");
  const startState = make("span", "start-state", "start-state");
  const startReason = make("span", "start-reason", "start-reason");
  const continueBtn = make("button", "continue-mission-btn", "btn btn-primary");
  continueBtn.hidden = true;
  const stopMissionBtn = make("button", "stop-mission-btn", "btn");
  stopMissionBtn.hidden = true;
  startBar.append(startBtn, startState, startReason, continueBtn, stopMissionBtn);

  const feedback = make("p", "operate-feedback", "feedback-line");
  feedback.hidden = true;

  const main = make("main", "operate-root", "operate-shell");
  const left = make("div", "", "operate-left");
  const minimizedStrip = make("div", "operate-minimized-strip", "minimized-strip");
  minimizedStrip.hidden = true;
  const canvasMain = make("section", "canvas-main", "card panel canvas-panel");
  const panePickerMain = make("select", "pane-picker-main");
  const cardSizeSlotMain = make("span", "card-size-slot-main", "card-size-actions");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.hidden = true;
  const emptyMain = make("div", "canvas-empty-main");
  const shotMain = make("img", "canvas-shot-main");
  shotMain.hidden = true;
  const shotNoteMain = make("div", "canvas-shot-note-main");
  shotNoteMain.hidden = true;

  const bottom = make("div", "", "operate-bottom");
  const terminalPanel = make("section", "terminal-panel", "card panel terminal-panel");
  const terminalSlot = make("div", "terminal-slot");
  terminalPanel.append(terminalSlot);
  const canvasSecond = make("section", "canvas-second", "card panel canvas-panel");
  const panePickerSecond = make("select", "pane-picker-second");
  const cardSizeSlotSecond = make("span", "card-size-slot-second", "card-size-actions");
  const frameSecond = make("iframe", "canvas-frame-second");
  frameSecond.hidden = true;
  const emptySecond = make("div", "canvas-empty-second");
  const shotSecond = make("img", "canvas-shot-second");
  shotSecond.hidden = true;
  const shotNoteSecond = make("div", "canvas-shot-note-second");
  shotNoteSecond.hidden = true;

  const appSlotMain = make("span", "open-app-slot-main", "open-app-slot");
  const appSlotSecond = make("span", "open-app-slot-second", "open-app-slot");
  const learnSlotMain = make("span", "learn-slot-main", "learn-slot");
  const learnSlotSecond = make("span", "learn-slot-second", "learn-slot");
  canvasMain.append(learnSlotMain, panePickerMain, appSlotMain, cardSizeSlotMain, frameMain, shotMain, shotNoteMain, emptyMain);
  canvasSecond.append(learnSlotSecond, panePickerSecond, appSlotSecond, cardSizeSlotSecond, frameSecond, shotSecond, shotNoteSecond, emptySecond);
  bottom.append(terminalPanel, canvasSecond);
  left.append(minimizedStrip, canvasMain, bottom);

  const assistPanel = make("aside", "assist-panel", "assist-panel");
  const assistSlot = make("div", "assist-slot");
  assistPanel.append(assistSlot);
  main.append(left, assistPanel);

  const opsDrawer = make("aside", "ops-drawer", "ops-drawer");
  opsDrawer.hidden = true;
  opsDrawer.setAttribute("aria-hidden", "true");
  const drawerCloseBtn = make("button", "drawer-close-btn");
  const kanban = make("section", "kanban");
  const opsTabs = make("div", "ops-tabs");
  opsDrawer.append(drawerCloseBtn, kanban, opsTabs);

  doc.body.append(flowSlot, header, startBar, feedback, main, opsDrawer);
  return doc;
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    const res = await handler(body);
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

function makeFakeEventSource() {
  const instances = [];
  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.events = [];
      this.closed = false;
      instances.push(this);
    }
    addEventListener(name) {
      this.events.push(name);
    }
    close() {
      this.closed = true;
    }
  }
  return { FakeEventSource, instances };
}

const flushMicrotasks = () => new Promise((r) => setTimeout(r, 15));

test("R113c: Operation drawer mounts Rules tab next to Alerts, Audit, and Findings and stays lazy until opened", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { FakeEventSource, instances: esInstances } = makeFakeEventSource();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "Rules test", state: "running" }] },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/rules": () => ({
      status: 200,
      body: {
        current: { version: "1", hash: "sha256:v1", by: "human:alice", at: "2026-11-25T09:00:00Z" },
        draft: {
          rows: [
            {
              id: "r1",
              effect: "forbid",
              who: { any_agent: true },
              kind: "endpoint",
              endpoint: { host: "*.example.test" },
            },
          ],
          raw: "",
        },
        versions: [{ version: "1", hash: "sha256:v1", by: "human:alice", at: "2026-11-25T09:00:00Z" }],
        nodes: [{ node: "overlord-1", version: "1", hash: "sha256:v1", result: "applied", at: "2026-11-25T09:00:01Z", on_latest: true }],
      },
    }),
    "PUT /mission/api/rules/draft": () => ({
      status: 200,
      body: { ok: true, cedar: '@id("rule-r1")\nforbid (principal is Agent, action == Action::"net.request", resource is Resource);', errors: [] },
    }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: FakeEventSource,
    sessionStorage: storage,
    location: { search: "", hash: "" },
  });
  await op.ready;

  // Drawer starts closed; tabs include rules alongside alerts, audit, findings
  assert.equal(doc.getElementById("ops-drawer").hidden, true);
  assert.deepEqual(op.drawerTabs().ids, ["alerts", "audit", "findings", "rules"]);

  // While drawer is closed, no /rules HTTP request and no EventSource for rules
  assert.deepEqual(calls.filter((c) => /\/rules/.test(c.url)), []);
  assert.deepEqual(
    esInstances.filter((es) => /\/rules/.test(es.url) || es.events.includes("policy_published") || es.events.includes("policy_applied")),
    [],
  );

  // Open the drawer and click the Rules tab
  doc.getElementById("drawer-toggle-btn").dispatch("click");
  assert.equal(doc.getElementById("ops-drawer").hidden, false);

  const rulesTabBtn = doc
    .getElementById("ops-tabs")
    .querySelectorAll("button")
    .find((b) => b.dataset?.tab === "rules");
  assert.ok(rulesTabBtn, "Rules tab button must exist");
  rulesTabBtn.dispatch("click");
  await flushMicrotasks();

  // Opening Rules tab triggers GET /mission/api/rules and renders rule sentence in #tab-rules
  assert.equal(calls.filter((c) => c.method === "GET" && c.url === "/mission/api/rules").length, 1);
  const rulesPanel = doc.getElementById("tab-rules");
  assert.ok(rulesPanel, "#tab-rules panel must exist");
  assert.match(rulesPanel.textContent, /No agent may reach \*\.example\.test/);

  // Clicking Save draft sends PUT /mission/api/rules/draft and updates status to "Draft saved."
  const saveDraftBtn = rulesPanel.querySelector('[data-action="save-draft"]');
  assert.ok(saveDraftBtn, '[data-action="save-draft"] button must exist');
  saveDraftBtn.dispatch("click");
  await flushMicrotasks();

  assert.equal(calls.filter((c) => c.method === "PUT" && c.url === "/mission/api/rules/draft").length, 1);
  const statusEl = rulesPanel.querySelector(".rules-status");
  assert.ok(statusEl, ".rules-status must exist");
  assert.equal(statusEl.textContent, "Draft saved.");

  op.close();
});
