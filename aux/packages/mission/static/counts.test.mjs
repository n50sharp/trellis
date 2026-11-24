// Calm cards count source tests (T132, E17-S05o; spec 010 design decision 7).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  API_BASE,
  POLL_INTERVAL_MS,
  computeCounts,
  createCountsController,
  ensureCalmStylesheet,
  formatSummary,
  writeBadges,
  writeCounts,
  writeTabBadge,
  writeTopBarSummary,
} from "./counts.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

test("computeCounts table: computes {needs_you, approvals_pending, machines_online, machines_total}", () => {
  const table = [
    {
      name: "all empty answers",
      input: {},
      want: { needs_you: 0, approvals_pending: 0, machines_online: 0, machines_total: 0 },
    },
    {
      name: "null / undefined answers",
      input: null,
      want: { needs_you: 0, approvals_pending: 0, machines_online: 0, machines_total: 0 },
    },
    {
      name: "kanban with needs_you cards array",
      input: {
        kanban: {
          columns: {
            todo: [{ task_id: "t1" }],
            in_progress: [{ task_id: "t2" }],
            needs_you: [{ task_id: "t3" }, { task_id: "t4" }],
            done: [{ task_id: "t5" }],
          },
        },
      },
      want: { needs_you: 2, approvals_pending: 0, machines_online: 0, machines_total: 0 },
    },
    {
      name: "approvals with pending, approved, expired",
      input: {
        approvals: {
          approvals: [
            { request_id: "a1", state: "pending" },
            { request_id: "a2", state: "approved" },
            { request_id: "a3", state: "pending" },
            { request_id: "a4", state: "expired" },
            { request_id: "a5", state: "denied" },
          ],
        },
      },
      want: { needs_you: 0, approvals_pending: 2, machines_online: 0, machines_total: 0 },
    },
    {
      name: "machines with online and offline nodes",
      input: {
        machines: {
          machines: [
            { node_id: "m1", host: "overlord", online: true },
            { node_id: "m2", host: "ryzen", online: false },
            { node_id: "m3", host: "minion-2", online: true },
          ],
        },
      },
      want: { needs_you: 0, approvals_pending: 0, machines_online: 2, machines_total: 3 },
    },
    {
      name: "full combined answers from HTTP shapes",
      input: {
        kanban: {
          columns: {
            needs_you: [{ task_id: "t1" }, { task_id: "t2" }, { task_id: "t3" }],
          },
        },
        approvals: {
          approvals: [
            { request_id: "a1", state: "pending" },
            { request_id: "a2", state: "pending" },
            { request_id: "a3", state: "pending" },
            { request_id: "a4", state: "pending" },
          ],
        },
        machines: {
          machines: [
            { node_id: "m1", online: true },
            { node_id: "m2", online: true },
            { node_id: "m3", online: false },
            { node_id: "m4", online: true },
          ],
        },
      },
      want: { needs_you: 3, approvals_pending: 4, machines_online: 3, machines_total: 4 },
    },
    {
      name: "array format answers [kanban, approvals, machines]",
      input: [
        { columns: { needs_you: [{ task_id: "t1" }] } },
        { approvals: [{ state: "pending" }] },
        { machines: [{ online: true }, { online: false }] },
      ],
      want: { needs_you: 1, approvals_pending: 1, machines_online: 1, machines_total: 2 },
    },
    {
      name: "numeric direct fields fallback",
      input: {
        kanban: { needs_you: 5 },
        approvals: { pending: 3 },
        machines: { online: 2, total: 4 },
      },
      want: { needs_you: 5, approvals_pending: 3, machines_online: 2, machines_total: 4 },
    },
  ];

  for (const { name, input, want } of table) {
    const got = computeCounts(input);
    assert.deepEqual(got, want, `table test failed for: ${name}`);
  }
});

test("zero hides the badge", () => {
  const doc = new FakeDocument();

  const btnMission = doc.createElement("button");
  btnMission.className = "tabs-btn";
  btnMission.setAttribute("class", "tabs-btn");
  btnMission.dataset.tab = "mission";
  btnMission.setAttribute("data-tab", "mission");
  btnMission.textContent = "Mission";

  const btnApprovals = doc.createElement("button");
  btnApprovals.className = "tabs-btn";
  btnApprovals.setAttribute("class", "tabs-btn");
  btnApprovals.dataset.tab = "approvals";
  btnApprovals.setAttribute("data-tab", "approvals");
  btnApprovals.textContent = "Approvals";

  const btnMachines = doc.createElement("button");
  btnMachines.className = "tabs-btn";
  btnMachines.setAttribute("class", "tabs-btn");
  btnMachines.dataset.tab = "machines";
  btnMachines.setAttribute("data-tab", "machines");
  btnMachines.textContent = "Machines";

  doc.body.append(btnMission, btnApprovals, btnMachines);

  // 1. Initial write with counts > 0: badges should be visible
  const nonZero = { needs_you: 4, approvals_pending: 2, machines_online: 3, machines_total: 5 };
  writeBadges(doc, nonZero);

  const badgeM1 = btnMission.querySelector(".tab-badge");
  assert.ok(badgeM1, "mission badge exists");
  assert.equal(badgeM1.textContent, "4");
  assert.equal(badgeM1.hidden, false, "non-zero badge is not hidden");
  assert.equal(badgeM1.getAttribute("hidden"), null);

  const badgeA1 = btnApprovals.querySelector(".tab-badge");
  assert.ok(badgeA1, "approvals badge exists");
  assert.equal(badgeA1.textContent, "2");
  assert.equal(badgeA1.hidden, false, "non-zero badge is not hidden");

  const badgeMac1 = btnMachines.querySelector(".tab-badge");
  assert.ok(badgeMac1, "machines badge exists");
  assert.equal(badgeMac1.textContent, "3");
  assert.equal(badgeMac1.hidden, false, "non-zero badge is not hidden");

  // 2. Write with 0 counts: badges MUST be hidden
  const zeroCounts = { needs_you: 0, approvals_pending: 0, machines_online: 0, machines_total: 5 };
  writeBadges(doc, zeroCounts);

  assert.equal(badgeM1.hidden, true, "zero mission badge is hidden");
  assert.notEqual(badgeM1.getAttribute("hidden"), null);
  assert.equal(badgeM1.textContent, "0");

  assert.equal(badgeA1.hidden, true, "zero approvals badge is hidden");
  assert.notEqual(badgeA1.getAttribute("hidden"), null);
  assert.equal(badgeA1.textContent, "0");

  assert.equal(badgeMac1.hidden, true, "zero machines badge is hidden");
  assert.notEqual(badgeMac1.getAttribute("hidden"), null);
  assert.equal(badgeMac1.textContent, "0");

  // 3. Write one count non-zero, others zero
  writeBadges(doc, { needs_you: 1, approvals_pending: 0, machines_online: 0, machines_total: 2 });
  assert.equal(badgeM1.hidden, false, "mission badge is visible when count=1");
  assert.equal(badgeM1.textContent, "1");
  assert.equal(badgeA1.hidden, true, "approvals badge stays hidden when count=0");
  assert.equal(badgeMac1.hidden, true, "machines badge stays hidden when count=0");
});

test("the same number shows on the tab and the top bar", () => {
  const doc = new FakeDocument();

  const topbar = doc.createElement("header");
  topbar.className = "topbar card";
  topbar.setAttribute("class", "topbar card");

  const controls = doc.createElement("div");
  controls.className = "topbar-controls";
  controls.setAttribute("class", "topbar-controls");

  const stopSlot = doc.createElement("div");
  stopSlot.id = "stop-slot";
  stopSlot.setAttribute("id", "stop-slot");
  controls.append(stopSlot);
  topbar.append(controls);

  const btnMission = doc.createElement("button");
  btnMission.className = "tabs-btn";
  btnMission.setAttribute("class", "tabs-btn");
  btnMission.dataset.tab = "mission";
  btnMission.setAttribute("data-tab", "mission");
  btnMission.textContent = "Mission";

  const btnApprovals = doc.createElement("button");
  btnApprovals.className = "tabs-btn";
  btnApprovals.setAttribute("class", "tabs-btn");
  btnApprovals.dataset.tab = "approvals";
  btnApprovals.setAttribute("data-tab", "approvals");
  btnApprovals.textContent = "Approvals";

  const btnMachines = doc.createElement("button");
  btnMachines.className = "tabs-btn";
  btnMachines.setAttribute("class", "tabs-btn");
  btnMachines.dataset.tab = "machines";
  btnMachines.setAttribute("data-tab", "machines");
  btnMachines.textContent = "Machines";

  doc.body.append(topbar, btnMission, btnApprovals, btnMachines);

  const testCases = [
    { needs_you: 7, approvals_pending: 3, machines_online: 2, machines_total: 4 },
    { needs_you: 1, approvals_pending: 1, machines_online: 5, machines_total: 5 },
    { needs_you: 0, approvals_pending: 8, machines_online: 0, machines_total: 1 },
  ];

  for (const counts of testCases) {
    writeCounts(doc, counts);

    // Tab badges
    const mBadge = btnMission.querySelector(".tab-badge");
    const aBadge = btnApprovals.querySelector(".tab-badge");
    const macBadge = btnMachines.querySelector(".tab-badge");

    assert.equal(mBadge.textContent, String(counts.needs_you));
    assert.equal(aBadge.textContent, String(counts.approvals_pending));
    assert.equal(macBadge.textContent, String(counts.machines_online));

    // Top-bar summary line
    const summary = doc.getElementById("topbar-summary");
    assert.ok(summary, "topbar-summary element exists");

    // Check dataset matches
    assert.equal(summary.dataset.needsYou, String(counts.needs_you));
    assert.equal(summary.dataset.approvalsPending, String(counts.approvals_pending));
    assert.equal(summary.dataset.machinesOnline, String(counts.machines_online));

    // Check individual items
    const summaryMission = summary.querySelector('[data-count="mission"]');
    const summaryApprovals = summary.querySelector('[data-count="approvals"]');
    const summaryMachines = summary.querySelector('[data-count="machines"]');

    assert.ok(summaryMission);
    assert.ok(summaryApprovals);
    assert.ok(summaryMachines);

    const numMission = summaryMission.querySelector(".count-num").textContent;
    const numApprovals = summaryApprovals.querySelector(".count-num").textContent;
    const numMachines = summaryMachines.querySelector(".count-num").textContent;

    // Verify EXACT same number on tab badge and on top bar
    assert.equal(mBadge.textContent, numMission, "mission badge matches top bar number");
    assert.equal(aBadge.textContent, numApprovals, "approvals badge matches top bar number");
    assert.equal(macBadge.textContent, numMachines, "machines badge matches top bar number");

    // Also verify summary textContent contains each count
    assert.ok(summary.textContent.includes(String(counts.needs_you)));
    assert.ok(summary.textContent.includes(String(counts.approvals_pending)));
    assert.ok(summary.textContent.includes(String(counts.machines_online)));
  }
});

test("at most one badge per tab button is created or retained", () => {
  const doc = new FakeDocument();
  const btn = doc.createElement("button");
  btn.className = "tabs-btn";
  btn.dataset.tab = "mission";
  btn.setAttribute("data-tab", "mission");

  // Pre-insert two rogue badges
  const rogue1 = doc.createElement("span");
  rogue1.className = "tab-badge";
  const rogue2 = doc.createElement("span");
  rogue2.className = "tab-badge";
  btn.append(rogue1, rogue2);
  doc.body.append(btn);

  writeBadges(doc, { needs_you: 3, approvals_pending: 0, machines_online: 0, machines_total: 0 });

  const badges = btn.querySelectorAll(".tab-badge");
  assert.equal(badges.length, 1, "extra badges removed, only one badge retained");
  assert.equal(badges[0].textContent, "3");

  // Repeated write should not add more badges
  writeBadges(doc, { needs_you: 4, approvals_pending: 0, machines_online: 0, machines_total: 0 });
  assert.equal(btn.querySelectorAll(".tab-badge").length, 1);
  assert.equal(btn.querySelector(".tab-badge").textContent, "4");
});

test("ensureCalmStylesheet inserts link at start of document head", () => {
  const doc = new FakeDocument();
  doc.head = doc.createElement("head");
  const existingLink = doc.createElement("link");
  existingLink.setAttribute("href", "./theme/ember.css");
  doc.head.append(existingLink);

  const link = ensureCalmStylesheet(doc);
  assert.ok(link, "link element returned");
  assert.equal(link.getAttribute("data-calm-css"), "1");
  assert.equal(doc.head.children[0], link, "calm.css link inserted at start of head");

  // Calling again returns existing link without duplicates
  const second = ensureCalmStylesheet(doc);
  assert.equal(second, link);
  assert.equal(doc.head.children.filter((c) => c.getAttribute("data-calm-css") === "1").length, 1);
});

test("calm.css exists and satisfies calm cards design rules", () => {
  const cssPath = path.join(__dirname, "calm.css");
  assert.ok(fs.existsSync(cssPath), "calm.css must exist");
  const css = fs.readFileSync(cssPath, "utf-8");

  // 1. One accent colour
  assert.ok(css.includes("var(--accent"), "must use --accent");

  // 2. Red only for Stop and expired
  assert.ok(css.includes("--estop"), "must use estop for stop");
  assert.ok(css.includes("--block"), "must use block for expired");
  assert.ok(!css.includes("color: red"), "must not use plain red literals");

  // 3. No blinking
  assert.ok(css.includes("animation: none !important"), "must disallow blinking animations");

  // 4. At most one badge per tab
  assert.ok(css.includes(".tab-badge ~ .tab-badge"), "must enforce at most one badge per tab in CSS");

  // 5. Numbers right-aligned
  assert.ok(css.includes("text-align: right"), "must right-align numbers");
  assert.ok(css.includes("tabular-nums"), "must use tabular-nums");

  // 6. Zero badge hidden
  assert.ok(css.includes(".tab-badge[hidden]"), "must hide zero badge in CSS");
});

test("createCountsController polls and refreshes on SSE kanban event", async () => {
  let fetchedUrls = [];
  const fakeFetch = async (url) => {
    fetchedUrls.push(url);
    if (url.includes("/kanban")) {
      return { ok: true, json: async () => ({ columns: { needs_you: [{ task_id: "t1" }] } }) };
    }
    if (url.includes("/approvals")) {
      return { ok: true, json: async () => ({ approvals: [{ state: "pending" }, { state: "pending" }] }) };
    }
    if (url.includes("/machines")) {
      return { ok: true, json: async () => ({ machines: [{ online: true }, { online: false }, { online: true }] }) };
    }
    return { ok: true, json: async () => ({}) };
  };

  class FakeEventSource {
    constructor(url) {
      this.url = url;
      this.listeners = {};
    }
    addEventListener(name, fn) {
      this.listeners[name] = fn;
    }
    emit(name, data) {
      if (this.listeners[name]) this.listeners[name]({ data: JSON.stringify(data) });
    }
    close() {
      this.closed = true;
    }
  }

  let esInstance = null;
  const ES = class extends FakeEventSource {
    constructor(url) {
      super(url);
      esInstance = this;
    }
  };

  const doc = new FakeDocument();
  const btnMission = doc.createElement("button");
  btnMission.className = "tabs-btn";
  btnMission.dataset.tab = "mission";
  btnMission.setAttribute("data-tab", "mission");
  doc.body.append(btnMission);

  let updatedCounts = null;
  const ctrl = createCountsController({
    doc,
    fetch: fakeFetch,
    EventSource: ES,
    missionId: "M1",
    autoStart: true,
    intervalMs: 100,
    onCounts: (c) => {
      updatedCounts = c;
    },
  });

  // Await initial refresh
  await ctrl.refresh();

  assert.deepEqual(ctrl.getCounts(), {
    needs_you: 1,
    approvals_pending: 2,
    machines_online: 2,
    machines_total: 3,
  });
  assert.equal(btnMission.querySelector(".tab-badge").textContent, "1");

  // SSE kanban event triggers refresh
  fetchedUrls = [];
  esInstance.emit("kanban", { mission_id: "M1" });
  await new Promise((r) => setTimeout(r, 10));

  assert.ok(fetchedUrls.some((u) => u.includes("/kanban")));

  ctrl.close();
  assert.equal(esInstance.closed, true);
});
