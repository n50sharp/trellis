// T125 DOM-free & FakeDocument tests for tabs-machines.mjs and machines.css (imported by src/ops/machines.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { tabsFor } from "./tabs.mjs";
import {
  REFRESH_INTERVAL_MS,
  SETUP_HREF,
  formatLastSeen,
  renderMachines,
  renderMachinesList,
  watchHref,
} from "./tabs-machines.mjs";

const NOW = Date.parse("2026-11-24T12:00:00Z");

const SAMPLE_MACHINES = [
  {
    node_id: "overlord",
    host: "ov-box",
    os: "linux",
    role: "overlord",
    state: "active",
    online: true,
    last_seen: new Date(NOW).toISOString(),
    heartbeat_age_ms: 0,
    outbox_depth: 0,
    degraded: [],
  },
  {
    node_id: "n-win",
    host: "win-box",
    os: "windows",
    role: "minion",
    state: "active",
    online: true,
    last_seen: new Date(NOW - 12_000).toISOString(),
    heartbeat_age_ms: 12_000,
    outbox_depth: 1,
    degraded: [],
    current: {
      mission_id: "M1",
      task_id: "t-1",
      progress: "watching gate",
      pane_id: "pane 7",
    },
  },
  {
    node_id: "n-off",
    host: "off-box",
    os: "linux",
    role: "minion",
    state: "active",
    online: false,
    last_seen: new Date(NOW - 15 * 60_000).toISOString(),
    heartbeat_age_ms: 15 * 60_000,
    degraded: [{ what: "heartbeat", detail: "5 missed heartbeats" }],
  },
  {
    node_id: "n-quar",
    host: "quar-box",
    os: "linux",
    role: "minion",
    state: "quarantined",
    online: false,
    degraded: [],
  },
];

test("tabs-machines.mjs replaces the machines tab on surface page", () => {
  const def = tabsFor("page").find((t) => t.id === "machines");
  assert.ok(def);
  assert.equal(def.render, renderMachines);
});

test("renders one calm card per machine with OS, status dot, last seen in words, task, watch link, and no totals", async () => {
  const doc = new FakeDocument();
  const el = doc.createElement("section");
  const intervals = [];
  let cleared = 0;
  const ac = new AbortController();

  const handle = renderMachines(el, {
    now: () => NOW,
    signal: ac.signal,
    fetch: async () => ({
      ok: true,
      json: async () => ({ machines: SAMPLE_MACHINES }),
    }),
    setInterval: (fn, ms) => {
      intervals.push({ fn, ms });
      return 42;
    },
    clearInterval: () => {
      cleared++;
    },
  });
  await handle.ready;

  assert.equal(intervals.length, 1);
  assert.equal(intervals[0].ms, REFRESH_INTERVAL_MS);
  assert.equal(REFRESH_INTERVAL_MS, 2000);

  const cards = el.querySelectorAll(".machine-card");
  assert.equal(cards.length, 4);
  assert.equal(el.querySelectorAll(".machines-empty").length, 0);

  const [ov, win, off, quar] = cards;
  assert.equal(ov.querySelector(".machine-os").textContent, "linux");
  assert.equal(ov.querySelector(".machine-status-text").textContent, "online");
  assert.equal(ov.querySelector(".machine-last-seen").textContent, "Last seen just now");

  assert.equal(win.querySelector(".machine-os").textContent, "windows");
  assert.equal(win.querySelector(".machine-status-text").textContent, "online");
  assert.equal(win.querySelector(".machine-last-seen").textContent, "Last seen 12 s ago");
  assert.match(win.querySelector(".machine-task-text").textContent, /watching gate/);
  const watch = win.querySelector(".machine-watch");
  assert.equal(watch.textContent, "watch");
  assert.equal(watch.href, watchHref("pane 7"));
  assert.equal(watch.href, "/canvas/?pane=pane%207");

  assert.ok(off.classList.contains("machine-offline"));
  assert.equal(off.querySelector(".machine-status-text").textContent, "offline");
  assert.equal(off.querySelector(".machine-last-seen").textContent, "Last seen 15 m ago");
  assert.match(off.querySelector(".machine-health").textContent, /5 missed heartbeats/);
  assert.equal(off.querySelector(".machine-watch"), null);

  assert.ok(quar.classList.contains("machine-offline"));
  assert.equal(quar.querySelector(".machine-status-text").textContent, "quarantined");
  assert.equal(quar.querySelector(".machine-last-seen").textContent, "Never seen");

  // No fleet totals / count pills rendered.
  assert.equal(el.querySelectorAll(".count-pill").length, 0);
  assert.doesNotMatch(el.textContent, /\b4 machines\b|\b2 online\b|\b2 offline\b/i);

  // Zero innerHTML writes.
  assert.equal(el.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);

  ac.abort();
  assert.equal(cleared, 1);
});

test("empty fleet shows a link to /mission/static/setup.html", () => {
  const doc = new FakeDocument();
  const el = doc.createElement("div");

  renderMachinesList(el, [], { doc, now: NOW });
  assert.equal(el.querySelectorAll(".machine-card").length, 0);
  const setupLink = el.querySelector(".machines-setup-link");
  assert.ok(setupLink);
  assert.equal(setupLink.href, SETUP_HREF);
  assert.equal(setupLink.href, "/mission/static/setup.html");

  // Overlord-only fleet also prompts setup.
  renderMachinesList(el, [SAMPLE_MACHINES[0]], { doc, now: NOW });
  assert.equal(el.querySelectorAll(".machine-card").length, 1);
  assert.equal(el.querySelector(".machines-setup-link").href, "/mission/static/setup.html");
});

test("formatLastSeen formats ages in plain words", () => {
  assert.equal(formatLastSeen({ heartbeat_age_ms: 1000 }, NOW), "Last seen just now");
  assert.equal(formatLastSeen({ heartbeat_age_ms: 12_000 }, NOW), "Last seen 12 s ago");
  assert.equal(formatLastSeen({ heartbeat_age_ms: 5 * 60_000 }, NOW), "Last seen 5 m ago");
  assert.equal(formatLastSeen({ heartbeat_age_ms: 2 * 3_600_000 }, NOW), "Last seen 2 h ago");
  assert.equal(formatLastSeen({}, NOW), "Never seen");
});

test("tabs-machines.mjs never uses innerHTML and machines.css uses ember tokens without red or blink", () => {
  const js = readFileSync(new URL("./tabs-machines.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);

  const css = readFileSync(new URL("./machines.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.doesNotMatch(css, /--block|--danger|--estop|@keyframes\s+blink|animation:/);
});
