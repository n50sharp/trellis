// R138: the Operate page's mission picker has "No mission"; with no mission the canvas still lists and shows this machine's panes
// (the owner's attached tab, an app the owner opened) and the choice survives a reload. Helpers copied from operate.test.mjs.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { NO_MISSION_APP_ID, NO_MISSION_PICK, embedCanvasHref, mountOperate } from "./operate.mjs";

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

const PANES = [
  { pane_id: "x-568211419-013b2e", node_id: "n-local", node_name: "overlord", title: "God's Eye View", origin: "http://127.0.0.1:42003", source: "browser_ext" },
  { pane_id: "p-01M95R980JN3EZQ88A2E0Y6A5A", node_id: "n-local", node_name: "overlord", title: "God's Eye View", origin: "http://127.0.0.1:42003", source: "owner_open_app" },
];
const routes = () => ({
  "GET /mission/api/missions": () => ({ status: 200, body: { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "Changi", state: "done" }] } }),
  "GET /api/panes": () => ({ status: 200, body: { panes: PANES } }),
  "GET /canvas/?pane=n-local%00x-568211419-013b2e&embed=1": () => ({ status: 200, body: {} }),
  "GET /canvas/?pane=n-local%00p-01M95R980JN3EZQ88A2E0Y6A5A&embed=1": () => ({ status: 200, body: {} }),
  "GET /mission/api/m-1/kanban": () => ({ status: 200, body: { mission_id: "m-1", columns: {}, minions: [] } }),
  "GET /ops/stop": () => ({ status: 200, body: { stopped: false } }),
  "GET /mission/api/approvals": () => ({ status: 200, body: { approvals: [] } }),
  "POST /mission/api/selected": (b) => ({ status: 200, body: { mission: b?.mission_id ? { id: b.mission_id, name: b.mission_id } : null } }),
});
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));

test("R138: the picker offers 'No mission'; picking it keeps the canvas listing and showing this machine's attached tab and owner-opened app", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch, calls } = makeFakeFetch(routes());
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "", hash: "" }, statePollMs: 0 });
  await op.ready;
  const picker = doc.getElementById("mission-picker");
  assert.deepEqual(picker.children.map((o) => [o.value, o.textContent]), [["", "No mission"], ["m-1", picker.children[1].textContent], ["__archived__", "Show done and archived missions"], ["__new__", "+ New mission"]]);

  picker.value = "";
  picker.dispatch("change");
  await settle();
  assert.deepEqual(calls.filter((c) => c.method === "POST" && c.url === "/mission/api/selected").at(-1).body, { mission_id: "" }, "the node is told: no mission");
  const keys = doc.getElementById("pane-picker-main").children.map((o) => o.value);
  assert.ok(keys.includes("n-local\0x-568211419-013b2e"), `the attached tab is listed: ${JSON.stringify(keys)}`);
  assert.ok(keys.includes("n-local\0p-01M95R980JN3EZQ88A2E0Y6A5A"), "the owner-opened app is listed");
  const frame = doc.getElementById("canvas-frame-main");
  assert.equal(frame.hidden, false, "the main canvas shows a pane");
  assert.ok([embedCanvasHref("n-local\0x-568211419-013b2e"), embedCanvasHref("n-local\0p-01M95R980JN3EZQ88A2E0Y6A5A")].includes(frame.src), frame.src);
  assert.equal(storage.getItem("trellis.operate.mission"), NO_MISSION_PICK);
  op.close();
});

test("R138: a reload keeps 'No mission' (it does not jump back to the first mission)", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  storage.setItem("trellis.operate.mission", NO_MISSION_PICK);
  const { fetch } = makeFakeFetch(routes());
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "", hash: "" }, statePollMs: 0 });
  await op.ready;
  assert.equal(doc.getElementById("mission-picker").value, "");
  assert.ok(doc.getElementById("pane-picker-main").children.some((o) => o.value === "n-local\0x-568211419-013b2e"));
  op.close();
});

test("R138: Open app works with 'No mission': it posts to the no-mission id and the pane shows on the canvas", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  storage.setItem("trellis.operate.mission", NO_MISSION_PICK);
  const opened = { pane_id: "p-new", node_id: "n-local", url: "http://127.0.0.1:42003/", title: "God's Eye View", source: "owner_open_app", opened_by: "owner@example.test" };
  const { fetch, calls } = makeFakeFetch({
    ...routes(),
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [{ node_id: "n-local", name: "NGOM-RYZEN5800X", online: true, overlord: true }] } }),
    [`GET /mission/api/missions/${NO_MISSION_APP_ID}/open-app?node_id=n-local`]: () => ({ status: 200, body: { apps: [] } }),
    [`POST /mission/api/missions/${NO_MISSION_APP_ID}/open-app`]: () => ({ status: 200, body: opened }),
    "GET /canvas/?pane=n-local%00p-new&embed=1": () => ({ status: 200, body: {} }),
  });
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "", hash: "" }, statePollMs: 0 });
  await op.ready;
  assert.equal(doc.getElementById("mission-picker").value, "");
  const slot = doc.getElementById("open-app-slot-main");
  const q = (cls) => slot.querySelector(`.${cls}`);
  q("open-app-btn").click();
  await settle(40);
  q("open-app-url").value = "http://127.0.0.1:42003/";
  q("open-app-url").dispatch("input");
  q("open-app-allow-box").checked = true;
  q("open-app-allow-box").dispatch("change");
  assert.equal(q("open-app-open").disabled, false, "Open is enabled with no mission");
  q("open-app-open").click();
  await settle(60);
  const post = calls.find((c) => c.method === "POST" && c.url === `/mission/api/missions/${NO_MISSION_APP_ID}/open-app`);
  assert.ok(post, `Open app posted with no mission: ${JSON.stringify(calls.map((c) => `${c.method} ${c.url}`))}`);
  assert.equal(post.body.node_id, "n-local");
  assert.ok(doc.getElementById("pane-picker-main").children.some((o) => o.value === "n-local\0p-new"), "the opened app is on the canvas picker");
  op.close();
});

// R138c: with No mission the canvas also reads the shared canvas state (under the no-mission id) and every minion's panes,
// so the owner's tab attached on effibit01 (God's Eye View) and an app opened there show without picking a mission.
test("R138c: 'No mission' loads the shared canvas state and the minions' panes (the owner's attached tab on effibit01)", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  storage.setItem("trellis.operate.mission", NO_MISSION_PICK);
  const ownerRow = { pane_id: "p-owner", node_id: "n-local", title: "Orders console", source: "owner_open_app" };
  let view = { rev: "r1", slots: {}, owner_panes: [ownerRow], agent_panes: [] };
  const { fetch, calls } = makeFakeFetch({
    ...routes(),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    [`GET /mission/api/missions/${NO_MISSION_APP_ID}/canvas-state`]: () => ({ status: 200, body: view }),
    [`POST /mission/api/missions/${NO_MISSION_APP_ID}/canvas-state`]: (b) => {
      view = { ...view, rev: "r2", slots: { ...view.slots, [b.slot]: b.key } };
      return { status: 200, body: view };
    },
    "GET /mission/api/machines": () => ({ status: 200, body: { machines: [
      { node_id: "n-local", name: "NGOM-RYZEN5800X", online: true, overlord: true },
      { node_id: "n-eff", name: "effibit01", online: true },
    ] } }),
    "GET /mission/api/minion-panes?node=n-eff": () => ({ status: 200, body: { panes: [
      { pane_id: "x-1-gev", title: "God's Eye View", source: "browser_ext", active_at: "2026-12-06T14:00:00Z" },
    ] } }),
    "GET /canvas/?pane=n-local%00p-owner&embed=1": () => ({ status: 200, body: {} }),
  });
  const op = mountOperate(doc, { fetch, EventSource: null, sessionStorage: storage, location: { search: "", hash: "" }, statePollMs: 0 });
  await op.ready;
  await settle();
  assert.equal(doc.getElementById("mission-picker").value, "");
  const urls = calls.map((c) => `${c.method} ${c.url}`);
  assert.ok(urls.includes(`GET /mission/api/missions/${NO_MISSION_APP_ID}/canvas-state`), `canvas state read with no mission: ${JSON.stringify(urls)}`);
  assert.ok(urls.includes("GET /mission/api/minion-panes?node=n-eff"), "the minion's panes are read with no mission");
  assert.ok(!urls.includes("GET /mission/api/minion-panes?node=n-local"), "the main machine is not asked as a minion");
  const picker = doc.getElementById("pane-picker-main");
  const keys = picker.children.flatMap((o) => (o.tagName === "OPTGROUP" ? o.children.map((c) => c.value) : [o.value]));
  assert.ok(keys.includes("n-local\0p-owner"), `the owner-opened pane from the shared state is listed: ${JSON.stringify(keys)}`);
  assert.ok(keys.includes("n-eff\0x-1-gev"), "the owner's tab attached on effibit01 is listed");
  const group = picker.children.find((o) => o.tagName === "OPTGROUP");
  assert.equal(group?.label, "effibit01", "the minion's panes are grouped under its name");

  // picking a pane writes the no-mission canvas state, so every screen on No mission shows the same
  picker.value = "n-eff\0x-1-gev";
  picker.dispatch("change");
  await settle();
  const post = calls.find((c) => c.method === "POST" && c.url === `/mission/api/missions/${NO_MISSION_APP_ID}/canvas-state`);
  assert.deepEqual(post?.body, { op: "slot", slot: "main", key: "n-eff\0x-1-gev" });
  op.close();
});
