// v1.1.2 M10-M12: Memory page Lessons and Workflow skills lists (read-only, with provenance),
// search ?query=... forwarding, overlord + minion integration, strictly read-only enforcement, and JS source invariants.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountMemory } from "./memory.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

function stubMemoryFetch(overrides = {}) {
  const calls = [];
  const state = {
    stats: "stats" in overrides ? overrides.stats : { tasks_recorded: 12, failed_pct: 0, cache_hit_pct: 80 },
    items: overrides.items ?? [],
    notes: overrides.notes ?? [],
    skills: overrides.skills ?? [],
    changes: overrides.changes ?? [],
    lessons: overrides.lessons ?? [],
    workflows: overrides.workflows ?? [],
    health: overrides.health ?? [],
  };

  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    calls.push({ method, url });
    const parsed = new URL(url, "http://ui.local");
    const q = (parsed.searchParams.get("query") || "").trim().toLowerCase();
    const includeClosed = parsed.searchParams.get("include_closed") === "1";
    const filterRows = (rows) =>
      !q ? rows : rows.filter((r) => `${r.text} ${r.source} ${r.ref} ${r.name ?? ""} ${r.task ?? ""} ${r.from_node ?? ""}`.toLowerCase().includes(q));

    if (parsed.pathname.endsWith("/memory")) {
      return json(200, {
        lists: ["items", "notes", "skills", "changes", "lessons", "workflows"],
        line: "Deleted memories stop being used. The record of the chat they came from is kept.",
        ...(state.stats ? { stats: state.stats } : {}),
      });
    }
    if (parsed.pathname.endsWith("/memory/items")) {
      const visible = includeClosed ? state.items : state.items.filter((it) => it.state !== "closed");
      return json(200, {
        items: filterRows(visible),
        ...(state.stats ? { stats: state.stats } : {}),
      });
    }
    if (parsed.pathname.endsWith("/memory/notes")) {
      return json(200, { notes: filterRows(state.notes) });
    }
    if (parsed.pathname.endsWith("/memory/skills")) {
      return json(200, { skills: filterRows(state.skills) });
    }
    if (parsed.pathname.endsWith("/memory/changes")) {
      return json(200, { changes: filterRows(state.changes) });
    }
    if (parsed.pathname.endsWith("/memory/lessons")) {
      return json(200, { lessons: filterRows(state.lessons) });
    }
    if (parsed.pathname.endsWith("/memory/workflows")) {
      return json(200, { workflows: filterRows(state.workflows) });
    }
    if (parsed.pathname.endsWith("/skills/health")) {
      return json(200, { skills: state.health });
    }
    return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  return { fetch, calls, state };
}

function collectButtons(root) {
  const out = [];
  const walk = (el) => {
    if (!el) return;
    if (String(el.tagName || "").toUpperCase() === "BUTTON") out.push(el);
    for (const c of el.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

function assertStrictlyReadOnly(slot, panel, label) {
  assert.equal(collectButtons(panel).length, 0, `${label}: zero <button> inside .memory-panel`);
  assert.equal(panel.querySelectorAll('[role="button"]').length, 0, `${label}: zero [role="button"] inside .memory-panel`);
  for (const inp of panel.querySelectorAll("input")) {
    const t = String(inp.getAttribute("type") || "").toLowerCase();
    assert.notEqual(t, "button", `${label}: zero <input type="button"> inside .memory-panel`);
    assert.notEqual(t, "submit", `${label}: zero <input type="submit"> inside .memory-panel`);
  }
  const toggle = slot.querySelector(".memory-toggle");
  assert.ok(toggle, `${label}: .memory-toggle exists`);
  assert.deepEqual(collectButtons(slot), [toggle], `${label}: only .memory-toggle exists in #memory-slot-main`);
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
  const restoreMissionBtn = make("button", "restore-mission-btn");
  restoreMissionBtn.hidden = true;
  const refreshBtn = make("button", "refresh-missions-btn");
  const stageBar = make("div", "stage-bar", "stage-slot");
  const modeSlot = make("div", "mode-slot", "mode-slot");
  modeSlot.hidden = true;
  const drawerToggleBtn = make("button", "drawer-toggle-btn");
  const ownerLogin = make("span", "owner-login");
  const menuWrap = make("div", "menu-wrap", "menu-wrap");
  const menuToggleBtn = make("button", "menu-toggle-btn");
  const operateMenu = make("div", "operate-menu", "operate-menu card");
  operateMenu.hidden = true;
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
  const startState = make("span", "start-state", "start-state");
  const startReason = make("span", "start-reason", "start-reason");
  const continueBtn = make("button", "continue-mission-btn", "btn btn-primary");
  continueBtn.hidden = true;
  const stopMissionBtn = make("button", "stop-mission-btn", "btn");
  stopMissionBtn.hidden = true;
  startBar.append(startBtn, startState, startReason, continueBtn, stopMissionBtn);

  const feedback = make("p", "operate-feedback", "feedback-line");
  feedback.hidden = true;

  const main = make("main", "operate-root", "operate-shell");
  const left = make("div", "", "operate-left");
  const minimizedStrip = make("div", "operate-minimized-strip", "minimized-strip");
  minimizedStrip.hidden = true;
  const canvasMain = make("section", "canvas-main", "card panel canvas-panel");
  const learnSlotMain = make("span", "learn-slot-main", "learn-slot");
  const memorySlotMain = make("span", "memory-slot-main", "memory-slot");
  const panePickerMain = make("select", "pane-picker-main");
  const appSlotMain = make("span", "open-app-slot-main", "open-app-slot");
  const cardSizeSlotMain = make("span", "card-size-slot-main", "card-size-actions");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.hidden = true;
  const emptyMain = make("div", "canvas-empty-main");
  const shotMain = make("img", "canvas-shot-main");
  shotMain.hidden = true;
  const shotNoteMain = make("div", "canvas-shot-note-main");
  shotNoteMain.hidden = true;
  canvasMain.append(learnSlotMain, memorySlotMain, panePickerMain, appSlotMain, cardSizeSlotMain, frameMain, shotMain, shotNoteMain, emptyMain);

  const bottom = make("div", "", "operate-bottom");
  const terminalPanel = make("section", "terminal-panel", "card panel terminal-panel");
  terminalPanel.append(make("div", "terminal-slot"));
  bottom.append(terminalPanel);
  left.append(minimizedStrip, canvasMain, bottom);

  const assistPanel = make("aside", "assist-panel", "assist-panel");
  assistPanel.append(make("div", "assist-slot"));
  main.append(left, assistPanel);

  const opsDrawer = make("aside", "ops-drawer", "ops-drawer");
  opsDrawer.hidden = true;
  opsDrawer.append(make("button", "drawer-close-btn"), make("section", "kanban"), make("div", "ops-tabs"));

  doc.body.append(flowSlot, header, startBar, feedback, main, opsDrawer);
  return { doc, memorySlotMain };
}

test("v1.1.2 M10-M12: mountMemory fetches lessons and workflows (and forwards ?query= on search)", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch, calls } = stubMemoryFetch({
    lessons: [
      {
        ref: "item:l1",
        text: "Lesson: Always lowercase CSV headers before upload.",
        task: "Upload CSV to portal",
        result: "failed",
        source: 'overlord · task "Upload CSV to portal" (failed)',
        used: 3,
        helped: 3,
        hurt: 0,
      },
      {
        ref: "item:l2",
        text: "Lesson: Retry rate-limited requests after 2 seconds.",
        task: "Sync invoices",
        result: "ok",
        source: "fleet · shared lesson",
        from_node: "ryzen",
        used: 2,
        helped: 1,
        hurt: 0,
      },
    ],
    workflows: [
      {
        ref: "skill:csv-upload",
        name: "csv-upload",
        text: "Upload CSV and verify status",
        source: "2 matching runs (Upload CSV to portal)",
        workflow_status: "candidate",
        used_ok: 1,
        keep_target: 2,
      },
    ],
  });

  const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  assert.ok(calls.some((c) => c.url.endsWith("/mission/api/memory/lessons")), "fetches /memory/lessons on open");
  assert.ok(calls.some((c) => c.url.endsWith("/mission/api/memory/workflows")), "fetches /memory/workflows on open");
  assert.ok(calls.every((c) => c.method === "GET"), "every fetch call is GET");

  const search = slot.querySelector(".memory-search");
  assert.ok(search, "search input exists");
  search.value = "csv";
  search.dispatch("input");
  await flush();
  await flush();

  assert.ok(calls.some((c) => c.url.includes("/memory/lessons?query=csv")), "forwards ?query= to /memory/lessons");
  assert.ok(calls.some((c) => c.url.includes("/memory/workflows?query=csv")), "forwards ?query= to /memory/workflows");
  assert.equal(slot.querySelector(".memory-lessons-list")?.querySelectorAll(".memory-row").length, 1, "filters lessons by query");
  assert.equal(slot.querySelector(".memory-workflows-list")?.querySelectorAll(".memory-row").length, 1, "filters workflows by query");
  assert.ok(calls.every((c) => c.method === "GET"), "search triggers only GET calls");

  handle.destroy();
});

test("v1.1.2 M10/M12: Lessons section renders sentence, provenance, helped/hurt counts (singular/plural), from_node badge, and hints", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch } = stubMemoryFetch({
    lessons: [
      {
        ref: "item:l-local",
        text: "Lesson: Check disk space before running migrations.",
        task: "Run DB migration",
        result: "failed",
        source: "overlord · 2026-12-10",
        used: 3,
        helped: 3,
        hurt: 0,
      },
      {
        ref: "item:l-shared",
        text: "Lesson: Back off for 2 seconds on HTTP 429.",
        task: "Fetch partner feed",
        result: "ok",
        source: "fleet · shared lesson",
        from_node: "ryzen",
        used: 2,
        helped: 1,
        hurt: 0,
      },
    ],
  });

  const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const panel = slot.querySelector(".memory-panel");
  const heads = panel.querySelectorAll(".memory-section-head").map((h) => h.textContent);
  assert.ok(heads.includes("Lessons"), "renders 'Lessons' section heading");

  const lessonsList = panel.querySelector(".memory-lessons-list");
  assert.ok(lessonsList, ".memory-lessons-list exists");
  const rows = lessonsList.querySelectorAll(".memory-row");
  assert.equal(rows.length, 2, "renders both lesson rows");

  // Local lesson
  const localRow = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "item:l-local");
  assert.ok(localRow, "local lesson row rendered");
  const localText = localRow.textContent;
  assert.match(localText, /Lesson: Check disk space before running migrations\./);
  assert.match(localText, /Run DB migration/);
  assert.match(localText, /failed/);
  assert.match(localText, /helped 3 times, hurt 0/);
  assert.doesNotMatch(localText, /\bfrom ryzen\b/);
  assert.equal(
    localRow.querySelectorAll(".memory-row-badge").some((b) => b.textContent.trim().startsWith("from ")),
    false,
    "no 'from <node>' badge when lesson is local",
  );
  assert.ok((localRow.querySelector(".memory-row-source")?.textContent ?? "").length > 0, "local lesson has .memory-row-source");
  assert.equal(localRow.querySelector(".memory-row-ref")?.textContent, "item:l-local");
  const localHint = localRow.querySelector(".memory-row-hint")?.textContent ?? "";
  assert.match(localHint, /To change it, tell Kheira:/);
  assert.match(localHint, /forget item/);

  // Shared lesson from ryzen (with singular "1 time")
  const sharedRow = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "item:l-shared");
  assert.ok(sharedRow, "shared lesson row rendered");
  const sharedText = sharedRow.textContent;
  assert.match(sharedText, /Lesson: Back off for 2 seconds on HTTP 429\./);
  assert.match(sharedText, /Fetch partner feed/);
  assert.match(sharedText, /\bok\b/);
  assert.match(sharedText, /helped 1 time, hurt 0/);
  assert.match(sharedText, /from ryzen/);
  assert.ok((sharedRow.querySelector(".memory-row-source")?.textContent ?? "").length > 0, "shared lesson has .memory-row-source");
  assert.equal(sharedRow.querySelector(".memory-row-ref")?.textContent, "item:l-shared");
  const sharedHint = sharedRow.querySelector(".memory-row-hint")?.textContent ?? "";
  assert.match(sharedHint, /To change it, tell Kheira:/);
  assert.match(sharedHint, /forget item/);
  assert.match(sharedHint, /keep this lesson on this machine/);

  handle.destroy();
});

test("v1.1.2 M11: Workflow skills section renders candidate, kept, and retired badges, source, ref, and hints", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch } = stubMemoryFetch({
    workflows: [
      {
        ref: "skill:csv-upload",
        name: "csv-upload",
        text: "Upload CSV and check response",
        source: "2 matching runs (Upload CSV to portal)",
        agent: "background",
        state: "active",
        workflow_status: "candidate",
        used_ok: 1,
        keep_target: 2,
      },
      {
        ref: "skill:nightly-backup",
        name: "nightly-backup",
        text: "Archive nightly backups",
        source: "2 matching runs (Run nightly backup)",
        agent: "background",
        state: "active",
        workflow_status: "kept",
      },
      {
        ref: "skill:flaky-sync",
        name: "flaky-sync",
        text: "Sync flaky external endpoint",
        source: "2 matching runs (Sync external endpoint)",
        agent: "background",
        state: "archived",
        workflow_status: "retired",
        failed_runs: 2,
        retired_reason: "failed twice",
      },
    ],
  });

  const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const panel = slot.querySelector(".memory-panel");
  const heads = panel.querySelectorAll(".memory-section-head").map((h) => h.textContent);
  assert.ok(heads.includes("Workflow skills"), "renders 'Workflow skills' section heading");

  const wfList = panel.querySelector(".memory-workflows-list");
  assert.ok(wfList, ".memory-workflows-list exists");
  const rows = wfList.querySelectorAll(".memory-row");
  assert.equal(rows.length, 3, "renders all 3 workflow rows");

  const candRow = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "skill:csv-upload");
  assert.ok(candRow, "candidate row rendered");
  assert.match(candRow.textContent, /csv-upload/);
  assert.match(candRow.textContent, /used 1 of 2 to keep/);
  assert.match(candRow.querySelector(".memory-row-source")?.textContent ?? "", /2 matching runs/);
  assert.match(candRow.querySelector(".memory-row-hint")?.textContent ?? "", /To change it, tell Kheira:/);

  const keptRow = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "skill:nightly-backup");
  assert.ok(keptRow, "kept row rendered");
  assert.match(keptRow.textContent, /nightly-backup/);
  assert.match(keptRow.textContent, /\bkept\b/);
  assert.match(keptRow.querySelector(".memory-row-source")?.textContent ?? "", /2 matching runs/);
  assert.match(keptRow.querySelector(".memory-row-hint")?.textContent ?? "", /To change it, tell Kheira:/);

  const retiredRow = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "skill:flaky-sync");
  assert.ok(retiredRow, "retired row rendered");
  assert.match(retiredRow.textContent, /flaky-sync/);
  assert.match(retiredRow.textContent, /retired: failed twice/);
  assert.match(retiredRow.querySelector(".memory-row-source")?.textContent ?? "", /2 matching runs/);
  assert.match(retiredRow.querySelector(".memory-row-hint")?.textContent ?? "", /To change it, tell Kheira:/);

  handle.destroy();
});

test("v1.1.2 M10-M12: overlord + minion integration stays strictly read-only and memory.mjs satisfies source invariants", async () => {
  const sharedData = {
    lessons: [
      {
        ref: "item:l-1",
        text: "Lesson: Validate JSON schema before submitting.",
        task: "Submit billing batch",
        result: "failed",
        source: 'overlord · task "Submit billing batch" (failed)',
        used: 3,
        helped: 3,
        hurt: 0,
      },
      {
        ref: "item:l-2",
        text: "Lesson: Refresh token before retry.",
        task: "Refresh oauth session",
        result: "ok",
        source: "fleet · shared lesson",
        from_node: "ryzen",
        used: 1,
        helped: 1,
        hurt: 0,
      },
    ],
    workflows: [
      {
        ref: "skill:batch-submit",
        name: "batch-submit",
        text: "Validate and submit batch",
        source: "2 matching runs (Submit billing batch)",
        workflow_status: "candidate",
        used_ok: 1,
        keep_target: 2,
      },
      {
        ref: "skill:daily-audit",
        name: "daily-audit",
        text: "Run daily audit",
        source: "2 matching runs (Daily audit)",
        workflow_status: "kept",
      },
      {
        ref: "skill:bad-hook",
        name: "bad-hook",
        text: "Call deprecated hook",
        source: "2 matching runs (Call hook)",
        workflow_status: "retired",
        failed_runs: 2,
        retired_reason: "failed twice",
      },
    ],
  };

  // 1) Overlord via mountOperate
  {
    const { doc, memorySlotMain } = makeOperateDom();
    const storage = makeMemoryStorage();
    const { fetch: memFetch, calls } = stubMemoryFetch(sharedData);
    const opFetch = async (url, init = {}) => {
      const parsed = new URL(String(url), "http://ui.local");
      if (parsed.pathname.includes("/mission/api/memory") || parsed.pathname.endsWith("/skills/health")) {
        return memFetch(url, init);
      }
      if (parsed.pathname === "/mission/api/missions") {
        return json(200, { login: "owner@example.test", missions: [{ mission_id: "m-1", objective: "Changi", state: "done" }] });
      }
      if (parsed.pathname === "/api/panes") return json(200, { panes: [] });
      if (parsed.pathname === "/mission/api/m-1/kanban") return json(200, { mission_id: "m-1", columns: {}, minions: [] });
      if (parsed.pathname === "/ops/stop") return json(200, { stopped: false });
      if (parsed.pathname === "/mission/api/approvals") return json(200, { approvals: [] });
      if (parsed.pathname === "/mission/api/selected") return json(200, { mission: { id: "m-1", name: "m-1" } });
      return json(200, {});
    };

    const op = mountOperate(doc, {
      fetch: opFetch,
      EventSource: null,
      sessionStorage: storage,
      localStorage: storage,
      location: { search: "", hash: "" },
      statePollMs: 0,
    });
    await op.ready;
    await settle();

    memorySlotMain.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const panel = memorySlotMain.querySelector(".memory-panel");
    assert.ok(panel, "overlord Memory panel mounted");
    assert.equal(panel.hidden, false, "overlord Memory panel opens");
    const txt = panel.textContent;
    assert.match(txt, /Lessons/);
    assert.match(txt, /Workflow skills/);
    assert.match(txt, /helped 3 times, hurt 0/);
    assert.match(txt, /from ryzen/);
    assert.match(txt, /used 1 of 2 to keep/);
    assert.match(txt, /retired: failed twice/);
    assertStrictlyReadOnly(memorySlotMain, panel, "overlord");
    assert.ok(calls.every((c) => c.method === "GET"), "overlord memory panel issues only GET fetches");

    op.close();
  }

  // 2) Minion via mountMinionOperate: R198-E took Memory off the minion page (the chat does it), so nothing mounts there
  {
    const doc = new FakeDocument();
    const add = (tag, id) => {
      const el = doc.createElement(tag);
      el.id = id;
      doc.body.append(el);
      return el;
    };
    const memorySlot = add("span", "memory-slot-main");
    add("span", "learn-slot-main");
    add("select", "pane-picker");
    add("iframe", "canvas-frame");
    add("div", "canvas-empty");
    add("ul", "tasks-list");
    add("span", "mode-pill");

    const { fetch: memFetch, calls } = stubMemoryFetch(sharedData);
    const mFetch = async (url, init) => {
      const parsed = new URL(String(url), "http://ui.local");
      if (parsed.pathname.includes("/mission/api/memory") || parsed.pathname.endsWith("/skills/health")) {
        return memFetch(url, init);
      }
      if (parsed.pathname.endsWith("/mission/api/flow")) return json(200, { join: { state: "joined", overlord: "overlord" } });
      if (parsed.pathname.endsWith("/mission/api/minion/mode")) return json(200, { mode: "operator" });
      if (parsed.pathname.endsWith("/mission/api/panes")) return json(200, { panes: [] });
      if (parsed.pathname.endsWith("/mission/api/tasks")) return json(200, { tasks: [] });
      return json(200, {});
    };

    let mounted = 0;
    const page = mountMinionOperate({
      doc,
      fetch: mFetch,
      pollMs: 0,
      mountMemory: (d, s, o) => (mounted++, mountMemory(d, s, o)),
    });
    await flush();

    assert.equal(mounted, 0, "R198-E: minion page never mounts Memory");
    assert.equal(memorySlot.querySelector(".memory-toggle"), null, "no Memory toggle on the minion page");
    assert.equal(memorySlot.querySelector(".memory-panel"), null, "no Memory panel on the minion page");
    assert.equal(
      calls.some((c) => c.url.includes("/memory/lessons") || c.url.includes("/memory/workflows")),
      false,
      "minion page does not fetch memory lists",
    );

    page.close();
  }

  // 3) JS source invariants
  const mjs = readFileSync(new URL("./memory.mjs", import.meta.url), "utf8");
  for (const forbidden of ["innerHTML", "outerHTML", "insertAdjacentHTML", "localStorage", "ryzen"]) {
    assert.equal(mjs.includes(forbidden), false, `memory.mjs must not contain ${forbidden}`);
  }
});
