// T206b Operation page tests (DOM-free, run through src/ui/operate.static.test.ts).
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs, { readFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { EMPTY_PANE_TEXT, embedCanvasHref, isStaleMissionPane, missionStateWord, mountOperate, startAvailability } from "./operate.mjs";
import { shotProblem } from "./canvas-view.mjs";
import "./loading.test.mjs";
import "./card-size.test.mjs";

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
    dump: () => Object.fromEntries(map.entries()),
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
  const menuNewMission = make("a", "menu-new-mission", "menu-item");
  menuNewMission.href = "./mission-setup.html?new=1";
  const menuArchiveBtn = make("button", "menu-archive-mission-btn", "menu-item");
  const menuCleanupBtn = make("button", "menu-cleanup-missions-btn", "menu-item");
  const menuDeleteBtn = make("button", "menu-delete-mission-btn", "menu-item");
  const menuDeleteArchivedBtn = make("button", "menu-delete-archived-btn", "menu-item");
  const menuSettingsOwner = make("a", "menu-settings-owner", "menu-item");
  menuSettingsOwner.href = "./welcome.html";
  const menuSettingsMissions = make("a", "menu-settings-missions", "menu-item");
  menuSettingsMissions.href = "./mission-setup.html";
  const menuSettingsTeam = make("a", "menu-settings-team", "menu-item");
  menuSettingsTeam.href = "./team.html";
  const menuResetBtn = make("button", "menu-reset-btn", "menu-item");
  const menuConnectBrowserBtn = make("button", "menu-connect-browser-btn", "menu-item");
  operateMenu.append(
    menuNewMission,
    menuArchiveBtn,
    menuCleanupBtn,
    menuDeleteBtn,
    menuDeleteArchivedBtn,
    menuSettingsOwner,
    menuSettingsMissions,
    menuSettingsTeam,
    menuConnectBrowserBtn,
    menuResetBtn,
  );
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
  startBtn.textContent = "Start mission";
  const startState = make("span", "start-state", "start-state");
  const startReason = make("span", "start-reason", "start-reason");
  const continueBtn = make("button", "continue-mission-btn", "btn btn-primary");
  continueBtn.textContent = "Continue";
  continueBtn.hidden = true;
  const stopMissionBtn = make("button", "stop-mission-btn", "btn");
  stopMissionBtn.textContent = "Stop mission";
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

  const resetDialogBackdrop = make("div", "reset-dialog-backdrop", "dialog-backdrop");
  resetDialogBackdrop.hidden = true;
  const resetDialog = make("section", "reset-dialog", "card confirm-dialog");
  const resetDialogError = make("p", "reset-dialog-error", "feedback-line");
  resetDialogError.hidden = true;
  const resetCancelBtn = make("button", "reset-cancel-btn");
  const resetConfirmBtn = make("button", "reset-confirm-btn");
  resetDialog.append(resetDialogError, resetCancelBtn, resetConfirmBtn);
  resetDialogBackdrop.append(resetDialog);

  const browserBackdrop = make("div", "browser-dialog-backdrop", "dialog-backdrop");
  browserBackdrop.hidden = true;
  const browserDialog = make("section", "browser-dialog", "card confirm-dialog");
  const browserError = make("p", "browser-error", "feedback-line");
  browserError.hidden = true;
  browserDialog.append(
    make("a", "browser-download"),
    make("code", "browser-address"),
    make("code", "browser-ticket"),
    make("span", "browser-timer"),
    make("p", "browser-status"),
    make("ul", "browser-tabs"),
    browserError,
    make("button", "browser-new-btn"),
    make("button", "browser-close-btn"),
  );
  browserBackdrop.append(browserDialog);

  const archiveDialogBackdrop = make("div", "archive-dialog-backdrop", "dialog-backdrop");
  archiveDialogBackdrop.hidden = true;
  const archiveDialog = make("section", "archive-dialog", "card confirm-dialog");
  const archiveDialogMessage = make("p", "archive-dialog-message");
  const archiveDialogError = make("p", "archive-dialog-error", "feedback-line");
  archiveDialogError.hidden = true;
  const archiveCancelBtn = make("button", "archive-cancel-btn");
  const archiveConfirmBtn = make("button", "archive-confirm-btn");
  archiveDialog.append(archiveDialogMessage, archiveDialogError, archiveCancelBtn, archiveConfirmBtn);
  archiveDialogBackdrop.append(archiveDialog);

  const cleanupDialogBackdrop = make("div", "cleanup-dialog-backdrop", "dialog-backdrop");
  cleanupDialogBackdrop.hidden = true;
  const cleanupDialog = make("section", "cleanup-dialog", "card confirm-dialog");
  const cleanupDialogMessage = make("p", "cleanup-dialog-message");
  const cleanupDialogError = make("p", "cleanup-dialog-error", "feedback-line");
  cleanupDialogError.hidden = true;
  const cleanupCancelBtn = make("button", "cleanup-cancel-btn");
  const cleanupConfirmBtn = make("button", "cleanup-confirm-btn");
  cleanupDialog.append(cleanupDialogMessage, cleanupDialogError, cleanupCancelBtn, cleanupConfirmBtn);
  cleanupDialogBackdrop.append(cleanupDialog);

  const deleteDialogBackdrop = make("div", "delete-dialog-backdrop", "dialog-backdrop");
  deleteDialogBackdrop.hidden = true;
  const deleteDialog = make("section", "delete-dialog", "card confirm-dialog");
  const deleteDialogTitle = make("h2", "delete-dialog-title");
  const deleteDialogMessage = make("p", "delete-dialog-message");
  const deleteDialogError = make("p", "delete-dialog-error", "feedback-line");
  deleteDialogError.hidden = true;
  const deleteCancelBtn = make("button", "delete-cancel-btn");
  const deleteConfirmBtn = make("button", "delete-confirm-btn");
  deleteDialog.append(deleteDialogTitle, deleteDialogMessage, deleteDialogError, deleteCancelBtn, deleteConfirmBtn);
  deleteDialogBackdrop.append(deleteDialog);

  const stopDialogBackdrop = make("div", "stop-mission-dialog-backdrop", "dialog-backdrop");
  stopDialogBackdrop.hidden = true;
  const stopDialog = make("section", "stop-mission-dialog", "card confirm-dialog");
  const stopDialogMessage = make("p", "stop-mission-dialog-message");
  stopDialogMessage.textContent = "Stop this mission? Its steps end and you get its report. Your own tabs and apps stay open.";
  const stopDialogCancelBtn = make("button", "stop-mission-cancel-btn");
  const stopDialogConfirmBtn = make("button", "stop-mission-confirm-btn");
  stopDialog.append(stopDialogMessage, stopDialogCancelBtn, stopDialogConfirmBtn);
  stopDialogBackdrop.append(stopDialog);

  doc.body.append(flowSlot, header, startBar, feedback, main, opsDrawer, archiveDialogBackdrop, cleanupDialogBackdrop, deleteDialogBackdrop, resetDialogBackdrop, browserBackdrop, stopDialogBackdrop);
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

test("operate.html and operate.mjs follow ember.css, textContent-only, mockup grid, and side drawer", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|localStorage/);
  assert.doesNotMatch(html, /ryzen/i);
  assert.doesNotMatch(js, /ryzen/i);

  const emberIdx = html.indexOf("./theme/ember.css");
  const operateCssIdx = html.indexOf("./operate.css");
  assert.ok(emberIdx >= 0 && operateCssIdx > emberIdx, "ember.css must be linked first");

  for (const id of [
    "#flow-slot",
    "#mission-picker",
    "#refresh-missions-btn",
    "#new-mission-btn",
    "#mission-state",
    "#stage-bar",
    "#mode-slot",
    "#drawer-toggle-btn",
    "#ops-drawer",
    "#drawer-close-btn",
    "#owner-login",
    "#stop-slot",
    "#canvas-main",
    "#canvas-second",
    "#terminal-slot",
    "#kanban",
    "#assist-slot",
    "#ops-tabs",
  ]) {
    assert.ok(html.includes(`id="${id.slice(1)}"`), `missing ${id}`);
  }
  assert.ok(html.includes('href="./mission-setup.html"'), "New mission must link to mission-setup.html");
  assert.ok(html.includes("Plan &amp; alerts"), "drawer button label");
  assert.ok(!/approvals/i.test(html), "R113b: the Operation page html has no approvals tab, badge or label (approvals are in Agent Chat)");

  // Grid order: Main Canvas, Terminal, Canvas 2 in left column; Agent Chat right; Plan & tabs in drawer
  const mainIdx = html.indexOf('id="canvas-main"');
  const termIdx = html.indexOf('id="terminal-panel"');
  const secondIdx = html.indexOf('id="canvas-second"');
  const chatIdx = html.indexOf('id="assist-panel"');
  const drawerIdx = html.indexOf('id="ops-drawer"');
  const kanbanIdx = html.indexOf('id="kanban"');
  const tabsIdx = html.indexOf('id="ops-tabs"');
  assert.ok(
    mainIdx >= 0 && termIdx > mainIdx && secondIdx > termIdx && chatIdx > secondIdx,
    "grid must place Main Canvas top-left, Terminal and Canvas 2 below, Agent Chat right",
  );
  assert.ok(
    drawerIdx > chatIdx && kanbanIdx > drawerIdx && tabsIdx > kanbanIdx,
    "Mission Plan and ops tabs must live inside the side drawer outside the main grid",
  );
  assert.match(css, /grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/);
  assert.match(css, /overflow-wrap:\s*anywhere/);
});

test("mission picker reads ?mission= first, mounts Stop, drawer tabs, and loads live panes only when probe succeeds", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        login: "owner@example.test",
        missions: [
          { mission_id: "m-1", objective: "First", state: "running" },
          { mission_id: "m-2", objective: "Second", state: "planned" },
        ],
      },
    }),
    "GET /mission/api/m-2/kanban": () => ({
      status: 200,
      body: {
        mission_id: "m-2",
        columns: {
          todo: [],
          assigned: [],
          in_progress: [
            { task_id: "t1", title: "Web app", minion: "n1", pane_id: "p1", state: "in_progress" },
            { task_id: "t2", title: "Docs app", minion: "n2", pane_id: "p2", state: "in_progress" },
          ],
          needs_you: [],
          done: [],
        },
        minions: [],
      },
    }),
    "GET /api/panes": () => ({
      status: 200,
      body: {
        panes: [
          { pane_id: "p1", node_id: "n1", node_name: "node-1", title: "App One" },
          { pane_id: "p2", node_id: "n2", node_name: "node-2", title: "App Two" },
        ],
      },
    }),
    "GET /canvas/?pane=n1%00p1&embed=1": () => ({ status: 200, body: {} }),
    "GET /canvas/?pane=n2%00p2&embed=1": () => ({ status: 200, body: {} }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /mission/api/m-2/mode": () => ({ status: 200, body: { mode: "advisor", scope: "mission" } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /mission/api/m-2/audit": () => ({ status: 200, body: { rows: [], verified: { ok: true, count: 0 } } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "?mission=m-2", hash: "" },
  });
  await op.ready;

  assert.equal(doc.getElementById("mission-picker").value, "m-2");
  assert.equal(doc.getElementById("mission-state").textContent, "planned");
  assert.equal(doc.getElementById("owner-login").textContent, "owner@example.test");
  assert.equal(storage.getItem("trellis.operate.mission"), "m-2");
  // the restored selection is posted to the node (R18: attached browser tabs join it)
  const sel = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/selected");
  assert.equal(sel.length, 1);
  assert.deepEqual(sel[0].body, { mission_id: "m-2" });
  await op.selectMission("m-1");
  const sel2 = calls.filter((c) => c.method === "POST" && c.url === "/mission/api/selected");
  assert.deepEqual(sel2[sel2.length - 1].body, { mission_id: "m-1" });
  await op.selectMission("m-2");

  // stage-bar.mjs is on main -> the stage bar is the only mode control; the old chip slot is hidden
  assert.equal(doc.getElementById("mode-slot").hidden, true);

  // Main Canvas defaults to first pane, Canvas 2 to second (different from Main)
  const mainFrame = doc.getElementById("canvas-frame-main");
  const secondFrame = doc.getElementById("canvas-frame-second");
  assert.equal(mainFrame.hidden, false);
  assert.equal(secondFrame.hidden, false);
  assert.equal(mainFrame.src, embedCanvasHref("n1\0p1"));
  assert.equal(secondFrame.src, embedCanvasHref("n2\0p2"));
  assert.notEqual(mainFrame.src, secondFrame.src);

  // Stop and drawer tabs (Alerts, Audit, Findings, Rules; R113b: no Approvals) are mounted
  assert.equal(doc.getElementById("stop-slot").dataset.stopMounted, "1");
  const tabIds = op.drawerTabs().ids;
  assert.deepEqual(tabIds, ["alerts", "audit", "findings", "rules"]);
  assert.ok(op.drawerTabs().open("audit"));
  assert.equal(op.drawerTabs().current(), "audit");

  // Switching pane updates iframe src and remembers per mission in sessionStorage
  const mainPicker = doc.getElementById("pane-picker-main");
  mainPicker.value = "n2\0p2";
  mainPicker.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(mainFrame.src, embedCanvasHref("n2\0p2"));
  assert.equal(storage.getItem("trellis.operate.pane.m-2.main"), "n2\0p2");

  // Switching mission updates remembered mission
  const picker = doc.getElementById("mission-picker");
  picker.value = "m-1";
  picker.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(storage.getItem("trellis.operate.mission"), "m-1");

  op.close();
});

test("R113b: side drawer is closed by default, opens and closes, has Alerts, Audit and Findings but no Approvals tab or badge, and never asks for approvals", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "First", state: "running" }] },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({
      status: 200,
      body: {
        approvals: [
          { request_id: "a1", msg_id: "msg-1", mission_id: "m-1", state: "pending", what: "Run deploy" },
          { request_id: "a2", msg_id: "msg-2", mission_id: "m-1", state: "pending", what: "Restart db" },
        ],
      },
    }),
    "GET /mission/api/approvals?state=all": () => ({
      status: 200,
      body: {
        approvals: [
          { request_id: "a1", msg_id: "msg-1", mission_id: "m-1", state: "pending", what: "Run deploy" },
          { request_id: "a2", msg_id: "msg-2", mission_id: "m-1", state: "pending", what: "Restart db" },
        ],
      },
    }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "", hash: "" },
  });
  await op.ready;

  const drawer = doc.getElementById("ops-drawer");
  const toggleBtn = doc.getElementById("drawer-toggle-btn");
  const closeBtn = doc.getElementById("drawer-close-btn");

  assert.equal(drawer.hidden, true);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");
  // R113b: approvals live in Agent Chat only: two pending approvals leave no tab, no badge and no request from this page.
  assert.deepEqual(op.drawerTabs().ids, ["alerts", "audit", "findings", "rules"]);
  assert.equal(doc.getElementById("approvals-badge"), null, "no approvals badge on the drawer button");
  assert.equal(doc.getElementById("menu-approvals-badge"), null, "no approvals badge in the menu");
  assert.deepEqual(calls.filter((c) => /\/approvals/.test(c.url)), [], "the page never asks for approvals itself");

  toggleBtn.dispatch("click");
  assert.equal(drawer.hidden, false);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "true");

  closeBtn.dispatch("click");
  assert.equal(drawer.hidden, true);
  assert.equal(toggleBtn.getAttribute("aria-expanded"), "false");

  toggleBtn.dispatch("click");
  assert.equal(drawer.hidden, false);
  doc.body.dispatch("keydown", { key: "Escape" });
  assert.equal(drawer.hidden, true);

  op.close();
});

test("failing pane URL shows clean empty state and never loads an iframe", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "owner@example.test", missions: [{ mission_id: "m-fail", objective: "Fail", state: "running" }] },
    }),
    "GET /mission/api/m-fail/kanban": () => ({
      status: 200,
      body: {
        mission_id: "m-fail",
        columns: {
          in_progress: [{ task_id: "t1", title: "Broken", minion: "n1", pane_id: "p-bad", state: "in_progress" }],
        },
        minions: [],
      },
    }),
    "GET /api/panes": () => ({
      status: 200,
      body: { panes: [{ pane_id: "p-bad", node_id: "n1", node_name: "node-1", title: "Broken App" }] },
    }),
    "GET /canvas/?pane=n1%00p-bad&embed=1": () => ({
      status: 502,
      body: { error: { code: "E_UNAVAILABLE", message: "bad gateway" } },
    }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "", hash: "" },
  });
  await op.ready;

  const mainFrame = doc.getElementById("canvas-frame-main");
  const mainEmpty = doc.getElementById("canvas-empty-main");
  assert.equal(mainFrame.hidden, true);
  assert.equal(mainFrame.src || "", "");
  assert.equal(mainEmpty.hidden, false);
  assert.equal(mainEmpty.textContent, EMPTY_PANE_TEXT);

  op.close();
});

test("sample-data mode shows only Sample data tag, no HTTP 404 banners, and clean empty canvas", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 503,
      body: { error: { code: "E_UNAVAILABLE", message: "missions backend unavailable" } },
    }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "", hash: "" },
  });
  await op.ready;

  assert.equal(doc.getElementById("sample-tag").hidden, false);
  assert.equal(doc.getElementById("operate-feedback").hidden, true);
  assert.equal(doc.getElementById("operate-feedback").textContent, "");
  assert.match(op.state().lastError, /E_UNAVAILABLE/);
  assert.equal(doc.getElementById("mission-picker").value, "m-sample-1");
  assert.equal(doc.getElementById("canvas-frame-main").hidden, true);
  assert.equal(doc.getElementById("canvas-empty-main").hidden, false);
  assert.equal(doc.getElementById("canvas-empty-main").textContent, EMPTY_PANE_TEXT);

  op.close();
});

test("drawer tabs work when HTMLCollection lacks .some", async () => {
  class FakeHTMLCollection {
    #items;
    constructor(items) {
      this.#items = items;
    }
    get length() {
      return this.#items.length;
    }
    item(i) {
      return this.#items[i] ?? null;
    }
    flatMap(fn) {
      return this.#items.flatMap(fn);
    }
    map(fn) {
      return this.#items.map(fn);
    }
    push(...args) {
      return this.#items.push(...args);
    }
    splice(...args) {
      return this.#items.splice(...args);
    }
    [Symbol.iterator]() {
      return this.#items[Symbol.iterator]();
    }
  }
  const prevHTMLCollection = globalThis.HTMLCollection;
  globalThis.HTMLCollection = FakeHTMLCollection;

  try {
    const doc = makeOperateDom();
    const origCreate = doc.createElement.bind(doc);
    doc.createElement = (tag) => {
      const el = origCreate(tag);
      let raw = el.children;
      Object.defineProperty(el, "children", {
        get() {
          return new FakeHTMLCollection(raw);
        },
        set(v) {
          raw = v;
        },
      });
      return el;
    };

    const opsTabs = doc.createElement("div");
    opsTabs.id = "ops-tabs";
    const oldTabs = doc.getElementById("ops-tabs");
    oldTabs.parentNode.append(opsTabs);
    oldTabs.remove();

    const { fetch } = makeFakeFetch({
      "GET /mission/api/missions": () => ({
        status: 200,
        body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "First", state: "running" }] },
      }),
      "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
      "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
      "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    });

    const op = mountOperate(doc, {
      fetch,
      EventSource: null,
      sessionStorage: makeMemoryStorage(),
      location: { search: "", hash: "" },
    });
    await op.ready;

    assert.ok(op.drawerTabs().open("alerts"));
    await new Promise((r) => setTimeout(r, 10));
    assert.doesNotMatch(doc.getElementById("ops-tabs").textContent, /This tab failed/);

    op.close();
  } finally {
    globalThis.HTMLCollection = prevHTMLCollection;
  }
});

test("alerts drawer tab reads bare array from /chat and terminal slot remounts on mission switch", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const termMounts = [];
  let termCloses = 0;

  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        login: "owner@example.test",
        missions: [
          { mission_id: "m-1", objective: "First", state: "running" },
          { mission_id: "m-2", objective: "Second", state: "planned" },
        ],
      },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /mission/api/m-2/kanban": () => ({ status: 200, body: { mission_id: "m-2", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "advisor" } }),
    "GET /mission/api/m-2/mode": () => ({ status: 200, body: { mode: "advisor" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /mission/api/m-1/chat": () => ({
      status: 200,
      body: [
        { id: "c1", type: "note", text: "ignored note" },
        { id: "c2", type: "alert", text: "Disk almost full" },
      ],
    }),
    "GET /mission/api/m-2/chat": () => ({
      status: 200,
      body: [],
    }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "", hash: "" },
    mountTerminal: (_slot, ctx) => {
      termMounts.push(ctx.missionId);
      return {
        close() {
          termCloses += 1;
        },
      };
    },
  });
  await op.ready;

  assert.deepEqual(termMounts, ["m-1"]);
  assert.equal(termCloses, 0);

  assert.ok(op.drawerTabs().open("alerts"));
  await new Promise((r) => setTimeout(r, 10));
  const alertsBadge = doc.getElementById("ops-tabs").textContent;
  assert.match(alertsBadge, /1/);
  assert.match(alertsBadge, /Disk almost full/);

  const picker = doc.getElementById("mission-picker");
  picker.value = "m-2";
  picker.dispatch("change");
  await new Promise((r) => setTimeout(r, 10));

  assert.deepEqual(termMounts, ["m-1", "m-2"]);
  assert.equal(termCloses, 1);

  op.close();
});

test("operate.html header menu entries, targets, and reset dialog copy match contract", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  assert.match(html, /id="new-mission-btn"[^>]*href="\.\/mission-setup\.html\?new=1"/);
  assert.match(html, /id="menu-toggle-btn"[^>]*class="btn btn-small ghost"[^>]*>[\s\S]*☰ Menu[\s\S]*<\/button>/);
  assert.match(html, /id="menu-new-mission"[^>]*href="\.\/mission-setup\.html\?new=1"[^>]*>New mission<\/a>/);
  assert.match(html, /id="menu-settings-owner"[^>]*href="\.\/welcome\.html"[^>]*>Owner and AI<\/a>/);
  assert.match(html, /id="menu-settings-missions"[^>]*href="\.\/mission-setup\.html"[^>]*>Missions<\/a>/);
  assert.match(html, /id="menu-settings-team"[^>]*href="\.\/team\.html"[^>]*>Team<\/a>/);
  assert.match(html, /id="menu-reset-btn"[^>]*>[\s\S]*Start setup again \(reset\)\.\.\.[\s\S]*<\/button>/);
  assert.match(
    html,
    /Start the setup again from the Welcome page\? Your missions, machines and AI key are kept\./,
  );

  // Menu toggle is the last control of the header's single 64px row (R66: .topbar-right, after .topbar-controls)
  const headMatch = html.match(/<div class="topbar-right">([\s\S]*?)<\/header>/);
  assert.ok(headMatch, "header must have .topbar-right holding the controls and the Menu");
  const firstRow = headMatch[1];
  assert.ok(firstRow.includes('id="menu-toggle-btn"'), "menu toggle must be in the header row");
  assert.ok(firstRow.indexOf('class="topbar-controls"') < firstRow.indexOf('id="menu-toggle-btn"'));
  const afterMenuClose = firstRow.slice(firstRow.indexOf('id="menu-reset-btn"'));
  const afterResetButton = afterMenuClose.slice(afterMenuClose.indexOf("</button>") + "</button>".length);
  assert.doesNotMatch(afterResetButton, /<(?:button|a|select|input)\b/i, "menu toggle must be the last control in the header row");

  // The header row never wraps (R66); the dropdown is bounded inside the viewport
  assert.match(css, /\.topbar\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.topbar-brand,\s*\.topbar-controls,\s*\.topbar-right\s*\{[^}]*flex-wrap:\s*nowrap/);
  assert.match(css, /\.operate-menu\s*\{[^}]*right:\s*0;[^}]*max-width:\s*calc\(100vw - 16px\)/);
});

test("menu opens/closes, Reset setup opens dialog, Cancel closes without fetch, Reset posts confirm and navigates", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  let failReset = true;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "owner@example.test", missions: [{ mission_id: "m-1", state: "running", objective: "Run" }] },
    }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { columns: {} } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "POST /mission/api/flow/reset": (body) => {
      assert.deepEqual(body, { confirm: "reset" });
      if (failReset) {
        return { status: 400, body: { error: { code: "E_BAD_REQUEST", message: "confirm word missing" } } };
      }
      return { status: 200, body: { step: "welcome" } };
    },
  });

  const navigated = [];
  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: storage,
    location: { search: "", hash: "" },
    navigate: (url) => navigated.push(url),
  });
  await op.ready;

  const menuToggle = doc.getElementById("menu-toggle-btn");
  const menu = doc.getElementById("operate-menu");
  const backdrop = doc.getElementById("reset-dialog-backdrop");
  const resetErr = doc.getElementById("reset-dialog-error");

  assert.equal(menu.hidden, true);
  assert.equal(backdrop.hidden, true);

  // Open menu, then click outside to close
  menuToggle.click();
  assert.equal(menu.hidden, false);
  assert.equal(menuToggle.getAttribute("aria-expanded"), "true");
  doc.getElementById("owner-login").click();
  assert.equal(menu.hidden, true);

  // Open menu, click Reset setup... -> closes menu, opens dialog
  menuToggle.click();
  doc.getElementById("menu-reset-btn").click();
  assert.equal(menu.hidden, true);
  assert.equal(backdrop.hidden, false);

  // Cancel closes dialog without calling reset endpoint
  const callsBeforeCancel = calls.length;
  doc.getElementById("reset-cancel-btn").click();
  assert.equal(backdrop.hidden, true);
  assert.equal(calls.length, callsBeforeCancel);

  // Open dialog again and confirm when server returns error -> shows body.error.message
  doc.getElementById("menu-reset-btn").click();
  assert.equal(backdrop.hidden, false);
  assert.equal(await op.submitReset(), false);
  assert.equal(resetErr.hidden, false);
  assert.equal(resetErr.textContent, "confirm word missing");
  assert.deepEqual(navigated, []);

  // Confirm when server succeeds -> navigates to welcome.html
  failReset = false;
  doc.getElementById("reset-confirm-btn").click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(backdrop.hidden, true);
  assert.deepEqual(navigated, ["./welcome.html"]);

  op.close();
});

test("Open app...: the new pane shows in that canvas at once, is in both pickers, survives a refresh, and can be closed", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    // the board already has a task pane: an owner-opened pane must still show (it is not on the board)
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: { in_progress: [{ task_id: "t1", title: "Web", minion: "n1", pane_id: "p1", state: "in_progress" }] }, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [{ pane_id: "p1", node_id: "n1", node_name: "node-1", title: "Web" }] } }),
    "GET /canvas/?pane=n1%00p1&embed=1": () => ({ status: 200, body: {} }),
    "GET /canvas/?pane=n1%00p-new&embed=1": () => ({ status: 200, body: {} }),
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "n1", host: "node-1", online: true, state: "active" }] } }),
    "GET /mission/api/missions/m-1/open-app?node_id=n1": () => ({ status: 200, body: { apps: [] } }),
    "POST /mission/api/missions/m-1/open-app": (b) => ({ status: 200, body: { pane_id: "p-new", node_id: b.node_id, url: b.url } }),
    "POST /mission/api/missions/m-1/close-app": () => ({ status: 200, body: { pane_id: "p-new", node_id: "n1" } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "?mission=m-1", hash: "" } });
  await op.ready;
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const mainSlot = doc.getElementById("open-app-slot-main");
  const secondSlot = doc.getElementById("open-app-slot-second");
  assert.ok(mainSlot.querySelector(".open-app-btn") && secondSlot.querySelector(".open-app-btn"), "a button in each canvas header");
  assert.equal(mainSlot.querySelector(".open-app-close").hidden, doc.getElementById("pane-picker-main").value === "", "Close app shows exactly when the canvas shows an app");

  // Canvas 2: open a new host (allow box ticked)
  secondSlot.querySelector(".open-app-btn").click();
  await tick();
  const url = secondSlot.querySelector(".open-app-url");
  url.value = "http://wiki.lan:3000/";
  url.dispatch("input");
  assert.equal(secondSlot.querySelector(".open-app-open").disabled, true);
  const box = secondSlot.querySelector(".open-app-allow-box");
  box.checked = true;
  box.dispatch("change");
  secondSlot.querySelector(".open-app-open").click();
  await tick();
  await tick();
  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/open-app"));
  assert.deepEqual(post.body, { node_id: "n1", url: "http://wiki.lan:3000/", canvas: "second", allow: true, real_browser: false });
  assert.equal(doc.getElementById("canvas-frame-second").src, embedCanvasHref("n1\0p-new"), "shown in Canvas 2 at once");
  assert.equal(doc.getElementById("canvas-frame-main").src, embedCanvasHref("n1\0p1"), "Main Canvas unchanged");
  for (const id of ["pane-picker-main", "pane-picker-second"]) {
    const values = doc.getElementById(id).querySelectorAll("option").map((o) => o.value);
    assert.ok(values.includes("n1\0p-new"), `${id} lists the new pane`);
  }
  assert.equal(secondSlot.querySelector(".open-app-close").hidden, false, "closable while shown");
  assert.equal(mainSlot.querySelector(".open-app-close").hidden, false, "Main canvas shows a board app: its own Close app is there too");
  assert.equal(storage.getItem("trellis.operate.pane.m-1.second"), "n1\0p-new");

  // a refresh keeps the owner pane (it is not on the board)
  await op.refresh("m-1");
  await tick();
  assert.ok(doc.getElementById("pane-picker-main").querySelectorAll("option").some((o) => o.value === "n1\0p-new"));
  assert.equal(doc.getElementById("canvas-frame-second").src, embedCanvasHref("n1\0p-new"));

  // close it
  secondSlot.querySelector(".open-app-close").click();
  await tick();
  await tick();
  const close = calls.find((c) => c.method === "POST" && c.url.endsWith("/close-app"));
  assert.deepEqual(close.body, { node_id: "n1", pane_id: "p-new" });
  assert.equal(doc.getElementById("canvas-frame-second").hidden, true);
  assert.ok(!doc.getElementById("pane-picker-main").querySelectorAll("option").some((o) => o.value === "n1\0p-new"));
  assert.equal(secondSlot.querySelector(".open-app-close").hidden, true);
  op.close();
});

test("R81: Open app... desktop start shows the started line and adds no desktop row to the pane pickers", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [{ pane_id: "p1", node_id: "n1", node_name: "win-1", title: "App 1", origin: "http://127.0.0.1:4101/" }] } }),
    "GET /canvas/?pane=n1%00p1&embed=1": () => ({ status: 200, body: {} }),
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "n1", host: "win-1", online: true, state: "active" }] } }),
    "GET /mission/api/missions/m-1/open-app?node_id=n1": () => ({ status: 200, body: { apps: [] } }),
    "POST /mission/api/missions/m-1/open-app": (b) => ({
      status: 200,
      body: {
        pane_id: "desktop:7",
        node_id: b.node_id,
        title: "Untitled - Notepad",
        desktop_app: b.desktop_app,
        window: { title: "Untitled - Notepad", process: "notepad.exe", pid: 7 },
      },
    }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "?mission=m-1", hash: "" } });
  await op.ready;
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const slot = doc.getElementById("open-app-slot-main");
  slot.querySelector(".open-app-btn").click();
  await tick();

  const input = slot.querySelector(".open-app-url");
  input.value = "notepad";
  input.dispatch("input");
  assert.equal(slot.querySelector(".open-app-allow").hidden, true);
  slot.querySelector(".open-app-open").click();
  await tick();
  await tick();

  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/open-app"));
  assert.deepEqual(post.body, { node_id: "n1", desktop_app: "notepad", canvas: "main" });
  assert.equal(slot.querySelector(".open-app-started").hidden, false);
  assert.equal(
    slot.querySelector(".open-app-started").textContent,
    'notepad started on win-1 (window "Untitled - Notepad"); the agent can read and use it.',
  );
  for (const id of ["pane-picker-main", "pane-picker-second"]) {
    const values = doc.getElementById(id).querySelectorAll("option").map((o) => o.value);
    assert.equal(values.some((v) => v.includes("desktop:")), false, `${id} must not list desktop panes`);
  }
  assert.equal(doc.getElementById("canvas-frame-main").src, embedCanvasHref("n1\0p1"), "Main Canvas unchanged");
  op.close();
});

test("Open app... unreachable: the kept pane shows in the canvas with the reason in the frame address, and Try again closes and reopens", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const msg = "node-1 could not reach wiki.lan:3000 (the connection was refused; nothing is listening there)";
  const failedHref = embedCanvasHref("n1\0p-bad", msg);
  assert.match(failedHref, /&nav_error=node-1%20could%20not%20reach/);
  assert.equal(embedCanvasHref("n1\0p-bad"), "/canvas/?pane=n1%00p-bad&embed=1", "no message, no param");
  let posts = 0;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    [`GET ${failedHref}`]: () => ({ status: 200, body: {} }),
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "n1", host: "node-1", online: true, state: "active" }] } }),
    "GET /mission/api/missions/m-1/open-app?node_id=n1": () => ({ status: 200, body: { apps: [{ url: "http://wiki.lan:3000/", host: "wiki.lan:3000", source: "mission" }] } }),
    "POST /mission/api/missions/m-1/open-app": () => (++posts === 1
      ? { status: 502, body: { error: { code: "E_UNREACHABLE", message: msg, pane_id: "p-bad" } } }
      : { status: 502, body: { error: { code: "E_UNREACHABLE", message: msg, pane_id: "p-bad2" } } }),
    "POST /mission/api/missions/m-1/close-app": () => ({ status: 200, body: { pane_id: "p-bad", node_id: "n1" } }),
  });
  const op = mountOperate(doc, { fetch, storage });
  await op.ready;
  const tick = () => new Promise((r) => setTimeout(r, 0));
  await tick();
  const slot = doc.getElementById("open-app-slot-main");
  slot.querySelector(".open-app-btn").click();
  await tick();
  await tick();
  slot.querySelector(".open-app-machine").value = "n1";
  slot.querySelector(".open-app-url").value = "http://wiki.lan:3000/";
  slot.querySelector(".open-app-url").dispatch("input");
  slot.querySelector(".open-app-open").click();
  await tick();
  await tick();
  assert.equal(slot.querySelector(".open-app-error").textContent, msg, "the form says why");
  assert.equal(doc.getElementById("canvas-frame-main").src, failedHref, "the canvas gets the reason, not a blank frame");
  // Try again: the failed pane is closed on its machine and the same address is posted once more
  assert.equal(await op.retryFailedApp("main"), true);
  await tick();
  assert.ok(calls.some((c) => c.method === "POST" && c.url.endsWith("/close-app") && c.body.pane_id === "p-bad"));
  assert.equal(calls.filter((c) => c.method === "POST" && c.url.endsWith("/open-app")).length, 2);
  op.close();
});

test("operate.html has an Open app slot in each canvas header and operate.css uses only ember tokens for it", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="open-app-slot-main"') && html.includes('id="open-app-slot-second"'));
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  const block = css.slice(css.indexOf('"Open app..."'));
  assert.doesNotMatch(block.replace(/rgba\(0, 0, 0, 0\.35\)/, ""), /#[0-9a-fA-F]{3,6}\b/);
  const src = readFileSync(new URL("./open-app.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|localStorage/);
});

test("operate.css layers topbar, menu, drawer, and dialog above canvas panels without clipping header", () => {
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");

  const ruleBody = (selector) => {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = css.match(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`));
    assert.ok(match, `missing CSS rule for ${selector}`);
    return match[1];
  };

  const zIndexOf = (selector) => {
    const body = ruleBody(selector);
    const match = body.match(/z-index\s*:\s*(-?\d+)\s*;/);
    assert.ok(match, `missing numeric z-index in ${selector}`);
    return Number(match[1]);
  };

  const topbar = ruleBody(".topbar");
  assert.match(topbar, /position\s*:\s*relative\s*;/);
  assert.match(topbar, /overflow\s*:\s*visible\s*;/);
  assert.doesNotMatch(topbar, /overflow\s*:\s*(?:hidden|clip)\s*;/);
  assert.doesNotMatch(ruleBody(".menu-wrap"), /overflow\s*:\s*(?:hidden|clip)\s*;/);

  const shellZ = zIndexOf(".operate-shell");
  const canvasZ = zIndexOf(".canvas-panel");
  const iframeZ = zIndexOf(".canvas-view iframe");
  const topbarZ = zIndexOf(".topbar");
  const drawerZ = zIndexOf(".ops-drawer");
  const menuZ = zIndexOf(".operate-menu");
  const dialogZ = zIndexOf(".dialog-backdrop");

  assert.match(ruleBody(".canvas-panel"), /position\s*:\s*relative\s*;/);
  assert.match(ruleBody(".operate-menu"), /position\s*:\s*absolute\s*;/);
  assert.match(ruleBody(".ops-drawer"), /position\s*:\s*fixed\s*;/);
  assert.match(ruleBody(".dialog-backdrop"), /position\s*:\s*fixed\s*;/);

  assert.ok(iframeZ <= canvasZ, `iframe z-index (${iframeZ}) must not exceed canvas panel (${canvasZ})`);
  assert.ok(topbarZ > shellZ && topbarZ > canvasZ, `topbar (${topbarZ}) must be above shell (${shellZ}) and canvas (${canvasZ})`);
  assert.ok(menuZ > topbarZ && menuZ > canvasZ, `menu (${menuZ}) must be above topbar (${topbarZ}) and canvas (${canvasZ})`);
  assert.ok(drawerZ > canvasZ && drawerZ > topbarZ, `drawer (${drawerZ}) must be above canvas (${canvasZ}) and topbar (${topbarZ})`);
  assert.ok(
    dialogZ > menuZ && dialogZ > drawerZ && dialogZ > canvasZ,
    `dialog (${dialogZ}) must be above menu (${menuZ}), drawer (${drawerZ}), and canvas (${canvasZ})`,
  );
});

test("Agent Chat turns carry context with main_canvas and second_canvas panes", async () => {
  const { mountAssist } = await import("./assist-panel.mjs");
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: {
        login: "owner@example.test",
        missions: [{ mission_id: "m-1", objective: "Test", state: "running" }],
      },
    }),
    "GET /mission/api/missions/m-1/kanban": () => ({
      status: 200,
      body: {
        mission_id: "m-1",
        columns: {
          todo: [],
          assigned: [],
          in_progress: [
            { task_id: "t-1", title: "Task 1", minion: "node-1", pane_id: "p-main", app: "https://app.test" },
            { task_id: "t-2", title: "Task 2", minion: "node-2", pane_id: "p-sec", app: "https://logs.test" },
          ],
          needs_you: [],
          done: [],
        },
      },
    }),
    "GET /api/panes": () => ({
      status: 200,
      body: {
        panes: [
          { pane_id: "p-main", node_id: "node-1", title: "App Home", url: "https://app.test/home" },
          { pane_id: "p-sec", node_id: "node-2", title: "Logs", url: "https://logs.test/tail" },
        ],
      },
    }),
    "GET /canvas/?pane=node-1%00p-main&embed=1": () => ({ status: 200, body: {} }),
    "GET /canvas/?pane=node-2%00p-sec&embed=1": () => ({ status: 200, body: {} }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /mission/api/assist?screen=operate&mission_id=m-1": () => ({ status: 200, body: { messages: [] } }),
    "POST /mission/api/assist": (body) => ({
      status: 200,
      body: { msg_id: "am-1", say: "Clicked Agents", patch: null, echoed: body },
    }),
  });

  const ctrl = mountOperate(doc, {
    fetch,
    sessionStorage: storage,
    mountKanban: () => ({ close() {} }),
    mountStop: () => ({ close() {} }),
    mountStageBar: () => ({ close() {} }),
    mountTerminal: () => ({ close() {} }),
    mountFlowNav: () => {},
    mountAssist,
  });
  await ctrl.ready;

  const input = doc.body.querySelector(".assist-input");
  const form = doc.body.querySelector(".assist-form");
  input.value = "click Agents";
  form.dispatch("submit");
  await new Promise((r) => setTimeout(r, 20));

  const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/assist"));
  assert.ok(post, "POST /mission/api/assist should be sent");
  assert.deepEqual(post.body.context, {
    main_canvas: {
      node_id: "node-1",
      pane_id: "p-main",
      url: "https://app.test/home",
      title: "App Home",
    },
    second_canvas: {
      node_id: "node-2",
      pane_id: "p-sec",
      url: "https://logs.test/tail",
      title: "Logs",
    },
  });
  ctrl.close();
});


test("Menu -> Connect my browser: shows a new ticket with the node address and download link, lists attached tabs, a new ticket replaces it, close stops polling", async () => {
  const doc = makeOperateDom();
  let n = 0;
  let status = { connected: false, tabs: [] };
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "POST /mission/api/browser/ticket": () => ({
      status: 200,
      body: { ticket: n++ === 0 ? "ABCD-2345" : "WXYZ-6789", ttl_s: 30, node_id: "ryzen", address: "https://ryzen.tail.example", download: "/get/trellis-browser-ext.zip" },
    }),
    "GET /mission/api/browser/status": () => ({ status: 200, body: status }),
  });
  const intervals = [];
  let clock = 1_000_000;
  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    now: () => clock,
    setInterval: (fn, ms) => (intervals.push({ fn, ms, live: true }), intervals.length),
    clearInterval: (id) => { intervals[id - 1].live = false; },
  });
  await op.ready;
  const backdrop = doc.getElementById("browser-dialog-backdrop");
  assert.equal(backdrop.hidden, true);

  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-connect-browser-btn").click();
  assert.equal(doc.getElementById("operate-menu").hidden, true);
  assert.equal(backdrop.hidden, false);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(doc.getElementById("browser-ticket").textContent, "ABCD-2345");
  assert.equal(doc.getElementById("browser-address").textContent, "https://ryzen.tail.example");
  assert.equal(doc.getElementById("browser-download").href, "/get/trellis-browser-ext.zip");
  assert.match(doc.getElementById("browser-timer").textContent, /valid for 30 s/);
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/mission/api/browser/ticket"));
  assert.match(doc.getElementById("browser-status").textContent, /Waiting for the extension/);

  // 31 s later the ticket is shown as expired
  clock += 31_000;
  intervals.find((i) => i.ms === 1000).fn();
  assert.match(doc.getElementById("browser-timer").textContent, /expired/);
  assert.equal(doc.getElementById("browser-ticket").textContent, "—");

  // the extension connects and attaches a tab: the poll lists it
  status = { connected: true, browser: "Chrome 140", tabs: [{ pane_id: "x-1-abc123", title: "Inbox", url: "https://mail.example.com/inbox" }] };
  await intervals.find((i) => i.ms === 3000).fn();
  await new Promise((r) => setTimeout(r, 10));
  assert.match(doc.getElementById("browser-status").textContent, /Connected \(Chrome 140\): 1 tab attached/);
  assert.equal(doc.getElementById("browser-tabs").children.length, 1);
  assert.match(doc.getElementById("browser-tabs").children[0].textContent, /Inbox · https:\/\/mail\.example\.com\/inbox/);

  doc.getElementById("browser-new-btn").click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(doc.getElementById("browser-ticket").textContent, "WXYZ-6789");

  doc.getElementById("browser-close-btn").click();
  assert.equal(backdrop.hidden, true);
  assert.ok(intervals.every((i) => !i.live), "polling stops when the dialog closes");
  op.close();
});

test("operate.html has the Connect my browser menu item, the install steps and the download link", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.match(html, /id="menu-connect-browser-btn"[^>]*>\s*Connect my browser\.\.\./);
  assert.match(html, /href="\/get\/trellis-browser-ext\.zip"/);
  assert.match(html, /chrome:\/\/extensions/);
  assert.match(html, /Developer mode/);
  assert.match(html, /Load unpacked/);
});

test("operate.css sizes Agent Chat column responsively (clamp 320-440px, R40) and hugs .canvas-view iframe at 16:9 with own scroll bar (R37)", () => {
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  // R66 replaced the clamp() column with a 12-column grid: Agent Chat is span 4 (see the R66 tests below)
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\)/s);
  assert.match(css, /\.canvas-view\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*width:\s*100%/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(css, /\.canvas-view\s+iframe\s*\{[^}]*height:\s*auto/s);

  const canvasCss = readFileSync(new URL("../../canvas/static/app.css", import.meta.url), "utf8");
  assert.match(canvasCss, /body\.embed\s*\{[^}]*overflow:\s*visible/s);
  assert.match(canvasCss, /body\.embed\s+\.canvas-pane\s*\{[^}]*overflow:\s*visible/s);
  assert.match(canvasCss, /body\.embed\s+\.canvas-stage\s*\{[^}]*width:\s*100%/s);
  assert.match(canvasCss, /body\.embed\s+\.canvas-stage\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
});

test("Archive this mission, Show archived + Restore, and Clean up old missions... work through Menu and picker", async () => {
  const doc = makeOperateDom();
  const store = [
    { mission_id: "m-1", objective: "First draft", state: "draft", created_at: "2026-11-25T10:00:00Z" },
    { mission_id: "m-2", objective: "Older done", state: "done", created_at: "2026-11-26T10:00:00Z" },
    { mission_id: "m-3", objective: "Newest blocked", state: "blocked", created_at: "2026-11-27T10:00:00Z" },
    { mission_id: "m-4", objective: "Active run", state: "running", created_at: "2026-11-27T09:00:00Z" },
  ];
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "cheng", missions: store.filter((m) => !m.archived) },
    }),
    "GET /mission/api/missions?include_archived=1": () => ({
      status: 200,
      body: { login: "cheng", missions: store },
    }),
    "POST /mission/api/missions/m-1/archive": () => {
      store[0].archived = true;
      return { status: 200, body: { mission: store[0] } };
    },
    "POST /mission/api/missions/m-1/unarchive": () => {
      delete store[0].archived;
      return { status: 200, body: { mission: store[0] } };
    },
    "POST /mission/api/missions/cleanup": (body) => {
      const keep = new Set(body?.keep ?? []);
      let count = 0;
      for (const m of store) {
        if (!m.archived && m.state !== "running" && !keep.has(m.mission_id)) {
          m.archived = true;
          count++;
        }
      }
      return { status: 200, body: { archived: count, count, mission_ids: [] } };
    },
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
  });
  await op.ready;
  assert.equal(op.state().selectedId, "m-1");

  // Menu -> Archive this mission -> confirm -> selects newest remaining mission (m-3) and hides m-1 from picker
  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-archive-mission-btn").click();
  assert.equal(doc.getElementById("archive-dialog-backdrop").hidden, false);
  assert.match(doc.getElementById("archive-dialog-message").textContent, /First draft/);
  doc.getElementById("archive-confirm-btn").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById("archive-dialog-backdrop").hidden, true);
  assert.equal(op.state().selectedId, "m-3", "selects newest remaining mission after archiving selected");
  assert.equal(
    doc.getElementById("mission-picker").children.some((o) => o.value === "m-1"),
    false,
    "archived mission hidden from picker",
  );

  // Menu -> Clean up old missions... -> shows count (1: m-2; m-3 is selected and m-4 is running) -> confirm
  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-cleanup-missions-btn").click();
  assert.equal(doc.getElementById("cleanup-dialog-backdrop").hidden, false);
  assert.match(doc.getElementById("cleanup-dialog-message").textContent, /Archive 1 old mission/);
  doc.getElementById("cleanup-confirm-btn").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(
    calls.some((c) => c.method === "POST" && c.url === "/mission/api/missions/cleanup" && c.body?.keep?.includes("m-3")),
  );
  assert.deepEqual(
    doc.getElementById("mission-picker").children.map((o) => o.value),
    ["", "m-3", "m-4"], // R138: "No mission" first
  );

  // Show archived toggle -> lists archived missions; selecting m-1 shows Restore button -> Restore unarchives it
  const toggle = doc.getElementById("show-archived-toggle");
  toggle.checked = true;
  toggle.dispatch("change");
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(doc.getElementById("mission-picker").children.some((o) => o.value === "m-1" && o.textContent.includes("(archived)")));

  await op.selectMission("m-1");
  assert.equal(doc.getElementById("restore-mission-btn").hidden, false);
  doc.getElementById("restore-mission-btn").click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById("restore-mission-btn").hidden, true);
  assert.equal(store[0].archived, undefined);
  op.close();
});

test("R39: all Trellis, minion, canvas, and extension buttons share one rounded-rectangle radius (8px)", () => {
  const checks = [
    ["./stage-bar.css", /\.stage-bar-btn\s*\{[^}]*border-radius:\s*8px/s],
    ["./mode.css", /\.mode-seg-btn\s*\{[^}]*border-radius:\s*8px/s],
    ["./stop.css", /\.stop-btn\s*\{[^}]*border-radius:\s*8px/s],
    ["../../canvas/static/theme/ember.css", /\.btn\s*\{[^}]*border-radius:\s*var\(--rad-sm\)/s],
    ["./welcome.css", /\.btn\s*\{[^}]*border-radius:\s*8px/s],
    ["./mission-setup.css", /\.btn\s*\{[^}]*border-radius:\s*8px/s],
    ["./team.css", /\.btn\s*\{[^}]*border-radius:\s*8px/s],
    ["./join.css", /\.btn\s*\{[^}]*border-radius:\s*8px/s],
    ["../../canvas/static/app.css", /\.btn\s*\{[^}]*border-radius:\s*8px/s],
    ["../../browser-ext/static/sidepanel.css", /\.sp-btn\s*\{[^}]*border-radius:\s*8px/s],
  ];
  for (const [rel, rx] of checks) {
    const css = readFileSync(new URL(rel, import.meta.url), "utf8");
    assert.match(css, rx, `${rel} should use border-radius: 8px on buttons`);
  }
  const stageCss = readFileSync(new URL("./stage-bar.css", import.meta.url), "utf8");
  assert.doesNotMatch(stageCss, /\.stage-bar-btn\s*\{[^}]*border-radius:\s*99px/s);
});

test("R41: operate shows loading indicator on refresh button and page progress bar during slow refresh", async () => {
  const doc = makeOperateDom();
  let releaseFetch = null;
  let heldMissions = false;
  const slowFetch = async (url) => {
    const res = {
      ok: true,
      status: 200,
      json: async () =>
        url.includes("/missions")
          ? { login: "owner@example.test", missions: [] }
          : { panes: [], board: null },
    };
    if (url.includes("/missions") && !heldMissions) {
      heldMissions = true;
      return new Promise((resolve) => {
        releaseFetch = () => resolve(res);
      });
    }
    return res;
  };

  const op = mountOperate(doc, {
    fetch: slowFetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
  });

  const refreshBtn = doc.getElementById("refresh-missions-btn");
  const progressBar = doc.body.querySelector(".trellis-progress-bar");
  assert.equal(refreshBtn.disabled, true);
  assert.equal(refreshBtn.classList.contains("is-loading"), true);
  assert.equal(progressBar.hidden, false);

  releaseFetch?.();
  await op.ready;
  assert.equal(refreshBtn.disabled, false);
  assert.equal(refreshBtn.classList.contains("is-loading"), false);
  assert.equal(progressBar.hidden, true);
  op.close();
});

test("R41: operate progress bar keeps working after mountDynamicSlots destroys and remounts stage bar", async () => {
  const { mountStageBar } = await import("./stage-bar.mjs");
  const doc = makeOperateDom();
  let releaseSecond = null;
  let missionCalls = 0;
  const fetchFn = async (url) => {
    const res = {
      ok: true,
      status: 200,
      json: async () => {
        if (/\/missions(\?|$)/.test(url)) {
          return {
            login: "owner@example.test",
            missions: [{ mission_id: "m-1", name: "Alpha", stage: "setting_up", status: "active" }],
          };
        }
        if (url.includes("/stage")) {
          return { mission_id: "m-1", stage: "setting_up", can_override: true };
        }
        return { panes: [], board: null };
      },
    };
    if (/\/missions(\?|$)/.test(url)) {
      missionCalls += 1;
      if (missionCalls === 2) {
        return new Promise((resolve) => {
          releaseSecond = () => resolve(res);
        });
      }
    }
    return res;
  };

  const op = mountOperate(doc, {
    fetch: fetchFn,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    mountStageBar,
  });

  await op.ready;
  const firstBar = doc.body.querySelector(".trellis-progress-bar");
  assert.ok(firstBar);
  assert.equal(firstBar.hidden, true);

  // Trigger a second refresh: stage-bar was destroyed & remounted during the first load,
  // and is destroyed & remounted again on this refresh; the shared progress bar must stay mounted and active.
  const refreshBtn = doc.getElementById("refresh-missions-btn");
  const refreshPromise = op.refresh();
  assert.equal(refreshBtn.disabled, true);
  assert.equal(doc.body.querySelector(".trellis-progress-bar"), firstBar);
  assert.equal(firstBar.hidden, false);

  releaseSecond?.();
  await refreshPromise;
  assert.equal(refreshBtn.disabled, false);
  assert.equal(firstBar.hidden, true);
  op.close();
});

test("R37: operate resizes canvas iframe height from trellis-canvas-height postMessage to avoid double scrollbars", async () => {
  const doc = makeOperateDom();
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
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    window: fakeWin,
  });
  await op.ready;

  const mainFrame = doc.getElementById("canvas-frame-main");
  const secondFrame = doc.getElementById("canvas-frame-second");
  const mainWin = {};
  const secondWin = {};
  mainFrame.style = mainFrame.style ?? {};
  secondFrame.style = secondFrame.style ?? {};
  mainFrame.contentWindow = mainWin;
  secondFrame.contentWindow = secondWin;

  for (const fn of listeners.get("message") ?? []) {
    fn({ origin: "http://localhost:8080", source: mainWin, data: { type: "trellis-canvas-height", height: 632.2 } });
    fn({ origin: "http://localhost:8080", source: secondWin, data: { type: "trellis-canvas-height", height: 391 } });
  }
  assert.equal(mainFrame.style.height, "633px");
  assert.equal(secondFrame.style.height, "391px");
  op.close();
});

test("R34: operate.html menu has Restart agents and Restart Kheira with confirm dialog and reconnect", async () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.match(html, /id="menu-restart-aux-btn"/);
  assert.match(html, /id="menu-restart-all-btn"/);
  assert.match(html, /Restart agents/);
  assert.match(html, /Restart Kheira/);
  assert.match(html, /id="restart-dialog-backdrop"/);

  const doc = makeOperateDom();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  const auxBtn = add("button", "menu-restart-aux-btn");
  add("button", "menu-restart-all-btn");
  const backdrop = add("div", "restart-dialog-backdrop");
  backdrop.hidden = true;
  const title = add("h2", "restart-dialog-title");
  add("p", "restart-dialog-message");
  const errEl = add("p", "restart-dialog-error");
  errEl.hidden = true;
  add("div", "restart-node-wrap");
  add("select", "restart-node-select");
  add("button", "restart-cancel-btn");
  const confirmBtn = add("button", "restart-confirm-btn");

  let reconnected = false;
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [] } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /ops/restart": () => ({ status: 200, body: { ok: true, nodes: [] } }),
    "POST /ops/restart": () => ({ status: 200, body: { ok: true, target: "aux" } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    restartInitialDelayMs: 0,
    restartPollMs: 1,
    onRestartReconnected: () => {
      reconnected = true;
    },
  });
  await op.ready;

  auxBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(backdrop.hidden, false);
  assert.match(title.textContent, /Restart agents/);

  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(reconnected, true);
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/ops/restart"));
  op.close();
});

test("D51: operate page reloads at most once even if Restart reconnects twice", async () => {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  const auxBtn = add("button", "menu-restart-aux-btn");
  add("button", "menu-restart-all-btn");
  const backdrop = add("div", "restart-dialog-backdrop");
  backdrop.hidden = true;
  add("h2", "restart-dialog-title");
  add("p", "restart-dialog-message");
  const errEl = add("p", "restart-dialog-error");
  errEl.hidden = true;
  add("div", "restart-node-wrap");
  add("select", "restart-node-select");
  add("button", "restart-cancel-btn");
  const confirmBtn = add("button", "restart-confirm-btn");

  let reloadCount = 0;
  doc.defaultView = { location: { reload: () => { reloadCount += 1; } } };
  let missionCalls = 0;
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => {
      missionCalls += 1;
      if (missionCalls === 2) return { status: 503, body: {} };
      return { status: 200, body: { login: "owner@example.test", missions: [] } };
    },
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    "GET /ops/restart": () => ({ status: 200, body: { ok: true, nodes: [] } }),
    "POST /ops/restart": () => ({ status: 200, body: { ok: true, target: "aux" } }),
  });

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    restartInitialDelayMs: 0,
    restartPollMs: 1,
    mountAssist: () => ({ close() {} }),
  });
  await op.ready;

  auxBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloadCount, 1);

  auxBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(reloadCount, 1, "reloadedOnce prevents a second location.reload()");
  op.close();
});

// R44: what each canvas slot shows is stored on the main machine; two screens on one mission show the same apps in the same slots.
test("R44: two screens follow one shared canvas state: slots, owner apps and apps an agent opened", async () => {
  const server = { slots: {}, owner_panes: [], agent_panes: [], n: 0 };
  const key = (p) => `${p.node_id}\0${p.pane_id}`;
  const view = () => ({ rev: JSON.stringify([server.slots, server.owner_panes, server.agent_panes]), slots: server.slots, owner_panes: server.owner_panes, agent_panes: server.agent_panes });
  const base = (calls) => makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /canvas/?pane=n1%00p-own&embed=1": () => ({ status: 200, body: {} }),
    "GET /canvas/?pane=n1%00p-agent&embed=1": () => ({ status: 200, body: {} }),
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "n1", host: "node-1", online: true, state: "active" }] } }),
    "GET /mission/api/missions/m-1/open-app?node_id=n1": () => ({ status: 200, body: { apps: [] } }),
    "POST /mission/api/missions/m-1/open-app": (b) => ({ status: 200, body: { pane_id: "p-own", node_id: b.node_id, url: b.url } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  }, calls);
  function screen() {
    const doc = makeOperateDom();
    const inner = base();
    const timers = [];
    const fetch = async (url, init = {}) => {
      const method = (init.method || "GET").toUpperCase();
      const u = new URL(url, "http://x");
      if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
        if (method === "POST") {
          const b = JSON.parse(init.body);
          if (b.op === "slot") server.slots = { ...server.slots, [b.slot]: b.key };
          if (b.op === "add_pane") {
            server.owner_panes = [...server.owner_panes.filter((p) => key(p) !== key(b.pane)), b.pane];
            if (b.slot) server.slots = { ...server.slots, [b.slot]: key(b.pane) };
          }
          if (b.op === "remove_pane") {
            server.owner_panes = server.owner_panes.filter((p) => key(p) !== b.key);
            server.slots = Object.fromEntries(Object.entries(server.slots).map(([s, k]) => [s, k === b.key ? "" : k]));
          }
        }
        const v = view();
        const body = u.searchParams.get("rev") === v.rev ? { rev: v.rev, unchanged: true } : v;
        return { ok: true, status: 200, json: async () => body };
      }
      return inner.fetch(url, init);
    };
    const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" }, canvasSetInterval: (fn) => (timers.push(fn), timers.length), canvasClearInterval: () => {} });
    return { doc, op, poll: async () => { for (const t of timers) await t(); await tick(); } };
  }
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const a = screen();
  const b = screen();
  await a.op.ready;
  await b.op.ready;
  const values = (s, id) => s.doc.getElementById(id).querySelectorAll("option").map((o) => o.value);

  // screen A: the owner opens an app into Canvas 2
  const slot = a.doc.getElementById("open-app-slot-second");
  slot.querySelector(".open-app-btn").click();
  await tick();
  const url = slot.querySelector(".open-app-url");
  url.value = "http://wiki.lan:3000/";
  url.dispatch("input");
  const box = slot.querySelector(".open-app-allow-box");
  box.checked = true;
  box.dispatch("change");
  slot.querySelector(".open-app-open").click();
  await tick();
  await tick();
  assert.equal(server.slots.second, "n1\0p-own", "the slot is stored on the main machine, not in the browser");
  assert.equal(a.doc.getElementById("canvas-frame-second").src, embedCanvasHref("n1\0p-own"));
  assert.notEqual(b.doc.getElementById("canvas-frame-second").src, embedCanvasHref("n1\0p-own"), "B has not looked yet");

  // screen B follows on its next poll: same slot, same app, in both pickers
  await b.poll();
  assert.equal(b.doc.getElementById("canvas-frame-second").src, embedCanvasHref("n1\0p-own"), "B shows the same app in Canvas 2");
  assert.equal(b.doc.getElementById("pane-picker-second").value, "n1\0p-own");
  assert.ok(values(b, "pane-picker-main").includes("n1\0p-own"));

  // an agent opens an app into Main canvas on the main machine: both screens pick it up, in the pickers and the slot
  server.agent_panes = [{ pane_id: "p-agent", node_id: "n1", app: "https://helper.test", url: "https://helper.test/", title: "helper.test", source: "mission_task", agent_id: "helper" }];
  server.slots = { ...server.slots, main: "n1\0p-agent" };
  await a.poll();
  await b.poll();
  for (const s of [a, b]) {
    assert.equal(s.doc.getElementById("pane-picker-main").value, "n1\0p-agent");
    assert.equal(s.doc.getElementById("canvas-frame-main").src, embedCanvasHref("n1\0p-agent"));
    assert.ok(values(s, "pane-picker-second").includes("n1\0p-agent"), "the agent's app is in the picker");
  }
  const second = a.doc.getElementById("canvas-frame-second").src;

  // A picks "No pane" for Main canvas: B follows, and Canvas 2 was not reloaded by the polls
  const pickerA = a.doc.getElementById("pane-picker-main");
  pickerA.value = "";
  pickerA.dispatch("change");
  await tick();
  assert.equal(server.slots.main, "");
  await b.poll();
  assert.equal(b.doc.getElementById("canvas-frame-main").hidden, true);
  assert.equal(b.doc.getElementById("canvas-frame-second").src, second);
  a.op.close();
  b.op.close();
});

test("R43: mountOperate wires maximize/minimize per screen without touching canvas-state or Agent Chat", async () => {
  const doc = makeOperateDom();
  const canvasStatePosts = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (String(url).includes("/canvas-state")) {
      if (method === "POST") canvasStatePosts.push(init.body);
      return { ok: true, status: 200, json: async () => ({ rev: "1", slots: {}, agent_panes: [] }) };
    }
    if (String(url).endsWith("/missions")) {
      return { ok: true, status: 200, json: async () => ({ missions: [{ id: "m1", name: "Test", state: "running", created_at: "2026-11-28T00:00:00Z" }] }) };
    }
    if (String(url).includes("/board")) {
      return { ok: true, status: 200, json: async () => ({ mission: { id: "m1", name: "Test", state: "running" }, tasks: [], panes: [{ pane_id: "p1", node_id: "n1", app: "http://app.test" }] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  let receivedHeaderActions = null;
  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    mountTerminal: (_slot, ctx) => {
      receivedHeaderActions = ctx.headerActions;
      return { close() {} };
    },
    mountAssist: () => ({ close() {} }),
  });

  await new Promise((r) => setTimeout(r, 20));

  assert.ok(receivedHeaderActions, "mountTerminal receives headerActions");
  // D35: Agent Chat has a maximize button and no minimize
  assert.equal(doc.getElementById("assist-panel").querySelectorAll(".card-size-maximize").length, 1);
  assert.equal(doc.getElementById("assist-panel").querySelectorAll(".card-size-minimize").length, 0);

  const frameBefore = doc.getElementById("canvas-frame-main");
  const maxMain = doc.getElementById("canvas-main").querySelector(".card-size-maximize");
  maxMain.click();

  assert.equal(op.cardSize().maximized, "main");
  assert.equal(doc.getElementById("canvas-frame-main"), frameBefore);
  assert.equal(doc.getElementById("terminal-panel").hidden, true);
  assert.equal(doc.getElementById("canvas-second").hidden, true);
  assert.equal(canvasStatePosts.length, 0, "layout choice is per screen, not posted to canvas-state");

  // Restore via strip chip
  doc.getElementById("operate-minimized-strip").querySelector(".card-size-chip").click();
  assert.equal(op.cardSize().maximized, null);
  assert.equal(doc.getElementById("terminal-panel").hidden, false);
  assert.equal(doc.getElementById("canvas-second").hidden, false);

  op.close();
});

test("D19/D20: one Close app per canvas closes whatever it shows; no extra Open button; a detached tab empties the slot on every screen", async () => {
  const tab = { pane_id: "tab1", node_id: "n1", app: "https://t.test", url: "https://t.test/", title: "t.test", source: "browser_ext" };
  const server = { slots: { main: "n1\0tab1" }, owner_panes: [], agent_panes: [tab] };
  const closed = [];
  const posts = [];
  const view = () => ({ rev: JSON.stringify([server.slots, server.owner_panes, server.agent_panes]), slots: server.slots, owner_panes: server.owner_panes, agent_panes: server.agent_panes });
  function screen() {
    const doc = makeOperateDom();
    const inner = makeFakeFetch({
      "GET /mission/api/missions": () => ({ status: 200, body: { login: "a", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
      "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
      "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
      "GET /canvas/?pane=n1%00tab1&embed=1": () => ({ status: 200, body: {} }),
      "POST /mission/api/missions/m-1/close-app": (b) => (closed.push(b), { status: 200, body: { ok: true } }),
      "GET /mission/api/machines": () => ({ status: 200, body: { machines: [] } }),
      "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
      "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
      "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
    }, []);
    const timers = [];
    const fetch = async (url, init = {}) => {
      const u = new URL(url, "http://x");
      if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
        if ((init.method || "GET").toUpperCase() === "POST") {
          const b = JSON.parse(init.body);
          posts.push(b);
          if (b.op === "slot") server.slots = { ...server.slots, [b.slot]: b.key };
        }
        const v = view();
        return { ok: true, status: 200, json: async () => (u.searchParams.get("rev") === v.rev ? { rev: v.rev, unchanged: true } : v) };
      }
      return inner.fetch(url, init);
    };
    const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" }, canvasSetInterval: (fn) => (timers.push(fn), timers.length), canvasClearInterval: () => {} });
    return { doc, op, poll: async () => { for (const t of timers) await t(); await tick(); } };
  }
  const tick = () => new Promise((r) => setTimeout(r, 15));
  const a = screen();
  const b = screen();
  await a.op.ready;
  await b.op.ready;
  for (const s of [a, b]) {
    assert.equal(s.doc.getElementById("open-main-btn"), null, "no Open button that only confirms the pull-down");
    assert.equal(s.doc.getElementById("open-app-slot-main").querySelectorAll(".open-app-close").length, 1, "one Close app per canvas");
    assert.equal(s.doc.getElementById("open-app-slot-main").querySelector(".open-app-close").hidden, false, "Close app shows for an app that was not opened with Open app");
    assert.equal(s.doc.getElementById("open-app-slot-second").querySelector(".open-app-close").hidden, true, "an empty canvas has no Close app");
    assert.equal(s.doc.getElementById("canvas-frame-main").hidden, false);
  }

  // the owner detaches the tab: every screen's next poll empties the slot and hides Close app
  server.agent_panes = [];
  await a.poll();
  await b.poll();
  for (const s of [a, b]) {
    assert.equal(s.doc.getElementById("pane-picker-main").value, "");
    assert.equal(s.doc.getElementById("canvas-frame-main").hidden, true);
    assert.equal(s.doc.getElementById("open-app-slot-main").querySelector(".open-app-close").hidden, true);
  }

  // a tab attached again, shown in Main canvas: Close app closes it on its machine and empties the slot for everyone
  server.agent_panes = [tab];
  server.slots = { main: "n1\0tab1" };
  await a.poll();
  await b.poll();
  a.doc.getElementById("open-app-slot-main").querySelector(".open-app-close").click();
  await tick();
  await tick();
  assert.deepEqual(closed, [{ node_id: "n1", pane_id: "tab1" }]);
  assert.ok(posts.some((x) => x.op === "slot" && x.slot === "main" && x.key === ""));
  await b.poll();
  assert.equal(b.doc.getElementById("canvas-frame-main").hidden, true);
  a.op.close();
  b.op.close();
});

// R51: the owner watches what a minion's agent sees: pickers group each minion's panes, the view polls a picture and stops when hidden.
test("R51: the pickers list a minion's panes under its name; picking one shows a live view that stops when hidden and says when the machine is offline", async () => {
  const server = { slots: { main: "", second: "" }, /* the owner chose "No pane": D34 shows a minion pane by itself only when nothing was chosen */ online: true, shots: 0, frameFail: "" };
  const panes = [{ pane_id: "pa", node_id: "n-eff", title: "Orders console", app: "http://orders.test/", source: "mission_task" }, { pane_id: "pb", node_id: "n-eff", title: "CRM", app: "http://crm.test/" }];
  const inner = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const fail = (status, code) => ({ ok: false, status, json: async () => ({ error: { code, message: "x" } }) });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      if (method === "POST") { const b = JSON.parse(init.body); if (b.op === "slot") server.slots = { ...server.slots, [b.slot]: b.key }; }
      return { ok: true, status: 200, json: async () => ({ rev: JSON.stringify(server.slots), slots: server.slots, owner_panes: [], agent_panes: [] }) };
    }
    if (u.pathname === "/mission/api/machines") return { ok: true, status: 200, json: async () => ({ machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }, { node_id: "n-eff", name: "effibit01", online: server.online }] }) };
    if (u.pathname === "/mission/api/minion-panes") return { ok: true, status: 200, json: async () => ({ panes }) };
    if (u.pathname === "/mission/api/minion-panes/frame") {
      if (server.frameFail) return fail(503, server.frameFail);
      server.shots++;
      return { ok: true, status: 200, json: async () => ({ image: `data:image/jpeg;base64,S${server.shots}` }) };
    }
    return inner.fetch(url, init);
  };
  const doc = makeOperateDom();
  const shotTimers = [];
  const canvasTimers = [];
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" }, canvasSetInterval: (fn) => (canvasTimers.push(fn), canvasTimers.length), canvasClearInterval: () => {}, shotSetInterval: (fn, ms) => (shotTimers.push({ fn, ms, live: true }), shotTimers.length), shotClearInterval: (id) => { shotTimers[id - 1].live = false; }, minionListMs: 0 });
  const tick = () => new Promise((r) => setTimeout(r, 15));
  await op.ready;

  // grouped under the minion's name, "effibit01 - Orders console"
  const picker = doc.getElementById("pane-picker-main");
  const group = picker.querySelectorAll("optgroup")[0];
  assert.equal(group.label, "effibit01");
  // R180: every entry names its machine (the closed picker shows only the entry, not the group)
  assert.deepEqual(group.querySelectorAll("option").map((o) => o.textContent), ["Orders console · effibit01 · by mission", "CRM · effibit01"]);

  // picking one shows the live view, not the canvas frame; the choice is shared (posted to the canvas state)
  picker.value = "n-eff\0pa";
  picker.dispatch("change");
  await tick();
  assert.equal(server.slots.main, "n-eff\0pa");
  assert.equal(doc.getElementById("canvas-frame-main").hidden, true);
  assert.equal(doc.getElementById("canvas-shot-main").hidden, false);
  assert.equal(doc.getElementById("canvas-shot-main").src, "data:image/jpeg;base64,S1");
  assert.equal(shotTimers[0].ms, 2000);

  // it keeps looking while the tab is visible ...
  await shotTimers[0].fn();
  await tick();
  assert.equal(doc.getElementById("canvas-shot-main").src, "data:image/jpeg;base64,S2");
  // ... and asks nothing while hidden
  doc.visibilityState = "hidden";
  const before = server.shots;
  await shotTimers[0].fn();
  await tick();
  assert.equal(server.shots, before);
  doc.visibilityState = "visible";

  // the machine goes offline: the page says so in plain words
  server.online = false;
  server.frameFail = "E_OFFLINE";
  await canvasTimers[0]();
  await tick();
  await shotTimers[0].fn();
  await tick();
  assert.equal(doc.getElementById("canvas-shot-note-main").textContent, "effibit01 is offline. This view comes back when it does.");
  assert.equal(doc.getElementById("pane-picker-main").querySelectorAll("optgroup")[0].label, "effibit01 (offline)");

  // choosing "No pane" stops the view
  picker.value = "";
  picker.dispatch("change");
  await tick();
  assert.equal(shotTimers[0].live, false);
  assert.equal(doc.getElementById("canvas-shot-main").hidden, true);
  op.close();
});

test("D34: with no pane chosen the overlord shows the most recently active minion pane by itself, keeps it, and the owner can still pick another or none", async () => {
  const server = { slots: {}, online: true, shots: 0, frameFail: "" };
  const panes = [{ pane_id: "pa", node_id: "n-eff", title: "Orders console", app: "http://orders.test/", source: "mission_task", active_at: "2026-11-29T09:00:00.000Z" }, { pane_id: "x-1-ab", node_id: "n-eff", title: "God's Eye View", app: "god.example.com", source: "browser_ext", opened_by: "owner", active_at: "2026-11-29T10:00:00.000Z" }];
  const inner = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const fail = (status, code) => ({ ok: false, status, json: async () => ({ error: { code, message: "x" } }) });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      if (method === "POST") { const b = JSON.parse(init.body); if (b.op === "slot") server.slots = { ...server.slots, [b.slot]: b.key }; }
      return { ok: true, status: 200, json: async () => ({ rev: JSON.stringify(server.slots), slots: server.slots, owner_panes: [], agent_panes: [] }) };
    }
    if (u.pathname === "/mission/api/machines") return { ok: true, status: 200, json: async () => ({ machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }, { node_id: "n-eff", name: "effibit01", online: server.online }] }) };
    if (u.pathname === "/mission/api/minion-panes") return { ok: true, status: 200, json: async () => ({ panes }) };
    if (u.pathname === "/mission/api/minion-panes/frame") {
      if (server.frameFail) return fail(503, server.frameFail);
      server.shots++;
      return { ok: true, status: 200, json: async () => ({ image: `data:image/jpeg;base64,S${server.shots}` }) };
    }
    return inner.fetch(url, init);
  };
  const doc = makeOperateDom();
  const shotTimers = [];
  const canvasTimers = [];
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" }, canvasSetInterval: (fn) => (canvasTimers.push(fn), canvasTimers.length), canvasClearInterval: () => {}, shotSetInterval: (fn, ms) => (shotTimers.push({ fn, ms, live: true }), shotTimers.length), shotClearInterval: (id) => { shotTimers[id - 1].live = false; }, minionListMs: 0 });
  const tick = () => new Promise((r) => setTimeout(r, 15));
  await op.ready;
  await tick();

  // nothing was picked: the newest pane (the owner's attached tab) is on screen, named by machine and tab title
  const picker = doc.getElementById("pane-picker-main");
  assert.equal(picker.value, "n-eff\0x-1-ab");
  assert.match(picker.querySelectorAll("optgroup")[0].querySelectorAll("option").map((o) => o.textContent)[1], /^God's Eye View · effibit01 · owner tab · \d{2}:\d{2}$/); // R180: machine + "owner tab"
  assert.equal(doc.getElementById("canvas-shot-main").hidden, false);
  assert.match(doc.getElementById("canvas-shot-main").src, /^data:image\/jpeg;base64,S\d+$/);
  assert.equal(doc.getElementById("canvas-frame-main").hidden, true);
  assert.equal(server.slots.main, undefined, "an automatic view is not a choice posted for every screen");

  // a poll keeps it (no jump), and the owner can pick the other one
  await canvasTimers[0]();
  await tick();
  assert.equal(picker.value, "n-eff\0x-1-ab");
  picker.value = "n-eff\0pa";
  picker.dispatch("change");
  await tick();
  assert.equal(server.slots.main, "n-eff\0pa");
  await canvasTimers[0]();
  await tick();
  assert.equal(picker.value, "n-eff\0pa");

  // "No pane" is a choice too: nothing comes back by itself
  picker.value = "";
  picker.dispatch("change");
  await tick();
  await canvasTimers[0]();
  await tick();
  assert.equal(picker.value, "");
  assert.equal(doc.getElementById("canvas-shot-main").hidden, true);
  op.close();
});


test("D34: an attached tab with no picture yet says it is waiting, not that the machine has no browser", () => {
  assert.equal(shotProblem(Object.assign(new Error("E_UNAVAILABLE: Waiting for the first picture of this tab."), { code: "E_UNAVAILABLE" }), "effibit01"), "Waiting for the first picture of this tab.");
  assert.equal(shotProblem({ code: "E_UNAVAILABLE", message: "x" }, "effibit01"), "effibit01 has no browser to show.");
});


// ---- R66 / R63-R65 / R67c: layout and look of the overlord Operation page ---------------------------------------------

const readStatic = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");

test("R66: grid areas - LEFT span 8 is the nested grid, RIGHT span 4 is #assist-panel alone and spans every row", () => {
  const css = readStatic("./operate.css");
  const html = readStatic("./operate.html");
  assert.match(css, /\.operate-shell\s*\{[^}]*grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\)[^}]*grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^}]*gap:\s*24px[^}]*padding:\s*24px/s);
  assert.match(css, /\.operate-left\s*\{[^}]*grid-column:\s*1\s*\/\s*9[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-left\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^}]*grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)[^}]*gap:\s*24px/s);
  assert.match(css, /#assist-panel\s*\{[^}]*grid-column:\s*9\s*\/\s*13[^}]*grid-row:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-left\s*>\s*#canvas-main\s*\{[^}]*grid-column:\s*1\s*\/\s*-1/s);
  assert.match(css, /\.operate-bottom\s*>\s*#terminal-panel\s*\{[^}]*grid-column:\s*1\s*\/\s*2/s);
  assert.match(css, /\.operate-bottom\s*>\s*#canvas-second\s*\{[^}]*grid-column:\s*2\s*\/\s*3/s);
  // the shell's direct children are .operate-left and #assist-panel, nothing else can enter the right column
  const main = html.slice(html.indexOf('<main id="operate-root"'), html.indexOf("</main>"));
  const topLevel = [...main.matchAll(/\n {6}<(div|aside|section) ([^>]*)>/g)].map((m) => m[2]);
  assert.equal(topLevel.length, 2, `shell children: ${topLevel.join(" | ")}`);
  assert.match(topLevel[0], /class="operate-left"/);
  assert.match(topLevel[1], /id="assist-panel"/);
  const left = main.slice(0, main.indexOf('<aside id="assist-panel"'));
  for (const id of ["canvas-main", "terminal-panel", "canvas-second", "operate-minimized-strip"]) assert.ok(left.includes(`id="${id}"`), `${id} sits inside the left area`);
  // chat input stays at the rail's bottom: the slot grows, the context meter comes after it
  assert.ok(main.indexOf('id="assist-slot"') < main.indexOf('id="context-meter"'));
  // mobile: one column below ~900px, the chat becomes a normal panel
  assert.match(css, /@media\s*\(max-width:\s*899px\)[\s\S]*#assist-panel\s*\{[^}]*height:\s*70vh/);
  // the shared startup picture stays: no new picture files
  assert.doesNotMatch(html + css, /bg-human|bg-shapes/);
  assert.match(html, /\.\/background\.css/);
});

test("R66: the header is a 64px row that never wraps (title left, controls right) plus a 40px step / status row", () => {
  const css = readStatic("./operate.css");
  const html = readStatic("./operate.html");
  assert.match(css, /\.topbar\s*\{[^}]*height:\s*64px[^}]*flex-wrap:\s*nowrap[^}]*padding:\s*0\s+24px/s);
  assert.match(css, /\.stagebar\s*\{[^}]*height:\s*40px[^}]*padding:\s*0\s+24px/s);
  const head = html.slice(html.indexOf("<header"), html.indexOf("</header>"));
  assert.ok(head.indexOf('class="topbar-brand"') < head.indexOf('class="topbar-right"'), "title left, controls right");
  assert.doesNotMatch(head, /id="stage-bar"/, "steps moved out of the title row");
  const bar = html.slice(html.indexOf('<div class="stagebar'), html.indexOf("</div>\n    </div>", html.indexOf('<div class="stagebar')));
  for (const id of ["stage-bar", "stop-slot"]) assert.ok(bar.includes(`id="${id}"`), `${id} in the step row`);
  assert.ok(html.indexOf("</header>") < html.indexOf('<div class="stagebar'));
  assert.match(css, /\.panel\s*\{[^}]*border-radius:\s*var\(--rad\)/s);
  assert.match(css, /\.panel-header\s*\{[^}]*padding:\s*14px\s+20px/s);
});

test("R67: no page-local .btn rules or glass - the shared ember classes carry buttons and panels", () => {
  const css = readStatic("./operate.css");
  assert.doesNotMatch(css, /(^|\n)\.btn(-primary|-small)?\s*\{/);
  assert.doesNotMatch(css, /backdrop-filter/);
  const html = readStatic("./operate.html");
  assert.match(html, /id="new-mission-btn"[^>]*class="btn btn-small btn-primary"/);
});

test("R67c: icon-only and ambiguous controls have a tooltip (title / aria-label)", () => {
  const html = readStatic("./operate.html");
  for (const m of html.matchAll(/<button\b[^>]*>/g)) {
    // buttons with text are labelled by it; the icon-only ones (no text child) must carry a name
    const open = m[0];
    const rest = html.slice(m.index + open.length, html.indexOf("</button>", m.index));
    if (rest.replace(/<svg[\s\S]*?<\/svg>/g, "").trim() === "") assert.match(open, /aria-label=|title=/, `icon-only button: ${open}`);
  }
  assert.match(html, /id="refresh-missions-btn"[^>]*title="Refresh missions"/);
  const sizeMod = readStatic("./card-size.mjs");
  assert.match(sizeMod, /setAttribute\("title", label\)/);
});

/** WCAG contrast of the small caption colours the two pages use, over the lightest backdrop the glass can sit on */
test("R67c: faint small text reaches WCAG AA (>= 4.5:1) on the glass", () => {
  const theme = readStatic("../../canvas/static/theme/ember.css");
  const hex = (name) => {
    const m = theme.match(new RegExp(`${name}:\\s*#([0-9a-fA-F]{6})`));
    assert.ok(m, `token ${name}`);
    return [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16));
  };
  const lum = ([r, g, b]) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const ratio = (a, b) => {
    const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
    return (hi + 0.05) / (lo + 0.05);
  };
  const over = (fg, alpha, bg) => fg.map((c, i) => Math.round(c * alpha + bg[i] * (1 - alpha)));
  // glass = rgba(46,29,20,.60) (+ the .08 cream highlight) over the lightest page tone (the legacy --bg #4a382f)
  const glass = over([255, 226, 196], 0.08, over([46, 29, 20], 0.6, hex("--bg")));
  for (const token of ["--text", "--text-dim", "--muted"]) {
    assert.ok(ratio(hex(token), glass) >= 4.5, `${token} on the glass: ${ratio(hex(token), glass).toFixed(2)}`);
  }
  // every caption rule on the two pages uses one of those tokens, never --faint / --text-faint / --off
  for (const rel of ["./operate.css", "./minion-operate.css", "./kanban.css", "./tabs.css", "./loading.css"]) {
    const css = readStatic(rel);
    assert.doesNotMatch(css, /color:\s*var\(--(faint|text-faint)\)/, `${rel} caption colour`);
  }
  for (const sel of [".picker-label", ".canvas-empty", ".slot-placeholder", ".show-archived-toggle"]) {
    const css = readStatic("./operate.css");
    const m = css.match(new RegExp(`${sel.replace(".", "\\.")}[^{]*\\{[^}]*color:\\s*var\\(--([\\w-]+)\\)`));
    assert.ok(m && ["text", "text-dim", "muted"].includes(m[1]), `${sel} uses an AA colour (${m?.[1]})`);
  }
});

// ---- R70 (v0.10.15): the Start button and the mission state in plain words ----
const STUB = {
  "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
  "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
};

function mountWith(doc, routes, extra = {}) {
  const { fetch, calls } = makeFakeFetch({ ...STUB, ...routes });
  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "", hash: "" },
    startPollMs: 1,
    statePollMs: 0,
    ...extra,
  });
  return { op, calls };
}

const settle = (ms = 25) => new Promise((r) => setTimeout(r, ms));

test("R70: operate.html has the Start bar (button, state, reason) and links start-bar.css", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  for (const id of ["start-bar", "start-mission-btn", "start-state", "start-reason"]) assert.match(html, new RegExp(`id="${id}"`), id);
  assert.match(html, /<link rel="stylesheet" href="\.\/start-bar\.css" \/>/);
  assert.match(html, /id="start-mission-btn"[^>]*>\s*Start mission\s*</);
  // the ids other scripts use stay
  for (const id of ["mission-state", "stop-slot", "stage-bar", "mission-picker", "assist-panel", "menu-archive-mission-btn"]) assert.match(html, new RegExp(`id="${id}"`), id);
});

test("R70: the state words are plain and Start says why it is disabled", () => {
  assert.deepEqual(
    ["draft", "planned", "running", "blocked", "judging", "done", "failed"].map(missionStateWord),
    ["Draft", "Planned", "Running", "Blocked", "Checking result", "Done", "Failed"],
  );
  assert.equal(startAvailability(null).canStart, false);
  assert.match(startAvailability(null).reason, /Pick or create a mission/);
  assert.equal(startAvailability({ state: "draft" }).canStart, true);
  assert.equal(startAvailability({ state: "planned" }).canStart, true);
  for (const st of ["running", "blocked", "judging", "done", "failed"]) {
    const a = startAvailability({ state: st });
    assert.equal(a.canStart, false, st);
    assert.ok(a.reason.length > 10, `${st} has a plain reason`);
  }
  assert.match(startAvailability({ state: "draft", archived: true }).reason, /archived/);
  assert.match(startAvailability({ state: "draft" }, { sampleMode: true }).reason, /sample data/i);
});

test("R70: Start bar shows the selected mission's state and a reason; it follows the picker", async () => {
  const doc = makeOperateDom();
  const missions = [
    { mission_id: "m-1", text: "one", state: "planned", created_at: "2026-11-30T10:00:00Z" },
    { mission_id: "m-2", text: "two", state: "judging", created_at: "2026-11-30T11:00:00Z" },
    { mission_id: "m-3", text: "three", state: "blocked", created_at: "2026-11-30T12:00:00Z" },
  ];
  const { op } = mountWith(doc, { "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions } }) });
  await op.ready;
  const btn = doc.getElementById("start-mission-btn");
  const stateEl = doc.getElementById("start-state");
  assert.equal(op.state().selectedId, "m-1");
  assert.equal(stateEl.textContent, "Planned");
  assert.equal(btn.disabled, false);
  await op.selectMission("m-2");
  assert.equal(stateEl.textContent, "Checking result");
  assert.equal(btn.disabled, true);
  assert.match(doc.getElementById("start-reason").textContent, /Checking result/, "no judgement yet: the judge turn runs");
  await op.selectMission("m-3");
  assert.equal(stateEl.textContent, "Blocked");
  assert.equal(btn.disabled, true);
  assert.match(doc.getElementById("start-reason").textContent, /Approve or deny it in Agent Chat/, "R80: approvals are Agent Chat messages, not a drawer to open");
  assert.doesNotMatch(doc.getElementById("start-reason").textContent, /Plan & (approvals|alerts)/);
  op.close();
});

test("R70: Start on a planned mission posts /mission/api/<id>/start and shows Running", async () => {
  const doc = makeOperateDom();
  const m = { mission_id: "m-1", text: "go", state: "planned", created_at: "2026-11-30T10:00:00Z" };
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [m] } }),
    "POST /mission/api/m-1/start": () => {
      m.state = "running";
      return { status: 200, body: { mission_id: "m-1", state: "running", task_ids: ["t1"] } };
    },
  });
  await op.ready;
  doc.getElementById("start-mission-btn").click();
  await settle();
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/start"));
  assert.equal(calls.some((c) => c.method === "PATCH"), false, "a planned mission is not planned again");
  assert.equal(doc.getElementById("start-state").textContent, "Running");
  assert.equal(doc.getElementById("start-mission-btn").disabled, true);
  assert.match(doc.getElementById("start-reason").textContent, /already running/);
  op.close();
});

test("R70: Start on a draft plans it first (the edit path, then waits for Planned), then starts it", async () => {
  const doc = makeOperateDom();
  const m = { mission_id: "m-1", text: "check the flights", state: "draft", created_at: "2026-11-30T10:00:00Z" };
  let polls = 0;
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [m] } }),
    "PATCH /mission/api/missions/m-1": () => ({ status: 200, body: { mission: m } }),
    "GET /mission/api/missions/m-1": () => {
      polls++;
      if (polls >= 3) m.state = "planned";
      return { status: 200, body: { mission: m } };
    },
    "POST /mission/api/m-1/start": () => {
      m.state = "running";
      return { status: 200, body: { mission_id: "m-1", state: "running", task_ids: [] } };
    },
  });
  await op.ready;
  assert.equal(doc.getElementById("start-state").textContent, "Draft");
  doc.getElementById("start-mission-btn").click();
  await settle();
  assert.equal(doc.getElementById("start-mission-btn").disabled, true, "disabled while planning");
  await settle(60);
  const order = calls.filter((c) => c.url.includes("m-1") && c.method !== "GET" || (c.method === "GET" && c.url === "/mission/api/missions/m-1")).map((c) => `${c.method} ${c.url}`);
  assert.equal(order[0], "PATCH /mission/api/missions/m-1");
  assert.equal(order.at(-1), "POST /mission/api/m-1/start");
  assert.ok(polls >= 3);
  assert.deepEqual(calls.find((c) => c.method === "PATCH").body, { text: "check the flights" });
  assert.equal(doc.getElementById("start-state").textContent, "Running");
  op.close();
});

test("R70: a draft that cannot be planned says why and does not start", async () => {
  const doc = makeOperateDom();
  const m = { mission_id: "m-1", text: "x", state: "draft", created_at: "2026-11-30T10:00:00Z" };
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [m] } }),
    "PATCH /mission/api/missions/m-1": () => ({ status: 200, body: { mission: m } }),
    "GET /mission/api/missions/m-1": () => {
      m.plan_error = "The planner is not ready yet.";
      return { status: 200, body: { mission: m } };
    },
  });
  await op.ready;
  doc.getElementById("start-mission-btn").click();
  await settle(60);
  assert.match(doc.getElementById("start-reason").textContent, /Planning did not finish: The planner is not ready yet\./);
  assert.equal(doc.getElementById("start-reason").className.includes("is-error"), true);
  assert.equal(calls.some((c) => c.url === "/mission/api/m-1/start"), false);
  assert.equal(doc.getElementById("start-mission-btn").disabled, false, "the owner can try again");
  op.close();
});

test("R70: Start is disabled with a reason for sample data and for an archived mission", async () => {
  const doc = makeOperateDom();
  const { op } = mountWith(doc, {});
  await op.ready;
  assert.equal(doc.getElementById("start-mission-btn").disabled, true);
  assert.match(doc.getElementById("start-reason").textContent, /sample data/i);
  op.close();
});

// ---- R71 (v0.10.15): a real Delete ----
test("R71: Menu -> Delete this mission... confirms, sends DELETE, and the mission leaves the picker for good", async () => {
  const doc = makeOperateDom();
  const store = [
    { mission_id: "m-1", text: "old", state: "draft", created_at: "2026-11-25T10:00:00Z" },
    { mission_id: "m-2", text: "newer", state: "done", created_at: "2026-11-26T10:00:00Z" },
    { mission_id: "m-3", text: "busy", state: "running", created_at: "2026-11-27T10:00:00Z" },
  ];
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: store } }),
    "DELETE /mission/api/missions/m-1": () => {
      store.splice(0, 1);
      return { status: 200, body: { mission_id: "m-1" } };
    },
  });
  await op.ready;
  assert.equal(op.state().selectedId, "m-1");
  doc.getElementById("menu-toggle-btn").click();
  assert.equal(doc.getElementById("menu-delete-mission-btn").disabled, false);
  doc.getElementById("menu-delete-mission-btn").click();
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, false);
  assert.match(doc.getElementById("delete-dialog-message").textContent, /Delete "old" for good/);
  assert.equal(calls.some((c) => c.method === "DELETE"), false, "nothing is deleted before the confirm");
  doc.getElementById("delete-cancel-btn").click();
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, true);
  assert.equal(calls.some((c) => c.method === "DELETE"), false, "Cancel deletes nothing");
  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-delete-mission-btn").click();
  doc.getElementById("delete-confirm-btn").click();
  await settle();
  assert.ok(calls.some((c) => c.method === "DELETE" && c.url === "/mission/api/missions/m-1"));
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, true);
  assert.deepEqual(doc.getElementById("mission-picker").children.map((o) => o.value), ["", "m-2", "m-3"]); // R138: "No mission" first
  assert.equal(op.state().selectedId, "m-3", "selects the newest remaining mission");
  // a running mission cannot be deleted from the menu
  assert.equal(doc.getElementById("menu-delete-mission-btn").disabled, true);
  op.close();
});

test("R71: Menu -> Delete all archived... counts them, confirms, and posts delete-archived", async () => {
  const doc = makeOperateDom();
  const store = [
    { mission_id: "m-1", text: "live", state: "draft", created_at: "2026-11-25T10:00:00Z" },
    { mission_id: "m-2", text: "a", state: "done", archived: true, created_at: "2026-11-26T10:00:00Z" },
    { mission_id: "m-3", text: "b", state: "failed", archived: true, created_at: "2026-11-27T10:00:00Z" },
  ];
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: store.filter((m) => !m.archived) } }),
    "GET /mission/api/missions?include_archived=1": () => ({ status: 200, body: { login: "cheng", missions: store } }),
    "POST /mission/api/missions/delete-archived": () => {
      const ids = store.filter((m) => m.archived).map((m) => m.mission_id);
      for (const id of ids) store.splice(store.findIndex((m) => m.mission_id === id), 1);
      return { status: 200, body: { deleted: ids.length, mission_ids: ids } };
    },
  });
  await op.ready;
  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-delete-archived-btn").click();
  await settle();
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, false);
  assert.match(doc.getElementById("delete-dialog-message").textContent, /Delete 2 archived missions for good/);
  assert.match(doc.getElementById("delete-confirm-btn").textContent, /Delete 2 missions/);
  doc.getElementById("delete-confirm-btn").click();
  await settle();
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/mission/api/missions/delete-archived"));
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, true);
  assert.deepEqual(store.map((m) => m.mission_id), ["m-1"]);
  // nothing archived left: the dialog says so and the confirm is off
  doc.getElementById("menu-toggle-btn").click();
  doc.getElementById("menu-delete-archived-btn").click();
  await settle();
  assert.match(doc.getElementById("delete-dialog-message").textContent, /no archived missions/);
  assert.equal(doc.getElementById("delete-confirm-btn").disabled, true);
  op.close();
});

test("R71: a delete the server refuses shows the reason in the dialog and keeps the mission", async () => {
  const doc = makeOperateDom();
  const store = [{ mission_id: "m-1", text: "x", state: "draft", created_at: "2026-11-25T10:00:00Z" }];
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: store } }),
    "DELETE /mission/api/missions/m-1": () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "cannot delete a running mission: archive it first, which stops it" } } }),
  });
  await op.ready;
  doc.getElementById("menu-delete-mission-btn").click();
  doc.getElementById("delete-confirm-btn").click();
  await settle();
  assert.equal(doc.getElementById("delete-dialog-backdrop").hidden, false);
  assert.match(doc.getElementById("delete-dialog-error").textContent, /cannot delete a running mission/);
  assert.deepEqual(doc.getElementById("mission-picker").children.map((o) => o.value), ["", "m-1"]); // R138: "No mission" first
  op.close();
});

test("R71/R70: operate.html has the Delete menu items and confirm dialog", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  for (const id of ["menu-delete-mission-btn", "menu-delete-archived-btn", "delete-dialog-backdrop", "delete-dialog-message", "delete-dialog-error", "delete-cancel-btn", "delete-confirm-btn"]) {
    assert.match(html, new RegExp(`id="${id}"`), id);
  }
  assert.match(html, /Delete this mission\.\.\./);
  assert.match(html, /Delete all archived\.\.\./);
});

// ---- D35 (v0.10.15): Agent Chat maximize ----
test("D35: the Agent Chat panel has one maximize button (no minimize) that toggles is-maximized on the panel and the shell", async () => {
  const doc = makeOperateDom();
  const { op } = mountWith(doc, { "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [] } }) }, { mountAssist: () => ({ close() {} }) });
  await op.ready;
  const panel = doc.getElementById("assist-panel");
  assert.equal(panel.querySelectorAll(".card-size-maximize").length, 1);
  assert.equal(panel.querySelectorAll(".card-size-minimize").length, 0);
  const btn = panel.querySelector(".card-size-maximize");
  assert.equal(btn.getAttribute("aria-label"), "Maximize Agent Chat");
  assert.equal(btn.getAttribute("aria-pressed"), "false");
  const shell = doc.getElementById("operate-root");
  btn.click();
  assert.equal(panel.classList.contains("is-maximized"), true);
  assert.equal(shell.classList.contains("assist-maximized"), true);
  assert.equal(btn.getAttribute("aria-label"), "Restore Agent Chat");
  assert.equal(btn.getAttribute("aria-pressed"), "true");
  btn.click();
  assert.equal(panel.classList.contains("is-maximized"), false);
  assert.equal(shell.classList.contains("assist-maximized"), false);
  op.close();
});

test("D35: start-bar.css lays the maximized Agent Chat over every column and hides only the left column's display", () => {
  const css = readFileSync(new URL("./start-bar.css", import.meta.url), "utf8");
  assert.match(css, /\.operate-shell\.assist-maximized > #assist-panel\s*\{[^}]*grid-column:\s*1 \/ -1/);
  assert.match(css, /\.operate-shell\.assist-maximized > \.operate-left\s*\{[^}]*display:\s*none/);
  assert.match(css, /\.start-bar\s*\{[^}]*height:\s*44px/);
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/, "ember tokens only, no hard-coded colours");
});

test("D35/R70: switching missions leaves one step bar in the flow slot (they used to pile up)", async () => {
  const doc = makeOperateDom();
  const missions = [
    { mission_id: "m-1", text: "one", state: "planned", created_at: "2026-11-30T10:00:00Z" },
    { mission_id: "m-2", text: "two", state: "draft", created_at: "2026-11-30T11:00:00Z" },
  ];
  const { op } = mountWith(
    doc,
    { "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions } }) },
    {
      mountFlowNav: (slot) => {
        const nav = doc.createElement("nav");
        nav.className = "flow-nav";
        slot.append(nav);
        return { nav };
      },
    },
  );
  await op.ready;
  await op.selectMission("m-2");
  await op.selectMission("m-1");
  assert.equal(doc.getElementById("flow-slot").children.length, 1);
  op.close();
});

test("R72: operate.html has a Watch me slot in each canvas header and links learn.css", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  assert.ok(html.includes('id="learn-slot-main"') && html.includes('id="learn-slot-second"'));
  assert.ok(html.includes('href="./learn.css"'));
  // the control sits before the Open app slot in the header
  assert.ok(html.indexOf('id="learn-slot-main"') < html.indexOf('id="open-app-slot-main"'));
  const js = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  assert.match(js, /import \{ mountLearn \} from "\.\/learn\.mjs"/);
});

test("R72: mountOperate mounts Watch me on each canvas; it shows in Apprentice mode only and starts on the pane the canvas shows", async () => {
  for (const [mode, hidden] of [["advisor", false], ["operator", true], ["supervisor", true]]) {
    const doc = makeOperateDom();
    const { op, calls } = mountWith(doc, {
      "GET /mission/api/missions": () => ({ status: 200, body: { missions: [{ mission_id: "m-1", name: "Maps", state: "running" }] } }),
      "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mission_id: "m-1", mode } }),
      "GET /mission/api/learn/skills": () => ({ status: 200, body: { skills: [] } }),
    }, { location: { search: "?mission=m-1", hash: "" } });
    await op.ready;
    await settle(40);
    const main = doc.getElementById("learn-slot-main");
    const second = doc.getElementById("learn-slot-second");
    assert.ok(main.querySelector(".learn-toggle") && second.querySelector(".learn-toggle"), "a Watch/Learn button in each canvas header");
    assert.ok(!main.querySelector(".learn-api-toggle") && !second.querySelector(".learn-api-toggle"), "R84: no separate Learn API button");
    assert.equal(main.hidden, hidden, `${mode}: main`);
    assert.equal(second.hidden, hidden, `${mode}: second`);
    assert.ok(calls.some((c) => c.url === "/mission/api/m-1/mode"));
    op.close();
  }
});

// ---- R78 (v0.11.1): the Start bar text while the mission waits for the owner, and the goal check beside the picker ----
const JUDGING = () => ({ mission_id: "m-1", text: "check", state: "judging", created_at: "2026-11-30T10:00:00Z" });
const WAITING = (extra = {}) => ({
  judgement_id: "j-1",
  rows: [{ criterion: 1, text: "The title is shown", verdict: "unmet" }],
  outcome: null,
  state: "judging",
  waiting_for_owner: true,
  ...extra,
});

test("R78: startAvailability says Waiting for you when the judgement waits for the owner, Checking result otherwise", () => {
  assert.equal(startAvailability({ state: "judging" }, { judgement: WAITING() }).reason, "Waiting for you: check the goals and press Complete.");
  assert.equal(startAvailability({ state: "judging" }, { judgement: WAITING({ waiting_for_owner: false }) }).reason, "Checking result...");
  assert.equal(startAvailability({ state: "judging" }).reason, "Checking result...");
  assert.doesNotMatch(startAvailability({ state: "judging" }, { judgement: WAITING() }).reason, /finishes by itself/);
});

test("R78: a judging mission that waits for the owner shows the goal check and the Waiting for you text on the Start bar", async () => {
  const doc = makeOperateDom();
  const m = JUDGING();
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [{ ...m }] } }),
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: WAITING() }),
  });
  await op.ready;
  assert.equal(doc.getElementById("start-state").textContent, "Checking result");
  assert.match(doc.getElementById("start-reason").textContent, /^Waiting for you: check the goals and press Complete\.$/);
  const slot = doc.getElementById("goal-check-slot");
  assert.equal(slot.hidden, false);
  assert.match(slot.textContent, /The title is shown/);
  assert.match(doc.getElementById("start-state").className, /is-clickable/);
  const pin = doc.getElementById("assist-slot").querySelector(".assist-pin");
  assert.ok(pin && pin.hidden === false, "Agent Chat pins the waiting judgement");
  assert.match(pin.textContent, /Waiting for you: check the goals and press Complete\./);
  // the pill opens and closes the goal check
  const body = slot.querySelector(".goal-body");
  assert.equal(body.hidden, false);
  doc.getElementById("start-state").click();
  assert.equal(slot.querySelector(".goal-body").hidden, true);
  doc.getElementById("start-state").click();
  assert.equal(slot.querySelector(".goal-body").hidden, false);
  op.close();
});

test("R78: while the judge turn runs (no judgement yet) the Start bar says Checking result and the goal check is hidden", async () => {
  const doc = makeOperateDom();
  const m = JUDGING();
  const { op } = mountWith(doc, { "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [{ ...m }] } }) });
  await op.ready;
  assert.equal(doc.getElementById("start-reason").textContent, "Checking result...");
  assert.equal(doc.getElementById("goal-check-slot").hidden, true);
  op.close();
});

test("R78: Complete re-reads the mission at once: the Start bar shows Done without a reload or the 4 s tick", async () => {
  const doc = makeOperateDom();
  const m = JUDGING();
  let confirmed = false;
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [{ ...m }] } }),
    "GET /mission/api/missions/m-1": () => ({ status: 200, body: { mission: { ...m } } }),
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: confirmed ? WAITING({ state: "done", outcome: "done", waiting_for_owner: false, rows: [{ criterion: 1, text: "The title is shown", verdict: "met" }] }) : WAITING() }),
    "POST /mission/api/m-1/confirm": () => {
      confirmed = true;
      m.state = "done";
      return { status: 200, body: { mission_id: "m-1", state: "done", rows: [] } };
    },
  });
  await op.ready;
  doc.getElementById("goal-complete-btn").click();
  await settle(60);
  assert.ok(calls.some((c) => c.method === "POST" && c.url === "/mission/api/m-1/confirm"));
  assert.equal(doc.getElementById("start-state").textContent, "Done");
  assert.match(doc.getElementById("goal-check-slot").textContent, /Done/);
  assert.equal(doc.getElementById("goal-complete-btn"), null);
  op.close();
});

test("R78: Override with a note posts to /override from the Operation page", async () => {
  const doc = makeOperateDom();
  const m = JUDGING();
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [{ ...m }] } }),
    "GET /mission/api/missions/m-1": () => ({ status: 200, body: { mission: { ...m } } }),
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: WAITING() }),
    "POST /mission/api/m-1/override": () => {
      m.state = "done";
      return { status: 200, body: { mission_id: "m-1", state: "done", rows: [] } };
    },
  });
  await op.ready;
  const note = doc.getElementById("goal-note");
  note.value = "checked by hand";
  note.dispatch("input");
  doc.getElementById("goal-override-met-btn").click();
  await settle(60);
  assert.deepEqual(calls.find((c) => c.url === "/mission/api/m-1/override").body, { verdict: "met", note: "checked by hand" });
  assert.equal(doc.getElementById("start-state").textContent, "Done");
  op.close();
});

// R80 (v0.11.1): nothing sits over the Operation page for an approval; the Agent Chat panel holds it.
test("R80: the Operation page mounts the Agent Chat panel, which polls while idle so a new approval message appears by itself", () => {
  const src = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  assert.match(src, /idlePollMs:\s*12000/);
  assert.doesNotMatch(src, /showModal\([^)]*\).*approv/i);
});

test("D49: stale mission panes get a close control in the picker that calls postCloseApp; owner and extension panes never do", async () => {
  const missions = [
    { mission_id: "m-1", objective: "Current run", state: "running" },
    { mission_id: "m-old", objective: "Old run", state: "done" },
  ];
  assert.equal(isStaleMissionPane({ pane_id: "p-stale", node_id: "n1", source: "mission_task", mission_id: "m-old" }, { missions, ownerPanes: [] }), true);
  assert.equal(isStaleMissionPane({ pane_id: "p-live", node_id: "n1", source: "mission_task", mission_id: "m-1" }, { missions, ownerPanes: [] }), false);
  assert.equal(isStaleMissionPane({ pane_id: "p-own", node_id: "n1", source: "owner_open_app", opened_by: "alice" }, { missions, ownerPanes: [] }), false);
  assert.equal(isStaleMissionPane({ pane_id: "x-tab", node_id: "n1", source: "browser_ext", opened_by: "owner" }, { missions, ownerPanes: [] }), false);

  const doc = makeOperateDom();
  let agentPanes = [
    { pane_id: "p-stale", node_id: "n1", title: "Old console", source: "mission_task", mission_id: "m-old", opened_at: "2026-11-30T08:00:00.000Z" },
    { pane_id: "p-live", node_id: "n1", title: "Live console", source: "mission_task", mission_id: "m-1", opened_at: "2026-11-30T09:00:00.000Z" },
    { pane_id: "x-tab", node_id: "n1", title: "God's Eye View", source: "browser_ext", opened_by: "owner", opened_at: "2026-11-30T09:05:00.000Z" },
  ];
  const ownerPanes = [{ pane_id: "p-own", node_id: "n1", title: "My app", source: "owner_open_app", opened_by: "alice" }];
  const closed = [];
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions } }),
    "GET /mission/api/missions/m-1/canvas-state": () => ({ status: 200, body: { rev: `r-${agentPanes.length}`, slots: {}, owner_panes: ownerPanes, agent_panes: agentPanes } }),
    "POST /mission/api/missions/m-1/close-app": (body) => {
      closed.push(body);
      agentPanes = agentPanes.filter((p) => p.pane_id !== body.pane_id);
      return { status: 200, body: { pane_id: body.pane_id, node_id: body.node_id } };
    },
  });
  await op.ready;
  const rows = doc.body.querySelectorAll(".stale-pane-row");
  assert.equal(rows.length, 1);
  assert.match(rows[0].textContent, /Old console/);
  const btn = rows[0].querySelector(".stale-pane-close");
  assert.ok(btn, "stale row has a close button");
  btn.click();
  await settle(60);
  assert.deepEqual(closed, [{ node_id: "n1", pane_id: "p-stale" }]);
  assert.equal(doc.body.querySelectorAll(".stale-pane-row").length, 0);
  assert.ok(!doc.getElementById("pane-picker-main").querySelectorAll("option").some((o) => o.value === "n1\0p-stale"));
  op.close();
});

test("D52(c): stale-pane strip is placed under the canvas header, never inside .panel-header", async () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const mainStart = html.indexOf('<section id="canvas-main"');
  const headerEnd = html.indexOf("</div>", html.indexOf('<div class="panel-header canvas-bar">', mainStart) + 1);
  // Find the closing </div> of .panel-header (after .canvas-controls)
  const controlsEnd = html.indexOf("</div>", html.indexOf('<div class="canvas-controls">', mainStart));
  const panelHeaderClose = html.indexOf("</div>", controlsEnd + 6);
  const viewMainStart = html.indexOf('<div id="canvas-view-main"', mainStart);
  const staleIdx = html.indexOf('id="stale-panes-main"', mainStart);
  assert.ok(staleIdx > panelHeaderClose && staleIdx < viewMainStart, "operate.html places #stale-panes-main after .panel-header and before #canvas-view-main");

  const doc = makeOperateDom();
  // Wrap panePickerMain inside a .panel-header > .canvas-controls just like operate.html
  const canvasMain = doc.getElementById("canvas-main");
  const panePickerMain = doc.getElementById("pane-picker-main");
  const panelHeader = doc.createElement("div");
  panelHeader.className = "panel-header canvas-bar";
  const controls = doc.createElement("div");
  controls.className = "canvas-controls";
  controls.append(panePickerMain);
  panelHeader.append(controls);
  canvasMain.append(panelHeader);

  const missions = [
    { mission_id: "m-1", objective: "Current run", state: "running" },
    { mission_id: "m-old", objective: "Old run", state: "done" },
  ];
  const agentPanes = [
    { pane_id: "p-stale", node_id: "n1", title: "Old console", source: "mission_task", mission_id: "m-old", opened_at: "2026-11-30T08:00:00.000Z" },
  ];
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions } }),
    "GET /mission/api/missions/m-1/canvas-state": () => ({ status: 200, body: { rev: "r-1", slots: {}, owner_panes: [], agent_panes: agentPanes } }),
  });
  await op.ready;
  const staleWrap = doc.body.querySelector(".stale-panes");
  assert.ok(staleWrap && !staleWrap.hidden, "stale-panes strip is visible");
  assert.equal(staleWrap.parentNode, canvasMain, "stale-panes strip is a direct child of #canvas-main");
  assert.equal(panelHeader.querySelector(".stale-panes"), null, "stale-panes strip is never inside .panel-header");
  op.close();
});

test("D52(b): narrow-screen menu includes Plan & alerts button and opens the drawer", async () => {
  const doc = makeOperateDom();
  const menu = doc.getElementById("operate-menu");
  const menuDrawerBtn = doc.createElement("button");
  menuDrawerBtn.id = "menu-drawer-btn";
  menuDrawerBtn.className = "menu-item menu-drawer-item";
  menu.append(menuDrawerBtn);

  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [] } }),
  });
  await op.ready;
  menuDrawerBtn.click();
  assert.equal(doc.getElementById("ops-drawer").hidden, false);
  op.close();
});

test("R87: startAvailability keeps approval text for approval/missing block and uses plain line + Continue/Stop for cap or error", () => {
  const noBlock = startAvailability({ state: "blocked" });
  assert.equal(noBlock.canStart, false);
  assert.equal(noBlock.reason, "It is blocked and waiting for you. Approve or deny it in Agent Chat.");
  assert.equal(Boolean(noBlock.canContinue), false);
  assert.equal(Boolean(noBlock.canStop), false);

  const approval = startAvailability({ state: "blocked", block: { kind: "approval", text: "Waiting for you: approve or deny it in Agent Chat.", task_id: "t1", node: "ryzen", step: 1, steps: 2 } });
  assert.equal(approval.reason, "It is blocked and waiting for you. Approve or deny it in Agent Chat.");
  assert.equal(Boolean(approval.canContinue), false);
  assert.equal(Boolean(approval.canStop), false);

  const capLine = "Ran out of time on step 2 of 5 (Verify checkout) after 10 minutes";
  const cap = startAvailability({ state: "blocked", block: { kind: "cap", text: capLine, task_id: "t1", node: "effibit01", step: 2, steps: 5 } });
  assert.equal(cap.canStart, false);
  assert.equal(cap.reason, capLine);
  assert.equal(cap.canContinue, true);
  assert.equal(cap.continueHint, "Runs again on effibit01 from step 2 with a fresh time limit");
  assert.equal(cap.canStop, true);

  const offline = startAvailability({ state: "blocked", block: { kind: "error", text: "Machine offline", task_id: "", node: "", step: 1, steps: 1 } });
  assert.equal(offline.reason, "Machine offline");
  assert.equal(offline.canContinue, false);
  assert.equal(offline.canStop, true);
});

test("R155: a step that waits for the owner's Retry / Skip / Stop shows its plain line and Stop, never Continue (the step still runs)", () => {
  const text = "Waiting for you: step 3 of 7 could not be confirmed. Reply Retry (try it again), Skip (go on to the next step) or Stop (end the mission) in Agent Chat.";
  const q = startAvailability({ state: "blocked", block: { kind: "question", text, task_id: "t1", node: "effibit01", step: 3, steps: 7 } });
  assert.equal(q.canStart, false);
  assert.equal(q.reason, text);
  assert.equal(q.canContinue, false);
  assert.equal(q.canStop, true);
});

test("R87: approval block hides Continue/Stop; cap block shows plain line, Continue posts /continue, Stop asks then posts /stop, buttons hide while posting", async () => {
  const doc = makeOperateDom();
  const capLine = "Ran out of time on step 2 of 5 (Verify checkout) after 10 minutes";
  const missions = [
    { mission_id: "m-app", objective: "Approval mission", state: "blocked", block: { kind: "approval", text: "Waiting for you" } },
    { mission_id: "m-cap", objective: "Cap mission", state: "blocked", block: { kind: "cap", text: capLine, task_id: "t1", node: "effibit01", step: 2, steps: 5 } },
  ];
  let resolveContinue;
  let resolveStop;
  const calls = [];
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions, selected_id: "m-app" } }),
    "POST /mission/api/m-cap/continue": () => {
      calls.push("continue");
      missions[1] = { ...missions[1], state: "running", block: undefined };
      return new Promise((r) => { resolveContinue = () => r({ status: 200, body: { task_id: "t2" } }); });
    },
    "POST /mission/api/m-cap/stop": () => {
      calls.push("stop");
      missions[1] = { ...missions[1], state: "failed", block: undefined };
      return new Promise((r) => { resolveStop = () => r({ status: 200, body: { state: "failed" } }); });
    },
  });
  await op.ready;

  const continueBtn = doc.getElementById("continue-mission-btn");
  const stopBtn = doc.getElementById("stop-mission-btn");
  const reasonEl = doc.getElementById("start-reason");
  assert.equal(reasonEl.textContent, "It is blocked and waiting for you. Approve or deny it in Agent Chat.");
  assert.equal(continueBtn.hidden, true);
  assert.equal(stopBtn.hidden, true);

  // Switch to cap-blocked mission
  const picker = doc.getElementById("mission-picker");
  picker.value = "m-cap";
  picker.dispatch("change");
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(reasonEl.textContent, capLine);
  assert.equal(continueBtn.hidden, false);
  assert.equal(stopBtn.hidden, false);
  assert.equal(continueBtn.getAttribute("title"), "Runs again on effibit01 from step 2 with a fresh time limit");

  // Click Continue -> buttons hide while post runs, then refresh updates state to Running
  continueBtn.click();
  assert.equal(continueBtn.hidden, true, "Continue hides while posting");
  assert.equal(stopBtn.hidden, true, "Stop hides while posting");
  assert.equal(calls.includes("continue"), true);
  resolveContinue();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById("start-state").textContent, "Running");

  // Reset m-cap to blocked and test Stop mission (asks once, Cancel does not post, Confirm hides buttons and posts /stop)
  missions[1] = { mission_id: "m-cap", objective: "Cap mission", state: "blocked", block: { kind: "cap", text: capLine, task_id: "t1", node: "effibit01", step: 2, steps: 5 } };
  await op.refresh("m-cap");
  assert.equal(stopBtn.hidden, false);

  stopBtn.click();
  const backdrop = doc.getElementById("stop-mission-dialog-backdrop");
  assert.equal(backdrop.hidden, false, "Stop asks once in dialog");
  assert.match(doc.getElementById("stop-mission-dialog-message").textContent, /Stop this mission\? Its steps end and you get its report\. Your own tabs and apps stay open\./);
  doc.getElementById("stop-mission-cancel-btn").click();
  assert.equal(backdrop.hidden, true);
  assert.equal(calls.includes("stop"), false, "Cancel does not post /stop");

  stopBtn.click();
  doc.getElementById("stop-mission-confirm-btn").click();
  assert.equal(backdrop.hidden, true);
  assert.equal(continueBtn.hidden, true, "Continue hides while /stop runs");
  assert.equal(stopBtn.hidden, true, "Stop hides while /stop runs");
  assert.equal(calls.includes("stop"), true);
  resolveStop();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(doc.getElementById("start-state").textContent, "Failed");
  op.close();
});

test("R87: failed /continue or /stop shows server's plain error message and restores buttons", async () => {
  const doc = makeOperateDom();
  const capLine = "Ran out of time on step 2 of 5 (Verify checkout) after 10 minutes";
  const missions = [
    { mission_id: "m-err", objective: "Cap mission", state: "blocked", block: { kind: "cap", text: capLine, task_id: "t1", node: "effibit01", step: 2, steps: 5 } },
  ];
  const { op } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions } }),
    "POST /mission/api/m-err/continue": () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "The machine effibit01 is offline right now." } } }),
  });
  await op.ready;

  const continueBtn = doc.getElementById("continue-mission-btn");
  const stopBtn = doc.getElementById("stop-mission-btn");
  continueBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(continueBtn.hidden, false);
  assert.equal(stopBtn.hidden, false);
  assert.equal(doc.getElementById("start-reason").textContent, "The machine effibit01 is offline right now.");
  assert.equal(doc.getElementById("start-reason").className.includes("is-error"), true);
  op.close();
});

const CHROME_PATH = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";
test("R87 headless: start bar shows cap line and Continue/Stop with no overlap at 1440x900 and 390x844", { skip: !fs.existsSync(CHROME_PATH) }, async () => {
  const staticDir = import.meta.dirname;
  const repoRoot = path.resolve(staticDir, "../../../..");
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };
  const mission = {
    mission_id: "m-r87-test",
    objective: "Verify checkout flow across effibit01",
    state: "blocked",
    stage: "run",
    mode: "auto",
    archived: false,
    block: {
      kind: "cap",
      text: "Ran out of time on step 2 of 5 (Verify checkout) after 10 minutes",
      task_id: "t-r87",
      node: "effibit01",
      step: 2,
      steps: 5,
    },
  };

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath.startsWith("/mission/api/") || urlPath.startsWith("/api/") || urlPath.startsWith("/ops/")) {
      res.setHeader("Content-Type", "application/json");
      if (urlPath === "/mission/api/missions") {
        res.end(JSON.stringify({ login: "cheng@tailnet", missions: [mission], selected_id: mission.mission_id }));
        return;
      }
      if (urlPath === "/mission/api/missions/m-r87-test") {
        res.end(JSON.stringify({ mission }));
        return;
      }
      if (urlPath.includes("/canvas-state")) {
        res.end(JSON.stringify({ rev: "r-1", slots: {}, owner_panes: [], agent_panes: [] }));
        return;
      }
      if (urlPath.includes("/machines")) {
        res.end(JSON.stringify({ machines: [{ node_id: "effibit01", name: "effibit01", online: true, status: "online" }] }));
        return;
      }
      if (urlPath.includes("/flow")) {
        res.end(JSON.stringify({ role: "overlord", setup_complete: true, step: "operate", owner_login: "cheng@tailnet" }));
        return;
      }
      if (urlPath.includes("/events") || urlPath.includes("/stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(": ok\n\n");
        return;
      }
      res.end(JSON.stringify({}));
      return;
    }
    const rel = urlPath.replace(/^\/mission\//, "").replace(/^\/+/, "") || "operate.html";
    const canvasStaticDir = path.resolve(staticDir, "../../canvas/static");
    const candidate = rel.startsWith("theme/") ? path.resolve(canvasStaticDir, rel) : path.resolve(staticDir, rel);
    const allowedRoot = rel.startsWith("theme/") ? canvasStaticDir : staticDir;
    if (!candidate.startsWith(allowedRoot) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.setHeader("Content-Type", MIME[path.extname(candidate)] || "application/octet-stream");
    res.end(fs.readFileSync(candidate));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const userDataDir = fs.mkdtempSync("/tmp/r87-test-chrome-");
  const proc = spawn(CHROME_PATH, [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      };
      proc.stderr.on("data", onData);
      proc.stdout.on("data", onData);
      proc.on("exit", (code) => reject(new Error(`chrome exited ${code}: ${buf}`)));
    });
    const targets = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const pageTarget = targets.find((t) => t.type === "page");
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    let nextId = 0;
    const pending = new Map();
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
    });
    const send = (method, params = {}) => {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    await send("Page.enable");
    await send("Runtime.enable");
    const pageUrl = `http://127.0.0.1:${port}/mission/operate.html`;

    for (const [w, h] of [[1440, 900], [390, 844]]) {
      await send("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: w < 600 });
      await send("Page.navigate", { url: pageUrl });
      let layout = null;
      for (let attempt = 0; attempt < 25; attempt++) {
        await new Promise((r) => setTimeout(r, 80));
        const res = await send("Runtime.evaluate", {
          returnByValue: true,
          expression: `(() => {
            const overlay = document.querySelector(".startup-overlay");
            if (overlay && getComputedStyle(overlay).display !== "none" && getComputedStyle(overlay).opacity !== "0") return null;
            const stateEl = document.getElementById("start-state");
            if (!stateEl || stateEl.textContent !== "Blocked") return null;
            const rect = (el) => {
              if (!el || el.hidden) return null;
              const cs = getComputedStyle(el);
              if (cs.display === "none" || cs.visibility === "hidden") return null;
              const r = el.getBoundingClientRect();
              return { x: r.left, y: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            };
            const items = [
              ["start-state", document.getElementById("start-state")],
              ["start-reason", document.getElementById("start-reason")],
              ["continue-mission-btn", document.getElementById("continue-mission-btn")],
              ["stop-mission-btn", document.getElementById("stop-mission-btn")],
            ].map(([name, el]) => ({ name, rect: rect(el) }));
            const visible = items.filter((i) => i.rect !== null);
            const overlaps = [];
            for (let i = 0; i < visible.length; i++) {
              for (let j = i + 1; j < visible.length; j++) {
                const a = visible[i].rect, b = visible[j].rect;
                if (a.x < b.right && a.right > b.x && a.y < b.bottom && a.bottom > b.y) {
                  overlaps.push([visible[i].name, visible[j].name]);
                }
              }
            }
            return {
              reason: document.getElementById("start-reason")?.textContent || "",
              startBtnHidden: Boolean(document.getElementById("start-mission-btn")?.hidden),
              visibleCount: visible.length,
              overlaps,
              overflows: visible.filter((i) => i.rect.right > window.innerWidth + 1).map((i) => i.name),
            };
          })()`,
        });
        layout = res?.result?.value;
        if (layout) break;
      }
      assert.ok(layout, `page rendered at ${w}x${h}`);
      assert.equal(layout.reason, mission.block.text, `reason at ${w}x${h}`);
      assert.equal(layout.startBtnHidden, true, `start-mission-btn hidden at ${w}x${h}`);
      assert.equal(layout.visibleCount, 4, `all 4 start-bar items visible at ${w}x${h}`);
      assert.deepEqual(layout.overlaps, [], `no overlaps at ${w}x${h}`);
      assert.deepEqual(layout.overflows, [], `no viewport overflow at ${w}x${h}`);

      if (process.env.R87_SAVE_SHOTS === "1") {
        const shot = await send("Page.captureScreenshot", { format: "png" });
        const outDir = path.join(repoRoot, "docs/ux/v0112");
        fs.mkdirSync(outDir, { recursive: true });
        fs.writeFileSync(path.join(outDir, `r87-startbar-${w}x${h}.png`), Buffer.from(shot.data, "base64"));
      }
    }
    ws.close();
  } finally {
    proc.kill("SIGKILL");
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});

// ---- D66 (v0.11.7): the whole Operation page holds ONE /mission/api/stream ----
class CountingES {
  static made = [];
  constructor(url) {
    this.url = String(url);
    this.readyState = 1;
    this.closed = false;
    this.listeners = new Map();
    CountingES.made.push(this);
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type).add(fn);
  }
  removeEventListener(type, fn) {
    this.listeners.get(type)?.delete(fn);
  }
  close() {
    this.closed = true;
    this.readyState = 2;
  }
}

test("D66: mounting the whole Operation page opens /mission/api/stream once (not once per component)", async () => {
  CountingES.made = [];
  const doc = makeOperateDom();
  const missions = [{ mission_id: "m-1", text: "one", state: "running", created_at: "2026-11-30T10:00:00Z" }];
  const { op } = mountWith(
    doc,
    { "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions } }) },
    { EventSource: CountingES },
  );
  await op.ready;
  await settle(60);
  const opened = CountingES.made.filter((e) => !e.closed).map((e) => e.url);
  const stream = opened.filter((u) => u.includes("/mission/api/stream"));
  assert.equal(stream.length, 1, `page stream opened once, saw: ${JSON.stringify(CountingES.made.map((e) => e.url))}`);
  op.close();
});

test("D66: components mounted without an EventSource (page-wide default) still join the one page stream", async () => {
  const saved = globalThis.EventSource;
  const made = [];
  class FreshES extends CountingES {
    constructor(url) {
      super(url);
      made.push(this);
    }
  }
  globalThis.EventSource = FreshES;
  try {
    const { mountKanban } = await import("./kanban.mjs");
    const { mountStageBar } = await import("./stage-bar.mjs");
    const { renderModeControl } = await import("./mode.mjs");
    const { fetch } = makeFakeFetch({});
    const doc = makeOperateDom();
    const a = mountKanban(doc.getElementById("kanban"), { missionId: "m-1", apiBase: "/mission/api", fetch });
    const b = mountStageBar(doc.getElementById("stage-bar"), { missionId: "m-1", apiBase: "/mission/api", fetch });
    const c = renderModeControl(doc.getElementById("mode-slot"), { missionId: "m-1", apiBase: "/mission/api", fetch });
    await settle(30);
    const urls = made.map((e) => e.url).filter((u) => u.includes("/mission/api/stream"));
    assert.equal(urls.length, 1, JSON.stringify(made.map((e) => e.url)));
    a?.close?.();
    b?.close?.();
    c?.close?.();
  } finally {
    if (saved === undefined) delete globalThis.EventSource;
    else globalThis.EventSource = saved;
  }
});

test("D66: a canvas that says 'This app was closed' is dropped from its slot (no slot keeps pointing at a closed pane)", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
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
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: { in_progress: [{ task_id: "t1", title: "Web", minion: "n1", pane_id: "x-gone", state: "in_progress" }] }, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [{ pane_id: "x-gone", node_id: "n1", node_name: "node-1", title: "Web" }] } }),
    "GET /canvas/?pane=n1%00x-gone&embed=1": () => ({ status: 200, body: {} }),
    "POST /mission/api/missions/m-1/close-app": () => ({ status: 200, body: {} }),
    "GET /mission/api/m-1/mode": () => ({ status: 200, body: { mode: "operator", scope: "mission" } }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "?mission=m-1", hash: "" }, window: fakeWin });
  await op.ready;
  const frame = doc.getElementById("canvas-frame-main");
  assert.equal(frame.src, embedCanvasHref("n1\0x-gone"), "the board's pane shows first");
  frame.contentWindow = {};
  for (const fn of listeners.get("message") ?? []) fn({ origin: "http://localhost:8080", source: frame.contentWindow, data: { type: "trellis-canvas-closed", node_id: "n1", pane_id: "x-gone" } });
  await settle(40);
  assert.equal(frame.hidden, true, "the closed pane's frame is gone");
  assert.equal(doc.getElementById("pane-picker-main").value, "", "the slot no longer points at the closed pane");
  assert.equal(calls.some((c) => c.url.endsWith("/close-app")), false, "the machine is not asked again");
  op.close();
});

test("D66: the Operation page with both canvases showing holds 3 long-lived connections (page stream + 2) and leaves 3", async () => {
  CountingES.made = [];
  const doc = makeOperateDom();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "alice", missions: [{ mission_id: "m-1", objective: "One", state: "running" }] } }),
    "GET /mission/api/m-1/kanban": () => ({
      status: 200,
      body: { mission_id: "m-1", columns: { in_progress: [
        { task_id: "t1", title: "One", minion: "n1", pane_id: "p1", state: "in_progress" },
        { task_id: "t2", title: "Two", minion: "n2", pane_id: "p2", state: "in_progress" },
      ] }, minions: [] },
    }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [{ pane_id: "p1", node_id: "n1", node_name: "node-1" }, { pane_id: "p2", node_id: "n2", node_name: "node-2" }] } }),
    "GET /canvas/?pane=n1%00p1&embed=1": () => ({ status: 200, body: {} }),
    "GET /canvas/?pane=n2%00p2&embed=1": () => ({ status: 200, body: {} }),
    "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
    "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  });
  const op = mountOperate(doc, { fetch, EventSource: CountingES, sessionStorage: makeMemoryStorage(), location: { search: "?mission=m-1", hash: "" } });
  await op.ready;
  await settle(40);
  const b = op.connectionBudget();
  assert.equal(b.heldCanvases, 2, "two canvases on screen");
  assert.equal(b.held, 3);
  assert.equal(b.free, 3);
  assert.equal(b.ok, true);
  op.close();
});

test("R113h: Start on a planned mission says the plan waits for the one OK in Agent Chat, and the mission stays planned", async () => {
  const doc = makeOperateDom();
  const m = { mission_id: "m-1", text: "go", state: "planned", created_at: "2026-11-30T10:00:00Z" };
  const { op, calls } = mountWith(doc, {
    "GET /mission/api/missions": () => ({ status: 200, body: { login: "cheng", missions: [m] } }),
    "POST /mission/api/m-1/start": () => ({ status: 200, body: { mission_id: "m-1", state: "planned", task_ids: [], awaiting_plan_approval: true } }),
  });
  await op.ready;
  doc.getElementById("start-mission-btn").click();
  await settle();
  assert.equal(calls.filter((c) => c.method === "POST" && c.url === "/mission/api/m-1/start").length, 1);
  assert.match(doc.getElementById("start-reason").textContent, /waiting for your OK in Agent Chat/);
  op.close();
});
