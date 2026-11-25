// Trellis Operation page (spec 015 scenario 4, design decisions 8 & 9; tasks.md T206).
// Plain ES module, no build step. All DOM text uses textContent and sessionStorage only.

import { renderAudit } from "./audit-tab.mjs";
import { mountKanban } from "./kanban.mjs";
import { renderModeControl } from "./mode.mjs";
import "./ops.mjs";
import { mountStop } from "./stop.mjs";
import { renderApprovals } from "./tabs-approvals.mjs";
import { renderFindings, renderFindingsList } from "./tabs-findings.mjs";
import { filterPanelPanes } from "./tabs-live.mjs";
import { createTabRegistry } from "./tabs.mjs";

const API_BASE = "/mission/api";
const MISSION_STORAGE_KEY = "trellis.operate.mission";

export const EMPTY_PANE_TEXT = "No pane is open for this mission yet";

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

export function embedCanvasHref(paneKey) {
  if (!paneKey) return "";
  return `/canvas/?pane=${encodeURIComponent(paneKey)}&embed=1`;
}

export function formatPaneLabel(pane) {
  const nodeLabel = pane.node_name || pane.node_id || pane.minion || "node";
  const appLabel = pane.title || pane.app || pane.origin || pane.pane_id;
  return `${nodeLabel} · ${appLabel}`;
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
    throw err;
  }
  return data;
}

function setStatePill(node, missionState) {
  if (!node) return;
  const label = missionState || "No mission";
  node.textContent = label;
  node.className = `status-pill state-${missionState || "draft"}`;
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

export function mountOperate(rootOrDoc, opts = {}) {
  const doc = rootOrDoc?.ownerDocument ?? rootOrDoc ?? (typeof document !== "undefined" ? document : null);
  if (!doc) throw new Error("document is required");
  const getById = (id) => doc.getElementById?.(id) ?? null;

  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = opts.EventSource ?? (typeof EventSource !== "undefined" ? EventSource : null);
  const storage =
    opts.sessionStorage !== undefined
      ? opts.sessionStorage
      : typeof sessionStorage !== "undefined"
        ? sessionStorage
        : null;
  const loc = opts.location ?? (typeof window !== "undefined" ? window.location : { search: "", hash: "" });
  const apiBase = opts.apiBase ?? API_BASE;
  const panesUrl = opts.panesUrl ?? "/api/panes";

  const el = {
    flowSlot: getById("flow-slot"),
    missionState: getById("mission-state"),
    sampleTag: getById("sample-tag"),
    missionPicker: getById("mission-picker"),
    refreshBtn: getById("refresh-missions-btn"),
    stageSlot: getById("stage-slot"),
    modeSlot: getById("mode-slot"),
    ownerLogin: getById("owner-login"),
    stopSlot: getById("stop-slot"),
    feedback: getById("operate-feedback"),
    panePickerMain: getById("pane-picker-main"),
    openMainBtn: getById("open-main-btn"),
    frameMain: getById("canvas-frame-main"),
    emptyMain: getById("canvas-empty-main"),
    panePickerSecond: getById("pane-picker-second"),
    openSecondBtn: getById("open-second-btn"),
    frameSecond: getById("canvas-frame-second"),
    emptySecond: getById("canvas-empty-second"),
    terminalSlot: getById("terminal-slot"),
    kanban: getById("kanban"),
    opsTabs: getById("ops-tabs"),
    assistSlot: getById("assist-slot"),
  };

  const state = {
    missions: [],
    selectedId: "",
    selectedMission: null,
    board: null,
    panes: [],
    sampleMode: false,
    lastError: "",
  };

  let kanbanHandle = null;
  let modeHandle = null;
  let stopHandle = null;
  let stageHandle = null;
  let assistHandle = null;
  let terminalHandle = null;
  let drawerTabs = null;

  function setFeedback(text) {
    state.lastError = text || "";
    if (!el.feedback) return;
    el.feedback.textContent = text || "";
    el.feedback.hidden = !text;
  }

  function applyCanvasChoice(slot, picker, frame, emptyEl, key) {
    if (picker) picker.value = key;
    if (!frame || !emptyEl) return;
    if (!key) {
      frame.hidden = true;
      frame.removeAttribute?.("src");
      if ("src" in frame) frame.src = "";
      emptyEl.textContent = EMPTY_PANE_TEXT;
      emptyEl.hidden = false;
      return;
    }
    const src = embedCanvasHref(key);
    frame.setAttribute?.("src", src);
    frame.src = src;
    frame.hidden = false;
    emptyEl.hidden = true;
  }

  function renderPanePickers() {
    const livePanes = filterPanelPanes({
      board: state.board,
      panes: state.panes,
      surface: "overlord_panel",
    });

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
        opt.textContent = formatPaneLabel(pane);
        picker.appendChild(opt);
      }
    };

    populate(el.panePickerMain);
    populate(el.panePickerSecond);

    const keys = livePanes.map(paneOptionKey);
    const savedMain = readStorage(storage, paneStorageKey(state.selectedId, "main"));
    const savedSecond = readStorage(storage, paneStorageKey(state.selectedId, "second"));

    const defaultMain = keys[0] ?? "";
    const defaultSecond = keys.length > 1 ? keys[1] : "";

    const mainKey =
      savedMain === "__none__" ? "" : savedMain && keys.includes(savedMain) ? savedMain : defaultMain;
    const secondKey =
      savedSecond === "__none__" ? "" : savedSecond && keys.includes(savedSecond) ? savedSecond : defaultSecond;

    applyCanvasChoice("main", el.panePickerMain, el.frameMain, el.emptyMain, mainKey);
    applyCanvasChoice("second", el.panePickerSecond, el.frameSecond, el.emptySecond, secondKey);
  }

  function renderMissionPicker() {
    if (!el.missionPicker) return;
    el.missionPicker.textContent = "";
    if (state.missions.length === 0) {
      const opt = doc.createElement("option");
      opt.value = "";
      opt.textContent = "No missions yet";
      el.missionPicker.appendChild(opt);
      return;
    }
    for (const m of state.missions) {
      const opt = doc.createElement("option");
      opt.value = m.mission_id;
      const label = m.objective || m.text || m.mission_id;
      opt.textContent = `${m.mission_id} [${m.state}] — ${label.slice(0, 60)}`;
      if (m.mission_id === state.selectedId) opt.selected = true;
      el.missionPicker.appendChild(opt);
    }
    el.missionPicker.value = state.selectedId;
  }

  function mountDrawerTabs() {
    if (!el.opsTabs) return;
    el.opsTabs.textContent = "";
    const reg = createTabRegistry();
    reg.registerTab({ id: "approvals", label: "Approvals", surfaces: ["page"], order: 10, render: renderApprovals });
    reg.registerTab({ id: "alerts", label: "Alerts", surfaces: ["page"], order: 20, render: renderAlertsTab });
    reg.registerTab({ id: "audit", label: "Audit", surfaces: ["page"], order: 30, render: renderAudit });
    reg.registerTab({ id: "findings", label: "Findings", surfaces: ["page"], order: 40, render: renderFindings });
    drawerTabs = reg.mountTabs(
      el.opsTabs,
      "page",
      {
        missionId: state.selectedId,
        board: state.board,
        api: { base: apiBase },
        apiBase,
        fetch: doFetch,
        EventSource: ES,
      },
      { location: loc },
    );
  }

  async function mountDynamicSlots() {
    const mountStage = opts.mountStageBar ?? (await loadOptionalModule("./stage-bar.mjs", "mountStageBar"));
    if (el.stageSlot) {
      if (mountStage) {
        stageHandle?.close?.();
        stageHandle = mountStage(el.stageSlot, {
          mission: state.selectedMission,
          missionId: state.selectedId,
          apiBase,
          fetch: doFetch,
          EventSource: ES,
        });
      } else {
        renderPlaceholder(doc, el.stageSlot, "Stage bar");
      }
    }

    const mountTerm = opts.mountTerminal ?? (await loadOptionalModule("./terminal.mjs", "mountTerminal"));
    if (el.terminalSlot) {
      if (mountTerm) {
        terminalHandle?.close?.();
        terminalHandle = mountTerm(el.terminalSlot, {
          missionId: state.selectedId,
          apiBase,
          fetch: doFetch,
          EventSource: ES,
        });
      } else {
        renderPlaceholder(doc, el.terminalSlot, "Terminal ready in T209");
      }
    }

    const mountAssistFn = opts.mountAssist ?? (await loadOptionalModule("./assist-panel.mjs", "mountAssist"));
    if (el.assistSlot) {
      if (mountAssistFn) {
        assistHandle?.close?.();
        assistHandle = mountAssistFn(el.assistSlot, {
          screen: "operate",
          missionId: state.selectedId,
          mission: state.selectedMission,
          apiBase,
          fetch: doFetch,
        });
      } else {
        renderPlaceholder(doc, el.assistSlot, "Agent Chat ready in T205");
      }
    }

    const mountFlowFn = opts.mountFlowNav ?? (await loadOptionalModule("./flow-nav.mjs", "mountFlowNav"));
    if (el.flowSlot && mountFlowFn) {
      mountFlowFn(el.flowSlot, { current: "operate", missionId: state.selectedId, apiBase, fetch: doFetch });
    }
  }

  function mountStaticControls() {
    if (el.stopSlot && !el.stopSlot.dataset?.stopMounted) {
      const stopFn = opts.mountStop ?? mountStop;
      stopHandle = stopFn(el.stopSlot, { doc, fetch: doFetch, EventSource: ES });
    }
    if (el.modeSlot && !el.modeSlot.dataset?.modeMounted) {
      modeHandle = renderModeControl(el.modeSlot, {
        missionId: state.selectedId,
        apiBase,
        fetch: doFetch,
        EventSource: ES,
        autoRefresh: !state.sampleMode && Boolean(state.selectedId),
      });
    } else if (modeHandle?.setMission && state.selectedId) {
      modeHandle.setMission(state.selectedId);
    }
  }

  async function selectMission(missionId) {
    state.selectedId = missionId || "";
    if (state.selectedId) writeStorage(storage, MISSION_STORAGE_KEY, state.selectedId);
    state.selectedMission = state.missions.find((m) => m.mission_id === state.selectedId) ?? null;
    setStatePill(el.missionState, state.selectedMission?.state || "");
    renderMissionPicker();

    if (state.sampleMode) {
      state.board = SAMPLE_FIXTURE.board;
      state.panes = SAMPLE_FIXTURE.panes;
    } else if (state.selectedId && doFetch) {
      const [boardData, panesData] = await Promise.all([
        apiJson(doFetch, `${apiBase}/${encodeURIComponent(state.selectedId)}/kanban`, {
          headers: { Accept: "application/json" },
        }).catch(() => null),
        apiJson(doFetch, panesUrl, { headers: { Accept: "application/json" } }).catch(() => null),
      ]);
      state.board = boardData;
      state.panes = Array.isArray(panesData?.panes) ? panesData.panes : [];
    } else {
      state.board = null;
      state.panes = [];
    }

    renderPanePickers();

    if (el.kanban) {
      kanbanHandle?.close?.();
      const kanbanFn = opts.mountKanban ?? mountKanban;
      kanbanHandle = kanbanFn(el.kanban, {
        missionId: state.selectedId,
        apiBase,
        fetch: state.sampleMode
          ? async () => ({ ok: true, status: 200, json: async () => state.board })
          : doFetch,
        EventSource: state.sampleMode ? null : ES,
      });
    }

    mountStaticControls();
    mountDrawerTabs();
    await mountDynamicSlots();
  }

  async function refresh(preferId = "") {
    const queryId = new URLSearchParams(loc?.search || "").get("mission") || "";
    const rememberedId = readStorage(storage, MISSION_STORAGE_KEY) || "";
    const desiredId = preferId || queryId || rememberedId;

    if (!doFetch) {
      state.sampleMode = true;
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
      const data = await apiJson(doFetch, `${apiBase}/missions`, {
        headers: { Accept: "application/json" },
      });
      state.sampleMode = false;
      setFeedback("");
      if (el.sampleTag) el.sampleTag.hidden = true;
      if (el.ownerLogin) el.ownerLogin.textContent = data.login || "—";
      state.missions = Array.isArray(data.missions) ? data.missions : [];
      const targetId =
        (desiredId && state.missions.some((m) => m.mission_id === desiredId) ? desiredId : "") ||
        state.missions[0]?.mission_id ||
        "";
      await selectMission(targetId);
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
  }

  function wirePaneControl(slot, picker, openBtn, frame, emptyEl) {
    const commit = () => {
      const val = picker?.value || "";
      writeStorage(storage, paneStorageKey(state.selectedId, slot), val || "__none__");
      applyCanvasChoice(slot, picker, frame, emptyEl, val);
    };
    picker?.addEventListener("change", commit);
    openBtn?.addEventListener("click", commit);
  }

  wirePaneControl("main", el.panePickerMain, el.openMainBtn, el.frameMain, el.emptyMain);
  wirePaneControl("second", el.panePickerSecond, el.openSecondBtn, el.frameSecond, el.emptySecond);

  el.missionPicker?.addEventListener("change", () => {
    void selectMission(el.missionPicker.value);
  });
  el.refreshBtn?.addEventListener("click", () => {
    void refresh(state.selectedId);
  });

  const ready = refresh();

  return {
    ready,
    refresh,
    selectMission,
    state: () => ({ ...state }),
    drawerTabs: () => drawerTabs,
    close() {
      kanbanHandle?.close?.();
      modeHandle?.destroy?.();
      stopHandle?.close?.();
      stageHandle?.close?.();
      assistHandle?.close?.();
      terminalHandle?.close?.();
    },
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  mountOperate(document);
}
