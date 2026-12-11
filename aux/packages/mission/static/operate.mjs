// Trellis Operation page (spec 015 scenario 4, design decisions 8 & 9; tasks.md T206 / T206b).
// Layout matches docs/ui-mockups-2026-11-25/4-operation.html; Mission Plan & tabs live in #ops-drawer.
// Plain ES module, no build step. All DOM text uses textContent and sessionStorage only.
// R198-B1 (Kheira v1.1.2, docs/ux/v112/r198-spec.md sections 1-3 card B, 6): the page is stripped to what the chat cannot do;
// the mission list logic stays (open missions, then "Show done and archived missions" and "+ New mission" as list rows).

import { pageEventSource } from "./shared-es.mjs";
import { connectionBudget } from "./connection-budget.mjs";
import { getPageFeed } from "./live-feed.mjs";
import { renderExtOlderNotice, renderExtUpdateBanner } from "./ext-update.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { missionLabel } from "./mission-label.mjs";
import { announceMission, MISSION_SELECTED, MISSIONS_WAITING } from "./talk-to.mjs";
import { MODE_LABELS } from "./mode.mjs";
import { renderAudit } from "./audit-tab.mjs";
import { renderRules } from "./rules-tab.mjs";
import { mountKanban } from "./kanban.mjs";
import { mountGoalCheck } from "./goal-check.mjs";
import { mountOpenApp, postCloseApp } from "./open-app.mjs";
import { mountLearn } from "./learn.mjs";
import { mountMemory } from "./memory.mjs";
import { createShotView } from "./canvas-view.mjs";
// R198-B1: loaded for its own mount on the never-shown #mode-slot: the chat sets a machine's own mode through it (O25)
import "./mode.mjs";
import "./ops.mjs";
import { mountStop } from "./stop.mjs";
import { createRestartController } from "./restart.mjs";
import { renderFindings, renderFindingsList } from "./tabs-findings.mjs";
import { filterPanelPanes } from "./tabs-live.mjs";
import { paneLabel } from "./pane-label.mjs";
import { createTabRegistry } from "./tabs.mjs";
import {
  isAgentHere,
  isAgentOpenedPane,
  sameAppPane,
  SOURCE_TASKS,
  SOURCE_PLAN,
  parseCanvasSourceKey,
  buildCanvasSourceGroups,
  formatCanvasNowLine,
} from "./canvas-slots.mjs";

const API_BASE = "/mission/api";
const MISSION_STORAGE_KEY = "trellis.operate.mission";
/** R138: the owner picked "No mission" in the picker (remembered, so a reload does not jump back to the first mission). */
export const NO_MISSION_PICK = "__none__";
/** R138: the mission id Open app / Close use with "No mission" (mission/src/openapp/service.ts NO_MISSION_ID): the pane is tied to no mission. */
export const NO_MISSION_APP_ID = "_none";

export const EMPTY_PANE_TEXT = "No pane is open for this mission yet";

/** R198-B1: the mission list's own rows (values no mission id can take). */
export const PICKER_ARCHIVED_ROW = "__archived__";
export const PICKER_NEW_ROW = "__new__";
export const NEW_MISSION_HREF = "./mission-setup.html?new=1";

/**
 * R193 / R198-B1: a mission the list offers: not achieved (done) and not archived (a deleted one is not sent at all).
 * Reuse: ported from mission/src/assist/assist.ts isOpenMission (the Talk to list), so the page and Talk to list the same missions.
 */
export function isOpenMission(m) {
  return Boolean(m) && m.state !== "done" && !m.archived;
}

/**
 * R198-B1: the missions the picker lists, in their order: the open ones, the shown one even when it is closed (so the list can show
 * it), and with "Show done and archived missions" on every one the page has.
 */
export function pickerMissions(missions, { selectedId = "", showClosed = false } = {}) {
  const list = Array.isArray(missions) ? missions : [];
  return showClosed ? list.slice() : list.filter((m) => isOpenMission(m) || (selectedId && m.mission_id === selectedId));
}

/** R198-C1: the status pill of a row in the header list, in the words of r198-mission-select-open.png. */
const ROW_PILL_WORDS = { draft: "draft", planned: "ready", running: "running", blocked: "paused", judging: "checking", done: "done", failed: "failed" };
export function missionRowPill(m) {
  if (m?.archived) return "archived";
  return ROW_PILL_WORDS[m?.state] ?? (m?.state ? String(m.state) : "draft");
}
/** R198-C1: the one line of detail under a row's name: its mode, what it is doing, where it runs (only what the list knows). */
const ROW_DETAIL_WORDS = { draft: "not planned yet", planned: "not started", running: "running now", blocked: "waiting", judging: "checking the result", done: "achieved", failed: "ended with a problem" };
export function missionRowDetail(m) {
  const where = String(m?.machine_name || "").trim();
  return [MODE_LABELS[m?.mode] ?? "", m?.archived ? "archived, read only" : ROW_DETAIL_WORDS[m?.state] ?? "", where ? `on ${where}` : ""].filter(Boolean).join(" · ");
}

/** R198-B1: the mission's whole name for the tooltip (the list cuts long names); never its id. */
export function missionFullName(m) {
  const name = String(m?.name || m?.objective || m?.text || "").trim();
  return name || missionLabel(m);
}

/**
 * R205-G: open missions running on or assigned to `nodeId` (matched by node_id, name/host, machine.current, minionPanes, or board).
 */
export function missionsForMachine(nodeId, { machines = [], missions = [], minionPanes = [], board = null } = {}) {
  const nid = String(nodeId || "").trim();
  if (!nid) return [];
  const mach = (Array.isArray(machines) ? machines : []).find((m) => m?.node_id === nid) ?? null;
  const ids = new Set(
    [nid, mach?.name, mach?.host]
      .filter((x) => typeof x === "string" && x.trim() !== "")
      .map((x) => x.trim().toLowerCase()),
  );
  const paneMissionIds = new Set();
  for (const p of Array.isArray(minionPanes) ? minionPanes : []) {
    if ((p?.node_id || p?.minion || "") !== nid) continue;
    if (typeof p.mission_id === "string" && p.mission_id.trim()) paneMissionIds.add(p.mission_id.trim());
    else if (typeof p.session_id === "string" && p.session_id.startsWith("mission:")) {
      const mid = p.session_id.slice("mission:".length).split(":")[0].trim();
      if (mid) paneMissionIds.add(mid);
    }
  }
  const boardHasNode = (missionId) => {
    if (!board || board.mission_id !== missionId || !board.columns || typeof board.columns !== "object") return false;
    for (const col of ["todo", "assigned", "in_progress", "needs_you"]) {
      const items = Array.isArray(board.columns[col]) ? board.columns[col] : [];
      if (items.some((t) => ids.has(String(t?.minion || "").trim().toLowerCase()))) return true;
    }
    return false;
  };
  const seen = new Set();
  const out = [];
  for (const m of Array.isArray(missions) ? missions : []) {
    if (!isOpenMission(m) || !m.mission_id || seen.has(m.mission_id)) continue;
    const byMachines = Array.isArray(m.machines) && m.machines.some((x) => ids.has(String(x || "").trim().toLowerCase()));
    const byCurrent = mach?.current?.mission_id === m.mission_id;
    const byPane = paneMissionIds.has(m.mission_id);
    const byBoard = boardHasNode(m.mission_id);
    if (byMachines || byCurrent || byPane || byBoard) {
      seen.add(m.mission_id);
      out.push(m);
    }
  }
  return out;
}

/** Ensure HTMLCollection supports .some() for modules that call children.some(). */
function ensureHtmlCollectionSome() {
  if (typeof HTMLCollection !== "undefined" && typeof HTMLCollection.prototype?.some !== "function") {
    Object.defineProperty(HTMLCollection.prototype, "some", {
      value: Array.prototype.some,
      configurable: true,
      writable: true,
    });
  }
}
ensureHtmlCollectionSome();

export const SAMPLE_FIXTURE = {
  login: "owner@example.test",
  missions: [
    {
      mission_id: "m-sample-1",
      objective: "Watch nightly service health",
      state: "running",
      text: "Monitor the sample web app and report anomalies.",
      apps: [{ app_id: "sample-web", source: "web", origin: "https://app.example.test" }],
    },
  ],
  board: {
    mission_id: "m-sample-1",
    minions: [{ minion: "node-1", online: true, current_task: "t-1" }],
    columns: {
      todo: [],
      assigned: [],
      in_progress: [
        {
          task_id: "t-1",
          title: "Check app.example.test dashboard",
          minion: "node-1",
          pane_id: "pane-main",
          app: "https://app.example.test",
          state: "in_progress",
        },
        {
          task_id: "t-2",
          title: "Inspect worker metrics",
          minion: "node-2",
          pane_id: "pane-logs",
          app: "https://metrics.example.test",
          state: "in_progress",
        },
      ],
      needs_you: [],
      done: [],
    },
  },
  panes: [
    {
      pane_id: "pane-main",
      node_id: "node-1",
      node_name: "node-1",
      title: "App Dashboard",
      origin: "https://app.example.test",
      lease: { state: "active" },
    },
    {
      pane_id: "pane-logs",
      node_id: "node-2",
      node_name: "node-2",
      title: "Metrics View",
      origin: "https://metrics.example.test",
      lease: { state: "active" },
    },
  ],
};

function readStorage(storage, key) {
  try {
    return storage?.getItem?.(key) ?? null;
  } catch {
    return null;
  }
}

function writeStorage(storage, key, value) {
  try {
    if (value === null || value === undefined) storage?.removeItem?.(key);
    else storage?.setItem?.(key, String(value));
  } catch {}
}

function paneStorageKey(missionId, slot) {
  return `trellis.operate.pane.${missionId || "none"}.${slot}`;
}

export function paneOptionKey(pane) {
  if (!pane?.pane_id) return "";
  const node = pane.node_id || pane.minion || "";
  return `${node}\0${pane.pane_id}`;
}

export function embedCanvasHref(paneKey, navError = "") {
  if (!paneKey) return "";
  // navError: why the machine could not reach the pane's address; the canvas shows it instead of a blank frame
  return `/canvas/?pane=${encodeURIComponent(paneKey)}&embed=1${navError ? `&nav_error=${encodeURIComponent(navError)}` : ""}`;
}

export function formatPaneLabel(pane, opts = {}) {
  return paneLabel(pane, opts);
}

/**
 * D49: True only for panes opened by a mission that is no longer running.
 * Owner-opened panes and attached browser_ext tabs are never stale/closable from here.
 */
export function isStaleMissionPane(pane, { missions = [], ownerPanes = [] } = {}) {
  if (!pane?.pane_id) return false;
  if (pane.source === "browser_ext") return false;
  if (pane.source === "owner_open_app" || pane.opened_by === "owner" || pane.opened_by === "overlord") return false;
  const key = paneOptionKey(pane);
  if (ownerPanes.some((o) => paneOptionKey(o) === key)) return false;
  const byMission = pane.source === "mission_task" || pane.opened_by === "mission" || Boolean(pane.mission_id) || Boolean(pane.mission_name);
  if (!byMission) return false;
  if (pane.mission_id) {
    const m = missions.find((x) => x.mission_id === pane.mission_id);
    return !m || m.state !== "running";
  }
  return !missions.some((x) => x.state === "running");
}

async function apiJson(doFetch, url, init = {}) {
  const res = await doFetch(url, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const code = data?.error?.code || "";
    const msg = data?.error?.message || `HTTP ${res.status}`;
    const err = new Error(code ? `${code}: ${msg}` : msg);
    err.code = code;
    err.status = res.status;
    err.rawMessage = data?.error?.message || "";
    throw err;
  }
  return data;
}

function makeSampleFetch(board) {
  return async (url) => {
    const path = String(url || "");
    if (path.includes("/kanban")) {
      return { ok: true, status: 200, json: async () => board };
    }
    if (path.includes("/ops/stop")) {
      return { ok: true, status: 200, json: async () => ({ stopped: false }) };
    }
    if (path.includes("/audit")) {
      return { ok: true, status: 200, json: async () => ({ rows: [], verified: { ok: true, count: 0 } }) };
    }
    if (path.includes("/findings")) {
      return { ok: true, status: 200, json: async () => ({ findings: [] }) };
    }
    if (path.includes("/chat")) {
      return { ok: true, status: 200, json: async () => [] };
    }
    if (path.includes("/mode")) {
      return { ok: true, status: 200, json: async () => ({ mode: "operator", scope: "mission" }) };
    }
    return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "sample mode" } }) };
  };
}

function setStatePill(node, missionState) {
  if (!node) return;
  const label = missionState || "No mission";
  node.textContent = label;
  node.className = `status-pill state-${missionState || "draft"}`;
}

/** R70: a mission's state in plain words (the Start bar and the pill say the same words). */
export const STATE_WORDS = {
  draft: "Draft",
  planned: "Planned",
  running: "Running",
  blocked: "Blocked",
  judging: "Checking result",
  done: "Done",
  failed: "Failed",
};

export function missionStateWord(state) {
  return STATE_WORDS[state] ?? (state ? String(state) : "No mission");
}

/**
 * R70: can the selected mission start, and if not, why in a sentence. A draft is planned first, then started.
 * Returns { word, canStart, reason, hint }: `reason` explains a disabled Start, `hint` is a note beside an enabled one.
 */
export function startAvailability(mission, { sampleMode = false, judgement = null } = {}) {
  if (!mission) return { word: "No mission", canStart: false, reason: "Pick or create a mission first.", hint: "" };
  const word = missionStateWord(mission.state);
  if (sampleMode) return { word, canStart: false, reason: "This is sample data. Connect to the node to start a real mission.", hint: "" };
  if (mission.archived) return { word, canStart: false, reason: `This mission is archived. Say "restore ${missionLabel(mission)}" in the chat to start it again.`, hint: "" };
  switch (mission.state) {
    case "draft":
      return { word, canStart: true, reason: "", hint: mission.plan_error ? "Planning failed last time; Start tries again." : "It is planned first, then started." };
    case "planned":
      return { word, canStart: true, reason: "", hint: "The plan is ready." };
    case "running":
      // R113m: the owner can stop a running mission (every step on every machine; their attached tabs and opened apps stay)
      return { word, canStart: false, reason: "It is already running.", hint: "", canContinue: false, canStop: true, continueHint: "" };
    case "blocked": {
      const block = mission.block;
      if (!block || block.kind === "approval") {
        return { word, canStart: false, reason: "It is blocked and waiting for you. Approve or deny it in Agent Chat.", hint: "", canContinue: false, canStop: false, continueHint: "" };
      }
      if (block.kind === "question") {
        // R155: a step waits for the owner's Retry / Skip / Stop in Agent Chat; Continue would start the step a second time, Stop ends the mission
        return { word, canStart: false, reason: String(block.text || "").trim() || "Waiting for you: reply Retry, Skip or Stop in Agent Chat.", hint: "", canContinue: false, canStop: true, continueHint: "" };
      }
      const reason = String(block.text || "").trim() || "This mission is blocked.";
      const canContinue = block.task_id !== "" || Boolean(block.node);
      const continueHint = block.node && block.step
        ? `Runs again on ${block.node} from step ${block.step} with a fresh time limit`
        : block.node
          ? `Runs again on ${block.node} with a fresh time limit`
          : block.step
            ? `Runs again from step ${block.step} with a fresh time limit`
            : "Runs again with a fresh time limit";
      return { word, canStart: false, reason, hint: "", canContinue, canStop: true, continueHint };
    }
    case "judging":
      // R78/D45: a mission that waits for the owner says so; "Checking result..." only while the judge turn runs.
      if (judgement?.waiting_for_owner) return { word, canStart: false, reason: "Waiting for you: check the goals and press Complete.", hint: "" };
      return { word, canStart: false, reason: "Checking result...", hint: "" };
    case "done":
      return { word, canStart: false, reason: "It is finished. Create a new mission to run it again.", hint: "" };
    case "failed":
      // R198-B1: no retry offer; the owner starts a new mission (the canvas header shows a plain New mission)
      return { word, canStart: false, reason: 'Failed · it cannot be restarted. Say "new mission" to try again.', hint: "" };
    default:
      return { word, canStart: false, reason: "This mission cannot start from its current state.", hint: "" };
  }
}

function renderAlertsTab(el, ctx = {}) {
  const doc = el.ownerDocument;
  const base = ctx.apiBase ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);

  const wrap = doc.createElement("div");
  wrap.className = "alerts-panel";
  const head = doc.createElement("div");
  head.className = "panel-header";
  const h2 = doc.createElement("h2");
  h2.textContent = "Alerts";
  const countPill = doc.createElement("span");
  countPill.className = "count-pill";
  countPill.textContent = "0";
  head.append(h2, countPill);

  const listEl = doc.createElement("div");
  listEl.className = "alerts-list";
  wrap.append(head, listEl);
  el.replaceChildren(wrap);

  async function refresh() {
    if (!ctx.missionId || !doFetch) {
      countPill.textContent = "0";
      renderFindingsList(listEl, [], { doc, emptyText: "No alerts yet." });
      return;
    }
    try {
      const res = await doFetch(`${base}/${encodeURIComponent(ctx.missionId)}/chat`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const msgs = Array.isArray(data) ? data : (Array.isArray(data?.messages) ? data.messages : []);
      const alerts = msgs.filter((m) => m?.type === "alert");
      countPill.textContent = String(alerts.length);
      renderFindingsList(listEl, alerts, { doc, emptyText: "No alerts yet." });
    } catch {
      countPill.textContent = "0";
      renderFindingsList(listEl, [], { doc, emptyText: "No alerts yet." });
    }
  }

  void refresh();
  return { refresh };
}

function renderPlaceholder(doc, slotEl, text) {
  if (!slotEl || slotEl.children?.length > 0) return;
  const p = doc.createElement("p");
  p.className = "slot-placeholder";
  p.textContent = text;
  slotEl.replaceChildren(p);
}

async function loadOptionalModule(specifier, exportName) {
  try {
    const mod = await import(specifier);
    return typeof mod?.[exportName] === "function" ? mod[exportName] : null;
  } catch {
    return null;
  }
}

/**
 * D35: Agent Chat gets a maximize button and no minimize (the layout never shrinks the rail). Same button classes and the
 * same is-maximized panel class as the canvas size buttons (minion page); that module only knows the three canvas/terminal cards by id, so the
 * Agent Chat's own two-state toggle lives here. The panel then spans the whole shell and the left column is hidden by
 * CSS (display only, its iframes are never removed). The same helper is in minion-operate.mjs for the minion page.
 * R198-B1: the overlord's Operation page no longer mounts it (the chat says "full screen"); kept exported, its CSS stays (R192).
 */
function assistIcon(doc, restore) {
  const mk = (tag) => (typeof doc.createElementNS === "function" ? doc.createElementNS("http://www.w3.org/2000/svg", tag) : doc.createElement(tag));
  const svg = mk("svg");
  for (const [k, v] of [["width", "14"], ["height", "14"], ["viewBox", "0 0 24 24"], ["fill", "none"], ["stroke", "currentColor"], ["stroke-width", "2"], ["stroke-linecap", "round"], ["stroke-linejoin", "round"], ["aria-hidden", "true"]]) {
    svg.setAttribute(k, v);
  }
  const rect = mk("rect");
  const dims = restore ? [["x", "7"], ["y", "4"], ["width", "13"], ["height", "13"], ["rx", "2"]] : [["x", "4"], ["y", "4"], ["width", "16"], ["height", "16"], ["rx", "2"]];
  for (const [k, v] of dims) rect.setAttribute(k, v);
  svg.append(rect);
  if (restore) {
    const path = mk("path");
    path.setAttribute("d", "M4 9v10a1 1 0 0 0 1 1h10");
    svg.append(path);
  }
  return svg;
}

export function mountAssistMaximize(doc, panel, shell) {
  if (!panel) return null;
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = "assist-maximize-btn";
  btn.dataset.cardId = "assist";
  btn.dataset.cardAction = "maximize";
  let on = false;
  const sync = () => {
    const label = on ? "Restore Agent Chat" : "Maximize Agent Chat";
    btn.setAttribute("aria-label", label);
    btn.setAttribute("title", label);
    btn.title = label;
    btn.setAttribute("aria-pressed", on ? "true" : "false");
    btn.replaceChildren(assistIcon(doc, on));
    for (const [node, cls] of [[panel, "is-maximized"], [shell, "assist-maximized"]]) {
      if (!node?.classList) continue;
      if (on) node.classList.add(cls);
      else node.classList.remove(cls);
    }
  };
  const onClick = () => {
    on = !on;
    sync();
  };
  btn.addEventListener("click", onClick);
  sync();
  panel.append(btn);
  return {
    isMaximized: () => on,
    restore() {
      on = false;
      sync();
    },
    destroy() {
      btn.removeEventListener?.("click", onClick);
    },
  };
}

/**
 * R199-G (r198-spec.md 3 card G): what floating mode needs from the overlord's Operation page. The app is the canvas card, the chat
 * aside floats; Stop goes through stop.mjs's own #estop / banner (floating.mjs domStop), Take over through the pane lease of the
 * canvas picker's pane. floating.mjs is loaded only when the page boots in a browser (mountOperate opts.floating / mountFloating).
 */
export function operateFloatingDeps(doc, { fetch } = {}) {
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const canvas = byId("canvas-main");
  const text = (e) => String(e?.textContent ?? "").trim();
  return {
    machine: "overlord",
    caption: "Mission",
    panel: byId("assist-panel"),
    app: canvas,
    iconHost: canvas?.querySelector?.(".canvas-bar") ?? canvas,
    fetch,
    hasApp: () => Boolean(byId("pane-picker-main")?.value),
    pane: () => {
      const key = String(byId("pane-picker-main")?.value ?? "");
      const i = key.indexOf("\0");
      return i > 0 && i < key.length - 1 ? { node: key.slice(0, i), pane: key.slice(i + 1) } : null;
    },
    missionName: () => {
      const t = text(byId("mission-select-name"));
      return t === "No mission" ? "" : t;
    },
    modeName: () => text(byId("stage-bar")?.querySelector?.(".is-active")),
    modeTitle: 'The mode of this mission. Say "make it Operator" (or Apprentice, Supervisor) to change it.',
    status: () => text(byId("mission-state")),
  };
}

export function mountOperate(rootOrDoc, opts = {}) {
  ensureHtmlCollectionSome();
  const doc = rootOrDoc?.ownerDocument ?? rootOrDoc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) throw new Error("document is required");
  const getById = (id) => doc.getElementById?.(id) ?? null;

  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const nowMs = opts.now ?? (() => Date.now());
  // R198-C1: the window the header selector, Talk to and the needs-you chip talk on (kheira:mission-selected)
  const busWin = opts.window ?? (typeof window !== "undefined" ? window : null);
  const bus = busWin && typeof busWin.addEventListener === "function" && typeof busWin.dispatchEvent === "function" ? busWin : null;
  const pageFeed = getPageFeed(doc, {
    fetch: doFetch,
    now: nowMs,
    setInterval: opts.feedSetInterval ?? (typeof setInterval === "function" ? setInterval : null),
    clearInterval: opts.feedClearInterval ?? (typeof clearInterval === "function" ? clearInterval : null),
  });
  const ES = pageEventSource(opts.EventSource);
  const storage =
    opts.sessionStorage !== undefined
      ? opts.sessionStorage
      : typeof sessionStorage !== "undefined"
        ? sessionStorage
        : null;
  const loc = opts.location ?? (typeof window !== "undefined" ? window.location : { search: "", hash: "" });
  const navigate =
    opts.navigate ??
    (typeof window !== "undefined"
      ? (url) => {
          if (typeof window.location?.assign === "function") window.location.assign(url);
          else window.location.href = url;
        }
      : () => {});
  const apiBase = opts.apiBase ?? API_BASE;
  const panesUrl = opts.panesUrl ?? "/api/panes";

  const el = {
    flowSlot: getById("flow-slot"),
    missionState: getById("mission-state"),
    sampleTag: getById("sample-tag"),
    missionPicker: getById("mission-picker"),
    // R198-C1: the header selector's list, its name line, the needs-you chip and its short list
    missionSelect: getById("mission-select"),
    missionList: getById("mission-list"),
    missionSelectName: getById("mission-select-name"),
    needsChip: getById("needs-you-chip"),
    needsList: getById("needs-you-list"),
    stageSlot: getById("stage-bar") ?? getById("stage-slot"),
    modeSlot: getById("mode-slot"),
    drawerToggleBtn: getById("drawer-toggle-btn"),
    opsDrawer: getById("ops-drawer"),
    drawerCloseBtn: getById("drawer-close-btn"),
    ownerLogin: getById("owner-login"),
    menuWrap: getById("menu-wrap"),
    menuToggleBtn: getById("menu-toggle-btn"),
    operateMenu: getById("operate-menu"),
    menuDrawerBtn: getById("menu-drawer-btn"),
    startBtn: getById("start-mission-btn"),
    startState: getById("start-state"),
    startReason: getById("start-reason"),
    continueBtn: getById("continue-mission-btn"),
    // R198-B1: a failed or finished mission offers a plain New mission in the canvas header (never a primary Start)
    newMissionBtn: getById("canvas-new-mission-btn"),
    goalSlot: getById("goal-check-slot"),
    menuResetBtn: getById("menu-reset-btn"),
    menuConnectBrowserBtn: getById("menu-connect-browser-btn"),
    browserBackdrop: getById("browser-dialog-backdrop"),
    extUpdateBanner: getById("ext-update-banner"),
    browserAddress: getById("browser-address"),
    browserTicket: getById("browser-ticket"),
    browserTimer: getById("browser-timer"),
    browserStatus: getById("browser-status"),
    browserTabs: getById("browser-tabs"),
    browserError: getById("browser-error"),
    browserDownload: getById("browser-download"),
    browserNewBtn: getById("browser-new-btn"),
    browserCloseBtn: getById("browser-close-btn"),
    resetDialogBackdrop: getById("reset-dialog-backdrop"),
    resetDialog: getById("reset-dialog"),
    resetDialogError: getById("reset-dialog-error"),
    resetCancelBtn: getById("reset-cancel-btn"),
    resetConfirmBtn: getById("reset-confirm-btn"),
    menuRestartAuxBtn: getById("menu-restart-aux-btn"),
    menuRestartAllBtn: getById("menu-restart-all-btn"),
    restartDialogBackdrop: getById("restart-dialog-backdrop"),
    restartDialogTitle: getById("restart-dialog-title"),
    restartDialogMessage: getById("restart-dialog-message"),
    restartDialogError: getById("restart-dialog-error"),
    restartNodeWrap: getById("restart-node-wrap"),
    restartNodeSelect: getById("restart-node-select"),
    restartCancelBtn: getById("restart-cancel-btn"),
    restartConfirmBtn: getById("restart-confirm-btn"),
    stopSlot: getById("stop-slot"),
    feedback: getById("operate-feedback"),
    sourceSelect: getById("canvas-source-select"),
    sourceBtn: getById("canvas-source-btn"),
    sourceLabel: getById("canvas-source-label"),
    sourceList: getById("canvas-source-list"),
    panePickerMain: getById("pane-picker-main"),
    frameMain: getById("canvas-frame-main"),
    emptyMain: getById("canvas-empty-main"),
    // R198-B1: the no-mission state in the canvas (r198-no-mission.png)
    noMissionMain: getById("canvas-no-mission-main"),
    tasksMain: getById("canvas-tasks-main"),
    planMain: getById("canvas-plan-main"),
    nowMain: getById("canvas-now-main"),
    shotMain: getById("canvas-shot-main"),
    shotNoteMain: getById("canvas-shot-note-main"),
    // R180: the notice inside each canvas when the tab on screen comes through an add-on older than Kheira
    extNoteMain: getById("canvas-ext-note-main"),
    agentNoteMain: getById("canvas-agent-note-main"),
    openAppSlotMain: getById("open-app-slot-main"),
    learnSlotMain: getById("learn-slot-main"),
    memorySlotMain: getById("memory-slot-main"),
    terminalSlot: getById("terminal-slot"),
    kanban: getById("kanban"),
    opsTabs: getById("ops-tabs"),
    assistSlot: getById("assist-slot"),
  };

  const state = {
    judgement: null,
    missions: [],
    selectedId: "",
    selectedMission: null,
    board: null,
    panes: [],
    /** panes the owner opened with "Open app..." for the selected mission (kept in sessionStorage; they need not be on the board) */
    ownerPanes: [],
    // R44: the canvas state lives on the main machine; canvasServer is true once a screen has read it (else the browser fallback below)
    agentPanes: [],
    // R51: panes open on each online minion (last known rows are kept while a minion is offline) and which minions are offline
    minionPanes: [],
    minionNodes: {},
    machines: [],
    // R180: every machine's name (picker entries), the pane the mission's agent acts in, Kheira's add-on version
    machineNames: {},
    sourceListOpen: false,
    agentPaneKey: "",
    ownerPick: false,
    extCurrent: "",
    serverSlots: {},
    canvasServer: false,
    canvasRev: "",
    sampleMode: false,
    lastError: "",
    drawerOpen: false,
    menuOpen: false,
    /** R198-B1: the list's "Show done and archived missions" row is on (archived ones are then read too) */
    showArchived: false,
    /** R198-C1: the header list is open; the row the keyboard is on; the missions waiting for the owner (from Talk to) */
    listOpen: false,
    listActive: -1,
    waiting: [],
    leaving: false,
    starting: false,
    resetOpen: false,
    resetting: false,
  };

  // R180 item 6 (Cheng 8 Dec): the page has ONE canvas ("main"); its picker lists every pane, so any pane is shown by choosing it
  const probeSeq = { main: 0 };
  const openAppHandles = { main: null };
  const learnHandles = { main: null };
  const memoryHandles = { main: null };
  const ownerPanesKey = (missionId) => `trellis.operate.openapps.${missionId || "none"}`;
  function loadOwnerPanes() {
    try {
      const v = JSON.parse(readStorage(storage, ownerPanesKey(state.selectedId)) || "[]");
      state.ownerPanes = Array.isArray(v) ? v.filter((p) => p && p.pane_id && p.node_id) : [];
    } catch {
      state.ownerPanes = [];
    }
  }
  function saveOwnerPanes() {
    writeStorage(storage, ownerPanesKey(state.selectedId), JSON.stringify(state.ownerPanes));
  }
  // R138c: with "No mission" the shared canvas state lives under the no-mission id (_none), like Open app; every screen on No mission shares it
  const canvasStateUrl = () => `${apiBase}/missions/${encodeURIComponent(state.selectedId || NO_MISSION_APP_ID)}/canvas-state`;
  const shownKey = { main: "" };
  let pendingTerminalNode = "";
  const sourceItemByKey = new Map();
  let agentMissionId = "";
  let seededAgentPanes = false;
  const seenAgentKeys = new Set();
  const autoAgentKey = { main: "" };
  let lastServerSlots = { main: undefined };
  const askedPaneLists = new Set();
  function applyCanvasView(v) {
    state.canvasServer = true;
    state.canvasRev = v.rev;
    // R180: the pane the mission's agent acts in ("agent is here") and the add-on version this Kheira ships
    state.agentPaneKey = typeof v.agent_pane === "string" ? v.agent_pane : "";
    // R180 part A: the owner's pick holds until the owner changes it (no automatic switch while it does)
    state.ownerPick = v.owner_pick === true;
    if (typeof v.ext_current === "string") state.extCurrent = v.ext_current;
    state.ownerPanes = v.owner_panes.filter((p) => p && p.pane_id && p.node_id);
    state.agentPanes = v.agent_panes.filter((p) => p && p.pane_id && p.node_id);
    // R180 item 6: only the one canvas's slot is read; a second slot saved by an older Kheira is ignored
    state.serverSlots = v.slots && typeof v.slots === "object" && v.slots.main !== undefined ? { main: v.slots.main } : {};
  }
  const isCanvasView = (v) => Boolean(v) && typeof v.rev === "string" && Array.isArray(v.owner_panes) && Array.isArray(v.agent_panes);
  /** Reads the shared canvas state; true when it changed (the pickers need a redraw). */
  async function loadCanvasState(force = false) {
    if (state.sampleMode || !doFetch) return false;
    const missionAtStart = state.selectedId;
    try {
      const rev = !force && state.canvasServer && state.canvasRev ? `?rev=${encodeURIComponent(state.canvasRev)}` : "";
      const v = await apiJson(doFetch, `${canvasStateUrl()}${rev}`, { headers: { Accept: "application/json" } });
      if (missionAtStart !== state.selectedId || v?.unchanged || !isCanvasView(v)) return false;
      applyCanvasView(v);
      return true;
    } catch {
      return false;
    }
  }
  /** Writes one change to the shared state and takes its answer as the new view; false when the page runs without it. */
  async function postCanvas(body) {
    if (!state.canvasServer || state.sampleMode || !doFetch) return false;
    try {
      const v = await apiJson(doFetch, canvasStateUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      if (!isCanvasView(v)) return false;
      applyCanvasView(v);
      return true;
    } catch {
      return false;
    }
  }
  // every screen on this mission follows the shared canvas state: a short poll (R44)
  // ---- R51: watch what a minion's agents see (read-only picture of a pane, about every 1.5 s while on screen) ----
  // R198-B1: no card sizes any more, so the one canvas is on screen whenever the page is
  const slotVisible = () => doc.visibilityState !== "hidden";
  const shotEvery = opts.shotSetInterval ?? (typeof setInterval === "function" ? setInterval : null);
  const shotStop = opts.shotClearInterval ?? (typeof clearInterval === "function" ? clearInterval : null);
  const fetchShot = async (node, pane) => {
    const v = await apiJson(doFetch, `${apiBase}/minion-panes/frame?node=${encodeURIComponent(node)}&pane_id=${encodeURIComponent(pane)}`, { headers: { Accept: "application/json" } });
    if (typeof v?.image !== "string") throw Object.assign(new Error("no picture"), { code: "E_INTERNAL" });
    return v.image;
  };
  const shotViews = {};
  for (const [slot, img, note] of [["main", el.shotMain, el.shotNoteMain]]) {
    if (!img || !doFetch) continue;
    shotViews[slot] = createShotView({
      img, note, fetchFrame: fetchShot, every: shotEvery, stopEvery: shotStop, visible: () => slotVisible(slot),
      nameOf: (node) => state.minionNodes[node]?.name || "",
      isOffline: (node) => state.minionNodes[node]?.online === false,
    });
  }
  const onVisibility = () => { for (const v of Object.values(shotViews)) v.visibilityChanged(); };
  doc.addEventListener?.("visibilitychange", onVisibility);
  const isMinionOnly = (key) => !state.ownerPanes.some((p) => paneOptionKey(p) === key) && !state.agentPanes.some((p) => paneOptionKey(p) === key)
    && !state.panes.some((p) => paneOptionKey(p) === key) && state.minionPanes.some((p) => paneOptionKey(p) === key);
  let minionLoadedAt = -Infinity;
  // R138c: a minion's panes (the owner's attached tabs, apps opened there) do not depend on a mission: listed with No mission too
  async function applyMachinesForMinionPanes(machines) {
    if (state.sampleMode || !doFetch) return false;
    const before = JSON.stringify([state.machines, state.minionPanes, state.minionNodes, state.machineNames]);
    const list = Array.isArray(machines) ? machines.filter((m) => m?.node_id) : [];
    const nodes = {};
    const rows = [];
    const names = {};
    for (const m of list) {
      // R180: every picker entry names its machine, the main machine's own panes too
      if (m?.node_id) names[m.node_id] = m.name || m.host || m.node_id;
      if (!m?.node_id || m.role === "overlord" || m.overlord) continue;
      const name = m.name || m.host || m.node_id;
      const online = m.online === true;
      nodes[m.node_id] = { name, online };
      const old = state.minionPanes.filter((p) => p.node_id === m.node_id);
      if (!online) { rows.push(...old); continue; }
      try {
        const v = await apiJson(doFetch, `${apiBase}/minion-panes?node=${encodeURIComponent(m.node_id)}`, { headers: { Accept: "application/json" } });
        rows.push(...(Array.isArray(v?.panes) ? v.panes : []).filter((p) => p?.pane_id).map((p) => ({ ...p, node_id: m.node_id, node_name: name })));
      } catch (err) {
        if (err?.code === "E_OFFLINE") nodes[m.node_id] = { name, online: false };
        rows.push(...old);
      }
    }
    state.machines = list;
    state.minionNodes = nodes;
    state.minionPanes = rows;
    state.machineNames = names;
    return JSON.stringify([state.machines, state.minionPanes, state.minionNodes, state.machineNames]) !== before;
  }
  /** Reads which minions are online and the panes open on each; true when the list changed. Slow (every ~8 s), not every poll. */
  async function loadMinionPanes(force = false) {
    if (state.sampleMode || !doFetch || doc.visibilityState === "hidden") return false;
    const t = nowMs();
    if (!force && t - minionLoadedAt < (opts.minionListMs ?? 20000)) return false;
    minionLoadedAt = t;
    try {
      const machines = (await apiJson(doFetch, `${apiBase}/machines`, { headers: { Accept: "application/json" } }))?.machines;
      return await applyMachinesForMinionPanes(machines);
    } catch {
      return false;
    }
  }
  let unsubCanvas = null;
  let unsubMachines = null;
  let unsubBrowserStatus = null;
  let testCanvasTimer = null;
  function startCanvasPoll() {
    stopCanvasPoll();
    if (state.sampleMode || !doFetch) return;
    const canvasMs = opts.canvasPollMs ?? 12000;
    // R180 part A (review #5): the canvas follows the agent within ~2 s: while a mission runs the shared state is read every 2 s
    // (with ?rev=, so an unchanged state is a tiny answer), else every 12 s
    const canvasLiveMs = opts.canvasLivePollMs ?? 2000;
    const canvasEvery = () => (canvasLiveMs > 0 && state.missions.some((m) => m?.state === "running") ? Math.min(canvasLiveMs, canvasMs) : canvasMs);
    const minionMs = opts.minionListMs ?? 20000;
    const browserMs = opts.browserStatusMs ?? 60000;
    if (canvasMs > 0) {
      unsubCanvas = pageFeed.subscribe({
        key: "operate:canvas-state",
        getUrl: () => (state.canvasServer && !state.sampleMode
          ? `${canvasStateUrl()}${state.canvasRev ? `?rev=${encodeURIComponent(state.canvasRev)}` : ""}`
          : ""),
        intervalMs: canvasMs,
        getIntervalMs: canvasEvery,
        fetch: doFetch,
        onData: (v) => {
          if (state.sampleMode || v?.unchanged || !isCanvasView(v)) return;
          applyCanvasView(v);
          void renderPanePickers({ keep: true });
        },
      });
    }
    const effectiveMinionMs = minionMs > 0 ? minionMs : canvasMs;
    if (effectiveMinionMs > 0) {
      unsubMachines = pageFeed.subscribe({
        key: `${apiBase}/machines`,
        url: `${apiBase}/machines`,
        intervalMs: effectiveMinionMs,
        fetch: doFetch,
        onData: async (data) => {
          if (!state.canvasServer || state.sampleMode) return;
          const changed = await applyMachinesForMinionPanes(data?.machines);
          if (changed) await renderPanePickers({ keep: true });
        },
      });
      unsubBrowserStatus = pageFeed.subscribe({
        key: `${apiBase}/browser/status`,
        url: `${apiBase}/browser/status`,
        intervalMs: browserMs,
        fetch: doFetch,
        onData: (s) => {
          if (!state.sampleMode) renderBrowserStatus(s);
        },
      });
    }
    if (typeof opts.canvasSetInterval === "function" && !opts.now) {
      testCanvasTimer = opts.canvasSetInterval(
        () => Promise.all([
          pageFeed.refreshNow("operate:canvas-state"),
          pageFeed.refreshNow(`${apiBase}/machines`),
        ]),
        canvasMs,
      );
    }
  }
  function stopCanvasPoll() {
    unsubCanvas?.();
    unsubCanvas = null;
    unsubMachines?.();
    unsubMachines = null;
    unsubBrowserStatus?.();
    unsubBrowserStatus = null;
    if (testCanvasTimer !== null && typeof opts.canvasClearInterval === "function") {
      opts.canvasClearInterval(testCanvasTimer);
    }
    testCanvasTimer = null;
  }
  let kanbanHandle = null;
  let stopHandle = null;
  let stageHandle = null;
  let assistHandle = null;
  let terminalHandle = null;
  let drawerTabs = null;
  const pageLoader = createPageLoader(doc);

  function activeFetch() {
    return state.sampleMode ? makeSampleFetch(state.board) : doFetch;
  }

  function activeES() {
    return state.sampleMode ? null : ES;
  }

  function findPaneByKey(key) {
    if (!key) return null;
    return state.ownerPanes.find((p) => paneOptionKey(p) === key)
      ?? state.agentPanes.find((p) => paneOptionKey(p) === key)
      ?? state.panes.find((p) => paneOptionKey(p) === key)
      ?? state.minionPanes.find((p) => paneOptionKey(p) === key)
      ?? null;
  }

  function canvasPaneSnapshot(picker) {
    const p = findPaneByKey(picker?.value || "");
    if (!p) return null;
    return {
      node_id: p.node_id || p.minion || "",
      pane_id: p.pane_id,
      url: p.url || p.origin || p.app || "",
      title: p.title || p.app || p.origin || p.pane_id,
    };
  }

  function getCanvasContext() {
    return {
      main_canvas: canvasPaneSnapshot(el.panePickerMain),
      second_canvas: null, // R180 item 6: there is no second canvas (the field stays for the chat's context shape)
    };
  }

  function makeAssistFetch(baseFetch) {
    if (!baseFetch) return baseFetch;
    return async (url, init = {}) => {
      if (String(init.method || "GET").toUpperCase() === "POST" && String(url).includes("/assist") && typeof init.body === "string") {
        try {
          const parsed = JSON.parse(init.body);
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            parsed.context = getCanvasContext();
            init = { ...init, body: JSON.stringify(parsed) };
          }
        } catch {
          /* leave body as-is */
        }
      }
      return baseFetch(url, init);
    };
  }

  function setFeedback(text) {
    state.lastError = text || "";
    if (!el.feedback) return;
    if (state.sampleMode) {
      el.feedback.textContent = "";
      el.feedback.hidden = true;
      return;
    }
    el.feedback.textContent = text || "";
    el.feedback.hidden = !text;
  }

  function setDrawerOpen(open) {
    state.drawerOpen = Boolean(open);
    if (el.opsDrawer) {
      el.opsDrawer.hidden = !state.drawerOpen;
      el.opsDrawer.setAttribute?.("aria-hidden", state.drawerOpen ? "false" : "true");
    }
    if (el.drawerToggleBtn) {
      el.drawerToggleBtn.setAttribute?.("aria-expanded", state.drawerOpen ? "true" : "false");
    }
  }

  setDrawerOpen(false);

  function isInside(node, container) {
    for (let cur = node; cur; cur = cur.parentNode) {
      if (cur === container) return true;
    }
    return false;
  }

  function setMenuOpen(open) {
    state.menuOpen = Boolean(open);
    if (el.operateMenu) {
      el.operateMenu.hidden = !state.menuOpen;
    }
    if (el.menuToggleBtn) {
      el.menuToggleBtn.setAttribute?.("aria-expanded", state.menuOpen ? "true" : "false");
    }
  }

  function setResetDialogError(text) {
    if (!el.resetDialogError) return;
    el.resetDialogError.textContent = text || "";
    el.resetDialogError.hidden = !text;
  }

  function setResetDialogOpen(open) {
    state.resetOpen = Boolean(open);
    if (el.resetDialogBackdrop) {
      el.resetDialogBackdrop.hidden = !state.resetOpen;
    }
    if (!state.resetOpen) {
      setResetDialogError("");
    }
  }

  function visibleMissions() {
    return state.showArchived ? state.missions : state.missions.filter((m) => !m.archived);
  }

  function newestMissionId(missions) {
    if (!missions.length) return "";
    let best = missions[missions.length - 1];
    let bestTs = Date.parse(best.created_at ?? "");
    for (const m of missions) {
      const ts = Date.parse(m.created_at ?? "");
      if (Number.isFinite(ts) && (!Number.isFinite(bestTs) || ts >= bestTs)) {
        best = m;
        bestTs = ts;
      }
    }
    return best.mission_id || "";
  }

  // ---- R70: Start bar ----
  function renderStartBar() {
    const a = startAvailability(state.selectedMission, { sampleMode: state.sampleMode, judgement: state.judgement });
    const stateNow = state.selectedMission?.state || "";
    // R198-B1: the bar is contextual: Start only while the mission can start, Continue only when it can continue; a failed or
    // finished mission shows a plain New mission (never a primary Start, never a retry); Stop is the header's (stop.mjs) or the chat's.
    const closed = Boolean(state.selectedMission) && !state.sampleMode && (stateNow === "failed" || stateNow === "done");
    if (el.startState) {
      el.startState.textContent = a.word;
      // R78: the "Checking result" state opens the goal check beside the mission picker
      const opens = stateNow === "judging" && Boolean(state.judgement);
      el.startState.className = `start-state state-${stateNow || "draft"} sr-only${opens ? " is-clickable" : ""}`;
      el.startState.setAttribute?.("title", opens ? "Open the goal check" : "");
    }
    if (el.startBtn) {
      el.startBtn.hidden = !a.canStart || Boolean(a.canContinue);
      el.startBtn.disabled = !a.canStart || state.starting;
      if (state.starting) el.startBtn.textContent = state.startingWord || "Starting...";
      else el.startBtn.textContent = "Start mission";
      el.startBtn.setAttribute?.("title", a.canStart ? "Start this mission" : a.reason);
    }
    if (el.continueBtn) {
      el.continueBtn.hidden = !a.canContinue || Boolean(state.blockPosting);
      el.continueBtn.setAttribute?.("title", a.continueHint || "");
    }
    if (el.newMissionBtn) {
      el.newMissionBtn.hidden = !closed;
      el.newMissionBtn.setAttribute?.("title", "Set up a new mission");
    }
    if (el.startReason && !state.starting && !state.blockPosting) {
      // no mission: the canvas says it (the no-mission state), the bar stays quiet
      el.startReason.textContent = !state.selectedMission ? "" : a.canStart ? a.hint : a.reason;
      el.startReason.className = "start-reason";
      el.startReason.setAttribute?.("title", el.startReason.textContent);
    }
  }

  async function postBlockAction(action) {
    const mission = state.selectedMission;
    if (!doFetch || !mission || state.blockPosting || state.sampleMode) return false;
    const missionId = mission.mission_id;
    state.blockPosting = true;
    renderStartBar();
    setStartNote(action === "continue" ? "Continuing..." : "Stopping...");
    try {
      await apiJson(doFetch, `${apiBase}/${encodeURIComponent(missionId)}/${action}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      state.blockPosting = false;
      await refresh(missionId);
      return true;
    } catch (err) {
      state.blockPosting = false;
      renderStartBar();
      setStartNote(err?.rawMessage || (err instanceof Error ? err.message : String(err)), true);
      return false;
    }
  }

  function setStartNote(text, isError = false) {
    if (!el.startReason) return;
    el.startReason.textContent = text || "";
    el.startReason.className = isError ? "start-reason is-error" : "start-reason";
  }

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  /** A draft mission: send the existing edit path (same text) so the overlord plans it, then wait until it is planned. */
  async function planDraft(mission) {
    const text = String(mission.text || mission.objective || "").trim();
    if (!text) throw new Error("This mission has no text to plan from. Open its setup and add one.");
    const id = encodeURIComponent(mission.mission_id);
    await apiJson(doFetch, `${apiBase}/missions/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ text }),
    });
    const pollMs = opts.startPollMs ?? 1000;
    const deadline = Date.now() + (opts.startTimeoutMs ?? 120000);
    for (;;) {
      const got = await apiJson(doFetch, `${apiBase}/missions/${id}`, { headers: { Accept: "application/json" } });
      const m = got?.mission ?? got;
      if (m?.state && m.state !== "draft") return m;
      if (m?.plan_error) throw new Error(`Planning did not finish: ${m.plan_error}`);
      if (Date.now() > deadline) throw new Error("Planning is taking long. Try Start again in a moment.");
      await sleep(pollMs);
    }
  }

  async function startSelectedMission() {
    const mission = state.selectedMission;
    if (!doFetch || !mission || state.starting || state.sampleMode) return false;
    if (!startAvailability(mission).canStart) return false;
    const missionId = mission.mission_id;
    state.starting = true;
    state.startingWord = mission.state === "draft" ? "Planning..." : "Starting...";
    renderStartBar();
    setStartNote(mission.state === "draft" ? "Planning the mission first..." : "Starting...");
    try {
      if (mission.state === "draft") {
        await planDraft(mission);
        state.startingWord = "Starting...";
        renderStartBar();
        setStartNote("Planned. Starting...");
      }
      const started = await apiJson(doFetch, `${apiBase}/${encodeURIComponent(missionId)}/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      state.starting = false;
      await refresh(missionId);
      // R113h: Start shows the plan in Agent Chat and waits for the one OK; the mission runs when it is approved there
      if (started?.awaiting_plan_approval === true) setStartNote("The plan is waiting for your OK in Agent Chat. Approve it there and the mission starts.");
      return true;
    } catch (err) {
      state.starting = false;
      renderStartBar();
      setStartNote(err?.rawMessage || (err instanceof Error ? err.message : String(err)), true);
      return false;
    } finally {
      state.starting = false;
      state.startingWord = "";
    }
  }

  function applySelectedMissionData(got) {
    const id = state.selectedId;
    const m = got?.mission;
    if (!m || !id || !state.selectedMission) return false;
    if (
      m.state === state.selectedMission.state &&
      Boolean(m.archived) === Boolean(state.selectedMission.archived) &&
      JSON.stringify(m.block ?? null) === JSON.stringify(state.selectedMission.block ?? null)
    ) {
      return false;
    }
    state.selectedMission = { ...state.selectedMission, ...m };
    state.missions = state.missions.map((x) => (x.mission_id === id ? state.selectedMission : x));
    setStatePill(el.missionState, state.selectedMission.state || "");
    renderStartBar();
    renderMissionPicker();
    return true;
  }

  /** Reads the selected mission once and shows its state at once; true when the state or archive flag changed. */
  async function reloadSelectedMission() {
    if (!doFetch || !state.selectedId || state.sampleMode) return false;
    const id = state.selectedId;
    const got = await apiJson(doFetch, `${apiBase}/missions/${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
    if (state.selectedId !== id) return false;
    return applySelectedMissionData(got);
  }

  // R78: the goal check (success goals, Complete, Override with a note) sits beside the mission picker. After Complete or
  // Override the mission is read again at once, so the page shows Done without waiting for the next 4 s tick or a reload.
  const goalHandle = el.goalSlot
    ? mountGoalCheck(el.goalSlot, {
        doc,
        fetch: doFetch,
        apiBase,
        onView: (view) => {
          state.judgement = view;
          renderStartBar();
          assistHandle?.setJudgement?.(view); // R78: Agent Chat pins "Waiting for you" while the mission waits
        },
        onChange: async () => {
          try {
            await reloadSelectedMission();
          } catch {
            /* the next tick tries again */
          }
          if (goalHandle) await goalHandle.setMission(state.selectedId, state.selectedMission?.state || "");
        },
      })
    : null;
  el.startState?.addEventListener?.("click", () => {
    if (state.selectedMission?.state === "judging") goalHandle?.toggle();
  });

  /** Keep the selected mission's state live (it moves while it runs): one small GET every few seconds. */
  async function pollSelectedMission() {
    if (!doFetch || !state.selectedId || state.sampleMode || state.starting) return;
    const id = state.selectedId;
    try {
      const changed = await reloadSelectedMission();
      if (state.selectedId !== id) return;
      // a judging mission may start waiting for the owner without its state changing: read its judgement each tick
      if (goalHandle && (changed || state.selectedMission?.state === "judging")) await goalHandle.setMission(id, state.selectedMission?.state || "");
    } catch {
      /* the next tick tries again */
    }
  }
  const statePollMs = opts.statePollMs ?? 12000;
  const unsubMission = statePollMs > 0 && doFetch
    ? pageFeed.subscribe({
        key: "operate:mission-state",
        getUrl: () => (!state.sampleMode && state.selectedId && !state.starting ? `${apiBase}/missions/${encodeURIComponent(state.selectedId)}` : ""),
        intervalMs: statePollMs,
        fetch: doFetch,
        onData: async (got) => {
          const id = state.selectedId;
          if (!id || state.sampleMode || state.starting) return;
          const wasOpen = isOpenMission(state.selectedMission);
          const changed = applySelectedMissionData(got);
          if (state.selectedId !== id) return;
          // R198-C1 (3b row 7): achieved or archived while shown: the page moves on (the owner's own Complete stays, it was read at once)
          if (changed && wasOpen && !isOpenMission(state.selectedMission)) return leaveShownMission(id);
          if (goalHandle && (changed || state.selectedMission?.state === "judging")) {
            await goalHandle.setMission(id, state.selectedMission?.state || "");
          }
        },
        // R198-C1 (3b row 7): the shown mission was deleted
        onError: (err) => {
          if (err?.status === 404 && state.selectedId && !state.sampleMode && !state.starting) void leaveShownMission(state.selectedId, { gone: true });
        },
      })
    : null;

  async function submitReset() {
    if (!doFetch || state.resetting) return false;
    state.resetting = true;
    setButtonLoading(el.resetConfirmBtn, true);
    if (el.resetCancelBtn) el.resetCancelBtn.disabled = true;
    pageLoader.start();
    setResetDialogError("");
    try {
      await apiJson(doFetch, `${apiBase}/flow/reset`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ confirm: "reset" }),
      });
      setResetDialogOpen(false);
      navigate("./welcome.html");
      return true;
    } catch (err) {
      const msg = err?.rawMessage || (err instanceof Error ? err.message : String(err));
      setResetDialogError(msg);
      return false;
    } finally {
      state.resetting = false;
      pageLoader.stop();
      setButtonLoading(el.resetConfirmBtn, false);
      if (el.resetCancelBtn) el.resetCancelBtn.disabled = false;
    }
  }

  // Menu -> "Connect my browser" (card t_67ea0d28): a single-use ticket (valid 30 s), the node address, the extension download,
  // and the tabs the owner attached (polled while the dialog is open).
  const browserUi = { open: false, expiresAt: 0, tick: null, poll: null, seq: 0 };
  const everySecond = opts.setInterval ?? (typeof setInterval === "function" ? setInterval : null);
  const stopEvery = opts.clearInterval ?? (typeof clearInterval === "function" ? clearInterval : null);
  function setBrowserError(text) {
    if (!el.browserError) return;
    el.browserError.textContent = text || "";
    el.browserError.hidden = !text;
  }
  function renderBrowserTimer() {
    if (!el.browserTimer) return;
    const left = Math.max(0, Math.ceil((browserUi.expiresAt - nowMs()) / 1000));
    el.browserTimer.textContent = left > 0 ? `valid for ${left} s` : "expired: choose New ticket";
    if (left <= 0 && el.browserTicket) el.browserTicket.textContent = "—";
  }
  function renderBrowserStatus(status) {
    const tabs = Array.isArray(status?.tabs) ? status.tabs : [];
    renderExtUpdateBanner(doc, el.extUpdateBanner, status);
    if (el.browserStatus) {
      el.browserStatus.textContent = status?.connected
        ? `Connected${status.browser ? ` (${status.browser})` : ""}: ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"} attached.`
        : "Waiting for the extension.";
    }
    if (el.browserTabs) {
      el.browserTabs.textContent = "";
      for (const t of tabs) {
        const li = doc.createElement("li");
        li.textContent = `${t.title || t.app || t.pane_id} · ${t.url || ""}`;
        el.browserTabs.append(li);
      }
    }
  }
  async function pollBrowserStatus(force = false) {
    if (!doFetch || (!force && !browserUi.open) || doc.visibilityState === "hidden") return;
    try {
      renderBrowserStatus(await apiJson(doFetch, `${apiBase}/browser/status`, { headers: { Accept: "application/json" } }));
    } catch {
      // the next poll tries again
    }
  }
  async function newBrowserTicket() {
    if (!doFetch) return false;
    const seq = ++browserUi.seq;
    setBrowserError("");
    try {
      const t = await apiJson(doFetch, `${apiBase}/browser/ticket`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      if (seq !== browserUi.seq) return false;
      if (el.browserTicket) el.browserTicket.textContent = t.ticket;
      if (el.browserAddress) el.browserAddress.textContent = (t.address && !/^https?:\/\/canvas\/?$/i.test(t.address) ? t.address : (typeof location !== "undefined" ? location.origin : ""));
      if (el.browserDownload && t.download) el.browserDownload.href = t.download;
      browserUi.expiresAt = nowMs() + (Number(t.ttl_s) || 30) * 1000;
      renderBrowserTimer();
      return true;
    } catch (err) {
      setBrowserError(err?.rawMessage || (err instanceof Error ? err.message : String(err)));
      return false;
    }
  }
  function setBrowserDialogOpen(open) {
    browserUi.open = Boolean(open);
    if (el.browserBackdrop) el.browserBackdrop.hidden = !browserUi.open;
    if (browserUi.tick !== null) stopEvery?.(browserUi.tick);
    if (browserUi.poll !== null) stopEvery?.(browserUi.poll);
    browserUi.tick = browserUi.poll = null;
    if (!browserUi.open) {
      browserUi.seq++;
      setBrowserError("");
      return;
    }
    void newBrowserTicket();
    void pollBrowserStatus();
    if (everySecond) {
      browserUi.tick = everySecond(renderBrowserTimer, 1000);
      browserUi.poll = everySecond(() => void pollBrowserStatus(), 3000);
      browserUi.tick?.unref?.();
      browserUi.poll?.unref?.();
    }
  }
  el.menuConnectBrowserBtn?.addEventListener("click", () => {
    setMenuOpen(false);
    setBrowserDialogOpen(true);
  });
  el.browserNewBtn?.addEventListener("click", () => void newBrowserTicket());
  el.browserCloseBtn?.addEventListener("click", () => setBrowserDialogOpen(false));
  el.browserBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === el.browserBackdrop) setBrowserDialogOpen(false);
  });

  setMenuOpen(false);
  setResetDialogOpen(false);

  function showEmptyCanvas(frame, emptyEl) {
    frame.hidden = true;
    frame.removeAttribute?.("src");
    if ("src" in frame) frame.src = "";
    if (frame.style) frame.style.height = "";
    emptyEl.textContent = EMPTY_PANE_TEXT;
    emptyEl.hidden = false;
  }

  /** The pane the canvas shows right now, for Agent Chat: [{node, pane_id, app?}] (card t_9ecd4077; one canvas since R180 item 6). */
  function canvasPanes() {
    const seen = new Set();
    const out = [];
    for (const picker of [el.panePickerMain]) {
      const key = picker?.value || "";
      if (!key || seen.has(key)) continue;
      seen.add(key);
      const [node, paneId] = key.split("\0");
      if (!node || !paneId) continue;
      const row = findPaneByKey(key);
      const app = row?.app || row?.origin || "";
      out.push({ node, pane_id: paneId, ...(app ? { app: String(app) } : {}) });
    }
    return out;
  }

  const PLAN_COLUMNS = [
    ["needs_you", "Needs you"],
    ["in_progress", "In progress"],
    ["assigned", "Assigned"],
    ["todo", "To do"],
    ["blocked", "Blocked"],
    ["done", "Done"],
  ];

  function boardTasksWithColumn(board) {
    const cols = board?.columns && typeof board.columns === "object" ? board.columns : {};
    const rows = [];
    for (const [colKey, colLabel] of PLAN_COLUMNS) {
      const list = Array.isArray(cols[colKey]) ? cols[colKey] : [];
      for (const task of list) rows.push({ colKey, colLabel, task });
    }
    return rows;
  }

  function friendlyMachineName(nodeId) {
    if (!nodeId || typeof nodeId !== "string") return "";
    return state.machineNames[nodeId] || state.minionNodes[nodeId]?.name || "";
  }

  function renderCanvasTasks(container, board) {
    if (!container) return;
    const rows = boardTasksWithColumn(board);
    if (rows.length === 0) {
      const p = doc.createElement("p");
      p.className = "canvas-view-empty";
      p.textContent = state.selectedId ? "No assigned tasks for this mission yet." : "Pick a mission to see its tasks.";
      container.replaceChildren(p);
      return;
    }
    const list = doc.createElement("ul");
    list.className = "canvas-tasks-list";
    for (const { colKey, colLabel, task } of rows) {
      const li = doc.createElement("li");
      li.className = "canvas-task-item";
      const head = doc.createElement("div");
      head.className = "canvas-task-head";
      const title = doc.createElement("span");
      title.className = "canvas-task-title";
      title.textContent = task?.title || "Task";
      const badge = doc.createElement("span");
      badge.className = `status-pill state-${colKey}`;
      badge.textContent = colLabel;
      head.append(title, badge);
      li.append(head);
      const who = friendlyMachineName(task?.minion);
      const steps = Array.isArray(task?.steps) ? task.steps : [];
      const metaParts = [];
      if (who) metaParts.push(who);
      if (steps.length > 0) metaParts.push(`${steps.length} step${steps.length === 1 ? "" : "s"}`);
      if (metaParts.length > 0) {
        const meta = doc.createElement("p");
        meta.className = "canvas-task-meta";
        meta.textContent = metaParts.join(" · ");
        li.append(meta);
      }
      list.append(li);
    }
    container.replaceChildren(list);
  }

  function renderCanvasPlan(container, board) {
    if (!container) return;
    const cols = board?.columns && typeof board.columns === "object" ? board.columns : {};
    const sections = [];
    for (const [colKey, colLabel] of PLAN_COLUMNS) {
      const items = Array.isArray(cols[colKey]) ? cols[colKey] : [];
      if (items.length === 0) continue;
      const sec = doc.createElement("section");
      sec.className = "canvas-plan-col";
      const h = doc.createElement("h3");
      h.className = "canvas-plan-col-title";
      h.textContent = `${colLabel} (${items.length})`;
      sec.append(h);
      const ul = doc.createElement("ul");
      ul.className = "canvas-plan-list";
      for (const task of items) {
        const li = doc.createElement("li");
        li.className = "canvas-plan-item";
        const title = doc.createElement("div");
        title.className = "canvas-plan-item-title";
        const who = friendlyMachineName(task?.minion);
        title.textContent = who ? `${task?.title || "Task"} — ${who}` : (task?.title || "Task");
        li.append(title);
        const steps = Array.isArray(task?.steps) ? task.steps : [];
        if (steps.length > 0) {
          const ol = doc.createElement("ol");
          ol.className = "canvas-plan-steps";
          steps.forEach((step, idx) => {
            const stepLi = doc.createElement("li");
            stepLi.className = "canvas-plan-step";
            stepLi.textContent = step?.line || (step?.instruction ? `Step ${step.step_no ?? idx + 1}: ${step.instruction}` : `Step ${idx + 1}`);
            ol.append(stepLi);
          });
          li.append(ol);
        }
        ul.append(li);
      }
      sec.append(ul);
      sections.push(sec);
    }
    if (sections.length === 0) {
      const p = doc.createElement("p");
      p.className = "canvas-view-empty";
      p.textContent = state.selectedId ? "No plan steps for this mission yet." : "Pick a mission to see its plan.";
      container.replaceChildren(p);
      return;
    }
    container.replaceChildren(...sections);
  }

  function renderNowFeed() {
    if (!el.nowMain) return;
    const isStopped = Boolean(stopHandle?.controller?.state?.()?.stopped) || Boolean(doc.body?.classList?.contains?.("fleet-stopped"));
    el.nowMain.textContent = formatCanvasNowLine({
      stopped: isStopped,
      board: state.board,
      machines: state.machines,
    });
  }

  function setSourceListOpen(open, { focus = false } = {}) {
    state.sourceListOpen = Boolean(open);
    if (el.sourceList) el.sourceList.hidden = !state.sourceListOpen;
    if (el.sourceBtn) {
      el.sourceBtn.setAttribute("aria-expanded", String(state.sourceListOpen));
      el.sourceBtn.classList?.toggle?.("is-open", state.sourceListOpen);
      if (!state.sourceListOpen && focus) el.sourceBtn.focus?.();
    }
    if (state.sourceListOpen) {
      const selected = el.sourceList?.querySelector?.('[aria-selected="true"]');
      (selected || el.sourceList)?.focus?.();
    }
  }

  function syncSourcePickerSelection(key) {
    if (el.sourceLabel) {
      const info = sourceItemByKey.get(key);
      el.sourceLabel.textContent = info?.displayLabel || "No pane";
      if (el.sourceBtn) el.sourceBtn.title = info?.displayLabel || "No pane";
    }
    if (el.sourceList) {
      for (const opt of el.sourceList.querySelectorAll?.('[role="option"]') ?? []) {
        const optKey = opt.dataset?.key ?? opt.getAttribute?.("data-key") ?? "";
        opt.setAttribute("aria-selected", optKey === key ? "true" : "false");
      }
    }
  }

  async function applyCanvasChoice(slot, picker, frame, emptyEl, key, keep = false) {
    if (picker) picker.value = key;
    syncSourcePickerSelection(key);
    syncNoMission(key);
    const parsed = parseCanvasSourceKey(key);
    // R180: a tab whose add-on is older than Kheira says so inside the canvas (its picture may stop moving)
    renderExtOlderNotice(el.extNoteMain, parsed.kind === "pane" ? findPaneByKey(key) : null, state.extCurrent);
    openAppHandles[slot]?.setClosable(parsed.kind === "pane");

    if (parsed.kind === "terminal" || parsed.kind === "tasks" || parsed.kind === "plan") {
      ++probeSeq[slot];
      shotViews[slot]?.stop();
      if (frame) {
        frame.hidden = true;
        frame.removeAttribute?.("src");
        if ("src" in frame) frame.src = "";
      }
      if (el.shotMain) el.shotMain.hidden = true;
      if (el.shotNoteMain) el.shotNoteMain.hidden = true;
      if (emptyEl) emptyEl.hidden = true;
      if (el.agentNoteMain) el.agentNoteMain.hidden = true;
      if (el.terminalSlot) el.terminalSlot.hidden = parsed.kind !== "terminal";
      if (el.tasksMain) {
        el.tasksMain.hidden = parsed.kind !== "tasks";
        if (parsed.kind === "tasks") renderCanvasTasks(el.tasksMain, state.board);
      }
      if (el.planMain) {
        el.planMain.hidden = parsed.kind !== "plan";
        if (parsed.kind === "plan") renderCanvasPlan(el.planMain, state.board);
      }
      shownKey[slot] = key;
      if (parsed.kind === "terminal") {
        pendingTerminalNode = parsed.nodeId || "";
        if (pendingTerminalNode) terminalHandle?.setNode?.(pendingTerminalNode);
        if (!keep) void terminalHandle?.refresh?.();
      }
      return;
    }

    if (el.terminalSlot) el.terminalSlot.hidden = true;
    if (el.tasksMain) el.tasksMain.hidden = true;
    if (el.planMain) el.planMain.hidden = true;

    if (!frame || !emptyEl) return;
    // a poll that changed nothing for this slot must not reload its app
    if (keep && key && shownKey[slot] === key) return;
    shownKey[slot] = "";
    const seq = ++probeSeq[slot];
    shotViews[slot]?.stop();
    showEmptyCanvas(frame, emptyEl);
    if (!key) return;

    // R51: a pane that is only on a minion (an agent's) is watched as a live picture, read-only
    if (shotViews[slot] && isMinionOnly(key)) {
      const [node, pane] = key.split("\0");
      emptyEl.hidden = true;
      shownKey[slot] = key;
      shotViews[slot].start(node, pane);
      return;
    }

    const src = embedCanvasHref(key, state.ownerPanes.find((p) => paneOptionKey(p) === key)?.nav_error || "");
    const probeFetch = doFetch;
    if (!probeFetch) return;

    try {
      const res = await probeFetch(src, { headers: { Accept: "text/html" } });
      if (seq !== probeSeq[slot] || !res?.ok) return;
      frame.setAttribute?.("src", src);
      frame.src = src;
      frame.hidden = false;
      emptyEl.hidden = true;
      shownKey[slot] = key;
    } catch {
      if (seq === probeSeq[slot]) showEmptyCanvas(frame, emptyEl);
    }
  }

  let staleWrap = null;
  function ensureStaleWrap() {
    if (staleWrap) return staleWrap;
    const existing = doc.getElementById("stale-panes-main");
    if (existing) {
      staleWrap = existing;
      return staleWrap;
    }
    const canvasMain = doc.getElementById("canvas-main") || el.panePickerMain?.closest?.(".canvas-panel") || el.panePickerMain?.parentNode;
    if (!canvasMain) return null;
    staleWrap = doc.createElement("div");
    staleWrap.id = "stale-panes-main";
    staleWrap.className = "stale-panes";
    staleWrap.hidden = true;
    const header = canvasMain.querySelector?.(".panel-header");
    if (header && header.parentNode === canvasMain && typeof canvasMain.insertBefore === "function") {
      canvasMain.insertBefore(staleWrap, header.nextSibling ?? null);
    } else {
      canvasMain.appendChild(staleWrap);
    }
    return staleWrap;
  }

  async function closeStalePane(pane) {
    const key = paneOptionKey(pane);
    if (!key) return;
    if (doFetch && !state.sampleMode) {
      try {
        await postCloseApp(doFetch, apiBase, state.selectedId || NO_MISSION_APP_ID, { node_id: pane.node_id || pane.minion, pane_id: pane.pane_id });
      } catch (err) {
        setFeedback(`Closed here; the machine said: ${err?.message ?? err}`);
      }
    }
    state.panes = state.panes.filter((p) => paneOptionKey(p) !== key);
    state.agentPanes = state.agentPanes.filter((p) => paneOptionKey(p) !== key);
    state.minionPanes = state.minionPanes.filter((p) => paneOptionKey(p) !== key);
    for (const sl of ["main"]) {
      if (state.serverSlots[sl] === key) {
        if (!(await postCanvas({ op: "slot", slot: sl, key: "" }))) {
          writeStorage(storage, paneStorageKey(state.selectedId, sl), "__none__");
        } else {
          state.serverSlots = { ...state.serverSlots, [sl]: "" };
        }
      }
    }
    await renderPanePickers();
  }

  function renderStalePanes(allPanes, labelOpts) {
    const wrap = ensureStaleWrap();
    if (!wrap) return;
    const seen = new Set();
    const stale = [];
    for (const p of allPanes) {
      const k = paneOptionKey(p);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      if (isStaleMissionPane(p, { missions: state.missions, ownerPanes: state.ownerPanes })) stale.push(p);
    }
    if (!stale.length) {
      wrap.hidden = true;
      wrap.replaceChildren();
      return;
    }
    wrap.hidden = false;
    wrap.replaceChildren(...stale.map((pane) => {
      const row = doc.createElement("div");
      row.className = "stale-pane-row";
      const label = doc.createElement("span");
      label.className = "stale-pane-label";
      const text = formatPaneLabel(pane, labelOpts);
      label.textContent = text;
      const btn = doc.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-small stale-pane-close";
      btn.textContent = "Close";
      btn.title = "Close stale pane";
      btn.setAttribute("aria-label", `Close ${text}`);
      btn.addEventListener("click", () => {
        btn.disabled = true;
        void closeStalePane(pane);
      });
      row.append(label, btn);
      return row;
    }));
  }

  async function renderPanePickers({ keep = false } = {}) {
    const livePaneIds = new Set(
      [...state.panes, ...state.ownerPanes, ...state.agentPanes, ...state.minionPanes]
        .map((p) => p?.pane_id)
        .filter(Boolean),
    );
    const boardPanes = filterPanelPanes({
      board: state.board,
      panes: state.panes,
      surface: "overlord_panel",
    }).filter((p) => livePaneIds.has(p.pane_id));
    // the owner's own apps are not on the board: add them (once) so they show in both pickers
    const have = new Set(boardPanes.map(paneOptionKey));
    // the owner's apps and the apps any agent opened (chat helper, task agents) join the board's panes, once each
    const livePanes = [...boardPanes];
    for (const p of [...state.ownerPanes, ...state.agentPanes]) {
      if (!have.has(paneOptionKey(p))) {
        have.add(paneOptionKey(p));
        livePanes.push(p);
      }
    }

    // R51: the panes open on each minion, grouped under the minion's name ("effibit01 - Orders console")
    const minionGroups = new Map();
    for (const p of state.minionPanes) {
      if (have.has(paneOptionKey(p))) continue;
      const list = minionGroups.get(p.node_id) ?? [];
      list.push(p);
      minionGroups.set(p.node_id, list);
    }
    const minionName = (node) => state.minionNodes[node]?.name || minionGroups.get(node)?.[0]?.node_name || node;

    // R180: each entry names its machine and "agent is here" / "owner tab" / its session; two entries never read the same
    const machineOf = (pane) => {
      const node = pane?.node_id || pane?.minion || "";
      return state.machineNames[node] || state.minionNodes[node]?.name || pane?.node_name || "";
    };
    const labelOpts = { missionName: (id) => state.missions.find((m) => m.mission_id === id)?.objective || "", machine: machineOf, agentKey: state.agentPaneKey };
    const labelOf = new Map();
    const seenLabels = new Map();
    for (const pane of [...livePanes, ...[...minionGroups.values()].flat()]) {
      const text = formatPaneLabel(pane, labelOpts);
      seenLabels.set(text, (seenLabels.get(text) ?? 0) + 1);
      labelOf.set(paneOptionKey(pane), text);
    }
    const entryText = (pane) => {
      const text = labelOf.get(paneOptionKey(pane)) ?? formatPaneLabel(pane, labelOpts);
      return (seenLabels.get(text) ?? 0) > 1 ? `${text} · ${String(pane.pane_id).slice(-6)}` : text;
    };
    const populate = (picker) => {
      if (!picker) return;
      picker.textContent = "";
      const noneOpt = doc.createElement("option");
      noneOpt.value = "";
      noneOpt.textContent = "No pane";
      picker.appendChild(noneOpt);
      for (const pane of livePanes) {
        const opt = doc.createElement("option");
        opt.value = paneOptionKey(pane);
        opt.textContent = entryText(pane);
        picker.appendChild(opt);
      }
      for (const [node, rows] of minionGroups) {
        const group = doc.createElement("optgroup");
        const name = minionName(node);
        group.label = state.minionNodes[node]?.online === false ? `${name} (offline)` : name;
        for (const pane of rows) {
          const opt = doc.createElement("option");
          opt.value = paneOptionKey(pane);
          opt.textContent = entryText(pane);
          group.appendChild(opt);
        }
        picker.appendChild(group);
      }
    };

    const allKnownPanes = [...livePanes, ...[...minionGroups.values()].flat()];
    const allSourcePanes = [...allKnownPanes];
    const sourcePaneSeen = new Set(allSourcePanes.map(paneOptionKey));
    for (const pane of [...state.panes, ...state.ownerPanes, ...state.agentPanes, ...state.minionPanes]) {
      const k = paneOptionKey(pane);
      if (k && !sourcePaneSeen.has(k)) {
        sourcePaneSeen.add(k);
        allSourcePanes.push(pane);
      }
    }

    let sourceGroups = [];
    if (el.sourceList) {
      const taskRows = boardTasksWithColumn(state.board);
      const planStepsCount = taskRows.reduce((n, r) => n + (Array.isArray(r.task?.steps) ? r.task.steps.length : 0), 0);
      const planBadge = planStepsCount > 0 ? `${planStepsCount} step${planStepsCount === 1 ? "" : "s"}` : "";
      sourceGroups = buildCanvasSourceGroups({
        machines: state.machines,
        panes: allSourcePanes,
        labelForPane: (p) => entryText(p),
        taskCount: taskRows.length,
        planBadge,
        includePlan: true,
      });

      sourceItemByKey.clear();
      const groupNodes = [];
      for (const group of sourceGroups) {
        const groupEl = doc.createElement("div");
        groupEl.className = "canvas-source-group";
        groupEl.setAttribute("role", "group");
        groupEl.setAttribute("aria-label", group.label);

        const headEl = doc.createElement("div");
        headEl.className = "canvas-source-group-label";
        headEl.setAttribute("role", "presentation");
        headEl.textContent = group.label;
        groupEl.append(headEl);

        for (const item of group.items) {
          sourceItemByKey.set(item.key, {
            ...item,
            groupLabel: group.label,
            displayLabel: item.kind === "terminal" ? `${group.label} · ${item.label}` : item.label,
          });
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "canvas-source-item";
          btn.setAttribute("role", "option");
          btn.setAttribute("data-key", item.key);
          if (btn.dataset) btn.dataset.key = item.key;
          btn.setAttribute("aria-selected", "false");

          const lbl = doc.createElement("span");
          lbl.className = "canvas-source-item-label";
          lbl.textContent = item.label;
          btn.append(lbl);

          if (item.badge) {
            const badgeEl = doc.createElement("span");
            badgeEl.className = "canvas-source-badge";
            badgeEl.textContent = item.badge;
            btn.append(badgeEl);
          }

          btn.addEventListener("click", () => {
            setSourceListOpen(false);
            commitSourceChoice("main", item.key, el.panePickerMain, el.frameMain, el.emptyMain);
          });
          groupEl.append(btn);
        }
        // R205-G: list the open missions running on this machine; clicking one opens its mission chat.
        const nodeMissions = group.nodeId
          ? missionsForMachine(group.nodeId, {
              machines: state.machines,
              missions: state.missions,
              minionPanes: state.minionPanes,
              board: state.board,
            })
          : [];
        for (const m of nodeMissions) {
          const btn = doc.createElement("button");
          btn.type = "button";
          btn.className = "canvas-source-item canvas-source-mission";
          btn.setAttribute("data-mission-id", m.mission_id);
          btn.setAttribute("data-node-id", group.nodeId);
          if (btn.dataset) {
            btn.dataset.missionId = m.mission_id;
            btn.dataset.nodeId = group.nodeId;
          }
          btn.title = `Open mission chat: ${missionFullName(m)}`;

          const lbl = doc.createElement("span");
          lbl.className = "canvas-source-item-label";
          lbl.textContent = `Mission: ${missionLabel(m)}`;
          btn.append(lbl);

          const badgeEl = doc.createElement("span");
          badgeEl.className = "canvas-source-badge";
          badgeEl.textContent = missionRowPill(m);
          btn.append(badgeEl);

          btn.addEventListener("click", () => {
            setSourceListOpen(false);
            void chooseMission(m.mission_id, "picker", { readOnly: !isOpenMission(m) });
          });
          groupEl.append(btn);
        }
        groupNodes.push(groupEl);
      }
      el.sourceList.replaceChildren(...groupNodes);

      if (el.panePickerMain) {
        el.panePickerMain.textContent = "";
        const noneOpt = doc.createElement("option");
        noneOpt.value = "";
        noneOpt.textContent = "No pane";
        el.panePickerMain.appendChild(noneOpt);
        for (const group of sourceGroups) {
          for (const item of group.items) {
            const opt = doc.createElement("option");
            opt.value = item.key;
            opt.textContent = item.kind === "terminal" ? `${group.label} · ${item.label}` : item.label;
            el.panePickerMain.appendChild(opt);
          }
        }
      }
    } else {
      populate(el.panePickerMain);
    }

    renderStalePanes(allKnownPanes, labelOpts);

    if (agentMissionId !== state.selectedId) {
      agentMissionId = state.selectedId;
      seededAgentPanes = false;
      seenAgentKeys.clear();
      autoAgentKey.main = "";
      lastServerSlots = { main: undefined };
    }
    for (const sl of ["main"]) {
      if (state.serverSlots[sl] !== lastServerSlots[sl]) {
        lastServerSlots[sl] = state.serverSlots[sl];
        autoAgentKey[sl] = "";
      }
    }

    const keys = livePanes.map(paneOptionKey);
    const minionKeys = [...minionGroups.values()].flat().map(paneOptionKey);
    const hasPaneKey = (k) => Boolean(k) && (keys.includes(k) || minionKeys.includes(k));
    const hasSourceKey = (k) => hasPaneKey(k) || (Boolean(el.sourceList) && sourceItemByKey.has(k));
    if (autoAgentKey.main && !hasPaneKey(autoAgentKey.main)) autoAgentKey.main = "";

    // R44: the slots come from the main machine; the browser's own memory is only the fallback when it cannot be read
    const fromServer = (slot) => (state.serverSlots[slot] === undefined ? null : state.serverSlots[slot] === "" ? "__none__" : state.serverSlots[slot]);
    const savedMain = state.canvasServer ? fromServer("main") : readStorage(storage, paneStorageKey(state.selectedId, "main"));
    // R180: the main machine moved the canvas to a pane of another machine the page has not listed yet: read that machine's panes now
    // (not on the next slow list poll), so the canvas shows the agent's pane at once
    if (savedMain && savedMain !== "__none__" && !hasSourceKey(savedMain) && !askedPaneLists.has(savedMain)) {
      askedPaneLists.add(savedMain);
      void loadMinionPanes(true).then((changed) => (changed ? renderPanePickers({ keep: true }) : undefined)).catch(() => {});
    }

    // D34: nothing chosen yet and a minion has a pane its agent uses or a tab the owner attached: show it by itself,
    // the most recently active first (kept while it stays valid, so the picture does not jump), and the owner can still pick another
    const autoKeys = state.minionPanes
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => !have.has(paneOptionKey(p)) && state.minionNodes[p.node_id]?.online !== false)
      .sort((a, b) => (Date.parse(b.p.active_at || "") || 0) - (Date.parse(a.p.active_at || "") || 0) || b.i - a.i)
      .map(({ p }) => paneOptionKey(p));
    const staying = (slot) => (autoKeys.includes(shownKey[slot]) ? shownKey[slot] : "");
    const autoMain = staying("main") || autoKeys[0] || "";
    const defaultMain = keys[0] ?? autoMain;

    // R180 part A: while the owner's pick holds, nothing switches the canvas by itself (not a new step, not the agent moving)
    if (state.canvasServer && state.ownerPick) autoAgentKey.main = "";
    let mainKey = autoAgentKey.main ||
      (savedMain === "__none__" ? "" : savedMain ? (hasSourceKey(savedMain) ? savedMain : "") : defaultMain);

    // D78: any pane an agent opens (source mission_task or agent) is put on the canvas when it is empty or shows the same app;
    // otherwise it is listed in the picker (R180 item 6: no second canvas to spill into; the server moves the canvas to the pane the agent acts in).
    const allAgentPanes = allKnownPanes.filter((p) => isAgentOpenedPane(p, state.agentPaneKey));
    const newAgentPanes = [];
    if (!seededAgentPanes) {
      seededAgentPanes = true;
      for (const p of allAgentPanes) seenAgentKeys.add(paneOptionKey(p));
    } else {
      for (const p of allAgentPanes) {
        const k = paneOptionKey(p);
        if (k && !seenAgentKeys.has(k)) {
          seenAgentKeys.add(k);
          newAgentPanes.push(p);
        }
      }
    }
    const findPaneByKey = (k) => (k ? allKnownPanes.find((p) => paneOptionKey(p) === k) ?? null : null);
    const ownerPickHolds = state.canvasServer && state.ownerPick;
    for (const p of newAgentPanes) {
      const k = paneOptionKey(p);
      if (!ownerPickHolds && (!mainKey || sameAppPane(findPaneByKey(mainKey), p))) {
        mainKey = k;
        autoAgentKey.main = k;
      }
    }

    // R180 part A: the canvas shows the owner's pick, not the agent's pane: a small plain line says where the agent works
    const agentPane = state.agentPaneKey ? allKnownPanes.find((p) => isAgentHere(p, state.agentPaneKey)) ?? null : null;
    renderAgentNote(el.agentNoteMain, agentPane && !isAgentHere(findPaneByKey(mainKey), state.agentPaneKey) ? entryText(agentPane) : "");

    renderNowFeed();
    await applyCanvasChoice("main", el.panePickerMain, el.frameMain, el.emptyMain, mainKey, keep);
  }

  function renderAgentNote(noteEl, label) {
    if (!noteEl) return;
    noteEl.textContent = label ? `The agent is working in ${label}` : "";
    noteEl.hidden = !label;
  }

  /** R198-B1: one option of the mission list. */
  function pickerOption(value, text, title = "") {
    const opt = doc.createElement("option");
    opt.value = value;
    opt.textContent = text;
    if (title) opt.title = title;
    return opt;
  }

  /**
   * R198-B1: the mission list. "No mission" (R138), the open missions (and the shown one), each as "<name> · <state>" with the whole
   * name as its tooltip (never the id); then "Show done and archived missions" and "+ New mission" as the list's last rows
   * (Refresh and the page-level archived checkbox are gone: the list reads the missions again when that row is picked).
   */
  function renderMissionPicker() {
    if (!el.missionPicker) return;
    if (pickerIsButton()) return renderMissionButton();
    el.missionPicker.textContent = "";
    const list = pickerMissions(visibleMissions(), { selectedId: state.selectedId, showClosed: state.showArchived });
    const none = pickerOption("", "No mission");
    if (!state.selectedId) none.selected = true;
    el.missionPicker.appendChild(none);
    for (const m of list) {
      const closedWord = m.archived ? " · archived" : "";
      const opt = pickerOption(m.mission_id, `${missionLabel(m)} · ${missionStateWord(m.state)}${closedWord}`, missionFullName(m));
      if (m.mission_id === state.selectedId) opt.selected = true;
      el.missionPicker.appendChild(opt);
    }
    if (!state.sampleMode) {
      el.missionPicker.appendChild(
        pickerOption(PICKER_ARCHIVED_ROW, state.showArchived ? "Hide done and archived missions" : "Show done and archived missions"),
      );
      el.missionPicker.appendChild(pickerOption(PICKER_NEW_ROW, "+ New mission", "Set up a new mission"));
    }
    el.missionPicker.value = state.selectedId;
    // long names are cut in the closed list (max ~280 px, operate.css); the whole name is the tooltip
    const shown = state.selectedMission ? missionFullName(state.selectedMission) : "No mission";
    el.missionPicker.setAttribute?.("title", `Mission: ${shown}`);
  }

  // ---- R198-C1 (r198-spec.md 3b "Selector"): the mission title is a button; its list is a listbox ----
  // A page built before R198-C1 (a <select id="mission-picker">) keeps the option list above.
  function pickerIsButton() {
    return el.missionPicker?.tagName === "BUTTON";
  }

  /** The list's rows: open missions (and the shown one), "Show done and archived missions" with the closed ones under it, "+ New mission". */
  function missionListRows() {
    const all = visibleMissions();
    const open = all.filter((m) => isOpenMission(m) || (m.mission_id === state.selectedId && !state.showArchived));
    const out = open.map((m) => ({ kind: "mission", mission: m }));
    if (state.sampleMode) return out;
    if (state.missions.length > 0 || state.showArchived) {
      out.push({ kind: "archived" });
      if (state.showArchived) for (const m of all.filter((x) => !isOpenMission(x))) out.push({ kind: "mission", mission: m, closed: true });
    }
    out.push({ kind: "new" });
    return out;
  }

  let listRows = [];
  function renderMissionButton() {
    const shown = state.selectedMission;
    const name = shown ? missionLabel(shown) : "No mission";
    if (el.missionSelectName) el.missionSelectName.textContent = name;
    el.missionPicker.value = state.selectedId;
    if (el.missionPicker.dataset) el.missionPicker.dataset.missionName = shown ? name : "";
    el.missionPicker.setAttribute("title", `Mission: ${shown ? missionFullName(shown) : "No mission"}. Pick a mission: it shows on this page and its chat opens in Talk to.`);
    if (!el.missionList) return;
    listRows = missionListRows();
    const nodes = listRows.map((r, i) => {
      const row = doc.createElement("div");
      row.id = `mission-opt-${i}`;
      row.setAttribute("role", "option");
      if (r.kind === "mission") {
        const m = r.mission;
        const current = m.mission_id === state.selectedId;
        row.className = `mission-row${r.closed ? " mission-row-closed" : ""}${current ? " is-current" : ""}`;
        row.setAttribute("aria-selected", current ? "true" : "false");
        row.setAttribute("title", missionFullName(m));
        const text = doc.createElement("span");
        text.className = "mission-row-text";
        const nm = doc.createElement("span");
        nm.className = "mission-row-name";
        nm.textContent = missionLabel(m);
        const detail = doc.createElement("span");
        detail.className = "mission-row-detail";
        detail.textContent = missionRowDetail(m) || missionStateWord(m.state);
        text.append(nm, detail);
        const pill = doc.createElement("span");
        pill.className = `mission-row-pill pill-${missionRowPill(m)}`;
        pill.textContent = missionRowPill(m);
        row.append(text, pill);
      } else {
        row.className = r.kind === "archived" ? `mission-row-action mission-row-archived${state.showArchived ? " is-on" : ""}` : "mission-row-action mission-row-new";
        row.setAttribute("aria-selected", "false");
        if (r.kind === "archived") row.setAttribute("aria-expanded", state.showArchived ? "true" : "false");
        row.textContent = r.kind === "archived" ? (state.showArchived ? "Hide done and archived missions" : "Show done and archived missions") : "+ New mission";
      }
      row.addEventListener("click", (ev) => {
        ev?.preventDefault?.();
        // the list may be drawn again under the pointer (Show / Hide archived): this click is never an outside click
        ev?.stopPropagation?.();
        void pickListRow(i);
      });
      return row;
    });
    el.missionList.replaceChildren(...nodes);
    if (state.listOpen) setListActive(Math.min(Math.max(state.listActive, 0), listRows.length - 1));
  }

  function setListActive(i) {
    state.listActive = i;
    const rowsNow = el.missionList?.children ?? [];
    for (let k = 0; k < rowsNow.length; k++) rowsNow[k].classList?.toggle?.("is-active", k === i);
    const row = rowsNow[i];
    el.missionList?.setAttribute("aria-activedescendant", row ? row.id : "");
    row?.scrollIntoView?.({ block: "nearest" });
  }

  function setListOpen(open, { focus = true } = {}) {
    if (!el.missionList || !pickerIsButton()) return;
    state.listOpen = open;
    el.missionList.hidden = !open;
    el.missionPicker.setAttribute("aria-expanded", open ? "true" : "false");
    el.missionPicker.classList?.toggle?.("is-open", open);
    if (open) {
      renderMissionButton();
      const current = listRows.findIndex((r) => r.kind === "mission" && r.mission.mission_id === state.selectedId);
      setListActive(current >= 0 ? current : 0);
      if (focus) el.missionList.focus?.();
    } else {
      el.missionList.setAttribute("aria-activedescendant", "");
      if (focus) el.missionPicker.focus?.();
    }
  }

  /** A row of the list was picked (click, Enter or Space). */
  async function pickListRow(i) {
    const r = listRows[i];
    if (!r) return;
    if (r.kind === "new") {
      // 3b row 5: the setup page; its chat has no mission (the Overlord's)
      setListOpen(false);
      navigate(NEW_MISSION_HREF);
      return;
    }
    if (r.kind === "archived") {
      await toggleArchived(i);
      return;
    }
    setListOpen(false);
    // done and archived missions open the page read-only and never move Talk to (they have no chat there)
    await chooseMission(r.mission.mission_id, "picker", { readOnly: !isOpenMission(r.mission) });
  }

  /** "Show done and archived missions": the closed ones expand in place (read once with include_archived); the list stays open. */
  async function toggleArchived(i) {
    state.showArchived = !state.showArchived;
    if (state.showArchived && doFetch && !state.sampleMode) {
      try {
        const data = await apiJson(doFetch, `${apiBase}/missions?include_archived=1`, { headers: { Accept: "application/json" } });
        if (Array.isArray(data?.missions)) state.missions = data.missions;
      } catch {
        /* the open ones stay listed */
      }
    }
    state.listActive = i;
    renderMissionButton();
  }

  function onPickerKeyDown(ev) {
    if (!["Enter", " ", "Spacebar", "ArrowDown", "ArrowUp"].includes(ev?.key)) return;
    ev.preventDefault?.();
    setListOpen(true);
  }

  function onListKeyDown(ev) {
    const key = ev?.key ?? "";
    const n = listRows.length;
    if (!n) return;
    const move = (to) => {
      ev.preventDefault?.();
      setListActive(((to % n) + n) % n);
    };
    if (key === "ArrowDown") return move(state.listActive + 1);
    if (key === "ArrowUp") return move(state.listActive - 1);
    if (key === "Home") return move(0);
    if (key === "End") return move(n - 1);
    if (key === "Enter" || key === " " || key === "Spacebar") {
      ev.preventDefault?.();
      void pickListRow(state.listActive);
      return;
    }
    if (key === "Escape") {
      ev.preventDefault?.();
      ev.stopPropagation?.();
      setListOpen(false);
      return;
    }
    if (key === "Tab") {
      setListOpen(false, { focus: false });
      return;
    }
    // type-ahead: the next mission whose name starts with that letter
    if (key.length === 1 && /\S/.test(key)) {
      const want = key.toLowerCase();
      for (let k = 1; k <= n; k++) {
        const idx = (state.listActive + k) % n;
        const r = listRows[idx];
        if (r.kind === "mission" && missionLabel(r.mission).toLowerCase().startsWith(want)) return move(idx);
      }
    }
  }

  /**
   * R198-C1 (r198-spec.md 3b table): THE handler that sets the page and Talk to. picker / chip / chat-words: the page switches and the chat
   * opens on that mission (a new chat panel; the mission already shown only brings its chat back). talk-to: Talk to already shows that
   * chat, so only the page follows (the chat is kept). Read-only rows (done, archived) move the page only. 'picker' and 'chip' are then
   * announced (kheira:mission-selected); the events of others are never sent again (no loop).
   */
  async function chooseMission(missionId, source, { readOnly = false } = {}) {
    const id = String(missionId || "");
    if (source === "talk-to" || readOnly) {
      if (id !== state.selectedId) await selectMission(id, { keepChat: true });
    } else if (id === state.selectedId) {
      await assistHandle?.setMission?.(id);
    } else {
      await selectMission(id);
    }
    if (source === "picker" || source === "chip") announceMission(bus, id, source);
    if (source === "chip") {
      await Promise.resolve(assistHandle?.ready).catch(() => undefined);
      scrollToApproval();
    }
  }

  /** The chip opened a waiting mission's chat: its Approve / Deny card comes into view. */
  function scrollToApproval() {
    const cards = el.assistSlot?.querySelectorAll?.(".assist-msg-approval") ?? [];
    const card = cards[cards.length - 1];
    card?.scrollIntoView?.({ block: "center" });
  }

  /** Which chat Talk to shows: "mission:<id>", "overlord" or a machine (read off its pull-down). */
  function chatShown() {
    return String(el.assistSlot?.querySelector?.(".at-select")?.value ?? "");
  }

  /**
   * 3b row 7: the shown mission was achieved (on its own) or deleted: the page moves to the next open mission (else the empty state).
   * Talk to follows only when it was on that mission's chat.
   */
  async function leaveShownMission(goneId, { gone = false } = {}) {
    if (state.selectedId !== goneId || state.leaving) return;
    state.leaving = true;
    try {
      if (gone) state.missions = state.missions.filter((m) => m.mission_id !== goneId);
      const next = state.missions.find((m) => m.mission_id !== goneId && isOpenMission(m))?.mission_id || "";
      const shownChat = chatShown();
      const chatFollows = !shownChat || shownChat === `mission:${goneId}`;
      await selectMission(next, { keepChat: !chatFollows });
      // the page's own selection changed: the chat side draws its note again (sent as the page's selector)
      announceMission(bus, next, "picker");
    } finally {
      state.leaving = false;
    }
  }

  /** R198-C1 (r198-needs-you.png): "N needs you" while missions wait for the owner; one: its chat opens; several: a short list. */
  function renderNeedsChip() {
    if (!el.needsChip) return;
    const n = state.waiting.length;
    el.needsChip.hidden = n === 0;
    el.needsChip.textContent = n === 0 ? "" : `${n} ${n === 1 ? "needs" : "need"} you`;
    el.needsChip.setAttribute("title", n === 1 ? `Open the chat of ${state.waiting[0].name}: it waits for you` : "Missions waiting for you");
    el.needsChip.setAttribute("aria-haspopup", n > 1 ? "true" : "false");
    if (n < 2) setNeedsListOpen(false);
  }

  function setNeedsListOpen(open) {
    if (!el.needsList) return;
    el.needsList.hidden = !open;
    el.needsChip?.setAttribute("aria-expanded", open ? "true" : "false");
    if (!open) return;
    el.needsList.replaceChildren(
      ...state.waiting.map((w) => {
        const b = doc.createElement("button");
        b.type = "button";
        b.className = "needs-you-row";
        b.textContent = `${w.name} · waiting for you`;
        b.addEventListener("click", () => {
          setNeedsListOpen(false);
          void chooseMission(w.missionId, "chip");
        });
        return b;
      }),
    );
  }

  /** R198-B1: the canvas shows the no-mission state while no mission is picked and no pane is on screen (r198-no-mission.png). */
  function syncNoMission(key = el.panePickerMain?.value || "") {
    if (!el.noMissionMain) return;
    el.noMissionMain.hidden = Boolean(state.selectedId) || Boolean(key) || state.sampleMode;
  }

  function mountDrawerTabs() {
    if (!el.opsTabs) return;
    el.opsTabs.textContent = "";
    const tabFetch = activeFetch();
    const tabES = activeES();
    const reg = createTabRegistry();
    reg.registerTab({ id: "alerts", label: "Alerts", surfaces: ["page"], order: 20, render: renderAlertsTab });
    reg.registerTab({ id: "audit", label: "Audit", surfaces: ["page"], order: 30, render: renderAudit });
    reg.registerTab({ id: "findings", label: "Findings", surfaces: ["page"], order: 40, render: renderFindings });
    reg.registerTab({ id: "rules", label: "Rules", surfaces: ["page"], order: 50, render: renderRules });
    drawerTabs = reg.mountTabs(
      el.opsTabs,
      "page",
      {
        missionId: state.selectedId,
        board: state.board,
        api: { base: apiBase },
        apiBase,
        fetch: tabFetch,
        EventSource: tabES,
        feed: pageFeed,
      },
      { location: loc },
    );
  }

  async function mountDynamicSlots({ keepChat = false } = {}) {
    const slotFetch = activeFetch();
    const slotES = activeES();

    const mountStage = opts.mountStageBar ?? (await loadOptionalModule("./stage-bar.mjs", "mountStageBar"));
    if (el.stageSlot) {
      if (mountStage) {
        stageHandle?.close?.();
        stageHandle = mountStage(el.stageSlot, {
          mission: state.selectedMission,
          missionId: state.selectedId,
          apiBase,
          fetch: slotFetch,
          EventSource: slotES,
        });
      }
      // R198-B1: one mode control only, the stage bar's; #mode-slot is never shown (mode.mjs mounts there for the chat's O25 words)
      if (el.modeSlot) el.modeSlot.hidden = true;
    }

    const mountTerm = opts.mountTerminal ?? (await loadOptionalModule("./terminal.mjs", "mountTerminal"));
    if (el.terminalSlot) {
      if (mountTerm) {
        terminalHandle?.close?.();
        terminalHandle = mountTerm(el.terminalSlot, {
          missionId: state.selectedId,
          apiBase,
          fetch: slotFetch,
          EventSource: slotES,
        });
        if (pendingTerminalNode) terminalHandle?.setNode?.(pendingTerminalNode);
      } else {
        renderPlaceholder(doc, el.terminalSlot, "Terminal ready in T209");
      }
    }

    const mountAssistFn = opts.mountAssist ?? (await loadOptionalModule("./assist-panel.mjs", "mountAssist"));
    if (el.assistSlot) {
      if (mountAssistFn && keepChat && assistHandle) {
        // R198-C1 (3b row 3): Talk to already shows the chat the owner picked; the page followed it, the chat stays
        assistHandle.setJudgement?.(state.judgement);
      } else if (mountAssistFn) {
        assistHandle?.close?.();
        assistHandle = mountAssistFn(el.assistSlot, {
          screen: "operate",
          missionId: state.selectedId,
          mission: state.selectedMission,
          apiBase,
          getContext: getCanvasContext,
          getCanvas: canvasPanes,
          idlePollMs: 12000,
          feed: pageFeed,
          now: nowMs,
          fetch: makeAssistFetch(slotFetch),
          onOpenGoalCheck: () => {
            goalHandle?.open?.();
            el.goalSlot?.scrollIntoView?.({ block: "nearest" });
          },
        });
        assistHandle?.setJudgement?.(state.judgement);
      } else {
        renderPlaceholder(doc, el.assistSlot, "Agent Chat ready in T205");
      }
    }

    const mountFlowFn = opts.mountFlowNav ?? (await loadOptionalModule("./flow-nav.mjs", "mountFlowNav"));
    if (el.flowSlot && mountFlowFn) {
      // one step bar only: every mission switch mounts a new one, so the old one goes first (they used to pile up)
      if (typeof el.flowSlot.replaceChildren === "function") el.flowSlot.replaceChildren();
      mountFlowFn(el.flowSlot, { current: "operate", missionId: state.selectedId, apiBase, fetch: slotFetch });
    }
  }

  function mountStaticControls() {
    const ctrlFetch = activeFetch();
    const ctrlES = activeES();
    if (el.stopSlot && !el.stopSlot.dataset?.stopMounted) {
      const stopFn = opts.mountStop ?? mountStop;
      stopHandle = stopFn(el.stopSlot, { doc, fetch: ctrlFetch, EventSource: ctrlES });
    }
  }

  async function selectMission(missionId, { keepChat = false } = {}) {
    state.selectedId = missionId || "";
    writeStorage(storage, MISSION_STORAGE_KEY, state.selectedId || null);
    state.selectedMission = state.missions.find((m) => m.mission_id === state.selectedId) ?? null;
    stopCanvasPoll();
    state.canvasServer = false;
    state.canvasRev = "";
    state.serverSlots = {};
    state.ownerPick = false;
    state.agentPanes = [];
    shownKey.main = "";
    syncNoMission("");
    loadOwnerPanes();
    // The owner's choice reaches the node (attached browser tabs join it); also posted for the restored selection on first load.
    if (!state.sampleMode && doFetch) {
      void apiJson(doFetch, `${apiBase}/selected`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ mission_id: state.selectedId }),
      }).catch(() => null);
    }
    setStatePill(el.missionState, state.selectedMission?.state || "");
    state.judgement = null;
    renderStartBar();
    renderMissionPicker();
    // R198-C1: mode.mjs follows the page's mission through the picker's change event (the button never fires one itself)
    if (pickerIsButton() && typeof el.missionPicker.dispatchEvent === "function" && typeof Event === "function") el.missionPicker.dispatchEvent(new Event("change"));
    // R78: the goal check follows the selected mission (hidden when it has no judgement)
    if (goalHandle) await goalHandle.setMission(state.sampleMode ? "" : state.selectedId, state.selectedMission?.state || "");
    // R72: Watch me follows the selected mission's mode
    for (const h of Object.values(learnHandles)) void h?.refresh?.();

    if (state.sampleMode) {
      state.board = SAMPLE_FIXTURE.board;
      state.panes = SAMPLE_FIXTURE.panes;
    } else if (doFetch) {
      // R138: with no mission the canvas still lists this machine's panes (the owner's attached tabs, the apps the owner opened)
      const [boardData, panesData] = await Promise.all([
        state.selectedId
          ? apiJson(doFetch, `${apiBase}/${encodeURIComponent(state.selectedId)}/kanban`, {
            headers: { Accept: "application/json" },
          }).catch(() => null)
          : null,
        apiJson(doFetch, panesUrl, { headers: { Accept: "application/json" } }).catch(() => null),
      ]);
      state.board = boardData;
      state.panes = Array.isArray(panesData?.panes) ? panesData.panes : [];
    } else {
      state.board = null;
      state.panes = [];
    }

    await loadCanvasState(true);
    await loadMinionPanes(true);
    await renderPanePickers();
    startCanvasPoll();

    if (el.kanban) {
      kanbanHandle?.close?.();
      const kanbanFn = opts.mountKanban ?? mountKanban;
      kanbanHandle = kanbanFn(el.kanban, {
        missionId: state.selectedId,
        apiBase,
        fetch: activeFetch(),
        EventSource: activeES(),
      });
    }

    await mountDynamicSlots({ keepChat });
    mountStaticControls();
    if (!state.sampleMode && stopHandle?.controller?.refresh) {
      await stopHandle.controller.refresh().catch(() => {});
    }
    renderNowFeed();
    mountDrawerTabs();
  }

  async function refresh(preferId = "") {
    pageLoader.start();
    try {
      const queryId = new URLSearchParams(loc?.search || "").get("mission") || "";
      const rememberedId = readStorage(storage, MISSION_STORAGE_KEY) || "";
      const desiredId = preferId || queryId || rememberedId;
      // R138; R198-B1: the list's "Show done and archived" row keeps "No mission" when that is what is shown
      const pickedNone = preferId === NO_MISSION_PICK || (!preferId && !queryId && rememberedId === NO_MISSION_PICK);

      if (!doFetch) {
        state.sampleMode = true;
        setFeedback("");
        state.missions = SAMPLE_FIXTURE.missions;
        if (el.ownerLogin) el.ownerLogin.textContent = SAMPLE_FIXTURE.login;
        if (el.sampleTag) el.sampleTag.hidden = false;
        const targetId =
          desiredId && state.missions.some((m) => m.mission_id === desiredId)
            ? desiredId
            : state.missions[0]?.mission_id || "";
        await selectMission(targetId);
        return;
      }

      try {
        const url = `${apiBase}/missions${state.showArchived ? "?include_archived=1" : ""}`;
        const data = await apiJson(doFetch, url, {
          headers: { Accept: "application/json" },
        });
        state.sampleMode = false;
        setFeedback("");
        if (el.sampleTag) el.sampleTag.hidden = true;
        if (el.ownerLogin) el.ownerLogin.textContent = data.login || "—";
        state.missions = Array.isArray(data.missions) ? data.missions : [];
        const visible = visibleMissions();
        // R198-B1: with nothing remembered the page opens the first open mission the list offers (a done one only when none is open)
        const targetId = pickedNone
          ? ""
          : preferId === "__newest__"
            ? newestMissionId(visible)
            : (desiredId && visible.some((m) => m.mission_id === desiredId) ? desiredId : "") ||
              visible.find(isOpenMission)?.mission_id ||
              visible[0]?.mission_id ||
              "";
        await selectMission(targetId);
        await pollBrowserStatus(true);
      } catch (err) {
        state.sampleMode = true;
        setFeedback(err instanceof Error ? err.message : String(err));
        if (el.sampleTag) el.sampleTag.hidden = false;
        if (el.ownerLogin) el.ownerLogin.textContent = SAMPLE_FIXTURE.login;
        state.missions = SAMPLE_FIXTURE.missions;
        const targetId =
          desiredId && state.missions.some((m) => m.mission_id === desiredId)
            ? desiredId
            : state.missions[0]?.mission_id || "";
        await selectMission(targetId);
      }
    } finally {
      pageLoader.stop();
    }
  }

  /** "Open app..." succeeded: the pane shows in that canvas at once and stays in both pickers. Desktop apps have no canvas pane. */
  async function onAppOpened(pane) {
    if (String(pane?.pane_id || "").startsWith("desktop:") || pane?.desktop_app) return;
    const key = paneOptionKey(pane);
    if (!state.ownerPanes.some((p) => paneOptionKey(p) === key)) {
      state.ownerPanes.push({
        pane_id: pane.pane_id,
        node_id: pane.node_id,
        node_name: pane.node_name,
        title: pane.title || pane.url,
        origin: pane.url,
        app: pane.url,
        url: pane.url,
        source: pane.source || "owner_open_app",
        ...(pane.opened_by ? { opened_by: pane.opened_by } : {}),
      });
      if (!state.canvasServer) saveOwnerPanes();
    }
    const slot = "main"; // R180 item 6: one canvas
    const row = state.ownerPanes.find((p) => paneOptionKey(p) === key);
    if (!(await postCanvas({ op: "add_pane", pane: row, slot }))) writeStorage(storage, paneStorageKey(state.selectedId, slot), key);
    await renderPanePickers();
  }

  /** The machine could not reach the address but kept the pane: show it with the reason (the canvas draws the overlay). */
  async function onAppFailed(pane) {
    const key = paneOptionKey(pane);
    const row = { pane_id: pane.pane_id, node_id: pane.node_id, node_name: pane.node_name, title: pane.url, origin: pane.url, app: pane.url, nav_error: pane.nav_error };
    const at = state.ownerPanes.findIndex((p) => paneOptionKey(p) === key);
    if (at >= 0) state.ownerPanes[at] = row;
    else state.ownerPanes.push(row);
    if (!state.canvasServer) saveOwnerPanes();
    const slot = "main"; // R180 item 6: one canvas
    if (!(await postCanvas({ op: "add_pane", pane: row, slot }))) writeStorage(storage, paneStorageKey(state.selectedId, slot), key);
    await renderPanePickers();
  }

  /** "Try again" on a failed pane: close it on the machine, then open the same address once more. */
  async function retryFailedApp(slot = "main") {
    const picker = el.panePickerMain;
    const pane = state.ownerPanes.find((p) => paneOptionKey(p) === (picker?.value || ""));
    if (!pane?.nav_error) return false;
    await onAppClose(slot);
    await openAppHandles[slot]?.retry({ node_id: pane.node_id, url: pane.app });
    return true;
  }

  /** "Close app" on a canvas showing an owner-opened pane: ask the machine to close it, drop it from both pickers. */
  // machine=false: the app is already gone (the canvas said "This app was closed"), so the machine is not asked again.
  async function onAppClose(slot, { machine = true } = {}) {
    const picker = el.panePickerMain;
    const key = picker?.value || "";
    const owned = state.ownerPanes.some((p) => paneOptionKey(p) === key);
    // D19: Close app works on whatever the canvas shows (an owner app, an agent's app, an attached browser tab)
    const [keyNode, keyPane] = key.split("\0");
    const pane = findPaneByKey(key) ?? (keyNode && keyPane ? { node_id: keyNode, pane_id: keyPane } : null);
    if (!pane) return;
    const isExt = pane.source === "browser_ext";
    if (machine && doFetch && !state.sampleMode) {
      try {
        await postCloseApp(doFetch, apiBase, state.selectedId || NO_MISSION_APP_ID, { node_id: pane.node_id || pane.minion, pane_id: pane.pane_id });
        if (isExt) {
          setFeedback("Tab detached from Kheira; the tab stays open in Edge.");
        }
      } catch (err) {
        // the machine may be offline or the pane already gone: say so, still take it off this page
        setFeedback(`Closed here; the machine said: ${err?.message ?? err}`);
      }
    }
    const shared = owned ? await postCanvas({ op: "remove_pane", key }) : await postCanvas({ op: "slot", slot, key: "" });
    if (!owned) {
      if (!shared) writeStorage(storage, paneStorageKey(state.selectedId, slot), "__none__");
      else state.serverSlots = { ...state.serverSlots, [slot]: "" };
    } else if (!shared) {
      state.ownerPanes = state.ownerPanes.filter((p) => paneOptionKey(p) !== key);
      saveOwnerPanes();
      if ((el.panePickerMain?.value || "") === key) writeStorage(storage, paneStorageKey(state.selectedId, "main"), "__none__");
    }
    await renderPanePickers();
  }

  for (const [slot, slotEl] of [["main", el.openAppSlotMain]]) {
    if (!slotEl) continue;
    openAppHandles[slot] = mountOpenApp(doc, slotEl, {
      canvas: slot,
      apiBase,
      fetch: doFetch,
      getMissionId: () => (state.sampleMode ? "" : state.selectedId || NO_MISSION_APP_ID), // R138: Open app works with "No mission"
      onOpened: (pane) => void onAppOpened(pane),
      onFailed: (pane) => void onAppFailed(pane),
      onClose: () => void onAppClose(slot),
      onOpen: () => {
        for (const h of Object.values(learnHandles)) h?.closePanel?.();
        for (const h of Object.values(memoryHandles)) h?.closePanel?.();
      },
    });
  }

  // R72 "Watch me": learn by watching, shown in Apprentice mode only (the control hides itself in the other modes).
  for (const [slot, slotEl, frame] of [["main", el.learnSlotMain, el.frameMain]]) {
    if (!slotEl || state.sampleMode) continue;
    learnHandles[slot] = mountLearn(doc, slotEl, {
      apiBase,
      fetch: doFetch,
      feed: pageFeed,
      pollMs: 15000,
      now: nowMs,
      ...(opts.feedSetInterval ? { setInterval: opts.feedSetInterval } : {}),
      ...(opts.feedClearInterval ? { clearInterval: opts.feedClearInterval } : {}),
      missionId: () => (state.sampleMode ? "" : state.selectedId),
      onOpen: () => {
        for (const h of Object.values(openAppHandles)) h?.cancel?.();
        for (const h of Object.values(memoryHandles)) h?.closePanel?.();
      },
      getPane: () => {
        const key = shownKey[slot];
        if (!key || isMinionOnly(key)) return null; // a pane on another machine is watched, not taken over here
        const pane = [...state.ownerPanes, ...state.agentPanes, ...state.panes].find((p) => paneOptionKey(p) === key);
        // v1.0.12: the pane's source goes with it (as minion-operate.mjs does), so an attached browser tab uses the add-on's Watch/Learn routes
        return { pane_id: key.split("\0")[1] || key, label: pane ? pane.title || pane.app || pane.pane_id : "", ...(pane?.source ? { source: pane.source } : {}), frame };
      },
    });
  }

  // v1.1.0 C10: Memory tab beside Learned skills (read-only; edits go through Kheira in chat).
  for (const [slot, slotEl] of [["main", el.memorySlotMain]]) {
    if (!slotEl || state.sampleMode) continue;
    memoryHandles[slot] = mountMemory(doc, slotEl, {
      apiBase,
      fetch: doFetch,
      onOpen: () => {
        for (const h of Object.values(openAppHandles)) h?.cancel?.();
        for (const h of Object.values(learnHandles)) h?.closePanel?.();
      },
    });
  }

  function commitSourceChoice(slot, val, picker, frame, emptyEl) {
    if (picker) picker.value = val;
    autoAgentKey[slot] = "";
    if (state.canvasServer) {
      state.serverSlots = { ...state.serverSlots, [slot]: val };
      // R180 part A: the owner's pick holds; picking the agent's own pane (or No pane) follows the agent again
      state.ownerPick = Boolean(val) && val !== state.agentPaneKey;
      if (val && val === state.agentPaneKey) renderAgentNote(el.agentNoteMain, ""); // shows the agent's pane now: no wait for the poll
      void postCanvas({ op: "slot", slot, key: val });
    } else {
      writeStorage(storage, paneStorageKey(state.selectedId, slot), val || "__none__");
    }
    void applyCanvasChoice(slot, picker, frame, emptyEl, val);
  }

  function wirePaneControl(slot, picker, frame, emptyEl) {
    picker?.addEventListener("change", () => commitSourceChoice(slot, picker?.value || "", picker, frame, emptyEl));
    frame?.addEventListener?.("error", () => showEmptyCanvas(frame, emptyEl));
  }

  wirePaneControl("main", el.panePickerMain, el.frameMain, el.emptyMain);

  el.sourceBtn?.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    if (ev?.detail === 0 && state.sourceListOpen) return;
    setSourceListOpen(!state.sourceListOpen);
  });
  el.sourceBtn?.addEventListener("keydown", (ev) => {
    if (ev?.key === "ArrowDown" || ev?.key === "Enter" || ev?.key === " ") {
      ev?.preventDefault?.();
      setSourceListOpen(true);
    }
  });

  el.drawerToggleBtn?.addEventListener("click", () => setDrawerOpen(!state.drawerOpen));
  el.menuDrawerBtn?.addEventListener("click", () => {
    setMenuOpen(false);
    setDrawerOpen(!state.drawerOpen);
  });
  el.drawerCloseBtn?.addEventListener("click", () => setDrawerOpen(false));
  el.menuToggleBtn?.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    setMenuOpen(!state.menuOpen);
  });
  el.startBtn?.addEventListener("click", () => {
    void startSelectedMission();
  });
  el.continueBtn?.addEventListener("click", () => {
    void postBlockAction("continue");
  });
  el.menuResetBtn?.addEventListener("click", () => {
    setMenuOpen(false);
    setResetDialogOpen(true);
  });
  el.resetCancelBtn?.addEventListener("click", () => {
    if (!state.resetting) setResetDialogOpen(false);
  });
  el.resetConfirmBtn?.addEventListener("click", () => {
    void submitReset();
  });
  el.resetDialogBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === el.resetDialogBackdrop && !state.resetting) {
      setResetDialogOpen(false);
    }
  });

  let reloadedOnce = false;
  const restartCtl = createRestartController({
    doc,
    fetch: activeFetch(),
    pageLoader,
    auxBtn: el.menuRestartAuxBtn,
    allBtn: el.menuRestartAllBtn,
    backdrop: el.restartDialogBackdrop,
    title: el.restartDialogTitle,
    message: el.restartDialogMessage,
    error: el.restartDialogError,
    nodeWrap: el.restartNodeWrap,
    nodeSelect: el.restartNodeSelect,
    cancelBtn: el.restartCancelBtn,
    confirmBtn: el.restartConfirmBtn,
    healthUrl: `${API_BASE}/missions`,
    initialDelayMs: opts.restartInitialDelayMs,
    pollMs: opts.restartPollMs,
    timeoutMs: opts.restartTimeoutMs,
    onCloseMenu: () => setMenuOpen(false),
    onReconnected: () => {
      if (reloadedOnce) return;
      reloadedOnce = true;
      if (typeof opts.onRestartReconnected === "function") {
        opts.onRestartReconnected();
      } else if (typeof doc.defaultView?.location?.reload === "function") {
        doc.defaultView.location.reload();
      } else {
        void refresh(state.selectedId);
      }
    },
  });
  el.restartDialogBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === el.restartDialogBackdrop && !restartCtl.isBusy()) {
      restartCtl.close();
    }
  });

  const keyTarget = typeof doc.addEventListener === "function" ? doc : doc.body;
  const onKeyDown = (ev) => {
    if (ev?.key !== "Escape") return;
    if (state.sourceListOpen) return setSourceListOpen(false, { focus: true });
    if (state.listOpen) return setListOpen(false);
    if (el.needsList && !el.needsList.hidden) return setNeedsListOpen(false);
    if (browserUi.open) setBrowserDialogOpen(false);
    else if (state.resetOpen && !state.resetting) setResetDialogOpen(false);
    else if (state.menuOpen) setMenuOpen(false);
    else if (state.drawerOpen) setDrawerOpen(false);
  };
  const onDocClick = (ev) => {
    if (state.menuOpen && el.menuWrap && !isInside(ev?.target, el.menuWrap)) {
      setMenuOpen(false);
    }
    if (state.sourceListOpen && !isInside(ev?.target, el.sourceSelect ?? el.sourceBtn) && !isInside(ev?.target, el.sourceList)) {
      setSourceListOpen(false);
    }
    // R198-C1: a click outside the mission list or the needs-you list closes it
    if (state.listOpen && !isInside(ev?.target, el.missionSelect ?? el.missionPicker) && !isInside(ev?.target, el.missionList)) setListOpen(false, { focus: false });
    if (el.needsList && !el.needsList.hidden && !isInside(ev?.target, el.needsList) && !isInside(ev?.target, el.needsChip)) setNeedsListOpen(false);
  };
  const bodyObserver = typeof MutationObserver === "function" && doc?.body
    ? new MutationObserver(() => renderNowFeed())
    : null;
  bodyObserver?.observe?.(doc.body, { attributes: true, attributeFilter: ["class"] });
  keyTarget?.addEventListener?.("keydown", onKeyDown);
  keyTarget?.addEventListener?.("click", onDocClick);

  // R198-C1: the header button opens its list; a row picks (pickListRow); the keyboard as in 3b
  if (pickerIsButton()) {
    el.missionPicker.addEventListener("click", (ev) => {
      // a click the keyboard made (detail 0) right after Enter / Space opened the list must not close it again
      if (ev?.detail === 0 && state.listOpen) return;
      setListOpen(!state.listOpen);
    });
    el.missionPicker.addEventListener("keydown", onPickerKeyDown);
    el.missionList?.addEventListener("keydown", onListKeyDown);
  }
  el.needsChip?.addEventListener("click", () => {
    if (state.waiting.length === 1) return void chooseMission(state.waiting[0].missionId, "chip");
    if (state.waiting.length > 1) setNeedsListOpen(Boolean(el.needsList?.hidden));
  });
  // R198-C1: Talk to's picks and the chat's words move the page (the page's own 'picker' / 'chip' events are ignored: no loop);
  // Talk to says which missions wait for the owner (the chip)
  const onMissionSelected = (ev) => {
    const d = ev?.detail ?? {};
    if (d.source !== "talk-to" && d.source !== "chat-words") return;
    void chooseMission(d.missionId, d.source);
  };
  const onMissionsWaiting = (ev) => {
    const list = Array.isArray(ev?.detail?.missions) ? ev.detail.missions : [];
    state.waiting = list.filter((w) => typeof w?.missionId === "string" && w.missionId).map((w) => ({ missionId: w.missionId, name: String(w.name || "Unnamed mission") }));
    renderNeedsChip();
  };
  bus?.addEventListener?.(MISSION_SELECTED, onMissionSelected);
  bus?.addEventListener?.(MISSIONS_WAITING, onMissionsWaiting);

  el.missionPicker?.addEventListener("change", () => {
    // R198-C1: the button's change event is the page telling mode.mjs, never an owner's pick
    if (pickerIsButton()) return;
    const picked = el.missionPicker.value;
    // R198-B1: the list's own rows act and leave the shown mission as it is
    if (picked === PICKER_NEW_ROW) {
      el.missionPicker.value = state.selectedId;
      navigate(NEW_MISSION_HREF);
      return;
    }
    if (picked === PICKER_ARCHIVED_ROW) {
      state.showArchived = !state.showArchived;
      el.missionPicker.value = state.selectedId;
      void refresh(state.selectedId || NO_MISSION_PICK);
      return;
    }
    void selectMission(picked).then(() => {
      if (!picked) writeStorage(storage, MISSION_STORAGE_KEY, NO_MISSION_PICK); // R138: the owner chose "No mission"
    });
  });

  // The embedded canvas asks for "Try again" with a postMessage (it cannot reach this page's state); the sender's frame picks the slot.
  const win = opts.window ?? (typeof window !== "undefined" ? window : null);
  const onMessage = (ev) => {
    if (ev?.origin && win?.location?.origin && ev.origin !== win.location.origin) return;
    if (ev?.data?.type === "trellis-canvas-height") {
      const h = Number(ev.data.height);
      if (!Number.isFinite(h) || h <= 0) return;
      const target = el.frameMain && (!ev.source || ev.source === el.frameMain.contentWindow) ? el.frameMain : null;
      if (target?.style) target.style.height = `${Math.ceil(h)}px`;
      return;
    }
    if (ev?.data?.type === "trellis-canvas-closed") {
      // D66: the canvas stream said this app was closed: stop showing it (the slot must not keep pointing at a closed pane).
      const slot = "main";
      const picker = el.panePickerMain;
      const named = ev.data.node_id && ev.data.pane_id ? `${ev.data.node_id}\0${ev.data.pane_id}` : "";
      if (picker?.value && (!named || picker.value === named)) void onAppClose(slot, { machine: false });
      return;
    }
    if (ev?.data?.type !== "trellis-canvas-retry") return;
    void retryFailedApp("main");
  };
  win?.addEventListener?.("message", onMessage);

  const ready = refresh();

  // R199-G: floating mode (full screen app, the chat floats on top); the browser boot asks for it, tests pass mountFloating
  let floatHandle = null;
  let floatClosed = false;
  if (typeof opts.mountFloating === "function" || opts.floating === true) {
    void (async () => {
      const mountFloatingFn = typeof opts.mountFloating === "function" ? opts.mountFloating : await loadOptionalModule("./floating.mjs", "mountFloating");
      if (mountFloatingFn && !floatClosed) {
        floatHandle = mountFloatingFn(doc, { ...operateFloatingDeps(doc, { fetch: activeFetch() }), storage, window: win ?? undefined });
      }
    })();
  }

  return {
    ready,
    retryFailedApp,
    refresh,
    selectMission,
    setDrawerOpen,
    setMenuOpen,
    startSelectedMission,
    // R198-B1: the chat's Maximize button is gone from the overlord page (its CSS stays for R192)
    assistMaximize: null,
    setResetDialogOpen,
    submitReset,
    state: () => ({ ...state }),
    // R198-B1: no card sizes on the overlord page any more
    cardSize: () => null,
    // D66: how many never-ending requests this page holds (page stream + one per canvas on screen)
    connectionBudget() {
      const canvases = [["main", el.frameMain]].map(([, frame]) => ({
        visible: true,
        held: Boolean(frame) && !frame.hidden && Boolean(frame.getAttribute?.("src") || frame.src),
      }));
      return connectionBudget({ pageStream: !state.sampleMode && Boolean(ES), canvases });
    },
    drawerTabs: () => drawerTabs,
    floating: () => floatHandle,
    close() {
      floatClosed = true;
      floatHandle?.destroy?.();
      keyTarget?.removeEventListener?.("keydown", onKeyDown);
      keyTarget?.removeEventListener?.("click", onDocClick);
      win?.removeEventListener?.("message", onMessage);
      bus?.removeEventListener?.(MISSION_SELECTED, onMissionSelected);
      bus?.removeEventListener?.(MISSIONS_WAITING, onMissionsWaiting);
      unsubMission?.();
      kanbanHandle?.close?.();
      stopHandle?.close?.();
      stageHandle?.close?.();
      assistHandle?.close?.();
      terminalHandle?.close?.();
      pageLoader.destroy();
      setBrowserDialogOpen(false);
      openAppHandles.main?.close();
      learnHandles.main?.destroy();
      memoryHandles.main?.destroy();
      bodyObserver?.disconnect?.();
      stopCanvasPoll();
      pageFeed.destroy();
      doc.removeEventListener?.("visibilitychange", onVisibility);
      for (const v of Object.values(shotViews)) v.stop();
    },
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  mountOperate(document, { floating: true });
}
