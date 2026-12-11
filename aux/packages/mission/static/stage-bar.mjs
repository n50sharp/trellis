// Three-mode trust segment: Apprentice, Operator, Supervisor (R198-C2, T208).
// Implements:
// - docs/ux/v112/r198-spec.md sections 1-3 card C, 6 review fix 1.6 (no Setting-up tab; scope label; confirm only toward fewer checks)
// - specs/015-ui-flow/spec.md design decision 9 and scenario 4
// - aux/packages/canvas/static/theme/ember.css (ember tokens)
//
// Plain ES module, no build step. All DOM text goes through textContent; never writes HTML strings.

import {
  MODE_LABELS,
  MODES,
  confirmModeChange,
  ensureModeCss,
  formatMachineLabel,
  isFewerChecks,
  normalizeMode,
} from "./mode.mjs";
import { parseStreamEvent } from "./chat.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { pageEventSource } from "./shared-es.mjs";

const API_BASE = "/mission/api";

export const STAGES = [...MODES];

export const STAGE_LABELS = {
  advisor: MODE_LABELS.advisor,
  operator: MODE_LABELS.operator,
  supervisor: MODE_LABELS.supervisor,
};

export function modeScopeLabel(missionId) {
  return missionId ? "Mode · this mission" : "Mode · default for new missions";
}

const SAMPLE_FIXTURE = {
  state: "running",
  mode: "operator",
};

function node(doc, tag, cls, text) {
  const el = doc.createElement(tag);
  if (cls) el.className = cls;
  if (text !== undefined && text !== null && text !== "") el.textContent = String(text);
  return el;
}

function ensureCss(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (!doc.querySelector?.('link[data-trellis-stage-bar-css="1"]')) {
    const href = import.meta?.url ? new URL("./stage-bar.css", import.meta.url).href : "/mission/static/stage-bar.css";
    if (href.startsWith("http:") || href.startsWith("https:") || href.startsWith("/")) {
      const link = doc.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.setAttribute("data-trellis-stage-bar-css", "1");
      doc.head.append(link);
    }
  }
  ensureModeCss(doc);
}

async function readErrorEnvelope(res) {
  try {
    const body = await res.json();
    const code = body?.error?.code ? String(body.error.code) : "";
    const message = body?.error?.message ? String(body.error.message) : "";
    if (code) return { code, text: message ? `${code}: ${message}` : code };
  } catch {
    // ignore non-JSON error bodies
  }
  return { code: "", text: `HTTP ${res.status}` };
}

/** Derive the active mode from mission state (or mission object) and trust mode. */
export function stageOf(_mission, mode) {
  return normalizeMode(mode);
}

/** Mount the 3-mode segment (Apprentice, Operator, Supervisor) into `el`. */
export function mountStageBar(el, opts = {}) {
  const doc = opts.doc ?? el?.ownerDocument;
  if (!el || !doc) throw new Error("mountStageBar requires a target element and document");
  ensureCss(doc);

  const win = opts.window ?? doc.defaultView ?? (typeof window !== "undefined" ? window : null);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(opts.EventSource);
  const apiBase = opts.apiBase ?? API_BASE;
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};

  let missionId = String(opts.missionId ?? "").trim();
  let missionState = opts.missionState ?? opts.mission?.state ?? "";
  let missionName = String(opts.mission?.name ?? opts.mission?.objective ?? opts.mission?.text ?? opts.missionName ?? "").trim();
  let currentMode = opts.initialMode ?? "";
  let selectedSops = [];
  let modeMinions = [];
  let cachedMachineLabel = "";
  let isSample = false;
  let busy = false;
  let loadingStage = "";
  let confirming = false;
  let errorText = "";
  let errorCode = "";
  let destroyed = false;
  let es = null;
  const pageLoader = createPageLoader(doc);

  const root = node(doc, "div", "stage-bar-wrap");
  const scopeLabel = node(doc, "span", "stage-scope-label", modeScopeLabel(missionId));
  const bar = node(doc, "div", "stage-bar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Mission trust mode");

  const buttons = new Map();
  for (const id of STAGES) {
    const btn = node(doc, "button", "stage-bar-btn", STAGE_LABELS[id]);
    btn.type = "button";
    btn.dataset.stage = id;
    btn.setAttribute("data-stage", id);
    btn.addEventListener("click", () => {
      void selectStage(id);
    });
    buttons.set(id, btn);
    bar.append(btn);
  }

  const sampleTag = node(doc, "span", "stage-sample-tag", "Sample data");
  sampleTag.hidden = true;

  const errEl = node(doc, "span", "stage-error", "");
  errEl.setAttribute("role", "alert");
  errEl.hidden = true;

  root.append(scopeLabel, bar, sampleTag, errEl);
  el.replaceChildren(root);

  function render() {
    if (destroyed) return;
    scopeLabel.textContent = modeScopeLabel(missionId);
    const active = stageOf(missionState, currentMode);

    for (const id of STAGES) {
      const btn = buttons.get(id);
      const isCurrent = id === active;
      btn.classList.toggle("is-active", isCurrent);
      btn.setAttribute("aria-pressed", isCurrent ? "true" : "false");
      if (isCurrent) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute?.("aria-current");
      setButtonLoading(btn, busy && loadingStage === id);
      btn.disabled = busy;
    }
    if (busy) bar.setAttribute("aria-busy", "true");
    else bar.removeAttribute?.("aria-busy");

    sampleTag.hidden = !isSample;
    errEl.textContent = errorText;
    errEl.hidden = !errorText;
  }

  function emitChange() {
    onChange({
      missionId,
      stage: stageOf(missionState, currentMode),
      mode: normalizeMode(currentMode),
      missionState,
      sample: isSample,
      errorCode,
    });
  }

  function getMachineLabelSync() {
    if (opts.machineName) return opts.machineName;
    const direct = formatMachineLabel(modeMinions);
    if (direct !== "your machines") return direct;
    return cachedMachineLabel || "your machines";
  }

  async function refreshMachines() {
    if (opts.machineName) return;
    if (formatMachineLabel(modeMinions) !== "your machines") {
      cachedMachineLabel = "";
      return;
    }
    if (!doFetch || destroyed) return;
    try {
      const res = await doFetch(`${apiBase}/machines`, { headers: { Accept: "application/json" } });
      if (!res?.ok) return;
      const data = await res.json();
      const list = Array.isArray(data?.machines) ? data.machines : [];
      const wanted = new Set(modeMinions.map((m) => String(m?.minion ?? "").replace(/^minion:/, "")).filter(Boolean));
      const matched = wanted.size > 0 ? list.filter((m) => wanted.has(String(m?.node_id ?? ""))) : [];
      const pool = matched.length > 0 ? matched : list.filter((m) => m?.role !== "overlord" && m?.online !== false);
      cachedMachineLabel = formatMachineLabel(pool.length > 0 ? pool : list);
    } catch {
      // ignore if /machines is unavailable in minimal test stubs
    }
  }

  async function selectStage(nextStage) {
    if (destroyed || busy || confirming) return;
    if (!doFetch || !missionId) return;

    const fromMode = normalizeMode(currentMode);
    const mode = normalizeMode(nextStage);
    if (mode === fromMode) return;

    if (isFewerChecks(fromMode, mode)) {
      confirming = true;
      let ok = false;
      try {
        ok = await confirmModeChange(doc, {
          from: fromMode,
          to: mode,
          machine: getMachineLabelSync(),
          missionName,
          anchor: root,
        });
      } finally {
        confirming = false;
      }
      if (destroyed || !ok) {
        render();
        return;
      }
    }

    busy = true;
    loadingStage = mode;
    pageLoader.start();
    errorText = "";
    errorCode = "";
    render();

    try {
      const payload =
        mode === "supervisor"
          ? { mode: "supervisor", scope: "mission", sops: [...selectedSops] }
          : { mode, scope: "mission" };
      const res = await doFetch(`${apiBase}/${encodeURIComponent(missionId)}/mode`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const err = await readErrorEnvelope(res);
        errorCode = err.code;
        errorText = err.text;
        return;
      }
      currentMode = mode;
      isSample = false;
      emitChange();
    } catch (err) {
      errorText = err?.message ? String(err.message) : String(err);
    } finally {
      busy = false;
      loadingStage = "";
      pageLoader.stop();
      render();
    }
  }

  async function fetchMissionState() {
    if (!doFetch || !missionId) return;
    try {
      const res = await doFetch(`${apiBase}/missions`, { headers: { Accept: "application/json" } });
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data?.missions) ? data.missions : [];
      const hit = list.find((m) => m && m.mission_id === missionId);
      if (hit?.state) missionState = String(hit.state);
      if (!missionName && (hit?.name || hit?.objective)) {
        missionName = String(hit.name || hit.objective).trim();
      }
    } catch {
      // ignore; missionState may be supplied by caller or not needed when running
    }
  }

  async function refresh() {
    if (destroyed) return;
    if (!doFetch || !missionId) {
      isSample = !doFetch;
      missionState = missionState || SAMPLE_FIXTURE.state;
      currentMode = currentMode || SAMPLE_FIXTURE.mode;
      render();
      emitChange();
      return;
    }

    try {
      const [modeRes] = await Promise.all([
        doFetch(`${apiBase}/${encodeURIComponent(missionId)}/mode`, { headers: { Accept: "application/json" } }),
        opts.missionState === undefined ? fetchMissionState() : Promise.resolve(),
      ]);
      if (!modeRes.ok) {
        const err = await readErrorEnvelope(modeRes);
        errorCode = err.code;
        errorText = err.text;
        isSample = true;
        missionState = missionState || SAMPLE_FIXTURE.state;
        currentMode = currentMode || SAMPLE_FIXTURE.mode;
        render();
        emitChange();
        return;
      }
      const data = await modeRes.json();
      currentMode = data?.mode ?? "";
      selectedSops = Array.isArray(data?.sops)
        ? data.sops.map((s) => (typeof s === "string" ? s : String(s?.name ?? ""))).filter(Boolean)
        : [];
      modeMinions = Array.isArray(data?.minions) ? data.minions : [];
      await refreshMachines();
      isSample = false;
      errorText = "";
      errorCode = "";
      render();
      emitChange();
    } catch {
      isSample = true;
      missionState = missionState || SAMPLE_FIXTURE.state;
      currentMode = currentMode || SAMPLE_FIXTURE.mode;
      render();
      emitChange();
    }
  }

  function setMission(nextId, nextState, nextName) {
    const clean = String(nextId ?? "").trim();
    const changed = clean !== missionId;
    missionId = clean;
    if (nextState !== undefined) missionState = String(nextState ?? "");
    if (nextName !== undefined) missionName = String(nextName ?? "").trim();
    else if (changed) missionName = "";
    if (changed) {
      modeMinions = [];
      cachedMachineLabel = "";
    }
    errorText = "";
    errorCode = "";
    render();
    if (missionId) void refresh();
  }

  const onMissionSelected = (ev) => {
    const detail = ev?.detail;
    if (!detail || typeof detail !== "object" || detail.source === "stage-bar") return;
    const nextId = String(detail.missionId ?? "").trim();
    const nextName = detail.missionName ?? detail.name ?? detail.objective;
    if (nextId !== missionId) {
      setMission(nextId, detail.state, nextName !== undefined ? nextName : undefined);
    } else if (nextName !== undefined && String(nextName).trim() !== missionName) {
      missionName = String(nextName).trim();
    }
  };
  win?.addEventListener?.("kheira:mission-selected", onMissionSelected);

  if (ES) {
    es = new ES(`${apiBase}/stream`);
    const onStream = (ev) => {
      const data = parseStreamEvent(ev);
      if (!data) return;
      if (!missionId || !data.mission_id || data.mission_id === missionId) {
        void refresh();
      }
    };
    es.addEventListener("mission_mode_set", onStream);
    es.addEventListener("mission_state_change", onStream);
  }

  render();
  if (missionId) void refresh();

  return {
    refresh,
    setMission,
    setState(nextState) {
      missionState = String(nextState ?? "");
      render();
      emitChange();
    },
    destroy() {
      destroyed = true;
      pageLoader.destroy();
      win?.removeEventListener?.("kheira:mission-selected", onMissionSelected);
      es?.close?.();
      es = null;
      el.replaceChildren();
    },
    close() {
      this.destroy();
    },
  };
}
