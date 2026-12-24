// Trellis Operation page (spec 015 scenario 4, design decisions 8 & 9).
// Layout matches docs/ui-mockups-2026-11-25/4-operation.html; Mission Plan & tabs live in #ops-drawer.
// Plain ES module, no build step. All DOM text uses textContent and sessionStorage only.
// The page is stripped to what the chat cannot do;
// the mission list logic stays (open missions, then "Show done and archived missions" and "+ New mission" as list rows).
// v1.2.0 N32: mountOperate wires its parts, each a controller that gets { doc, api, state }: operate-panes.mjs (the canvas
// and its one PaneIndex), operate-startbar.mjs (the mission's state words, the Start bar), operate-drawer.mjs (the drawer
// and its tabs), operate-reset.mjs (the menu's Reset and Restart dialogs).

import { pageEventSource } from "./shared-es.mjs";
import { connectionBudget } from "./connection-budget.mjs";
import { getPageFeed } from "./live-feed.mjs";
import { mountBrowserConnect } from "./browser-connect.mjs";
import { createNeedsYou } from "./mission-list.mjs";
import { createSourceList } from "./canvas-source-list.mjs";
import { createPageLoader } from "./loading.mjs";
import { announceMission, MISSION_SELECTED, MISSIONS_WAITING } from "./talk-to.mjs";
import { mountKanban } from "./kanban.mjs";
import { mountGoalCheck } from "./goal-check.mjs";
import { mountLearn } from "./learn.mjs";
import { mountMemory } from "./memory.mjs";
// Loaded for its own mount on the never-shown #mode-slot: the chat sets a machine's own mode through it
import "./mode.mjs";
import "./ops.mjs";
import { mountStop } from "./stop.mjs";
import { createPanesController, renderPlaceholder } from "./operate-panes.mjs";
import { createMissionPickerController, createStartBarController, isOpenMission, missionFullName, NO_MISSION_PICK } from "./operate-startbar.mjs";
import { createDrawerController } from "./operate-drawer.mjs";
import { createResetController } from "./operate-reset.mjs";
import { createMissionMenuController } from "./operate-mission-menu.mjs";

export { EMPTY_PANE_TEXT, embedCanvasHref, isStaleMissionPane, missionsForMachine, NO_MISSION_APP_ID } from "./operate-panes.mjs";
export { missionStateWord, NEW_MISSION_HREF, NO_MISSION_PICK, startAvailability } from "./operate-startbar.mjs";

const API_BASE = "/mission/api";
const MISSION_STORAGE_KEY = "trellis.operate.mission";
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

async function loadOptionalModule(specifier, exportName) {
  try {
    const mod = await import(specifier);
    return typeof mod?.[exportName] === "function" ? mod[exportName] : null;
  } catch {
    return null;
  }
}

/**
 * Agent Chat gets a maximize button and no minimize (the layout never shrinks the rail). Same button classes and the
 * same is-maximized panel class as the canvas size buttons (minion page); that module only knows the three canvas/terminal cards by id, so the
 * Agent Chat's own two-state toggle lives here. The panel then spans the whole shell and the left column is hidden by
 * CSS (display only, its iframes are never removed).
 * The overlord's Operation page no longer mounts it (the chat says "full screen"); kept exported, its CSS stays.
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
 * What floating mode needs from the overlord's Operation page. The app is the canvas card, the chat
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

function isInside(node, container) {
  for (let cur = node; cur; cur = cur.parentNode) {
    if (cur === container) return true;
  }
  return false;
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

export function mountOperate(rootOrDoc, opts = {}) {
  const doc = rootOrDoc?.ownerDocument ?? rootOrDoc ?? globalThis.document ?? null;
  if (!doc) throw new Error("document is required");
  const $ = (id) => doc.getElementById(id);

  // What the page uses from outside, resolved once (a test passes fakes, the browser has its own)
  const doFetch = opts.fetch ?? globalThis.fetch?.bind(globalThis) ?? null;
  const nowMs = opts.now ?? (() => Date.now());
  const win = opts.window ?? globalThis.window ?? null;
  // The window the header selector, Talk to and the needs-you chip talk on (kheira:mission-selected)
  const bus = win?.addEventListener && win.dispatchEvent ? win : null;
  const pageFeed = getPageFeed(doc, {
    fetch: doFetch,
    now: nowMs,
    setInterval: opts.feedSetInterval ?? setInterval,
    clearInterval: opts.feedClearInterval ?? clearInterval,
  });
  const ES = pageEventSource(opts.EventSource);
  const storage = opts.sessionStorage !== undefined ? opts.sessionStorage : globalThis.sessionStorage ?? null;
  const store = { get: (key) => readStorage(storage, key), set: (key, value) => writeStorage(storage, key, value) };
  const loc = opts.location ?? globalThis.window?.location ?? { search: "", hash: "" };
  const navigate = opts.navigate ?? ((url) => globalThis.window?.location.assign(url));
  const apiBase = opts.apiBase ?? API_BASE;
  const panesUrl = opts.panesUrl ?? "/api/panes";
  const api = {
    base: apiBase,
    fetch: doFetch,
    get: (url) => apiJson(doFetch, url, { headers: { Accept: "application/json" } }),
    send: (url, body, method = "POST") =>
      apiJson(doFetch, url, { method, headers: { "Content-Type": "application/json", Accept: "application/json" }, body: JSON.stringify(body) }),
  };

  const el = {
    flowSlot: $("flow-slot"),
    sampleTag: $("sample-tag"),
    missionPicker: $("mission-picker"),
    // The header selector's list, its name line, the needs-you chip and its short list
    missionSelect: $("mission-select"),
    missionList: $("mission-list"),
    needsChip: $("needs-you-chip"),
    needsList: $("needs-you-list"),
    stageSlot: $("stage-bar") ?? $("stage-slot"),
    modeSlot: $("mode-slot"),
    ownerLogin: $("owner-login"),
    menuWrap: $("menu-wrap"),
    menuToggleBtn: $("menu-toggle-btn"),
    operateMenu: $("operate-menu"),
    goalSlot: $("goal-check-slot"),
    menuConnectBrowserBtn: $("menu-connect-browser-btn"),
    browserBackdrop: $("browser-dialog-backdrop"),
    extUpdateBanner: $("ext-update-banner"),
    browserAddress: $("browser-address"),
    browserTicket: $("browser-ticket"),
    browserTimer: $("browser-timer"),
    browserStatus: $("browser-status"),
    browserTabs: $("browser-tabs"),
    browserError: $("browser-error"),
    browserDownload: $("browser-download"),
    browserNewBtn: $("browser-new-btn"),
    browserCloseBtn: $("browser-close-btn"),
    stopSlot: $("stop-slot"),
    feedback: $("operate-feedback"),
    sourceSelect: $("canvas-source-select"),
    sourceBtn: $("canvas-source-btn"),
    sourceLabel: $("canvas-source-label"),
    sourceList: $("canvas-source-list"),
    kanban: $("kanban"),
    assistSlot: $("assist-slot"),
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
    // The canvas state lives on the main machine; canvasServer is true once a screen has read it (else the browser fallback)
    agentPanes: [],
    // Panes open on each online minion (last known rows are kept while a minion is offline) and which minions are offline
    minionPanes: [],
    minionNodes: {},
    machines: [],
    // Every machine's name (picker entries), the pane the mission's agent acts in, Kheira's add-on version
    machineNames: {},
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
    /** The list's "Show done and archived missions" row is on (archived ones are then read too) */
    showArchived: false,
    /** The missions waiting for the owner (from Talk to) */
    waiting: [],
    leaving: false,
    starting: false,
    resetOpen: false,
    resetting: false,
  };

  const activeFetch = () => (state.sampleMode ? makeSampleFetch(state.board) : doFetch);
  const activeES = () => (state.sampleMode ? null : ES);

  // Menu -> "Connect my browser" (browser-connect.mjs); made here because the live feed renders into it
  const browser = mountBrowserConnect({
    doc,
    els: el,
    readStatus: doFetch ? () => api.get(`${apiBase}/browser/status`) : null,
    requestTicket: doFetch ? () => api.send(`${apiBase}/browser/ticket`, {}) : null,
    closeMenu: () => setMenuOpen(false),
    now: nowMs,
    setInterval: opts.setInterval ?? setInterval,
    clearInterval: opts.clearInterval ?? clearInterval,
  });
  const source = createSourceList({ doc, button: el.sourceBtn, list: el.sourceList, label: el.sourceLabel });
  const needs = createNeedsYou({
    doc,
    chip: el.needsChip,
    list: el.needsList,
    waiting: () => state.waiting,
    choose: (missionId) => void chooseMission(missionId, "chip"),
  });

  let kanbanHandle = null;
  let stopHandle = null;
  let stageHandle = null;
  let assistHandle = null;
  let learn = null;
  let memory = null;
  const pageLoader = createPageLoader(doc);
  const drawer = createDrawerController({ doc, api, state, feed: pageFeed, location: loc, closeMenu: () => setMenuOpen(false), tabFetch: activeFetch, tabES: activeES });
  const bar = createStartBarController({ doc, api, state, opts, refresh, toggleGoal: () => goalHandle?.toggle() });
  const stopFetch = (url, init) => activeFetch()?.(url, init);
  if (el.stopSlot) stopHandle = (opts.mountStop ?? mountStop)(el.stopSlot, { doc, ...(win ? { window: win } : {}), fetch: stopFetch, EventSource: activeES(), autoRefresh: Boolean(doFetch) });
  const syncStopMission = () => stopHandle?.setMission?.(state.selectedId, state.selectedMission ? missionFullName(state.selectedMission) : "", state.selectedMission?.state);
  const panes = createPanesController({
    doc,
    api,
    state,
    store,
    opts,
    source,
    setFeedback,
    chooseMission,
    stopped: () => Boolean(stopHandle?.controller?.getState?.()?.stopped ?? stopHandle?.controller?.state?.()?.stopped) || Boolean(doc.body?.classList?.contains?.("fleet-stopped")),
    onOpenApp: () => {
      learn?.closePanel?.();
      memory?.closePanel?.();
    },
  });

  // ---- every screen on this mission follows the shared canvas state, the machines' panes and the browser add-on: polls ----
  let unsubCanvas = null;
  let unsubMachines = null;
  let unsubBrowserStatus = null;
  let testCanvasTimer = null;
  function startCanvasPoll() {
    stopCanvasPoll();
    if (state.sampleMode || !doFetch) return;
    const canvasMs = opts.canvasPollMs ?? 12000;
    // The canvas follows the agent within ~2 s: while a mission runs the shared state is read every 2 s
    // (with ?rev=, so an unchanged state is a tiny answer), else every 12 s
    const canvasLiveMs = opts.canvasLivePollMs ?? 2000;
    const canvasEvery = () => (canvasLiveMs > 0 && state.missions.some((m) => m?.state === "running") ? Math.min(canvasLiveMs, canvasMs) : canvasMs);
    const minionMs = opts.minionListMs ?? 20000;
    if (canvasMs > 0) {
      unsubCanvas = pageFeed.subscribe({
        key: "operate:canvas-state",
        getUrl: () => (state.canvasServer && !state.sampleMode
          ? `${panes.canvasStateUrl()}${state.canvasRev ? `?rev=${encodeURIComponent(state.canvasRev)}` : ""}`
          : ""),
        intervalMs: canvasMs,
        getIntervalMs: canvasEvery,
        fetch: doFetch,
        onData: (v) => {
          if (state.sampleMode || v?.unchanged || !panes.applyView(v)) return;
          void panes.render({ keep: true });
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
          if (await panes.applyMachines(data?.machines)) await panes.render({ keep: true });
        },
      });
      unsubBrowserStatus = pageFeed.subscribe({
        key: `${apiBase}/browser/status`,
        url: `${apiBase}/browser/status`,
        intervalMs: opts.browserStatusMs ?? 60000,
        fetch: doFetch,
        onData: (s) => {
          if (!state.sampleMode) browser.renderStatus(s);
        },
      });
    }
    if (opts.canvasSetInterval && !opts.now) {
      testCanvasTimer = opts.canvasSetInterval(() => Promise.all([pageFeed.refreshNow("operate:canvas-state"), pageFeed.refreshNow(`${apiBase}/machines`)]), canvasMs);
    }
  }
  function stopCanvasPoll() {
    unsubCanvas?.();
    unsubCanvas = null;
    unsubMachines?.();
    unsubMachines = null;
    unsubBrowserStatus?.();
    unsubBrowserStatus = null;
    if (testCanvasTimer !== null) opts.canvasClearInterval?.(testCanvasTimer);
    testCanvasTimer = null;
  }

  function setFeedback(text) {
    state.lastError = text || "";
    if (!el.feedback) return;
    el.feedback.textContent = state.sampleMode ? "" : text || "";
    el.feedback.hidden = state.sampleMode || !text;
  }

  function setMenuOpen(open) {
    state.menuOpen = Boolean(open);
    if (el.operateMenu) el.operateMenu.hidden = !state.menuOpen;
    el.menuToggleBtn?.setAttribute("aria-expanded", state.menuOpen ? "true" : "false");
    if (state.menuOpen) missionMenu.render();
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
    syncStopMission();
    bar.render();
    picker.render();
    return true;
  }

  /** Reads the selected mission once and shows its state at once; true when the state or archive flag changed. */
  async function reloadSelectedMission() {
    if (!doFetch || !state.selectedId || state.sampleMode) return false;
    const id = state.selectedId;
    const got = await api.get(`${apiBase}/missions/${encodeURIComponent(id)}`);
    if (state.selectedId !== id) return false;
    return applySelectedMissionData(got);
  }

  // The goal check (success goals, Complete, Override with a note) sits beside the mission picker. After Complete or
  // Override the mission is read again at once, so the page shows Done without waiting for the next 4 s tick or a reload.
  const goalHandle = el.goalSlot
    ? mountGoalCheck(el.goalSlot, {
        doc,
        fetch: doFetch,
        apiBase,
        onView: (view) => {
          state.judgement = view;
          bar.render();
          assistHandle?.setJudgement?.(view); // Agent Chat pins "Waiting for you" while the mission waits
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

  /** Keep the selected mission's state live (it moves while it runs): one small GET every few seconds. */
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
          // Achieved or archived while shown: the page moves on (the owner's own Complete stays, it was read at once)
          if (changed && wasOpen && !isOpenMission(state.selectedMission)) return leaveShownMission(id);
          if (goalHandle && (changed || state.selectedMission?.state === "judging")) {
            await goalHandle.setMission(id, state.selectedMission?.state || "");
          }
        },
        // The shown mission was deleted
        onError: (err) => {
          if (err?.status === 404 && state.selectedId && !state.sampleMode && !state.starting) void leaveShownMission(state.selectedId, { gone: true });
        },
      })
    : null;

  setMenuOpen(false);
  const reset = createResetController({ doc, api, state, pageLoader, navigate, closeMenu: () => setMenuOpen(false), refresh, opts });
  const missionMenu = createMissionMenuController({ doc, api, state, pageLoader, navigate, closeMenu: () => setMenuOpen(false), refresh });
  const picker = createMissionPickerController({
    doc,
    api,
    state,
    navigate,
    chooseMission,
    selectMission,
    refresh,
    rememberNoMission: () => store.set(MISSION_STORAGE_KEY, NO_MISSION_PICK),
  });

  /**
   * THE handler that sets the page and Talk to. picker / chip / chat-words: the page switches and the chat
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
      // The chip opened a waiting mission's chat: its Approve / Deny card comes into view
      const cards = el.assistSlot?.querySelectorAll?.(".assist-msg-approval") ?? [];
      cards[cards.length - 1]?.scrollIntoView?.({ block: "center" });
    }
  }

  /**
   * 3b row 7: the shown mission was achieved (on its own) or deleted: the page moves to the next open mission (else the empty state).
   * Talk to follows only when it was on that mission's chat ("mission:<id>", "overlord" or a machine, read off its pull-down).
   */
  async function leaveShownMission(goneId, { gone = false } = {}) {
    if (state.selectedId !== goneId || state.leaving) return;
    state.leaving = true;
    try {
      if (gone) state.missions = state.missions.filter((m) => m.mission_id !== goneId);
      const next = state.missions.find((m) => m.mission_id !== goneId && isOpenMission(m))?.mission_id || "";
      const shownChat = String(el.assistSlot?.querySelector?.(".at-select")?.value ?? "");
      const chatFollows = !shownChat || shownChat === `mission:${goneId}`;
      await selectMission(next, { keepChat: !chatFollows });
      // the page's own selection changed: the chat side draws its note again (sent as the page's selector)
      announceMission(bus, next, "picker");
    } finally {
      state.leaving = false;
    }
  }

  async function mountDynamicSlots({ keepChat = false } = {}) {
    const slotFetch = activeFetch();
    const slotES = activeES();

    const mountStage = opts.mountStageBar ?? (await loadOptionalModule("./stage-bar.mjs", "mountStageBar"));
    if (el.stageSlot) {
      if (mountStage) {
        stageHandle?.close?.();
        stageHandle = mountStage(el.stageSlot, { mission: state.selectedMission, missionId: state.selectedId, apiBase, fetch: slotFetch, EventSource: slotES });
      }
      // One mode control only, the stage bar's; #mode-slot is never shown (mode.mjs mounts there for the chat's mode words)
      if (el.modeSlot) el.modeSlot.hidden = true;
    }

    const mountTerm = opts.mountTerminal ?? (await loadOptionalModule("./terminal.mjs", "mountTerminal"));
    panes.mountTerminal(mountTerm, { missionId: state.selectedId, apiBase, fetch: slotFetch, EventSource: slotES });

    const mountAssistFn = opts.mountAssist ?? (await loadOptionalModule("./assist-panel.mjs", "mountAssist"));
    if (el.assistSlot) {
      if (mountAssistFn && keepChat && assistHandle) {
        // Talk to already shows the chat the owner picked; the page followed it, the chat stays
        assistHandle.setJudgement?.(state.judgement);
      } else if (mountAssistFn) {
        assistHandle?.close?.();
        assistHandle = mountAssistFn(el.assistSlot, {
          screen: "operate",
          missionId: state.selectedId,
          mission: state.selectedMission,
          apiBase,
          getContext: panes.getCanvasContext,
          getCanvas: panes.canvasPanes,
          idlePollMs: 12000,
          feed: pageFeed,
          now: nowMs,
          fetch: panes.assistFetch(slotFetch),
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
      el.flowSlot.replaceChildren();
      mountFlowFn(el.flowSlot, { current: "operate", missionId: state.selectedId, apiBase, fetch: slotFetch });
    }
  }

  async function selectMission(missionId, { keepChat = false } = {}) {
    state.selectedId = missionId || "";
    store.set(MISSION_STORAGE_KEY, state.selectedId || null);
    state.selectedMission = state.missions.find((m) => m.mission_id === state.selectedId) ?? null;
    stopCanvasPoll();
    panes.resetForMission();
    // The owner's choice reaches the node (attached browser tabs join it); also posted for the restored selection on first load.
    if (!state.sampleMode && doFetch) void api.send(`${apiBase}/selected`, { mission_id: state.selectedId }).catch(() => null);
    state.judgement = null;
    syncStopMission();
    bar.render();
    picker.selected();
    // The goal check follows the selected mission (hidden when it has no judgement)
    if (goalHandle) await goalHandle.setMission(state.sampleMode ? "" : state.selectedId, state.selectedMission?.state || "");
    // Watch me follows the selected mission's mode
    void learn?.refresh?.();

    if (state.sampleMode) {
      state.board = SAMPLE_FIXTURE.board;
      state.panes = SAMPLE_FIXTURE.panes;
    } else if (doFetch) {
      // With no mission the canvas still lists this machine's panes (the owner's attached tabs, the apps the owner opened)
      const [boardData, panesData] = await Promise.all([
        state.selectedId ? api.get(`${apiBase}/${encodeURIComponent(state.selectedId)}/kanban`).catch(() => null) : null,
        api.get(panesUrl).catch(() => null),
      ]);
      state.board = boardData;
      state.panes = Array.isArray(panesData?.panes) ? panesData.panes : [];
    } else {
      state.board = null;
      state.panes = [];
    }

    await panes.loadCanvasState();
    await panes.loadMinionPanes();
    await panes.render();
    startCanvasPoll();

    if (el.kanban) {
      kanbanHandle?.close?.();
      kanbanHandle = (opts.mountKanban ?? mountKanban)(el.kanban, { missionId: state.selectedId, apiBase, fetch: activeFetch(), EventSource: activeES() });
    }

    await mountDynamicSlots({ keepChat });
    syncStopMission();
    if (!state.sampleMode) await stopHandle?.controller?.refresh?.().catch(() => {});
    panes.renderNow();
    drawer.mountTabs();
  }

  async function refresh(preferId = "") {
    pageLoader.start();
    try {
      const queryId = new URLSearchParams(loc?.search || "").get("mission") || "";
      const rememberedId = store.get(MISSION_STORAGE_KEY) || "";
      const desiredId = preferId || queryId || rememberedId;
      // The list's "Show done and archived" row keeps "No mission" when that is what is shown
      const pickedNone = preferId === NO_MISSION_PICK || (!preferId && !queryId && rememberedId === NO_MISSION_PICK);
      const showSample = async (feedback) => {
        state.sampleMode = true;
        setFeedback(feedback);
        if (el.ownerLogin) el.ownerLogin.textContent = SAMPLE_FIXTURE.login;
        if (el.sampleTag) el.sampleTag.hidden = false;
        state.missions = SAMPLE_FIXTURE.missions;
        await selectMission(desiredId && state.missions.some((m) => m.mission_id === desiredId) ? desiredId : state.missions[0]?.mission_id || "");
      };

      if (!doFetch) return await showSample("");

      try {
        const data = await api.get(`${apiBase}/missions${state.showArchived ? "?include_archived=1" : ""}`);
        state.sampleMode = false;
        setFeedback("");
        if (el.sampleTag) el.sampleTag.hidden = true;
        if (el.ownerLogin) el.ownerLogin.textContent = data.login || "—";
        state.missions = Array.isArray(data.missions) ? data.missions : [];
        const visible = picker.visible();
        // With nothing remembered the page opens the first open mission the list offers (a done one only when none is open)
        const targetId = pickedNone
          ? ""
          : preferId === "__newest__"
            ? newestMissionId(visible)
            : (desiredId && visible.some((m) => m.mission_id === desiredId) ? desiredId : "") ||
              visible.find(isOpenMission)?.mission_id ||
              visible[0]?.mission_id ||
              "";
        await selectMission(targetId);
        await browser.poll(true);
      } catch (err) {
        await showSample(err instanceof Error ? err.message : String(err));
      }
    } finally {
      pageLoader.stop();
    }
  }

  // "Watch me": learn by watching, shown in Apprentice mode only (the control hides itself in the other modes).
  const learnSlot = $("learn-slot-main");
  if (learnSlot && !state.sampleMode) {
    learn = mountLearn(doc, learnSlot, {
      apiBase,
      fetch: doFetch,
      feed: pageFeed,
      pollMs: 15000,
      now: nowMs,
      ...(opts.feedSetInterval ? { setInterval: opts.feedSetInterval } : {}),
      ...(opts.feedClearInterval ? { clearInterval: opts.feedClearInterval } : {}),
      missionId: () => (state.sampleMode ? "" : state.selectedId),
      onOpen: () => {
        panes.openApp?.cancel?.();
        memory?.closePanel?.();
      },
      getPane: () => {
        const key = panes.shownKey();
        const hit = panes.find(key);
        if (!key || hit?.origin === "minion") return null; // a pane on another machine is watched, not taken over here
        const pane = hit?.pane;
        // The pane's source goes with it (as minion-operate.mjs does), so an attached browser tab uses the add-on's Watch/Learn routes
        return { pane_id: key.split("\0")[1] || key, label: pane ? pane.title || pane.app || pane.pane_id : "", ...(pane?.source ? { source: pane.source } : {}), frame: panes.el.frame };
      },
      getPanes: () =>
        [...state.panes, ...state.ownerPanes, ...state.agentPanes]
          .filter((p) => p?.pane_id)
          .map((p) => ({
            pane_id: p.pane_id,
            origin: p.url || p.app || "",
            label: p.title || p.app || p.pane_id,
            ...(p.source ? { source: p.source } : {}),
          })),
    });
  }

  // Memory tab beside Learned skills (read-only; edits go through Kheira in chat).
  const memorySlot = $("memory-slot-main");
  if (memorySlot && !state.sampleMode) {
    memory = mountMemory(doc, memorySlot, {
      apiBase,
      fetch: doFetch,
      onOpen: () => {
        panes.openApp?.cancel?.();
        learn?.closePanel?.();
      },
    });
  }

  el.menuToggleBtn?.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    setMenuOpen(!state.menuOpen);
  });

  const keyTarget = doc.addEventListener ? doc : doc.body;
  const onKeyDown = (ev) => {
    if (ev?.key !== "Escape") return;
    if (source.isOpen()) return source.setOpen(false, { focus: true });
    if (picker.menu.isOpen()) return picker.menu.setOpen(false);
    if (needs.isOpen()) return needs.setOpen(false);
    if (browser.isOpen()) browser.setOpen(false);
    else if (missionMenu.isOpen()) missionMenu.close();
    else if (state.resetOpen && !state.resetting) reset.setOpen(false);
    else if (state.menuOpen) setMenuOpen(false);
    else if (state.drawerOpen) drawer.setOpen(false);
  };
  const onDocClick = (ev) => {
    if (state.menuOpen && el.menuWrap && !isInside(ev?.target, el.menuWrap)) setMenuOpen(false);
    if (source.isOpen() && !isInside(ev?.target, el.sourceSelect ?? el.sourceBtn) && !isInside(ev?.target, el.sourceList)) source.setOpen(false);
    // A click outside the mission list or the needs-you list closes it
    if (picker.menu.isOpen() && !isInside(ev?.target, el.missionSelect ?? el.missionPicker) && !isInside(ev?.target, el.missionList)) picker.menu.setOpen(false, { focus: false });
    if (needs.isOpen() && !isInside(ev?.target, el.needsList) && !isInside(ev?.target, el.needsChip)) needs.setOpen(false);
  };
  // Stop paints the body (fleet-stopped): the line under the canvas follows
  const bodyObserver = globalThis.MutationObserver && doc.body ? new MutationObserver(() => panes.renderNow()) : null;
  bodyObserver?.observe(doc.body, { attributes: true, attributeFilter: ["class"] });
  keyTarget.addEventListener("keydown", onKeyDown);
  keyTarget.addEventListener("click", onDocClick);

  // Talk to's picks and the chat's words move the page (the page's own 'picker' / 'chip' events are ignored: no loop);
  // Talk to says which missions wait for the owner (the chip)
  const onMissionSelected = (ev) => {
    const d = ev?.detail ?? {};
    if (d.source !== "talk-to" && d.source !== "chat-words") return;
    void chooseMission(d.missionId, d.source);
  };
  const onMissionsWaiting = (ev) => {
    const list = Array.isArray(ev?.detail?.missions) ? ev.detail.missions : [];
    state.waiting = list.filter((w) => typeof w?.missionId === "string" && w.missionId).map((w) => ({ missionId: w.missionId, name: String(w.name || "Unnamed mission") }));
    needs.render();
  };
  const reloadIfLive = () => state.selectedId && !state.sampleMode && !state.starting && void reloadSelectedMission().catch(() => {});
  const onNeedsYouChat = () => (state.selectedMission?.state === "planned" || state.selectedMission?.state === "blocked") && reloadIfLive();
  const onMissionStopped = (ev) => (!ev?.detail?.missionId || ev.detail.missionId === state.selectedId) && reloadIfLive();
  doc.addEventListener?.("kheira:chat-needs-you", onNeedsYouChat);
  bus?.addEventListener(MISSION_SELECTED, onMissionSelected);
  bus?.addEventListener(MISSIONS_WAITING, onMissionsWaiting);
  bus?.addEventListener("kheira:mission-stopped", onMissionStopped);

  // The embedded canvas asks for "Try again" with a postMessage (it cannot reach this page's state).
  const onMessage = (ev) => {
    if (ev?.origin && win?.location?.origin && ev.origin !== win.location.origin) return;
    const frame = panes.el.frame;
    if (ev?.data?.type === "trellis-canvas-height") {
      const h = Number(ev.data.height);
      if (!Number.isFinite(h) || h <= 0) return;
      const target = frame && (!ev.source || ev.source === frame.contentWindow) ? frame : null;
      if (target?.style) target.style.height = `${Math.ceil(h)}px`;
      return;
    }
    if (ev?.data?.type === "trellis-canvas-closed") {
      // The canvas stream said this app was closed: stop showing it (the canvas must not keep pointing at a closed pane).
      const shown = panes.el.picker?.value;
      const named = ev.data.node_id && ev.data.pane_id ? `${ev.data.node_id}\0${ev.data.pane_id}` : "";
      if (shown && (!named || shown === named)) void panes.closeApp({ machine: false });
      return;
    }
    if (ev?.data?.type !== "trellis-canvas-retry") return;
    void panes.retryFailedApp();
  };
  win?.addEventListener?.("message", onMessage);

  const ready = refresh();

  // Floating mode (full screen app, the chat floats on top); the browser boot asks for it, tests pass mountFloating
  let floatHandle = null;
  let floatClosed = false;
  if (opts.mountFloating || opts.floating === true) {
    void (async () => {
      const mountFloatingFn = opts.mountFloating ?? (await loadOptionalModule("./floating.mjs", "mountFloating"));
      if (mountFloatingFn && !floatClosed) {
        floatHandle = mountFloatingFn(doc, { ...operateFloatingDeps(doc, { fetch: activeFetch() }), storage, window: win ?? undefined });
      }
    })();
  }

  return {
    ready,
    retryFailedApp: panes.retryFailedApp,
    refresh,
    selectMission,
    setDrawerOpen: drawer.setOpen,
    setMenuOpen,
    startSelectedMission: bar.start,
    // The chat's Maximize button is gone from the overlord page (its CSS stays)
    assistMaximize: null,
    setResetDialogOpen: reset.setOpen,
    submitReset: reset.submit,
    state: () => ({ ...state }),
    // No card sizes on the overlord page any more
    cardSize: () => null,
    // How many never-ending requests this page holds (page stream + the canvas when it shows an app)
    connectionBudget() {
      const frame = panes.el.frame;
      const held = Boolean(frame) && !frame.hidden && Boolean(frame.getAttribute?.("src") || frame.src);
      return connectionBudget({ pageStream: !state.sampleMode && Boolean(ES), canvases: [{ visible: true, held }] });
    },
    drawerTabs: drawer.tabs,
    floating: () => floatHandle,
    close() {
      floatClosed = true;
      floatHandle?.destroy?.();
      keyTarget.removeEventListener?.("keydown", onKeyDown);
      keyTarget.removeEventListener?.("click", onDocClick);
      win?.removeEventListener?.("message", onMessage);
      bus?.removeEventListener?.(MISSION_SELECTED, onMissionSelected);
      bus?.removeEventListener?.(MISSIONS_WAITING, onMissionsWaiting);
      bus?.removeEventListener?.("kheira:mission-stopped", onMissionStopped);
      doc.removeEventListener?.("kheira:chat-needs-you", onNeedsYouChat);
      unsubMission?.();
      kanbanHandle?.close?.();
      stopHandle?.close?.();
      stageHandle?.close?.();
      assistHandle?.close?.();
      pageLoader.destroy();
      browser.setOpen(false);
      panes.close();
      learn?.destroy();
      memory?.destroy();
      bodyObserver?.disconnect();
      stopCanvasPoll();
      pageFeed.destroy();
    },
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  mountOperate(document, { floating: true });
}
