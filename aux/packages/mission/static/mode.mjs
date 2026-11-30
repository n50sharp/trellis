// Trust mode control, SOP picker, per-minion overrides, override strip, and mode chip (spec 012 T159).
// Implements:
// - specs/012-trust-modes/spec.md design decisions 2 and 5, scenarios 1 and 4
// - specs/012-trust-modes/tasks.md "HTTP shapes" (GET/POST /mission/api/<id>/mode, GET /mission/api/sops)
// - aux/packages/canvas/static/theme/ember.css (ember tokens and .card)
//
// Plain ES module, no build step. All DOM text goes through textContent; never writes HTML strings.

import { bareMinionId, canvasHref, parseStreamEvent } from "./chat.mjs";
import { mountStop } from "./stop.mjs";

const API_BASE = "/mission/api";

export const MODES = ["advisor", "operator", "supervisor"];

export const MODE_LABELS = {
  advisor: "Apprentice",
  operator: "Operator",
  supervisor: "Supervisor",
};

// R73 (Cheng 30 Nov): the three modes. The mode is chosen on the overlord; a minion page only SHOWS it.
export const MODE_DESCRIPTIONS = {
  advisor: "Every run needs your approval, in Agent Chat or the approval panel. A task sent to a minion waits for your approval on that minion.",
  operator: "You approve running the mission and oversee any approval requests. Minions need no approval: their agents carry out the overlord's commands.",
  supervisor: "Fully automatic: the overlord and the minions only report back to you. One approval, to start.",
};

/** What the mode means on a minion (shown read-only on the minion page). */
export const MINION_MODE_RULES = {
  advisor: "A task from the overlord waits for your approval on this machine before it is carried out.",
  operator: "No approval here: this machine's agent carries out the overlord's commands.",
  supervisor: "Fully automatic: this machine only reports back to you.",
};

function node(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null && text !== "") el.textContent = String(text);
  return el;
}

export function normalizeMode(raw) {
  return MODES.includes(raw) ? raw : "operator";
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trellis-mode-css="1"]')) return;
  const href = import.meta?.url ? new URL("./mode.css", import.meta.url).href : "/mission/static/mode.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-mode-css", "1");
  doc.head.append(link);
}

/** Show an in-page modal confirming a mission trust mode change. Resolves true on confirm, false on cancel/Esc/backdrop. */
export function confirmModeChange(doc, { from, to, description } = {}) {
  if (!doc?.body || typeof doc.createElement !== "function") {
    return Promise.resolve(false);
  }
  ensureCss(doc);

  const fromLabel = MODE_LABELS[from] ?? String(from ?? "");
  const toLabel = MODE_LABELS[to] ?? String(to ?? "");
  const desc = description ?? MODE_DESCRIPTIONS[to] ?? "";

  return new Promise((resolve) => {
    let settled = false;

    const backdrop = node(doc, "div", "mode-confirm-backdrop");
    const dialog = node(doc, "div", "card mode-confirm-dialog");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.setAttribute("aria-labelledby", "mode-confirm-title");

    const title = node(doc, "h2", "mode-confirm-title", "Switch mode?");
    title.id = "mode-confirm-title";

    const transition = node(doc, "p", "mode-confirm-transition", `${fromLabel} -> ${toLabel}`);
    const bodyDesc = node(doc, "p", "mode-confirm-desc", desc);

    const actions = node(doc, "div", "mode-confirm-actions");
    const cancelBtn = node(doc, "button", "btn mode-confirm-cancel", "Cancel");
    cancelBtn.type = "button";
    const confirmBtn = node(doc, "button", "btn mode-confirm-submit", `Switch to ${toLabel}`);
    confirmBtn.type = "button";

    actions.append(cancelBtn, confirmBtn);
    dialog.append(title, transition, bodyDesc, actions);
    backdrop.append(dialog);

    function finish(result) {
      if (settled) return;
      settled = true;
      doc.removeEventListener?.("keydown", onKeyDown);
      backdrop.remove();
      resolve(result);
    }

    function onKeyDown(ev) {
      if (ev?.key === "Escape") {
        ev.preventDefault?.();
        finish(false);
      }
    }

    cancelBtn.addEventListener("click", () => finish(false));
    confirmBtn.addEventListener("click", () => finish(true));
    backdrop.addEventListener("click", (ev) => {
      if (ev?.target === backdrop) finish(false);
    });
    backdrop.addEventListener("keydown", onKeyDown);
    doc.addEventListener?.("keydown", onKeyDown);

    doc.body.append(backdrop);
    cancelBtn.focus?.();
  });
}

/** Normalize GET /mission/api/<id>/mode and GET /mission/api/sops into a view model. */
export function buildModeControlModel(modeData, sopsList = []) {
  const mode = normalizeMode(modeData?.mode);
  const selectedSops = Array.isArray(modeData?.sops)
    ? modeData.sops
        .map((s) => (typeof s === "string" ? s : String(s?.name ?? "")))
        .filter(Boolean)
    : [];
  const selectedSet = new Set(selectedSops);

  const availableSops = (Array.isArray(sopsList) ? sopsList : [])
    .filter((s) => s && typeof s.name === "string" && s.name)
    .map((s) => ({
      name: s.name,
      description: String(s.description ?? ""),
      version: Number(s.version ?? 1),
      entries: Number(s.entries ?? 0),
      valid: s.valid !== false,
      reason: s.reason ? String(s.reason) : "",
      selected: selectedSet.has(s.name),
    }));

  const minions = (Array.isArray(modeData?.minions) ? modeData.minions : [])
    .filter((m) => m && typeof m.minion === "string" && m.minion)
    .map((m) => ({
      minion: m.minion,
      mode: normalizeMode(m.mode ?? mode),
      override: Boolean(m.override),
      sops: Array.isArray(m.sops) ? [...m.sops] : [],
      paneId: m.pane_id ? String(m.pane_id) : "",
    }));

  const sopActs5m = Number(modeData?.counts?.sop_acts_5m ?? 0) || 0;
  const pendingConfirmations = Number(modeData?.counts?.pending_confirmations ?? 0) || 0;
  const openRecommendations = Number(modeData?.counts?.open_recommendations ?? 0) || 0;

  const supervisingMinion = minions.find((m) => m.mode === "supervisor") ?? null;
  const showOverrideStrip = minions.length > 0 ? Boolean(supervisingMinion) : mode === "supervisor";

  let takeOverHref = "/canvas/";
  if (supervisingMinion?.paneId) {
    takeOverHref = canvasHref(supervisingMinion.paneId);
  } else if (supervisingMinion?.minion) {
    takeOverHref = `/canvas/?minion=${encodeURIComponent(bareMinionId(supervisingMinion.minion))}`;
  }

  return {
    missionId: String(modeData?.mission_id ?? ""),
    mode,
    description: MODE_DESCRIPTIONS[mode],
    selectedSops,
    availableSops,
    minions,
    counts: {
      sop_acts_5m: sopActs5m,
      pending_confirmations: pendingConfirmations,
      open_recommendations: openRecommendations,
    },
    showSopPicker: mode === "supervisor",
    showOverrideStrip,
    stripText: `Supervising: ${sopActs5m} SOP actions in the last 5 min`,
    supervisingMinion,
    takeOverHref,
  };
}

/** Effective mode for the overlord panel (mission mode) or a specific minion panel. */
export function effectiveModeForSurface(modeData, minion = "") {
  const missionMode = normalizeMode(modeData?.mode);
  const bare = bareMinionId(minion ?? "");
  if (!bare) return missionMode;
  const list = Array.isArray(modeData?.minions) ? modeData.minions : [];
  const hit = list.find((m) => m && bareMinionId(m.minion) === bare);
  return normalizeMode(hit?.mode ?? missionMode);
}

/** Chip text for the overlord or minion side panel header. */
export function formatModeChipText(modeData, minion = "") {
  if (!modeData || !modeData.mode) return "—";
  return MODE_LABELS[effectiveModeForSurface(modeData, minion)];
}

async function resolveActiveMissionId(doFetch, apiBase) {
  if (!doFetch) return "";
  try {
    const r = await doFetch(`${apiBase}/missions`, { headers: { Accept: "application/json" } });
    if (!r.ok) return "";
    const d = await r.json();
    const ms = Array.isArray(d?.missions) ? d.missions : [];
    const active = ms.find((m) => m.state === "running" || m.state === "blocked" || m.state === "judging") ?? ms[0];
    return active?.mission_id ? String(active.mission_id) : "";
  } catch {
    return "";
  }
}

/** DOM-free controller for mission mode, SOP selection, and per-minion overrides. */
export function createModeController(opts = {}) {
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = opts.EventSource ?? (typeof EventSource === "function" ? EventSource : null);
  const apiBase = opts.apiBase ?? API_BASE;
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};

  let missionId = String(opts.missionId ?? "");
  let modeData = opts.initialData ?? null;
  let sopsList = [];
  let sopsLoaded = false;
  let busy = false;
  let error = "";
  let destroyed = false;
  let es = null;

  function emit() {
    onChange({
      missionId,
      model: buildModeControlModel(modeData, sopsList),
      busy,
      error,
    });
  }

  async function loadSops() {
    if (!doFetch || destroyed) return;
    try {
      const res = await doFetch(`${apiBase}/sops`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = await res.json();
      sopsList = Array.isArray(data?.sops) ? data.sops : [];
      sopsLoaded = true;
    } catch {
      // ignore SOP fetch errors; picker shows empty list
    }
  }

  async function refresh() {
    if (!doFetch || destroyed || !missionId) return;
    try {
      const res = await doFetch(`${apiBase}/${encodeURIComponent(missionId)}/mode`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      modeData = await res.json();
      error = "";
      if (modeData?.mode === "supervisor" && !sopsLoaded) {
        await loadSops();
      }
    } catch (err) {
      error = err?.message ? String(err.message) : String(err);
    }
    if (!destroyed) emit();
  }

  async function postMode(body) {
    if (!doFetch || destroyed || !missionId) return;
    busy = true;
    error = "";
    emit();
    try {
      const res = await doFetch(`${apiBase}/${encodeURIComponent(missionId)}/mode`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (body.mode === "supervisor" && !sopsLoaded) {
        await loadSops();
      }
      await refresh();
    } catch (err) {
      error = err?.message ? String(err.message) : String(err);
    } finally {
      busy = false;
      if (!destroyed) emit();
    }
  }

  async function setMissionMode(nextMode, sopsArg) {
    const mode = normalizeMode(nextMode);
    if (mode === "supervisor") {
      const model = buildModeControlModel(modeData, sopsList);
      const sops = Array.isArray(sopsArg) ? [...sopsArg] : model.selectedSops;
      await postMode({ mode: "supervisor", scope: "mission", sops });
      return;
    }
    await postMode({ mode, scope: "mission" });
  }

  async function toggleSop(name) {
    const model = buildModeControlModel(modeData, sopsList);
    const next = new Set(model.selectedSops);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    await postMode({ mode: "supervisor", scope: "mission", sops: [...next] });
  }

  async function setMinionMode(minion, nextMode) {
    const mode = nextMode ? normalizeMode(nextMode) : null;
    await postMode({ mode, scope: "minion", minion });
  }

  function setMission(nextId) {
    const clean = String(nextId ?? "").trim();
    if (clean === missionId) return;
    missionId = clean;
    modeData = null;
    error = "";
    emit();
    if (missionId) void refresh();
  }

  if (ES) {
    es = new ES(`${apiBase}/stream`);
    es.addEventListener("mission_mode_set", (ev) => {
      const data = parseStreamEvent(ev);
      if (!data) return;
      if (missionId && (!data.mission_id || data.mission_id === missionId)) {
        void refresh();
      }
    });
  }

  function destroy() {
    destroyed = true;
    es?.close?.();
    es = null;
  }

  return {
    refresh,
    setMission,
    setMissionMode,
    toggleSop,
    setMinionMode,
    destroy,
  };
}

/** Render the Apprentice / Operator / Supervisor control, SOP picker, per-minion overrides, and override strip. */
export function renderModeControl(slot, ctx = {}) {
  const doc = slot.ownerDocument;
  ensureCss(doc);
  slot.dataset.modeMounted = "1";

  const root = node(doc, "section", "card mode-control");
  root.setAttribute("aria-label", "Trust mode control");

  const switchRow = node(doc, "div", "mode-switch-row");
  const seg = node(doc, "div", "mode-seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Mission trust mode");

  const modeBtns = new Map();
  for (const m of MODES) {
    const btn = node(doc, "button", "mode-seg-btn", MODE_LABELS[m]);
    btn.type = "button";
    btn.dataset.mode = m;
    btn.setAttribute("data-mode", m);
    btn.setAttribute("aria-pressed", "false");
    btn.addEventListener("click", () => {
      void requestModeChange(m);
    });
    modeBtns.set(m, btn);
    seg.append(btn);
  }

  const errLine = node(doc, "span", "mode-error");
  errLine.setAttribute("role", "alert");
  switchRow.append(seg, errLine);

  const descLine = node(doc, "p", "mode-desc", MODE_DESCRIPTIONS.operator);

  const sopPicker = node(doc, "div", "mode-sop-picker");
  sopPicker.hidden = true;
  sopPicker.append(node(doc, "span", "mode-sop-heading", "Optional SOPs (the mode never asks per act)"));
  const sopListEl = node(doc, "div", "mode-sop-list");
  sopPicker.append(sopListEl);

  const perMinion = node(doc, "details", "mode-per-minion");
  perMinion.append(node(doc, "summary", "", "Per minion"));
  const minionListEl = node(doc, "ul", "mode-minion-list");
  perMinion.append(minionListEl);

  const strip = node(doc, "div", "mode-override-strip");
  strip.hidden = true;
  const stripText = node(doc, "span", "mode-strip-text", "");
  const stripActions = node(doc, "div", "mode-strip-actions");
  const takeOverLink = node(doc, "a", "mode-takeover-link", "Take over");
  takeOverLink.href = "/canvas/";
  const switchOpBtn = node(doc, "button", "mode-switch-operator-btn", "Switch to Operator");
  switchOpBtn.type = "button";
  const stripStopSlot = node(doc, "div", "mode-strip-stop");
  stripActions.append(takeOverLink, switchOpBtn, stripStopSlot);
  strip.append(stripText, stripActions);

  root.append(switchRow, descLine, sopPicker, perMinion, strip);
  slot.replaceChildren(root);

  const stopMount = mountStop(stripStopSlot, {
    fetch: ctx.fetch,
    autoRefresh: ctx.autoRefresh ?? false,
    bannerHost: ctx.bannerHost,
    modalHost: ctx.modalHost,
  });

  let latestState = {
    model: buildModeControlModel(ctx.initialData ?? { mission_id: ctx.missionId ?? "", mode: "operator" }),
    busy: false,
    error: "",
  };
  let confirming = false;

  function render(state) {
    latestState = state;
    const { model, busy, error } = state;
    for (const m of MODES) {
      const btn = modeBtns.get(m);
      const active = model.mode === m;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
      btn.disabled = busy;
    }

    descLine.textContent = model.description;
    errLine.textContent = error || "";

    sopPicker.hidden = !model.showSopPicker;
    if (model.showSopPicker) {
      if (model.availableSops.length === 0) {
        sopListEl.replaceChildren(node(doc, "span", "mode-sop-desc", "No SOP skills found."));
      } else {
        const items = model.availableSops.map((s) => {
          const lbl = node(doc, "label", "mode-sop-item");
          const cb = node(doc, "input", "mode-sop-checkbox");
          cb.type = "checkbox";
          cb.setAttribute("type", "checkbox");
          cb.checked = s.selected;
          cb.disabled = busy || !s.valid;
          cb.addEventListener("change", () => {
            void ctrl.toggleSop(s.name);
          });
          lbl.append(cb, node(doc, "span", "mode-sop-name", s.name));
          if (s.description) lbl.append(node(doc, "span", "mode-sop-desc", s.description));
          if (!s.valid && s.reason) lbl.append(node(doc, "span", "mode-error", `(${s.reason})`));
          return lbl;
        });
        sopListEl.replaceChildren(...items);
      }
    }

    if (model.minions.length === 0) {
      minionListEl.replaceChildren(node(doc, "li", "mode-minion-eff", "No minions assigned yet."));
    } else {
      const rows = model.minions.map((m) => {
        const li = node(doc, "li", "mode-minion-row");
        const left = node(doc, "span", "mode-minion-name", bareMinionId(m.minion));
        const eff = node(
          doc,
          "span",
          "mode-minion-eff",
          m.override ? `${MODE_LABELS[m.mode]} (override)` : `${MODE_LABELS[m.mode]} (mission)`,
        );
        const sel = node(doc, "select", "mode-minion-select");
        sel.setAttribute("aria-label", `Mode override for ${bareMinionId(m.minion)}`);
        sel.disabled = busy;

        const choices = [
          { value: "", label: "Use mission mode" },
          { value: "advisor", label: MODE_LABELS.advisor },
          { value: "operator", label: MODE_LABELS.operator },
          { value: "supervisor", label: MODE_LABELS.supervisor },
        ];
        for (const c of choices) {
          const opt = node(doc, "option", "", c.label);
          opt.value = c.value;
          opt.setAttribute("value", c.value);
          sel.append(opt);
        }
        sel.value = m.override ? m.mode : "";
        sel.addEventListener("change", () => {
          void ctrl.setMinionMode(m.minion, sel.value || null);
        });

        li.append(left, eff, sel);
        return li;
      });
      minionListEl.replaceChildren(...rows);
    }

    strip.hidden = !model.showOverrideStrip;
    if (model.showOverrideStrip) {
      stripText.textContent = model.stripText;
      takeOverLink.href = model.takeOverHref;
      switchOpBtn.disabled = busy;
    }
  }

  const ctrl = createModeController({
    ...ctx,
    onChange: render,
  });

  async function requestModeChange(nextMode) {
    const targetMode = normalizeMode(nextMode);
    if (confirming || latestState.busy || targetMode === latestState.model.mode) return;
    confirming = true;
    let ok = false;
    try {
      ok = await confirmModeChange(doc, {
        from: latestState.model.mode,
        to: targetMode,
        description: MODE_DESCRIPTIONS[targetMode],
      });
    } finally {
      confirming = false;
    }
    if (!ok) {
      render(latestState);
      return;
    }
    await ctrl.setMissionMode(targetMode);
  }

  switchOpBtn.addEventListener("click", () => {
    void requestModeChange("operator");
  });

  render(latestState);
  if (ctx.missionId) void ctrl.refresh();

  return {
    controller: ctrl,
    setMission: (id) => ctrl.setMission(id),
    destroy() {
      ctrl.destroy();
      stopMount.destroy();
      slot.replaceChildren();
      delete slot.dataset.modeMounted;
    },
  };
}

/** Render the effective mode chip on the overlord or minion side panel header, refreshed on SSE mission_mode_set. */
export function renderModeChip(el, ctx = {}) {
  const doc = el.ownerDocument;
  ensureCss(doc);

  const apiBase = ctx.apiBase ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = ctx.EventSource ?? (typeof EventSource === "function" ? EventSource : null);
  const minion = ctx.minion ?? ctx.minionId ?? "";

  let activeMissionId = String(ctx.missionId ?? "");
  let destroyed = false;
  let es = null;

  let chip = el.querySelector?.(".mode-chip") ?? null;
  if (!chip) {
    chip = node(doc, "span", "mode-chip", "—");
    el.append(chip);
  }

  function apply(modeData) {
    if (destroyed) return;
    const eff = effectiveModeForSurface(modeData, minion);
    chip.textContent = formatModeChipText(modeData, minion);
    chip.dataset.mode = eff;
    chip.setAttribute("data-mode", eff);
    chip.className = `mode-chip mode-chip-${eff}`;
  }

  async function refresh() {
    if (destroyed || !doFetch) return;
    if (!activeMissionId) {
      activeMissionId = await resolveActiveMissionId(doFetch, apiBase);
      if (!activeMissionId || destroyed) return;
    }
    try {
      const res = await doFetch(`${apiBase}/${encodeURIComponent(activeMissionId)}/mode`, {
        headers: { Accept: "application/json" },
      });
      if (!res.ok) return;
      const data = await res.json();
      apply(data);
    } catch {
      // keep last known chip text on transient fetch error
    }
  }

  if (ES) {
    es = new ES(`${apiBase}/stream`);
    es.addEventListener("mission_mode_set", (ev) => {
      const data = parseStreamEvent(ev);
      if (!data) return;
      if (!activeMissionId || !data.mission_id || data.mission_id === activeMissionId) {
        void refresh();
      }
    });
  }

  if (ctx.initialData) apply(ctx.initialData);
  void refresh();

  return {
    refresh,
    destroy() {
      destroyed = true;
      es?.close?.();
      es = null;
    },
  };
}

// Auto-mount on /mission/ (#mode-slot) and track #mission-picker selection changes.
if (typeof document !== "undefined" && typeof window !== "undefined") {
  const slot = document.getElementById("mode-slot");
  if (slot && !slot.dataset.modeMounted) {
    const picker = document.getElementById("mission-picker");
    const urlMission = new URLSearchParams(window.location?.search || "").get("mission") || "";
    const initialMission = picker?.value || urlMission;
    const mounted = renderModeControl(slot, { missionId: initialMission, autoRefresh: true });

    const syncFromPicker = () => {
      const next = picker?.value || "";
      if (next) mounted.setMission(next);
    };
    if (picker) {
      picker.addEventListener("change", syncFromPicker);
      if (typeof MutationObserver === "function") {
        const obs = new MutationObserver(syncFromPicker);
        obs.observe(picker, { childList: true });
      }
    }
  }
}
