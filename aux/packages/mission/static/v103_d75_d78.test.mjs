// D75 & D78 (Kheira v1.0.3): Watch/Learn follows session end without reload; agent-opened panes show in picker and on empty/same-app canvas.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountLearn } from "./learn.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 10));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function makeMemoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

function makeFakeTimers() {
  const timers = [];
  const setInterval = (fn, ms) => {
    const t = { fn, ms, live: true, unref() {} };
    timers.push(t);
    return timers.length;
  };
  const clearInterval = (id) => {
    if (timers[id - 1]) timers[id - 1].live = false;
  };
  const runLive = async () => {
    for (const t of timers.slice()) {
      if (t.live) await t.fn();
    }
  };
  return { timers, setInterval, clearInterval, runLive };
}

function makeOperateDom() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  add("select", "mission-picker");
  add("select", "pane-picker-main");
  add("select", "pane-picker-second");
  add("iframe", "canvas-frame-main");
  add("iframe", "canvas-frame-second");
  add("div", "canvas-empty-main");
  add("div", "canvas-empty-second");
  add("img", "canvas-shot-main");
  add("img", "canvas-shot-second");
  add("p", "canvas-shot-note-main");
  add("p", "canvas-shot-note-second");
  add("div", "learn-slot-main");
  add("div", "learn-slot-second");
  add("div", "open-app-slot-main");
  add("div", "open-app-slot-second");
  return doc;
}

function makeMinionDom() {
  const doc = new FakeDocument();
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  add("select", "pane-picker");
  add("iframe", "canvas-frame");
  add("div", "canvas-empty");
  add("div", "open-app-slot-main");
  add("div", "learn-slot-main");
  return doc;
}

test("D75 (Operation page): Watch/Learn panel and canvas badge switch from running to ended+saved without reload when status flips", async () => {
  const doc = makeOperateDom();
  const slot = doc.getElementById("learn-slot-main");
  const fake = makeFakeTimers();
  let running = true;
  let skills = [];
  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "advisor", scope: "mission" });
    if (u.pathname === "/mission/api/learn/api/status") {
      return json(200, running
        ? { learning: true, sessions: [{ id: "api-1", pane_id: "p-1", app: { name: "God's Eye View" }, state: "recording" }] }
        : { learning: false, sessions: [] });
    }
    if (u.pathname === "/mission/api/learn/skills") return json(200, { skills, ops: [] });
    if (u.pathname === "/mission/api/assist/learn-reviews") return json(200, { messages: [] });
    return json(404, {});
  };

  const h = mountLearn(doc, slot, {
    apiBase: "/mission/api",
    fetch: doFetch,
    missionId: () => "m-1",
    getPane: () => ({ pane_id: "p-1", label: "God's Eye View" }),
    pollMs: 8000,
    setInterval: fake.setInterval,
    clearInterval: fake.clearInterval,
  });
  await flush();

  const toggle = slot.querySelector(".learn-toggle");
  const recBox = slot.querySelector(".learn-rec");
  const startBox = slot.querySelector(".learn-start");
  assert.equal(toggle.textContent, "Watching/Learning…");
  assert.equal(recBox.hidden, false);
  assert.equal(startBox.hidden, true);
  assert.equal(h.state().skills, 0);

  // Kheira or the 10-min limit ends exploring and saves the skill
  running = false;
  skills = [{ id: "sk-1", title: "Explore God's Eye View", name: "Explore God's Eye View", steps: 3, app: { name: "God's Eye View" } }];

  // Poll ticks (without reloading the page or changing mode)
  await fake.runLive();
  await flush();

  assert.equal(toggle.textContent, "Watch/Learn", "canvas badge returns to Watch/Learn");
  assert.equal(recBox.hidden, true, "running box hides when ended");
  assert.equal(startBox.hidden, false, "start box returns when ended");
  assert.equal(h.state().skills, 1, "saved skill is loaded without reload");
  assert.ok(slot.querySelectorAll(".learn-item").some((li) => li.textContent.includes("Explore God's Eye View")));
  h.destroy();
});

test("D75 (Minion page): alwaysShow Watch/Learn polls status and updates to ended+saved even when mode route returns 404", async () => {
  const doc = makeMinionDom();
  const slot = doc.getElementById("learn-slot-main");
  const fake = makeFakeTimers();
  let running = true;
  let skills = [];
  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions/minion/mode") return json(404, { error: { code: "E_NOT_FOUND", message: "no mode" } });
    if (u.pathname === "/mission/api/learn/api/status") {
      return json(200, running
        ? { learning: true, sessions: [{ id: "api-2", pane_id: "p-9", app: { name: "God's Eye View" }, state: "recording" }] }
        : { learning: false, sessions: [] });
    }
    if (u.pathname === "/mission/api/learn/skills") return json(200, { skills, ops: [] });
    if (u.pathname === "/mission/api/assist/learn-reviews") return json(200, { messages: [] });
    return json(404, {});
  };

  const h = mountLearn(doc, slot, {
    apiBase: "/mission/api",
    fetch: doFetch,
    missionId: () => "minion",
    alwaysShow: true,
    getPane: () => ({ pane_id: "p-9", label: "God's Eye View" }),
    pollMs: 8000,
    setInterval: fake.setInterval,
    clearInterval: fake.clearInterval,
  });
  await flush();

  const toggle = slot.querySelector(".learn-toggle");
  assert.equal(toggle.textContent, "Watching/Learning…");

  running = false;
  skills = [{ id: "sk-2", title: "God's Eye View tour", name: "God's Eye View tour", steps: 5, app: { name: "God's Eye View" } }];
  await fake.runLive();
  await flush();

  assert.equal(toggle.textContent, "Watch/Learn");
  assert.equal(h.state().skills, 1);
  assert.ok(slot.querySelectorAll(".learn-item").some((li) => li.textContent.includes("God's Eye View tour")));
  h.destroy();
});

test("D78 (Operation page): agent-opened pane appears in picker and is put on empty canvas or same-app canvas", async () => {
  const doc = makeOperateDom();
  const canvasTimers = [];
  let agentPanes = [];
  const ownerPanes = [];
  let rev = 1;

  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/missions") return json(200, { login: "alice", missions: [{ mission_id: "m-1", objective: "Explore", state: "running" }] });
    if (u.pathname === "/mission/api/m-1/kanban") return json(200, { mission_id: "m-1", columns: {}, minions: [] });
    if (u.pathname === "/api/panes") return json(200, { panes: [] });
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "advisor", scope: "mission" });
    if (u.pathname === "/ops/stop") return json(200, { stopped: false });
    if (u.pathname === "/mission/api/approvals") return json(200, { approvals: [] });
    if (u.pathname === "/mission/api/machines") return json(200, { machines: [{ node_id: "n-ryzen", role: "overlord", online: true, name: "ryzen" }] });
    if (u.pathname === "/mission/api/missions/m-1/canvas-state") {
      return json(200, { rev: `r-${rev}`, slots: {}, owner_panes: ownerPanes, agent_panes: agentPanes });
    }
    if (u.pathname.startsWith("/canvas/")) return { ok: true, status: 200, text: async () => "<html></html>" };
    return json(404, {});
  };

  const op = mountOperate(doc, {
    fetch: doFetch,
    EventSource: null,
    sessionStorage: makeMemoryStorage(),
    location: { search: "?mission=m-1", hash: "" },
    canvasSetInterval: (fn) => (canvasTimers.push(fn), canvasTimers.length),
    canvasClearInterval: () => {},
  });
  await op.ready;
  await flush();

  const picker = doc.getElementById("pane-picker-main");
  assert.equal(picker.value, "", "starts with empty canvas");

  // Agent opens a pane (source: mission_task) on this machine
  agentPanes = [{ pane_id: "p-agent-1", node_id: "n-ryzen", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "mission_task" }];
  rev++;
  await canvasTimers[0]();
  await flush();

  assert.ok(picker.querySelectorAll("option").some((o) => o.value === "n-ryzen\0p-agent-1"), "agent-opened pane is in picker");
  assert.equal(picker.value, "n-ryzen\0p-agent-1", "agent-opened pane is put on empty canvas");
  assert.equal(doc.getElementById("canvas-frame-main").hidden, false);

  // Now owner has a pane of the same app open, and an agent opens a second pane of the same app
  ownerPanes.push({ pane_id: "p-owner-1", node_id: "n-ryzen", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "owner_open_app" });
  agentPanes = [{ pane_id: "p-agent-2", node_id: "n-ryzen", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/orders", source: "agent" }];
  rev++;
  await canvasTimers[0]();
  await flush();

  assert.equal(picker.value, "n-ryzen\0p-agent-2", "newly opened agent pane of same app is shown on canvas");
  op.close();
});

test("D78 (Minion page): agent-opened pane appears in picker and is put on empty canvas or same-app canvas", async () => {
  const doc = makeMinionDom();
  const timers = [];
  let panes = [];
  let sharedMain;

  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/minion/panes") return json(200, { node_id: "n-eff", panes });
    if (u.pathname === "/mission/api/minion/canvas") return json(200, sharedMain === undefined ? {} : { main: sharedMain });
    if (u.pathname === "/mission/api/tasks") return json(200, { tasks: [] });
    if (u.pathname === "/mission/api/flow") return json(200, { join: { state: "joined", overlord: "ryzen" } });
    return json(404, {});
  };

  const m = mountMinionOperate({
    doc,
    fetch: doFetch,
    pollMs: 2000,
    setInterval: (fn) => (timers.push(fn), timers.length),
    clearInterval: () => {},
  });
  await flush();

  const picker = doc.getElementById("pane-picker");
  assert.equal(picker.value, "");
  assert.equal(doc.getElementById("canvas-empty").hidden, false);

  // Agent opens a pane on this minion
  panes = [{ pane_id: "p-m1", node_id: "n-eff", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "mission_task" }];
  await m.refresh();
  await flush();

  assert.ok(picker.querySelectorAll("option").some((o) => o.value === "n-eff\0p-m1"));
  assert.equal(picker.value, "n-eff\0p-m1");
  assert.equal(doc.getElementById("canvas-frame").hidden, false);
  assert.equal(doc.getElementById("canvas-empty").hidden, true);

  // Owner opens the same app, and another agent pane opens for the same app
  panes = [
    { pane_id: "p-owner", node_id: "n-eff", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "owner_open_app" },
  ];
  sharedMain = "n-eff\0p-owner";
  await m.refresh();
  await flush();
  assert.equal(picker.value, "n-eff\0p-owner");

  panes = [
    { pane_id: "p-owner", node_id: "n-eff", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/", source: "owner_open_app" },
    { pane_id: "p-m2", node_id: "n-eff", title: "God's Eye View", app: "http://127.0.0.1:42003", url: "http://127.0.0.1:42003/orders", source: "agent" },
  ];
  await m.refresh();
  await flush();

  assert.equal(picker.value, "n-eff\0p-m2", "agent pane of same app replaces owner pane on minion canvas");
  m.close();
});

test("D75 (Step recording): pollRec seeing state !== recording ends Watch/Learn and loads saved skill without reload", async () => {
  const doc = makeOperateDom();
  const slot = doc.getElementById("learn-slot-main");
  const fake = makeFakeTimers();
  let recState = "recording";
  let skills = [];
  const doFetch = async (url) => {
    const u = new URL(url, "http://x");
    if (u.pathname === "/mission/api/m-1/mode") return json(200, { mode: "advisor", scope: "mission" });
    if (u.pathname === "/mission/api/learn/start") return json(200, { session: { id: "rec-1", name: "Explore app", state: "recording" } });
    if (u.pathname === "/mission/api/learn/api/start") return json(200, { session: { id: "api-1", pane_id: "p-1", state: "recording" } });
    if (u.pathname === "/mission/api/learn/rec-1") return json(200, { session: { id: "rec-1", state: recState, steps: 2, secrets: 0 } });
    if (u.pathname === "/mission/api/learn/api/status") return json(200, { learning: recState === "recording", sessions: recState === "recording" ? [{ id: "api-1", pane_id: "p-1", state: "recording" }] : [] });
    if (u.pathname === "/mission/api/learn/skills") return json(200, { skills, ops: [] });
    if (u.pathname === "/mission/api/assist/learn-reviews") return json(200, { messages: [] });
    return json(404, {});
  };

  const h = mountLearn(doc, slot, {
    apiBase: "/mission/api",
    fetch: doFetch,
    missionId: () => "m-1",
    getPane: () => ({ pane_id: "p-1", label: "God's Eye View" }),
    pollMs: 8000,
    setInterval: fake.setInterval,
    clearInterval: fake.clearInterval,
  });
  await flush();

  const toggle = slot.querySelector(".learn-toggle");
  toggle.click();
  await flush();
  assert.equal(toggle.textContent, "Watching/Learning…");

  recState = "saved";
  skills = [{ id: "sk-step", title: "Explore app", name: "Explore app", steps: 2, app: { name: "God's Eye View" } }];
  await fake.runLive();
  await flush();

  assert.equal(toggle.textContent, "Watch/Learn");
  assert.equal(h.state().skills, 1);
  h.destroy();
});
