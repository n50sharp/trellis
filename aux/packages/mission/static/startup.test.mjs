// R56 tests for startup.mjs and startup.css (DOM-free via FakeDocument).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { initStartupScreen, STARTUP_STORAGE_KEY } from "./startup.mjs";

function makeFakeStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
  };
}

function makeFakeWindow({ reducedMotion = false } = {}) {
  const listeners = new Map();
  return {
    matchMedia(query) {
      return {
        matches: reducedMotion && String(query).includes("prefers-reduced-motion"),
        media: query,
      };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev) {
      const list = [...(listeners.get(ev.type) ?? [])];
      for (const fn of list) fn(ev);
    },
    fetch: null,
  };
}

function makeFakeTimers() {
  let now = 0;
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => now,
    setTimeout(fn, ms = 0) {
      const id = nextId++;
      timers.set(id, { fn, at: now + Math.max(0, ms) });
      return id;
    },
    clearTimeout(id) {
      timers.delete(id);
    },
    advance(ms) {
      const target = now + ms;
      while (true) {
        let earliest = null;
        for (const [id, t] of timers.entries()) {
          if (t.at <= target && (!earliest || t.at < earliest.at)) {
            earliest = { id, ...t };
          }
        }
        if (!earliest) break;
        timers.delete(earliest.id);
        now = earliest.at;
        earliest.fn();
      }
      now = target;
    },
  };
}

function jsonRes(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return body;
    },
  };
}

async function flushMicrotasks(n = 8) {
  for (let i = 0; i < n; i++) await Promise.resolve();
}

test("startup.mjs never uses innerHTML, startup.css meets contrast/bar/reduced-motion rules, and HTML pages wire it", () => {
  const js = readFileSync(new URL("./startup.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

  const css = readFileSync(new URL("./startup.css", import.meta.url), "utf8");
  assert.match(css, /\.startup-panel/);
  assert.match(css, /\.startup-bar/);
  assert.match(css, /height:\s*[3-9]px/);
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.match(css, /img\/startup\.jpg/);

  for (const page of ["operate.html", "welcome.html", "minion-operate.html", "index.html", "join.html"]) {
    const html = readFileSync(new URL(`./${page}`, import.meta.url), "utf8");
    assert.match(html, /startup\.css/, `${page} should link startup.css`);
    assert.match(html, /startup\.mjs/, `${page} should load startup.mjs`);
  }

  const bgCss = readFileSync(new URL("./background.css", import.meta.url), "utf8");
  assert.match(bgCss, /body::before/);
  assert.match(bgCss, /position:\s*fixed/);
  assert.match(bgCss, /cover/);
  assert.match(bgCss, /linear-gradient\(/);
  assert.match(bgCss, /img\/startup\.jpg/);

  for (const page of [
    "operate.html",
    "welcome.html",
    "minion-operate.html",
    "index.html",
    "join.html",
    "mission-setup.html",
    "team.html",
    "setup.html",
  ]) {
    const html = readFileSync(new URL(`./${page}`, import.meta.url), "utf8");
    assert.match(html, /background\.css/, `${page} should include shared background.css`);
  }
});

test("startup screen shows once per browser session (sessionStorage)", async () => {
  const storage = makeFakeStorage();
  const timers = makeFakeTimers();
  const doc1 = new FakeDocument();
  const win1 = makeFakeWindow();

  const first = initStartupScreen({
    doc: doc1,
    win: win1,
    storage,
    timers,
    fetchFn: async (url) => {
      if (url === "/mission/api/version") return jsonRes({ version: "0.10.9" });
      if (url === "/mission/api/machines") return jsonRes({ machines: [] });
      return jsonRes({}, 404);
    },
  });
  assert.ok(first, "first load in session should show startup screen");
  assert.ok(doc1.body.querySelector(".startup-stage"), "overlay should be mounted in DOM");
  assert.equal(storage.getItem(STARTUP_STORAGE_KEY), "1");

  const doc2 = new FakeDocument();
  const win2 = makeFakeWindow();
  const second = initStartupScreen({
    doc: doc2,
    win: win2,
    storage,
    timers,
    fetchFn: async () => jsonRes({}),
  });
  assert.equal(second, null, "second load in same session should not show startup screen");
  assert.equal(doc2.body.querySelector(".startup-stage"), null);
});

test("startup screen fills version and online machine names, omits machines if unknown, and sets role=status", async () => {
  const doc = new FakeDocument();
  const win = makeFakeWindow();
  const timers = makeFakeTimers();
  const storage = makeFakeStorage();

  const handle = initStartupScreen({
    doc,
    win,
    storage,
    timers,
    fetchFn: async (url) => {
      if (url === "/mission/api/version") return jsonRes({ version: "0.10.9" });
      if (url === "/mission/api/machines") {
        return jsonRes({
          machines: [
            { node_id: "n1", host: "ryzen", online: true },
            { node_id: "n2", host: "effibit01", online: true },
            { node_id: "n3", host: "offline-box", online: false },
          ],
        });
      }
      return jsonRes({}, 404);
    },
  });

  const statusEl = doc.body.querySelector(".startup-status");
  assert.ok(statusEl);
  assert.equal(statusEl.getAttribute("role"), "status");
  assert.equal(statusEl.textContent, "Connecting machines...");

  await flushMicrotasks();

  const verEl = doc.body.querySelector(".startup-ver");
  assert.equal(verEl?.textContent, "beta v0.10.9");
  const machinesEl = doc.body.querySelector(".startup-machines");
  assert.equal(machinesEl?.textContent, "Machines: ryzen, effibit01");

  // When machines are unknown/empty, the line is omitted
  const docNoMachines = new FakeDocument();
  const handle2 = initStartupScreen({
    doc: docNoMachines,
    win: makeFakeWindow(),
    storage: makeFakeStorage(),
    timers: makeFakeTimers(),
    fetchFn: async (url) => {
      if (url === "/mission/api/version") return jsonRes({ version: "0.10.9" });
      return jsonRes({}, 503);
    },
  });
  await flushMicrotasks();
  assert.equal(docNoMachines.body.querySelector(".startup-machines"), null);

  handle.destroy();
  handle2.destroy();
});

test("startup screen waits at least 1.5 s after first data, updates status to Ready, fades and removes from DOM", async () => {
  const doc = new FakeDocument();
  const win = makeFakeWindow();
  const timers = makeFakeTimers();
  const storage = makeFakeStorage();

  const handle = initStartupScreen({
    doc,
    win,
    storage,
    timers,
    fetchFn: async (url) => {
      if (url === "/mission/api/version") return jsonRes({ version: "0.10.9" });
      if (url === "/mission/api/machines") return jsonRes({ machines: [] });
      return jsonRes({}, 404);
    },
  });

  await flushMicrotasks();
  // Signal first data loaded at t=200ms
  timers.advance(200);
  handle.markReady();

  const stage = doc.body.querySelector(".startup-stage");
  assert.ok(stage);
  assert.equal(doc.body.querySelector(".startup-status")?.textContent, "Ready");
  assert.equal(stage.classList.contains("is-fading"), false, "must stay visible until 1.5s minimum");

  // At 1499ms still visible
  timers.advance(1299);
  assert.equal(stage.classList.contains("is-fading"), false);

  // At 1500ms starts fading
  timers.advance(1);
  assert.equal(stage.classList.contains("is-fading"), true);

  // After fade duration (600ms), removed from DOM
  timers.advance(650);
  assert.equal(doc.body.querySelector(".startup-stage"), null);
});

test("startup screen hides at 5 s cap even if first data never arrives", async () => {
  const doc = new FakeDocument();
  const win = makeFakeWindow();
  const timers = makeFakeTimers();
  const storage = makeFakeStorage();

  initStartupScreen({
    doc,
    win,
    storage,
    timers,
    fetchFn: async () => new Promise(() => {}), // never resolves
  });

  timers.advance(4999);
  const stage = doc.body.querySelector(".startup-stage");
  assert.ok(stage);
  assert.equal(stage.classList.contains("is-fading"), false);

  timers.advance(1);
  assert.equal(stage.classList.contains("is-fading"), true);

  timers.advance(650);
  assert.equal(doc.body.querySelector(".startup-stage"), null);
});

test("startup screen skips immediately on click or Esc", async () => {
  // Click skip
  const doc1 = new FakeDocument();
  const win1 = makeFakeWindow();
  const timers1 = makeFakeTimers();
  initStartupScreen({
    doc: doc1,
    win: win1,
    storage: makeFakeStorage(),
    timers: timers1,
    fetchFn: async () => new Promise(() => {}),
  });
  const stage1 = doc1.body.querySelector(".startup-stage");
  assert.ok(stage1);
  stage1.click();
  assert.equal(doc1.body.querySelector(".startup-stage"), null, "click removes overlay immediately");

  // Esc skip
  const doc2 = new FakeDocument();
  const win2 = makeFakeWindow();
  const timers2 = makeFakeTimers();
  initStartupScreen({
    doc: doc2,
    win: win2,
    storage: makeFakeStorage(),
    timers: timers2,
    fetchFn: async () => new Promise(() => {}),
  });
  assert.ok(doc2.body.querySelector(".startup-stage"));
  win2.dispatchEvent({ type: "keydown", key: "Escape" });
  assert.equal(doc2.body.querySelector(".startup-stage"), null, "Escape removes overlay immediately");
});

test("startup screen respects prefers-reduced-motion: no fade animation, removes immediately when ready", async () => {
  const doc = new FakeDocument();
  const win = makeFakeWindow({ reducedMotion: true });
  const timers = makeFakeTimers();
  const storage = makeFakeStorage();

  const handle = initStartupScreen({
    doc,
    win,
    storage,
    timers,
    fetchFn: async () => jsonRes({ version: "0.10.9" }),
  });
  const stage = doc.body.querySelector(".startup-stage");
  assert.ok(stage);
  assert.equal(stage.classList.contains("is-reduced-motion"), true);

  await flushMicrotasks();
  handle.markReady();
  timers.advance(1500);
  // In reduced motion, it should be removed immediately at 1500ms without waiting for a 600ms fade
  assert.equal(doc.body.querySelector(".startup-stage"), null);
});
