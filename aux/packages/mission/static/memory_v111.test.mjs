// v1.1.1 D5: Memory page conflict pairs (D2), fact history (D1), sleep-pass change quotes + undo (D3),
// overlord + minion integration, strictly read-only enforcement, and CSS/source invariants.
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
    health: overrides.health ?? [],
  };

  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    calls.push({ method, url });
    const parsed = new URL(url, "http://ui.local");
    const q = (parsed.searchParams.get("query") || "").trim().toLowerCase();
    const includeClosed = parsed.searchParams.get("include_closed") === "1";
    const filterRows = (rows) =>
      !q ? rows : rows.filter((r) => `${r.text} ${r.source} ${r.ref} ${r.name ?? ""}`.toLowerCase().includes(q));

    if (parsed.pathname.endsWith("/memory")) {
      return json(200, {
        lists: ["items", "notes", "skills", "changes"],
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

test("D5 (D2): symmetric conflict pairs deduplicate into one side-by-side pair; one-sided conflicts still pair; empty conflicts hide section", async () => {
  // 1) Symmetric pair
  {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const { fetch } = stubMemoryFetch({
      items: [
        {
          ref: "item:3f2a",
          text: "The owner is vegetarian.",
          source: 'overlord · you said on 2026-12-08: "I am vegetarian"',
          agent: "overlord",
          state: "open",
          since: "2026-12-08T10:00:00.000Z",
          scope: "node",
          conflict_with: ["item:8b1c"],
        },
        {
          ref: "item:8b1c",
          text: "The owner eats steak every week.",
          source: 'overlord · you said on 2026-12-09: "I eat steak every week"',
          agent: "overlord",
          state: "open",
          since: "2026-12-09T10:00:00.000Z",
          scope: "node",
          conflict_with: ["item:3f2a"],
        },
      ],
    });

    const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
    slot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const panel = slot.querySelector(".memory-panel");
    const list = panel.querySelector(".memory-conflicts-list");
    assert.ok(list, ".memory-conflicts-list exists");
    assert.equal(Boolean(list.hidden || list.parentNode?.hidden), false, "conflicts section is visible when conflicts exist");

    const pairs = list.querySelectorAll(".memory-conflict-pair");
    assert.equal(pairs.length, 1, "symmetric conflict_with deduplicates into ONE pair");
    const sidesWrap = pairs[0].querySelector(".memory-conflict-sides");
    assert.ok(sidesWrap, ".memory-conflict-sides exists inside pair");
    const sides = sidesWrap.querySelectorAll(".memory-conflict-side");
    assert.equal(sides.length, 2, "two .memory-conflict-side elements inside .memory-conflict-sides");

    const pairText = pairs[0].textContent;
    assert.match(pairText, /The owner is vegetarian\./);
    assert.match(pairText, /The owner eats steak every week\./);
    assert.match(pairText, /I am vegetarian/);
    assert.match(pairText, /I eat steak every week/);
    assert.match(pairText, /item:3f2a/);
    assert.match(pairText, /item:8b1c/);
    assert.match(pairText, /tell Kheira: keep 3f2a/);

    handle.destroy();
  }

  // 2) One-sided / filtered conflict where other item is absent from items
  {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const { fetch } = stubMemoryFetch({
      items: [
        {
          ref: "item:3f2a",
          text: "The owner is vegetarian.",
          source: 'overlord · you said on 2026-12-08: "I am vegetarian"',
          agent: "overlord",
          state: "open",
          since: "2026-12-08T10:00:00.000Z",
          scope: "node",
          conflict_with: ["item:9999"],
        },
      ],
    });

    const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
    slot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const list = slot.querySelector(".memory-panel").querySelector(".memory-conflicts-list");
    assert.ok(list, ".memory-conflicts-list exists for one-sided conflict");
    const pairs = list.querySelectorAll(".memory-conflict-pair");
    assert.equal(pairs.length, 1, "one-sided conflict still renders a pair");
    const sides = pairs[0].querySelector(".memory-conflict-sides")?.querySelectorAll(".memory-conflict-side") ?? [];
    assert.equal(sides.length, 2, "one-sided conflict still renders two sides");
    assert.match(pairs[0].textContent, /item:3f2a/);
    assert.match(pairs[0].textContent, /item:9999/);
    assert.match(pairs[0].textContent, /tell Kheira: keep 3f2a/);

    handle.destroy();
  }

  // 3) No conflicts -> section / list hidden
  {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const { fetch } = stubMemoryFetch({
      items: [
        {
          ref: "item:1001",
          text: "The owner drinks espresso.",
          source: 'overlord · you said on 2026-12-08: "Espresso"',
          agent: "overlord",
          state: "open",
          since: "2026-12-08T10:00:00.000Z",
          scope: "node",
        },
      ],
    });

    const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
    slot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const list = slot.querySelector(".memory-panel").querySelector(".memory-conflicts-list");
    assert.ok(list, ".memory-conflicts-list exists when empty");
    assert.equal(Boolean(list.hidden || list.parentNode?.hidden), true, "conflicts section/list is hidden when there are no conflicts");

    handle.destroy();
  }
});

test("D5 (D1): fact history shows 'since D Mon (before: ...)' for 1-hop and 3-step supersede chains", async () => {
  // 1) 2-item supersede chain: tz2 -> tz1
  {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const { fetch } = stubMemoryFetch({
      items: [
        {
          ref: "item:tz1",
          text: "The owner timezone is Europe/Paris (UTC+1).",
          source: 'overlord · you said on 2026-12-02: "I am in Paris"',
          agent: "overlord",
          state: "closed",
          since: "2026-12-02T10:00:00.000Z",
          scope: "node",
          close_reason: "superseded by item:tz2",
        },
        {
          ref: "item:tz2",
          text: "The owner timezone is Asia/Bangkok (UTC+7).",
          source: 'overlord · you said on 2026-12-09: "Moved to Bangkok"',
          agent: "overlord",
          state: "open",
          since: "2026-12-09T10:00:00.000Z",
          scope: "node",
          supersedes: "item:tz1",
        },
      ],
    });

    const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
    slot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const rows = slot.querySelector(".memory-items-list").querySelectorAll(".memory-row");
    const tz2Row = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "item:tz2");
    assert.ok(tz2Row, "item:tz2 row rendered");
    const rowText = tz2Row.textContent;
    assert.match(rowText, /since 9 Dec \(before:/, "shows since 9 Dec (before: ...)");
    assert.match(rowText, /The owner timezone is Europe\/Paris \(UTC\+1\)\./, "includes superseded fact text");
    assert.match(rowText, /2 Dec/, "includes superseded date");

    handle.destroy();
  }

  // 2) 3-step supersede chain: tz3 -> tz2 -> tz1
  {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const { fetch } = stubMemoryFetch({
      items: [
        {
          ref: "item:tz1",
          text: "The owner timezone is America/New_York (UTC-5).",
          source: 'overlord · you said on 2026-11-25: "In NYC"',
          agent: "overlord",
          state: "closed",
          since: "2026-11-25T10:00:00.000Z",
          scope: "node",
          close_reason: "superseded by item:tz2",
        },
        {
          ref: "item:tz2",
          text: "The owner timezone is Europe/Paris (UTC+1).",
          source: 'overlord · you said on 2026-12-02: "In Paris"',
          agent: "overlord",
          state: "closed",
          since: "2026-12-02T10:00:00.000Z",
          scope: "node",
          supersedes: "item:tz1",
          close_reason: "superseded by item:tz3",
        },
        {
          ref: "item:tz3",
          text: "The owner timezone is Asia/Bangkok (UTC+7).",
          source: 'overlord · you said on 2026-12-09: "Moved to Bangkok"',
          agent: "overlord",
          state: "open",
          since: "2026-12-09T10:00:00.000Z",
          scope: "node",
          supersedes: "item:tz2",
        },
      ],
    });

    const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
    slot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const rows = slot.querySelector(".memory-items-list").querySelectorAll(".memory-row");
    const tz3Row = rows.find((r) => r.querySelector(".memory-row-ref")?.textContent === "item:tz3");
    assert.ok(tz3Row, "item:tz3 row rendered");
    const rowText = tz3Row.textContent;
    assert.match(rowText, /since 9 Dec \(before:/, "shows since 9 Dec (before: ...)");
    assert.match(rowText, /The owner timezone is Europe\/Paris \(UTC\+1\)\./, "includes middle hop tz2");
    assert.match(rowText, /2 Dec/, "includes tz2 date");
    assert.match(rowText, /The owner timezone is America\/New_York \(UTC-5\)\./, "includes earliest hop tz1");
    assert.match(rowText, /25 Nov/, "includes tz1 date");

    handle.destroy();
  }
});

test("D5 (D3): sleep-pass changes render quoted source words and undo words", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch } = stubMemoryFetch({
    changes: [
      {
        ref: "change:sleep:r1:overlord",
        text: "item:1111",
        source: "background work · sleep · done on 2026-12-09",
        state: "done",
        since: "2026-12-09T03:00:00.000Z",
        agent: "overlord",
        from: [
          {
            event_id: "e1111111-1111-1111-1111-111111111111",
            words: "My daughter's name is Lina and she starts school in September.",
          },
        ],
      },
    ],
  });

  const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const row = slot.querySelector(".memory-changes-list")?.querySelector(".memory-row");
  assert.ok(row, "change row rendered");
  const quoteEl = row.querySelector(".memory-change-quote") ?? row.querySelector(".memory-change-quotes");
  assert.ok(quoteEl, "renders .memory-change-quote or .memory-change-quotes");
  assert.match(
    quoteEl.textContent,
    /My daughter's name is Lina and she starts school in September\./,
    "renders quoted source words from `from`",
  );
  const hint = row.querySelector(".memory-row-hint")?.textContent ?? "";
  assert.match(hint, /tell Kheira: undo background change sleep:r1:overlord/, "shows undo command in .memory-row-hint");

  handle.destroy();
});

test("D5: overlord + minion integration renders conflicts, fact history, sleep quotes, stays strictly read-only, and satisfies CSS/JS invariants", async () => {
  const sharedData = {
    items: [
      {
        ref: "item:3f2a",
        text: "The owner is vegetarian.",
        source: 'overlord · you said on 2026-12-08: "I am vegetarian"',
        agent: "overlord",
        state: "open",
        since: "2026-12-08T10:00:00.000Z",
        scope: "node",
        conflict_with: ["item:8b1c"],
      },
      {
        ref: "item:8b1c",
        text: "The owner eats steak every week.",
        source: 'overlord · you said on 2026-12-09: "I eat steak every week"',
        agent: "overlord",
        state: "open",
        since: "2026-12-09T10:00:00.000Z",
        scope: "node",
        conflict_with: ["item:3f2a"],
      },
      {
        ref: "item:tz1",
        text: "The owner timezone is Europe/Paris (UTC+1).",
        source: 'overlord · you said on 2026-12-02: "I am in Paris"',
        agent: "overlord",
        state: "closed",
        since: "2026-12-02T10:00:00.000Z",
        scope: "node",
        close_reason: "superseded by item:tz2",
      },
      {
        ref: "item:tz2",
        text: "The owner timezone is Asia/Bangkok (UTC+7).",
        source: 'overlord · you said on 2026-12-09: "Moved to Bangkok"',
        agent: "overlord",
        state: "open",
        since: "2026-12-09T10:00:00.000Z",
        scope: "node",
        supersedes: "item:tz1",
      },
    ],
    changes: [
      {
        ref: "change:sleep:r1:overlord",
        text: "item:1111",
        source: "background work · sleep · done on 2026-12-09",
        state: "done",
        since: "2026-12-09T03:00:00.000Z",
        agent: "overlord",
        from: [
          {
            event_id: "e1111111-1111-1111-1111-111111111111",
            words: "My daughter's name is Lina and she starts school in September.",
          },
        ],
      },
    ],
  };

  // 1) Overlord via mountOperate
  {
    const { doc, memorySlotMain } = makeOperateDom();
    const storage = makeMemoryStorage();
    const { fetch: memFetch } = stubMemoryFetch(sharedData);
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
    assert.match(txt, /tell Kheira: keep 3f2a/);
    assert.match(txt, /since 9 Dec \(before:/);
    assert.match(txt, /My daughter's name is Lina/);
    assert.match(txt, /undo background change sleep:r1:overlord/);
    assertStrictlyReadOnly(memorySlotMain, panel, "overlord");

    op.close();
  }

  // 2) Minion via mountMinionOperate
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

    const { fetch: memFetch } = stubMemoryFetch(sharedData);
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

    const page = mountMinionOperate({
      doc,
      fetch: mFetch,
      pollMs: 0,
      mountMemory: (d, s, o) => mountMemory(d, s, o),
    });
    await flush();

    memorySlot.querySelector(".memory-toggle").click();
    await flush();
    await flush();

    const panel = memorySlot.querySelector(".memory-panel");
    assert.ok(panel, "minion Memory panel mounted");
    assert.equal(panel.hidden, false, "minion Memory panel opens");
    const txt = panel.textContent;
    assert.match(txt, /tell Kheira: keep 3f2a/);
    assert.match(txt, /since 9 Dec \(before:/);
    assert.match(txt, /My daughter's name is Lina/);
    assert.match(txt, /undo background change sleep:r1:overlord/);
    assertStrictlyReadOnly(memorySlot, panel, "minion");

    page.close();
  }

  // 3) CSS invariants
  const css = readFileSync(new URL("./memory.css", import.meta.url), "utf8");
  const conflictSidesBlock = css.match(/\.memory-conflict-sides\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(conflictSidesBlock, /display\s*:\s*grid/, "memory.css defines display: grid on .memory-conflict-sides");
  assert.match(
    conflictSidesBlock,
    /grid-template-columns\s*:\s*[^;]*(?:1fr\s+1fr|repeat\(\s*2)/,
    "memory.css defines a 2-column grid on .memory-conflict-sides",
  );
  const searchBlock = css.match(/\.memory-panel\s+\.memory-search\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(searchBlock, /max-width\s*:\s*100%/, "memory.css defines max-width: 100% on .memory-panel .memory-search");
  assert.match(
    css,
    /\.canvas-panel:has\(\.memory-panel:not\(\[hidden\]\)\)/,
    "memory.css defines .canvas-panel:has(.memory-panel:not([hidden]))",
  );

  // 4) JS source invariants
  const mjs = readFileSync(new URL("./memory.mjs", import.meta.url), "utf8");
  for (const forbidden of ["innerHTML", "outerHTML", "insertAdjacentHTML", "localStorage", "ryzen"]) {
    assert.equal(mjs.includes(forbidden), false, `memory.mjs must not contain ${forbidden}`);
  }
});
