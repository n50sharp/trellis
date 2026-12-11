// Minion Operation page (served as /mission/static/operate.html on a minion): the tasks assigned to this machine
// with their state, plus the Agent Chat. No plan board, team or fleet controls. Menu: Settings (Owner and AI, Connect my
// browser, Restart agents, Restart Kheira) and Reset setup (POST /mission/api/flow/reset {"confirm":"reset"}, the same API as the overlord).
// The Main Canvas box (card t_b1f33ebd): a pane picker over every pane open on THIS machine (the owner's, the overlord's,
// a mission's) and the canvas page embedded for the selected pane, with Take over / Hand back inside it. All of it talks to
// this page's own loopback server. All text goes in through textContent.
// R198-E (docs/ux/v112/r198-spec.md section 1 "Minion page", review fixes 1.7 and 2.1): minimal page. Open app, Watch/Learn,
// Memory, min/max, the chat's Maximize, the Terminal card, Clear finished, Show older, a link per task to its mission's chat and
// Join are gone (the chat does them; a mission's chat is in Talk to). Added: Stop for THIS machine with the stopped banner (stop.mjs's
// controller), and a read-only mode chip ("Mode · set on the overlord"). Task cards name the mission and machine, never ids.

import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { paneLabel } from "./pane-label.mjs";
import {
  isAgentHere,
  isAgentOpenedPane,
  sameAppPane,
  SOURCE_TASKS,
  parseCanvasSourceKey,
  buildCanvasSourceGroups,
  formatCanvasNowLine,
} from "./canvas-slots.mjs";
import { mountTerminal } from "./terminal.mjs";
import { renderExtOlderNotice } from "./ext-update.mjs";
import { createRestartController } from "./restart.mjs";
import { createStopController } from "./stop.mjs";
import { MODE_LABELS } from "./mode.mjs";

/** R198-E (review fix 1.7): the mode chip's words; the mode is set on the overlord, this page only shows it. */
export const MODE_CHIP_SCOPE = "Mode · set on the overlord";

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

/** "HH:MM" in this machine's time, or "" for a missing or unreadable time. */
function clock(at) {
  const ms = Date.parse(at ?? "");
  if (!Number.isFinite(ms)) return "";
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * R198-E (review fix 3): what a task card says. Plain names only: the mission by its name and this machine by its name; the
 * task and mission ids go in the tooltip, never in the text.
 */
export function describeTask(task, { missions = [], machineName = "" } = {}) {
  const t = task ?? {};
  const mission = t.mission_id ? missions.find((m) => m?.mission_id === t.mission_id) ?? null : null;
  const missionWords = mission ? `Mission: ${mission.name || "Unnamed mission"}` : t.mission_id ? "Mission: name not known yet" : "";
  const when = clock(t.assigned_at);
  const meta = [missionWords, machineName ? `on ${machineName}` : "", when ? `assigned ${when}` : ""].filter(Boolean).join(" · ");
  const tooltip = `Task ${t.task_id ?? ""}${t.mission_id ? ` · mission ${t.mission_id}` : ""}`;
  return { title: t.title || "Untitled task", meta, tooltip };
}

/**
 * R198-E (review fix 2.1): Stop on a minion acts on THIS machine only, at once: POST /ops/stop (this page's own server closes every
 * approval still open here and ends every action waiting on one), then the stopped banner with Resume (DELETE /ops/stop after a
 * question). stop.mjs's controller does the requests; the words are the minion's (no mission, no "Stop everything too").
 * opts = { slot, banner, overlay, fetch, setTimer, clearTimer, pollMs, autoRefresh }.
 */
export function mountMinionStop(doc, opts = {}) {
  const { slot, banner } = opts;
  if (!doc || !slot) return null;
  const btn = node(doc, "button", "stop-btn");
  btn.id = "estop";
  btn.type = "button";
  const label = node(doc, "span", "stop-label", "Stop");
  btn.append(node(doc, "span", "stop-icon"), label);
  slot.replaceChildren(btn);
  const overlay = opts.overlay ?? null;
  let modal = overlay?.querySelector?.(".stop-modal") ?? null;
  if (overlay && !modal) {
    modal = node(doc, "div", "card stop-modal");
    modal.setAttribute("role", "dialog");
    modal.setAttribute("aria-modal", "true");
    modal.setAttribute("aria-labelledby", "stop-modal-title");
    overlay.append(modal);
  }
  let ctrl = null;
  const render = (st) => {
    const busy = st.phase === "stopping" || st.phase === "resuming";
    btn.disabled = st.stopped || busy;
    label.textContent = st.stopped ? "Stopped" : st.phase === "stopping" ? "Stopping..." : "Stop";
    const words = st.stopped ? "Stopped" : "Stop this machine at once";
    btn.title = words;
    btn.setAttribute("aria-label", words);
    if (banner) {
      banner.hidden = !(st.stopped || st.error);
      banner.classList?.toggle?.("is-stopped", st.stopped);
      banner.classList?.toggle?.("has-error", Boolean(st.error));
      const rows = [];
      if (st.stopped) {
        const main = node(doc, "div", "stop-banner-main");
        const copy = node(doc, "div", "stop-banner-copy");
        const when = clock(st.at);
        copy.append(
          node(doc, "strong", "stop-banner-title", when ? `Stopped on this machine at ${when}` : "Stopped on this machine"),
          node(doc, "span", "stop-banner-sub", "Approvals waiting here were closed and the actions waiting on them ended. Other machines keep running."),
        );
        const actions = node(doc, "div", "stop-banner-actions");
        const resume = node(doc, "button", "stop-resume-btn", st.phase === "resuming" ? "Resuming..." : "Resume");
        resume.type = "button";
        resume.disabled = busy;
        resume.addEventListener("click", () => {
          ctrl.requestResume();
          modal?.querySelector?.(".stop-cancel-btn")?.focus?.();
        });
        actions.append(resume);
        main.append(node(doc, "span", "stop-dot"), copy, actions);
        rows.push(main);
      }
      if (st.error) {
        const err = node(doc, "div", "stop-banner-error");
        err.setAttribute("role", "alert");
        const dismiss = node(doc, "button", "stop-error-dismiss", "Dismiss");
        dismiss.type = "button";
        dismiss.setAttribute("aria-label", "Dismiss error");
        dismiss.addEventListener("click", () => ctrl.clearError());
        err.append(node(doc, "span", "stop-error-text", st.error), dismiss);
        rows.push(err);
      }
      banner.replaceChildren(...rows);
    }
    const asking = st.phase === "confirm_resume" || st.phase === "resuming";
    if (overlay) overlay.hidden = !asking;
    if (asking && modal) {
      const title = node(doc, "h3", "stop-modal-title", "Resume this machine?");
      title.id = "stop-modal-title";
      const actions = node(doc, "div", "stop-modal-actions");
      const cancel = node(doc, "button", "stop-cancel-btn", "Cancel");
      cancel.type = "button";
      cancel.disabled = busy;
      cancel.addEventListener("click", () => ctrl.cancelConfirm());
      const confirm = node(doc, "button", "stop-confirm-resume-btn", st.phase === "resuming" ? "Resuming..." : "Resume");
      confirm.type = "button";
      confirm.disabled = busy;
      confirm.addEventListener("click", () => void ctrl.confirmResume());
      actions.append(cancel, confirm);
      modal.replaceChildren(title, node(doc, "p", "stop-modal-body", "Clears the stop on this machine. Work from the overlord carries on here as usual."), actions);
    }
    opts.onStateChange?.(st);
  };
  ctrl = createStopController({
    fetch: opts.fetch,
    ...(opts.setTimer ? { setTimer: opts.setTimer } : {}),
    ...(opts.clearTimer ? { clearTimer: opts.clearTimer } : {}),
    ...(opts.pollMs ? { pollMs: opts.pollMs } : {}),
    onChange: render,
  });
  btn.addEventListener("click", () => void ctrl.requestStop());
  overlay?.addEventListener?.("click", (ev) => {
    if (ev?.target === overlay) ctrl.cancelConfirm();
  });
  const onKey = (ev) => {
    if (ev?.key === "Escape" && ctrl.getState().phase === "confirm_resume") ctrl.cancelConfirm();
  };
  doc.addEventListener?.("keydown", onKey);
  render(ctrl.getState());
  const ready = opts.autoRefresh === false ? Promise.resolve() : ctrl.refresh().then(() => {});
  return {
    controller: ctrl,
    ready,
    destroy() {
      ctrl.destroy();
      doc.removeEventListener?.("keydown", onKey);
    },
  };
}

/**
 * R199-G (r198-spec.md 3 card G; Cheng 11 Dec: "don't forget the full app page and floating chat for minion also"): the minion page gets
 * the same full-screen app with the floating chat as the overlord. The chat is this machine's (Talk to picks a mission chat here);
 * Stop is this machine only: the page's own #estop and stopped banner (mountMinionStop, R198-E), or this machine's POST /ops/stop
 * when a page has no #estop; Resume is the banner's Resume (DELETE /ops/stop after its question). The mode chip is read-only.
 */
export function minionFloatingDeps(doc, { fetch } = {}) {
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const text = (e) => String(e?.textContent ?? "").trim();
  const canvas = byId("canvas-main");
  const picker = () => byId("pane-picker");
  const doFetch = fetch ?? (typeof globalThis.fetch === "function" ? globalThis.fetch.bind(globalThis) : null);
  let stopped = false;
  const pageStop = () => byId("estop");
  const banner = () => byId("stop-banner");
  const stop = {
    async stop() {
      const b = pageStop();
      if (b) {
        if (!b.disabled) b.click();
        return true;
      }
      if (!doFetch) return false;
      const res = await doFetch("/ops/stop", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kill_inflight: true }) });
      if (res?.ok) stopped = true;
      return Boolean(res?.ok);
    },
    async resume() {
      const b = banner()?.querySelector?.(".stop-resume-btn");
      if (pageStop() && b) {
        b.click();
        return true;
      }
      if (!doFetch) return false;
      const res = await doFetch("/ops/stop", { method: "DELETE" });
      if (res?.ok) stopped = false;
      return Boolean(res?.ok);
    },
    state: () => (pageStop() ? { stopped: Boolean(banner()?.classList?.contains?.("is-stopped")) || text(pageStop()) === "Stopped" } : { stopped }),
  };
  return {
    machine: "minion",
    caption: "This machine",
    panel: byId("assist-panel"),
    app: canvas,
    iconHost: picker()?.parentNode ?? canvas,
    fetch: doFetch,
    stop,
    hasApp: () => Boolean(picker()?.value),
    pane: () => {
      const key = String(picker()?.value ?? "");
      const i = key.indexOf("\0");
      return i > 0 && i < key.length - 1 ? { node: key.slice(0, i), pane: key.slice(i + 1) } : null;
    },
    // the chat Talk to shows here (this machine's, or a mission chat on it)
    missionName: () => {
      const sel = byId("assist-panel")?.querySelector?.(".at-select");
      const opt = sel ? [...(sel.options ?? sel.children ?? [])].find((o) => o.value === sel.value) : null;
      return text(opt);
    },
    // R198-E's read-only chip (#mode-chip .mode-chip-value); an older page has #mode-pill "Mode: X"
    modeName: () => {
      const chip = byId("mode-chip");
      if (chip && !chip.hidden) return text(chip.querySelector?.(".mode-chip-value"));
      return text(byId("mode-pill")).replace(/^Mode:\s*/, "");
    },
    modeTitle: "Mode · set on the overlord",
    status: () => {
      const n = Number(text(byId("tasks-count"))) || 0;
      return n ? `${n} task${n === 1 ? "" : "s"} here` : "";
    },
  };
}

/** opts = { doc, fetch, navigate, mountAssist, pollMs, window, stopSetTimer }. pollMs 0 turns the refresh timers off (the Stop poll too). */
export function mountMinionOperate(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate = opts.navigate ?? defaultNavigate;
  const byId = (id) => doc?.getElementById?.(id) ?? null;
  const dom = {
    linkState: byId("link-state"),
    login: byId("owner-login"),
    feedback: byId("operate-feedback"),
    modeChip: byId("mode-chip"),
    stopSlot: byId("minion-stop-slot"),
    stopBanner: byId("stop-banner"),
    stopOverlay: byId("stop-confirm-overlay"),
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
    olderNote: byId("tasks-older-note"),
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
    sourceSelect: byId("canvas-source-select"),
    sourceBtn: byId("canvas-source-btn"),
    sourceLabel: byId("canvas-source-label"),
    sourceList: byId("canvas-source-list"),
    picker: byId("pane-picker"),
    frame: byId("canvas-frame"),
    extNote: byId("canvas-ext-note"),
    agentNote: byId("canvas-agent-note"),
    canvasEmpty: byId("canvas-empty"),
    canvasTasks: byId("canvas-tasks"),
    canvasTerminal: byId("canvas-terminal"),
    canvasNow: byId("canvas-now"),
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
  let tasks = [];
  // v1.1.1 D20 (R196): the open missions this machine got work for (GET /mission/api/minion/missions): task cards name them.
  // R198-E: a mission's chat is picked in Agent Chat's Talk to (assist-panel.mjs), no longer from a button on the task.
  let missions = [];
  let assistHandle = null;
  let termHandle = null;
  let stopState = { stopped: Boolean(doc?.body?.classList?.contains?.("fleet-stopped")) };
  let sourceListOpen = false;
  const sourceItemByKey = new Map();
  let resetting = false;
  const pageLoader = createPageLoader(doc);

  const feedback = (el, msg, kind = "") => {
    if (!el) return;
    el.textContent = msg;
    el.className = kind ? `feedback-line ${kind}` : "feedback-line";
  };

  function paintTasks() {
    // R83: running and waiting tasks always show; of the finished ones (done, blocked) the newest FINISHED_SHOWN, then a plain
    // line says how many older ones are not shown (R198-E: no Clear finished / Show older buttons; the chat does that).
    const finished = tasks.filter(isFinished).length;
    const hiddenOlder = Math.max(0, finished - FINISHED_SHOWN);
    let seen = 0;
    const shown = tasks.filter((t) => {
      if (!isFinished(t)) return true;
      seen += 1;
      return seen <= FINISHED_SHOWN;
    });
    if (dom.count) dom.count.textContent = String(tasks.length);
    if (dom.empty) dom.empty.hidden = tasks.length > 0;
    if (dom.olderNote) {
      dom.olderNote.hidden = hiddenOlder === 0;
      dom.olderNote.textContent = hiddenOlder === 0 ? "" : `${hiddenOlder} older finished ${hiddenOlder === 1 ? "task is" : "tasks are"} not shown.`;
    }
    if (!dom.list) return;
    const items = shown.map((t) => {
      const words = describeTask(t, { missions, machineName });
      const li = node(doc, "li", "task-card");
      li.dataset.taskId = t.task_id;
      li.setAttribute("title", words.tooltip);
      li.append(node(doc, "p", "task-title", words.title));
      const pill = node(doc, "span", `status-pill state-${t.state}`, taskStateLabel(t.state));
      pill.dataset.state = t.state;
      li.append(pill);
      if (words.meta) li.append(node(doc, "p", "task-meta", words.meta));
      return li;
    });
    dom.list.replaceChildren(...items);
    paintNow();
    if (dom.sourceList) paintCanvas();
  }

  function paintNow() {
    if (!dom.canvasNow) return;
    dom.canvasNow.textContent = formatCanvasNowLine({
      stopped: Boolean(stopState.stopped) || Boolean(doc?.body?.classList?.contains?.("fleet-stopped")),
      tasks,
      machineName: machineName || "",
    });
  }

  function setSourceListOpen(open, { focus = false } = {}) {
    sourceListOpen = Boolean(open);
    if (dom.sourceList) dom.sourceList.hidden = !sourceListOpen;
    if (dom.sourceBtn) {
      dom.sourceBtn.setAttribute("aria-expanded", String(sourceListOpen));
      dom.sourceBtn.classList?.toggle?.("is-open", sourceListOpen);
      if (!sourceListOpen && focus) dom.sourceBtn.focus?.();
    }
    if (sourceListOpen) {
      const active = dom.sourceList?.querySelector?.('[aria-selected="true"]');
      (active || dom.sourceList)?.focus?.();
    }
  }

  function ensureTerminalMounted() {
    if (termHandle || !dom.canvasTerminal) return termHandle;
    const mountTerm = opts.mountTerminal ?? mountTerminal;
    if (!mountTerm) return null;
    termHandle = mountTerm(dom.canvasTerminal, {
      doc,
      callsOnly: true,
      apiBase: "/mission/api",
      fetch: doFetch ?? undefined,
      EventSource: null,
      stopped: Boolean(stopState.stopped),
      ...(opts.pollMs === 0 ? { callsPollMs: 0, setInterval: () => null, clearInterval: () => {} } : {}),
    });
    return termHandle;
  }

  // R73 + R198-E (review fix 1.7): the mode of the mission running here, read-only: a dashed chip (minion-operate.css), aria-readonly,
  // never a button; the owner changes the mode on the overlord.
  function applyModeData(data) {
    const chip = dom.modeChip;
    if (!chip) return;
    const mode = typeof data?.mode === "string" && Object.prototype.hasOwnProperty.call(MODE_LABELS, data.mode) ? data.mode : "";
    chip.hidden = !mode;
    if (!mode) return;
    chip.className = `mode-chip minion-mode-chip mode-chip-${mode}`;
    chip.dataset.mode = mode;
    chip.setAttribute("aria-readonly", "true");
    chip.setAttribute("title", `${data.rule ?? ""} The mode is set on the overlord.`.trim());
    chip.replaceChildren(node(doc, "span", "mode-chip-scope", MODE_CHIP_SCOPE), node(doc, "span", "mode-chip-value", MODE_LABELS[mode]));
  }

  async function loadMode() {
    if (!doFetch || !dom.modeChip) return;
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

  function paintCanvas() {
    if (!dom.picker) return;
    const keys = panes.map(paneKey);
    const parsedSel = parseCanvasSourceKey(selected);
    if (parsedSel.kind === "pane" && selected && !keys.includes(selected)) selected = "";
    if (!dom.sourceList && (parsedSel.kind === "tasks" || parsedSel.kind === "terminal")) selected = "";
    if (!selected && !chosenNone && keys.length) selected = keys[0]; // newest first
    const parsed = parseCanvasSourceKey(selected);

    // R180: each entry names this machine and "agent is here" / "owner tab" / its session
    const labelOpts = { machine: machineName, agentKey: agentPane };
    if (dom.sourceList) {
      const groups = buildCanvasSourceGroups({
        machines: [{ node_id: nodeId, name: machineName || nodeId, role: "minion", online: true }],
        panes,
        labelForPane: (p) => paneLabel(p, labelOpts),
        taskCount: tasks.length,
        includePlan: false,
      });
      const sig = JSON.stringify([groups.map((g) => [g.label, g.items.map((it) => [it.key, it.label, it.badge])]), selected]);
      if (sig !== paintedSig) {
        paintedSig = sig;
        sourceItemByKey.clear();
        const groupNodes = [];
        const optNodes = [];
        const noneOpt = node(doc, "option", "", "No pane");
        noneOpt.value = "";
        optNodes.push(noneOpt);

        for (const group of groups) {
          const groupEl = node(doc, "div", "canvas-source-group");
          groupEl.setAttribute("role", "group");
          groupEl.setAttribute("aria-label", group.label);
          const headEl = node(doc, "div", "canvas-source-group-label", group.label);
          headEl.setAttribute("role", "presentation");
          groupEl.append(headEl);

          for (const item of group.items) {
            const displayLabel = item.kind === "terminal" ? `${group.label} · ${item.label}` : item.label;
            sourceItemByKey.set(item.key, { ...item, displayLabel });

            const btn = node(doc, "button", "canvas-source-item");
            btn.type = "button";
            btn.setAttribute("role", "option");
            btn.setAttribute("data-key", item.key);
            if (btn.dataset) btn.dataset.key = item.key;
            btn.setAttribute("aria-selected", item.key === selected ? "true" : "false");
            btn.append(node(doc, "span", "canvas-source-item-label", item.label));
            if (item.badge) btn.append(node(doc, "span", "canvas-source-badge", item.badge));
            btn.addEventListener("click", () => {
              setSourceListOpen(false);
              commitPickerValue(item.key);
            });
            groupEl.append(btn);

            const selOpt = node(doc, "option", "", displayLabel);
            selOpt.value = item.key;
            optNodes.push(selOpt);
          }
          groupNodes.push(groupEl);
        }
        dom.sourceList.replaceChildren(...groupNodes);
        dom.picker.replaceChildren(...optNodes);
        dom.picker.value = selected;
      }
      if (dom.sourceLabel) {
        const info = sourceItemByKey.get(selected);
        dom.sourceLabel.textContent = info?.displayLabel || "No pane";
        if (dom.sourceBtn) dom.sourceBtn.title = info?.displayLabel || "No pane";
      }
    } else {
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
    }

    if (parsed.kind === "terminal" || parsed.kind === "tasks") {
      if (dom.extNote) dom.extNote.hidden = true;
      if (dom.agentNote) dom.agentNote.hidden = true;
      if (dom.frame) {
        dom.frame.removeAttribute?.("src");
        if (dom.frame.style) dom.frame.style.height = "";
        dom.frame.hidden = true;
      }
      if (dom.canvasEmpty) dom.canvasEmpty.hidden = true;
      if (dom.canvasTasks) dom.canvasTasks.hidden = parsed.kind !== "tasks";
      if (dom.canvasTerminal) {
        const wasHidden = dom.canvasTerminal.hidden;
        dom.canvasTerminal.hidden = parsed.kind !== "terminal";
        if (parsed.kind === "terminal") {
          const th = ensureTerminalMounted();
          if (wasHidden) void th?.refresh?.();
        }
      }
      return;
    }

    if (dom.canvasTasks) dom.canvasTasks.hidden = true;
    if (dom.canvasTerminal) dom.canvasTerminal.hidden = true;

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
      const parsed = parseCanvasSourceKey(data.main);
      if (dom.sourceList && (parsed.kind === "tasks" || parsed.kind === "terminal")) {
        selected = data.main;
        chosenNone = false;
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
    const nameBefore = machineName;
    machineName = typeof data?.node_name === "string" ? data.node_name : machineName;
    if (machineName !== nameBefore) {
      paintTasks(); // R198-E: task cards say which machine by name
    }
    paintNow();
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

  function commitPickerValue(val) {
    selected = val || "";
    chosenNone = !selected;
    if (dom.picker) dom.picker.value = selected;
    const parsed = parseCanvasSourceKey(selected);
    ownerPick = parsed.kind === "pane" ? paneIdOf(selected) !== paneIdOf(agentPane) : Boolean(selected);
    shareMain(selected);
    paintCanvas();
  }

  dom.picker?.addEventListener("change", () => commitPickerValue(dom.picker.value));

  dom.sourceBtn?.addEventListener("click", (ev) => {
    ev?.stopPropagation?.();
    if (ev?.detail === 0 && sourceListOpen) return;
    setSourceListOpen(!sourceListOpen);
  });
  dom.sourceBtn?.addEventListener("keydown", (ev) => {
    if (ev?.key === "ArrowDown" || ev?.key === "Enter" || ev?.key === " ") {
      ev?.preventDefault?.();
      setSourceListOpen(true);
    }
  });
  const sourceKeyTarget = typeof doc?.addEventListener === "function" ? doc : doc?.body;
  const onSourceKeyDown = (ev) => {
    if (ev?.key === "Escape" && sourceListOpen) setSourceListOpen(false, { focus: true });
  };
  const onSourceDocClick = (ev) => {
    if (!sourceListOpen) return;
    const t = ev?.target;
    if (dom.sourceSelect?.contains?.(t) || dom.sourceBtn?.contains?.(t) || dom.sourceList?.contains?.(t)) return;
    setSourceListOpen(false);
  };
  sourceKeyTarget?.addEventListener?.("keydown", onSourceKeyDown);
  sourceKeyTarget?.addEventListener?.("click", onSourceDocClick);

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

  // Agent Chat: the shared panel, a fixed box with its input at the bottom (its Talk to lists this machine's missions, R196).
  const mountAssistFn = opts.mountAssist;
  if (dom.assistSlot && mountAssistFn) {
    assistHandle = mountAssistFn(dom.assistSlot, { screen: "operate", apiBase: "/mission/api", fetch: doFetch ?? undefined, idlePollMs: opts.pollMs === 0 ? 0 : 8000 });
  }

  // R198-E: Stop for this machine (stop.mjs's controller on this page's own /ops/stop); with pollMs 0 no poll timer runs.
  const stopHandle = mountMinionStop(doc, {
    slot: dom.stopSlot,
    banner: dom.stopBanner,
    overlay: dom.stopOverlay,
    onStateChange: (st) => {
      stopState = st;
      termHandle?.setStopped?.(Boolean(st?.stopped));
      paintNow();
    },
    ...(doFetch ? { fetch: doFetch } : {}),
    ...(opts.pollMs === 0 ? { setTimer: () => null } : opts.stopSetTimer ? { setTimer: opts.stopSetTimer } : {}),
  });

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

  // R199-G: floating mode on the minion too (the boot loads floating.mjs; a test passes mountFloating)
  const floatHandle = typeof opts.mountFloating === "function" ? opts.mountFloating(doc, { ...minionFloatingDeps(doc, { fetch: doFetch ?? undefined }), ...(win ? { window: win } : {}) }) : null;

  return {
    ready,
    floating: () => floatHandle,
    refresh: () => Promise.all([loadTasks(), loadMissions(), loadFlow(), loadPanes(), loadMode()]).then(() => {}),
    reset,
    state: () => ({ tasks: tasks.slice(), resetting, panes: panes.slice(), selected, missions: missions.slice() }),
    stop: stopHandle,
    close() {
      floatHandle?.destroy?.();
      sourceKeyTarget?.removeEventListener?.("keydown", onSourceKeyDown);
      sourceKeyTarget?.removeEventListener?.("click", onSourceDocClick);
      win?.removeEventListener?.("message", onMessage);
      doc?.removeEventListener?.("visibilitychange", onVisibility);
      if (timer !== null) stopEvery?.(timer);
      if (browserUi.tick !== null) stopEvery?.(browserUi.tick);
      if (browserUi.poll !== null) stopEvery?.(browserUi.poll);
      assistHandle?.close?.();
      termHandle?.close?.();
      stopHandle?.destroy?.();
    },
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
    // R199-G: floating mode (minion_pages.ts serves it since R198-E); without it the page works as before
    import("./floating.mjs").catch(() => null),
  ]).then(([assist, floating]) =>
    mountMinionOperate({
      ...(assist ? { mountAssist: assist.mountAssist } : {}),
      ...(floating ? { mountFloating: floating.mountFloating } : {}),
    }),
  );
}
