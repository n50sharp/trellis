// T206 Operation page tests (DOM-free, run through src/ui/operate.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { EMPTY_PANE_TEXT, embedCanvasHref, mountOperate } from "./operate.mjs";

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
  const refreshBtn = make("button", "refresh-missions-btn");
  const stageSlot = make("div", "stage-slot");
  const modeSlot = make("div", "mode-slot");
  const ownerLogin = make("span", "owner-login");
  const stopSlot = make("div", "stop-slot");
  header.append(missionState, sampleTag, missionPicker, refreshBtn, stageSlot, modeSlot, ownerLogin, stopSlot);

  const feedback = make("p", "operate-feedback", "feedback-line");
  feedback.hidden = true;

  const main = make("main", "operate-root");
  const panePickerMain = make("select", "pane-picker-main");
  const openMainBtn = make("button", "open-main-btn");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.hidden = true;
  const emptyMain = make("div", "canvas-empty-main");

  const panePickerSecond = make("select", "pane-picker-second");
  const openSecondBtn = make("button", "open-second-btn");
  const frameSecond = make("iframe", "canvas-frame-second");
  frameSecond.hidden = true;
  const emptySecond = make("div", "canvas-empty-second");

  const terminalSlot = make("div", "terminal-slot");
  const kanban = make("section", "kanban");
  const opsTabs = make("div", "ops-tabs");
  const assistSlot = make("div", "assist-slot");

  main.append(
    panePickerMain,
    openMainBtn,
    frameMain,
    emptyMain,
    panePickerSecond,
    openSecondBtn,
    frameSecond,
    emptySecond,
    terminalSlot,
    kanban,
    opsTabs,
    assistSlot,
  );
  doc.body.append(flowSlot, header, feedback, main);
  return doc;
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    calls.push({ method, url });
    const handler = routes[`${method} ${url}`];
    if (!handler) {
      return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    }
    const res = await handler();
    return {
      ok: res.status >= 200 && res.status < 300,
      status: res.status,
      json: async () => res.body,
    };
  };
  return { fetch, calls };
}

test("operate.html and operate.mjs follow ember.css, textContent-only, and layout slots", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const js = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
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
    "#stage-slot",
    "#mode-slot",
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

  const mainIdx = html.indexOf('id="canvas-main"');
  const kanbanIdx = html.indexOf('id="kanban"');
  const termIdx = html.indexOf('id="terminal-panel"');
  const secondIdx = html.indexOf('id="canvas-second"');
  assert.ok(
    mainIdx >= 0 && kanbanIdx > mainIdx && termIdx > kanbanIdx && secondIdx > termIdx,
    "2x2 grid must place Main Canvas top-left, Mission Plan top-right, Terminal and Canvas 2 below",
  );
});

test("mission picker reads ?mission= first, remembers picked mission, and mounts Stop, mode, approvals and audit", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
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

  // Main Canvas defaults to first pane, Canvas 2 to second (different from Main)
  const mainFrame = doc.getElementById("canvas-frame-main");
  const secondFrame = doc.getElementById("canvas-frame-second");
  assert.equal(mainFrame.hidden, false);
  assert.equal(secondFrame.hidden, false);
  assert.equal(mainFrame.src, embedCanvasHref("n1\0p1"));
  assert.equal(secondFrame.src, embedCanvasHref("n2\0p2"));
  assert.notEqual(mainFrame.src, secondFrame.src);

  // Stop, mode, and drawer tabs (Approvals, Alerts, Audit, Findings) are mounted
  assert.equal(doc.getElementById("stop-slot").dataset.stopMounted, "1");
  assert.equal(doc.getElementById("mode-slot").dataset.modeMounted, "1");
  const tabIds = op.drawerTabs().ids;
  assert.deepEqual(tabIds, ["approvals", "alerts", "audit", "findings"]);
  assert.ok(op.drawerTabs().open("audit"));
  assert.equal(op.drawerTabs().current(), "audit");

  // Switching pane updates iframe src and remembers per mission in sessionStorage
  const mainPicker = doc.getElementById("pane-picker-main");
  mainPicker.value = "n2\0p2";
  mainPicker.dispatch("change");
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

test("mission without panes shows empty line and pane choice is remembered per mission", async () => {
  const doc = makeOperateDom();
  const storage = makeMemoryStorage();
  const { fetch } = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      status: 200,
      body: { login: "owner@example.test", missions: [{ mission_id: "m-empty", objective: "Empty", state: "draft" }] },
    }),
    "GET /mission/api/m-empty/kanban": () => ({ status: 200, body: { mission_id: "m-empty", columns: {}, minions: [] } }),
    "GET /api/panes": () => ({ status: 200, body: { panes: [] } }),
    "GET /mission/api/m-empty/mode": () => ({ status: 200, body: { mode: "advisor" } }),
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

  assert.equal(doc.getElementById("canvas-frame-main").hidden, true);
  assert.equal(doc.getElementById("canvas-empty-main").textContent, EMPTY_PANE_TEXT);
  assert.equal(doc.getElementById("canvas-frame-second").hidden, true);
  assert.equal(doc.getElementById("canvas-empty-second").textContent, EMPTY_PANE_TEXT);

  op.close();
});

test("falls back to sample fixture, shows Sample data tag, and surfaces error envelope code when backend fails", async () => {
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
  assert.match(doc.getElementById("operate-feedback").textContent, /E_UNAVAILABLE/);
  assert.equal(doc.getElementById("mission-picker").value, "m-sample-1");
  assert.equal(doc.getElementById("canvas-frame-main").hidden, false);

  op.close();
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
