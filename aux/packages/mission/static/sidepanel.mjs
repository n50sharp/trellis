// /canvas/ tabbed side panels for overlord and minion views (T113 steps 2-3, E36-S04 / E36-S09).
// Specification references:
// - specs/009-missions/spec.md design decision 6 (overlord panel: Tasks, Live, Findings, Approvals;
//   minion panel: My tasks, Steps, Live, Notes; current tasks + chat; no minion full page), scenarios 4 and 5
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.
// sidepanel.mjs only registers tabs on the T109 shell and mounts the shell into the /canvas/ slot.

import {
  bareMinionId,
  canvasHref,
  mountChat,
  parseStreamEvent,
  shouldRefreshForStreamEvent,
} from "./chat.mjs";
import { LATER } from "./tabs-builtin.mjs";
import "./tabs-findings.mjs";
import "./tabs-live.mjs";
import { mountTabs, registerTab as sharedRegisterTab } from "./tabs.mjs";

const API_BASE = "/mission/api";

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function defaultNavigate(href) {
  if (typeof window !== "undefined") window.location.assign(href);
}

export function minionFromSearch(search = "") {
  const raw = new URLSearchParams(search || "").get("minion") || "";
  return bareMinionId(raw.trim());
}

export function missionFromSearch(search = "") {
  return (new URLSearchParams(search || "").get("mission") || "").trim();
}

export function surfaceForContext(ctx = {}) {
  return bareMinionId(ctx?.minionId ?? "") ? "minion_panel" : "overlord_panel";
}

/** Current tasks of the open mission for the overlord panel: everything except Done. */
export function selectCurrentOverlordTasks(board) {
  const cols = board?.columns ?? {};
  const out = [];
  for (const [colName, list] of Object.entries(cols)) {
    if (colName === "done" || !Array.isArray(list)) continue;
    for (const c of list) {
      if (!c) continue;
      if (c.state === "done" || c.state === "accepted") continue;
      out.push(c);
    }
  }
  return out;
}

/** Tasks assigned to `minionId` across columns. */
export function selectMinionTasks(board, minionId) {
  const bare = bareMinionId(minionId);
  if (!bare) return [];
  const cols = board?.columns ?? {};
  const out = [];
  for (const list of Object.values(cols)) {
    if (!Array.isArray(list)) continue;
    for (const c of list) {
      if (!c) continue;
      if (bareMinionId(c.minion) === bare) out.push(c);
    }
  }
  return out;
}

function focusTaskPane(paneId, doc, ctx) {
  if (!paneId) return;
  if (typeof ctx.onFocusPane === "function") {
    ctx.onFocusPane({ pane_id: paneId });
    return;
  }
  const picker = doc?.getElementById?.("pane-picker") ?? null;
  if (picker && Array.isArray(picker.children ?? picker.options)) {
    const options = [...(picker.options ?? picker.children ?? [])];
    const match = options.find((o) => String(o.value).endsWith(`\0${paneId}`));
    if (match) {
      picker.value = match.value;
      if (typeof picker.dispatchEvent === "function" && typeof Event === "function") {
        picker.dispatchEvent(new Event("change"));
      } else if (typeof picker.dispatch === "function") {
        picker.dispatch("change");
      }
      return;
    }
  }
  (ctx.navigate ?? defaultNavigate)(canvasHref(paneId));
}

function renderTaskStatusList(listEl, tasks, ctx, emptyText) {
  const doc = listEl.ownerDocument;
  if (tasks.length === 0) {
    listEl.replaceChildren(node(doc, "li", "sidepanel-empty", emptyText));
    return;
  }
  const items = tasks.map((t) => {
    const li = node(doc, "li", "card sidepanel-task-item");
    li.dataset.taskId = t.task_id;
    li.dataset.state = t.state;

    const label = t.title || t.task_id;
    if (t.pane_id) {
      const btn = node(doc, "button", "chat-link sidepanel-task-link", label);
      btn.type = "button";
      btn.title = "Focus this task's app on the canvas";
      btn.addEventListener("click", () => focusTaskPane(t.pane_id, doc, ctx));
      li.append(btn);
    } else {
      li.append(node(doc, "span", "sidepanel-task-title", label));
    }

    const status = t.block_reason ? `${t.state}: ${t.block_reason}` : t.state;
    const pill = node(doc, "span", `sidepanel-task-status state-${t.state}`, status);
    li.append(pill);
    return li;
  });
  listEl.replaceChildren(...items);
}

function renderLater(el, ctx) {
  const route = ctx?.routes?.[el.dataset.tab];
  const p = el.ownerDocument.createElement("p");
  p.className = "tabs-later";
  if (route) {
    const a = el.ownerDocument.createElement("a");
    a.href = route;
    a.textContent = "Open the existing screen";
    p.append(a);
  } else {
    p.textContent = LATER;
  }
  el.replaceChildren(p);
}

function renderTaskAndChatTab(el, ctx, mode) {
  const doc = el.ownerDocument;
  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = ctx.EventSource ?? (typeof EventSource === "function" ? EventSource : null);
  const minionId = bareMinionId(ctx.minionId ?? "");

  const wrap = node(doc, "div", "sidepanel-view");
  const tasksSec = node(doc, "section", "sidepanel-tasks");
  const head = node(doc, "div", "panel-header sidepanel-tasks-head");
  head.append(node(doc, "h2", "sidepanel-heading", mode === "minion" ? "My tasks" : "Current tasks"));
  const countPill = node(doc, "span", "count-pill sidepanel-task-count", "0");
  head.append(countPill);

  const listEl = node(doc, "ul", "sidepanel-task-list");
  tasksSec.append(head, listEl);

  const chatHost = node(doc, "section", "card panel sidepanel-chat");
  wrap.append(tasksSec, chatHost);
  el.replaceChildren(wrap);

  let activeMissionId = ctx.missionId ?? "";
  let currentBoard = ctx.board ?? null;

  const chat = mountChat(chatHost, {
    missionId: activeMissionId,
    minionId: mode === "minion" ? minionId : "",
    apiBase: base,
    fetch: doFetch,
    EventSource: ES,
    navigate: ctx.navigate,
    onFocusPane: ctx.onFocusPane,
    board: currentBoard,
    confirmRoute: ctx.confirmRoute,
    overrideRoute: ctx.overrideRoute,
    blobHref: ctx.blobHref,
  });

  function drawTasks() {
    const tasks =
      mode === "minion"
        ? selectMinionTasks(currentBoard, minionId)
        : selectCurrentOverlordTasks(currentBoard);
    countPill.textContent = String(tasks.length);
    renderTaskStatusList(
      listEl,
      tasks,
      ctx,
      mode === "minion" ? "No tasks assigned." : "No current tasks.",
    );
    if (currentBoard) chat.setBoard(currentBoard);
  }

  async function resolveMission() {
    if (activeMissionId) return activeMissionId;
    if (!doFetch) return "";
    try {
      const r = await doFetch(`${base}/missions`, { headers: { Accept: "application/json" } });
      if (!r.ok) return "";
      const d = await r.json();
      const ms = Array.isArray(d?.missions) ? d.missions : [];
      const active = ms.find((m) => m.state === "running" || m.state === "blocked" || m.state === "judging") ?? ms[0];
      if (active?.mission_id) {
        activeMissionId = active.mission_id;
        void chat.setMission(activeMissionId, active.state ?? "");
      }
      return activeMissionId;
    } catch {
      return "";
    }
  }

  async function refreshTasks() {
    if (!doFetch) {
      drawTasks();
      return;
    }
    const mid = await resolveMission();
    const url =
      mode === "minion"
        ? `${base}/kanban?minion=${encodeURIComponent(minionId)}`
        : mid
          ? `${base}/${encodeURIComponent(mid)}/kanban`
          : null;
    if (!url) {
      drawTasks();
      return;
    }
    try {
      const r = await doFetch(url, { headers: { Accept: "application/json" } });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      currentBoard = await r.json();
      drawTasks();
    } catch (err) {
      listEl.replaceChildren(node(doc, "li", "sidepanel-error", `Tasks unavailable: ${err?.message ?? err}`));
    }
  }

  if (ES) {
    const es = new ES(`${base}/stream`);
    es.addEventListener("kanban", (ev) => {
      const data = parseStreamEvent(ev);
      if (!shouldRefreshForStreamEvent("kanban", data, mode === "minion" ? "" : activeMissionId)) return;
      if (mode === "minion") {
        void refreshTasks();
      } else {
        currentBoard = data;
        drawTasks();
      }
    });
  }

  drawTasks();
  void refreshTasks();
}

export function renderOverlordTasks(el, ctx = {}) {
  renderTaskAndChatTab(el, ctx, "overlord");
}

export function renderMinionTasks(el, ctx = {}) {
  renderTaskAndChatTab(el, ctx, "minion");
}

export const PANEL_TABS = [
  { id: "tasks", label: "Tasks", surfaces: ["overlord_panel"], order: 10, render: renderOverlordTasks },
  { id: "my-tasks", label: "My tasks", surfaces: ["minion_panel"], order: 10, render: renderMinionTasks },
  { id: "steps", label: "Steps", surfaces: ["minion_panel"], order: 15, render: renderLater },
  { id: "notes", label: "Notes", surfaces: ["minion_panel"], order: 25, render: renderLater },
];

/** Register the side-panel tabs on a registry (default: shared registry in tabs.mjs). */
export function registerPanelTabs(register = sharedRegisterTab) {
  for (const t of PANEL_TABS) register(t);
}

registerPanelTabs();

/** Mount the tabbed overlord or minion side panel inside `el`. */
export function mountSidePanel(el, ctx = {}, opts = {}) {
  const loc = opts.location ?? (typeof window !== "undefined" ? window.location : { search: "", hash: "" });
  const minionId = bareMinionId(ctx.minionId ?? minionFromSearch(loc?.search));
  const missionId = ctx.missionId ?? missionFromSearch(loc?.search);
  const surface = surfaceForContext({ minionId });
  el.classList?.add?.("sidepanel-shell");
  el.dataset.sidepanelMounted = "1";
  const mount = opts.mountTabs ?? mountTabs;
  return mount(el, surface, { ...ctx, missionId, minionId }, opts);
}

// In the /canvas/ slot: mount into #mission-sidepanel or .side-panel when present.
if (typeof document !== "undefined" && typeof window !== "undefined") {
  const slot = document.getElementById("mission-sidepanel") ?? document.querySelector?.(".side-panel");
  if (slot && !slot.dataset.sidepanelMounted) {
    slot.replaceChildren();
    mountSidePanel(slot);
  }
}
