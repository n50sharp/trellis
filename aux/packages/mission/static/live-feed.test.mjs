// D50 + D51 tests: shared page feed, hidden tab pause/resume, in-flight guard, slow backoff, and 16s request budget.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountOperate } from "./operate.mjs";
import { mountAssist } from "./assist-panel.mjs";
import { mountLearn } from "./learn.mjs";
import { renderMachines } from "./tabs-machines.mjs";
import { createLiveFeed, getPageFeed } from "./live-feed.mjs";
import "./restart.test.mjs";

function makeVisDoc() {
  const doc = new FakeDocument();
  const listeners = new Map();
  doc.visibilityState = "visible";
  doc.addEventListener = (type, fn) => {
    const set = listeners.get(type) ?? new Set();
    set.add(fn);
    listeners.set(type, set);
  };
  doc.removeEventListener = (type, fn) => {
    listeners.get(type)?.delete(fn);
  };
  doc.emit = (type) => {
    for (const fn of [...(listeners.get(type) ?? [])]) fn({ type, target: doc });
  };
  return doc;
}

function makeTimerHarness(startMs = 1_000_000) {
  let nowMs = startMs;
  let nextId = 1;
  const tasks = new Map(); // id -> { fn, at, intervalMs }
  return {
    now: () => nowMs,
    setTimeout: (fn, ms = 0) => {
      const id = nextId++;
      tasks.set(id, { fn, at: nowMs + Math.max(0, ms), intervalMs: null });
      return id;
    },
    clearTimeout: (id) => {
      tasks.delete(id);
    },
    setInterval: (fn, ms = 0) => {
      const id = nextId++;
      const step = Math.max(1, ms);
      tasks.set(id, { fn, at: nowMs + step, intervalMs: step });
      return id;
    },
    clearInterval: (id) => {
      tasks.delete(id);
    },
    async advanceBy(ms) {
      const target = nowMs + ms;
      while (true) {
        let earliest = null;
        for (const [id, t] of tasks) {
          if (t.at <= target && (!earliest || t.at < earliest.t.at)) {
            earliest = { id, t };
          }
        }
        if (!earliest) break;
        const { id, t } = earliest;
        nowMs = t.at;
        if (t.intervalMs !== null) {
          t.at = nowMs + t.intervalMs;
        } else {
          tasks.delete(id);
        }
        t.fn();
        await Promise.resolve();
        await Promise.resolve();
      }
      nowMs = target;
    },
    activeCount: () => tasks.size,
  };
}

function makeOperatePageDom() {
  const doc = makeVisDoc();
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };
  const header = make("header", "", "topbar card");
  const missionPicker = make("select", "mission-picker");
  const missionState = make("span", "mission-state", "status-pill");
  const modeSlot = make("div", "mode-slot", "mode-slot");
  const stageBar = make("div", "stage-bar", "stage-slot");
  const stopSlot = make("div", "stop-slot");
  const goalSlot = make("div", "goal-check-slot");
  header.append(missionState, stageBar, modeSlot, missionPicker, goalSlot, stopSlot);

  const main = make("main", "operate-root", "operate-shell");
  const left = make("div", "", "operate-left");
  const canvasMain = make("section", "canvas-main", "card panel canvas-panel");
  const learnSlotMain = make("span", "learn-slot-main", "learn-slot");
  const panePickerMain = make("select", "pane-picker-main");
  const frameMain = make("iframe", "canvas-frame-main");
  canvasMain.append(learnSlotMain, panePickerMain, frameMain);

  const bottom = make("div", "", "operate-bottom");
  const canvasSecond = make("section", "canvas-second", "card panel canvas-panel");
  const learnSlotSecond = make("span", "learn-slot-second", "learn-slot");
  const panePickerSecond = make("select", "pane-picker-second");
  const frameSecond = make("iframe", "canvas-frame-second");
  canvasSecond.append(learnSlotSecond, panePickerSecond, frameSecond);
  bottom.append(canvasSecond);
  left.append(canvasMain, bottom);

  const assistPanel = make("aside", "assist-panel", "assist-panel");
  const assistSlot = make("div", "assist-slot");
  assistPanel.append(assistSlot);
  main.append(left, assistPanel);

  const opsDrawer = make("aside", "ops-drawer", "ops-drawer");
  const opsTabs = make("div", "ops-tabs");
  opsDrawer.append(opsTabs);

  doc.body.append(header, main, opsDrawer);
  return { doc, opsTabs };
}

test("Operation page request count in 16s stays within shared-feed budget (<= 25) and never reloads", async () => {
  const { doc, opsTabs } = makeOperatePageDom();
  const timers = makeTimerHarness();
  let reloads = 0;
  doc.defaultView = { location: { reload: () => { reloads += 1; } } };

  const counts = new Map();
  let total = 0;
  const countingFetch = async (url) => {
    const clean = String(url).split("?")[0];
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
    total += 1;
    if (clean === "/mission/api/missions") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          login: "owner@example.test",
          missions: [{ mission_id: "m-1", name: "Demo", state: "running" }],
        }),
      };
    }
    if (clean === "/mission/api/missions/m-1") {
      return { ok: true, status: 200, json: async () => ({ mission: { mission_id: "m-1", name: "Demo", state: "running" } }) };
    }
    if (clean === "/mission/api/m-1/canvas-state") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ rev: "1", owner_panes: [], agent_panes: [], slots: { main: "", second: "" } }),
      };
    }
    if (clean === "/mission/api/machines") {
      return { ok: true, status: 200, json: async () => ({ machines: [{ node_id: "m-node", host: "minion-1", role: "minion", online: true }] }) };
    }
    if (clean === "/mission/api/minion-panes") {
      return { ok: true, status: 200, json: async () => ({ panes: [] }) };
    }
    if (clean === "/mission/api/m-1/mode") {
      return { ok: true, status: 200, json: async () => ({ mission_id: "m-1", mode: "operator", sops: [], minions: [] }) };
    }
    if (clean === "/mission/api/m-1/chat") {
      return { ok: true, status: 200, json: async () => ({ messages: [], working: false }) };
    }
    if (clean === "/mission/api/assist/talk") {
      return { ok: true, status: 200, json: async () => ({ targets: [], offline: [] }) };
    }
    if (clean === "/mission/api/m-1/chat/agents") {
      return { ok: true, status: 200, json: async () => ({ agents: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  // Inject fake timers globally for panels that fall back to global setInterval/setTimeout
  const origSetInterval = globalThis.setInterval;
  const origClearInterval = globalThis.clearInterval;
  const origSetTimeout = globalThis.setTimeout;
  const origClearTimeout = globalThis.clearTimeout;
  globalThis.setInterval = timers.setInterval;
  globalThis.clearInterval = timers.clearInterval;
  globalThis.setTimeout = timers.setTimeout;
  globalThis.clearTimeout = timers.clearTimeout;

  try {
    const op = mountOperate(doc, {
      fetch: countingFetch,
      EventSource: null,
      sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
      location: { search: "", hash: "" },
      now: timers.now,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      canvasSetInterval: timers.setInterval,
      canvasClearInterval: timers.clearInterval,
      mountAssist,
      mountLearn,
    });
    await op.ready;

    // Also mount the Machines tab as it runs on the page
    const machinesTab = renderMachines(opsTabs, {
      fetch: countingFetch,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      now: timers.now,
    });
    await machinesTab.ready;

    // Reset counts after initial mount, then measure 16 seconds of idle polling
    counts.clear();
    total = 0;
    await timers.advanceBy(16_000);

    machinesTab.stop();
    op.close();

    assert.equal(reloads, 0, "freshly opened page must never reload by itself");
    assert.ok(total <= 25, `expected <= 25 idle requests in 16s, got ${total}: ${JSON.stringify(Object.fromEntries(counts))}`);
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("live-feed deduplicates subscribers per URL and never sends overlapping requests", async () => {
  const doc = makeVisDoc();
  const timers = makeTimerHarness();
  let calls = 0;
  let resolveSlow = null;

  const feed = createLiveFeed({
    doc,
    now: timers.now,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    tickMs: 1000,
    slowMs: 3000,
    fetch: () => {
      calls += 1;
      return new Promise((resolve) => {
        resolveSlow = () => resolve({ ok: true, status: 200, json: async () => ({ count: calls }) });
      });
    },
  });

  const gotA = [];
  const gotB = [];
  const unsubA = feed.subscribe({ key: "mode", url: "/mission/api/m-1/mode", intervalMs: 2000, onData: (d) => gotA.push(d.count) });
  const unsubB = feed.subscribe({ key: "mode", url: "/mission/api/m-1/mode", intervalMs: 2000, onData: (d) => gotB.push(d.count) });

  // Advance 2s: starts 1 request shared by both subscribers
  await timers.advanceBy(2000);
  assert.equal(calls, 1);

  // Advance another 4s while request 1 is still pending: must NOT start a second request
  await timers.advanceBy(4000);
  assert.equal(calls, 1);

  // Slow note should be visible while request is waiting past slowMs (3000ms)
  const slowEl = doc.body.querySelector(".trellis-slow-note");
  assert.ok(slowEl && slowEl.hidden === false, "slow note should be shown when request waits past slowMs");
  assert.match(slowEl.textContent, /Connecting.*Trellis is slow to answer/);

  // Resolve the in-flight request: both subscribers get the data
  resolveSlow();
  await Promise.resolve();
  await Promise.resolve();
  assert.deepEqual(gotA, [1]);
  assert.deepEqual(gotB, [1]);

  unsubA();
  unsubB();
  feed.destroy();
});

test("live-feed pauses when tab is hidden and refreshes at once when visible", async () => {
  const doc = makeVisDoc();
  const timers = makeTimerHarness();
  let calls = 0;

  const feed = getPageFeed(doc, {
    now: timers.now,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    tickMs: 1000,
    fetch: async () => {
      calls += 1;
      return { ok: true, status: 200, json: async () => ({ n: calls }) };
    },
  });

  const seen = [];
  const unsub = feed.subscribe({ key: "machines", url: "/mission/api/machines", intervalMs: 4000, onData: (d) => seen.push(d.n) });

  await timers.advanceBy(4000);
  assert.equal(calls, 1);

  // Hide the tab and advance 16s: 0 extra requests
  doc.visibilityState = "hidden";
  doc.emit("visibilitychange");
  await timers.advanceBy(16_000);
  assert.equal(calls, 1, "hidden tab must make no polling requests");

  // Become visible again: refreshes at once
  doc.visibilityState = "visible";
  doc.emit("visibilitychange");
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(calls, 2, "visible tab must refresh at once");

  unsub();
  feed.destroy();
});

test("live-feed backs off after failed answers and resets on fast success", async () => {
  const doc = makeVisDoc();
  const timers = makeTimerHarness();
  let calls = 0;
  let fail = true;

  const feed = createLiveFeed({
    doc,
    now: timers.now,
    setInterval: timers.setInterval,
    clearInterval: timers.clearInterval,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
    tickMs: 1000,
    maxBackoffMs: 16_000,
    fetch: async () => {
      calls += 1;
      if (fail) return { ok: false, status: 503, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => ({ ok: true }) };
    },
  });

  const unsub = feed.subscribe({ key: "status", url: "/mission/api/status", intervalMs: 2000, onData: () => {} });

  // t=2000: call 1 fails -> backoff doubles to 4000ms (next at t=6000)
  await timers.advanceBy(2000);
  assert.equal(calls, 1);

  // t=4000: should NOT have called again yet
  await timers.advanceBy(2000);
  assert.equal(calls, 1);

  // t=6000: call 2 fails -> backoff doubles to 8000ms (next at t=14000)
  await timers.advanceBy(2000);
  assert.equal(calls, 2);

  // t=10000: still backed off
  await timers.advanceBy(4000);
  assert.equal(calls, 2);

  // t=14000: call 3 succeeds -> backoff resets to 2000ms
  fail = false;
  await timers.advanceBy(4000);
  assert.equal(calls, 3);

  // t=16000: normal 2000ms interval resumed
  await timers.advanceBy(2000);
  assert.equal(calls, 4);

  unsub();
  feed.destroy();
});
