// Rules tab for /mission/ page (spec 013 T184, E10-S02, E10-S04, mockup S06-guardrails-editor).
// Implements:
// - specs/013-fleet-safety-tail/spec.md scenarios 1 & 2, design decision 2
// - specs/013-fleet-safety-tail/tasks.md "HTTP shapes" & "Rule rows"
// - aux/packages/canvas/static/theme/ember.css (ember tokens and .card)
//
// Plain ES module, no build. All DOM text goes through textContent; never writes HTML strings.

import { parseStreamEvent } from "./chat.mjs";
import { registerTab as sharedRegisterTab } from "./tabs.mjs";
import { pageEventSource } from "./shared-es.mjs";

export const RULES_TAB_ID = "rules";

const API_BASE = "/mission/api";
const PUBLISH_URL = "/canvas/policy/publish";

export const RULE_KINDS = [
  { id: "path", label: "Files" },
  { id: "binary", label: "Programs" },
  { id: "endpoint", label: "Network" },
  { id: "package", label: "Packages" },
  { id: "operation", label: "Operations" },
  { id: "scope", label: "Scope" },
];

const FS_ACTIONS = ["fs.read", "fs.write", "fs.delete"];

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.querySelector !== "function") return;
  if (doc.querySelector('link[data-rules-css="1"]')) return;
  let href = "./rules.css";
  try {
    href = new URL("./rules.css", import.meta.url).href;
  } catch {
    href = "./rules.css";
  }
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/") && !href.startsWith("./")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-rules-css", "1");
  doc.head.append(link);
}

function joinWords(items, conj) {
  if (items.length === 0) return "";
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} ${conj} ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, ${conj} ${items[items.length - 1]}`;
}

function describeSubject(who, effect) {
  if (who && who.any_agent) {
    return effect === "permit" ? "Agents may" : "No agent may";
  }
  if (who && typeof who.agent === "string" && who.agent) {
    return effect === "permit" ? `Agent ${who.agent} may` : `Agent ${who.agent} may not`;
  }
  const plugin = who?.plugin ?? "";
  return effect === "permit" ? `Plugin ${plugin} may` : `Plugin ${plugin} may not`;
}

function describePathAction(action) {
  if (action === "fs.read") return "read";
  if (action === "fs.write") return "write";
  return "delete";
}

/** One plain sentence for a rule row (spec 013 E10-S02). */
export function describeRule(row) {
  if (!row || typeof row !== "object") return "";
  const subj = describeSubject(row.who, row.effect);
  const risk = row.risk_max !== undefined ? ` at risk <= ${row.risk_max}` : "";

  switch (row.kind) {
    case "path": {
      const verbs = joinWords((row.path?.actions ?? []).map(describePathAction), "or") || "access";
      const prefix = row.path?.prefix ?? "";
      return `${subj} ${verbs} files under ${prefix}${risk}`;
    }
    case "binary": {
      const cmd = (row.binary?.argv_prefix ?? []).join(" ");
      return `${subj} run ${cmd}${risk}`;
    }
    case "endpoint": {
      const host = row.endpoint?.host ?? "";
      const port = row.endpoint?.port !== undefined ? `:${row.endpoint.port}` : "";
      return `${subj} reach ${host}${port}${risk}`;
    }
    case "package": {
      const name = row.package?.name ?? "";
      const verb = row.package?.manager_verb ?? "";
      return `${subj} install ${name} via ${verb}${risk}`;
    }
    case "operation": {
      const acts = joinWords(row.operation?.actions ?? [], "or") || "operate";
      const cls = row.operation?.class ? ` (class ${row.operation.class})` : "";
      return `${subj} perform ${acts}${cls}${risk}`;
    }
    case "scope":
      return `${subj} act${risk}`;
    default:
      return `${subj} ${String(row.kind ?? "act")}${risk}`;
  }
}

/** Sort policy versions newest first. */
export function sortVersionsNewestFirst(versions) {
  const list = Array.isArray(versions) ? [...versions] : [];
  return list.sort((a, b) => {
    const na = Number(a?.version);
    const nb = Number(b?.version);
    if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return nb - na;
    const ta = Date.parse(a?.at ?? "") || 0;
    const tb = Date.parse(b?.at ?? "") || 0;
    return tb - ta;
  });
}

/** Build the Rules tab view model from GET /mission/api/rules. */
export function buildRulesModel(payload) {
  const current = payload?.current ?? { version: "", hash: "", by: "", at: "" };
  const draft = payload?.draft ?? null;
  const rows = Array.isArray(draft?.rows) ? draft.rows : [];
  const versions = sortVersionsNewestFirst(payload?.versions);
  const nodes = Array.isArray(payload?.nodes) ? payload.nodes : [];
  const behindNodes = nodes.filter((n) => !n.on_latest);
  let behindSummary;
  if (nodes.length === 0) {
    behindSummary = "No machines connected.";
  } else if (behindNodes.length === 0) {
    behindSummary = `All ${nodes.length} machine${nodes.length === 1 ? "" : "s"} on the latest rules.`;
  } else {
    const noun = behindNodes.length === 1 ? "machine" : "machines";
    behindSummary = `${behindNodes.length} ${noun} not on the latest rules: ${behindNodes.map((n) => n.node).join(", ")}`;
  }

  return {
    current,
    draft,
    versions,
    nodes,
    behindNodes,
    behindSummary,
    rules: rows.map((row) => ({
      id: row.id,
      row,
      sentence: describeRule(row),
    })),
  };
}

/** Build a RuleRow from structured form fields. */
export function buildRuleRowFromForm(form) {
  const id = String(form?.id ?? "").trim() || `rule-${Date.now()}`;
  const effect = form?.effect === "permit" ? "permit" : "forbid";
  let who;
  if (form?.whoType === "agent") {
    who = { agent: String(form.whoValue ?? "").trim() };
  } else if (form?.whoType === "plugin") {
    who = { plugin: String(form.whoValue ?? "").trim() };
  } else {
    who = { any_agent: true };
  }

  const row = { id, effect, who, kind: form?.kind ?? "scope" };

  if (form?.riskMax !== undefined && form?.riskMax !== null && String(form.riskMax).trim() !== "") {
    const n = Number(form.riskMax);
    if (Number.isInteger(n)) row.risk_max = n;
  }
  if (typeof form?.note === "string" && form.note.trim() !== "") {
    row.note = form.note.trim();
  }

  switch (row.kind) {
    case "path": {
      const actions = Array.isArray(form?.pathActions) ? form.pathActions.filter(Boolean) : [];
      row.path = { actions, prefix: String(form?.pathPrefix ?? "").trim() };
      break;
    }
    case "binary": {
      const tokens = String(form?.binaryArgv ?? "")
        .trim()
        .split(/\s+/)
        .filter(Boolean);
      row.binary = { argv_prefix: tokens };
      break;
    }
    case "endpoint": {
      const endpoint = { host: String(form?.endpointHost ?? "").trim() };
      if (form?.endpointPort !== undefined && form?.endpointPort !== null && String(form.endpointPort).trim() !== "") {
        const port = Number(form.endpointPort);
        if (Number.isInteger(port)) endpoint.port = port;
      }
      row.endpoint = endpoint;
      break;
    }
    case "package": {
      row.package = {
        manager_verb: String(form?.packageManagerVerb ?? "").trim(),
        name: String(form?.packageName ?? "").trim(),
      };
      break;
    }
    case "operation": {
      const actions = String(form?.operationActions ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const op = { actions };
      if (typeof form?.operationClass === "string" && form.operationClass.trim() !== "") {
        op.class = form.operationClass.trim();
      }
      row.operation = op;
      break;
    }
    case "scope":
      break;
  }

  return row;
}

function formatWhoType(who) {
  if (who && typeof who.agent === "string") return { whoType: "agent", whoValue: who.agent };
  if (who && typeof who.plugin === "string") return { whoType: "plugin", whoValue: who.plugin };
  return { whoType: "any_agent", whoValue: "" };
}

function makeLabeledField(doc, labelText, inputEl) {
  const wrap = el(doc, "label", "rules-field");
  wrap.append(el(doc, "span", "rules-field-label", labelText), inputEl);
  return wrap;
}

function makeSelect(doc, options, value, cls = "rules-input") {
  const s = el(doc, "select", cls);
  for (const o of options) {
    const opt = el(doc, "option", "", o.label);
    opt.value = o.value;
    if (o.value === value) opt.selected = true;
    s.append(opt);
  }
  s.value = value;
  return s;
}

/** Render the Rules tab inside `container`. */
export function renderRules(container, ctx = {}) {
  const doc = container.ownerDocument;
  ensureStylesheet(doc);

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const publishUrl = ctx.publishUrl ?? PUBLISH_URL;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);

  const root = el(doc, "div", "rules-root");

  // --- Top summary card ---
  const headerCard = el(doc, "section", "card rules-header");
  const headerTop = el(doc, "div", "rules-header-top");
  const versionBadge = el(doc, "div", "rules-version-info", "Current rules: loading...");
  const behindBadge = el(doc, "div", "rules-behind", "");
  headerTop.append(versionBadge, behindBadge);
  const nodesBar = el(doc, "div", "rules-nodes");
  headerCard.append(headerTop, nodesBar);

  // --- Editor card ---
  const editorCard = el(doc, "section", "card rules-editor");
  const editorHead = el(doc, "div", "rules-editor-head");
  const subTabs = el(doc, "div", "rules-subtabs");
  const formSubBtn = el(doc, "button", "rules-subtab is-active", "Rules");
  formSubBtn.type = "button";
  formSubBtn.setAttribute("data-subtab", "form");
  const rawSubBtn = el(doc, "button", "rules-subtab", "Raw");
  rawSubBtn.type = "button";
  rawSubBtn.setAttribute("data-subtab", "raw");
  subTabs.append(formSubBtn, rawSubBtn);

  const editorActions = el(doc, "div", "rules-actions");
  const addRuleBtn = el(doc, "button", "rules-btn", "Add rule");
  addRuleBtn.type = "button";
  addRuleBtn.setAttribute("data-action", "add-rule");
  const saveDraftBtn = el(doc, "button", "rules-btn", "Save draft");
  saveDraftBtn.type = "button";
  saveDraftBtn.setAttribute("data-action", "save-draft");
  const checkBtn = el(doc, "button", "rules-btn", "Check");
  checkBtn.type = "button";
  checkBtn.setAttribute("data-action", "check");
  const publishBtn = el(doc, "button", "rules-btn rules-btn-primary", "Publish");
  publishBtn.type = "button";
  publishBtn.setAttribute("data-action", "publish");
  publishBtn.disabled = true;
  editorActions.append(addRuleBtn, saveDraftBtn, checkBtn, publishBtn);
  editorHead.append(subTabs, editorActions);

  const formPane = el(doc, "div", "rules-pane");
  const ruleList = el(doc, "ul", "rules-list");
  const formMount = el(doc, "div", "rules-form-mount");
  formMount.hidden = true;
  formPane.append(ruleList, formMount);

  const rawPane = el(doc, "div", "rules-pane");
  rawPane.hidden = true;
  const rawLabel = el(doc, "p", "rules-muted", "Raw Cedar appended after the generated rules:");
  const rawTextarea = el(doc, "textarea", "rules-raw");
  rawTextarea.rows = 10;
  rawTextarea.placeholder = "// Optional raw Cedar statements";
  rawPane.append(rawLabel, rawTextarea);

  const checkResultBox = el(doc, "div", "rules-check-result");
  const statusBanner = el(doc, "div", "rules-status");
  editorCard.append(editorHead, formPane, rawPane, checkResultBox, statusBanner);

  // --- Versions card ---
  const versionsCard = el(doc, "section", "card rules-versions");
  const versionsHead = el(doc, "div", "rules-versions-head");
  versionsHead.append(el(doc, "h3", "rules-heading", "Versions"));
  const diffControls = el(doc, "div", "rules-diff-controls");
  const diffFromSelect = el(doc, "select", "rules-input");
  const diffToSelect = el(doc, "select", "rules-input");
  const diffBtn = el(doc, "button", "rules-btn", "Diff");
  diffBtn.type = "button";
  diffBtn.setAttribute("data-action", "diff");
  diffControls.append(diffFromSelect, el(doc, "span", "rules-muted", "→"), diffToSelect, diffBtn);
  versionsHead.append(diffControls);

  const versionsList = el(doc, "ul", "rules-versions-list");
  const diffBox = el(doc, "pre", "rules-diff");
  diffBox.hidden = true;
  versionsCard.append(versionsHead, versionsList, diffBox);

  root.append(headerCard, editorCard, versionsCard);
  container.replaceChildren(root);

  // --- State ---
  let rows = [];
  let rawText = "";
  let draftNote = "";
  let compiledCedar = "";
  let dirty = false;
  let checkPassed = false;
  let compileErrors = [];
  let editingIndex = null;
  let versions = [];

  function setStatus(msg, isError = false) {
    statusBanner.textContent = msg;
    statusBanner.className = isError ? "rules-status is-error" : "rules-status";
  }

  function updatePublishEnabled() {
    publishBtn.disabled = !(checkPassed && !dirty && Boolean(compiledCedar));
  }

  function markDirty() {
    dirty = true;
    checkPassed = false;
    updatePublishEnabled();
  }

  function switchSubTab(which) {
    const isRaw = which === "raw";
    formPane.hidden = isRaw;
    rawPane.hidden = !isRaw;
    formSubBtn.classList.toggle("is-active", !isRaw);
    rawSubBtn.classList.toggle("is-active", isRaw);
  }

  formSubBtn.addEventListener("click", () => switchSubTab("form"));
  rawSubBtn.addEventListener("click", () => switchSubTab("raw"));
  rawTextarea.addEventListener("input", () => {
    rawText = String(rawTextarea.value ?? "");
    markDirty();
  });

  function renderRuleList() {
    ruleList.replaceChildren();
    if (rows.length === 0) {
      ruleList.append(el(doc, "li", "rules-empty", "No rules in draft yet. Click Add rule to create one."));
      return;
    }
    rows.forEach((row, idx) => {
      const li = el(doc, "li", "rules-row");
      const main = el(doc, "div", "rules-row-main");
      const sentence = el(doc, "span", "rules-row-sentence", describeRule(row));
      sentence.title = row.id ?? "";
      const rowActions = el(doc, "div", "rules-row-actions");
      const editBtn = el(doc, "button", "rules-btn rules-btn-sm", "Edit");
      editBtn.type = "button";
      editBtn.addEventListener("click", () => openForm(idx));
      const delBtn = el(doc, "button", "rules-btn rules-btn-sm", "Remove");
      delBtn.type = "button";
      delBtn.addEventListener("click", () => {
        rows.splice(idx, 1);
        markDirty();
        renderRuleList();
      });
      rowActions.append(editBtn, delBtn);
      main.append(sentence, rowActions);
      li.append(main);

      const lineErrs = compileErrors.filter((e) => e.line === idx + 1);
      for (const err of lineErrs) {
        li.append(el(doc, "div", "rules-row-error", err.msg));
      }
      ruleList.append(li);
    });
  }

  function openForm(idx = null) {
    editingIndex = idx;
    const existing = idx !== null ? rows[idx] : null;
    const { whoType: initWhoType, whoValue: initWhoValue } = formatWhoType(existing?.who);

    formMount.hidden = false;
    formMount.replaceChildren();

    const form = el(doc, "form", "rules-form");
    const idInput = el(doc, "input", "rules-input");
    idInput.value = existing?.id ?? `r-${rows.length + 1}`;
    const effectSelect = makeSelect(
      doc,
      [
        { value: "forbid", label: "Forbid" },
        { value: "permit", label: "Permit" },
      ],
      existing?.effect ?? "forbid",
    );
    const kindSelect = makeSelect(
      doc,
      RULE_KINDS.map((k) => ({ value: k.id, label: k.label })),
      existing?.kind ?? "endpoint",
    );
    const whoSelect = makeSelect(
      doc,
      [
        { value: "any_agent", label: "Any agent" },
        { value: "agent", label: "Agent" },
        { value: "plugin", label: "Plugin" },
      ],
      initWhoType,
    );
    const whoValInput = el(doc, "input", "rules-input");
    whoValInput.value = initWhoValue;
    whoValInput.placeholder = "name";
    const whoValWrap = makeLabeledField(doc, "Who name", whoValInput);
    whoValWrap.hidden = initWhoType === "any_agent";
    whoSelect.addEventListener("change", () => {
      whoValWrap.hidden = whoSelect.value === "any_agent";
    });

    const riskInput = el(doc, "input", "rules-input");
    riskInput.type = "number";
    riskInput.min = "1";
    riskInput.max = "5";
    riskInput.value = existing?.risk_max !== undefined ? String(existing.risk_max) : "";

    const topRow = el(doc, "div", "rules-form-grid");
    topRow.append(
      makeLabeledField(doc, "Rule ID", idInput),
      makeLabeledField(doc, "Effect", effectSelect),
      makeLabeledField(doc, "Kind", kindSelect),
      makeLabeledField(doc, "Who", whoSelect),
      whoValWrap,
      makeLabeledField(doc, "Max risk (1-5)", riskInput),
    );

    const kindMount = el(doc, "div", "rules-form-grid");
    let getKindValues = () => ({});

    function renderKindFields(kind) {
      kindMount.replaceChildren();
      if (kind === "path") {
        const selected = new Set(existing?.path?.actions ?? ["fs.read"]);
        const checksWrap = el(doc, "div", "rules-checkgroup");
        const cbs = FS_ACTIONS.map((act) => {
          const lbl = el(doc, "label", "rules-checklabel");
          const cb = el(doc, "input");
          cb.type = "checkbox";
          cb.checked = selected.has(act);
          lbl.append(cb, el(doc, "span", "", act));
          checksWrap.append(lbl);
          return { act, cb };
        });
        const prefixInput = el(doc, "input", "rules-input");
        prefixInput.value = existing?.path?.prefix ?? "/";
        kindMount.append(
          makeLabeledField(doc, "File actions", checksWrap),
          makeLabeledField(doc, "Path prefix", prefixInput),
        );
        getKindValues = () => ({
          pathActions: cbs.filter((x) => x.cb.checked).map((x) => x.act),
          pathPrefix: prefixInput.value,
        });
      } else if (kind === "binary") {
        const argvInput = el(doc, "input", "rules-input");
        argvInput.value = (existing?.binary?.argv_prefix ?? []).join(" ");
        argvInput.placeholder = "e.g. git push";
        kindMount.append(makeLabeledField(doc, "Command prefix", argvInput));
        getKindValues = () => ({ binaryArgv: argvInput.value });
      } else if (kind === "endpoint") {
        const hostInput = el(doc, "input", "rules-input");
        hostInput.value = existing?.endpoint?.host ?? "";
        hostInput.placeholder = "*.example.test";
        const portInput = el(doc, "input", "rules-input");
        portInput.type = "number";
        portInput.value = existing?.endpoint?.port !== undefined ? String(existing.endpoint.port) : "";
        kindMount.append(
          makeLabeledField(doc, "Host", hostInput),
          makeLabeledField(doc, "Port (optional)", portInput),
        );
        getKindValues = () => ({ endpointHost: hostInput.value, endpointPort: portInput.value });
      } else if (kind === "package") {
        const mvInput = el(doc, "input", "rules-input");
        mvInput.value = existing?.package?.manager_verb ?? "";
        mvInput.placeholder = "pip install";
        const nameInput = el(doc, "input", "rules-input");
        nameInput.value = existing?.package?.name ?? "";
        kindMount.append(
          makeLabeledField(doc, "Package manager command", mvInput),
          makeLabeledField(doc, "Package name", nameInput),
        );
        getKindValues = () => ({ packageManagerVerb: mvInput.value, packageName: nameInput.value });
      } else if (kind === "operation") {
        const actsInput = el(doc, "input", "rules-input");
        actsInput.value = (existing?.operation?.actions ?? []).join(", ");
        actsInput.placeholder = "app.act, fs.read";
        const clsInput = el(doc, "input", "rules-input");
        clsInput.value = existing?.operation?.class ?? "";
        kindMount.append(
          makeLabeledField(doc, "Actions (comma-separated)", actsInput),
          makeLabeledField(doc, "Class (optional)", clsInput),
        );
        getKindValues = () => ({ operationActions: actsInput.value, operationClass: clsInput.value });
      } else {
        kindMount.append(el(doc, "p", "rules-muted", "Applies to all operations for the selected principal and risk limit."));
        getKindValues = () => ({});
      }
    }

    renderKindFields(kindSelect.value);
    kindSelect.addEventListener("change", () => renderKindFields(kindSelect.value));

    const btns = el(doc, "div", "rules-form-btns");
    const applyBtn = el(doc, "button", "rules-btn rules-btn-primary", existing ? "Update rule" : "Add to draft");
    applyBtn.type = "submit";
    const cancelBtn = el(doc, "button", "rules-btn", "Cancel");
    cancelBtn.type = "button";
    cancelBtn.addEventListener("click", () => {
      formMount.hidden = true;
      formMount.replaceChildren();
    });
    btns.append(applyBtn, cancelBtn);

    form.append(topRow, kindMount, btns);
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const row = buildRuleRowFromForm({
        id: idInput.value,
        effect: effectSelect.value,
        whoType: whoSelect.value,
        whoValue: whoValInput.value,
        kind: kindSelect.value,
        riskMax: riskInput.value,
        ...getKindValues(),
      });
      if (editingIndex !== null) rows[editingIndex] = row;
      else rows.push(row);
      markDirty();
      formMount.hidden = true;
      formMount.replaceChildren();
      renderRuleList();
    });

    formMount.append(form);
  }

  addRuleBtn.addEventListener("click", () => {
    switchSubTab("form");
    openForm(null);
  });

  function renderCheckResult(res) {
    checkResultBox.replaceChildren();
    if (!res) return;
    const errs = Array.isArray(res.errors) ? res.errors : [];
    compileErrors = errs;
    renderRuleList();
    if (errs.length > 0) {
      const box = el(doc, "div", "rules-check-fail");
      box.append(el(doc, "strong", "", `Compile errors (${errs.length}):`));
      const ul = el(doc, "ul");
      for (const e of errs) {
        ul.append(el(doc, "li", "", `${e.file ?? "policies.cedar"}${e.line ? `:${e.line}` : ""}: ${e.msg}`));
      }
      box.append(ul);
      checkResultBox.append(box);
      return;
    }
    const g = res.golden;
    if (g && Array.isArray(g.flipped) && g.flipped.length > 0) {
      const box = el(doc, "div", "rules-check-fail");
      box.append(el(doc, "strong", "", `Flipped golden cases (${g.flipped.length}):`));
      const ul = el(doc, "ul");
      for (const f of g.flipped) {
        ul.append(el(doc, "li", "", `${f.name}: expected ${f.expected}, got ${f.got}`));
      }
      box.append(ul);
      checkResultBox.append(box);
      return;
    }
    if (res.ok) {
      const summary = g ? `Check passed (${g.passed}/${g.total} golden cases). Ready to publish.` : "Check passed. Ready to publish.";
      checkResultBox.append(el(doc, "div", "rules-check-ok", summary));
    }
  }

  async function saveDraft() {
    if (!doFetch) return false;
    const res = await doFetch(`${base}/rules/draft`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ rows, raw: rawText, ...(draftNote ? { note: draftNote } : {}) }),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data?.error?.message ?? `Save draft failed (${res.status})`, true);
      return false;
    }
    compiledCedar = data.cedar ?? "";
    compileErrors = Array.isArray(data.errors) ? data.errors : [];
    dirty = false;
    renderRuleList();
    if (!data.ok) {
      renderCheckResult({ ok: false, errors: compileErrors });
      setStatus("Draft saved with compile errors.", true);
      updatePublishEnabled();
      return false;
    }
    setStatus("Draft saved.");
    updatePublishEnabled();
    return true;
  }

  saveDraftBtn.addEventListener("click", () => {
    void saveDraft();
  });

  checkBtn.addEventListener("click", async () => {
    if (!doFetch) return;
    if (dirty || !compiledCedar) {
      const ok = await saveDraft();
      if (!ok) return;
    }
    const res = await doFetch(`${base}/rules/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    const data = await res.json();
    if (!res.ok) {
      setStatus(data?.error?.message ?? `Check failed (${res.status})`, true);
      checkPassed = false;
      updatePublishEnabled();
      return;
    }
    const flipped = data?.golden?.flipped ?? [];
    const errs = data?.errors ?? [];
    checkPassed = Boolean(data.ok) && errs.length === 0 && flipped.length === 0;
    renderCheckResult(data);
    updatePublishEnabled();
  });

  publishBtn.addEventListener("click", async () => {
    if (!doFetch || publishBtn.disabled) return;
    const res = await doFetch(publishUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ policies: compiledCedar, ...(draftNote ? { note: draftNote } : {}) }),
    });
    const data = await res.json();
    if (!res.ok) {
      checkPassed = false;
      updatePublishEnabled();
      if (data?.golden?.flipped) renderCheckResult({ ok: false, errors: [], golden: data.golden });
      setStatus(data?.error?.message ?? `Publish failed (${res.status})`, true);
      return;
    }
    setStatus(`Published v${data.version}.`);
    checkPassed = false;
    updatePublishEnabled();
    await refresh();
  });

  async function rollbackVersion(ver) {
    if (!doFetch) return;
    const vRes = await doFetch(`${base}/rules/versions/${encodeURIComponent(ver)}`);
    const vData = await vRes.json();
    if (!vRes.ok || !vData?.files) {
      setStatus(vData?.error?.message ?? `Could not load version ${ver}`, true);
      return;
    }
    const pubRes = await doFetch(publishUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        policies: vData.files.policies ?? "",
        ...(vData.files.schema !== undefined ? { schema: vData.files.schema } : {}),
        ...(vData.files.golden !== undefined ? { golden: vData.files.golden } : {}),
        rollback_of: ver,
      }),
    });
    const pubData = await pubRes.json();
    if (!pubRes.ok) {
      setStatus(pubData?.error?.message ?? `Rollback failed (${pubRes.status})`, true);
      return;
    }
    setStatus(`Rolled back to v${ver} as v${pubData.version}.`);
    await refresh();
  }

  diffBtn.addEventListener("click", async () => {
    if (!doFetch) return;
    const from = diffFromSelect.value;
    const to = diffToSelect.value;
    if (!from || !to) return;
    const res = await doFetch(`${base}/rules/diff?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`);
    const data = await res.json();
    if (!res.ok) {
      setStatus(data?.error?.message ?? `Diff failed (${res.status})`, true);
      return;
    }
    diffBox.hidden = false;
    diffBox.replaceChildren();
    const lines = Array.isArray(data.lines) ? data.lines : [];
    for (const line of lines) {
      const cls = line.op === "+" ? "rules-diff-add" : line.op === "-" ? "rules-diff-del" : "rules-diff-ctx";
      diffBox.append(el(doc, "div", cls, `${line.op} ${line.text}`));
    }
  });

  function renderVersions(list) {
    versions = list;
    versionsList.replaceChildren();
    diffFromSelect.replaceChildren();
    diffToSelect.replaceChildren();

    for (const v of versions) {
      const o1 = el(doc, "option", "", `v${v.version}`);
      o1.value = v.version;
      const o2 = el(doc, "option", "", `v${v.version}`);
      o2.value = v.version;
      diffFromSelect.append(o1);
      diffToSelect.append(o2);

      const li = el(doc, "li", "rules-version-row");
      const meta = el(
        doc,
        "span",
        "rules-version-meta",
        `v${v.version} · ${v.by || "system"} · ${v.at || ""}${v.rollback_of ? ` (rollback of v${v.rollback_of})` : ""}`,
      );
      const rbBtn = el(doc, "button", "rules-btn rules-btn-sm", "Roll back");
      rbBtn.type = "button";
      rbBtn.setAttribute("data-rollback-version", v.version);
      rbBtn.addEventListener("click", () => {
        void rollbackVersion(v.version);
      });
      li.append(meta, rbBtn);
      versionsList.append(li);
    }

    if (versions.length >= 2) {
      diffFromSelect.value = versions[1].version;
      diffToSelect.value = versions[0].version;
    } else if (versions.length === 1) {
      diffFromSelect.value = versions[0].version;
      diffToSelect.value = versions[0].version;
    }
  }

  function applyModel(model) {
    const cur = model.current;
    versionBadge.textContent = cur.version
      ? `Current rules: v${cur.version} · published by ${cur.by || "system"}${cur.at ? ` at ${cur.at}` : ""}`
      : "Current rules: none published";
    behindBadge.textContent = model.behindSummary;
    behindBadge.className = model.behindNodes.length > 0 ? "rules-behind is-warn" : "rules-behind is-ok";

    nodesBar.replaceChildren();
    for (const n of model.nodes) {
      const chip = el(
        doc,
        "span",
        n.on_latest ? "rules-node-chip is-ok" : "rules-node-chip is-behind",
        `${n.node}: ${n.version ? `v${n.version}` : "unapplied"}${n.result ? ` (${n.result})` : ""}`,
      );
      nodesBar.append(chip);
    }

    if (!dirty) {
      rows = Array.isArray(model.draft?.rows) ? structuredClone(model.draft.rows) : [];
      rawText = model.draft?.raw ?? "";
      draftNote = model.draft?.note ?? "";
      rawTextarea.value = rawText;
      renderRuleList();
    }
    renderVersions(model.versions);
    updatePublishEnabled();
  }

  async function refresh() {
    if (!doFetch) return;
    try {
      const res = await doFetch(`${base}/rules`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      applyModel(buildRulesModel(payload));
    } catch (err) {
      setStatus(`Could not load rules: ${err?.message ?? err}`, true);
    }
  }

  if (ES) {
    const es = new ES(`${base}/stream`);
    for (const evName of ["policy_published", "policy_applied"]) {
      es.addEventListener(evName, (ev) => {
        parseStreamEvent(ev);
        void refresh();
      });
    }
  }

  void refresh();
}

export function registerRulesTab(register = sharedRegisterTab) {
  register({ id: RULES_TAB_ID, label: "Rules", surfaces: ["page"], order: 70, render: renderRules });
}

registerRulesTab();
