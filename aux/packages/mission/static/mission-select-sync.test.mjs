// v1.1.2 R198-C1 (docs/ux/v112/r198-spec.md section 3b, card C; owner 11 Dec: "By default selecting the mission will change the chat
// to the mission agent"). The header mission selector (#mission-picker, a button with a listbox) and Talk to (talk-to.mjs) stay on the
// same mission through ONE window event, kheira:mission-selected {missionId, source: 'picker'|'talk-to'|'chat-words'|'chip'}; a handler
// ignores an event it caused (no loop). One case per row of the 3b table, then the no-loop case, the needs-you chip and the keyboard.
// Real operate.mjs + real assist-panel.mjs (talk-to.mjs) on the fake DOM; only the node's HTTP answers are faked.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";
import { mountOperate, NEW_MISSION_HREF } from "./operate.mjs";

const OPEN = () => [
  { mission_id: "m-1", name: "Order printer paper", state: "running", mode: "advisor", created_at: "2026-12-11T10:00:00Z" },
  { mission_id: "m-2", name: "Find flights to Changi", state: "planned", created_at: "2026-12-11T09:00:00Z" },
  { mission_id: "m-3", name: "Weekly price check", state: "blocked", created_at: "2026-12-11T08:00:00Z" },
];
const CLOSED = [
  { mission_id: "m-9", name: "Old achieved one", state: "done", created_at: "2026-12-01T08:00:00Z" },
  { mission_id: "m-8", name: "Archived one", state: "failed", archived: true, created_at: "2026-12-01T07:00:00Z" },
];

function makeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)), removeItem: (k) => map.delete(k) };
}
const settle = (ms = 30) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, what = "condition", timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (!fn()) {
    if (Date.now() > deadline) throw new Error(`waitFor timed out: ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** The operation page's header (as operate.html draws it after R198-C1), its canvas and the chat slot. */
function makePage() {
  const doc = new FakeDocument();
  const bus = new EventTarget();
  doc.defaultView = bus; // talk-to.mjs speaks on the document's window; operate.mjs on opts.window: the same one, as in a browser
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    el.value = "";
    return el;
  };
  const header = make("header", "", "topbar card");
  const select = make("div", "mission-select", "mission-select");
  const picker = make("button", "mission-picker", "mission-select-btn");
  picker.setAttribute("aria-haspopup", "listbox");
  picker.setAttribute("aria-expanded", "false");
  picker.setAttribute("aria-controls", "mission-list");
  const label = make("span", "", "mission-select-label");
  label.textContent = "Mission";
  const name = make("span", "mission-select-name", "mission-select-name");
  const chevron = make("span", "", "mission-select-chevron");
  chevron.setAttribute("aria-hidden", "true");
  picker.append(label, name, chevron);
  const list = make("div", "mission-list", "mission-list card");
  list.setAttribute("role", "listbox");
  list.hidden = true;
  select.append(picker, list);
  const chip = make("button", "needs-you-chip", "needs-you-chip");
  chip.hidden = true;
  const chipList = make("div", "needs-you-list", "needs-you-list card");
  chipList.hidden = true;
  header.append(select, make("span", "mission-state", "status-pill"), make("div", "goal-check-slot", "goal-check"), chip, chipList, make("div", "stage-bar"), make("div", "stop-slot"));

  const main = make("main", "operate-root", "operate-shell");
  const canvas = make("section", "canvas-main", "card panel canvas-panel");
  canvas.append(make("select", "pane-picker-main"), make("iframe", "canvas-frame-main"), make("div", "canvas-empty-main"));
  const aside = make("aside", "assist-panel", "assist-panel");
  const slot = make("div", "assist-slot");
  aside.append(slot);
  main.append(canvas, aside);
  doc.body.append(header, main);
  return { doc, bus, picker, list, chip, chipList, slot };
}

/** The node: missions (mutable states), the Talk to list (with `waiting`), chats; everything else answers 404. */
function makeNode({ missions = OPEN(), waiting = [], deleted = new Set() } = {}) {
  const st = { missions, waiting, deleted, posts: [], selected: [], gets: [] };
  // a copy each time, as over HTTP: the page never holds the node's own objects
  const reply = (status, body) => ({ ok: status < 300, status, json: async () => JSON.parse(JSON.stringify(body)) });
  const notFound = () => reply(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const u = new URL(String(url), "http://x");
    st.gets.push(`${method} ${u.pathname}${u.search}`);
    if (method === "GET" && u.pathname === "/mission/api/missions") {
      const all = [...st.missions, ...(u.searchParams.get("include_archived") ? CLOSED : [])].filter((m) => !st.deleted.has(m.mission_id));
      return reply(200, { login: "cheng", missions: all.filter((m) => u.searchParams.get("include_archived") || !m.archived) });
    }
    const one = /^\/mission\/api\/missions\/([^/]+)$/.exec(u.pathname);
    if (method === "GET" && one) {
      if (st.deleted.has(one[1])) return notFound();
      const m = [...st.missions, ...CLOSED].find((x) => x.mission_id === one[1]);
      return m ? reply(200, { mission: { ...m } }) : notFound();
    }
    if (method === "POST" && u.pathname === "/mission/api/selected") {
      st.selected.push(JSON.parse(String(init.body)).mission_id);
      return reply(200, {});
    }
    if (method === "GET" && u.pathname === "/mission/api/assist/talk") {
      const talk = [
        { kind: "overlord", name: "Overlord" },
        ...st.missions
          .filter((m) => m.state !== "done" && !m.archived && !st.deleted.has(m.mission_id))
          .map((m) => ({ kind: "mission", name: m.name, mission_id: m.mission_id, state: m.state, ...(st.waiting.includes(m.mission_id) ? { waiting: true } : {}) })),
        { kind: "machine", name: "effibit01", to: "machine:n-win", online: true },
      ];
      return reply(200, { talk, targets: [], offline: [], overlord: { machine_name: "ryzen", agent_name: "Kheira" } });
    }
    if (method === "GET" && u.pathname === "/mission/api/assist") {
      const mid = u.searchParams.get("mission_id") || "";
      const messages = st.waiting.includes(mid)
        ? [{ msg_id: "agent:ap-1", role: "agent", text: "Step 4 of 6: May I type the toner?", at: "2026-12-11T10:00:00.000Z", approval: { request_id: "ap-1", state: "pending", kind: "step" } }]
        : [];
      return reply(200, { messages });
    }
    if (method === "POST" && u.pathname === "/mission/api/assist") {
      st.posts.push(JSON.parse(String(init.body)));
      return reply(200, { msg_id: `am_${st.posts.length}`, say: "ok", patch: null });
    }
    if (method === "GET" && u.pathname.endsWith("/chat/agents")) return reply(200, { agents: [] });
    return notFound();
  };
  return { st, fetch };
}

function mountPage(node, page, extra = {}) {
  const mounts = [];
  const navigated = [];
  const stub = () => ({ close() {}, setMission() {}, refresh() {} });
  const op = mountOperate(page.doc, {
    fetch: node.fetch,
    EventSource: null,
    sessionStorage: makeStorage(),
    location: { search: "", hash: "" },
    window: page.bus,
    navigate: (url) => navigated.push(url),
    statePollMs: 0,
    mountStageBar: stub,
    mountKanban: stub,
    mountTerminal: stub,
    mountStop: stub,
    mountFlowNav: () => {},
    mountAssist: (slot, o) => {
      mounts.push(o.missionId);
      return mountAssist(slot, { ...o, doc: page.doc, pollMs: 20, idlePollMs: 60_000 });
    },
    ...extra,
  });
  const events = [];
  page.bus.addEventListener("kheira:mission-selected", (ev) => events.push({ ...ev.detail }));
  return { op, mounts, navigated, events };
}

const talkSel = (page) => page.slot.querySelector(".at-select");
const talkValue = (page) => talkSel(page)?.value;
const pickTalk = (page, value) => {
  const sel = talkSel(page);
  sel.value = value;
  sel.dispatch("change");
};
const syncNote = (page) => page.slot.querySelector(".at-sync");
const rows = (page) => page.list.querySelectorAll("[role=option]");
const rowNamed = (page, text) => rows(page).find((r) => r.textContent.includes(text));
const openList = (page) => {
  if (page.list.hidden) page.picker.click();
};
const pickRow = (page, text) => {
  openList(page);
  const row = rowNamed(page, text);
  assert.ok(row, `a list row "${text}": ${JSON.stringify(rows(page).map((r) => r.textContent))}`);
  row.click();
};
const sameNote = async (page, name) => {
  await waitFor(() => syncNote(page)?.dataset.sync === "same" && syncNote(page).textContent.includes(name), `green note on ${name}: ${syncNote(page)?.textContent}`);
  assert.equal(syncNote(page).querySelector(".at-sync-back"), null, "no way back needed while both are on one mission");
};

// ---- the selector itself ----

test("R198-C1: the mission title is a button with the label Mission, the name and a chevron; its list holds the open missions with a status pill, then Show archived and + New mission", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op } = mountPage(node, page);
  try {
    await op.ready;
    assert.equal(page.picker.tagName, "BUTTON");
    assert.equal(page.picker.getAttribute("aria-haspopup"), "listbox");
    assert.equal(page.picker.getAttribute("aria-expanded"), "false");
    assert.equal(page.picker.querySelector(".mission-select-label").textContent, "Mission");
    assert.equal(page.doc.getElementById("mission-select-name").textContent, "Order printer paper");
    assert.ok(page.picker.querySelector(".mission-select-chevron"), "a chevron");
    assert.equal(page.picker.value, "m-1", "the page's mission is the button's value (the chat reads it)");
    assert.match(page.picker.getAttribute("title"), /Order printer paper/);

    page.picker.click();
    assert.equal(page.list.hidden, false);
    assert.equal(page.picker.getAttribute("aria-expanded"), "true");
    const texts = rows(page).map((r) => r.querySelector(".mission-row-name")?.textContent ?? r.textContent);
    assert.deepEqual(texts, ["Order printer paper", "Find flights to Changi", "Weekly price check", "Show done and archived missions", "+ New mission"]);
    const first = rows(page)[0];
    assert.equal(first.getAttribute("aria-selected"), "true", "the shown mission is the selected row");
    assert.equal(rows(page)[1].getAttribute("aria-selected"), "false");
    assert.equal(first.querySelector(".mission-row-pill").textContent, "running");
    assert.equal(rowNamed(page, "Weekly").querySelector(".mission-row-pill").textContent, "paused");
    assert.ok(first.querySelector(".mission-row-detail").textContent.length > 0, "one line of detail");
    for (const r of rows(page)) assert.doesNotMatch(r.textContent, /\bm-\d\b/, "no id on screen");
    // no page-level archived checkbox or Refresh any more
    assert.equal(page.doc.getElementById("show-archived-toggle"), null);
    assert.equal(page.doc.getElementById("refresh-missions-btn"), null);
  } finally {
    op.close();
  }
});

test("R198-C1: with no mission the button reads 'No mission' and the list holds only + New mission", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode({ missions: [] });
  const { op } = mountPage(node, page);
  try {
    await op.ready;
    assert.equal(page.doc.getElementById("mission-select-name").textContent, "No mission");
    page.picker.click();
    assert.deepEqual(rows(page).map((r) => r.textContent), ["+ New mission"]);
  } finally {
    op.close();
  }
});

// ---- the 3b table, one case per row ----

test("3b row 1: picking a mission in the header list switches the page and Talk to switches to that mission's chat", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    await sameNote(page, "Order printer paper");
    pickRow(page, "Find flights to Changi");
    assert.equal(page.list.hidden, true, "picking closes the list");
    await waitFor(() => op.state().selectedId === "m-2", "page on m-2");
    await waitFor(() => talkValue(page) === "mission:m-2", "Talk to on m-2");
    await sameNote(page, "Find flights to Changi");
    assert.equal(page.doc.getElementById("mission-select-name").textContent, "Find flights to Changi");
    assert.deepEqual(events, [{ missionId: "m-2", source: "picker" }]);
  } finally {
    op.close();
  }
});

test("3b row 2: picking the mission already shown changes no page and brings Talk to back to its chat", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    pickTalk(page, "overlord");
    await waitFor(() => talkValue(page) === "overlord", "Talk to on Overlord");
    const posts = node.st.selected.length;
    pickRow(page, "Order printer paper");
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to back on m-1");
    await sameNote(page, "Order printer paper");
    assert.equal(op.state().selectedId, "m-1");
    assert.equal(node.st.selected.length, posts, "the page did not switch (no new selection posted)");
    assert.deepEqual(events.at(-1), { missionId: "m-1", source: "picker" });
  } finally {
    op.close();
  }
});

test("3b row 3: picking a mission chat in Talk to switches the page to it; the chat is not opened twice", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, mounts, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    const mounted = mounts.length;
    pickTalk(page, "mission:m-3");
    await waitFor(() => op.state().selectedId === "m-3", "page follows Talk to");
    await waitFor(() => talkValue(page) === "mission:m-3", "Talk to on m-3");
    await sameNote(page, "Weekly price check");
    assert.equal(mounts.length, mounted, "the chat already on m-3 is kept (not mounted again)");
    assert.equal(page.doc.getElementById("mission-select-name").textContent, "Weekly price check");
    assert.deepEqual(events, [{ missionId: "m-3", source: "talk-to" }]);
  } finally {
    op.close();
  }
});

test("3b row 4: picking Overlord or a machine in Talk to leaves the page; the note turns amber with a way back to the mission's chat", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    pickTalk(page, "overlord");
    await waitFor(() => syncNote(page)?.dataset.sync === "diverged", "amber note");
    assert.equal(op.state().selectedId, "m-1", "the page stays");
    assert.match(syncNote(page).textContent, /Talking to Overlord · mission page: Order printer paper/);
    const back = syncNote(page).querySelector(".at-sync-back");
    assert.equal(back.textContent, "Back to Order printer paper's chat");

    pickTalk(page, "machine:n-win");
    await waitFor(() => /Talking to effibit01/.test(syncNote(page).textContent), "amber on the machine");
    assert.equal(op.state().selectedId, "m-1");
    assert.deepEqual(events, [], "Overlord and machines never move the page");

    syncNote(page).querySelector(".at-sync-back").click();
    await waitFor(() => talkValue(page) === "mission:m-1", "back on m-1's chat");
    await sameNote(page, "Order printer paper");
  } finally {
    op.close();
  }
});

test("3b row 5: '+ New mission' (the last list row) opens the setup page", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, navigated } = mountPage(node, page);
  try {
    await op.ready;
    pickRow(page, "+ New mission");
    assert.deepEqual(navigated, [NEW_MISSION_HREF]);
    assert.equal(op.state().selectedId, "m-1");
  } finally {
    op.close();
  }
});

test("3b row 6: the chat's words ('open the Changi mission', source chat-words) switch the page and Talk to", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    page.bus.dispatchEvent(new CustomEvent("kheira:mission-selected", { detail: { missionId: "m-2", source: "chat-words" } }));
    await waitFor(() => op.state().selectedId === "m-2", "page on m-2");
    await waitFor(() => talkValue(page) === "mission:m-2", "Talk to on m-2");
    await sameNote(page, "Find flights to Changi");
    assert.equal(events.length, 1, "the page does not answer the chat's event with one of its own");
  } finally {
    op.close();
  }
});

test("3b row 7: the shown mission achieved: the page moves to the next open mission and Talk to follows from its chat", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op } = mountPage(node, page, { statePollMs: 20 });
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    node.st.missions[0].state = "done";
    await waitFor(() => op.state().selectedId === "m-2", "page moved to the next open mission");
    await waitFor(() => talkValue(page) === "mission:m-2", "Talk to followed");
    await sameNote(page, "Find flights to Changi");
  } finally {
    op.close();
  }
});

test("3b row 7: the shown mission deleted while Talk to is on Overlord: the page moves on, Talk to stays on Overlord", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op } = mountPage(node, page, { statePollMs: 20 });
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    pickTalk(page, "overlord");
    await waitFor(() => talkValue(page) === "overlord", "Talk to on Overlord");
    node.st.deleted.add("m-1");
    await waitFor(() => op.state().selectedId === "m-2", "page moved to the next open mission");
    await settle(60);
    assert.equal(talkValue(page), "overlord", "Talk to was not on that mission's chat: it stays");
    await waitFor(() => /mission page: Find flights to Changi/.test(syncNote(page)?.textContent ?? ""), "the note names the new page mission");
  } finally {
    op.close();
  }
});

test("3b row 7: the last open mission achieved: the page shows the empty state", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode({ missions: [OPEN()[0]] });
  const { op } = mountPage(node, page, { statePollMs: 20 });
  try {
    await op.ready;
    node.st.missions[0].state = "done";
    await waitFor(() => op.state().selectedId === "", "no mission");
    assert.equal(page.doc.getElementById("mission-select-name").textContent, "No mission");
  } finally {
    op.close();
  }
});

test("3b: an archived row opens the page read-only and never moves Talk to", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, mounts } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    pickRow(page, "Show done and archived missions");
    await waitFor(() => !!rowNamed(page, "Archived one"), "archived rows expand in place");
    assert.equal(page.list.hidden, false, "the list stays open");
    assert.ok(node.st.gets.some((g) => g.includes("include_archived=1")));
    const mounted = mounts.length;
    pickRow(page, "Archived one");
    await waitFor(() => op.state().selectedId === "m-8", "page on the archived mission");
    await settle(40);
    assert.equal(mounts.length, mounted, "the chat is not moved to an archived mission");
    assert.equal(talkValue(page), "mission:m-1");
    assert.ok(!talkSel(page).querySelectorAll("option").some((o) => o.value === "mission:m-8"), "an archived mission never appears in Talk to");
  } finally {
    op.close();
  }
});

// ---- no event loop ----

test("R198-C1: no event loop: each pick sends exactly one kheira:mission-selected, and nobody answers their own", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => talkValue(page) === "mission:m-1", "Talk to on m-1");
    pickRow(page, "Find flights to Changi");
    await waitFor(() => talkValue(page) === "mission:m-2", "Talk to on m-2");
    await settle(60);
    assert.deepEqual(events, [{ missionId: "m-2", source: "picker" }]);
    const selected = node.st.selected.length;
    pickTalk(page, "mission:m-3");
    await waitFor(() => op.state().selectedId === "m-3", "page on m-3");
    await settle(60);
    assert.deepEqual(events, [{ missionId: "m-2", source: "picker" }, { missionId: "m-3", source: "talk-to" }]);
    assert.equal(node.st.selected.length, selected + 1, "one page switch for one pick");
    assert.equal(talkValue(page), "mission:m-3");
  } finally {
    op.close();
  }
});

// ---- the needs-you chip and the waiting marks (r198-needs-you.png) ----

test("R198-C1: Talk to marks a waiting mission with a dot and count; the needs-you chip opens that mission's chat (source chip)", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode({ waiting: ["m-2"] });
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => page.chip.hidden === false, "the chip shows");
    assert.equal(page.chip.textContent, "1 needs you");
    await waitFor(() => !!talkSel(page), "Talk to drawn");
    const opt = talkSel(page).querySelectorAll("option").find((o) => o.value === "mission:m-2");
    assert.equal(opt.textContent, "Find flights to Changi · waiting for you");
    pickTalk(page, "overlord");
    await waitFor(() => page.slot.querySelector(".at-waiting")?.hidden === false, "the closed select carries the badge");
    assert.equal(page.slot.querySelector(".at-waiting").textContent, "1 waiting");

    page.chip.click();
    await waitFor(() => op.state().selectedId === "m-2", "page on the waiting mission");
    await waitFor(() => talkValue(page) === "mission:m-2", "Talk to on the waiting mission's chat");
    assert.deepEqual(events.at(-1), { missionId: "m-2", source: "chip" });
    await waitFor(() => !!page.slot.querySelector(".assist-msg-approval"), "its Approve / Deny card is in the chat");
    await waitFor(() => page.slot.querySelector(".at-waiting")?.hidden !== false, "no badge while on that mission's chat");
  } finally {
    op.close();
  }
});

test("R198-C1: several missions waiting: the chip opens a short list; one tap on a row opens that chat", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode({ waiting: ["m-2", "m-3"] });
  const { op, events } = mountPage(node, page);
  try {
    await op.ready;
    await waitFor(() => page.chip.textContent === "2 need you", `chip text: ${page.chip.textContent}`);
    page.chip.click();
    assert.equal(page.chipList.hidden, false);
    const items = page.chipList.querySelectorAll("button");
    assert.deepEqual(items.map((b) => b.textContent), ["Find flights to Changi · waiting for you", "Weekly price check · waiting for you"]);
    items[1].click();
    assert.equal(page.chipList.hidden, true);
    await waitFor(() => op.state().selectedId === "m-3", "page on m-3");
    await waitFor(() => talkValue(page) === "mission:m-3", "Talk to on m-3");
    assert.deepEqual(events.at(-1), { missionId: "m-3", source: "chip" });
  } finally {
    op.close();
  }
});

// ---- keyboard (3b: Enter/Space/ArrowDown opens, arrows move, Enter picks, Esc closes and returns focus, type-ahead) ----

test("R198-C1: keyboard: ArrowDown opens on the shown mission, arrows move, a first letter jumps, Enter picks, Esc closes and returns focus", { timeout: 15_000 }, async () => {
  const page = makePage();
  const node = makeNode();
  const { op, events } = mountPage(node, page);
  let focused = null;
  page.picker.focus = () => (focused = page.picker);
  page.list.focus = () => (focused = page.list);
  try {
    await op.ready;
    const active = () => page.list.getAttribute("aria-activedescendant");
    const activeRow = () => rows(page).find((r) => r.id === active());
    page.picker.dispatch("keydown", { key: "ArrowDown" });
    assert.equal(page.list.hidden, false);
    assert.equal(focused, page.list, "focus moves into the list");
    assert.match(activeRow().textContent, /Order printer paper/, "starts on the shown mission");
    page.list.dispatch("keydown", { key: "ArrowDown" });
    assert.match(activeRow().textContent, /Find flights/);
    page.list.dispatch("keydown", { key: "ArrowUp" });
    assert.match(activeRow().textContent, /Order printer/);
    page.list.dispatch("keydown", { key: "Escape" });
    assert.equal(page.list.hidden, true);
    assert.equal(focused, page.picker, "Esc returns focus to the button");
    assert.equal(page.picker.getAttribute("aria-expanded"), "false");

    page.picker.dispatch("keydown", { key: "Enter" });
    assert.equal(page.list.hidden, false, "Enter opens");
    page.list.dispatch("keydown", { key: "w" });
    assert.match(activeRow().textContent, /Weekly price check/, "type-ahead on the first letter");
    page.list.dispatch("keydown", { key: "Enter" });
    assert.equal(page.list.hidden, true);
    await waitFor(() => op.state().selectedId === "m-3", "Enter picks");
    await waitFor(() => events.length > 0, "the pick is announced");
    assert.deepEqual(events.at(-1), { missionId: "m-3", source: "picker" });
    page.picker.dispatch("keydown", { key: " " });
    assert.equal(page.list.hidden, false, "Space opens");
  } finally {
    op.close();
  }
});
