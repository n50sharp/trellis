// v1.1.0 C10 (docs/78-v110-design.md 1 M1, 6.5, 6.9 'C10'): Memory page (overlord and minion)
// Read-only lists with sources, refs, 'tell Kheira' hints, search box, header counts, and no action buttons.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountMemory } from "./memory.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function stubMemoryFetch(overrides = {}) {
  const calls = [];
  const state = {
    stats: "stats" in overrides ? overrides.stats : { tasks_recorded: 312, failed_pct: 9, cache_hit_pct: 78 },
    items: overrides.items ?? [
      {
        ref: "item:3f2a",
        text: "Staging Redis uses key prefix zephyr:stg:",
        source: 'overlord · you said on 2026-12-08: "Use zephyr:stg: for staging"',
        agent: "overlord",
        state: "open",
      },
    ],
    notes: overrides.notes ?? [
      {
        ref: "note:overlord:user:0:abcd",
        text: "Prefer short answers with file paths.",
        source: "overlord · your profile, entry 1",
        agent: "overlord",
        file: "user",
        state: "open",
      },
    ],
    skills: overrides.skills ?? [
      {
        ref: "skill:deploy-check",
        text: "Verify staging health before deploy",
        source: "overlord · skill version 2, last run 2026-12-08",
        agent: "overlord",
        state: "active",
        name: "deploy-check",
      },
      {
        ref: "skill:old-sync",
        text: "Legacy sync script",
        source: "minion-1 · skill version 1",
        agent: "minion-1",
        state: "stale",
        unused_days: 14,
        name: "old-sync",
      },
      {
        ref: "skill:x",
        text: "Old helper skill",
        source: "overlord · archived skill version 1",
        agent: "overlord",
        state: "archived",
        name: "x",
      },
    ],
    changes: overrides.changes ?? [
      {
        ref: "change:7",
        text: "retired skill x (moved to the archive; files kept)",
        source: "background work · owner_change · applied on 2026-12-09",
        agent: "overlord",
        state: "applied",
      },
    ],
  };

  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ method, url });
    const parsed = new URL(url, "http://ui.local");
    const q = (parsed.searchParams.get("query") || "").trim().toLowerCase();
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
      return json(200, {
        items: filterRows(state.items),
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

test("C10: Memory panel renders header counts, notice line, four lists, sources, refs, hints and NO action buttons", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch, calls } = stubMemoryFetch();

  let opened = 0;
  const handle = mountMemory(doc, slot, {
    apiBase: "/mission/api",
    fetch,
    onOpen: () => { opened += 1; },
  });

  assert.equal(slot.hidden, false, "Memory tab is visible");
  const toggle = slot.querySelector(".memory-toggle");
  assert.ok(toggle, "Memory toggle button exists");
  assert.equal(toggle.textContent, "Memory");

  const panel = slot.querySelector(".memory-panel");
  assert.ok(panel, "Memory panel exists");
  assert.equal(panel.hidden, true, "panel starts closed");

  toggle.click();
  await flush();
  await flush();

  assert.equal(opened, 1, "onOpen fires when opening Memory");
  assert.equal(panel.hidden, false, "panel opens on click");
  assert.ok(calls.some((c) => c.url.includes("/mission/api/memory/items")), "fetches items");
  assert.ok(calls.some((c) => c.url.includes("/mission/api/memory/notes")), "fetches notes");
  assert.ok(calls.some((c) => c.url.includes("/mission/api/memory/skills")), "fetches skills");
  assert.ok(calls.some((c) => c.url.includes("/mission/api/memory/changes")), "fetches changes");

  const panelText = panel.textContent;
  assert.match(panelText, /312 tasks recorded, 9% failed/, "header shows tasks recorded and failed pct");
  assert.match(panelText, /prompt cache hits: 78% last 7 days/, "header shows prompt cache hits when known");
  assert.match(
    panelText,
    /Deleted memories stop being used\. The record of the chat they came from is kept\./,
    "notice line is shown",
  );

  // All 4 section headings
  assert.match(panelText, /What I remember/);
  assert.match(panelText, /Notes and your profile/);
  assert.match(panelText, /Skills/);
  assert.match(panelText, /Changes made in the background/);

  // Skill states: in use / not used for N days / put away + who made it
  assert.match(panelText, /in use/);
  assert.match(panelText, /not used for 14 days/);
  assert.match(panelText, /put away/);
  assert.match(panelText, /minion-1/);

  // Every row has source, ref, and 'tell Kheira' hint
  const rows = [
    ...panel.querySelector(".memory-items-list").querySelectorAll(".memory-row"),
    ...panel.querySelector(".memory-notes-list").querySelectorAll(".memory-row"),
    ...panel.querySelector(".memory-skills-list").querySelectorAll(".memory-row"),
    ...panel.querySelector(".memory-changes-list").querySelectorAll(".memory-row"),
  ];
  assert.equal(rows.length, 6, "all 6 stub rows rendered across the 4 lists");
  for (const row of rows) {
    const src = row.querySelector(".memory-row-source")?.textContent ?? "";
    const ref = row.querySelector(".memory-row-ref")?.textContent ?? "";
    const hintEl = row.querySelector(".memory-row-hint");
    const hint = hintEl?.textContent ?? "";
    assert.ok(src.length > 0, `row ${ref} has source line`);
    assert.ok(ref.length > 0, "row has ref");
    assert.match(hint, /To change it, tell Kheira:/, `row ${ref} has tell Kheira hint`);
    assert.equal(hintEl?.tagName?.toUpperCase(), "P", `row ${ref} hint is on its own line (<p>)`);
    assert.equal(row.children.includes(hintEl), true, `row ${ref} hint is a direct row child, not inline with ref`);
  }

  const noteHint = panel.querySelector(".memory-notes-list")?.querySelector(".memory-row-hint")?.textContent ?? "";
  assert.match(noteHint, /note:overlord:user:0:abcd/, "note row hint names that note's ref");
  assert.doesNotMatch(noteHint, /3f2a|skill x/, "note row hint does not leak sample ids from other rows");

  // Strictly read-only: ZERO buttons inside the panel
  assert.equal(collectButtons(panel).length, 0, "no action button exists inside .memory-panel");
  assert.equal(panel.querySelectorAll('[role="button"]').length, 0, "no role=button exists inside .memory-panel");
  for (const btn of collectButtons(slot)) {
    assert.equal(btn, toggle, "only the Memory toggle button exists in the slot");
  }

  handle.closePanel();
  assert.equal(panel.hidden, true, "closePanel closes the Memory panel");
  handle.destroy();
});

test("C10: header hides unknown stats and search box queries the API", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const { fetch, calls } = stubMemoryFetch({ stats: null });

  const handle = mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const header = slot.querySelector(".memory-stats");
  assert.equal(header.hidden, true, "header stats hidden when unknown");

  const search = slot.querySelector(".memory-search");
  assert.ok(search, "search box exists");
  search.value = "zephyr";
  search.dispatch("input");
  await flush();
  await flush();

  assert.ok(calls.some((c) => c.url.includes("query=zephyr")), "search sends ?query=zephyr to API");
  const itemRows = slot.querySelector(".memory-items-list").querySelectorAll(".memory-row");
  assert.equal(itemRows.length, 1);
  assert.match(itemRows[0].textContent, /Zephyr/i);
  assert.equal(slot.querySelector(".memory-notes-list").querySelectorAll(".memory-row").length, 0, "filtered out non-matching notes");

  handle.destroy();
});

test("C10: operate.html and operate.mjs wire Memory beside Learned skills; R198-E: the minion page has no Memory (the chat does it)", async () => {
  for (const file of ["./operate.html"]) {
    const html = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.ok(html.includes('id="memory-slot-main"'), `${file} has #memory-slot-main`);
    assert.ok(html.includes('href="./memory.css"'), `${file} links memory.css`);
    assert.ok(
      html.indexOf('id="learn-slot-main"') < html.indexOf('id="memory-slot-main"'),
      `${file} places Memory beside Watch/Learn`,
    );
  }
  const operateJs = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  assert.match(operateJs, /import \{ mountMemory \} from "\.\/memory\.mjs"/);
  const minionHtml = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.ok(!minionHtml.includes('id="memory-slot-main"'), "minion-operate.html has no #memory-slot-main");
  assert.ok(!minionHtml.includes('href="./memory.css"'), "minion-operate.html does not link memory.css");
  const minionJs = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(minionJs, /memory\.mjs/);

  // Minion mount check with stub API
  const doc = new FakeDocument();
  const byId = new Map();
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => origCreate(tag);
  doc.getElementById = (id) => byId.get(id) ?? null;
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    byId.set(id, el);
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

  const { fetch } = stubMemoryFetch();
  const mFetch = async (url, init) => {
    if (String(url).includes("/mission/api/memory")) return fetch(url, init);
    if (String(url).endsWith("/mission/api/flow")) return json(200, { join: { state: "joined", overlord: "overlord" } });
    if (String(url).endsWith("/mission/api/minion/mode")) return json(200, { mode: "operator" });
    if (String(url).endsWith("/mission/api/panes")) return json(200, { panes: [] });
    if (String(url).endsWith("/mission/api/tasks")) return json(200, { tasks: [] });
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
  assert.equal(mounted, 0, "R198-E: the minion page never mounts Memory");
  assert.equal(memorySlot.querySelector(".memory-toggle"), null, "no Memory toggle on the minion page");
  page.close();
});
