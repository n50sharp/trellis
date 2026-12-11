// D78 (Kheira v1.0.3): Shared helpers for agent-opened panes on Operation & minion canvases.
// R180 (v1.0.20): a pane counts as the agent's when the agent of the selected mission/session acts in it, whoever opened it (an owner's
// attached tab included): the main machine names that pane (canvas-state agent_pane / minion panes agent_pane), and the picker says
// "agent is here" / "owner tab" / the session using it.

/** `<node>\0<pane>` (the picker's option value). */
export function paneKeyOf(pane) {
  if (!pane?.pane_id) return "";
  return `${pane.node_id || pane.minion || ""}\0${pane.pane_id}`;
}

/** True when `agentKey` (`<node>\0<pane>`, or a bare pane id / `\0<pane>` on the minion page) names this pane. */
export function isAgentHere(pane, agentKey) {
  if (!pane?.pane_id || typeof agentKey !== "string" || !agentKey) return false;
  const at = agentKey.indexOf("\0");
  if (at < 0) return agentKey === pane.pane_id;
  const node = agentKey.slice(0, at);
  return agentKey.slice(at + 1) === pane.pane_id && (!node || node === (pane.node_id || pane.minion || ""));
}

/** True when a pane is the agent's: opened by an agent (task agent or chat helper), or the pane the agent acts in now (agentKey). */
export function isAgentOpenedPane(pane, agentKey = "") {
  return Boolean(pane && (pane.source === "mission_task" || pane.source === "agent" || isAgentHere(pane, agentKey)));
}

/** R180: who a pane is for, in plain words: "owner tab" (an attached tab) or who opened it, "agent is here", and the session using it. */
export function paneWho(pane, { agentKey = "", opener = "" } = {}) {
  if (!pane) return [];
  const out = [];
  if (pane.source === "browser_ext") out.push("owner tab");
  else if (opener) out.push(opener);
  if (isAgentHere(pane, agentKey)) out.push("agent is here");
  const session = typeof pane.session_name === "string" ? pane.session_name.trim().slice(0, 40) : "";
  if (session && !out.includes(session)) out.push(session);
  return out;
}

function originOf(raw) {
  if (typeof raw !== "string" || !raw.trim()) return "";
  try {
    const u = new URL(raw.trim());
    return u.protocol === "http:" || u.protocol === "https:" ? u.origin.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Normalized app identity: URL origin when available, else trimmed lowercase app/title. */
export function paneAppOrigin(pane) {
  if (!pane) return "";
  return originOf(pane.url) || originOf(pane.origin) || originOf(pane.app);
}

/** True when two panes show the same app (same URL/origin, or same app name / title when no URL origin). */
export function sameAppPane(a, b) {
  if (!a || !b) return false;
  const oa = paneAppOrigin(a);
  const ob = paneAppOrigin(b);
  if (oa && ob) return oa === ob;
  const appA = typeof a.app === "string" ? a.app.trim().toLowerCase() : "";
  const appB = typeof b.app === "string" ? b.app.trim().toLowerCase() : "";
  if (appA && appB) return appA === appB;
  const titleA = typeof a.title === "string" ? a.title.trim().toLowerCase() : "";
  const titleB = typeof b.title === "string" ? b.title.trim().toLowerCase() : "";
  return Boolean(titleA && titleB && titleA === titleB);
}

// ---- R198-D: unified canvas source picker keys, grouping, and one-line "now" feed ----

export const SOURCE_TASKS = "src:tasks";
export const SOURCE_PLAN = "src:plan";

/** Source key for a machine's Terminal inside the canvas source picker. */
export function sourceKeyTerminal(nodeId) {
  return `src:terminal:${typeof nodeId === "string" ? nodeId : ""}`;
}

/** Parses any canvas source picker key into its structured kind. */
export function parseCanvasSourceKey(key) {
  if (!key || typeof key !== "string") return { kind: "none" };
  if (key === SOURCE_TASKS) return { kind: "tasks" };
  if (key === SOURCE_PLAN) return { kind: "plan" };
  if (key.startsWith("src:terminal:")) return { kind: "terminal", nodeId: key.slice("src:terminal:".length) };
  const sep = key.indexOf("\0");
  if (sep >= 0) return { kind: "pane", nodeId: key.slice(0, sep), paneId: key.slice(sep + 1), key };
  return { kind: "pane", nodeId: "", paneId: key, key };
}

/** Short plain-English kind badge shown next to browser tabs and desktop apps in the source picker. */
export function paneKindBadge(pane) {
  if (!pane || typeof pane !== "object") return "";
  if (pane.source === "browser_ext") return "tab";
  if (String(pane.pane_id || "").startsWith("desktop:") || pane.desktop_app) return "native app";
  return "";
}

/**
 * Builds machine-grouped source entries (every pane, tab, native app, and Terminal per machine)
 * plus the mission group ("Assigned tasks" and optionally "Plan"). Nothing is hidden.
 */
export function buildCanvasSourceGroups({
  machines = [],
  panes = [],
  labelForPane = null,
  taskCount = 0,
  planBadge = "",
  includePlan = true,
  missionGroupLabel = "This mission",
} = {}) {
  const machineList = Array.isArray(machines) ? machines.filter((m) => m && typeof m.node_id === "string" && m.node_id) : [];
  const orderedMachines = [
    ...machineList.filter((m) => m.role === "overlord" || m.overlord === true),
    ...machineList.filter((m) => m.role !== "overlord" && m.overlord !== true),
  ];
  const paneList = Array.isArray(panes) ? panes.filter((p) => p && typeof p.pane_id === "string" && p.pane_id) : [];

  const panesByNode = new Map();
  const seenKeys = new Set();
  for (const p of paneList) {
    const key = paneKeyOf(p);
    if (!key || seenKeys.has(key)) continue;
    seenKeys.add(key);
    const node = p.node_id || p.minion || "";
    const list = panesByNode.get(node) ?? [];
    list.push(p);
    panesByNode.set(node, list);
  }

  const toPaneItem = (p, nodeId) => ({
    key: paneKeyOf(p),
    kind: "pane",
    nodeId,
    pane: p,
    label: typeof labelForPane === "function" ? labelForPane(p) : String(p.title || p.url || p.pane_id || "Pane"),
    badge: paneKindBadge(p),
  });

  const groups = [];
  const knownNodes = new Set();
  for (const m of orderedMachines) {
    knownNodes.add(m.node_id);
    const rawName = m.name || m.host || m.node_id;
    const isOverlord = m.role === "overlord" || m.overlord === true;
    const baseLabel = isOverlord ? `Overlord (${rawName})` : rawName;
    const label = m.online === false ? `${baseLabel} (offline)` : baseLabel;
    const nodePanes = panesByNode.get(m.node_id) ?? [];
    const items = nodePanes.map((p) => toPaneItem(p, m.node_id));
    items.push({
      key: sourceKeyTerminal(m.node_id),
      kind: "terminal",
      nodeId: m.node_id,
      label: "Terminal",
      badge: m.online === false ? "offline" : "live commands",
    });
    groups.push({ id: `machine:${m.node_id}`, nodeId: m.node_id, label, online: m.online !== false, items });
  }

  for (const [node, nodePanes] of panesByNode) {
    if (knownNodes.has(node)) continue;
    const label = nodePanes[0]?.node_name || node || "Other";
    groups.push({
      id: `machine:${node || "other"}`,
      nodeId: node,
      label,
      online: true,
      items: nodePanes.map((p) => toPaneItem(p, node)),
    });
  }

  const missionItems = [
    { key: SOURCE_TASKS, kind: "tasks", label: "Assigned tasks", badge: taskCount > 0 ? String(taskCount) : "" },
  ];
  if (includePlan) {
    missionItems.push({ key: SOURCE_PLAN, kind: "plan", label: "Plan", badge: planBadge || "" });
  }
  groups.push({ id: "mission", nodeId: "", label: missionGroupLabel, online: true, items: missionItems });
  return groups;
}

/** Formats the one-line "now" feed shown directly under the canvas in plain words without raw IDs. */
export function formatCanvasNowLine({
  stopped = false,
  stopAt = "",
  board = null,
  tasks = [],
  calls = [],
  machines = [],
  machineName = "",
} = {}) {
  if (stopped) {
    return stopAt ? `Stopped · paused since ${stopAt}` : "Stopped · actions are paused";
  }
  const machineNames = new Map();
  for (const m of Array.isArray(machines) ? machines : []) {
    if (m?.node_id) machineNames.set(m.node_id, m.name || m.host || "machine");
  }
  const nameOf = (node) => (node ? (machineNames.get(node) || "") : "") || machineName || "";

  const cols = board?.columns && typeof board.columns === "object" ? board.columns : null;
  if (cols) {
    const needsYou = Array.isArray(cols.needs_you) ? cols.needs_you : [];
    if (needsYou.length > 0) {
      const t = needsYou[0];
      const who = nameOf(t?.minion);
      return `Needs you · ${t?.title || "Waiting for your reply"}${who ? ` (${who})` : ""}`;
    }
    const inProg = Array.isArray(cols.in_progress) ? cols.in_progress : [];
    if (inProg.length > 0) {
      const t = inProg[0];
      const who = nameOf(t?.minion);
      const more = inProg.length > 1 ? ` (+${inProg.length - 1})` : "";
      return `Now · ${t?.title || "Working"}${more}${who ? ` on ${who}` : ""}`;
    }
    const assigned = Array.isArray(cols.assigned) ? cols.assigned : [];
    if (assigned.length > 0) {
      const t = assigned[0];
      const who = nameOf(t?.minion);
      return `Assigned · ${t?.title || "Task queued"}${who ? ` on ${who}` : ""}`;
    }
  }

  const taskList = Array.isArray(tasks) ? tasks : [];
  const waitingTask = taskList.find((t) => t?.state === "needs_you" || t?.state === "waiting");
  if (waitingTask) {
    return `Needs you · ${waitingTask.title || "Waiting for your reply"}${machineName ? ` (${machineName})` : ""}`;
  }
  const runningTask = taskList.find((t) => t?.state === "running" || t?.state === "in_progress");
  if (runningTask) {
    return `Now · ${runningTask.title || "Working"}${machineName ? ` on ${machineName}` : ""}`;
  }

  const callList = Array.isArray(calls) ? calls : [];
  const runningCall = callList.find((c) => c?.state === "running");
  if (runningCall) {
    const what = [runningCall.tool, runningCall.args_summary].filter(Boolean).join(" ");
    return `Now · ${what || "Running tool"}`;
  }
  return "Idle · ready — no active task";
}
