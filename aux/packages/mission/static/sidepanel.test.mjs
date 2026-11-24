// T113 DOM-free & FakeDocument tests for chat, side panels, Live and Findings tabs.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument, fakeLocation } from "../src/kanban/fakedom.ts";
import {
  ALL_ACTION_NAMES,
  MSG_TYPES,
  actionRoute,
  canvasHref,
  filterMinionMessages,
  mountChat,
  parseStreamEvent,
  renderChatMessages,
  shouldRefreshForStreamEvent,
} from "./chat.mjs";
import {
  mountSidePanel,
  selectCurrentOverlordTasks,
  selectMinionTasks,
} from "./sidepanel.mjs";
import { LATER } from "./tabs-builtin.mjs";
import { renderFindings, selectFindings } from "./tabs-findings.mjs";
import { filterPanelPanes, renderLive } from "./tabs-live.mjs";
import { tabsFor } from "./tabs.mjs";

const BOARD = {
  mission_id: "M1",
  columns: {
    todo: [{ task_id: "t1", title: "Queued", minion: null, state: "ready" }],
    assigned: [{ task_id: "t2", title: "Assigned to m2", minion: "m2", state: "claimed", pane_id: "p2" }],
    in_progress: [
      { task_id: "t3", title: "Watch app A", minion: "m1", state: "running", pane_id: "p1" },
    ],
    needs_you: [
      { task_id: "t4", title: "Needs approval", minion: "m1", state: "blocked", block_reason: "approval", pane_id: "p1" },
    ],
    done: [{ task_id: "t5", title: "Already done", minion: "m1", state: "done", pane_id: "p1" }],
  },
  minions: [
    { minion: "m1", online: true, current_task: "t3" },
    { minion: "m2", online: true, current_task: "t2" },
  ],
};

const MESSAGES = [
  { msg_id: "c1", mission_id: "M1", from: "human:cheng", type: "text", refs: {}, text: "broadcast", actions: [], seq: 1, at: "2026-11-24T01:00:00Z" },
  { msg_id: "ev:e2", mission_id: "M1", from: "overlord", to: "minion:m1", type: "instruction", refs: { task_id: "t3" }, text: "open app", actions: [], seq: 2, at: "2026-11-24T01:01:00Z" },
  { msg_id: "ev:e3", mission_id: "M1", from: "minion:m1", type: "report", refs: { task_id: "t3" }, text: "opened", actions: [], seq: 3, at: "2026-11-24T01:02:00Z" },
  {
    msg_id: "ev:e4",
    mission_id: "M1",
    from: "minion:m1",
    type: "finding",
    refs: { task_id: "t3", finding_id: "f1" },
    evidence_refs: ["sha256:aaa111"],
    text: "first finding",
    actions: [],
    seq: 4,
    at: "2026-11-24T01:03:00Z",
  },
  {
    msg_id: "ev:e5",
    mission_id: "M1",
    from: "minion:m2",
    type: "alert",
    refs: { task_id: "t2", finding_id: "f2" },
    text: "m2 alert",
    actions: [
      { action: "redirect", label: "Redirect" },
      { action: "ask", label: "Ask for detail" },
      { action: "dismiss", label: "Dismiss" },
    ],
    seq: 5,
    at: "2026-11-24T01:04:00Z",
  },
  {
    msg_id: "ev:e6",
    mission_id: "M1",
    from: "minion:m1",
    type: "approval",
    refs: { task_id: "t4", request_id: "r1" },
    text: "approve submit",
    actions: [
      { action: "approve", label: "Approve" },
      { action: "deny", label: "Deny" },
    ],
    seq: 6,
    at: "2026-11-24T01:05:00Z",
  },
  {
    msg_id: "ev:e7",
    mission_id: "M1",
    from: "minion:m2",
    type: "finding",
    refs: { task_id: "t2", finding_id: "f3" },
    evidence_refs: ["sha256:bbb222"],
    text: "second finding",
    actions: [],
    seq: 7,
    at: "2026-11-24T01:06:00Z",
  },
  {
    msg_id: "ev:e8",
    mission_id: "M1",
    from: "overlord",
    type: "judgement",
    refs: {},
    text: "criteria met",
    actions: [],
    seq: 8,
    at: "2026-11-24T01:07:00Z",
  },
];

test("T113 static modules never use innerHTML or other HTML sinks, and css uses ember tokens", () => {
  for (const f of ["chat.mjs", "sidepanel.mjs", "tabs-live.mjs", "tabs-findings.mjs"]) {
    const src = readFileSync(new URL(`./${f}`, import.meta.url), "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/, f);
    assert.match(src, /\.textContent\b/, f);
  }
  for (const cssFile of ["chat.css", "sidepanel.css"]) {
    const css = readFileSync(new URL(`./${cssFile}`, import.meta.url), "utf8");
    assert.match(css, /var\(--/, cssFile);
    assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false, cssFile);
  }
});

test("every action type maps to the expected T110 or T112 route", () => {
  assert.deepEqual(ALL_ACTION_NAMES, ["approve", "deny", "redirect", "ask", "dismiss", "confirm", "override"]);
  assert.equal(actionRoute("M 1", "ev:e6", "approve"), "/mission/api/M%201/chat/ev%3Ae6/approve");
  assert.equal(actionRoute("M1", "ev:e6", "deny"), "/mission/api/M1/chat/ev%3Ae6/deny");
  assert.equal(actionRoute("M1", "ev:e5", "redirect"), "/mission/api/M1/chat/ev%3Ae5/redirect");
  assert.equal(actionRoute("M1", "ev:e5", "ask"), "/mission/api/M1/chat/ev%3Ae5/ask");
  assert.equal(actionRoute("M1", "ev:e5", "dismiss"), "/mission/api/M1/chat/ev%3Ae5/dismiss");
  assert.equal(actionRoute("M1", "ev:e8", "confirm"), "/mission/api/M1/confirm");
  assert.equal(actionRoute("M1", "ev:e8", "override"), "/mission/api/M1/override");
  assert.throws(() => actionRoute("M1", "m1", "bogus"), /unknown chat action/);
});

test("stream parser handles valid, malformed and mission-filtered SSE payloads", () => {
  assert.deepEqual(parseStreamEvent({ data: '{"mission_id":"M1","msg_id":"c1"}' }), { mission_id: "M1", msg_id: "c1" });
  assert.equal(parseStreamEvent({ data: "{bad json" }), null);
  assert.equal(parseStreamEvent({ data: "[]" }), null);
  assert.equal(parseStreamEvent({ data: "" }), null);
  assert.equal(shouldRefreshForStreamEvent("chat", { mission_id: "M1" }, "M1"), true);
  assert.equal(shouldRefreshForStreamEvent("chat", { mission_id: "M2" }, "M1"), false);
  assert.equal(shouldRefreshForStreamEvent("kanban", { mission_id: "M1" }, "M1"), true);
  assert.equal(shouldRefreshForStreamEvent("ping", { mission_id: "M1" }, "M1"), false);
});

test("tab list per panel matches spec order (overlord: Tasks, Live, Findings, Approvals; minion: My tasks, Live)", () => {
  assert.deepEqual(
    tabsFor("overlord_panel").map((t) => [t.id, t.label]),
    [
      ["tasks", "Tasks"],
      ["live", "Live"],
      ["findings", "Findings"],
      ["approvals", "Approvals"],
    ],
  );
  assert.deepEqual(
    tabsFor("minion_panel").map((t) => [t.id, t.label]),
    [
      ["my-tasks", "My tasks"],
      ["live", "Live"],
    ],
  );
});

test("minion filter shows only its tasks and messages", () => {
  assert.deepEqual(
    selectCurrentOverlordTasks(BOARD).map((t) => t.task_id),
    ["t1", "t2", "t3", "t4"],
  );
  assert.deepEqual(
    selectMinionTasks(BOARD, "m1").map((t) => t.task_id),
    ["t3", "t4", "t5"],
  );
  assert.deepEqual(
    selectMinionTasks(BOARD, "minion:m2").map((t) => t.task_id),
    ["t2"],
  );
  const m1Msgs = filterMinionMessages(MESSAGES, "m1", selectMinionTasks(BOARD, "m1"));
  assert.deepEqual(
    m1Msgs.map((m) => m.msg_id),
    ["ev:e2", "ev:e3", "ev:e4", "ev:e6"],
  );
  assert.ok(!m1Msgs.some((m) => m.msg_id === "c1"), "broadcast excluded");
  assert.ok(!m1Msgs.some((m) => m.msg_id === "ev:e5" || m.msg_id === "ev:e7"), "other minion messages excluded");
});

test("Findings shows only type finding, newest first", () => {
  const only = selectFindings(MESSAGES);
  assert.deepEqual(
    only.map((m) => m.msg_id),
    ["ev:e7", "ev:e4"],
  );
  assert.ok(only.every((m) => m.type === "finding"));

  const doc = new FakeDocument();
  const el = doc.createElement("div");
  const fetch = async (url) => {
    if (url.endsWith("/chat")) return { ok: true, json: async () => MESSAGES };
    if (url.endsWith("/kanban")) return { ok: true, json: async () => BOARD };
    return { ok: false, status: 404 };
  };
  renderFindings(el, { missionId: "M1", surface: "overlord_panel", fetch, EventSource: null });
  return new Promise((resolve) => setTimeout(resolve, 10)).then(() => {
    const cards = el.querySelectorAll(".finding-item");
    assert.deepEqual(cards.map((c) => c.dataset.msgId), ["ev:e7", "ev:e4"]);
    assert.match(cards[0].textContent, /second finding/);
    assert.match(cards[0].textContent, /sha256:bbb222/);
  });
});

test("Live on page renders /canvas/ iframe; Live in minion panel lists only that minion's pane and focuses on click", async () => {
  const doc = new FakeDocument();
  const pageEl = doc.createElement("div");
  renderLive(pageEl, { surface: "page" });
  const frame = pageEl.querySelector("iframe");
  assert.ok(frame);
  assert.equal(frame.getAttribute("src"), "/canvas/");

  const panes = [
    { node_id: "m1", node_name: "m1", pane_id: "p1", origin: "http://app-a.test", lease: { state: "agent" } },
    { node_id: "m2", node_name: "m2", pane_id: "p2", origin: "http://app-b.test", lease: { state: "agent" } },
  ];
  assert.deepEqual(
    filterPanelPanes({ board: BOARD, panes, surface: "overlord_panel" }).map((p) => p.pane_id),
    ["p1", "p2"],
  );
  assert.deepEqual(
    filterPanelPanes({ board: BOARD, panes, surface: "minion_panel", minionId: "m1" }).map((p) => p.pane_id),
    ["p1"],
  );

  const panelEl = doc.createElement("div");
  const focused = [];
  const fetch = async (url) => {
    if (url.endsWith("/kanban")) return { ok: true, json: async () => BOARD };
    if (url === "/api/panes") return { ok: true, json: async () => ({ panes }) };
    return { ok: false, status: 404 };
  };
  renderLive(panelEl, {
    missionId: "M1",
    minionId: "m1",
    surface: "minion_panel",
    fetch,
    EventSource: null,
    onFocusPane: (p) => focused.push(p.pane_id),
  });
  await new Promise((r) => setTimeout(r, 10));
  const items = panelEl.querySelectorAll(".live-pane-item");
  assert.deepEqual(items.map((i) => i.dataset.paneId), ["p1"]);
  items[0].click();
  assert.deepEqual(focused, ["p1"]);
});

test("chat renders all message types, opens /canvas/?pane= on minion/task click, and posts actions + judgement Confirm/Override", async () => {
  const doc = new FakeDocument();
  const el = doc.createElement("section");
  const navigated = [];
  const posts = [];
  const fetch = async (url, init = {}) => {
    if (init.method === "POST") {
      posts.push({ url, body: JSON.parse(init.body) });
      return { ok: true, json: async () => ({ ok: true }) };
    }
    if (url.endsWith("/chat")) return { ok: true, json: async () => MESSAGES };
    if (url.endsWith("/kanban")) return { ok: true, json: async () => BOARD };
    return { ok: false, status: 404 };
  };
  const chat = mountChat(el, {
    missionId: "M1",
    fetch,
    EventSource: null,
    navigate: (href) => navigated.push(href),
  });
  await chat.ready;

  const renderedTypes = el.querySelectorAll(".chat-msg").map((c) => c.dataset.type);
  for (const t of MSG_TYPES) assert.ok(renderedTypes.includes(t), `missing rendered type ${t}`);
  assert.equal(el.all().reduce((n, e) => n + e.innerHTMLWrites, 0), 0);

  // Clicking a minion link or task link opens /canvas/?pane=<pane_id>
  el.querySelector(".chat-minion-link").click();
  el.querySelector(".chat-task-link").click();
  assert.deepEqual(navigated, [canvasHref("p1"), canvasHref("p1")]);

  // Judgement message exposes Confirm and Override posting to T112 routes
  const judgement = el.querySelectorAll(".chat-msg").find((c) => c.dataset.type === "judgement");
  const confirmBtn = judgement.querySelectorAll(".chat-action-btn").find((b) => b.dataset.action === "confirm");
  const overrideBtn = judgement.querySelectorAll(".chat-action-btn").find((b) => b.dataset.action === "override");
  assert.ok(confirmBtn && overrideBtn);
  confirmBtn.click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posts[0].url, "/mission/api/M1/confirm");

  // Approval button posts to T110 route
  const approval = el.querySelectorAll(".chat-msg").find((c) => c.dataset.type === "approval");
  approval.querySelector(".chat-action-approve").click();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(posts[1].url, "/mission/api/M1/chat/ev%3Ae6/approve");
});

test("overlord and minion side panels mount tabs without placeholder tabs, Approvals is real", async () => {
  const doc = new FakeDocument();
  const fetch = async (url) => {
    if (url.includes("/kanban")) return { ok: true, json: async () => BOARD };
    if (url.includes("/chat")) return { ok: true, json: async () => MESSAGES };
    if (url.includes("/approvals")) return { ok: true, json: async () => ({ approvals: [] }) };
    return { ok: false, status: 404 };
  };

  const overlordEl = doc.createElement("aside");
  const oShell = mountSidePanel(overlordEl, { missionId: "M1", fetch, EventSource: null }, { location: fakeLocation() });
  assert.equal(oShell.current(), "tasks");
  assert.deepEqual(oShell.ids, ["tasks", "live", "findings", "approvals"]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    overlordEl.querySelectorAll(".sidepanel-task-item").map((i) => i.dataset.taskId),
    ["t1", "t2", "t3", "t4"],
  );
  oShell.open("approvals");
  // Approvals is real after T126: does not render Coming in a later sprint
  assert.ok(overlordEl.querySelector("#tab-approvals")?.querySelector(".ap-root"));
  assert.doesNotMatch(overlordEl.querySelector("#tab-approvals").textContent, new RegExp(LATER));

  const minionEl = doc.createElement("aside");
  const mShell = mountSidePanel(
    minionEl,
    { missionId: "M1", fetch, EventSource: null },
    { location: { hash: "", search: "?minion=m1" } },
  );
  assert.equal(mShell.current(), "my-tasks");
  assert.deepEqual(mShell.ids, ["my-tasks", "live"]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(
    minionEl.querySelectorAll(".sidepanel-task-item").map((i) => i.dataset.taskId),
    ["t3", "t4", "t5"],
  );
  assert.deepEqual(
    minionEl.querySelectorAll(".chat-msg").map((m) => m.dataset.msgId),
    ["ev:e2", "ev:e3", "ev:e4", "ev:e6"],
  );
  mShell.open("live");
  assert.doesNotMatch(minionEl.querySelector("#tab-live").textContent, new RegExp(LATER));
});

test("grep check that no registered tab in sidepanel.mjs renders LATER or references placeholder steps/notes", () => {
  const sidepanelSrc = readFileSync(new URL("./sidepanel.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(sidepanelSrc, /renderLater/);
  assert.doesNotMatch(sidepanelSrc, /\bLATER\b/);
  assert.doesNotMatch(sidepanelSrc, /"steps"/);
  assert.doesNotMatch(sidepanelSrc, /"notes"/);
  for (const surface of ["overlord_panel", "minion_panel"]) {
    for (const t of tabsFor(surface)) {
      const doc = new FakeDocument();
      const el = doc.createElement("div");
      t.render(el, { surface });
      assert.doesNotMatch(el.textContent, new RegExp(LATER));
    }
  }
});

// Keep unused renderChatMessages import checked for standalone rendering
test("renderChatMessages handles empty state without HTML sinks", () => {
  const doc = new FakeDocument();
  const feed = doc.createElement("div");
  renderChatMessages(feed, [], { doc });
  assert.equal(feed.textContent, "No chat messages yet.");
});
