// Fleet-wide Stop button, confirm sheet, stopped banner, and Resume control in #stop-slot (T127).
// Implements:
// - specs/010-ops-setup/spec.md scenario 5 ("Stop") and design decision 3 ("Stop is fleet-wide from the overlord")
// - specs/010-ops-setup/tasks.md "HTTP shapes" (/ops/stop: GET, POST {kill_inflight: true}, DELETE)
// - docs/ux/S42-stop.html and aux/packages/canvas/static/theme/ember.css (ember tokens and .card)
//
// Plain ES module, no build step. All DOM text goes through textContent; no HTML strings are constructed.

export const STOP_ROUTE = "/ops/stop";
/** D41: where the owner's Stop closes every approval request still open in Agent Chat ({decision: "cancel", all: true}). */
export const APPROVALS_ROUTE = "/mission/api/assist/approval";
export const POLL_INTERVAL_MS = 3000;

function node(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null && text !== "") el.textContent = String(text);
  return el;
}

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

/**
 * DOM-free state machine for fleet stop:
 * idle -> confirm -> stopping -> stopped -> confirm_resume -> resuming -> resumed.
 */
export function createStopController(opts = {}) {
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};
  const pollMs = typeof opts.pollMs === "number" && opts.pollMs > 0 ? opts.pollMs : POLL_INTERVAL_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = opts.clearTimer ?? ((id) => clearTimeout(id));
  // D41: after a Stop was accepted, close the approval requests that are still open in Agent Chat (on by default; approvalsRoute: null turns it off).
  const approvalsRoute = opts.approvalsRoute === undefined ? APPROVALS_ROUTE : typeof opts.approvalsRoute === "string" ? opts.approvalsRoute : "";

  async function closeOpenApprovals() {
    if (!approvalsRoute || !doFetch) return;
    try {
      await doFetch(approvalsRoute, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify({ decision: "cancel", all: true }),
      });
    } catch {
      // the Stop itself already went through; the chat keeps showing what it knew
    }
  }

  let destroyed = false;
  let pollId = null;

  const state = {
    phase: "idle",
    stopped: false,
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

  function applyStatus(data, nextPhaseWhenIdle) {
    state.stopped = Boolean(data?.stopped);
    state.by = state.stopped ? String(data?.by ?? "") : "";
    state.at = state.stopped ? String(data?.at ?? "") : "";
    state.killInflight = data?.kill_inflight !== undefined ? Boolean(data.kill_inflight) : true;
    state.local = Boolean(data?.local);
    state.nodes = normalizeNodes(data?.nodes);
    state.error = "";
    if (state.stopped) {
      state.phase = state.phase === "confirm_resume" ? "confirm_resume" : "stopped";
    } else if (nextPhaseWhenIdle) {
      state.phase = nextPhaseWhenIdle;
    } else if (state.phase !== "confirm") {
      state.phase = state.phase === "resumed" ? "resumed" : "idle";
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

  function requestStop() {
    if (state.stopped || state.phase === "stopping" || state.phase === "resuming") return snapshot();
    state.phase = "confirm";
    emit();
    return snapshot();
  }

  function requestResume() {
    if (!state.stopped || state.phase === "stopping" || state.phase === "resuming") return snapshot();
    state.phase = "confirm_resume";
    emit();
    return snapshot();
  }

  function cancelConfirm() {
    if (state.phase === "confirm") {
      state.phase = "idle";
      emit();
    } else if (state.phase === "confirm_resume") {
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

  async function refresh() {
    if (destroyed || !doFetch) return snapshot();
    if (state.phase === "stopping" || state.phase === "resuming") return snapshot();
    try {
      const res = await doFetch(STOP_ROUTE, { headers: { Accept: "application/json" } });
      if (!res.ok) {
        const msg = await extractErrorMessage(res);
        applyError(msg);
        return snapshot();
      }
      const data = await parseJsonSafe(res);
      applyStatus(data ?? {});
    } catch (err) {
      applyError(err);
    }
    return snapshot();
  }

  async function confirmStop() {
    if (!doFetch || state.phase === "stopping" || state.phase === "resuming") return snapshot();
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
        applyError(msg, "idle");
        return snapshot();
      }
      const data = await parseJsonSafe(res);
      applyStatus(data ?? { stopped: true }, "idle");
      await closeOpenApprovals();
    } catch (err) {
      applyError(err, "idle");
    }
    return snapshot();
  }

  async function confirmResume() {
    if (!doFetch || state.phase === "stopping" || state.phase === "resuming") return snapshot();
    state.phase = "resuming";
    state.error = "";
    emit();
    try {
      const res = await doFetch(STOP_ROUTE, {
        method: "DELETE",
        headers: { Accept: "application/json" },
      });
      if (!res.ok) {
        const msg = await extractErrorMessage(res);
        applyError(msg, "idle");
        return snapshot();
      }
      const data = await parseJsonSafe(res);
      applyStatus(data ?? { stopped: false }, "resumed");
    } catch (err) {
      applyError(err, "idle");
    }
    return snapshot();
  }

  function destroy() {
    destroyed = true;
    stopPolling();
  }

  return {
    getState: snapshot,
    requestStop,
    requestResume,
    cancelConfirm,
    clearError,
    refresh,
    confirmStop,
    confirmResume,
    destroy,
  };
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-stop-css="1"]')) return;
  const href = import.meta?.url ? new URL("./stop.css", import.meta.url).href : "/mission/static/stop.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-stop-css", "1");
  doc.head.append(link);
}

function findHeader(el) {
  let cur = el?.parentNode ?? null;
  while (cur) {
    if (String(cur.tagName ?? "").toUpperCase() === "HEADER") return cur;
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

/** Mount the Stop button into `slotEl` (#stop-slot), plus the full-width stopped banner and confirm sheet. */
export function mountStop(slotEl, opts = {}) {
  const doc = slotEl.ownerDocument;
  ensureCss(doc);
  slotEl.dataset.stopMounted = "1";

  const stopBtn = node(doc, "button", "stop-btn");
  stopBtn.id = "estop";
  stopBtn.type = "button";
  stopBtn.title = "Stop everything on every machine";
  stopBtn.setAttribute("aria-haspopup", "dialog");
  stopBtn.append(node(doc, "span", "stop-icon"), node(doc, "span", "stop-label", "Stop"));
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
    const busy = st.phase === "stopping" || st.phase === "resuming";
    stopBtn.disabled = st.stopped || busy;
    stopBtn.setAttribute("aria-label", st.stopped ? "Everything is stopped" : "Stop everything on every machine");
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
      copy.append(
        node(doc, "strong", "stop-banner-title", formatBannerHeadline(st)),
        node(doc, "span", "stop-banner-sub", "All machines stopped. Running tasks and panes halted until you resume."),
      );
      main.append(copy);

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

      const resumeBtn = node(doc, "button", "stop-resume-btn", st.phase === "resuming" ? "Resuming..." : "Resume");
      resumeBtn.type = "button";
      resumeBtn.disabled = busy;
      resumeBtn.addEventListener("click", () => ctrl.requestResume());
      main.append(resumeBtn);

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

    const showModal =
      st.phase === "confirm" || st.phase === "stopping" || st.phase === "confirm_resume" || st.phase === "resuming";
    modalOverlay.hidden = !showModal;
    if (showModal) {
      const isResume = st.phase === "confirm_resume" || st.phase === "resuming";
      const title = node(
        doc,
        "h3",
        "stop-modal-title",
        isResume ? "Resume all machines?" : "Stop everything on every machine?",
      );
      title.id = "stop-modal-title";
      const body = node(
        doc,
        "p",
        "stop-modal-body",
        isResume
          ? "Clears the fleet stop on the overlord and sends node.resume to every active minion."
          : "Stops the overlord and every active minion, kills running tasks and browsers, and blocks new launches until you resume.",
      );
      const actions = node(doc, "div", "stop-modal-actions");
      const cancelBtn = node(doc, "button", "stop-cancel-btn", "Cancel");
      cancelBtn.type = "button";
      cancelBtn.disabled = busy;
      cancelBtn.addEventListener("click", () => ctrl.cancelConfirm());

      const confirmBtn = node(
        doc,
        "button",
        isResume ? "stop-confirm-resume-btn" : "stop-confirm-btn",
        isResume
          ? st.phase === "resuming"
            ? "Resuming..."
            : "Resume"
          : st.phase === "stopping"
            ? "Stopping..."
            : "Stop",
      );
      confirmBtn.type = "button";
      confirmBtn.disabled = busy;
      confirmBtn.addEventListener("click", () => {
        if (isResume) void ctrl.confirmResume();
        else void ctrl.confirmStop();
      });

      actions.append(cancelBtn, confirmBtn);
      modalCard.replaceChildren(title, body, actions);
    }
  }

  ctrl = createStopController({
    ...opts,
    onChange: render,
  });

  stopBtn.addEventListener("click", () => {
    ctrl.requestStop();
    modalCard.querySelector?.(".stop-cancel-btn")?.focus?.();
  });

  modalOverlay.addEventListener("click", (ev) => {
    if (ev.target === modalOverlay) ctrl.cancelConfirm();
  });

  const onKeyDown = (ev) => {
    if (ev.key !== "Escape") return;
    const phase = ctrl.getState().phase;
    if (phase === "confirm" || phase === "confirm_resume") ctrl.cancelConfirm();
  };
  if (typeof doc.addEventListener === "function") {
    doc.addEventListener("keydown", onKeyDown);
  }

  render(ctrl.getState());
  if (opts.autoRefresh !== false) void ctrl.refresh();

  return {
    controller: ctrl,
    destroy() {
      ctrl.destroy();
      if (typeof doc.removeEventListener === "function") {
        doc.removeEventListener("keydown", onKeyDown);
      }
      banner.remove();
      modalOverlay.remove();
      slotEl.replaceChildren();
      delete slotEl.dataset.stopMounted;
    },
  };
}

if (typeof document !== "undefined" && typeof window !== "undefined") {
  const slot = document.getElementById("stop-slot");
  if (slot && !slot.dataset.stopMounted) {
    mountStop(slot);
  }
}
