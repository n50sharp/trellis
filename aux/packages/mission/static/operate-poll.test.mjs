// D99: overlord Operation page polling budget (<= 2.5 req/s with 1 minion + 1 attached tab; 0 when hidden).
import assert from "node:assert/strict";
import { test } from "node:test";
import { mountAssist } from "./assist-panel.mjs";
import { mountContextMeter } from "./context-meter.mjs";
import { mountLearn } from "./learn.mjs";
import { mountOperate } from "./operate.mjs";

function makeFakeTimers() {
  let nextId = 1;
  let nowMs = 0;
  const tasks = new Map();

  const setTimeoutFn = (fn, ms = 0) => {
    const id = nextId++;
    tasks.set(id, { id, fn, at: nowMs + Math.max(0, Number(ms) || 0), interval: null });
    return { id, unref() {} };
  };
  const clearTimeoutFn = (handle) => {
    const id = typeof handle === "object" && handle !== null ? handle.id : handle;
    tasks.delete(id);
  };
  const setIntervalFn = (fn, ms = 0) => {
    const id = nextId++;
    const step = Math.max(1, Number(ms) || 1);
    tasks.set(id, { id, fn, at: nowMs + step, interval: step });
    return { id, unref() {} };
  };
  const clearIntervalFn = clearTimeoutFn;

  const advanceBy = async (ms) => {
    const target = nowMs + ms;
    while (true) {
      let next = null;
      for (const t of tasks.values()) {
        if (t.at <= target && (!next || t.at < next.at)) next = t;
      }
      if (!next) break;
      nowMs = next.at;
      if (next.interval === null) {
        tasks.delete(next.id);
      } else {
        next.at = nowMs + next.interval;
      }
      await next.fn();
      for (let i = 0; i < 4; i++) await Promise.resolve();
    }
    nowMs = target;
  };

  return {
    now: () => nowMs,
    setTimeout: setTimeoutFn,
    clearTimeout: clearTimeoutFn,
    setInterval: setIntervalFn,
    clearInterval: clearIntervalFn,
    advanceBy,
  };
}

function makeEl(id = "") {
  const listeners = new Map();
  const el = {
    id,
    hidden: false,
    disabled: false,
    value: "",
    textContent: "",
    title: "",
    src: "",
    dataset: {},
    style: {},
    children: [],
    classList: {
      add() {},
      remove() {},
      toggle() {},
      contains: () => false,
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    setAttribute(k, v) {
      this[k] = v;
    },
    getAttribute(k) {
      return this[k] ?? null;
    },
    removeAttribute(k) {
      delete this[k];
    },
    append(...nodes) {
      for (const n of nodes) this.children.push(n);
    },
    appendChild(n) {
      this.children.push(n);
      return n;
    },
    replaceChildren(...nodes) {
      this.children = [...nodes];
    },
    remove() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    focus() {},
    scrollIntoView() {},
  };
  return el;
}

function makeDoc() {
  const byId = new Map();
  const docListeners = new Map();
  const ids = [
    "mission-picker", "mission-state", "sample-tag", "start-mission-btn", "start-state",
    "start-reason", "continue-mission-btn", "stop-mission-btn", "goal-check-slot",
    "pane-picker-main", "pane-picker-second", "canvas-second", "canvas-frame-main", "canvas-frame-second",
    "canvas-empty-main", "canvas-empty-second", "canvas-shot-main", "canvas-shot-second",
    "canvas-shot-note-main", "canvas-shot-note-second", "open-app-slot-main", "open-app-slot-second",
    "learn-slot-main", "learn-slot-second", "assist-slot", "stage-bar",
    "mode-slot", "flow-slot", "terminal-slot", "ops-drawer", "ops-tabs",
    "approvals-badge", "menu-approvals-badge", "context-meter",
  ];
  for (const id of ids) byId.set(id, makeEl(id));

  const doc = {
    visibilityState: "visible",
    head: makeEl("head"),
    body: makeEl("body"),
    getElementById(id) {
      return byId.get(id) ?? null;
    },
    createElement(tag) {
      const node = makeEl(tag);
      node.ownerDocument = doc;
      return node;
    },
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    emit(type, ev = {}) {
      for (const fn of [...(docListeners.get(type) ?? [])]) fn(ev);
    },
  };
  for (const node of byId.values()) node.ownerDocument = doc;
  return doc;
}

test("D99: overlord Operation page makes <= 2.5 requests/s with 1 minion and 1 attached tab; hidden page polls nothing", async () => {
  const timers = makeFakeTimers();
  const doc = makeDoc();
  const counts = new Map();
  let total = 0;

  const countingFetch = async (url) => {
    const clean = String(url).split("?")[0];
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
    total++;

    if (clean === "/mission/api/missions") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          missions: [{ mission_id: "m-1", objective: "Test", state: "running", text: "Run" }],
        }),
      };
    }
    if (clean === "/mission/api/missions/m-1") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ mission_id: "m-1", objective: "Test", state: "running", text: "Run" }),
      };
    }
    if (clean === "/mission/api/machines") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          machines: [
            { node_id: "n-overlord", name: "ryzen", role: "overlord", online: true },
            { node_id: "n-1", name: "effibit01", role: "minion", online: true },
          ],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          panes: [{ pane_id: "p-1", title: "App", url: "https://app.example.test", source: "browser_ext", lease: { state: "active" } }],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes/frame") {
      return { ok: true, status: 200, json: async () => ({ image: "data:image/png;base64,AA==" }) };
    }
    if (clean === "/mission/api/missions/m-1/canvas-state") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rev: "1",
          owner_panes: [],
          agent_panes: [],
          slots: { main: "n-1\0p-1", second: "" },
        }),
      };
    }
    if (clean === "/mission/api/assist") {
      // Active state (remoteWorking: true) so assist-panel polls at its fast 1500ms rate
      return {
        ok: true,
        status: 200,
        json: async () => ({ messages: [], working: true }),
      };
    }
    if (clean === "/mission/api/assist/talk") {
      return { ok: true, status: 200, json: async () => ({ targets: [], offline: [] }) };
    }
    if (clean === "/mission/api/m-1/chat/agents") {
      return { ok: true, status: 200, json: async () => ({ agents: [] }) };
    }
    if (clean === "/mission/api/context") {
      return { ok: true, status: 200, json: async () => ({ used: 1000, budget: 70000, window: 100000, model: "m" }) };
    }
    if (clean === "/mission/api/mode") {
      return { ok: true, status: 200, json: async () => ({ mode: "apprentice" }) };
    }
    if (clean === "/mission/api/approvals") {
      return { ok: true, status: 200, json: async () => ({ approvals: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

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
      location: { search: "?mission=m-1", hash: "" },
      now: timers.now,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      canvasSetInterval: timers.setInterval,
      canvasClearInterval: timers.clearInterval,
      shotSetInterval: timers.setInterval,
      shotClearInterval: timers.clearInterval,
      feedSetInterval: timers.setInterval,
      feedClearInterval: timers.clearInterval,
      mountAssist,
      mountLearn,
    });
    await op.ready;

    const meter = mountContextMeter(doc.getElementById("context-meter"), {
      mission: "m-1",
      fetch: countingFetch,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      doc,
    });
    await meter.refresh();

    // Warm up so assist-panel enters its active 1500ms poll mode, then measure 20s
    await timers.advanceBy(8_000);
    counts.clear();
    total = 0;
    await timers.advanceBy(20_000);

    const rps = total / 20;
    const frameCalls = counts.get("/mission/api/minion-panes/frame") ?? 0;
    assert.ok(frameCalls >= 10, `expected attached tab frame polling (>= 10 calls in 20s), got ${frameCalls}`);
    assert.ok(
      rps <= 2.5,
      `expected <= 2.5 req/s with 1 minion and 1 attached tab, got ${rps.toFixed(2)} (${total} in 20s): ${JSON.stringify(Object.fromEntries(counts))}`,
    );

    // Approvals/chat fast poll must still be responsive (<= 1.5s interval -> >= 8 /mission/api/assist calls in 20s)
    const assistCalls = counts.get("/mission/api/assist") ?? 0;
    assert.ok(assistCalls >= 8, `expected fast assist polling (>= 8 calls in 20s), got ${assistCalls}`);

    // Hidden page must poll nothing
    doc.visibilityState = "hidden";
    doc.emit("visibilitychange");
    counts.clear();
    total = 0;
    await timers.advanceBy(20_000);

    assert.equal(
      total,
      0,
      `expected 0 requests while page is hidden, got ${total}: ${JSON.stringify(Object.fromEntries(counts))}`,
    );

    meter.stop();
    op.close();
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("D106: overlord Operation page with 1 minion and 2 attached tabs idles under 2 req/s over 60 s while shown canvas pictures refresh every 1-2 s", async () => {
  const timers = makeFakeTimers();
  const doc = makeDoc();
  const counts = new Map();
  let total = 0;
  let frameSeq = 0;

  const countingFetch = async (url) => {
    const clean = String(url).split("?")[0];
    counts.set(clean, (counts.get(clean) ?? 0) + 1);
    total++;

    if (clean === "/mission/api/missions") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          missions: [{ mission_id: "m-1", objective: "Test", state: "running", text: "Run" }],
        }),
      };
    }
    if (clean === "/mission/api/missions/m-1") {
      return {
        ok: true,
        status: 200,
        json: async () => ({ mission_id: "m-1", objective: "Test", state: "running", text: "Run" }),
      };
    }
    if (clean === "/mission/api/machines") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          machines: [
            { node_id: "n-overlord", name: "ryzen", role: "overlord", online: true },
            { node_id: "n-1", name: "effibit01", role: "minion", online: true },
          ],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          panes: [
            { pane_id: "p-1", title: "Tab 1", url: "https://one.example.test", source: "browser_ext", lease: { state: "active" } },
            { pane_id: "p-2", title: "Tab 2", url: "https://two.example.test", source: "browser_ext", lease: { state: "active" } },
          ],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes/frame") {
      frameSeq++;
      return { ok: true, status: 200, json: async () => ({ image: `data:image/png;base64,AA${frameSeq}` }) };
    }
    if (clean === "/mission/api/missions/m-1/canvas-state") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rev: "1",
          owner_panes: [],
          agent_panes: [],
          slots: { main: "n-1\0p-1", second: "n-1\0p-2" },
        }),
      };
    }
    if (clean === "/mission/api/assist") {
      return { ok: true, status: 200, json: async () => ({ messages: [], working: false }) };
    }
    if (clean === "/mission/api/assist/talk") {
      return { ok: true, status: 200, json: async () => ({ targets: [], offline: [] }) };
    }
    if (clean === "/mission/api/m-1/chat/agents") {
      return { ok: true, status: 200, json: async () => ({ agents: [] }) };
    }
    if (clean === "/mission/api/context") {
      return { ok: true, status: 200, json: async () => ({ used: 1000, budget: 70000, window: 100000, model: "m" }) };
    }
    if (clean === "/mission/api/mode") {
      return { ok: true, status: 200, json: async () => ({ mode: "apprentice" }) };
    }
    if (clean === "/mission/api/approvals") {
      return { ok: true, status: 200, json: async () => ({ approvals: [] }) };
    }
    if (clean === "/mission/api/browser/status") {
      return { ok: true, status: 200, json: async () => ({ connected: true, tabs: [] }) };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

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
      location: { search: "?mission=m-1", hash: "" },
      now: timers.now,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      canvasSetInterval: timers.setInterval,
      canvasClearInterval: timers.clearInterval,
      shotSetInterval: timers.setInterval,
      shotClearInterval: timers.clearInterval,
      feedSetInterval: timers.setInterval,
      feedClearInterval: timers.clearInterval,
      mountAssist,
      mountLearn,
    });
    await op.ready;

    const meter = mountContextMeter(doc.getElementById("context-meter"), {
      mission: "m-1",
      fetch: countingFetch,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      doc,
    });
    await meter.refresh();

    // Settle initial mount calls, then measure 60 s of idle polling.
    await timers.advanceBy(2_000);
    counts.clear();
    total = 0;
    await timers.advanceBy(60_000);

    const rps = total / 60;
    const frameCalls = counts.get("/mission/api/minion-panes/frame") ?? 0;
    assert.ok(frameCalls >= 60, `expected both shown canvas pictures to refresh every 1-2 s (>= 60 calls in 60 s), got ${frameCalls}`);
    assert.match(doc.getElementById("canvas-shot-main").src, /^data:image\/png;base64,AA/);
    assert.match(doc.getElementById("canvas-shot-second").src, /^data:image\/png;base64,AA/);
    assert.ok(
      rps < 2.0,
      `expected < 2.0 req/s idle with 1 minion and 2 attached tabs, got ${rps.toFixed(2)} (${total} in 60s): ${JSON.stringify(Object.fromEntries(counts))}`,
    );

    // Hidden page must poll nothing
    doc.visibilityState = "hidden";
    doc.emit("visibilitychange");
    counts.clear();
    total = 0;
    await timers.advanceBy(20_000);
    assert.equal(total, 0, `expected 0 requests while hidden, got ${total}: ${JSON.stringify(Object.fromEntries(counts))}`);

    meter.stop();
    op.close();
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});

test("slotVisible stops shotViews.second from polling /minion-panes/frame when canvas-second is hidden", async () => {
  const timers = makeFakeTimers();
  const doc = makeDoc();
  const framePanes = [];

  const countingFetch = async (url) => {
    const clean = String(url).split("?")[0];
    if (clean === "/mission/api/missions") {
      return { ok: true, status: 200, json: async () => ({ missions: [{ mission_id: "m-1", objective: "Test", state: "running" }] }) };
    }
    if (clean === "/mission/api/missions/m-1") {
      return { ok: true, status: 200, json: async () => ({ mission_id: "m-1", objective: "Test", state: "running", text: "Run" }) };
    }
    if (clean === "/mission/api/machines") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          machines: [
            { node_id: "n-overlord", name: "ryzen", role: "overlord", online: true },
            { node_id: "n-1", name: "effibit01", role: "minion", online: true },
          ],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          panes: [
            { pane_id: "p-1", title: "Tab 1", url: "https://one.example.test", source: "browser_ext", lease: { state: "active" } },
            { pane_id: "p-2", title: "Tab 2", url: "https://two.example.test", source: "browser_ext", lease: { state: "active" } },
          ],
        }),
      };
    }
    if (clean === "/mission/api/minion-panes/frame") {
      const qs = String(url).split("?")[1] ?? "";
      const paneId = new URLSearchParams(qs).get("pane_id");
      framePanes.push(paneId);
      return { ok: true, status: 200, json: async () => ({ image: `data:image/png;base64,AA${framePanes.length}` }) };
    }
    if (clean === "/mission/api/missions/m-1/canvas-state") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          rev: "1",
          owner_panes: [],
          agent_panes: [],
          slots: { main: "n-1\0p-1", second: "n-1\0p-2" },
        }),
      };
    }
    if (clean === "/mission/api/assist") return { ok: true, status: 200, json: async () => ({ messages: [], working: false }) };
    if (clean === "/mission/api/assist/talk") return { ok: true, status: 200, json: async () => ({ targets: [], offline: [] }) };
    if (clean === "/mission/api/m-1/chat/agents") return { ok: true, status: 200, json: async () => ({ agents: [] }) };
    if (clean === "/mission/api/mode") return { ok: true, status: 200, json: async () => ({ mode: "apprentice" }) };
    if (clean === "/mission/api/approvals") return { ok: true, status: 200, json: async () => ({ approvals: [] }) };
    if (clean === "/mission/api/browser/status") return { ok: true, status: 200, json: async () => ({ connected: true, tabs: [] }) };
    return { ok: true, status: 200, json: async () => ({}) };
  };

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
      location: { search: "?mission=m-1", hash: "" },
      now: timers.now,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      canvasSetInterval: timers.setInterval,
      canvasClearInterval: timers.clearInterval,
      shotSetInterval: timers.setInterval,
      shotClearInterval: timers.clearInterval,
      feedSetInterval: timers.setInterval,
      feedClearInterval: timers.clearInterval,
      mountAssist,
      mountLearn,
    });
    await op.ready;

    await timers.advanceBy(2_000);
    doc.getElementById("canvas-second").hidden = true;
    framePanes.length = 0;
    await timers.advanceBy(5_000);

    assert.ok(framePanes.includes("p-1"), "main slot continues polling /minion-panes/frame");
    assert.ok(!framePanes.includes("p-2"), `expected second slot not to poll while canvas-second is hidden, got ${JSON.stringify(framePanes)}`);

    // Unhiding canvas-second allows shotViews.second to poll again
    doc.getElementById("canvas-second").hidden = false;
    framePanes.length = 0;
    await timers.advanceBy(5_000);
    assert.ok(framePanes.includes("p-2"), "second slot resumes polling /minion-panes/frame when canvas-second is unhidden");

    op.close();
  } finally {
    globalThis.setInterval = origSetInterval;
    globalThis.clearInterval = origClearInterval;
    globalThis.setTimeout = origSetTimeout;
    globalThis.clearTimeout = origClearTimeout;
  }
});
