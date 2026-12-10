// Minion Operation page (served as /mission/static/operate.html on a minion): the tasks assigned to this machine
// with their state, plus the Agent Chat. No plan board, team or fleet controls. Menu: Settings (Owner and AI, Join)
// and Reset setup (POST /mission/api/flow/reset {"confirm":"reset"}, the same API as the overlord).
// The Main Canvas box (card t_b1f33ebd): a pane picker over every pane open on THIS machine (the owner's, the overlord's,
// a mission's), "Open app..." (the overlord page's open-app.mjs on a local adapter, no machine picker) and the canvas page
// embedded for the selected pane, with Take over / Hand back inside it. All of it talks to this page's own loopback server.
// All text goes in through textContent.

import { mountCardSize } from "./card-size.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { paneLabel } from "./pane-label.mjs";
import { isAgentHere, isAgentOpenedPane, sameAppPane } from "./canvas-slots.mjs";
import { renderExtOlderNotice } from "./ext-update.mjs";
import { createRestartController } from "./restart.mjs";

// R73: what the mode means on this machine (the same words as mode.mjs MINION_MODE_RULES; shown, never chosen here).
const MODE_PILL = { advisor: "Apprentice", operator: "Operator", supervisor: "Supervisor" };

const STATE_LABEL = { queued: "Waiting", running: "Working", done: "Done", blocked: "Blocked" };
const LINK_LABEL = { none: "Not joined", pending: "Waiting", joined: "Joined" };

const FINISHED_SHOWN = 20; // R83: finished tasks on screen at once

// R180: the agent's pane and the same-app rule come from canvas-slots.mjs, shared with the Operation page
const isFinished = (t) => t.state === "done" || t.state === "blocked";

export function taskStateLabel(state) {
  return STATE_LABEL[state] ?? "Waiting";
}

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined && text !== null && text !== "") e.textContent = String(text);
  return e;
}

function defaultNavigate(url) {
  if (typeof globalThis.location === "undefined") return;
  if (typeof globalThis.location.assign === "function") globalThis.location.assign(url);
  else globalThis.location.href = url;
}

export function paneKey(pane) {
  return pane?.pane_id ? `${pane.node_id || ""}\0${pane.pane_id}` : "";
}

/** The canvas page for one pane, embedded (the overlord's Operation page uses the same URL shape). */
export function embedHref(key) {
  return key ? `/canvas/?pane=${encodeURIComponent(key)}&embed=1` : "";
}

export { paneLabel };

/**
 * Open-app.mjs speaks the overlord's mission API. On a minion the same widget gets a fetch that answers it from this
 * machine: one machine (this one), no allow box (prototype open mode), and Open goes to /mission/api/minion/open-app.
 */
export function localOpenAppFetch(doFetch, getNode, getName) {
  const json = (status, body) => ({ ok: status < 400, status, json: async () => body });
  return async (url, init = {}) => {
    const path = String(url);
    const method = init.method ?? "GET";
    if (method === "GET" && path === "/mission/api/machines") {
      return json(200, { machines: [{ node_id: getNode(), host: "This machine", role: "minion", online: true, state: "active" }] });
    }
    if (method === "GET" && /^\/mission\/api\/missions\/[^/]+\/open-app\?/.test(path)) return json(200, { apps: [], open: true });
    if (method === "POST" && /^\/mission\/api\/missions\/[^/]+\/open-app$/.test(path)) {
      const body = JSON.parse(init.body || "{}");
      const name = String(getName?.() || "").trim();
      const rb = body.real_browser === true ? { real_browser: true } : body.real_browser === false ? { real_browser: false } : {};
      const payload = body.desktop_app !== undefined
        ? { desktop_app: body.desktop_app, ...rb }
        : { url: body.url, ...(name ? { title: name } : {}), ...rb };
      return doFetch("/mission/api/minion/open-app", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
    }
    return doFetch(url, init);
  };
}


const TASKS_CARD_TITLE = "Assigned tasks";

/** Rename the overlord's "Canvas 2" card (the id Assigned tasks is mounted under) in a label or chip text. */
function renameTasksCard(text) {
  return typeof text === "string" ? text.replace("Canvas 2", TASKS_CARD_TITLE) : text;
}

/**
 * R64: mount card-size.mjs (the overlord's minimize / maximize code) on the minion page. Terminal's buttons go into the
 * Terminal bar once terminal.mjs has drawn it (the mount shim runs on its own).
 */
export function mountMinionCardSize(doc, byId) {
  const tasksPanel = byId("tasks-panel");
  const query = (sel) => doc.querySelector?.(sel) ?? doc.body?.querySelector?.(sel) ?? null;
  const handle = mountCardSize(doc, {
    leftEl: query(".operate-left"),
    bottomEl: query(".operate-bottom"),
    stripEl: byId("operate-minimized-strip"),
    cards: {
      main: { panel: byId("canvas-main"), slot: byId("card-size-slot-main") },
      terminal: { panel: byId("terminal-panel") },
      second: { panel: tasksPanel, slot: byId("card-size-slot-tasks") },
    },
  });
  const walk = (n, fn) => {
    for (const c of n?.children ?? []) {
      fn(c);
      walk(c, fn);
    }
  };
  const relabel = () => {
    for (const root of [byId("card-size-slot-tasks"), byId("operate-minimized-strip")]) {
      walk(root, (node) => {
        for (const attr of ["title", "aria-label"]) {
          const v = node.getAttribute?.(attr);
          if (v && v.includes("Canvas 2")) node.setAttribute(attr, renameTasksCard(v));
        }
        if (node.tagName === "SPAN" && node.textContent === "Canvas 2") node.textContent = TASKS_CARD_TITLE;
      });
    }
  };
  relabel();
  // card-size.mjs rewrites its labels on every state change: follow it after each of its buttons (and a strip chip)
  // has run its own handler, and through a MutationObserver where there is one.
  const sizeButtons = [];
  for (const root of [byId("card-size-slot-main"), byId("card-size-slot-tasks"), handle?.terminalActions]) {
    walk(root, (n) => n.tagName === "BUTTON" && sizeButtons.push(n));
  }
  for (const b of sizeButtons) b.addEventListener?.("click", relabel);
  byId("operate-minimized-strip")?.addEventListener?.("click", relabel);
  const win = doc.defaultView;
  const Observer = win?.MutationObserver ?? (typeof MutationObserver === "function" ? MutationObserver : null);
  const observers = [];
  if (Observer) {
    for (const target of [byId("card-size-slot-tasks"), byId("operate-minimized-strip")]) {
      if (!target) continue;
      const mo = new Observer(relabel);
      mo.observe(target, { subtree: true, childList: true, attributes: true, attributeFilter: ["title", "aria-label"] });
      observers.push(mo);
    }
  }
  // Terminal: put the buttons into terminal.mjs's bar as soon as it exists
  const actions = handle?.terminalActions ?? null;
  const slot = byId("terminal-slot");
  const attach = () => {
    const bar = slot?.querySelector?.(".term-controls") ?? null;
    if (!actions || !bar) return false;
    bar.append(actions);
    return true;
  };
  if (actions && slot && !attach() && Observer) {
    const mo = new Observer(() => {
      if (attach()) mo.disconnect();
    });
    mo.observe(slot, { subtree: true, childList: true });
    observers.push(mo);
  }
  const destroy = handle?.destroy;
  return handle ? { ...handle, destroy() { for (const o of observers) o.disconnect?.(); destroy?.call(handle); } } : handle;
}

/**
 * D35: Agent Chat gets a maximize button and no minimize (the layout never shrinks the rail). Same button classes and the
 * same maximized panel class as card-size.mjs; that module only knows the three canvas/terminal cards by id, so the
 * Agent Chat's own two-state toggle lives here. The panel then spans the whole shell and the left column is hidden by
 * CSS (display only, its iframes are never removed). Same helper as in operate.mjs (that module mounts itself on import,
 * so the minion page cannot import it).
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
  btn.className = "card-size-btn card-size-maximize assist-maximize-btn";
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

/** opts = { doc, fetch, navigate, mountAssist, mountOpenApp, mountLearn, mountMemory, pollMs }. pollMs 0 turns the refresh timer off. */
export function mountMinionOperate(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? defaultNavigate;
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const dom = {
    linkState: byId("link-state"),
    login: byId("owner-login"),
    feedback: byId("operate-feedback"),
    modePill: byId("mode-pill"),
    menuBtn: byId("menu-btn"),
    menu: byId("menu"),
    menuConnectBrowserBtn: byId("menu-connect-browser-btn"),
    menuRestartAuxBtn: byId("menu-restart-aux-btn"),
    menuRestartAllBtn: byId("menu-restart-all-btn"),
    resetBtn: byId("reset-btn"),
    restartBackdrop: byId("restart-dialog-backdrop"),
    restartTitle: byId("restart-dialog-title"),
    restartMessage: byId("restart-dialog-message"),
    restartError: byId("restart-dialog-error"),
    restartCancelBtn: byId("restart-cancel-btn"),
    restartConfirmBtn: byId("restart-confirm-btn"),
    list: byId("tasks-list"),
    empty: byId("tasks-empty"),
    count: byId("tasks-count"),
    clearBtn: byId("tasks-clear"),
    older: byId("tasks-older"),
    assistSlot: byId("assist-slot"),
    extUpdateBanner: byId("ext-update-banner"),
    browserBackdrop: byId("browser-dialog-backdrop"),
    browserAddress: byId("browser-address"),
    browserTicket: byId("browser-ticket"),
    browserTimer: byId("browser-timer"),
    browserDownload: byId("browser-download"),
    browserStatus: byId("browser-status"),
    browserTabs: byId("browser-tabs"),
    browserError: byId("browser-error"),
    browserNewBtn: byId("browser-new-btn"),
    browserCloseBtn: byId("browser-close-btn"),
    dialog: byId("reset-dialog"),
    dialogError: byId("reset-error"),
    cancel: byId("reset-cancel"),
    confirm: byId("reset-confirm"),
    picker: byId("pane-picker"),
    frame: byId("canvas-frame"),
    extNote: byId("canvas-ext-note"),
    agentNote: byId("canvas-agent-note"),
    canvasEmpty: byId("canvas-empty"),
    openSlot: byId("open-app-slot"),
    learnSlot: byId("learn-slot-main"),
    memorySlot: byId("memory-slot-main"),
    appName: byId("open-app-name"),
  };
  let panes = [];
  let nodeId = "local";
  let selected = ""; // pane key; "" = nothing chosen yet
  let chosenNone = false;
  // R180 part A (Cheng: "Never; your pick stays until you change it"): true while the owner's pick holds; the agent's panes then
  // never move the canvas by themselves. Picking the agent's own pane (or No pane) follows the agent again.
  let ownerPick = false;
  const paneIdOf = (key) => (typeof key === "string" ? key.slice(key.indexOf("\0") + 1) : "");
  let paintedSig = "";
  let machineName = ""; // R180: this machine's name (picker entries)
  let agentPane = ""; // R180: the pane this machine's agent last acted in ("agent is here")
  let extCurrent = ""; // R180: the add-on version this Kheira ships
  let seededAgentPanes = false;
  const seenAgentKeys = new Set();
  let openApp = null;
  let tasks = [];
  // v1.1.1 D20 (R196): the open missions this machine got work for (GET /mission/api/minion/missions) and the one whose chat Agent Chat shows
  let missions = [];
  let chatMission = "";
  let assistHandle = null;
  let showOlder = false; // R83: false = at most FINISHED_SHOWN finished tasks on screen
  let clearing = false;
  let resetting = false;
  const pageLoader = createPageLoader(doc);

  const feedback = (el, msg, kind = "") => {
    if (!el) return;
    el.textContent = msg;
    el.className = kind ? `feedback-line ${kind}` : "feedback-line";
  };

  function paintTasks() {
    // R83: running and waiting tasks always show; of the finished ones (done, blocked) the newest FINISHED_SHOWN, then "Show older (N)".
    const finished = tasks.filter(isFinished).length;
    const hiddenOlder = showOlder ? 0 : Math.max(0, finished - FINISHED_SHOWN);
    let seen = 0;
    const shown = tasks.filter((t) => {
      if (!isFinished(t)) return true;
      seen += 1;
      return showOlder || seen <= FINISHED_SHOWN;
    });
    if (dom.count) dom.count.textContent = String(tasks.length);
    if (dom.empty) dom.empty.hidden = tasks.length > 0;
    if (dom.clearBtn) dom.clearBtn.disabled = finished === 0 || clearing;
    if (dom.older) {
      dom.older.hidden = hiddenOlder === 0;
      dom.older.textContent = `Show older (${hiddenOlder})`;
    }
    if (!dom.list) return;
    const items = shown.map((t) => {
      const li = node(doc, "li", "task-card");
      li.dataset.taskId = t.task_id;
      li.append(node(doc, "p", "task-title", t.title || t.task_id));
      const pill = node(doc, "span", `status-pill state-${t.state}`, taskStateLabel(t.state));
      pill.dataset.state = t.state;
      li.append(pill);
      // R196: the mission by its plain name once this machine knows it (the id only on a node without the missions route)
      const mission = t.mission_id ? missions.find((m) => m.mission_id === t.mission_id) : null;
      const missionWords = mission ? `Mission: ${mission.name || "Unnamed mission"}` : t.mission_id ? `mission ${t.mission_id}` : "";
      const meta = [missionWords, t.assigned_at ? `assigned ${t.assigned_at}` : "", t.task_id]
        .filter(Boolean)
        .join(" · ");
      li.append(node(doc, "p", "task-meta", meta));
      if (mission) {
        // R196: opens this mission's chat in Agent Chat: every order from the overlord, every step here, its approvals, and a box to steer it
        const btn = node(doc, "button", "btn btn-small ghost task-mission-chat", "Mission chat");
        btn.type = "button";
        // its own row under the line above, as wide as its words (the card is a two-column grid; minion-operate.css is not this card's file)
        if (btn.style) Object.assign(btn.style, { gridColumn: "1 / -1", justifySelf: "start" });
        btn.setAttribute("aria-label", `Open the chat of ${mission.name || "this mission"}`);
        if (chatMission === mission.mission_id) btn.setAttribute("aria-pressed", "true");
        btn.addEventListener("click", (ev) => {
          ev?.preventDefault?.();
          openMissionChat(mission.mission_id);
        });
        li.append(btn);
      }
      return li;
    });
    dom.list.replaceChildren(...items);
  }

  // R83: "Clear finished" hides every finished task of this machine's list (the node keeps a cleared-before time; ledger and audit stay).
  async function clearFinished() {
    if (!doFetch || clearing) return;
    clearing = true;
    paintTasks();
    try {
      const res = await doFetch("/mission/api/minion/tasks/clear", { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json" }, body: "{}" });
      if (res?.ok) {
        const out = await res.json().catch(() => ({}));
        const n = Number(out?.cleared) || 0;
        feedback(dom.feedback, n === 0 ? "No finished tasks to clear." : `Cleared ${n} finished task${n === 1 ? "" : "s"}. They stay in the history.`, "ok");
        showOlder = false;
      } else {
        feedback(dom.feedback, "Could not clear the finished tasks. Try again.", "error");
      }
    } catch {
      feedback(dom.feedback, "Could not clear the finished tasks. Try again.", "error");
    } finally {
      clearing = false;
    }
    await loadTasks();
  }
  dom.clearBtn?.addEventListener?.("click", () => void clearFinished());
  dom.older?.addEventListener?.("click", () => {
    showOlder = true;
    paintTasks();
  });

  function applyModeData(data) {
    if (!dom.modePill) return;
    const label = MODE_PILL[data?.mode];
    dom.modePill.hidden = !label;
    if (!label) return;
    dom.modePill.textContent = `Mode: ${label}`;
    dom.modePill.dataset.mode = data.mode;
    dom.modePill.setAttribute("title", `${data.rule ?? ""} The mode is chosen on the overlord.`.trim());
  }

  // R73: the mode of the mission running here, read-only; the owner changes it on the overlord.
  async function loadMode() {
    if (!doFetch || !dom.modePill) return;
    try {
      const res = await doFetch("/mission/api/minion/mode", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      applyModeData(await res.json());
    } catch {
      /* keep what is shown */
    }
  }

  // R80 (v0.11.1): an Apprentice task that waits for the owner is an Agent Chat message with Approve / Deny inside
  // (assist-panel.mjs, history from GET /mission/api/assist). This page has no panel of its own for it any more.

  /** R196: Agent Chat shows that mission's chat (the shared panel's setMission; "" is this machine's own chat). */
  function openMissionChat(missionId) {
    chatMission = missionId || "";
    paintTasks();
    void assistHandle?.setMission?.(chatMission);
  }

  async function loadMissions() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/minion/missions", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const data = await res.json();
      missions = (Array.isArray(data?.missions) ? data.missions : []).filter((m) => typeof m?.mission_id === "string" && m.mission_id);
      paintTasks();
    } catch {
      /* keep what is shown */
    }
  }

  function applyTasksData(data) {
    tasks = Array.isArray(data?.tasks) ? data.tasks : [];
    paintTasks();
  }

  async function loadTasks() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/minion/tasks", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      applyTasksData(await res.json());
    } catch {
      /* keep the list on screen; the next refresh tries again */
    }
  }

  // R96 / D88: any pane on this machine (opened by owner/overlord/mission, or attached browser_ext tab) is closable/detachable.
  const closable = (key) => panes.some((p) => paneKey(p) === key);

  function paintCanvas() {
    if (!dom.picker) return;
    const keys = panes.map(paneKey);
    if (selected && !keys.includes(selected)) selected = "";
    if (!selected && !chosenNone && keys.length) selected = keys[0]; // newest first
    // R180: each entry names this machine and "agent is here" / "owner tab" / its session
    const labelOpts = { machine: machineName, agentKey: agentPane };
    const sig = JSON.stringify([panes.map((p) => [paneKey(p), paneLabel(p, labelOpts)]), selected]);
    if (sig !== paintedSig) {
      paintedSig = sig;
      const none = node(doc, "option", "", "No pane");
      none.value = "";
      dom.picker.replaceChildren(none, ...panes.map((p) => {
        const o = node(doc, "option", "", paneLabel(p, labelOpts));
        o.value = paneKey(p);
        return o;
      }));
      dom.picker.value = selected;
    }
    openApp?.setClosable(Boolean(selected) && closable(selected));
    // R180: a tab whose add-on is older than Kheira says so inside the canvas
    renderExtOlderNotice(dom.extNote, selected ? panes.find((p) => paneKey(p) === selected) ?? null : null, extCurrent);
    // R180 part A: the canvas shows another pane than the one the agent works in: a small plain line says where the agent is
    const agentAt = agentPane ? panes.find((p) => isAgentHere(p, agentPane)) ?? null : null;
    if (dom.agentNote) {
      const away = Boolean(agentAt) && paneIdOf(selected) !== agentAt.pane_id;
      dom.agentNote.textContent = away ? `The agent is working in ${paneLabel(agentAt, labelOpts)}` : "";
      dom.agentNote.hidden = !away;
    }
    const href = embedHref(selected);
    if (dom.frame) {
      if (href && dom.frame.getAttribute("src") !== href) dom.frame.setAttribute("src", href);
      if (!href) {
        dom.frame.removeAttribute?.("src");
        if (dom.frame.style) dom.frame.style.height = "";
      }
      dom.frame.hidden = !href;
    }
    if (dom.canvasEmpty) dom.canvasEmpty.hidden = Boolean(href);
  }

  // R44: which pane the canvas shows is kept on this machine, so every screen on this page shows the same one.
  let lastSharedMain;
  async function loadSharedCanvas() {
    try {
      const res = await doFetch("/mission/api/minion/canvas", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const data = await res.json();
      ownerPick = data?.owner_pick === true;
      if (typeof data?.main !== "string" || data.main === lastSharedMain) return;
      lastSharedMain = data.main;
      if (data.main === "") {
        selected = "";
        chosenNone = true;
        return;
      }
      // the machine may name the pane without its node id: the pane id is what identifies it here
      const id = data.main.split("\0")[1] ?? data.main;
      const hit = panes.find((p) => p.pane_id === id);
      if (hit) {
        selected = paneKey(hit);
        chosenNone = false;
      } else {
        lastSharedMain = undefined; // not in the list yet: look again on the next poll
      }
    } catch {
      /* keep what is shown; the next poll tries again */
    }
  }
  function shareMain(key) {
    lastSharedMain = key;
    if (!doFetch) return;
    void doFetch("/mission/api/minion/canvas", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ key }),
    }).catch(() => {});
  }

  async function applyPanesData(data) {
    if (!dom.picker) return;
    panes = Array.isArray(data?.panes) ? data.panes : [];
    if (data?.node_id) nodeId = data.node_id;
    // R180: this machine's name, the pane its agent acts in, and Kheira's add-on version
    machineName = typeof data?.node_name === "string" ? data.node_name : machineName;
    agentPane = typeof data?.agent_pane === "string" ? data.agent_pane : "";
    if (typeof data?.ext_current === "string") extCurrent = data.ext_current;
    for (const p of panes) if (!p.node_id) p.node_id = nodeId;
    await loadSharedCanvas();
    const newAgentPanes = [];
    if (!seededAgentPanes) {
      seededAgentPanes = true;
      for (const p of panes) if (isAgentOpenedPane(p, agentPane)) seenAgentKeys.add(paneKey(p));
    } else {
      for (const p of panes) {
        const k = paneKey(p);
        if (isAgentOpenedPane(p, agentPane) && k && !seenAgentKeys.has(k)) {
          seenAgentKeys.add(k);
          newAgentPanes.push(p);
        }
      }
    }
    for (const p of newAgentPanes) {
      const current = selected ? panes.find((x) => paneKey(x) === selected) ?? null : null;
      if (!ownerPick && (!selected || sameAppPane(current, p))) {
        selected = paneKey(p);
        chosenNone = false;
      }
    }
    paintCanvas();
  }

  async function loadPanes() {
    if (!doFetch || !dom.picker) return;
    try {
      const res = await doFetch("/mission/api/minion/panes", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      await applyPanesData(await res.json());
    } catch {
      /* keep the box as it is; the next refresh tries again */
    }
  }

  async function onOpened(pane) {
    if (String(pane?.pane_id || "").startsWith("desktop:") || pane?.desktop_app) return;
    chosenNone = false;
    selected = paneKey({ node_id: pane.node_id || nodeId, pane_id: pane.pane_id });
    shareMain(selected);
    await loadPanes();
    if (dom.appName) dom.appName.value = "";
  }

  async function closeSelected() {
    const id = selected.split("\0")[1];
    if (!id || !doFetch || !closable(selected)) return;
    const pane = panes.find((p) => paneKey(p) === selected);
    const isExt = pane?.source === "browser_ext";
    try {
      const res = await doFetch("/mission/api/minion/close-app", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ pane_id: id }),
      });
      if (!res?.ok) {
        let msg = `request failed (${res?.status ?? "error"})`;
        try {
          const body = await res?.json?.();
          msg = body?.error?.message || body?.message || msg;
        } catch {
          /* ignore non-JSON error body */
        }
        throw new Error(msg);
      }
      if (isExt) {
        feedback(dom.feedback, "Tab detached from Kheira; it stays open in Edge.", "ok");
      }
    } catch (err) {
      feedback(dom.feedback, `Could not ${isExt ? "detach the tab" : "close the app"}: ${err?.message ?? err}`, "err");
      return;
    }
    selected = "";
    chosenNone = true;
    shareMain("");
    await loadPanes();
  }

  dom.picker?.addEventListener("change", () => {
    selected = dom.picker.value || "";
    chosenNone = !selected;
    ownerPick = Boolean(selected) && paneIdOf(selected) !== paneIdOf(agentPane);
    shareMain(selected);
    paintCanvas();
    void learnHandle?.refresh?.();
  });

  if (dom.openSlot && opts.mountOpenApp && doFetch) {
    openApp = opts.mountOpenApp(doc, dom.openSlot, {
      canvas: "main",
      apiBase: "/mission/api",
      fetch: localOpenAppFetch(doFetch, () => nodeId, () => dom.appName?.value),
      getMissionId: () => "local",
      onOpened: (pane) => void onOpened(pane),
      onClose: () => void closeSelected(),
      onOpen: () => {
        learnHandle?.closePanel?.();
        memoryHandle?.closePanel?.();
      },
    });
  }

  // R97/D59: Watch/Learn is always shown on the minion page (even when no mission is running or in Operator/Supervisor mode).
  // Attached Chrome tabs (source "browser_ext") use /mission/api/browser/learn/*; local panes use /mission/api/learn/*.
  let learnHandle = null;
  if (dom.learnSlot && opts.mountLearn && doFetch) {
    learnHandle = opts.mountLearn(doc, dom.learnSlot, {
      apiBase: "/mission/api",
      fetch: doFetch,
      missionId: () => "minion",
      alwaysShow: true,
      onOpen: () => {
        openApp?.cancel?.();
        memoryHandle?.closePanel?.();
      },
      getPane: () => {
        const p = selected ? panes.find((x) => paneKey(x) === selected) : null;
        if (!p) return null;
        return { pane_id: p.pane_id, label: p.title || p.app || p.pane_id, ...(p.source ? { source: p.source } : {}), frame: dom.frame };
      },
    });
  }

  // v1.1.0 C10: Memory tab beside Learned skills (read-only; edits go through Kheira in chat).
  let memoryHandle = null;
  if (dom.memorySlot && opts.mountMemory && doFetch) {
    memoryHandle = opts.mountMemory(doc, dom.memorySlot, {
      apiBase: "/mission/api",
      fetch: doFetch,
      onOpen: () => {
        openApp?.cancel?.();
        learnHandle?.closePanel?.();
      },
    });
  }

  function applyFlowData(flow) {
    const state = flow?.join?.state in LINK_LABEL ? flow.join.state : "none";
    if (dom.linkState) {
      dom.linkState.textContent = state === "joined" && flow.join.overlord ? `Joined · ${flow.join.overlord}` : LINK_LABEL[state];
      dom.linkState.className = `status-pill state-${state}`;
      dom.linkState.dataset.state = state;
    }
    if (dom.login) {
      // R63: no unlabelled "-" pill; the badge shows only once the owner's login is known
      dom.login.textContent = flow?.login || "";
      dom.login.hidden = !flow?.login;
    }
  }

  async function loadFlow() {
    if (!doFetch) return;
    try {
      const res = await doFetch("/mission/api/flow", { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      applyFlowData(await res.json());
    } catch {
      /* the badge keeps its last text */
    }
  }

  function setMenu(open) {
    if (dom.menu) dom.menu.hidden = !open;
    dom.menuBtn?.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function setDialog(open) {
    if (dom.dialog) dom.dialog.hidden = !open;
    if (open) feedback(dom.dialogError, "");
    if (open) setMenu(false);
  }

  async function reset() {
    if (resetting) return false;
    resetting = true;
    setButtonLoading(dom.confirm, true);
    pageLoader.start();
    try {
      const res = await doFetch("/mission/api/flow/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ confirm: "reset" }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        feedback(dom.dialogError, data?.error?.message || `Reset failed (${res.status})`, "err");
        return false;
      }
      navigate("/mission/");
      return true;
    } catch (err) {
      feedback(dom.dialogError, `Reset failed: ${err?.message ?? err}`, "err");
      return false;
    } finally {
      resetting = false;
      pageLoader.stop();
      setButtonLoading(dom.confirm, false);
    }
  }

  // Menu -> "Connect my browser": single-use 30 s ticket, loopback address, extension download, and attached tabs.
  const browserUi = { open: false, expiresAt: 0, tick: null, poll: null, seq: 0 };
  const everySecond = opts.setInterval ?? (typeof setInterval === "function" ? setInterval : null);
  const stopEvery = opts.clearInterval ?? (typeof clearInterval === "function" ? clearInterval : null);
  const nowMs = opts.now ?? (() => Date.now());

  function setBrowserError(text) {
    if (!dom.browserError) return;
    dom.browserError.textContent = text || "";
    dom.browserError.hidden = !text;
  }

  function renderBrowserTimer() {
    if (!dom.browserTimer) return;
    const left = Math.max(0, Math.ceil((browserUi.expiresAt - nowMs()) / 1000));
    dom.browserTimer.textContent = left > 0 ? `valid for ${left} s` : "expired: choose New ticket";
    if (left <= 0 && dom.browserTicket) dom.browserTicket.textContent = "—";
  }

  function renderExtUpdateBanner(bannerEl, status) {
    if (!bannerEl || !status?.connected) {
      if (bannerEl) { bannerEl.textContent = ""; bannerEl.hidden = true; }
      return;
    }
    const ext = typeof status.ext_version === "string" ? status.ext_version.trim() : "";
    const cur = typeof status.current_ext_version === "string" ? status.current_ext_version.trim() : "";
    if (!ext || !cur || ext === cur) {
      bannerEl.textContent = "";
      bannerEl.hidden = true;
      return;
    }
    const rawBrowser = typeof status.browser === "string" ? status.browser.trim() : "";
    const [bName, bPoss] = /\bedge\b/i.test(rawBrowser) ? ["Edge", "Edge's"]
      : /\bchrome\b/i.test(rawBrowser) ? ["Chrome", "Chrome's"]
      : rawBrowser ? [rawBrowser, `${rawBrowser}'s`] : ["browser", "your browser's"];
    const prefix = doc.createElement("span");
    prefix.textContent = `Your ${bName} add-on is ${ext}, Kheira is ${cur}: open ${bPoss} extensions page and press Reload on the Kheira add-on, or get the new one `;
    const link = doc.createElement("a");
    link.href = (typeof status.download === "string" && status.download.trim()) || "/get/trellis-browser-ext.zip";
    link.setAttribute?.("download", "");
    link.textContent = "here";
    bannerEl.replaceChildren(prefix, link);
    bannerEl.hidden = false;
  }

  function renderBrowserStatus(status) {
    const tabs = Array.isArray(status?.tabs) ? status.tabs : [];
    renderExtUpdateBanner(dom.extUpdateBanner, status);
    if (dom.browserStatus) {
      dom.browserStatus.textContent = status?.connected
        ? `Connected${status.browser ? ` (${status.browser})` : ""}: ${tabs.length} ${tabs.length === 1 ? "tab" : "tabs"} attached.`
        : "Waiting for the extension.";
    }
    if (dom.browserTabs) {
      const rows = tabs.map((t) => node(doc, "li", "", `${t.title || t.app || t.pane_id} · ${t.url || ""}`));
      dom.browserTabs.replaceChildren(...rows);
    }
  }

  async function pollBrowserStatus(force = false) {
    if (!doFetch || (!force && !browserUi.open) || doc?.visibilityState === "hidden") return;
    try {
      const res = await doFetch("/mission/api/browser/status", { headers: { Accept: "application/json" } });
      if (res?.ok) renderBrowserStatus(await res.json());
    } catch {
      /* next poll tries again */
    }
  }

  async function newBrowserTicket() {
    if (!doFetch) return false;
    const seq = ++browserUi.seq;
    setBrowserError("");
    try {
      const res = await doFetch("/mission/api/browser/ticket", {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      const t = await res.json().catch(() => null);
      if (!res?.ok || !t) {
        setBrowserError(t?.error?.message || `Ticket failed (${res?.status ?? "error"})`);
        return false;
      }
      if (seq !== browserUi.seq) return false;
      if (dom.browserTicket) dom.browserTicket.textContent = t.ticket;
      if (dom.browserAddress) {
        dom.browserAddress.textContent =
          t.address && !/^https?:\/\/canvas\/?$/i.test(t.address) ? t.address : typeof location !== "undefined" ? location.origin : "";
      }
      if (dom.browserDownload && t.download) dom.browserDownload.href = t.download;
      browserUi.expiresAt = nowMs() + (Number(t.ttl_s) || 30) * 1000;
      renderBrowserTimer();
      return true;
    } catch (err) {
      setBrowserError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }

  function setBrowserDialogOpen(open) {
    browserUi.open = Boolean(open);
    if (dom.browserBackdrop) dom.browserBackdrop.hidden = !browserUi.open;
    if (browserUi.tick !== null) stopEvery?.(browserUi.tick);
    if (browserUi.poll !== null) stopEvery?.(browserUi.poll);
    browserUi.tick = browserUi.poll = null;
    if (!browserUi.open) {
      browserUi.seq++;
      setBrowserError("");
      return;
    }
    setMenu(false);
    void newBrowserTicket();
    void pollBrowserStatus();
    if (everySecond) {
      browserUi.tick = everySecond(renderBrowserTimer, 1000);
      browserUi.poll = everySecond(() => void pollBrowserStatus(), 3000);
      browserUi.tick?.unref?.();
      browserUi.poll?.unref?.();
    }
  }

  dom.menuBtn?.addEventListener("click", () => setMenu(dom.menu ? dom.menu.hidden : false));
  dom.menuConnectBrowserBtn?.addEventListener("click", () => setBrowserDialogOpen(true));
  dom.browserNewBtn?.addEventListener("click", () => void newBrowserTicket());
  dom.browserCloseBtn?.addEventListener("click", () => setBrowserDialogOpen(false));
  dom.browserBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === dom.browserBackdrop) setBrowserDialogOpen(false);
  });
  dom.resetBtn?.addEventListener("click", () => setDialog(true));
  dom.cancel?.addEventListener("click", () => setDialog(false));
  dom.confirm?.addEventListener("click", () => void reset());

  let reloadedOnce = false;
  const restartCtl = createRestartController({
    doc,
    fetch: doFetch,
    pageLoader,
    auxBtn: dom.menuRestartAuxBtn,
    allBtn: dom.menuRestartAllBtn,
    backdrop: dom.restartBackdrop,
    title: dom.restartTitle,
    message: dom.restartMessage,
    error: dom.restartError,
    cancelBtn: dom.restartCancelBtn,
    confirmBtn: dom.restartConfirmBtn,
    healthUrl: "/mission/api/minion/tasks",
    initialDelayMs: opts.restartInitialDelayMs,
    pollMs: opts.restartPollMs,
    timeoutMs: opts.restartTimeoutMs,
    onCloseMenu: () => setMenu(false),
    onReconnected: () => {
      if (reloadedOnce) return;
      reloadedOnce = true;
      if (typeof opts.onRestartReconnected === "function") {
        opts.onRestartReconnected();
      } else if (typeof doc.defaultView?.location?.reload === "function") {
        doc.defaultView.location.reload();
      } else {
        void Promise.all([loadTasks(), loadFlow(), loadPanes()]);
      }
    },
  });
  dom.restartBackdrop?.addEventListener("click", (ev) => {
    if (ev?.target === dom.restartBackdrop && !restartCtl.isBusy()) {
      restartCtl.close();
    }
  });

  // R64: Main Canvas, Terminal and Assigned tasks get the overlord's minimize / maximize buttons (card-size.mjs, the same
  // module and classes). Agent Chat keeps no size buttons (the layout never shrinks the rail). card-size.mjs knows the
  // overlord's three cards by id (main, terminal, second); the minion's bottom-right panel is Assigned tasks, so it is
  // mounted as the "second" card and its labels are renamed below.
  const cardSizeHandle = mountMinionCardSize(doc, byId);
  // D35: Agent Chat gets a maximize button (no minimize); the panel then spans the whole shell.
  const assistMaxHandle = mountAssistMaximize(doc, byId("assist-panel"), doc.querySelector?.(".operate-shell") ?? byId("operate-root"));

  // Agent Chat: the shared panel, a fixed box with its input at the bottom.
  // (declared before the first paint: a task's Mission chat button calls it)
  const mountAssistFn = opts.mountAssist;
  if (dom.assistSlot && mountAssistFn) {
    assistHandle = mountAssistFn(dom.assistSlot, { screen: "operate", apiBase: "/mission/api", fetch: doFetch ?? undefined, idlePollMs: opts.pollMs === 0 ? 0 : 8000 });
  }

  paintTasks();
  const ready = pageLoader.track(() => Promise.all([loadTasks(), loadMissions(), loadFlow(), loadPanes(), loadMode(), pollBrowserStatus(true)])).then(() => {});
  const pollMs = opts.pollMs ?? 8000;
  let timer = null;
  let pollInFlight = false;
  async function runPoll() {
    if (pollInFlight || doc?.visibilityState === "hidden") return;
    pollInFlight = true;
    try {
      await Promise.all([loadTasks(), loadMissions(), loadFlow(), loadPanes(), loadMode(), pollBrowserStatus(true)]);
    } finally {
      pollInFlight = false;
    }
  }
  const onVisibility = () => {
    if (doc?.visibilityState !== "hidden") void runPoll();
  };
  doc?.addEventListener?.("visibilitychange", onVisibility);
  if (pollMs > 0 && everySecond) {
    timer = everySecond(() => void runPoll(), pollMs);
    timer?.unref?.();
  }

  const win = opts.window ?? (typeof window !== "undefined" ? window : null);
  const onMessage = (ev) => {
    if (ev?.origin && win?.location?.origin && ev.origin !== win.location.origin) return;
    if (ev?.data?.type !== "trellis-canvas-height") return;
    const h = Number(ev.data.height);
    if (Number.isFinite(h) && h > 0 && dom.frame?.style && (!ev.source || ev.source === dom.frame.contentWindow)) {
      dom.frame.style.height = `${Math.ceil(h)}px`;
    }
  };
  win?.addEventListener?.("message", onMessage);

  return {
    ready,
    refresh: () => Promise.all([loadTasks(), loadMissions(), loadFlow(), loadPanes(), loadMode(), learnHandle?.refresh?.(), memoryHandle?.refresh?.()]).then(() => {}),
    reset,
    state: () => ({ tasks: tasks.slice(), resetting, panes: panes.slice(), selected, missions: missions.slice(), chatMission }),
    openMissionChat,
    close() {
      win?.removeEventListener?.("message", onMessage);
      doc?.removeEventListener?.("visibilitychange", onVisibility);
      if (timer !== null) stopEvery?.(timer);
      if (browserUi.tick !== null) stopEvery?.(browserUi.tick);
      if (browserUi.poll !== null) stopEvery?.(browserUi.poll);
      openApp?.close?.();
      learnHandle?.destroy?.();
      memoryHandle?.destroy?.();
      assistHandle?.close?.();
      cardSizeHandle?.destroy?.();
      assistMaxHandle?.destroy?.();
    },
    cardSize: cardSizeHandle,
    assistMaximize: assistMaxHandle,
  };
}

if (typeof document !== "undefined" && document.getElementById("operate-root")) {
  import("./flow-nav.mjs")
    .then((m) => {
      const bar = m.mountFlowNav(document.getElementById("flow-slot"), { current: "operate" });
      // R63: the steps are the second header line; flow-nav hides itself once setup is complete, this row keeps it
      return bar?.ready?.then(() => {
        if (bar.nav) bar.nav.hidden = false;
      });
    })
    .catch(() => {});
  Promise.all([
    import("./assist-panel.mjs").catch(() => null),
    import("./open-app.mjs").catch(() => null),
    import("./learn.mjs").catch(() => null),
    import("./memory.mjs").catch(() => null),
  ]).then(([assist, app, learn, memory]) =>
    mountMinionOperate({
      ...(assist ? { mountAssist: assist.mountAssist } : {}),
      ...(app ? { mountOpenApp: app.mountOpenApp } : {}),
      ...(learn ? { mountLearn: learn.mountLearn } : {}),
      ...(memory ? { mountMemory: memory.mountMemory } : {}),
    }),
  );
}
