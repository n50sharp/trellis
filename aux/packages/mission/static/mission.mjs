// Trellis Mission full-page shell (spec 009 design decisions 5, 6, 7; scenarios 1, 8; tasks.md T105).
// Plain ES module, no build step. Every DOM text write uses textContent.

import { missionLabel } from "./mission-label.mjs";
import { createAssigneeSelect } from "./plan-steps.mjs";

const API_BASE = "/mission/api";

const el = {
  missionState: document.getElementById("mission-state"),
  missionPicker: document.getElementById("mission-picker"),
  refreshBtn: document.getElementById("refresh-missions-btn"),
  newMissionBtn: document.getElementById("new-mission-btn"),
  ownerLogin: document.getElementById("owner-login"),
  createPanel: document.getElementById("create-panel"),
  createForm: document.getElementById("create-form"),
  goalText: document.getElementById("goal-text"),
  fieldObjective: document.getElementById("field-objective"),
  fieldAreaAsset: document.getElementById("field-area-asset"),
  fieldScope: document.getElementById("field-scope"),
  fieldWindowFrom: document.getElementById("field-window-from"),
  fieldWindowTo: document.getElementById("field-window-to"),
  fieldWindowTz: document.getElementById("field-window-tz"),
  criteriaInput: document.getElementById("criteria-input"),
  btnAddCriterion: document.getElementById("btn-add-criterion"),
  criteriaList: document.getElementById("criteria-list"),
  appSource: document.getElementById("app-source"),
  appId: document.getElementById("app-id"),
  appTarget: document.getElementById("app-target"),
  btnAddApp: document.getElementById("btn-add-app"),
  appsList: document.getElementById("apps-list"),
  constraintInput: document.getElementById("constraint-input"),
  btnAddConstraint: document.getElementById("btn-add-constraint"),
  constraintsList: document.getElementById("constraints-list"),
  interestInput: document.getElementById("interest-input"),
  btnAddInterest: document.getElementById("btn-add-interest"),
  interestsList: document.getElementById("interests-list"),
  btnCreateMission: document.getElementById("btn-create-mission"),
  btnCancelCreate: document.getElementById("btn-cancel-create"),
  createFeedback: document.getElementById("create-feedback"),
  missionReview: document.getElementById("mission-review"),
  reviewObjective: document.getElementById("review-objective"),
  reviewId: document.getElementById("review-id"),
  reviewState: document.getElementById("review-state"),
  reviewText: document.getElementById("review-text"),
  reviewCriteria: document.getElementById("review-criteria"),
  reviewAreaAsset: document.getElementById("review-area-asset"),
  reviewScope: document.getElementById("review-scope"),
  reviewApps: document.getElementById("review-apps"),
  reviewWindow: document.getElementById("review-window"),
  reviewConstraints: document.getElementById("review-constraints"),
  reviewInterests: document.getElementById("review-interests"),
  planRevision: document.getElementById("plan-revision"),
  planFeedback: document.getElementById("plan-feedback"),
  planEmpty: document.getElementById("plan-empty"),
  planStepsList: document.getElementById("plan-steps-list"),
  btnAddStep: document.getElementById("btn-add-step"),
  btnSavePlan: document.getElementById("btn-save-plan"),
  btnStartMission: document.getElementById("btn-start-mission"),
};

const state = {
  login: null,
  missions: [],
  machines: [],
  teamMembers: [],
  selectedId: "",
  selectedMission: null,
  planRevision: 0,
  steps: [],
  draftCriteria: [],
  draftApps: [],
  draftConstraints: [],
  draftInterests: [],
};

function setFeedback(node, text, tone = "") {
  if (!node) return;
  node.textContent = text;
  node.className = tone ? `feedback-line ${tone}` : "feedback-line";
}

function setStatePill(node, missionState) {
  if (!node) return;
  const label = missionState || "No mission";
  node.textContent = label;
  node.className = `status-pill state-${missionState || "draft"}`;
}

async function apiJson(url, init = {}) {
  const res = await fetch(url, init);
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

function formatAppLabel(app) {
  if (typeof app === "string") return app;
  if (!app || typeof app !== "object") return "";
  const target = app.source === "desktop" ? app.command : app.origin;
  return target ? `${app.app_id} (${app.source}: ${target})` : app.app_id;
}

function renderChipList(container, items, onRemove, labelFn = (x) => String(x)) {
  if (!container) return;
  container.textContent = "";
  items.forEach((item, idx) => {
    const li = document.createElement("li");
    li.className = "chip-item";

    const span = document.createElement("span");
    span.textContent = labelFn(item);
    li.appendChild(span);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-small";
    btn.textContent = "×";
    btn.setAttribute("aria-label", `Remove ${labelFn(item)}`);
    btn.addEventListener("click", () => onRemove(idx));
    li.appendChild(btn);

    container.appendChild(li);
  });
}

function renderDraftLists() {
  renderChipList(el.criteriaList, state.draftCriteria, (idx) => {
    state.draftCriteria.splice(idx, 1);
    renderDraftLists();
  });
  renderChipList(
    el.appsList,
    state.draftApps,
    (idx) => {
      state.draftApps.splice(idx, 1);
      renderDraftLists();
    },
    formatAppLabel,
  );
  renderChipList(el.constraintsList, state.draftConstraints, (idx) => {
    state.draftConstraints.splice(idx, 1);
    renderDraftLists();
  });
  renderChipList(el.interestsList, state.draftInterests, (idx) => {
    state.draftInterests.splice(idx, 1);
    renderDraftLists();
  });
}

function addStringDraftItem(inputEl, targetList) {
  const val = inputEl?.value.trim() ?? "";
  if (!val) return;
  targetList.push(val);
  inputEl.value = "";
  renderDraftLists();
}

function deriveAppId(source, target, rawId) {
  if (rawId) return rawId;
  const slug = target
    .replace(/^https?:\/\//i, "")
    .replace(/[^a-z0-9]+/gi, "-")
    .replace(/^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 32);
  return slug || `${source}-app-${state.draftApps.length + 1}`;
}

function addAppDraftItem() {
  const target = el.appTarget?.value.trim() ?? "";
  const rawId = el.appId?.value.trim() ?? "";
  const source = el.appSource?.value === "desktop" ? "desktop" : "web";
  if (!target && !rawId) return;
  const app = {
    app_id: deriveAppId(source, target, rawId),
    source,
  };
  if (source === "web" && target) {
    app.origin = target;
  } else if (source === "desktop" && target) {
    app.command = target;
  }
  state.draftApps.push(app);
  if (el.appId) el.appId.value = "";
  if (el.appTarget) el.appTarget.value = "";
  renderDraftLists();
}

function isPlanEditable(mission) {
  return Boolean(mission && (mission.state === "draft" || mission.state === "planned"));
}

function renderMissionPicker() {
  if (!el.missionPicker) return;
  el.missionPicker.textContent = "";
  if (state.missions.length === 0) {
    const opt = document.createElement("option");
    opt.value = "";
    opt.textContent = "No missions yet";
    el.missionPicker.appendChild(opt);
    return;
  }
  for (const m of state.missions) {
    const opt = document.createElement("option");
    opt.value = m.mission_id;
    opt.title = m.mission_id;
    opt.textContent = `${missionLabel(m)} [${m.state}]`;
    if (m.mission_id === state.selectedId) {
      opt.selected = true;
    }
    el.missionPicker.appendChild(opt);
  }
  el.missionPicker.value = state.selectedId;
}

/** D28: why the last planning attempt failed, in plain words (the same line the owner got in Agent Chat). */
function renderPlanError(m) {
  if (!el.missionReview) return;
  let note = el.missionReview.querySelector?.("#review-plan-error") ?? null;
  const text = m.state === "draft" && m.plan_error ? m.plan_error : "";
  if (!text) {
    if (note) note.hidden = true;
    return;
  }
  if (!note) {
    note = document.createElement("p");
    note.id = "review-plan-error";
    note.className = "feedback-line error";
    note.setAttribute("role", "alert");
    el.missionReview.prepend(note);
  }
  note.hidden = false;
  note.textContent = text;
}

function renderMissionReview() {
  const m = state.selectedMission;
  setStatePill(el.missionState, m ? m.state : "");
  if (!m) {
    el.missionReview?.classList.add("hidden");
    return;
  }
  el.missionReview?.classList.remove("hidden");
  if (el.reviewObjective) el.reviewObjective.textContent = missionLabel(m);
  if (el.reviewId) {
    el.reviewId.textContent = `${missionLabel(m)} [${m.state}]`;
    el.reviewId.title = m.mission_id;
  }
  setStatePill(el.reviewState, m.state);
  renderPlanError(m);
  if (el.reviewText) el.reviewText.textContent = m.text || "";
  if (el.reviewCriteria) {
    el.reviewCriteria.textContent =
      m.success_criteria && m.success_criteria.length > 0 ? m.success_criteria.join("; ") : "—";
  }
  if (el.reviewAreaAsset) el.reviewAreaAsset.textContent = m.area_asset || "—";
  if (el.reviewScope) el.reviewScope.textContent = m.scope || "—";
  if (el.reviewApps) {
    el.reviewApps.textContent =
      m.apps && m.apps.length > 0 ? m.apps.map(formatAppLabel).join(", ") : "Default node apps";
  }
  if (el.reviewWindow) {
    const w = m.time_window;
    if (w && (w.from || w.to || w.tz)) {
      el.reviewWindow.textContent = `${w.from || "?"} – ${w.to || "?"}${w.tz ? ` (${w.tz})` : ""}`;
    } else {
      el.reviewWindow.textContent = "—";
    }
  }
  if (el.reviewConstraints) {
    el.reviewConstraints.textContent =
      m.constraints && m.constraints.length > 0 ? m.constraints.join("; ") : "—";
  }
  if (el.reviewInterests) {
    el.reviewInterests.textContent =
      m.interests && m.interests.length > 0 ? m.interests.join("; ") : "—";
  }
}

function stepAppDisplay(step) {
  if (step.app_origin) return step.app_origin;
  if (step.app && typeof step.app === "object") return step.app.origin || step.app.command || step.app.app_id;
  if (typeof step.app === "string") return step.app;
  return step.app_id || "";
}

function applyStepAppInput(step, rawValue) {
  const val = rawValue.trim();
  delete step.app;
  delete step.app_id;
  delete step.app_origin;
  if (!val) return;
  const missionApps = state.selectedMission?.apps ?? [];
  const matched = missionApps.find((a) => typeof a === "object" && (a.app_id === val || a.origin === val || a.command === val));
  if (matched && typeof matched === "object") {
    step.app = matched;
    step.app_id = matched.app_id;
    if (matched.origin) step.app_origin = matched.origin;
    return;
  }
  if (/^https?:\/\//i.test(val)) {
    step.app_origin = val;
    step.app = val;
  } else {
    step.app_id = val;
  }
}

function renderPlanSteps() {
  const m = state.selectedMission;
  const editable = isPlanEditable(m);
  if (el.planRevision) el.planRevision.textContent = `rev ${state.planRevision}`;
  if (el.planStepsList) el.planStepsList.textContent = "";

  if (!m) {
    if (el.planEmpty) {
      el.planEmpty.textContent = "Select or create a mission, then review or add steps before starting.";
      el.planEmpty.classList.remove("hidden");
    }
    if (el.btnAddStep) el.btnAddStep.disabled = true;
    if (el.btnSavePlan) el.btnSavePlan.disabled = true;
    if (el.btnStartMission) el.btnStartMission.disabled = true;
    return;
  }

  if (state.steps.length === 0) {
    if (el.planEmpty) {
      el.planEmpty.textContent = "No planned steps yet. Add steps manually or wait for the planner.";
      el.planEmpty.classList.remove("hidden");
    }
  } else {
    el.planEmpty?.classList.add("hidden");
  }

  state.steps.forEach((step, idx) => {
    const li = document.createElement("li");
    li.className = "step-row";

    const num = document.createElement("span");
    num.className = "step-no";
    num.textContent = `#${idx + 1}`;
    li.appendChild(num);

    const instrInput = document.createElement("input");
    instrInput.type = "text";
    instrInput.value = step.instruction || "";
    instrInput.placeholder = "Step instruction";
    instrInput.disabled = !editable;
    instrInput.setAttribute("aria-label", `Step ${idx + 1} instruction`);
    instrInput.addEventListener("input", () => {
      step.instruction = instrInput.value;
    });
    li.appendChild(instrInput);

    const assigneeSelect = createAssigneeSelect({
      doc: document,
      step,
      idx,
      editable,
      machines: state.machines,
      teamMembers: state.teamMembers,
      onChange: (val) => {
        step.assignee = val;
        if (
          editable &&
          state.selectedMission?.state === "planned" &&
          state.steps.every((s) => (s.instruction || "").trim() !== "" && (s.assignee || "").trim() !== "")
        ) {
          void handleSavePlan();
        }
      },
    });
    li.appendChild(assigneeSelect);

    const appInput = document.createElement("input");
    appInput.type = "text";
    appInput.value = stepAppDisplay(step);
    appInput.placeholder = "app id or origin";
    appInput.disabled = !editable;
    appInput.setAttribute("aria-label", `Step ${idx + 1} app`);
    appInput.addEventListener("input", () => {
      applyStepAppInput(step, appInput.value);
    });
    li.appendChild(appInput);

    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "btn btn-small";
    rmBtn.textContent = "Remove";
    rmBtn.disabled = !editable;
    rmBtn.addEventListener("click", () => {
      state.steps.splice(idx, 1);
      renderPlanSteps();
    });
    li.appendChild(rmBtn);

    el.planStepsList?.appendChild(li);
  });

  if (el.btnAddStep) el.btnAddStep.disabled = !editable;
  if (el.btnSavePlan) el.btnSavePlan.disabled = !editable || state.steps.length === 0;
  if (el.btnStartMission) el.btnStartMission.disabled = !editable || state.steps.length === 0;
}

async function loadSelectedPlan(missionId) {
  if (!missionId) {
    state.selectedMission = null;
    state.planRevision = 0;
    state.steps = [];
    renderMissionReview();
    renderPlanSteps();
    return;
  }
  try {
    const data = await apiJson(`${API_BASE}/${encodeURIComponent(missionId)}/plan`);
    state.selectedMission = data.mission;
    state.planRevision = data.plan?.revision ?? data.mission?.plan_revision ?? 0;
    state.steps = Array.isArray(data.plan?.steps)
      ? data.plan.steps.map((s) => ({ ...s }))
      : [];
    renderMissionReview();
    renderPlanSteps();
    setFeedback(el.planFeedback, "");
  } catch (err) {
    setFeedback(el.planFeedback, err instanceof Error ? err.message : String(err), "error");
  }
}

async function refreshMachines() {
  const [mRes, tRes] = await Promise.allSettled([
    apiJson(`${API_BASE}/machines`),
    apiJson(`${API_BASE}/team`),
  ]);
  if (mRes.status === "fulfilled" && Array.isArray(mRes.value?.machines)) {
    state.machines = mRes.value.machines;
  }
  if (tRes.status === "fulfilled" && Array.isArray(tRes.value?.members)) {
    state.teamMembers = tRes.value.members;
  }
}

async function refreshMissions(preferId = "") {
  try {
    const [data] = await Promise.all([apiJson(`${API_BASE}/missions`), refreshMachines()]);
    state.login = data.login ?? null;
    if (el.ownerLogin) {
      el.ownerLogin.textContent = state.login || "—";
    }
    state.missions = Array.isArray(data.missions) ? data.missions : [];
    const targetId =
      preferId ||
      (state.missions.some((m) => m.mission_id === state.selectedId) ? state.selectedId : "") ||
      state.missions[0]?.mission_id ||
      "";
    state.selectedId = targetId;
    renderMissionPicker();
    if (state.missions.length === 0) {
      el.createPanel?.classList.remove("hidden");
    }
    await loadSelectedPlan(targetId);
  } catch (err) {
    setFeedback(el.planFeedback, err instanceof Error ? err.message : String(err), "error");
  }
}

function resetCreateForm() {
  if (el.goalText) el.goalText.value = "";
  if (el.fieldObjective) el.fieldObjective.value = "";
  if (el.fieldAreaAsset) el.fieldAreaAsset.value = "";
  if (el.fieldScope) el.fieldScope.value = "";
  if (el.fieldWindowFrom) el.fieldWindowFrom.value = "";
  if (el.fieldWindowTo) el.fieldWindowTo.value = "";
  if (el.fieldWindowTz) el.fieldWindowTz.value = "";
  state.draftCriteria = [];
  state.draftApps = [];
  state.draftConstraints = [];
  state.draftInterests = [];
  renderDraftLists();
}

async function handleCreateMission(ev) {
  ev.preventDefault();
  addStringDraftItem(el.criteriaInput, state.draftCriteria);
  addAppDraftItem();
  addStringDraftItem(el.constraintInput, state.draftConstraints);
  addStringDraftItem(el.interestInput, state.draftInterests);

  const text = el.goalText?.value.trim() ?? "";
  if (!text) {
    setFeedback(el.createFeedback, "Enter a mission goal in plain words.", "error");
    return;
  }

  const fields = {};
  const objective = el.fieldObjective?.value.trim() ?? "";
  const areaAsset = el.fieldAreaAsset?.value.trim() ?? "";
  const scope = el.fieldScope?.value.trim() ?? "";
  const winFrom = el.fieldWindowFrom?.value.trim() ?? "";
  const winTo = el.fieldWindowTo?.value.trim() ?? "";
  const winTz = el.fieldWindowTz?.value.trim() ?? "";

  if (objective) fields.objective = objective;
  if (areaAsset) fields.area_asset = areaAsset;
  if (scope) fields.scope = scope;
  if (state.draftCriteria.length > 0) fields.success_criteria = [...state.draftCriteria];
  if (state.draftApps.length > 0) fields.apps = [...state.draftApps];
  if (winFrom || winTo || winTz) {
    fields.time_window = {
      ...(winFrom ? { from: winFrom } : {}),
      ...(winTo ? { to: winTo } : {}),
      ...(winTz ? { tz: winTz } : {}),
    };
  }
  if (state.draftConstraints.length > 0) fields.constraints = [...state.draftConstraints];
  if (state.draftInterests.length > 0) fields.interests = [...state.draftInterests];

  try {
    const payload = Object.keys(fields).length > 0 ? { text, fields } : { text };
    const created = await apiJson(`${API_BASE}/missions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    const missionId = created.mission.mission_id;
    resetCreateForm();
    el.createPanel?.classList.add("hidden");
    setFeedback(el.createFeedback, `Created ${missionId}`, "ok");
    await refreshMissions(missionId);
  } catch (err) {
    setFeedback(el.createFeedback, err instanceof Error ? err.message : String(err), "error");
  }
}

async function handleSavePlan() {
  if (!state.selectedId) return;
  const steps = state.steps.map((s, idx) => ({
    ...s,
    step_no: idx + 1,
    instruction: (s.instruction || "").trim(),
    assignee: (s.assignee || "").trim(),
  }));
  try {
    const res = await apiJson(`${API_BASE}/${encodeURIComponent(state.selectedId)}/plan`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        revision: state.planRevision,
        steps,
      }),
    });
    state.planRevision = res.revision;
    if (res.plan?.steps) {
      state.steps = res.plan.steps.map((s) => ({ ...s }));
    }
    await refreshMissions(state.selectedId);
    setFeedback(el.planFeedback, `Saved plan rev ${state.planRevision}`, "ok");
  } catch (err) {
    setFeedback(el.planFeedback, err instanceof Error ? err.message : String(err), "error");
  }
}

async function handleStartMission() {
  if (!state.selectedId) return;
  try {
    const res = await apiJson(`${API_BASE}/${encodeURIComponent(state.selectedId)}/start`, {
      method: "POST",
    });
    await refreshMissions(state.selectedId);
    const count = Array.isArray(res.task_ids) ? res.task_ids.length : 0;
    setFeedback(el.planFeedback, `Started (${res.state}, ${count} tasks)`, "ok");
  } catch (err) {
    setFeedback(el.planFeedback, err instanceof Error ? err.message : String(err), "error");
  }
}

function wireEvents() {
  el.refreshBtn?.addEventListener("click", () => {
    void refreshMissions(state.selectedId);
  });

  el.newMissionBtn?.addEventListener("click", () => {
    el.createPanel?.classList.remove("hidden");
    setFeedback(el.createFeedback, "");
    el.goalText?.focus?.();
  });

  el.btnCancelCreate?.addEventListener("click", () => {
    el.createPanel?.classList.add("hidden");
  });

  el.missionPicker?.addEventListener("change", () => {
    state.selectedId = el.missionPicker.value;
    void loadSelectedPlan(state.selectedId);
  });

  el.btnAddCriterion?.addEventListener("click", () => addStringDraftItem(el.criteriaInput, state.draftCriteria));
  el.btnAddApp?.addEventListener("click", () => addAppDraftItem());
  el.btnAddConstraint?.addEventListener("click", () =>
    addStringDraftItem(el.constraintInput, state.draftConstraints),
  );
  el.btnAddInterest?.addEventListener("click", () =>
    addStringDraftItem(el.interestInput, state.draftInterests),
  );

  el.createForm?.addEventListener("submit", (ev) => {
    void handleCreateMission(ev);
  });

  el.btnAddStep?.addEventListener("click", () => {
    const defaultApp = state.selectedMission?.apps?.[0];
    const step = {
      step_no: state.steps.length + 1,
      instruction: "",
      assignee: "capability:web",
    };
    if (defaultApp) {
      if (typeof defaultApp === "string") {
        step.app = defaultApp;
        step.app_origin = defaultApp;
      } else {
        step.app = defaultApp;
        step.app_id = defaultApp.app_id;
        if (defaultApp.origin) step.app_origin = defaultApp.origin;
      }
    }
    state.steps.push(step);
    renderPlanSteps();
  });

  el.btnSavePlan?.addEventListener("click", () => {
    void handleSavePlan();
  });

  el.btnStartMission?.addEventListener("click", () => {
    void handleStartMission();
  });
}

if (typeof document !== "undefined") {
  wireEvents();
  const initialId =
    typeof window !== "undefined" ? new URLSearchParams(window.location?.search || "").get("mission") || "" : "";
  void refreshMissions(initialId);
}
