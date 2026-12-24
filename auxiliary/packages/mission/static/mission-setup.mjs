// Trellis Mission Setup page (specs/015-ui-flow/spec.md scenario 2 & design decision 6).
// No "+ Add" buttons; every list ends in an
// empty trailing row and Enter adds the next one; the lists fold under More details with a count line; the wizard
// step nav shows only while setup is not complete; "Done" goes back to Operation.
// Plain ES module, no build step. Every DOM text write uses textContent.

import { createPageLoader, setButtonLoading } from "./loading.mjs";
import { node as makeEl, navigate as pageNavigate } from "./page-kit.mjs";

const API_BASE = "/mission/api";
export const MISSION_ID_STORAGE_KEY = "trellis_mission_id";

const STEP_ROUTES = {
  welcome: "./welcome.html",
  mission: "./mission-setup.html",
  team: "./team.html",
  operate: "./operate.html",
};

const SYSTEM_PLACEHOLDER = "https://... or a folder or application name";

export const SAMPLE_MISSION_FIXTURE = {
  objective: "Watch the nightly backup and report any missed run",
  sub_objectives: [
    "Verify nightly backup completion before 06:00 UTC",
    "Summarize failed jobs and alert the on-call operator",
  ],
  roles: [
    { name: "Operator", does: "Reviews backup alerts and confirms recovery" },
    { name: "Auditor", does: "Checks weekly backup compliance logs" },
  ],
  systems: [
    "https://backups.example.test",
    "/var/log/backups",
    "backup-cli",
  ],
  area_asset: "Nightly Backups",
  scope: "Production backup jobs only",
  time_window: { from: "00:00", to: "06:00", tz: "UTC" },
  success_criteria: ["Zero missed nightly backups"],
  constraints: ["Read-only inspection unless approved"],
  interests: ["Timeout", "Checksum mismatch"],
};

function renderAssistFallback(doc, slot) {
  if (!slot) return;
  slot.textContent = "";
  const head = makeEl(doc, "div", "assist-fallback-head", "Agent Chat");
  const body = makeEl(doc, "div", "assist-fallback-body");
  const msg = makeEl(
    doc,
    "div",
    "assist-fallback-msg",
    "Describe your goal, roles, or systems and I can help fill in the mission setup.",
  );
  const note = makeEl(
    doc,
    "div",
    "assist-fallback-note",
    "Assistant panel is offline in standalone preview mode.",
  );
  body.append(msg, note);
  slot.append(head, body);
}

function setFeedback(node, text, tone = "") {
  if (!node) return;
  node.textContent = text;
  node.className = tone ? `feedback-line ${tone}` : "feedback-line";
}

function renderChipList(doc, container, items, onRemove) {
  if (!container) return;
  container.textContent = "";
  items.forEach((item, idx) => {
    const li = makeEl(doc, "li", "chip-item");
    const span = makeEl(doc, "span", "", item);
    li.appendChild(span);

    const btn = makeEl(doc, "button", "btn btn-small", "×");
    btn.type = "button";
    btn.setAttribute("aria-label", `Remove ${item}`);
    btn.addEventListener("click", () => onRemove(idx));
    li.appendChild(btn);

    container.appendChild(li);
  });
}

/** "2 sub goals", "1 criterion": the More details count line words. */
function countWords(n, one, many) {
  return `${n} ${n === 1 ? one : many}`;
}

/** The More details summary line, e.g. "· 2 sub goals · 1 role · window 09:00–17:00 UTC". Empty parts are left out. */
export function moreDetailsCountText({ subGoals = 0, roles = 0, systems = 0, window = null, criteria = 0, constraints = 0, interests = 0 } = {}) {
  const parts = [];
  if (subGoals) parts.push(countWords(subGoals, "sub goal", "sub goals"));
  if (roles) parts.push(countWords(roles, "role", "roles"));
  if (systems) parts.push(countWords(systems, "system", "systems"));
  const span = [window?.from, window?.to].filter(Boolean).join("–");
  if (span) parts.push(`window ${span}${window?.tz ? ` ${window.tz}` : ""}`);
  if (criteria) parts.push(countWords(criteria, "criterion", "criteria"));
  if (constraints) parts.push(countWords(constraints, "constraint", "constraints"));
  if (interests) parts.push(countWords(interests, "interest", "interests"));
  return parts.length ? `· ${parts.join(" · ")}` : "";
}

function isEnterKey(ev) {
  return ev?.key === "Enter" && !ev.isComposing && !ev.shiftKey;
}

function addStringDraftItem(inputEl, targetList, renderFn) {
  const val = inputEl?.value?.trim() ?? "";
  if (!val) return;
  targetList.push(val);
  inputEl.value = "";
  renderFn();
}

function systemLabelFromApp(app) {
  if (typeof app === "string") return app;
  if (!app || typeof app !== "object") return "";
  return app.origin || app.command || app.app_id || "";
}

/**
 * Mount the Mission Setup page against a Document (real or FakeDocument) and fetch implementation.
 */
export function mountMissionSetup({
  doc = typeof document !== "undefined" ? document : null,
  fetchFn = typeof fetch !== "undefined" ? fetch : null,
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  location = typeof window !== "undefined" ? window.location : { search: "" },
  navigate = pageNavigate,
  mountAssist = null,
} = {}) {
  if (!doc) throw new Error("document is required");

  const params = new URLSearchParams(location?.search || "");
  const isNewMode = params.get("new") === "1";
  // ?mission=<id> reopens THAT mission's setup (the Setting-up button on the stage bar).
  const requestedId = isNewMode ? "" : (params.get("mission") || "").trim();

  const el = {
    fieldName: doc.getElementById("field-name"),
    fieldObjective: doc.getElementById("field-objective"),
    // v1.3.2 ui16: the 'Plan as steps / Plan as task cards' switch (the page may leave it out: the mission then keeps its style)
    planStyleSteps: doc.getElementById("plan-style-steps"),
    planStyleCards: doc.getElementById("plan-style-cards"),
    subObjectivesList: doc.getElementById("sub-objectives-list"),
    rolesList: doc.getElementById("roles-list"),
    systemsList: doc.getElementById("systems-list"),
    // The machines the mission is pinned to (the page may leave this list out: the mission then keeps the machines it has)
    machinesList: doc.getElementById("machines-list"),
    moreCount: doc.getElementById("more-details-count"),
    moreDetails: doc.getElementById("more-details"),
    flowSlot: doc.getElementById("flow-slot"),
    formTitle: doc.getElementById("form-title"),
    fieldAreaAsset: doc.getElementById("field-area-asset"),
    fieldScope: doc.getElementById("field-scope"),
    fieldWindowFrom: doc.getElementById("field-window-from"),
    fieldWindowTo: doc.getElementById("field-window-to"),
    fieldWindowTz: doc.getElementById("field-window-tz"),
    criteriaInput: doc.getElementById("criteria-input"),
    criteriaList: doc.getElementById("criteria-list"),
    constraintInput: doc.getElementById("constraint-input"),
    constraintsList: doc.getElementById("constraints-list"),
    interestInput: doc.getElementById("interest-input"),
    interestsList: doc.getElementById("interests-list"),
    setupFeedback: doc.getElementById("setup-feedback"),
    btnNext: doc.getElementById("btn-next"),
    btnBackOperate: doc.getElementById("btn-back-operate"),
    btnDelete: doc.getElementById("btn-delete-mission"),
    deleteRow: doc.getElementById("delete-confirm-row"),
    deleteText: doc.getElementById("delete-confirm-text"),
    btnDeleteConfirm: doc.getElementById("btn-delete-confirm"),
    btnDeleteCancel: doc.getElementById("btn-delete-cancel"),
    assistSlot: doc.getElementById("assist-slot"),
    sampleDataTag: doc.getElementById("sample-data-tag"),
  };

  const state = {
    existingDraftId: "",
    /** The draft or planned mission this page is editing; Save changes sends a PATCH for it. */
    editId: "",
    /** Nothing to save: the mission has already started (or was not found). */
    locked: false,
    setupComplete: false,
    draftCriteria: [],
    draftConstraints: [],
    draftInterests: [],
    /** The machines the open mission is pinned to; kept and sent back when the page has no machines list to edit them in. */
    machines: [],
  };
  const pageLoader = createPageLoader(doc);

  /** An existing mission (open by ?mission=<id>) can be deleted for good, after a plain confirm. */
  function setDeleteConfirm(open) {
    if (el.deleteRow) el.deleteRow.hidden = !open;
    if (el.btnDelete) el.btnDelete.hidden = open || !state.editId;
  }

  async function deleteThisMission() {
    const id = state.editId;
    if (!id || !fetchFn) return false;
    if (el.btnDeleteConfirm) el.btnDeleteConfirm.disabled = true;
    try {
      await apiJson(`${API_BASE}/missions/${encodeURIComponent(id)}`, { method: "DELETE", headers: { Accept: "application/json" } });
      if (storage?.getItem?.(MISSION_ID_STORAGE_KEY) === id) storage?.removeItem?.(MISSION_ID_STORAGE_KEY);
      navigate("./operate.html");
      return true;
    } catch (err) {
      setDeleteConfirm(false);
      setFeedback(el.setupFeedback, err instanceof Error ? err.message : String(err), "error");
      return false;
    } finally {
      if (el.btnDeleteConfirm) el.btnDeleteConfirm.disabled = false;
    }
  }

  function syncActionButtons() {
    // The wizard step nav only while setup is not complete
    if (el.flowSlot) el.flowSlot.hidden = state.setupComplete;
    if (el.formTitle) el.formTitle.textContent = isNewMode ? "New mission" : "Mission setup";
    if (el.btnDelete) el.btnDelete.hidden = !state.editId || Boolean(el.deleteRow && !el.deleteRow.hidden);
    if (state.editId || state.locked) {
      if (el.btnNext) {
        el.btnNext.hidden = state.locked;
        el.btnNext.textContent = "Save changes";
      }
      if (el.btnBackOperate) {
        el.btnBackOperate.hidden = false;
        el.btnBackOperate.textContent = "Done";
        el.btnBackOperate.className = "btn next-btn";
        const id = state.editId || requestedId;
        el.btnBackOperate.setAttribute?.("href", id ? `./operate.html?mission=${encodeURIComponent(id)}` : "./operate.html");
      }
      return;
    }
    if (isNewMode) {
      if (el.btnNext) {
        el.btnNext.hidden = false;
        el.btnNext.textContent = "Create mission";
      }
      if (el.btnBackOperate) {
        el.btnBackOperate.hidden = !state.setupComplete;
        el.btnBackOperate.className = "btn next-btn";
      }
      return;
    }
    if (state.setupComplete) {
      if (el.btnNext) {
        el.btnNext.hidden = true;
      }
      if (el.btnBackOperate) {
        el.btnBackOperate.hidden = false;
        el.btnBackOperate.textContent = "Done";
        el.btnBackOperate.className = "btn btn-primary next-btn";
      }
      return;
    }
    if (el.btnNext) {
      el.btnNext.hidden = false;
      el.btnNext.textContent = "Next →";
    }
    if (el.btnBackOperate) {
      el.btnBackOperate.hidden = true;
    }
  }

  function createRemoveButton(onRemove, label) {
    const btn = makeEl(doc, "button", "btn del-btn", "✕");
    btn.type = "button";
    btn.title = "Remove";
    btn.setAttribute("aria-label", label);
    btn.addEventListener("click", onRemove);
    return btn;
  }

  /** A row "has text" when any of its inputs is not blank. */
  function rowHasText(row) {
    return Array.from(row?.querySelectorAll?.("input") ?? []).some((input) => String(input.value ?? "").trim() !== "");
  }

  function lastChild(list) {
    const kids = list?.children ?? [];
    return kids.length ? kids[kids.length - 1] : null;
  }

  /** Every list ends in one empty row (the place to type the next entry). */
  function ensureTrailingRow(list, addRow) {
    if (!list) return;
    const last = lastChild(list);
    if (!last || rowHasText(last)) addRow();
  }

  /**
   * Enter in a list row never submits; in the trailing row with text it adds the next empty row and moves
   * there. Replaces the old "+ Add" buttons.
   */
  function wireRow(row, list, addRow) {
    for (const input of Array.from(row.querySelectorAll?.("input") ?? [])) {
      input.addEventListener("keydown", (ev) => {
        if (!isEnterKey(ev)) return;
        ev.preventDefault?.();
        if (!rowHasText(row) || lastChild(list) !== row) return;
        const next = addRow();
        next?.querySelector?.("input")?.focus?.();
        updateMoreCount();
      });
    }
  }

  function removeRow(row, list, addRow) {
    row.remove();
    ensureTrailingRow(list, addRow);
    updateMoreCount();
  }

  function addSubObjectiveRow(value = "") {
    if (!el.subObjectivesList) return null;
    const list = el.subObjectivesList;
    const row = makeEl(doc, "div", "dyn-row");
    const input = makeEl(doc, "input", "row-grow sub-objective-input");
    input.type = "text";
    input.placeholder = "Sub goal (press Enter for the next)";
    input.setAttribute("aria-label", "Sub goal");
    input.value = value ?? "";
    const rm = createRemoveButton(() => removeRow(row, list, addSubObjectiveRow), "Remove sub goal");
    row.append(input, rm);
    wireRow(row, list, addSubObjectiveRow);
    list.appendChild(row);
    return row;
  }

  function addRoleRow(role = {}) {
    if (!el.rolesList) return null;
    const list = el.rolesList;
    const row = makeEl(doc, "div", "dyn-row");
    const nameInput = makeEl(doc, "input", "row-role-name role-name-input");
    nameInput.type = "text";
    nameInput.placeholder = "Role (e.g. Admin)";
    nameInput.setAttribute("aria-label", "Role name");
    nameInput.value = role?.name ?? "";

    const doesInput = makeEl(doc, "input", "row-grow role-does-input");
    doesInput.type = "text";
    doesInput.placeholder = "What this role does (press Enter for the next)";
    doesInput.setAttribute("aria-label", "What this role does");
    doesInput.value = role?.does ?? "";

    const rm = createRemoveButton(() => removeRow(row, list, () => addRoleRow()), "Remove role");
    row.append(nameInput, doesInput, rm);
    wireRow(row, list, () => addRoleRow());
    list.appendChild(row);
    return row;
  }

  function addSystemRow(value = "") {
    if (!el.systemsList) return null;
    const list = el.systemsList;
    const row = makeEl(doc, "div", "dyn-row");
    const input = makeEl(doc, "input", "row-grow system-input");
    input.type = "text";
    input.placeholder = SYSTEM_PLACEHOLDER;
    input.setAttribute("aria-label", "System");
    input.value = value ?? "";
    const rm = createRemoveButton(() => removeRow(row, list, addSystemRow), "Remove system");
    row.append(input, rm);
    wireRow(row, list, addSystemRow);
    list.appendChild(row);
    return row;
  }

  function addMachineRow(value = "") {
    if (!el.machinesList) return null;
    const list = el.machinesList;
    const row = makeEl(doc, "div", "dyn-row");
    const input = makeEl(doc, "input", "row-grow machine-input");
    input.type = "text";
    input.placeholder = "Machine name (every step goes there)";
    input.value = value ?? "";
    const rm = createRemoveButton(() => removeRow(row, list, addMachineRow), "Remove machine");
    row.append(input, rm);
    wireRow(row, list, addMachineRow);
    list.appendChild(row);
    return row;
  }

  /** The counts shown next to "More details", so a closed fold still says what is inside. */
  function updateMoreCount() {
    if (!el.moreCount) return;
    el.moreCount.textContent = moreDetailsCountText({
      subGoals: readSubObjectives().length,
      roles: readRoles().length,
      systems: readSystems().length,
      window: {
        from: (el.fieldWindowFrom?.value ?? "").trim(),
        to: (el.fieldWindowTo?.value ?? "").trim(),
        tz: (el.fieldWindowTz?.value ?? "").trim(),
      },
      criteria: state.draftCriteria.length,
      constraints: state.draftConstraints.length,
      interests: state.draftInterests.length,
    });
  }

  function renderMoreDetailLists() {
    renderChipList(doc, el.criteriaList, state.draftCriteria, (idx) => {
      state.draftCriteria.splice(idx, 1);
      renderMoreDetailLists();
    });
    renderChipList(doc, el.constraintsList, state.draftConstraints, (idx) => {
      state.draftConstraints.splice(idx, 1);
      renderMoreDetailLists();
    });
    renderChipList(doc, el.interestsList, state.draftInterests, (idx) => {
      state.draftInterests.splice(idx, 1);
      renderMoreDetailLists();
    });
    updateMoreCount();
  }

  function readSubObjectives() {
    if (!el.subObjectivesList) return [];
    return Array.from(el.subObjectivesList.querySelectorAll(".sub-objective-input"))
      .map((input) => (input.value ?? "").trim())
      .filter(Boolean);
  }

  function readRoles() {
    if (!el.rolesList) return [];
    return Array.from(el.rolesList.querySelectorAll(".dyn-row"))
      .map((row) => ({
        name: (row.querySelector(".role-name-input")?.value ?? "").trim(),
        does: (row.querySelector(".role-does-input")?.value ?? "").trim(),
      }))
      .filter((r) => r.name.length > 0);
  }

  function readSystems() {
    if (!el.systemsList) return [];
    return Array.from(el.systemsList.querySelectorAll(".system-input"))
      .map((input) => (input.value ?? "").trim())
      .filter(Boolean);
  }

  /** The machines the owner picked, as written in the list, else the ones the open mission already has. */
  function readMachines() {
    if (!el.machinesList) return [...state.machines];
    return Array.from(el.machinesList.querySelectorAll(".machine-input"))
      .map((input) => (input.value ?? "").trim())
      .filter(Boolean);
  }

  function setMachines(items) {
    state.machines = Array.isArray(items) ? items.filter((x) => typeof x === "string" && x.trim() !== "") : [];
    if (!el.machinesList) return;
    el.machinesList.textContent = "";
    for (const item of state.machines) addMachineRow(String(item ?? ""));
    ensureTrailingRow(el.machinesList, addMachineRow);
  }

  function hasPlanStyleSwitch() {
    return Boolean(el.planStyleSteps && el.planStyleCards);
  }

  /** 'cards' only when Plan as task cards is picked; anything else is 'steps', today's way. */
  function readPlanStyle() {
    return el.planStyleCards?.checked ? "cards" : "steps";
  }

  function setPlanStyle(style) {
    if (!hasPlanStyleSwitch()) return;
    const cards = style === "cards";
    el.planStyleCards.checked = cards;
    el.planStyleSteps.checked = !cards;
  }

  function getForm() {
    const name = (el.fieldName?.value ?? "").trim();
    return {
      ...(name ? { name } : {}),
      objective: (el.fieldObjective?.value ?? "").trim(),
      sub_objectives: readSubObjectives(),
      roles: readRoles(),
      systems: readSystems(),
    };
  }

  function setSubObjectives(items) {
    if (!el.subObjectivesList) return;
    el.subObjectivesList.textContent = "";
    for (const item of Array.isArray(items) ? items : []) addSubObjectiveRow(String(item ?? ""));
    ensureTrailingRow(el.subObjectivesList, addSubObjectiveRow);
  }

  function setRoles(items) {
    if (!el.rolesList) return;
    el.rolesList.textContent = "";
    for (const item of Array.isArray(items) ? items : []) addRoleRow(item && typeof item === "object" ? item : {});
    ensureTrailingRow(el.rolesList, () => addRoleRow());
  }

  function setSystems(items) {
    if (!el.systemsList) return;
    el.systemsList.textContent = "";
    for (const item of Array.isArray(items) ? items : []) addSystemRow(String(item ?? ""));
    ensureTrailingRow(el.systemsList, addSystemRow);
  }

  function applyPatch(patch) {
    if (!patch || typeof patch !== "object") return;
    if ("name" in patch && el.fieldName) {
      el.fieldName.value = String(patch.name ?? "");
    }
    if ("objective" in patch && el.fieldObjective) {
      el.fieldObjective.value = String(patch.objective ?? "");
      el.fieldObjective.classList.remove("bad");
    }
    if ("sub_objectives" in patch && Array.isArray(patch.sub_objectives)) {
      setSubObjectives(patch.sub_objectives);
    }
    if ("roles" in patch && Array.isArray(patch.roles)) {
      setRoles(patch.roles);
    }
    if ("systems" in patch && Array.isArray(patch.systems)) {
      setSystems(patch.systems);
    }
    if ("machines" in patch && Array.isArray(patch.machines)) {
      setMachines(patch.machines);
    }
    updateMoreCount();
  }

  function buildCreatePayload() {
    addStringDraftItem(el.criteriaInput, state.draftCriteria, renderMoreDetailLists);
    addStringDraftItem(el.constraintInput, state.draftConstraints, renderMoreDetailLists);
    addStringDraftItem(el.interestInput, state.draftInterests, renderMoreDetailLists);

    const objective = (el.fieldObjective?.value ?? "").trim();
    const fields = {
      objective,
      sub_objectives: readSubObjectives(),
      roles: readRoles(),
      systems: readSystems(),
    };
    const machines = readMachines();
    if (machines.length > 0) fields.machines = machines;
    if (hasPlanStyleSwitch()) fields.plan_style = readPlanStyle();

    const areaAsset = (el.fieldAreaAsset?.value ?? "").trim();
    const scope = (el.fieldScope?.value ?? "").trim();
    const winFrom = (el.fieldWindowFrom?.value ?? "").trim();
    const winTo = (el.fieldWindowTo?.value ?? "").trim();
    const winTz = (el.fieldWindowTz?.value ?? "").trim();

    if (areaAsset) fields.area_asset = areaAsset;
    if (scope) fields.scope = scope;
    if (winFrom || winTo || winTz) {
      fields.time_window = {
        ...(winFrom ? { from: winFrom } : {}),
        ...(winTo ? { to: winTo } : {}),
        ...(winTz ? { tz: winTz } : {}),
      };
    }
    if (state.draftCriteria.length > 0) fields.success_criteria = [...state.draftCriteria];
    if (state.draftConstraints.length > 0) fields.constraints = [...state.draftConstraints];
    if (state.draftInterests.length > 0) fields.interests = [...state.draftInterests];

    const name = (el.fieldName?.value ?? "").trim();
    const payload = { text: objective, fields };
    if (name) payload.name = name;
    return payload;
  }

  /** Everything the page shows, as a PATCH body. Empty lists and empty text are sent so a removed item is removed. */
  function buildUpdatePayload() {
    addStringDraftItem(el.criteriaInput, state.draftCriteria, renderMoreDetailLists);
    addStringDraftItem(el.constraintInput, state.draftConstraints, renderMoreDetailLists);
    addStringDraftItem(el.interestInput, state.draftInterests, renderMoreDetailLists);
    const objective = (el.fieldObjective?.value ?? "").trim();
    const winFrom = (el.fieldWindowFrom?.value ?? "").trim();
    const winTo = (el.fieldWindowTo?.value ?? "").trim();
    const winTz = (el.fieldWindowTz?.value ?? "").trim();
    return {
      name: (el.fieldName?.value ?? "").trim(),
      text: objective,
      fields: {
        objective,
        sub_objectives: readSubObjectives(),
        roles: readRoles(),
        systems: readSystems(),
        // Sent whenever the page can edit the pin or the mission has one (an emptied list unpins); otherwise left out
        ...(el.machinesList || state.machines.length > 0 ? { machines: readMachines() } : {}),
        ...(hasPlanStyleSwitch() ? { plan_style: readPlanStyle() } : {}),
        scope: (el.fieldScope?.value ?? "").trim(),
        time_window:
          winFrom || winTo || winTz
            ? { ...(winFrom ? { from: winFrom } : {}), ...(winTo ? { to: winTo } : {}), ...(winTz ? { tz: winTz } : {}) }
            : null,
        success_criteria: [...state.draftCriteria],
        constraints: [...state.draftConstraints],
        interests: [...state.draftInterests],
      },
    };
  }

  function prefillFromMission(mission) {
    if (!mission) return;
    if (el.fieldName) el.fieldName.value = mission.name || "";
    if (el.fieldObjective) el.fieldObjective.value = mission.objective || mission.text || "";
    setSubObjectives(mission.sub_objectives);
    setRoles(mission.roles);
    const systems = Array.isArray(mission.systems)
      ? mission.systems
      : Array.isArray(mission.apps)
        ? mission.apps.map(systemLabelFromApp).filter(Boolean)
        : [];
    setSystems(systems);
    setMachines(mission.machines);
    // A mission with no stored style (or the sample one) shows Plan as steps.
    setPlanStyle(mission.plan_style ?? mission.fields?.plan_style);

    if (el.fieldAreaAsset) el.fieldAreaAsset.value = mission.area_asset || "";
    if (el.fieldScope) el.fieldScope.value = mission.scope || "";
    if (el.fieldWindowFrom) el.fieldWindowFrom.value = mission.time_window?.from || "";
    if (el.fieldWindowTo) el.fieldWindowTo.value = mission.time_window?.to || "";
    if (el.fieldWindowTz) el.fieldWindowTz.value = mission.time_window?.tz || "";
    state.draftCriteria = Array.isArray(mission.success_criteria) ? [...mission.success_criteria] : [];
    state.draftConstraints = Array.isArray(mission.constraints) ? [...mission.constraints] : [];
    state.draftInterests = Array.isArray(mission.interests) ? [...mission.interests] : [];
    renderMoreDetailLists();
  }

  async function apiJson(url, init = {}) {
    if (!fetchFn) throw new Error("fetch unavailable");
    const res = await fetchFn(url, init);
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

  async function resolveNextRoute() {
    try {
      const flow = await apiJson(`${API_BASE}/flow`);
      if (flow?.step && flow.step !== "mission" && STEP_ROUTES[flow.step]) {
        return STEP_ROUTES[flow.step];
      }
    } catch {
      // Fallback to team.html if flow query fails
    }
    return STEP_ROUTES.team;
  }

  async function handleNext() {
    el.fieldObjective?.classList.remove("bad");
    setFeedback(el.setupFeedback, "");

    const objective = (el.fieldObjective?.value ?? "").trim();
    if (!objective) {
      el.fieldObjective?.classList.add("bad");
      setFeedback(el.setupFeedback, "Main mission objective is required.", "error");
      return;
    }

    if (state.locked) return;
    const saveId = state.editId || (!isNewMode ? state.existingDraftId : "");
    if (saveId) {
      // An existing mission is saved, not recreated; the edits are no longer thrown away.
      try {
        setButtonLoading(el.btnNext, true);
        pageLoader.start();
        await apiJson(`${API_BASE}/missions/${encodeURIComponent(saveId)}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(buildUpdatePayload()),
        });
        storage?.setItem?.(MISSION_ID_STORAGE_KEY, saveId);
        navigate(state.editId ? `./operate.html?mission=${encodeURIComponent(saveId)}` : await resolveNextRoute());
      } catch (err) {
        setFeedback(el.setupFeedback, err instanceof Error ? err.message : String(err), "error");
      } finally {
        pageLoader.stop();
        setButtonLoading(el.btnNext, false);
      }
      return;
    }

    const payload = buildCreatePayload();
    try {
      setButtonLoading(el.btnNext, true);
      pageLoader.start();
      const created = await apiJson(`${API_BASE}/missions`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const missionId = created?.mission?.mission_id || "";
      if (missionId) {
        state.existingDraftId = missionId;
        storage?.setItem?.(MISSION_ID_STORAGE_KEY, missionId);
      }
      setSampleTagVisible(false);
      if (isNewMode) {
        const nextUrl = missionId ? `./operate.html?mission=${encodeURIComponent(missionId)}` : "./operate.html";
        navigate(nextUrl);
      } else {
        const nextUrl = await resolveNextRoute();
        navigate(nextUrl);
      }
    } catch (err) {
      setFeedback(el.setupFeedback, err instanceof Error ? err.message : String(err), "error");
    } finally {
      pageLoader.stop();
      setButtonLoading(el.btnNext, false);
    }
  }

  function setSampleTagVisible(visible) {
    if (!el.sampleDataTag) return;
    el.sampleDataTag.hidden = !visible;
    if (visible) {
      el.sampleDataTag.removeAttribute?.("hidden");
    } else {
      el.sampleDataTag.setAttribute?.("hidden", "");
    }
  }

  /** Open one mission's setup. Only a draft or planned mission can be changed; a finished or stopped one can be set up again. */
  async function loadForEdit(id, flowPromise) {
    const flow = await flowPromise;
    state.setupComplete = Boolean(flow?.setup_complete);
    setSampleTagVisible(false);
    let mission = null;
    try {
      mission = (await apiJson(`${API_BASE}/missions/${encodeURIComponent(id)}`))?.mission ?? null;
    } catch (err) {
      state.locked = true;
      syncActionButtons();
      setFeedback(el.setupFeedback, "I could not open this mission's setup.", "error");
      return;
    }
    const ended = Boolean(mission) && (mission.state === "done" || mission.state === "failed");
    if (!mission || (mission.state !== "draft" && mission.state !== "planned" && !ended)) {
      state.locked = true;
      syncActionButtons();
      setFeedback(el.setupFeedback, "This mission has already started, so its setup cannot be changed.", "error");
      return;
    }
    state.editId = mission.mission_id;
    state.existingDraftId = mission.mission_id;
    storage?.setItem?.(MISSION_ID_STORAGE_KEY, mission.mission_id);
    prefillFromMission(mission);
    syncActionButtons();
    if (ended) setFeedback(el.setupFeedback, "This mission has finished. Saving sets it up again for a new run: it keeps its objective, its apps and the earlier reports, and the plan is made again.", "");
    else if (mission.plan_error) setFeedback(el.setupFeedback, mission.plan_error, "error");
    else if (mission.state === "planned") setFeedback(el.setupFeedback, "Saving changes sends this mission back to planning.", "");
  }

  async function selectedMissionId() {
    try {
      const sel = (await apiJson(`${API_BASE}/selected`))?.mission;
      return typeof sel === "string" ? sel : sel?.mission_id || "";
    } catch {
      return "";
    }
  }

  async function loadExistingDraft() {
    syncActionButtons();
    if (!fetchFn) {
      if (!isNewMode) {
        prefillFromMission(SAMPLE_MISSION_FIXTURE);
        setSampleTagVisible(true);
      } else {
        setSampleTagVisible(false);
      }
      return;
    }
    const flowPromise = apiJson(`${API_BASE}/flow`).catch(() => null);
    if (requestedId) {
      await loadForEdit(requestedId, flowPromise);
      return;
    }
    if (isNewMode) {
      const flow = await flowPromise;
      state.setupComplete = Boolean(flow?.setup_complete);
      syncActionButtons();
      setSampleTagVisible(false);
      return;
    }
    try {
      const [data, flow] = await Promise.all([apiJson(`${API_BASE}/missions`), flowPromise]);
      state.setupComplete = Boolean(flow?.setup_complete);
      syncActionButtons();
      const missions = Array.isArray(data?.missions) ? data.missions : [];
      if (state.setupComplete) {
        // Menu > Missions: setup is done, so open the mission picked on the Operation page, not whichever draft was used last.
        const selId = await selectedMissionId();
        const picked = selId && missions.find((m) => m.mission_id === selId && (m.state === "draft" || m.state === "planned"));
        if (picked) {
          await loadForEdit(picked.mission_id, flowPromise);
          return;
        }
      }
      const savedId = storage?.getItem?.(MISSION_ID_STORAGE_KEY) || "";
      const draft =
        (savedId && missions.find((m) => m.mission_id === savedId && m.state === "draft")) ||
        missions.find((m) => m.state === "draft");
      setSampleTagVisible(false);
      if (draft) {
        state.existingDraftId = draft.mission_id;
        storage?.setItem?.(MISSION_ID_STORAGE_KEY, draft.mission_id);
        prefillFromMission(draft);
      }
    } catch {
      const flow = await flowPromise;
      state.setupComplete = Boolean(flow?.setup_complete);
      syncActionButtons();
      state.existingDraftId = "";
      prefillFromMission(SAMPLE_MISSION_FIXTURE);
      setSampleTagVisible(true);
    }
  }

  // Initial default rows
  addSubObjectiveRow();
  addRoleRow();
  addSystemRow();

  // Wire UI events
  // Enter adds a criterion, constraint or interest (no Add buttons); it never submits the page.
  // (by key: prefill replaces the state arrays, so a captured array would go stale)
  for (const [input, key] of [
    [el.criteriaInput, "draftCriteria"],
    [el.constraintInput, "draftConstraints"],
    [el.interestInput, "draftInterests"],
  ]) {
    input?.addEventListener("keydown", (ev) => {
      if (!isEnterKey(ev)) return;
      ev.preventDefault?.();
      addStringDraftItem(input, state[key], renderMoreDetailLists);
    });
  }
  // typing in a row or the window fields keeps the count line true
  el.moreDetails?.addEventListener("input", () => updateMoreCount());
  el.btnNext?.addEventListener("click", () => {
    void handleNext();
  });
  el.btnDelete?.addEventListener("click", () => setDeleteConfirm(true));
  el.btnDeleteCancel?.addEventListener("click", () => setDeleteConfirm(false));
  el.btnDeleteConfirm?.addEventListener("click", () => {
    void deleteThisMission();
  });

  if (el.assistSlot) {
    if (typeof mountAssist === "function") {
      mountAssist(el.assistSlot, { screen: "mission", getForm, applyPatch });
    } else {
      renderAssistFallback(doc, el.assistSlot);
    }
  }

  const ready = loadExistingDraft();

  return {
    getForm,
    applyPatch,
    buildCreatePayload,
    buildUpdatePayload,
    handleNext,
    deleteThisMission,
    ready,
    addSubObjectiveRow,
    addRoleRow,
    addSystemRow,
  };
}

if (typeof document !== "undefined") {
  import("./flow-nav.mjs")
    .then((m) => m.mountFlowNav(document.getElementById("flow-slot"), { current: "mission" }))
    .catch(() => {});
}

if (typeof document !== "undefined") {
  const api = mountMissionSetup();
  const assistSlot = document.getElementById("assist-slot");
  if (assistSlot) {
    import("./assist-panel.mjs")
      .then((mod) => {
        if (typeof mod?.mountAssist === "function") {
          mod.mountAssist(assistSlot, {
            screen: "mission",
            getForm: api.getForm,
            applyPatch: api.applyPatch,
          });
        }
      })
      .catch(() => {
        // assist-panel.mjs is loaded separately
      });
  }
}
