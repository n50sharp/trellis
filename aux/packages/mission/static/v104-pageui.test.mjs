// D86, D88, D91 (Kheira v1.0.4) tests:
// - D88: add-on tab (source browser_ext) shows Close app on minion page & overlord, detaches tab and says it stays open in Edge
// - D86: idle page request count over 60 s < 90 (< 1.5 req/s); Watch/Learn status every 15 s when idle; no polls while hidden
// - D91: done mission card whose pane is gone adds no picker entry

import test from "node:test";
import assert from "node:assert/strict";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountOperate } from "./operate.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountLearn } from "./learn.mjs";
import { mountOpenApp } from "./open-app.mjs";

function makeClock(start = 1_000_000) {
  let t = start;
  let nextId = 1;
  const intervals = new Map();
  const timeouts = new Map();
  return {
    now: () => t,
    setInterval: (fn, ms) => {
      const id = nextId++;
      intervals.set(id, { fn, ms: Math.max(1, ms), next: t + Math.max(1, ms) });
      return id;
    },
    clearInterval: (id) => { intervals.delete(id); },
    setTimeout: (fn, ms) => {
      const id = nextId++;
      timeouts.set(id, { fn, at: t + Math.max(0, ms) });
      return id;
    },
    clearTimeout: (id) => { timeouts.delete(id); },
    async advance(ms) {
      const target = t + ms;
      while (true) {
        let soonest = null;
        let kind = null;
        for (const [id, it] of intervals) {
          if (it.next <= target && (!soonest || it.next < soonest.at)) soonest = { id, at: it.next, it }, kind = "iv";
        }
        for (const [id, to] of timeouts) {
          if (to.at <= target && (!soonest || to.at < soonest.at)) soonest = { id, at: to.at, to }, kind = "to";
        }
        if (!soonest) break;
        t = soonest.at;
        if (kind === "to") {
          timeouts.delete(soonest.id);
          await soonest.to.fn();
        } else {
          soonest.it.next = t + soonest.it.ms;
          await soonest.it.fn();
        }
        await new Promise((r) => setImmediate(r));
      }
      t = target;
    },
  };
}

function makeFakeFetch(routes, log = []) {
  return async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    log.push({ method, url, body });
    const key = `${method} ${url}`;
    const handler = routes[key] ?? Object.entries(routes).find(([k]) => k.endsWith("*") && key.startsWith(k.slice(0, -1)))?.[1];
    const out = handler ? await handler(body, url) : { status: 200, body: {} };
    const status = out?.status ?? 200;
    return {
      ok: status >= 200 && status < 300,
      status,
      async json() { return out?.body ?? {}; },
      async text() { return typeof out?.body === "string" ? out.body : JSON.stringify(out?.body ?? {}); },
    };
  };
}

function makeMinionDoc() {
  const doc = new FakeDocument();
  doc.visibilityState = "visible";
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    return el;
  };
  add("p", "operate-feedback");
  add("ul", "tasks-list");
  add("p", "tasks-empty");
  add("span", "tasks-count");
  add("button", "tasks-clear");
  add("button", "tasks-older");
  add("select", "pane-picker");
  add("iframe", "canvas-frame");
  add("div", "canvas-empty");
  add("span", "open-app-slot");
  add("span", "learn-slot-main");
  add("div", "assist-slot");
  return doc;
}

function makeOverlordDoc() {
  const doc = new FakeDocument();
  doc.visibilityState = "visible";
  const byId = new Map();
  doc.getElementById = (id) => byId.get(id) ?? null;
  const add = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    el.id = id;
    if (cls) el.className = cls;
    doc.body.appendChild(el);
    byId.set(id, el);
    return el;
  };
  add("p", "operate-feedback");
  add("select", "mission-picker");
  add("span", "mission-state");
  add("select", "pane-picker-main");
  add("select", "pane-picker-second");
  add("iframe", "canvas-frame-main");
  add("iframe", "canvas-frame-second");
  add("div", "canvas-empty-main");
  add("div", "canvas-empty-second");
  add("div", "open-app-slot-main");
  add("div", "open-app-slot-second");
  add("div", "learn-slot-main");
  add("div", "learn-slot-second");
  add("div", "kanban");
  add("div", "terminal");
  add("div", "assist-slot");
  return doc;
}

test("D88: minion page shows Close app for browser_ext tab, detaches it, and says it stays open in Edge", async () => {
  const doc = makeMinionDoc();
  const calls = [];
  let panes = [
    { pane_id: "x-42-abc", source: "browser_ext", opened_by: "owner", title: "God's Eye View", app: "godseye.test", url: "https://godseye.test/" },
  ];
  const fetch = makeFakeFetch({
    "GET /mission/api/minion/tasks": () => ({ body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ body: { stage: "ready", mode: "advisor" } }),
    "GET /mission/api/minion/panes": () => ({ body: { node_id: "n-effibit", panes } }),
    "GET /mission/api/mode": () => ({ body: { mode: "advisor" } }),
    "POST /mission/api/minion/close-app": (body) => {
      calls.push(body);
      panes = [];
      return { body: { pane_id: body.pane_id } };
    },
  });
  const page = mountMinionOperate({
    doc,
    fetch,
    pollMs: 0,
    mountOpenApp,
    mountLearn: () => ({ refresh: () => {}, destroy: () => {} }),
    mountAssist: () => ({ close: () => {} }),
  });
  await page.ready;

  const closeBtn = doc.getElementById("open-app-slot").querySelector(".open-app-close");
  assert.ok(closeBtn, "Close app button exists");
  assert.equal(closeBtn.hidden, false, "Close app is shown for browser_ext tab on minion page");

  closeBtn.click();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(calls.length, 1);
  assert.equal(calls[0].pane_id, "x-42-abc");
  const fb = doc.getElementById("operate-feedback")?.textContent || "";
  assert.match(fb, /detach/i);
  assert.match(fb, /Edge/i);
  page.close();
});

test("D88: minion page reports error and does not claim detach when close-app returns non-ok", async () => {
  const doc = makeMinionDoc();
  const panes = [
    { pane_id: "x-42-abc", source: "browser_ext", opened_by: "owner", title: "God's Eye View", app: "godseye.test", url: "https://godseye.test/" },
  ];
  const fetch = makeFakeFetch({
    "GET /mission/api/minion/tasks": () => ({ body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ body: { stage: "ready", mode: "advisor" } }),
    "GET /mission/api/minion/panes": () => ({ body: { node_id: "n-effibit", panes } }),
    "GET /mission/api/mode": () => ({ body: { mode: "advisor" } }),
    "POST /mission/api/minion/close-app": () => ({ status: 500, body: { error: { message: "node refused close" } } }),
  });
  const page = mountMinionOperate({
    doc,
    fetch,
    pollMs: 0,
    mountOpenApp,
    mountLearn: () => ({ refresh: () => {}, destroy: () => {} }),
    mountAssist: () => ({ close: () => {} }),
  });
  await page.ready;

  const closeBtn = doc.getElementById("open-app-slot").querySelector(".open-app-close");
  closeBtn.click();
  await new Promise((r) => setTimeout(r, 15));

  const fb = doc.getElementById("operate-feedback")?.textContent || "";
  assert.match(fb, /Could not detach the tab/i);
  assert.match(fb, /node refused close/i);
  assert.doesNotMatch(fb, /Tab detached/i);
  page.close();
});

test("D88: overlord shows Close app for a minion's browser_ext tab, detaches it, and says it stays open in Edge", async () => {
  const doc = makeOverlordDoc();
  const closeCalls = [];
  let minionPanes = [
    { pane_id: "x-77-ext", node_id: "n-eff", source: "browser_ext", opened_by: "owner", title: "God's Eye View", url: "https://godseye.test/" },
  ];
  const fetch = makeFakeFetch({
    "GET /mission/api/missions": () => ({ body: { missions: [{ mission_id: "m-1", objective: "Run 1", state: "running" }] } }),
    "GET /mission/api/missions/m-1": () => ({ body: { mission: { mission_id: "m-1", objective: "Run 1", state: "running" } } }),
    "GET /mission/api/m-1/kanban": () => ({ body: { mission_id: "m-1", columns: { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] } } }),
    "GET /mission/api/panes": () => ({ body: { panes: [] } }),
    "GET /mission/api/missions/m-1/canvas-state*": () => ({ body: { rev: "1", slots: { main: "n-eff\0x-77-ext", second: "" }, owner_panes: [], agent_panes: [] } }),
    "POST /mission/api/missions/m-1/canvas-state": () => ({ body: { rev: "2", slots: { main: "", second: "" }, owner_panes: [], agent_panes: [] } }),
    "GET /mission/api/machines": () => ({ body: { machines: [{ node_id: "n-eff", name: "effibit01", online: true }] } }),
    "GET /mission/api/minion-panes*": () => ({ body: { panes: minionPanes } }),
    "POST /mission/api/missions/m-1/close-app": (body) => {
      closeCalls.push(body);
      minionPanes = [];
      return { body: { pane_id: body.pane_id, node_id: body.node_id } };
    },
  });
  const page = mountOperate(doc, {
    fetch,
    EventSource: null,
    canvasPollMs: 0,
    statePollMs: 0,
    minionListMs: 0,
    mountKanban: () => ({ close: () => {} }),
    mountTerminal: () => ({ close: () => {} }),
    mountStage: () => ({ close: () => {} }),
    mountAssist: () => ({ close: () => {} }),
    mountGoal: () => ({ setMission: async () => {}, close: () => {} }),
  });
  await page.ready;

  const picker = doc.getElementById("pane-picker-main");
  assert.equal(picker.value, "n-eff\0x-77-ext");
  const closeBtn = doc.getElementById("open-app-slot-main").querySelector(".open-app-close");
  assert.ok(closeBtn);
  assert.equal(closeBtn.hidden, false, "Close app is shown on overlord for minion browser_ext tab");

  closeBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.equal(closeCalls.length, 1);
  assert.deepEqual(closeCalls[0], { node_id: "n-eff", pane_id: "x-77-ext" });
  const fb = doc.getElementById("operate-feedback")?.textContent || "";
  assert.match(fb, /detach/i);
  assert.match(fb, /Edge/i);
  page.close();
});

test("D86: idle minion page makes < 90 requests over 60 s (< 1.5 req/s)", async () => {
  const doc = makeMinionDoc();
  const clock = makeClock();
  const reqs = [];
  const fetch = makeFakeFetch({
    "GET /mission/api/minion/tasks": () => ({ body: { tasks: [] } }),
    "GET /mission/api/flow": () => ({ body: { stage: "ready", mode: "advisor" } }),
    "GET /mission/api/minion/panes": () => ({ body: { node_id: "n-1", panes: [] } }),
    "GET /mission/api/mode": () => ({ body: { mode: "advisor" } }),
    "GET /mission/api/learn/skills": () => ({ body: { skills: [] } }),
    "GET /mission/api/learn/api/status*": () => ({ body: { sessions: [] } }),
    "GET /mission/api/assist/learn-reviews": () => ({ body: { reviews: [] } }),
  }, reqs);

  const page = mountMinionOperate({
    doc,
    fetch,
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    mountOpenApp,
    mountLearn: (d, slot, ctx) => mountLearn(d, slot, { ...ctx, now: clock.now, setInterval: clock.setInterval, clearInterval: clock.clearInterval }),
    mountAssist: () => ({ close: () => {} }),
  });
  await page.ready;
  reqs.length = 0;

  await clock.advance(60_000);
  assert.ok(reqs.length < 90, `expected < 90 requests over 60 s, got ${reqs.length}`);
  const statusReqs = reqs.filter((r) => r.url.includes("/learn/api/status"));
  assert.ok(statusReqs.length <= 5, `expected idle learn status <= 5 times in 60 s (every 15 s), got ${statusReqs.length}`);
  page.close();
});

test("D86: hidden page makes no learn polls", async () => {
  const doc = new FakeDocument();
  doc.visibilityState = "hidden";
  const clock = makeClock();
  const reqs = [];
  const fetch = makeFakeFetch({
    "GET /mission/api/missions/m-1/mode": () => ({ body: { mode: "advisor" } }),
    "GET /mission/api/learn/skills": () => ({ body: { skills: [] } }),
    "GET /mission/api/learn/api/status*": () => ({ body: { sessions: [] } }),
    "GET /mission/api/assist/learn-reviews": () => ({ body: { reviews: [] } }),
  }, reqs);

  const slot = doc.createElement("div");
  doc.body.appendChild(slot);
  const h = mountLearn(doc, slot, {
    fetch,
    missionId: () => "m-1",
    pollMs: 2000,
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
  });
  await new Promise((r) => setTimeout(r, 10));
  reqs.length = 0;

  await clock.advance(30_000);
  assert.equal(reqs.length, 0, `expected 0 learn polls while hidden, got ${reqs.length}`);
  h.destroy();
});

test("D91: a done mission card whose pane is gone adds no picker entry", async () => {
  const doc = makeOverlordDoc();
  const fetch = makeFakeFetch({
    "GET /mission/api/missions": () => ({
      body: { missions: [{ mission_id: "m-01M8VC4BHN8R3EZQ8Y1HB6306J", objective: "testrun 13", state: "done" }] },
    }),
    "GET /mission/api/missions/m-01M8VC4BHN8R3EZQ8Y1HB6306J": () => ({
      body: { mission: { mission_id: "m-01M8VC4BHN8R3EZQ8Y1HB6306J", objective: "testrun 13", state: "done" } },
    }),
    "GET /mission/api/m-01M8VC4BHN8R3EZQ8Y1HB6306J/kanban": () => ({
      body: {
        mission_id: "m-01M8VC4BHN8R3EZQ8Y1HB6306J",
        columns: {
          todo: [],
          assigned: [],
          in_progress: [],
          needs_you: [],
          done: [
            {
              task_id: "t-done-1",
              title: "steps ...",
              minion: "effibit01",
              pane_id: "p-01M8VCE0H4H3NA8PAM37Y0RD3D",
              state: "done",
            },
          ],
        },
      },
    }),
    "GET /mission/api/panes": () => ({ body: { panes: [] } }),
    "GET /mission/api/missions/m-01M8VC4BHN8R3EZQ8Y1HB6306J/canvas-state*": () => ({
      body: { rev: "1", slots: { main: "", second: "" }, owner_panes: [], agent_panes: [] },
    }),
    "GET /mission/api/machines": () => ({ body: { machines: [] } }),
  });

  const page = mountOperate(doc, {
    fetch,
    EventSource: null,
    canvasPollMs: 0,
    statePollMs: 0,
    minionListMs: 0,
    mountKanban: () => ({ close: () => {} }),
    mountTerminal: () => ({ close: () => {} }),
    mountStage: () => ({ close: () => {} }),
    mountAssist: () => ({ close: () => {} }),
    mountGoal: () => ({ setMission: async () => {}, close: () => {} }),
  });
  await page.ready;

  const mainOpts = [...doc.getElementById("pane-picker-main").querySelectorAll("option")].map((o) => o.value);
  const secondOpts = [...doc.getElementById("pane-picker-second").querySelectorAll("option")].map((o) => o.value);
  assert.deepEqual(mainOpts, [""], "dead board pane is not in Main Canvas picker");
  assert.deepEqual(secondOpts, [""], "dead board pane is not in Second Canvas picker");
  page.close();
});

test("D86: idle overlord page makes < 90 requests over 60 s (< 1.5 req/s)", async () => {
  const doc = makeOverlordDoc();
  const clock = makeClock();
  const reqs = [];
  const fetch = makeFakeFetch({
    "GET /mission/api/missions": () => ({ body: { missions: [{ mission_id: "m-1", objective: "Run 1", state: "running" }] } }),
    "GET /mission/api/missions/m-1": () => ({ body: { mission: { mission_id: "m-1", objective: "Run 1", state: "running" } } }),
    "GET /mission/api/m-1/kanban": () => ({ body: { mission_id: "m-1", columns: { todo: [], assigned: [], in_progress: [], needs_you: [], done: [] } } }),
    "GET /mission/api/panes": () => ({ body: { panes: [] } }),
    "GET /mission/api/missions/m-1/canvas-state*": () => ({ body: { rev: "1", slots: { main: "", second: "" }, owner_panes: [], agent_panes: [] } }),
    "GET /mission/api/machines": () => ({ body: { machines: [{ node_id: "n-eff", name: "effibit01", online: true }] } }),
    "GET /mission/api/minion-panes*": () => ({ body: { panes: [] } }),
    "GET /mission/api/missions/m-1/mode": () => ({ body: { mode: "advisor" } }),
    "GET /mission/api/learn/skills": () => ({ body: { skills: [] } }),
    "GET /mission/api/learn/api/status*": () => ({ body: { sessions: [] } }),
    "GET /mission/api/assist/learn-reviews": () => ({ body: { reviews: [] } }),
  }, reqs);

  const page = mountOperate(doc, {
    fetch,
    EventSource: null,
    now: clock.now,
    feedSetInterval: clock.setInterval,
    feedClearInterval: clock.clearInterval,
    feedSetTimeout: clock.setTimeout,
    feedClearTimeout: clock.clearTimeout,
    mountKanban: () => ({ close: () => {} }),
    mountTerminal: () => ({ close: () => {} }),
    mountStage: () => ({ close: () => {} }),
    mountAssist: () => ({ close: () => {} }),
    mountGoal: () => ({ setMission: async () => {}, close: () => {} }),
  });
  await page.ready;
  reqs.length = 0;

  await clock.advance(60_000);
  assert.ok(reqs.length < 90, `expected < 90 requests over 60 s on overlord, got ${reqs.length}`);
  const statusReqs = reqs.filter((r) => r.url.includes("/learn/api/status"));
  assert.ok(statusReqs.length <= 8, `expected idle learn status <= 8 times across 2 slots in 60 s, got ${statusReqs.length}`);
  page.close();
});
