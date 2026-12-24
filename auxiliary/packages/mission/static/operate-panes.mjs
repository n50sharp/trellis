// The Operation page's canvas (spec 015 scenario 4, design decisions 8 & 9; v1.2.0 N32 took it out of mountOperate).
// buildPaneIndex: the one index over the page's four pane lists (the machine's, the owner's, the agents', the minions'),
// built once per change of those lists. createPanesController({ doc, api, state, store, ... }): the shared canvas state,
// the minions' panes, the canvas picker and source list, what the canvas shows, stale panes, Open app and the Terminal.
// All DOM text uses textContent.

import { renderExtOlderNotice } from "./ext-update.mjs";
import { mountOpenApp, postCloseApp } from "./open-app.mjs";
import { createShotView, makeShotOverlay } from "./canvas-view.mjs";
import { filterPanelPanes } from "./tabs-live.mjs";
import { paneLabel } from "./pane-label.mjs";
import { missionLabel } from "./mission-label.mjs";
import {
  isAgentHere,
  isAgentOpenedPane,
  paneKeyOf,
  sameAppPane,
  parseCanvasSourceKey,
  buildCanvasSourceGroups,
  formatCanvasNowLine,
} from "./canvas-slots.mjs";
import { isOpenMission, missionFullName, missionRowPill } from "./operate-startbar.mjs";

/** The mission id Open app / Close use with "No mission" (mission/src/openapp/service.ts NO_MISSION_ID): the pane is tied to no mission. */
export const NO_MISSION_APP_ID = "_none";
export const EMPTY_PANE_TEXT = "No pane is open for this mission yet";

export function embedCanvasHref(paneKey, navError = "") {
  if (!paneKey) return "";
  // navError: why the machine could not reach the pane's address; the canvas shows it instead of a blank frame
  return `/canvas/?pane=${encodeURIComponent(paneKey)}&embed=1${navError ? `&nav_error=${encodeURIComponent(navError)}` : ""}`;
}

/**
 * True only for panes opened by a mission that is no longer running.
 * Owner-opened panes and attached browser_ext tabs are never stale/closable from here.
 */
export function isStaleMissionPane(pane, { missions = [], ownerPanes = [] } = {}) {
  if (!pane?.pane_id) return false;
  if (pane.source === "browser_ext") return false;
  if (pane.source === "owner_open_app" || pane.opened_by === "owner" || pane.opened_by === "overlord") return false;
  const key = paneKeyOf(pane);
  if (ownerPanes.some((o) => paneKeyOf(o) === key)) return false;
  const byMission = pane.source === "mission_task" || pane.opened_by === "mission" || Boolean(pane.mission_id) || Boolean(pane.mission_name);
  if (!byMission) return false;
  if (pane.mission_id) {
    const m = missions.find((x) => x.mission_id === pane.mission_id);
    return !m || m.state !== "running";
  }
  return !missions.some((x) => x.state === "running");
}

/**
 * Open missions running on or assigned to `nodeId` (matched by node_id, name/host, machine.current, minionPanes, or board).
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

/**
 * The one index of every pane the page knows.
 * - byKey: pane key -> { pane, origin }, the owner's row first, then an agent's, the machine's own (`panes`), a minion's;
 *   origin "minion" means the pane is only on a minion (watched as a picture, never taken over here).
 * - forMission: the board's panes that are open somewhere, then the owner's and the agents' panes not on the board (once each).
 * - grouped: node id -> that minion's panes not already in forMission (the picker lists them under the minion's name).
 * - known: forMission + grouped (the picker's list); all: known + the machine's panes that are not on the board (the source list).
 */
export function buildPaneIndex({ board = null, panes = [], ownerPanes = [], agentPanes = [], minionPanes = [] }) {
  const byKey = new Map();
  for (const [origin, list] of [["owner", ownerPanes], ["agent", agentPanes], ["machine", panes], ["minion", minionPanes]]) {
    for (const pane of list) {
      const key = paneKeyOf(pane);
      if (key && !byKey.has(key)) byKey.set(key, { pane, origin });
    }
  }
  const openIds = new Set([...panes, ...ownerPanes, ...agentPanes, ...minionPanes].map((p) => p?.pane_id).filter(Boolean));
  const forMission = filterPanelPanes({ board, panes, surface: "overlord_panel" }).filter((p) => openIds.has(p.pane_id));
  const listed = new Set(forMission.map(paneKeyOf));
  for (const p of [...ownerPanes, ...agentPanes]) {
    if (listed.has(paneKeyOf(p))) continue;
    listed.add(paneKeyOf(p));
    forMission.push(p);
  }
  const grouped = new Map();
  for (const p of minionPanes) {
    if (!listed.has(paneKeyOf(p))) grouped.set(p.node_id, [...(grouped.get(p.node_id) ?? []), p]);
  }
  const known = [...forMission, ...[...grouped.values()].flat()];
  const all = [...known];
  const seen = new Set(known.map(paneKeyOf));
  for (const p of panes) {
    const key = paneKeyOf(p);
    if (key && !seen.has(key)) {
      seen.add(key);
      all.push(p);
    }
  }
  return { byKey, forMission, grouped, known, all, find: (key) => byKey.get(key)?.pane ?? null };
}

export function renderPlaceholder(doc, slotEl, text) {
  if (!slotEl || slotEl.children?.length > 0) return;
  const p = doc.createElement("p");
  p.className = "slot-placeholder";
  p.textContent = text;
  slotEl.replaceChildren(p);
}

const PLAN_COLUMNS = [
  ["needs_you", "Needs you"],
  ["in_progress", "In progress"],
  ["assigned", "Assigned"],
  ["todo", "To do"],
  ["blocked", "Blocked"],
  ["done", "Done"],
];

function boardColumns(board) {
  return board?.columns && typeof board.columns === "object" ? board.columns : {};
}

function boardTasksWithColumn(board) {
  const cols = boardColumns(board);
  const rows = [];
  for (const [colKey, colLabel] of PLAN_COLUMNS) {
    for (const task of Array.isArray(cols[colKey]) ? cols[colKey] : []) rows.push({ colKey, colLabel, task });
  }
  return rows;
}

function emptyLine(doc, container, text) {
  const p = doc.createElement("p");
  p.className = "canvas-view-empty";
  p.textContent = text;
  container.replaceChildren(p);
}

function renderCanvasTasks(doc, container, board, { picked, nameOf }) {
  const rows = boardTasksWithColumn(board);
  if (rows.length === 0) return emptyLine(doc, container, picked ? "No assigned tasks for this mission yet." : "Pick a mission to see its tasks.");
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
    const steps = Array.isArray(task?.steps) ? task.steps : [];
    const metaParts = [nameOf(task?.minion), steps.length > 0 ? `${steps.length} step${steps.length === 1 ? "" : "s"}` : ""].filter(Boolean);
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

function renderCanvasPlan(doc, container, board, { picked, nameOf }) {
  const cols = boardColumns(board);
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
      const who = nameOf(task?.minion);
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
  if (sections.length === 0) return emptyLine(doc, container, picked ? "No plan steps for this mission yet." : "Pick a mission to see its plan.");
  container.replaceChildren(...sections);
}

/**
 * The page has ONE canvas ("main"); its picker lists every pane, so any pane is shown by choosing it.
 * deps: api { base, fetch, get(url), send(url, body) }, state (mountOperate's), store { get, set } (sessionStorage),
 * source (canvas-source-list.mjs), setFeedback, chooseMission, stopped() (Stop is on), onOpenApp (Open app opened).
 */
export function createPanesController({ doc, api, state, store, opts, source, setFeedback, chooseMission, stopped, onOpenApp }) {
  const $ = (id) => doc.getElementById(id);
  const el = {
    picker: $("pane-picker-main"),
    frame: $("canvas-frame-main"),
    empty: $("canvas-empty-main"),
    // The no-mission state in the canvas (r198-no-mission.png)
    noMission: $("canvas-no-mission-main"),
    tasks: $("canvas-tasks-main"),
    plan: $("canvas-plan-main"),
    now: $("canvas-now-main"),
    shot: $("canvas-shot-main"),
    shotNote: $("canvas-shot-note-main"),
    // The notice inside the canvas when the tab on screen comes through an add-on older than Kheira
    extNote: $("canvas-ext-note-main"),
    agentNote: $("canvas-agent-note-main"),
    terminal: $("terminal-slot"),
    sourceList: $("canvas-source-list"),
  };
  const slotKey = () => `trellis.operate.pane.${state.selectedId || "none"}.main`;
  const ownerPanesKey = () => `trellis.operate.openapps.${state.selectedId || "none"}`;
  // With "No mission" the shared canvas state lives under the no-mission id (_none), like Open app; every screen on No mission shares it
  const canvasStateUrl = () => `${api.base}/missions/${encodeURIComponent(state.selectedId || NO_MISSION_APP_ID)}/canvas-state`;

  // The index is built again only when one of its lists was replaced (the lists are never changed in place)
  let index = null;
  let indexed = [];
  const paneIndex = () => {
    const lists = [state.board, state.panes, state.ownerPanes, state.agentPanes, state.minionPanes];
    if (!index || lists.some((list, i) => list !== indexed[i])) {
      index = buildPaneIndex(state);
      indexed = lists;
    }
    return index;
  };
  const isMinionOnly = (key) => paneIndex().byKey.get(key)?.origin === "minion";

  let probeSeq = 0;
  let shownKey = "";
  let pendingTerminalNode = "";
  let terminal = null;
  let agentMissionId = "";
  let seededAgentPanes = false;
  const seenAgentKeys = new Set();
  let autoAgentKey = "";
  let lastServerSlot;
  const askedPaneLists = new Set();
  const sourceItemByKey = new Map();
  let staleWrap = null;

  function loadOwnerPanes() {
    try {
      const v = JSON.parse(store.get(ownerPanesKey()) || "[]");
      state.ownerPanes = Array.isArray(v) ? v.filter((p) => p && p.pane_id && p.node_id) : [];
    } catch {
      state.ownerPanes = [];
    }
  }
  const saveOwnerPanes = () => store.set(ownerPanesKey(), JSON.stringify(state.ownerPanes));

  /** Takes an answer of the shared canvas state as the page's view; false when it is not one. */
  function applyView(v) {
    if (!v || typeof v.rev !== "string" || !Array.isArray(v.owner_panes) || !Array.isArray(v.agent_panes)) return false;
    state.canvasServer = true;
    state.canvasRev = v.rev;
    // The pane the mission's agent acts in ("agent is here") and the add-on version this Kheira ships
    state.agentPaneKey = typeof v.agent_pane === "string" ? v.agent_pane : "";
    // The owner's pick holds until the owner changes it (no automatic switch while it does)
    state.ownerPick = v.owner_pick === true;
    if (typeof v.ext_current === "string") state.extCurrent = v.ext_current;
    state.ownerPanes = v.owner_panes.filter((p) => p && p.pane_id && p.node_id);
    state.agentPanes = v.agent_panes.filter((p) => p && p.pane_id && p.node_id);
    // Only the one canvas's slot is read; a second slot saved by an older Kheira is ignored
    state.serverSlots = v.slots && typeof v.slots === "object" && v.slots.main !== undefined ? { main: v.slots.main } : {};
    return true;
  }

  /** Reads the shared canvas state; true when it changed (the picker needs a redraw). */
  async function loadCanvasState() {
    if (state.sampleMode || !api.fetch) return false;
    const missionAtStart = state.selectedId;
    try {
      const v = await api.get(canvasStateUrl());
      if (missionAtStart !== state.selectedId || v?.unchanged) return false;
      return applyView(v);
    } catch {
      return false;
    }
  }

  /** Writes one change to the shared state and takes its answer as the new view; false when the page runs without it. */
  async function postCanvas(body) {
    if (!state.canvasServer || state.sampleMode || !api.fetch) return false;
    try {
      return applyView(await api.send(canvasStateUrl(), body));
    } catch {
      return false;
    }
  }

  // ---- watch what a minion's agents see (read-only picture of a pane, every 2 s while on screen; a native window 2-4 times a
  // second while Kheira acts on it, with a ring, a label and a badge drawn over the picture: canvas-view.mjs, v1.4.0 cu9) ----
  const shot = el.shot && api.fetch
    ? createShotView({
        img: el.shot,
        note: el.shotNote,
        overlay: makeShotOverlay(doc, el.shot),
        fetchFrame: async (node, pane) => {
          const v = await api.get(`${api.base}/minion-panes/frame?node=${encodeURIComponent(node)}&pane_id=${encodeURIComponent(pane)}`);
          if (typeof v?.image !== "string") throw Object.assign(new Error("no picture"), { code: "E_INTERNAL" });
          return v.act ? { image: v.image, act: v.act } : v.image;
        },
        every: opts.shotSetInterval ?? setInterval,
        stopEvery: opts.shotClearInterval ?? clearInterval,
        // No card sizes any more, so the one canvas is on screen whenever the page is
        visible: () => doc.visibilityState !== "hidden",
        nameOf: (node) => state.minionNodes[node]?.name || "",
        isOffline: (node) => state.minionNodes[node]?.online === false,
      })
    : null;
  const onVisibility = () => shot?.visibilityChanged();
  doc.addEventListener?.("visibilitychange", onVisibility);

  // A minion's panes (the owner's attached tabs, apps opened there) do not depend on a mission: listed with No mission too
  async function applyMachines(machines) {
    if (state.sampleMode || !api.fetch) return false;
    const before = JSON.stringify([state.machines, state.minionPanes, state.minionNodes, state.machineNames]);
    const list = Array.isArray(machines) ? machines.filter((m) => m?.node_id) : [];
    const nodes = {};
    const rows = [];
    const names = {};
    for (const m of list) {
      // Every picker entry names its machine, the main machine's own panes too
      names[m.node_id] = m.name || m.host || m.node_id;
      if (m.role === "overlord" || m.overlord) continue;
      const name = m.name || m.host || m.node_id;
      const online = m.online === true;
      nodes[m.node_id] = { name, online };
      const old = state.minionPanes.filter((p) => p.node_id === m.node_id);
      if (!online) {
        rows.push(...old);
        continue;
      }
      try {
        const v = await api.get(`${api.base}/minion-panes?node=${encodeURIComponent(m.node_id)}`);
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

  /** Reads which minions are online and the panes open on each; true when the list changed. */
  async function loadMinionPanes() {
    if (state.sampleMode || !api.fetch || doc.visibilityState === "hidden") return false;
    try {
      return await applyMachines((await api.get(`${api.base}/machines`))?.machines);
    } catch {
      return false;
    }
  }

  function syncNoMission(key = el.picker?.value || "") {
    if (el.noMission) el.noMission.hidden = Boolean(state.selectedId) || Boolean(key) || state.sampleMode;
  }

  /** A new mission is shown: its canvas state is read again, its own Open app list comes back from the browser. */
  function resetForMission() {
    state.canvasServer = false;
    state.canvasRev = "";
    state.serverSlots = {};
    state.ownerPick = false;
    state.agentPanes = [];
    shownKey = "";
    syncNoMission("");
    loadOwnerPanes();
  }

  function showEmptyCanvas() {
    el.frame.hidden = true;
    el.frame.removeAttribute?.("src");
    if ("src" in el.frame) el.frame.src = "";
    if (el.frame.style) el.frame.style.height = "";
    el.empty.textContent = EMPTY_PANE_TEXT;
    el.empty.hidden = false;
  }

  function renderNow() {
    if (el.now) el.now.textContent = formatCanvasNowLine({ stopped: stopped(), board: state.board, machines: state.machines });
  }

  function renderAgentNote(label) {
    if (!el.agentNote) return;
    el.agentNote.textContent = label ? `The agent is working in ${label}` : "";
    el.agentNote.hidden = !label;
  }

  function syncSource(key) {
    source.showLabel(sourceItemByKey.get(key));
    for (const opt of el.sourceList?.querySelectorAll?.('[role="option"]') ?? []) {
      const optKey = opt.dataset?.key ?? opt.getAttribute?.("data-key") ?? "";
      opt.setAttribute("aria-selected", optKey === key ? "true" : "false");
    }
  }

  const machineName = (nodeId) => (nodeId && typeof nodeId === "string" ? state.machineNames[nodeId] || state.minionNodes[nodeId]?.name || "" : "");

  /** Puts `key` on the canvas: a pane (its app, or a minion's picture), a Terminal, the tasks or the plan. */
  async function show(key, keep = false) {
    if (el.picker) el.picker.value = key;
    syncSource(key);
    syncNoMission(key);
    const parsed = parseCanvasSourceKey(key);
    // A tab whose add-on is older than Kheira says so inside the canvas (its picture may stop moving)
    renderExtOlderNotice(el.extNote, parsed.kind === "pane" ? paneIndex().find(key) : null, state.extCurrent);
    openApp?.setClosable(parsed.kind === "pane");

    if (parsed.kind === "terminal" || parsed.kind === "tasks" || parsed.kind === "plan") {
      ++probeSeq;
      shot?.stop();
      if (el.frame) {
        el.frame.hidden = true;
        el.frame.removeAttribute?.("src");
        if ("src" in el.frame) el.frame.src = "";
      }
      for (const node of [el.shot, el.shotNote, el.empty, el.agentNote]) if (node) node.hidden = true;
      if (el.terminal) el.terminal.hidden = parsed.kind !== "terminal";
      const view = { picked: Boolean(state.selectedId), nameOf: machineName };
      if (el.tasks) {
        el.tasks.hidden = parsed.kind !== "tasks";
        if (parsed.kind === "tasks") renderCanvasTasks(doc, el.tasks, state.board, view);
      }
      if (el.plan) {
        el.plan.hidden = parsed.kind !== "plan";
        if (parsed.kind === "plan") renderCanvasPlan(doc, el.plan, state.board, view);
      }
      shownKey = key;
      if (parsed.kind === "terminal") {
        pendingTerminalNode = parsed.nodeId || "";
        if (pendingTerminalNode) terminal?.setNode?.(pendingTerminalNode);
        if (!keep) void terminal?.refresh?.();
      }
      return;
    }

    for (const node of [el.terminal, el.tasks, el.plan]) if (node) node.hidden = true;
    if (!el.frame || !el.empty) return;
    // a poll that changed nothing must not reload the app
    if (keep && key && shownKey === key) return;
    shownKey = "";
    const seq = ++probeSeq;
    shot?.stop();
    showEmptyCanvas();
    if (!key) return;

    // A pane that is only on a minion (an agent's) is watched as a live picture, read-only
    if (shot && isMinionOnly(key)) {
      const [node, pane] = key.split("\0");
      el.empty.hidden = true;
      shownKey = key;
      shot.start(node, pane);
      return;
    }

    const src = embedCanvasHref(key, state.ownerPanes.find((p) => paneKeyOf(p) === key)?.nav_error || "");
    if (!api.fetch) return;
    try {
      const res = await api.fetch(src, { headers: { Accept: "text/html" } });
      if (seq !== probeSeq || !res?.ok) return;
      el.frame.setAttribute("src", src);
      el.frame.src = src;
      el.frame.hidden = false;
      el.empty.hidden = true;
      shownKey = key;
    } catch {
      if (seq === probeSeq) showEmptyCanvas();
    }
  }

  function ensureStaleWrap() {
    if (staleWrap) return staleWrap;
    staleWrap = $("stale-panes-main");
    if (staleWrap) return staleWrap;
    const canvasMain = $("canvas-main") || el.picker?.closest?.(".canvas-panel") || el.picker?.parentNode;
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
    const key = paneKeyOf(pane);
    if (!key) return;
    if (api.fetch && !state.sampleMode) {
      try {
        await postCloseApp(api.fetch, api.base, state.selectedId || NO_MISSION_APP_ID, { node_id: pane.node_id || pane.minion, pane_id: pane.pane_id });
      } catch (err) {
        setFeedback(`Closed here; the machine said: ${err?.message ?? err}`);
      }
    }
    const other = (p) => paneKeyOf(p) !== key;
    state.panes = state.panes.filter(other);
    state.agentPanes = state.agentPanes.filter(other);
    state.minionPanes = state.minionPanes.filter(other);
    if (state.serverSlots.main === key) {
      if (!(await postCanvas({ op: "slot", slot: "main", key: "" }))) store.set(slotKey(), "__none__");
      else state.serverSlots = { ...state.serverSlots, main: "" };
    }
    await render();
  }

  function renderStalePanes(allPanes, labelOpts) {
    const wrap = ensureStaleWrap();
    if (!wrap) return;
    const seen = new Set();
    const stale = [];
    for (const p of allPanes) {
      const key = paneKeyOf(p);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      if (isStaleMissionPane(p, { missions: state.missions, ownerPanes: state.ownerPanes })) stale.push(p);
    }
    wrap.hidden = !stale.length;
    wrap.replaceChildren(...stale.map((pane) => {
      const row = doc.createElement("div");
      row.className = "stale-pane-row";
      const label = doc.createElement("span");
      label.className = "stale-pane-label";
      const text = paneLabel(pane, labelOpts);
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

  const option = (value, text) => {
    const opt = doc.createElement("option");
    opt.value = value;
    opt.textContent = text;
    return opt;
  };

  /** A machine's open mission in the source list; clicking it opens that mission's chat. */
  function missionButton(m, nodeId) {
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "canvas-source-item canvas-source-mission";
    btn.setAttribute("data-mission-id", m.mission_id);
    btn.setAttribute("data-node-id", nodeId);
    btn.dataset.missionId = m.mission_id;
    btn.dataset.nodeId = nodeId;
    btn.title = `Open mission chat: ${missionFullName(m)}`;
    const lbl = doc.createElement("span");
    lbl.className = "canvas-source-item-label";
    lbl.textContent = `Mission: ${missionLabel(m)}`;
    const badge = doc.createElement("span");
    badge.className = "canvas-source-badge";
    badge.textContent = missionRowPill(m);
    btn.append(lbl, badge);
    btn.addEventListener("click", () => {
      source.setOpen(false);
      void chooseMission(m.mission_id, "picker", { readOnly: !isOpenMission(m) });
    });
    return btn;
  }

  /** The source list (machines, their panes and Terminal, the mission's tasks and plan); the picker follows it. */
  function renderSourceList(all, entryText) {
    const taskRows = boardTasksWithColumn(state.board);
    const planSteps = taskRows.reduce((n, r) => n + (Array.isArray(r.task?.steps) ? r.task.steps.length : 0), 0);
    const groups = buildCanvasSourceGroups({
      machines: state.machines,
      panes: all,
      labelForPane: entryText,
      taskCount: taskRows.length,
      planBadge: planSteps > 0 ? `${planSteps} step${planSteps === 1 ? "" : "s"}` : "",
      includePlan: true,
    });
    sourceItemByKey.clear();
    el.sourceList.replaceChildren(...groups.map((group) => {
      // syncSource marks the picked row
      const groupEl = source.group(group, { byKey: sourceItemByKey, selected: null, onPick: (key) => commit(key) });
      const missions = group.nodeId ? missionsForMachine(group.nodeId, { machines: state.machines, missions: state.missions, minionPanes: state.minionPanes, board: state.board }) : [];
      for (const m of missions) groupEl.append(missionButton(m, group.nodeId));
      return groupEl;
    }));
    if (!el.picker) return;
    el.picker.textContent = "";
    el.picker.appendChild(option("", "No pane"));
    for (const group of groups) {
      for (const item of group.items) el.picker.appendChild(option(item.key, item.kind === "terminal" ? `${group.label} · ${item.label}` : item.label));
    }
  }

  /** The picker without a source list: the mission's panes, then each minion's own panes under its name. */
  function renderSelect(index, entryText) {
    if (!el.picker) return;
    el.picker.textContent = "";
    el.picker.appendChild(option("", "No pane"));
    for (const pane of index.forMission) el.picker.appendChild(option(paneKeyOf(pane), entryText(pane)));
    for (const [node, rows] of index.grouped) {
      const group = doc.createElement("optgroup");
      const name = state.minionNodes[node]?.name || rows[0]?.node_name || node;
      group.label = state.minionNodes[node]?.online === false ? `${name} (offline)` : name;
      for (const pane of rows) group.appendChild(option(paneKeyOf(pane), entryText(pane)));
      el.picker.appendChild(group);
    }
  }

  async function render({ keep = false } = {}) {
    const index = paneIndex();
    // Each entry names its machine and "agent is here" / "owner tab" / its session; two entries never read the same
    const machineOf = (pane) => {
      const node = pane?.node_id || pane?.minion || "";
      return state.machineNames[node] || state.minionNodes[node]?.name || pane?.node_name || "";
    };
    const labelOpts = { missionName: (id) => state.missions.find((m) => m.mission_id === id)?.objective || "", machine: machineOf, agentKey: state.agentPaneKey };
    const labelOf = new Map();
    const seenLabels = new Map();
    for (const pane of index.known) {
      const text = paneLabel(pane, labelOpts);
      seenLabels.set(text, (seenLabels.get(text) ?? 0) + 1);
      labelOf.set(paneKeyOf(pane), text);
    }
    const entryText = (pane) => {
      const text = labelOf.get(paneKeyOf(pane)) ?? paneLabel(pane, labelOpts);
      return (seenLabels.get(text) ?? 0) > 1 ? `${text} · ${String(pane.pane_id).slice(-6)}` : text;
    };
    if (el.sourceList) renderSourceList(index.all, entryText);
    else renderSelect(index, entryText);
    renderStalePanes(index.known, labelOpts);

    if (agentMissionId !== state.selectedId) {
      agentMissionId = state.selectedId;
      seededAgentPanes = false;
      seenAgentKeys.clear();
      autoAgentKey = "";
      lastServerSlot = undefined;
    }
    if (state.serverSlots.main !== lastServerSlot) {
      lastServerSlot = state.serverSlots.main;
      autoAgentKey = "";
    }

    const listed = new Set(index.forMission.map(paneKeyOf));
    const knownKeys = new Set(index.known.map(paneKeyOf));
    const hasPaneKey = (key) => Boolean(key) && knownKeys.has(key);
    const hasSourceKey = (key) => hasPaneKey(key) || (Boolean(el.sourceList) && sourceItemByKey.has(key));
    if (autoAgentKey && !hasPaneKey(autoAgentKey)) autoAgentKey = "";

    // The slot comes from the main machine; the browser's own memory is only the fallback when it cannot be read
    const fromServer = state.serverSlots.main === undefined ? null : state.serverSlots.main === "" ? "__none__" : state.serverSlots.main;
    const saved = state.canvasServer ? fromServer : store.get(slotKey());
    // The main machine moved the canvas to a pane of another machine the page has not listed yet: read that machine's panes now
    // (not on the next slow list poll), so the canvas shows the agent's pane at once
    if (saved && saved !== "__none__" && !hasSourceKey(saved) && !askedPaneLists.has(saved)) {
      askedPaneLists.add(saved);
      void loadMinionPanes().then((changed) => (changed ? render({ keep: true }) : undefined)).catch(() => {});
    }

    // Nothing chosen yet and a minion has a pane its agent uses or a tab the owner attached: show it by itself,
    // the most recently active first (kept while it stays valid, so the picture does not jump), and the owner can still pick another
    const autoKeys = state.minionPanes
      .map((p, i) => ({ p, i }))
      .filter(({ p }) => !listed.has(paneKeyOf(p)) && state.minionNodes[p.node_id]?.online !== false)
      .sort((a, b) => (Date.parse(b.p.active_at || "") || 0) - (Date.parse(a.p.active_at || "") || 0) || b.i - a.i)
      .map(({ p }) => paneKeyOf(p));
    const autoMain = (autoKeys.includes(shownKey) ? shownKey : "") || autoKeys[0] || "";
    const defaultKey = index.forMission.map(paneKeyOf)[0] ?? autoMain;

    // While the owner's pick holds, nothing switches the canvas by itself (not a new step, not the agent moving)
    const ownerPickHolds = state.canvasServer && state.ownerPick;
    if (ownerPickHolds) autoAgentKey = "";
    let key = autoAgentKey || (saved === "__none__" ? "" : saved ? (hasSourceKey(saved) ? saved : "") : defaultKey);

    // Any pane an agent opens (source mission_task or agent) is put on the canvas when it is empty or shows the same app;
    // otherwise it is listed in the picker (no second canvas to spill into; the server moves the canvas to the pane the agent acts in).
    const agentOpened = index.known.filter((p) => isAgentOpenedPane(p, state.agentPaneKey));
    const fresh = [];
    for (const p of agentOpened) {
      const k = paneKeyOf(p);
      if (seededAgentPanes && k && !seenAgentKeys.has(k)) fresh.push(p);
      seenAgentKeys.add(k);
    }
    seededAgentPanes = true;
    const listedPane = (k) => (k ? index.known.find((p) => paneKeyOf(p) === k) ?? null : null);
    for (const p of fresh) {
      if (!ownerPickHolds && (!key || sameAppPane(listedPane(key), p))) {
        key = paneKeyOf(p);
        autoAgentKey = key;
      }
    }

    // The canvas shows the owner's pick, not the agent's pane: a small plain line says where the agent works
    const agentPane = state.agentPaneKey ? index.known.find((p) => isAgentHere(p, state.agentPaneKey)) ?? null : null;
    renderAgentNote(agentPane && !isAgentHere(listedPane(key), state.agentPaneKey) ? entryText(agentPane) : "");
    renderNow();
    await show(key, keep);
  }

  /** The owner picked `key` (picker or source list): every screen on this mission follows (shared state), else this browser keeps it. */
  function commit(key) {
    if (el.picker) el.picker.value = key;
    autoAgentKey = "";
    if (state.canvasServer) {
      state.serverSlots = { ...state.serverSlots, main: key };
      // The owner's pick holds; picking the agent's own pane (or No pane) follows the agent again
      state.ownerPick = Boolean(key) && key !== state.agentPaneKey;
      if (key && key === state.agentPaneKey) renderAgentNote(""); // shows the agent's pane now: no wait for the poll
      void postCanvas({ op: "slot", slot: "main", key });
    } else {
      store.set(slotKey(), key || "__none__");
    }
    void show(key);
  }

  /** The owner's new pane goes on the canvas and stays in the picker; on a page without the shared state this browser keeps it. */
  async function addOwnerPane(row) {
    if (!(await postCanvas({ op: "add_pane", pane: row, slot: "main" }))) store.set(slotKey(), paneKeyOf(row));
    await render();
  }

  /** "Open app..." succeeded: the pane shows in the canvas at once and stays in the picker. Desktop apps have no canvas pane. */
  async function onAppOpened(pane) {
    if (String(pane?.pane_id || "").startsWith("desktop:") || pane?.desktop_app) return;
    const key = paneKeyOf(pane);
    if (!state.ownerPanes.some((p) => paneKeyOf(p) === key)) {
      state.ownerPanes = [...state.ownerPanes, {
        pane_id: pane.pane_id,
        node_id: pane.node_id,
        node_name: pane.node_name,
        title: pane.title || pane.url,
        origin: pane.url,
        app: pane.url,
        url: pane.url,
        source: pane.source || "owner_open_app",
        ...(pane.opened_by ? { opened_by: pane.opened_by } : {}),
      }];
      if (!state.canvasServer) saveOwnerPanes();
    }
    await addOwnerPane(state.ownerPanes.find((p) => paneKeyOf(p) === key));
  }

  /** The machine could not reach the address but kept the pane: show it with the reason (the canvas draws the overlay). */
  async function onAppFailed(pane) {
    const key = paneKeyOf(pane);
    const row = { pane_id: pane.pane_id, node_id: pane.node_id, node_name: pane.node_name, title: pane.url, origin: pane.url, app: pane.url, nav_error: pane.nav_error };
    const at = state.ownerPanes.findIndex((p) => paneKeyOf(p) === key);
    state.ownerPanes = at >= 0 ? state.ownerPanes.map((p, i) => (i === at ? row : p)) : [...state.ownerPanes, row];
    if (!state.canvasServer) saveOwnerPanes();
    await addOwnerPane(row);
  }

  /**
   * "Close app" on the canvas: ask the machine to close what it shows (an owner app, an agent's app, an attached browser
   * tab), drop it from the picker. machine=false: the app is already gone (the canvas said "This app was closed").
   */
  async function closeApp({ machine = true } = {}) {
    const key = el.picker?.value || "";
    const owned = state.ownerPanes.some((p) => paneKeyOf(p) === key);
    const [keyNode, keyPane] = key.split("\0");
    const pane = paneIndex().find(key) ?? (keyNode && keyPane ? { node_id: keyNode, pane_id: keyPane } : null);
    if (!pane) return;
    if (machine && api.fetch && !state.sampleMode) {
      try {
        await postCloseApp(api.fetch, api.base, state.selectedId || NO_MISSION_APP_ID, { node_id: pane.node_id || pane.minion, pane_id: pane.pane_id });
        if (pane.source === "browser_ext") setFeedback("Tab detached from Kheira; the tab stays open in Edge.");
      } catch (err) {
        // the machine may be offline or the pane already gone: say so, still take it off this page
        setFeedback(`Closed here; the machine said: ${err?.message ?? err}`);
      }
    }
    const shared = owned ? await postCanvas({ op: "remove_pane", key }) : await postCanvas({ op: "slot", slot: "main", key: "" });
    if (!owned) {
      if (!shared) store.set(slotKey(), "__none__");
      else state.serverSlots = { ...state.serverSlots, main: "" };
    } else if (!shared) {
      state.ownerPanes = state.ownerPanes.filter((p) => paneKeyOf(p) !== key);
      saveOwnerPanes();
      if ((el.picker?.value || "") === key) store.set(slotKey(), "__none__");
    }
    await render();
  }

  /** "Try again" on a failed pane: close it on the machine, then open the same address once more. */
  async function retryFailedApp() {
    const pane = state.ownerPanes.find((p) => paneKeyOf(p) === (el.picker?.value || ""));
    if (!pane?.nav_error) return false;
    await closeApp();
    await openApp?.retry({ node_id: pane.node_id, url: pane.app });
    return true;
  }

  const openAppSlot = $("open-app-slot-main");
  const openApp = openAppSlot
    ? mountOpenApp(doc, openAppSlot, {
        canvas: "main",
        apiBase: api.base,
        fetch: api.fetch,
        getMissionId: () => (state.sampleMode ? "" : state.selectedId || NO_MISSION_APP_ID), // Open app works with "No mission"
        onOpened: (pane) => void onAppOpened(pane),
        onFailed: (pane) => void onAppFailed(pane),
        onClose: () => void closeApp(),
        onOpen: onOpenApp,
      })
    : null;

  el.picker?.addEventListener("change", () => commit(el.picker.value || ""));
  if (el.frame && el.empty) el.frame.addEventListener("error", showEmptyCanvas);

  /** The pane the canvas shows right now, for Agent Chat: [{node, pane_id, app?}] (one canvas). */
  function canvasPanes() {
    const key = el.picker?.value || "";
    const [node, paneId] = key.split("\0");
    if (!node || !paneId) return [];
    const row = paneIndex().find(key);
    const app = row?.app || row?.origin || "";
    return [{ node, pane_id: paneId, ...(app ? { app: String(app) } : {}) }];
  }

  function getCanvasContext() {
    const p = paneIndex().find(el.picker?.value || "");
    const main = p ? { node_id: p.node_id || p.minion || "", pane_id: p.pane_id, url: p.url || p.origin || p.app || "", title: p.title || p.app || p.origin || p.pane_id } : null;
    return { main_canvas: main, second_canvas: null }; // there is no second canvas (the field stays for the chat's context shape)
  }

  /** Agent Chat's fetch: every message it posts carries what the canvas shows. */
  function assistFetch(baseFetch) {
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

  function mountTerminal(mount, ctx) {
    if (!el.terminal) return;
    if (!mount) return renderPlaceholder(doc, el.terminal, "Terminal ready in T209");
    terminal?.close?.();
    terminal = mount(el.terminal, ctx);
    if (pendingTerminalNode) terminal?.setNode?.(pendingTerminalNode);
  }

  return {
    el,
    openApp,
    canvasStateUrl,
    applyView,
    applyMachines,
    loadCanvasState,
    loadMinionPanes,
    resetForMission,
    render,
    renderNow,
    retryFailedApp,
    closeApp,
    canvasPanes,
    getCanvasContext,
    assistFetch,
    mountTerminal,
    shownKey: () => shownKey,
    find: (key) => paneIndex().byKey.get(key) ?? null,
    close() {
      terminal?.close?.();
      openApp?.close();
      doc.removeEventListener?.("visibilitychange", onVisibility);
      shot?.stop();
    },
  };
}
