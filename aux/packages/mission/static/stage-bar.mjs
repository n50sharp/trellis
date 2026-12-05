// Mission stage bar: Setting-up, Apprentice, Operator, Supervisor (spec 015 T208).
// Implements:
// - specs/015-ui-flow/spec.md design decision 9 and scenario 4
// - docs/ui-mockups-2026-11-25/4-operation.html header (four stage names)
// - aux/packages/canvas/static/theme/ember.css (ember tokens)
//
// Plain ES module, no build step. All DOM text goes through textContent; never writes HTML strings.

import { MODE_DESCRIPTIONS, MODE_LABELS, confirmModeChange, normalizeMode } from "./mode.mjs";
import { parseStreamEvent } from "./chat.mjs";
import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { pageEventSource } from "./shared-es.mjs";

const API_BASE = "/mission/api";

export const STAGES = ["setting_up", "advisor", "operator", "supervisor"];

export const STAGE_LABELS = {
  setting_up: "Setting-up",
  advisor: MODE_LABELS.advisor,
  operator: MODE_LABELS.operator,
  supervisor: MODE_LABELS.supervisor,
};

export const SETTING_UP_TOOLTIP = "Starting the mission leaves Setting-up";
/** D29: while the mission is a draft or planned, Setting-up reopens its setup page. */
export const SETTING_UP_OPEN_TOOLTIP = "Open this mission's setup";
export const SETUP_PAGE = "/mission/static/mission-setup.html";

/** The setup page of one mission (it loads and saves THAT mission, not the last one used). */
export function setupUrl(missionId) {
  return `${SETUP_PAGE}?mission=${encodeURIComponent(String(missionId))}`;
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
  if (doc.querySelector?.('link[data-trellis-stage-bar-css="1"]')) return;
  const href = import.meta?.url ? new URL("./stage-bar.css", import.meta.url).href : "/mission/static/stage-bar.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trellis-stage-bar-css", "1");
  doc.head.append(link);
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

/** Derive the active stage from mission state (or mission object) and trust mode. */
export function stageOf(mission, mode) {
  const state = typeof mission === "string" ? mission : mission?.state;
  if (state === "draft" || state === "planned") return "setting_up";
  return normalizeMode(mode);
}

/** Mount the 4-stage bar (Setting-up, Apprentice, Operator, Supervisor) into `el`. */
export function mountStageBar(el, opts = {}) {
  const doc = opts.doc ?? el?.ownerDocument;
  if (!el || !doc) throw new Error("mountStageBar requires a target element and document");
  ensureCss(doc);

  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(opts.EventSource);
  const apiBase = opts.apiBase ?? API_BASE;
  const onChange = typeof opts.onChange === "function" ? opts.onChange : () => {};

  let missionId = String(opts.missionId ?? "");
  let missionState = opts.missionState ?? opts.mission?.state ?? "";
  let currentMode = opts.initialMode ?? "";
  let selectedSops = [];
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
  const bar = node(doc, "div", "stage-bar");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Mission stage");

  const buttons = new Map();
  for (const id of STAGES) {
    const btn = node(doc, "button", "stage-bar-btn", STAGE_LABELS[id]);
    btn.type = "button";
    btn.dataset.stage = id;
    btn.setAttribute("data-stage", id);
    if (id === "setting_up") {
      btn.title = SETTING_UP_TOOLTIP;
      btn.addEventListener("click", () => openSetup());
    } else {
      btn.addEventListener("click", () => {
        void selectStage(id);
      });
    }
    buttons.set(id, btn);
    bar.append(btn);
  }

  const sampleTag = node(doc, "span", "stage-sample-tag", "Sample data");
  sampleTag.hidden = true;

  const errEl = node(doc, "span", "stage-error", "");
  errEl.setAttribute("role", "alert");
  errEl.hidden = true;

  root.append(bar, sampleTag, errEl);
  el.replaceChildren(root);

  /** Setting-up can be reopened while the selected mission is a draft or planned, or has ended (R122: set it up again to rerun). */
  function setupOpen() {
    return !!missionId && ["draft", "planned", "done", "failed"].includes(missionState);
  }

  function openSetup() {
    if (destroyed || busy || !setupOpen()) return;
    const go = opts.navigate ?? ((url) => doc.defaultView?.location?.assign(url));
    go(setupUrl(missionId));
  }

  function render() {
    if (destroyed) return;
    const active = stageOf(missionState, currentMode);
    const activeIdx = STAGES.indexOf(active);
    const activeMode = normalizeMode(currentMode);

    for (let i = 0; i < STAGES.length; i += 1) {
      const id = STAGES[i];
      const btn = buttons.get(id);
      const isCurrent = id === active;
      const isDone = activeIdx > i;
      const isPressed = id === "setting_up" ? isCurrent : id === activeMode;
      btn.classList.toggle("is-active", isCurrent);
      btn.classList.toggle("is-done", isDone);
      btn.setAttribute("aria-pressed", isPressed ? "true" : "false");
      if (isCurrent) btn.setAttribute("aria-current", "step");
      else btn.removeAttribute?.("aria-current");
      setButtonLoading(btn, busy && loadingStage === id);
      if (id === "setting_up") {
        const canOpen = setupOpen() && !busy;
        btn.disabled = !canOpen;
        btn.title = setupOpen() ? SETTING_UP_OPEN_TOOLTIP : SETTING_UP_TOOLTIP;
        btn.setAttribute("aria-disabled", canOpen ? "false" : "true");
      } else {
        btn.disabled = busy;
      }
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

  async function selectStage(nextStage) {
    if (destroyed || busy || confirming || nextStage === "setting_up") return;
    if (!doFetch || !missionId) return;

    const fromMode = normalizeMode(currentMode);
    const mode = normalizeMode(nextStage);
    if (mode === fromMode) return;

    confirming = true;
    let ok = false;
    try {
      ok = await confirmModeChange(doc, {
        from: fromMode,
        to: mode,
        description: MODE_DESCRIPTIONS[mode],
      });
    } finally {
      confirming = false;
    }
    if (destroyed || !ok) {
      render();
      return;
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
    } catch {
      // ignore; missionState may be supplied by caller or not needed when running
    }
  }

  async function refresh() {
    if (destroyed) return;
    if (!doFetch || !missionId) {
      isSample = true;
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
    setMission(nextId, nextState) {
      missionId = String(nextId ?? "").trim();
      if (nextState !== undefined) missionState = String(nextState ?? "");
      errorText = "";
      errorCode = "";
      render();
      if (missionId) void refresh();
    },
    setState(nextState) {
      missionState = String(nextState ?? "");
      render();
      emitChange();
    },
    destroy() {
      destroyed = true;
      pageLoader.destroy();
      es?.close?.();
      es = null;
      el.replaceChildren();
    },
    close() {
      this.destroy();
    },
  };
}
