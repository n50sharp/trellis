// One Stop button (#estop) that acts at once on the shown mission (fleet-wide when none), stopped banner with Resume,
// Cancel mission, Lift stop only (K14) and "Stop everything too", and pending-approval withdrawal.
// Implements:
// - docs/ux/v112/r198-spec.md sections 1-3 card C, 6 (one #estop, immediate stop, Resume + Stop everything too)
// - specs/010-ops-setup/tasks.md "HTTP shapes" (/ops/stop: GET, POST {kill_inflight: true}, DELETE)
// - docs/ux/S42-stop.html and auxiliary/packages/canvas/static/theme/ember.css (ember tokens and .card)
//
// Plain ES module, no build step. All DOM text goes through textContent; no HTML strings are constructed.

import { node, ensureCss } from "./page-kit.mjs";

export const STOP_ROUTE = "/ops/stop";
/** Where the owner's Stop closes every approval request still open in Agent Chat ({decision: "cancel", all: true}). */
export const APPROVALS_ROUTE = "/mission/api/assist/approval";
export const POLL_INTERVAL_MS = 3000;
export const MISSION_SELECTED_EVENT = "kheira:mission-selected";
/** A request of this page is under way: no second one starts and no poll overwrites it. */
const isBusy = (phase) => phase === "stopping" || phase === "resuming" || phase === "lifting";

export function formatStopTime(at) {
  if (!at) return "now";
  const ms = Date.parse(at);
  if (!Number.isFinite(ms)) return String(at);
  const d = new Date(ms);
  const hh = String(d.getUTCHours()).padStart(2, "0");
  const mm = String(d.getUTCMinutes()).padStart(2, "0");
  const ss = String(d.getUTCSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

export function formatBannerHeadline(state) {
  if (state?.scope === "mission" || (!state?.fleetStopped && state?.stoppedMissionId)) {
    const label = state?.stoppedMissionName || state?.missionName || "this mission";
    return `Stopped: ${label}`;
  }
  if (state?.stoppedMissionId && state?.fleetStopped) {
    const label = state?.stoppedMissionName || state?.missionName || "this mission";
    return `Stopped: ${label} and all machines`;
  }
  const by = state?.by || "owner";
  const when = formatStopTime(state?.at);
  return `Stopped by ${by} at ${when}`;
}

export function formatNodeEntry(entry) {
  const label = entry?.host || entry?.node_id || "unknown";
  const err = entry?.error ? String(entry.error) : "";
  if (err) {
    return { label, ok: false, isError: true, statusText: err };
  }
  if (entry?.sent) {
    return { label, ok: true, isError: false, statusText: "sent" };
  }
  return { label, ok: false, isError: false, statusText: "not sent" };
}

function normalizeNodes(nodes) {
  if (!Array.isArray(nodes)) return [];
  return nodes.map((n) => ({
    node_id: String(n?.node_id ?? ""),
    host: String(n?.host ?? ""),
    sent: Boolean(n?.sent),
    ...(n?.error ? { error: String(n.error) } : {}),
  }));
}

async function parseJsonSafe(res) {
  try {
    if (typeof res.json === "function") return await res.json();
  } catch {
    return null;
  }
  return null;
}

async function extractErrorMessage(res) {
  const data = await parseJsonSafe(res);
  if (data && typeof data === "object") {
    if (typeof data.message === "string" && data.message) return data.message;
    if (data.error && typeof data.error === "object" && typeof data.error.message === "string" && data.error.message) {
      return data.error.message;
    }
    if (typeof data.error === "string" && data.error) return data.error;
  }
  if (typeof res.text === "function") {
    try {
      const txt = (await res.text()).trim();
      if (txt) return txt;
    } catch {
      // ignore fallback text read error
    }
  }
  return `HTTP ${res.status ?? 0}`;
}

function readPickerMission(doc) {
  const picker = doc?.getElementById?.("mission-picker");
  if (!picker) return null;
  const tag = String(picker.tagName ?? "").toUpperCase();
  if (tag === "SELECT") {
    const val = String(picker.value ?? "").trim();
    if (val.startsWith("__")) return null;
    const opts = [...(picker.options ?? picker.children ?? [])];
    const selected = opts.find((o) => String(o?.value ?? "") === val) ?? null;
    const rawTitle = selected?.getAttribute?.("title") ?? selected?.title ?? "";
    const rawText = String(selected?.textContent ?? "").split(" · ")[0].trim();
    return { missionId: val, missionName: val ? (rawTitle || rawText) : "" };
  }
  const id = String(picker.dataset?.missionId ?? picker.getAttribute?.("data-mission-id") ?? "").trim();
  const rawTitle = String(picker.getAttribute?.("title") ?? picker.title ?? "").replace(/^Mission:\s*/i, "").trim();
  const nameEl = picker.querySelector?.(".mission-picker-name") ?? picker.querySelector?.(".mission-select-name");
  const name = id ? (rawTitle || String(nameEl?.textContent ?? picker.textContent ?? "").trim()) : "";
  return id ? { missionId: id, missionName: name } : null;
}

/**
 * DOM-free state machine for one Stop:
 * idle -> stopping -> stopped -> confirm_resume -> resuming -> resumed (Cancel mission and Lift stop only: lifting -> resumed).
 * Stops the shown mission when missionId is set (with "Stop everything too" available on the banner),
 * or fleet-wide (/ops/stop) when no mission is shown.
 */
export function createStopController(opts = {}) {
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const pollMs = typeof opts.pollMs === "number" && opts.pollMs > 0 ? opts.pollMs : POLL_INTERVAL_MS;
  // unref: a pending poll must never keep a node test run alive
  const setTimer = opts.setTimer ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    t?.unref?.();
    return t;
  });
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));
  const apiBase = opts.apiBase ?? "/mission/api";
  // After a Stop was accepted, close the approval requests that are still open in Agent Chat (on by default; approvalsRoute: null turns it off).
  const approvalsRoute = opts.approvalsRoute === undefined ? APPROVALS_ROUTE : typeof opts.approvalsRoute === "string" ? opts.approvalsRoute : "";

  async function closeOpenApprovals() {
    if (!approvalsRoute || !doFetch) return 0;
    try {
      const res = await doFetch(approvalsRoute, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision: "cancel", all: true }),
      });
      if (!res?.ok) return 0;
      const body = await parseJsonSafe(res);
      return Number(body?.cancelled ?? body?.withdrawn ?? 0) || 0;
    } catch {
      // the Stop itself already went through; the chat keeps showing what it knew
      return 0;
    }
  }

  let destroyed = false;
  let pollId = null;

  const state = {
    phase: "idle",
    stopped: false,
    fleetStopped: false,
    scope: "",
    missionId: String(opts.missionId ?? "").trim(),
    missionName: String(opts.missionName ?? "").trim(),
    stoppedMissionId: "",
    stoppedMissionName: "",
    approvalsWithdrawn: 0,
    by: "",
    at: "",
    killInflight: true,
    local: false,
    nodes: [],
    error: "",
  };

  function snapshot() {
    return {
      ...state,
      nodes: state.nodes.map((n) => ({ ...n })),
    };
  }

  function emit() {
    onChange(snapshot());
  }

  function stopPolling() {
    if (pollId !== null) {
      clearTimer(pollId);
      pollId = null;
    }
  }

  function syncPolling() {
    stopPolling();
    if (destroyed || !state.stopped) return;
    pollId = setTimer(() => {
      pollId = null;
      return refresh();
    }, pollMs);
  }

  /** Nothing is stopped any more: forget the stopped mission and who stopped. */
  function clearStop(phase) {
    state.stopped = false;
    state.fleetStopped = false;
    state.scope = "";
    state.stoppedMissionId = "";
    state.stoppedMissionName = "";
    state.approvalsWithdrawn = 0;
    state.by = "";
    state.at = "";
    state.phase = phase;
  }

  /** A stopped mission the owner has archived or deleted since (from any screen) is not one to run again: forget it. */
  async function dropGoneMission() {
    const id = state.stoppedMissionId;
    if (!id) return;
    let res;
    try {
      res = await doFetch(`${apiBase}/missions/${encodeURIComponent(id)}`, { headers: { Accept: "application/json" } });
    } catch {
      return; // cannot tell: keep it
    }
    const gone = res.status === 404 || (res.ok && (await parseJsonSafe(res))?.mission?.archived === true);
    if (gone && id === state.stoppedMissionId) {
      state.stoppedMissionId = "";
      state.stoppedMissionName = "";
    }
  }

  /** Tells the page a mission changed under it, so it reloads (operate.mjs listens). */
  function announce(missionId) {
    if (!win?.dispatchEvent) return;
    const type = "kheira:mission-stopped";
    const detail = { missionId };
    win.dispatchEvent(typeof CustomEvent === "function" ? new CustomEvent(type, { detail }) : { type, detail });
  }

  function applyFleetStatus(data, nextPhaseWhenIdle) {
    state.fleetStopped = Boolean(data?.stopped);
    state.killInflight = data?.kill_inflight !== undefined ? Boolean(data.kill_inflight) : true;
    state.local = Boolean(data?.local);
    state.nodes = normalizeNodes(data?.nodes);

    if (state.fleetStopped) {
      state.stopped = true;
      state.scope = state.stoppedMissionId ? "both" : "fleet";
      state.by = String(data?.by ?? "");
      state.at = String(data?.at ?? "");
      state.phase = state.phase === "confirm_resume" ? "confirm_resume" : "stopped";
    } else if (state.stoppedMissionId) {
      state.stopped = true;
      state.scope = "mission";
      state.phase = state.phase === "confirm_resume" ? "confirm_resume" : "stopped";
    } else {
      clearStop(nextPhaseWhenIdle || (state.phase === "resumed" ? "resumed" : "idle"));
    }
    syncPolling();
    emit();
  }

  function applyError(err, fallbackPhase) {
    state.error = err?.message ? String(err.message) : String(err);
    if (fallbackPhase) {
      state.phase = state.stopped ? "stopped" : fallbackPhase;
    }
    syncPolling();
    emit();
  }

  const win = typeof opts.window === "object" && opts.window ? opts.window : null;

  function setMission(nextId, nextName, nextMissionState) {
    const cleanId = String(nextId ?? "").trim();
    const cleanName = nextName !== undefined ? String(nextName ?? "").trim() : (cleanId === state.missionId ? state.missionName : "");
    const reopened = Boolean(cleanId && cleanId === state.stoppedMissionId && (nextMissionState === "running" || nextMissionState === "blocked"));
    if (cleanId === state.missionId && cleanName === state.missionName && !reopened) return snapshot();
    const idChanged = cleanId !== state.missionId;
    state.missionId = cleanId;
    state.missionName = cleanName;
    if ((idChanged || reopened) && state.stopped && !state.fleetStopped) {
      clearStop("idle");
      state.error = "";
    }
    emit();
    return snapshot();
  }

  async function stopAll() {
    if (!doFetch || isBusy(state.phase)) return snapshot();
    state.phase = "stopping";
    state.error = "";
    emit();
    try {
      const res = await doFetch(STOP_ROUTE, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ kill_inflight: true }),
      });
      if (!res.ok) {
        const msg = await extractErrorMessage(res);
        applyError(msg, state.stopped ? "stopped" : "idle");
        return snapshot();
      }
      const data = await parseJsonSafe(res);
      const withdrawn = await closeOpenApprovals();
      if (withdrawn > 0) state.approvalsWithdrawn = (state.approvalsWithdrawn || 0) + withdrawn;
      applyFleetStatus(data ?? { stopped: true }, "idle");
    } catch (err) {
      applyError(err, state.stopped ? "stopped" : "idle");
    }
    return snapshot();
  }

  async function stopShownMission() {
    if (!doFetch || !state.missionId || isBusy(state.phase)) return snapshot();
    const targetId = state.missionId;
    const targetName = state.missionName;
    state.phase = "stopping";
    state.error = "";
    emit();
    try {
      const res = await doFetch(`${apiBase}/${encodeURIComponent(targetId)}/stop`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        const msg = await extractErrorMessage(res);
        applyError(msg, "idle");
        return snapshot();
      }
      const data = await parseJsonSafe(res);
      const withdrawn = await closeOpenApprovals();
      state.stopped = true;
      state.fleetStopped = false;
      state.scope = "mission";
      state.stoppedMissionId = targetId;
      state.stoppedMissionName = String(data?.mission_name ?? data?.name ?? data?.objective ?? targetName ?? "").trim();
      state.approvalsWithdrawn = withdrawn;
      state.by = String(data?.by ?? "owner");
      state.at = String(data?.at ?? "");
      state.error = "";
      state.phase = "stopped";
      syncPolling();
      emit();
      announce(targetId);
    } catch (err) {
      applyError(err, "idle");
    }
    return snapshot();
  }

  function confirmStop() {
    if (state.stopped || isBusy(state.phase)) return Promise.resolve(snapshot());
    if (state.missionId) return stopShownMission();
    return stopAll();
  }

  function requestStop() {
    return confirmStop();
  }

  function requestResume() {
    if (!state.stopped || isBusy(state.phase)) return snapshot();
    state.phase = "confirm_resume";
    emit();
    return snapshot();
  }

  function cancelConfirm() {
    if (state.phase === "confirm_resume") {
      state.phase = "stopped";
      emit();
    }
    return snapshot();
  }

  function clearError() {
    if (!state.error) return snapshot();
    state.error = "";
    emit();
    return snapshot();
  }

  /** The fleet stop as the server has it now; throws its message when it cannot be read. */
  async function readStop() {
    const res = await doFetch(STOP_ROUTE, { headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(await extractErrorMessage(res));
    return (await parseJsonSafe(res)) ?? {};
  }

  let pollFailed = false; // only a poll's own error is cleared by the next good poll; an action's stays until the owner acts
  async function refresh() {
    if (destroyed || !doFetch || isBusy(state.phase)) return snapshot();
    try {
      const data = await readStop();
      await dropGoneMission();
      if (isBusy(state.phase)) return snapshot(); // an action started meanwhile: it owns the state now
      if (pollFailed) state.error = "";
      pollFailed = false;
      applyFleetStatus(data);
    } catch (err) {
      pollFailed = true;
      applyError(err);
    }
    return snapshot();
  }

  /**
   * The stopped banner's three ways out. "resume": lift the fleet stop and run the stopped mission again.
   * "cancel": lift the stop and archive that mission. "lift": lift the stop and nothing else.
   * Whatever fails, the banner stays and says what was and was not done.
   */
  async function recover(action) {
    if (!doFetch || isBusy(state.phase)) return snapshot();
    state.phase = action === "resume" ? "resuming" : "lifting";
    state.error = "";
    pollFailed = false;
    emit();
    let lifted = false;
    let failed = "";
    try {
      // Lift only a real fleet stop: lifting also resumes every minion, one its owner stopped by hand included.
      // Cancel and Lift ask first, as the page may not have heard of a fleet stop yet.
      if (state.fleetStopped || (action !== "resume" && (await readStop()).stopped)) {
        const res = await doFetch(STOP_ROUTE, { method: "DELETE", headers: { Accept: "application/json" } });
        if (!res.ok) throw new Error(await extractErrorMessage(res));
        const data = await parseJsonSafe(res);
        state.fleetStopped = Boolean(data?.stopped);
        state.local = Boolean(data?.local);
        state.nodes = normalizeNodes(data?.nodes);
        lifted = true;
      }
      if (action !== "lift") await dropGoneMission();
      const id = action === "lift" ? "" : state.stoppedMissionId;
      if (id) {
        const what = action === "cancel" ? "was not cancelled" : "did not start again";
        failed = `${lifted ? "The stop is lifted, but the" : "The"} mission ${what}: `;
        const path = action === "cancel" ? `missions/${encodeURIComponent(id)}/archive` : `${encodeURIComponent(id)}/rerun`;
        const res = await doFetch(`${apiBase}/${path}`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Accept: "application/json" },
          body: "{}",
        });
        if (!res.ok) throw new Error(await extractErrorMessage(res));
        if (action === "cancel") announce(id);
      }
      clearStop("resumed");
      syncPolling();
      emit();
    } catch (err) {
      applyError(`${failed}${err?.message ?? err}`, "stopped");
    }
    return snapshot();
  }

  function destroy() {
    destroyed = true;
    stopPolling();
  }

  return {
    getState: snapshot,
    setMission,
    requestStop,
    stopAll,
    requestResume,
    cancelConfirm,
    clearError,
    refresh,
    confirmStop,
    confirmResume: () => recover("resume"),
    cancelMission: () => recover("cancel"),
    liftStop: () => recover("lift"),
    destroy,
  };
}

function findHeader(el) {
  let cur = el?.parentNode ?? null;
  while (cur) {
    const tag = String(cur.tagName ?? "").toUpperCase();
    const cls = String(cur.className ?? "");
    if (tag === "HEADER" || cls.split(/\s+/).includes("stagebar")) return cur;
    cur = cur.parentNode ?? null;
  }
  return null;
}

function insertBanner(doc, slotEl, banner, bannerHostOpt) {
  if (bannerHostOpt) {
    bannerHostOpt.append(banner);
    return;
  }
  const header = findHeader(slotEl);
  const parent = header?.parentNode ?? null;
  if (header && parent && typeof parent.insertBefore === "function") {
    parent.insertBefore(banner, header.nextSibling ?? null);
    return;
  }
  (doc.body ?? slotEl).append(banner);
}

/** Mount the Stop button into `slotEl` (#stop-slot), plus the full-width stopped banner and Resume confirm sheet. */
export function mountStop(slotEl, opts = {}) {
  if (slotEl._stopHandle && typeof slotEl._stopHandle.destroy === "function") {
    slotEl._stopHandle.destroy();
  }
  const doc = opts.doc ?? slotEl.ownerDocument;
  const win = opts.window ?? doc?.defaultView ?? (typeof window !== "undefined" ? window : null);
  ensureCss(doc, "stop.css", "data-trellis-stop-css");
  slotEl.dataset.stopMounted = "1";

  const stopBtn = node(doc, "button", "stop-btn");
  if (slotEl.id === "stop-slot" || !doc.getElementById?.("estop")) {
    stopBtn.id = "estop";
  }
  stopBtn.type = "button";
  stopBtn.title = "Stop this mission at once";
  const stopLabel = node(doc, "span", "stop-label", "Stop");
  stopBtn.append(node(doc, "span", "stop-icon"), stopLabel);
  slotEl.replaceChildren(stopBtn);

  const banner = node(doc, "section", "card stop-banner");
  banner.id = "stop-banner";
  banner.hidden = true;
  banner.setAttribute("role", "status");
  banner.setAttribute("aria-live", "polite");
  insertBanner(doc, slotEl, banner, opts.bannerHost);

  const modalOverlay = node(doc, "div", "stop-modal-ov");
  modalOverlay.id = "stop-confirm-overlay";
  modalOverlay.hidden = true;
  const modalCard = node(doc, "div", "card stop-modal");
  modalCard.setAttribute("role", "dialog");
  modalCard.setAttribute("aria-modal", "true");
  modalCard.setAttribute("aria-labelledby", "stop-modal-title");
  modalOverlay.append(modalCard);
  (opts.modalHost ?? doc.body ?? slotEl).append(modalOverlay);

  let ctrl;

  function render(st) {
    const busy = isBusy(st.phase);
    stopBtn.disabled = st.stopped || busy;
    stopLabel.textContent = st.stopped ? "Stopped" : st.phase === "stopping" ? "Stopping..." : "Stop";
    const stopTarget = st.missionId ? (st.missionName || "this mission") : "everything on every machine";
    stopBtn.title = st.stopped ? "Stopped" : `Stop ${stopTarget} at once`;
    stopBtn.setAttribute("aria-label", st.stopped ? "Stopped" : `Stop ${stopTarget} at once`);
    doc.body?.classList?.toggle?.("fleet-stopped", st.stopped);

    const showBanner = st.stopped || Boolean(st.error);
    banner.hidden = !showBanner;
    banner.classList.toggle("is-stopped", st.stopped);
    banner.classList.toggle("has-error", Boolean(st.error));

    const bannerChildren = [];
    if (st.stopped) {
      const main = node(doc, "div", "stop-banner-main");
      main.append(node(doc, "span", "stop-dot"));

      const copy = node(doc, "div", "stop-banner-copy");
      const baseSub = st.fleetStopped
        ? "All machines stopped. Running tasks and panes halted until you resume."
        : "Nothing new will start · other missions keep running.";
      const withdrawnNote =
        st.approvalsWithdrawn > 0
          ? st.approvalsWithdrawn === 1
            ? " Pending approval withdrawn."
            : ` ${st.approvalsWithdrawn} pending approvals withdrawn.`
          : "";
      copy.append(
        node(doc, "strong", "stop-banner-title", formatBannerHeadline(st)),
        node(doc, "span", "stop-banner-sub", `${baseSub}${withdrawnNote}`),
      );
      main.append(copy);

      if (st.fleetStopped) {
        const list = node(doc, "ul", "stop-nodes");
        list.setAttribute("aria-label", "Per-machine stop status");
        if (st.nodes.length > 0) {
          for (const entry of st.nodes) {
            const info = formatNodeEntry(entry);
            const item = node(doc, "li", `stop-node ${info.isError ? "is-error" : info.ok ? "is-sent" : "is-pending"}`);
            item.append(
              node(doc, "span", "stop-node-host", info.label),
              ": ",
              node(doc, "span", "stop-node-status", info.statusText),
            );
            list.append(item);
          }
        } else if (st.local) {
          const item = node(doc, "li", "stop-node is-sent");
          item.append(node(doc, "span", "stop-node-host", "overlord"), ": ", node(doc, "span", "stop-node-status", "stopped"));
          list.append(item);
        }
        main.append(list);
      }

      const actions = node(doc, "div", "stop-banner-actions");
      const offer = (cls, text, onClick) => {
        const btn = node(doc, "button", cls, text);
        btn.type = "button";
        btn.disabled = busy;
        btn.addEventListener("click", onClick);
        actions.append(btn);
      };
      offer("stop-resume-btn", st.phase === "resuming" ? "Resuming..." : "Resume", () => {
        ctrl.requestResume();
        modalCard.querySelector?.(".stop-cancel-btn")?.focus?.();
      });
      // with no stopped mission, Resume already only lifts the stop
      if (st.stoppedMissionId) {
        offer("stop-cancel-btn stop-cancel-mission-btn", "Cancel mission", () => void ctrl.cancelMission());
        offer("stop-cancel-btn stop-lift-btn", "Lift stop only", () => void ctrl.liftStop());
      }
      if (!st.fleetStopped) offer("stop-all-btn", "Stop everything too", () => void ctrl.stopAll());
      main.append(actions);

      bannerChildren.push(main);
    }

    if (st.error) {
      const errRow = node(doc, "div", "stop-banner-error");
      errRow.setAttribute("role", "alert");
      errRow.append(node(doc, "span", "stop-error-text", st.error));
      const dismissBtn = node(doc, "button", "stop-error-dismiss", "Dismiss");
      dismissBtn.type = "button";
      dismissBtn.setAttribute("aria-label", "Dismiss error");
      dismissBtn.addEventListener("click", () => ctrl.clearError());
      errRow.append(dismissBtn);
      bannerChildren.push(errRow);
    }
    banner.replaceChildren(...bannerChildren);

    const showModal = st.phase === "confirm_resume" || st.phase === "resuming";
    modalOverlay.hidden = !showModal;
    if (showModal) {
      const missionLabel = st.stoppedMissionName || "this mission";
      const titleText = st.stoppedMissionId ? `Resume ${missionLabel}?` : "Resume all machines?";
      const bodyText = st.stoppedMissionId
        ? st.fleetStopped
          ? `Clears the fleet stop on all machines and sets ${missionLabel} up to run again.`
          : `Sets ${missionLabel} up again so you can approve and run it.`
        : "Clears the fleet stop on the overlord and sends node.resume to every active minion.";

      const title = node(doc, "h3", "stop-modal-title", titleText);
      title.id = "stop-modal-title";
      const body = node(doc, "p", "stop-modal-body", bodyText);
      const actions = node(doc, "div", "stop-modal-actions");
      const cancelBtn = node(doc, "button", "stop-cancel-btn", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", () => ctrl.cancelConfirm());

      const confirmBtn = node(
        doc,
        "button",
        "stop-confirm-resume-btn",
        st.phase === "resuming" ? "Resuming..." : "Resume",
      );
      confirmBtn.type = "button";
      confirmBtn.disabled = busy;
      confirmBtn.addEventListener("click", () => {
        void ctrl.confirmResume();
      });

      actions.append(cancelBtn, confirmBtn);
      modalCard.replaceChildren(title, body, actions);
    }
  }

  const initialFromPicker = opts.missionId === undefined ? readPickerMission(doc) : null;
  const initialMissionId =
    opts.missionId !== undefined
      ? opts.missionId
      : initialFromPicker?.missionId ||
        new URLSearchParams(win?.location?.search || "").get("mission") ||
        "";
  const initialMissionName =
    opts.missionName !== undefined ? opts.missionName : initialFromPicker?.missionName || "";

  ctrl = createStopController({
    ...opts,
    ...(win ? { window: win } : {}),
    missionId: initialMissionId,
    missionName: initialMissionName,
    onChange: render,
  });

  stopBtn.addEventListener("click", () => {
    void ctrl.requestStop();
  });

  modalOverlay.addEventListener("click", (ev) => {
    if (ev.target === modalOverlay) ctrl.cancelConfirm();
  });

  const onKeyDown = (ev) => {
    if (ev?.key !== "Escape") return;
    if (ctrl.getState().phase === "confirm_resume") ctrl.cancelConfirm();
  };
  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", onKeyDown);
  }

  let sawMissionEvent = false;
  const onMissionSelected = (ev) => {
    const detail = ev?.detail;
    if (!detail || typeof detail !== "object" || detail.source === "stop") return;
    sawMissionEvent = true;
    const nextId = String(detail.missionId ?? "").trim();
    const fromDom = nextId ? readPickerMission(doc) : null;
    const nextName =
      detail.missionName ??
      detail.name ??
      detail.objective ??
      (fromDom && fromDom.missionId === nextId ? fromDom.missionName : "");
    ctrl.setMission(nextId, nextName);
  };
  win?.addEventListener?.(MISSION_SELECTED_EVENT, onMissionSelected);

  let pickerEl = null;
  let pickerObs = null;
  const syncFromPicker = () => {
    if (sawMissionEvent) return;
    const picked = readPickerMission(doc);
    if (picked) ctrl.setMission(picked.missionId, picked.missionName);
  };
  if (opts.missionId === undefined) {
    pickerEl = doc.getElementById?.("mission-picker") ?? null;
    if (pickerEl) {
      pickerEl.addEventListener?.("change", syncFromPicker);
      if (typeof MutationObserver === "function") {
        pickerObs = new MutationObserver(syncFromPicker);
        pickerObs.observe(pickerEl, { childList: true });
      }
    }
  }

  render(ctrl.getState());
  if (opts.autoRefresh !== false) void ctrl.refresh();

  const handle = {
    controller: ctrl,
    setMission: (id, name, missionState) => ctrl.setMission(id, name, missionState),
    destroy() {
      ctrl.destroy();
      if (typeof doc.removeEventListener === "function") {
        doc.removeEventListener("keydown", onKeyDown);
      }
      win?.removeEventListener?.(MISSION_SELECTED_EVENT, onMissionSelected);
      pickerEl?.removeEventListener?.("change", syncFromPicker);
      pickerObs?.disconnect?.();
      banner.remove();
      modalOverlay.remove();
      slotEl.replaceChildren();
      delete slotEl.dataset.stopMounted;
      if (slotEl._stopHandle === handle) delete slotEl._stopHandle;
    },
    close() {
      this.destroy();
    },
  };
  slotEl._stopHandle = handle;
  return handle;
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const slot = document.getElementById("stop-slot");
  if (slot && !slot.dataset.stopMounted) {
    mountStop(slot);
  }
}
