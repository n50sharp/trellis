// Audit tab for /mission/ page (spec 012).
// Implements:
// - specs/012-trust-modes/spec.md scenario 6 & design decision 7 (audit from the overlord ledger)
// - specs/012-trust-modes/tasks.md "HTTP shapes": GET /mission/api/<id>/audit?category=&since=&until=&format=json|csv
// - auxiliary/packages/canvas/static/theme/ember.css (ember tokens and .card)
//
// Plain ES module, no build. All DOM text goes through textContent; never writes HTML strings.

import { parseStreamEvent, shouldRefreshForStreamEvent } from "./chat.mjs";
import { registerTab as sharedRegisterTab } from "./tabs.mjs";
import { pageEventSource } from "./shared-es.mjs";
import { node, ensureCss } from "./page-kit.mjs";

const API_BASE = "/mission/api";

export const AUDIT_CATEGORIES = ["observations", "orders", "overrides", "executions"];
export const CATEGORY_LABELS = {
  observations: "Observations",
  orders: "Orders",
  overrides: "Overrides",
  executions: "Executions",
};

export const TIME_RANGES = ["hour", "today", "mission"];
export const TIME_RANGE_LABELS = {
  hour: "Last hour",
  today: "Today",
  mission: "Mission",
};

const pad2 = (n) => String(n).padStart(2, "0");

/** Format an ISO timestamp in local time with seconds (HH:MM:SS). */
export function formatLocalTimeSeconds(iso) {
  if (!iso) return "";
  const ms = Date.parse(String(iso));
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}

/** Return { since, until } ISO bounds for "hour" | "today" | "mission". */
export function timeRangeBounds(range = "mission", nowMs = Date.now()) {
  if (range === "hour") {
    return { since: new Date(nowMs - 3_600_000).toISOString(), until: undefined };
  }
  if (range === "today") {
    const d = new Date(nowMs);
    d.setHours(0, 0, 0, 0);
    return { since: d.toISOString(), until: undefined };
  }
  return { since: undefined, until: undefined };
}

function normalizeCategories(categories) {
  if (!categories) return [...AUDIT_CATEGORIES];
  const list = Array.isArray(categories) ? categories : [...categories];
  return [...new Set(list.filter((c) => AUDIT_CATEGORIES.includes(c)))];
}

const CSV_COLS = ["category", "ts", "seq", "node_id", "imported", "actor", "kind", "summary", "mode", "mode_rule", "hash"];

function csvCell(v) {
  const s = typeof v === "string" ? v : v == null ? "" : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function formatAuditCsv(rows) {
  return [CSV_COLS.join(","), ...rows.map((r) => CSV_COLS.map((c) => csvCell(r[c])).join(","))].join("\n") + "\n";
}

function filterAuditRows(payload, filters = {}, opts = {}) {
  const allowed = new Set(normalizeCategories(filters.categories));
  const bounds = timeRangeBounds(filters.range ?? "mission", opts.nowMs);
  const since = filters.since ?? bounds.since;
  const until = filters.until ?? bounds.until;
  const sinceMs = since ? Date.parse(since) : NaN;
  const untilMs = until ? Date.parse(until) : NaN;

  const rawRows = Array.isArray(payload?.rows) ? payload.rows : [];
  const filtered = rawRows.filter((r) => {
    if (!r || !allowed.has(r.category)) return false;
    const tsMs = Date.parse(r.ts);
    if (Number.isFinite(sinceMs) && Number.isFinite(tsMs) && tsMs < sinceMs) return false;
    if (Number.isFinite(untilMs) && Number.isFinite(tsMs) && tsMs > untilMs) return false;
    return true;
  });
  filtered.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts) || (b.seq ?? 0) - (a.seq ?? 0));
  return filtered;
}

/** Build the GET /mission/api/<id>/audit URL for the active filters and optional export format. */
export function buildAuditQuery(missionId, filters = {}, opts = {}) {
  if (!missionId) return "";
  const base = opts.apiBase ?? API_BASE;
  const cats = normalizeCategories(filters.categories);
  const params = new URLSearchParams();
  // Server accepts a single ?category= or omitted for all; multi-subset filters client-side.
  if (cats.length === 1) params.set("category", cats[0]);

  const bounds = timeRangeBounds(filters.range ?? "mission", opts.nowMs);
  const since = filters.since ?? bounds.since;
  const until = filters.until ?? bounds.until;
  if (since) params.set("since", since);
  if (until) params.set("until", until);
  if (filters.format === "csv" || filters.format === "json") params.set("format", filters.format);

  const qs = params.toString();
  return `${base}/${encodeURIComponent(missionId)}/audit${qs ? `?${qs}` : ""}`;
}

/** Build CSV and JSON export URLs carrying the current filters. */
export function buildAuditExportLinks(missionId, filters = {}, opts = {}) {
  if (!missionId) return { csv: "", json: "" };
  const cats = normalizeCategories(filters.categories);
  if (cats.length === 0) return { csv: "", json: "" };
  if (cats.length === 1 || cats.length === AUDIT_CATEGORIES.length) {
    return {
      csv: buildAuditQuery(missionId, { ...filters, format: "csv" }, opts),
      json: buildAuditQuery(missionId, { ...filters, format: "json" }, opts),
    };
  }
  // Server only supports a single ?category= or all; for 2-3 categories, export the filtered rows client-side.
  if (!opts.payload) return { csv: "", json: "" };
  const rows = filterAuditRows(opts.payload, filters, opts);
  const csv = formatAuditCsv(rows);
  const json = JSON.stringify({
    mission_id: opts.payload.mission_id ?? missionId,
    verified: opts.payload.verified,
    rows,
    has_more: Boolean(opts.payload.has_more),
  });
  return {
    csv: `data:text/csv;charset=utf-8,${encodeURIComponent(csv)}`,
    json: `data:application/json;charset=utf-8,${encodeURIComponent(json)}`,
  };
}

/** Format the top ledger-chain verification banner text and status. */
export function formatVerifiedLine(verified) {
  if (!verified || typeof verified !== "object") {
    return { ok: false, text: "Ledger chain status unavailable" };
  }
  const head = verified.head_seq ?? 0;
  const time = verified.checked_at ? formatLocalTimeSeconds(verified.checked_at) : "";
  if (verified.ok === true) {
    return {
      ok: true,
      text: time ? `Ledger chain verified at ${time} (head ${head})` : `Ledger chain verified (head ${head})`,
    };
  }
  return {
    ok: false,
    text: time
      ? `Ledger chain verification failed at ${time} (head ${head})`
      : `Ledger chain verification failed (head ${head})`,
  };
}

/** First 12 hex characters for table display, full hash for hover title. */
export function shortHash(hash) {
  const full = String(hash ?? "");
  return { short: full.slice(0, 12), full };
}

/** One-line model of a kind=terminal row: time, machine, `command`, decision, exit code (never output). */
function terminalModel(r) {
  const decision = String(r.state ?? r.decision ?? "");
  const exit = r.exit_code != null ? `exit ${r.exit_code}` : "";
  const machine = String(r.machine || r.node_id || "");
  const command = r.command ? "`" + r.command + "`" : "";
  return { machine, command, decision, exit, line: [machine, command, decision, exit].filter(Boolean).join(" ") };
}

/**
 * Plain words for the goal check rows, whatever the server summary says: the owner's Confirm, the owner's
 * change, or the overlord finishing by itself. Other rows keep the server summary.
 */
export function goalRowWords(r) {
  const kind = String(r.kind ?? "");
  if (kind === "mission_goal_confirmed") {
    const who = String(r.actor ?? "");
    const summary = String(r.summary ?? "");
    if (/^human:/.test(who) || /^Owner confirmed/.test(summary)) return summary.startsWith("Owner confirmed") ? summary : "Owner confirmed the goals";
    return /^No goals set/.test(summary) ? summary : "Goals met - finished by itself";
  }
  if (kind === "mission_goal_overridden") return /^Owner changed/.test(String(r.summary ?? "")) ? String(r.summary) : "Owner changed the goal result";
  if (kind === "mission_goal_judgement") return /^Goals checked/.test(String(r.summary ?? "")) ? String(r.summary) : "Goals checked";
  return String(r.summary ?? "");
}

/** View model for desktop step audit fields (v1.4.0 cu11, design 6.5): hashes and counts only, never raw text. */
function desktopModel(r) {
  const isDesktop = r && (r.tier === "UIA" || r.app_id != null || r.verb != null || r.route != null || r.level != null ||
    r.target_type != null || r.target_name_sha256 != null || r.sensitive_class != null || r.approval_ticket_id != null ||
    r.before_shot_sha256 != null || r.after_shot_sha256 != null);
  if (!isDesktop) return null;
  const hasPt = r.point && typeof r.point === "object" && Number.isFinite(Number(r.point.x)) && Number.isFinite(Number(r.point.y));
  return {
    tier: r.tier ? String(r.tier) : "",
    appId: r.app_id ? String(r.app_id) : "",
    verb: r.verb ? String(r.verb) : "",
    route: r.route ? String(r.route) : "",
    level: r.level != null && Number.isFinite(Number(r.level)) ? Number(r.level) : null,
    point: hasPt ? { x: Number(r.point.x), y: Number(r.point.y) } : null,
    ref: r.ref ? String(r.ref) : "",
    targetType: r.target_type ? String(r.target_type) : "",
    targetNameHash: r.target_name_sha256 ? shortHash(r.target_name_sha256) : null,
    sensitiveClass: r.sensitive_class != null ? String(r.sensitive_class) : "",
    approvalTicketId: r.approval_ticket_id ? String(r.approval_ticket_id) : "",
    beforeShotHash: r.before_shot_sha256 ? shortHash(r.before_shot_sha256) : null,
    afterShotHash: r.after_shot_sha256 ? shortHash(r.after_shot_sha256) : null,
    chars: r.chars != null && Number.isFinite(Number(r.chars)) ? Number(r.chars) : null,
  };
}

/** Build the newest-first table view model from a GET /mission/api/<id>/audit response. */
export function buildAuditTableModel(payload, filters = {}) {
  const filtered = filterAuditRows(payload, filters);

  const rows = filtered.map((r) => {
    const h = shortHash(r.hash);
    return {
      time: formatLocalTimeSeconds(r.ts),
      fullTime: String(r.ts ?? ""),
      category: String(r.category ?? ""),
      node: String(r.node_id || "overlord"),
      imported: Boolean(r.imported),
      actor: String(r.actor ?? ""),
      kind: String(r.kind ?? ""),
      what: String(r.kind ?? "").startsWith("mission_goal_") ? goalRowWords(r) : String(r.summary ?? ""),
      mode: r.mode ? String(r.mode) : "",
      modeRule: r.mode_rule ? String(r.mode_rule) : "",
      shortHash: h.short,
      fullHash: h.full,
      seq: Number(r.seq ?? 0),
      terminal: r.kind === "terminal" ? terminalModel(r) : null,
      desktop: r.kind === "terminal" ? null : desktopModel(r),
    };
  });

  return {
    missionId: String(payload?.mission_id ?? ""),
    verified: formatVerifiedLine(payload?.verified),
    rows,
    hasMore: Boolean(payload?.has_more),
  };
}

function renderTableRows(doc, tbody, rows, emptyText) {
  if (!rows || rows.length === 0) {
    const tr = doc.createElement("tr");
    const td = node(doc, "td", "audit-empty", emptyText);
    td.setAttribute("colspan", "7");
    tr.append(td);
    tbody.replaceChildren(tr);
    return;
  }

  const trs = rows.map((r) => {
    const tr = doc.createElement("tr");
    tr.dataset.category = r.category;
    if (r.seq) tr.dataset.seq = String(r.seq);

    const timeTd = node(doc, "td", "audit-col-time", r.time);
    if (r.fullTime) timeTd.title = r.fullTime;

    const catTd = node(doc, "td", "audit-col-cat");
    catTd.append(node(doc, "span", `audit-cat audit-cat-${r.category}`, CATEGORY_LABELS[r.category] ?? r.category));

    const nodeTd = node(doc, "td", "audit-col-node", r.node);
    const actorTd = node(doc, "td", "audit-col-actor", r.actor || "—");
    const whatTd = node(doc, "td", "audit-col-what", r.terminal ? r.terminal.line : r.what || r.kind);
    if (r.terminal) tr.dataset.kind = "terminal";
    if (r.desktop) {
      tr.dataset.desktop = "true";
      const meta = node(doc, "div", "audit-desktop-meta");
      const add = (cls, text, title) => {
        const span = node(doc, "span", cls, text);
        if (title) span.title = title;
        meta.append(span);
      };
      const d = r.desktop;
      if (d.verb) add("audit-desktop-verb", d.verb);
      if (d.appId) add("audit-desktop-app", ` ${d.appId}`);
      if (d.route || d.level != null) add("audit-desktop-route", ` ${[d.route, d.level != null ? `L${d.level}` : ""].filter(Boolean).join(" ")}`);
      if (d.point) add("audit-desktop-point", ` @${d.point.x},${d.point.y}`);
      if (d.ref) add("audit-desktop-ref", ` ref ${d.ref}`);
      if (d.targetType) add("audit-desktop-target", ` ${d.targetType}`);
      if (d.targetNameHash) {
        meta.append(node(doc, "span", "audit-desktop-label", " name#"));
        add("audit-hash audit-desktop-target-hash", d.targetNameHash.short, d.targetNameHash.full);
      }
      if (d.sensitiveClass) add("audit-desktop-class", ` class ${d.sensitiveClass}`);
      if (d.approvalTicketId) add("audit-desktop-ticket", ` ticket ${d.approvalTicketId}`);
      if (d.chars != null) add("audit-desktop-chars", ` ${d.chars} chars`);
      if (d.beforeShotHash) {
        meta.append(node(doc, "span", "audit-desktop-label", " before "));
        add("audit-hash audit-desktop-before-hash", d.beforeShotHash.short, d.beforeShotHash.full);
      }
      if (d.afterShotHash) {
        meta.append(node(doc, "span", "audit-desktop-label", " after "));
        add("audit-hash audit-desktop-after-hash", d.afterShotHash.short, d.afterShotHash.full);
      }
      whatTd.append(meta);
    }

    const modeTd = node(doc, "td", "audit-col-mode");
    if (r.mode || r.modeRule) {
      if (r.mode) modeTd.append(node(doc, "span", "audit-mode-badge", r.mode));
      if (r.modeRule) modeTd.append(node(doc, "span", "audit-rule-badge", r.modeRule));
    } else {
      modeTd.textContent = "—";
    }

    const hashTd = node(doc, "td", "audit-col-hash");
    const hashSpan = node(doc, "span", "audit-hash", r.shortHash || "—");
    if (r.fullHash) hashSpan.title = r.fullHash;
    hashTd.append(hashSpan);

    tr.append(timeTd, catTd, nodeTd, actorTd, whatTd, modeTd, hashTd);
    return tr;
  });

  tbody.replaceChildren(...trs);
}

/** Render the Audit tab into `el` for surface `page`. */
export function renderAudit(el, ctx = {}) {
  const doc = el.ownerDocument;
  ensureCss(doc, "audit.css", "data-audit-css");

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const now = ctx.now ?? (() => Date.now());

  const activeCategories = new Set(AUDIT_CATEGORIES);
  let activeRange = "mission";
  let activeMissionId = String(ctx.missionId ?? "");
  let lastPayload = null;
  let terminalOnly = false;

  const root = node(doc, "div", "audit-root");

  const verifiedBanner = node(doc, "div", "card audit-verified", "Checking ledger chain…");
  root.append(verifiedBanner);

  const toolbar = node(doc, "div", "card audit-toolbar");
  const chipsGroup = node(doc, "div", "audit-chips");
  chipsGroup.setAttribute("role", "group");
  chipsGroup.setAttribute("aria-label", "Audit categories");

  const chipButtons = new Map();
  for (const cat of AUDIT_CATEGORIES) {
    const btn = node(doc, "button", "audit-chip is-active", CATEGORY_LABELS[cat]);
    btn.type = "button";
    btn.dataset.category = cat;
    btn.setAttribute("data-category", cat);
    btn.setAttribute("aria-pressed", "true");
    btn.addEventListener("click", () => {
      if (activeCategories.has(cat)) activeCategories.delete(cat);
      else activeCategories.add(cat);
      const on = activeCategories.has(cat);
      btn.classList.toggle("is-active", on);
      btn.setAttribute("aria-pressed", on ? "true" : "false");
      updateExportLinks();
      void refresh();
    });
    chipButtons.set(cat, btn);
    chipsGroup.append(btn);
  }

  const kindBtn = node(doc, "button", "audit-chip", "Terminal");
  kindBtn.type = "button";
  kindBtn.dataset.kind = "terminal";
  kindBtn.setAttribute("data-kind", "terminal");
  kindBtn.setAttribute("aria-pressed", "false");
  kindBtn.addEventListener("click", () => {
    terminalOnly = !terminalOnly;
    kindBtn.classList.toggle("is-active", terminalOnly);
    kindBtn.setAttribute("aria-pressed", terminalOnly ? "true" : "false");
    if (lastPayload) renderModel();
  });
  chipsGroup.append(kindBtn);

  const rangeGroup = node(doc, "div", "audit-ranges");
  rangeGroup.setAttribute("role", "group");
  rangeGroup.setAttribute("aria-label", "Time range");
  const rangeButtons = new Map();
  for (const r of TIME_RANGES) {
    const btn = node(doc, "button", r === activeRange ? "audit-range is-active" : "audit-range", TIME_RANGE_LABELS[r]);
    btn.type = "button";
    btn.dataset.range = r;
    btn.setAttribute("data-range", r);
    btn.setAttribute("aria-pressed", r === activeRange ? "true" : "false");
    btn.addEventListener("click", () => {
      if (activeRange === r) return;
      activeRange = r;
      lastPayload = null;
      for (const [k, b] of rangeButtons) {
        const on = k === activeRange;
        b.classList.toggle("is-active", on);
        b.setAttribute("aria-pressed", on ? "true" : "false");
      }
      updateExportLinks();
      void refresh();
    });
    rangeButtons.set(r, btn);
    rangeGroup.append(btn);
  }

  const exportGroup = node(doc, "div", "audit-exports");
  const csvLink = node(doc, "a", "btn audit-export-btn", "CSV");
  csvLink.dataset.export = "csv";
  csvLink.setAttribute("data-export", "csv");
  csvLink.setAttribute("download", "");
  const jsonLink = node(doc, "a", "btn audit-export-btn", "JSON");
  jsonLink.dataset.export = "json";
  jsonLink.setAttribute("data-export", "json");
  jsonLink.setAttribute("download", "");
  const refreshBtn = node(doc, "button", "btn audit-refresh-btn", "Refresh");
  refreshBtn.type = "button";
  refreshBtn.addEventListener("click", () => void refresh());
  for (const link of [csvLink, jsonLink]) {
    link.addEventListener("click", (ev) => {
      if (link.getAttribute("aria-disabled") === "true") ev.preventDefault();
    });
  }
  exportGroup.append(csvLink, jsonLink, refreshBtn);

  toolbar.append(chipsGroup, rangeGroup, exportGroup);
  root.append(toolbar);

  const tableWrap = node(doc, "div", "card audit-table-wrap");
  const table = node(doc, "table", "audit-table");
  const thead = doc.createElement("thead");
  const headRow = doc.createElement("tr");
  for (const col of ["Time", "Category", "Node", "Actor", "What", "Mode / Rule", "Hash"]) {
    headRow.append(node(doc, "th", "", col));
  }
  thead.append(headRow);
  const tbody = doc.createElement("tbody");
  table.append(thead, tbody);
  tableWrap.append(table);
  root.append(tableWrap);

  el.replaceChildren(root);

  function currentFilters() {
    return { categories: [...activeCategories], range: activeRange };
  }

  function setExportLink(link, url, filename) {
    if (url) {
      link.href = url;
      link.setAttribute("download", filename);
      if (typeof link.removeAttribute === "function") link.removeAttribute("aria-disabled");
      else link.setAttribute("aria-disabled", "false");
      link.classList.remove("is-disabled");
    } else {
      link.href = "#";
      if (typeof link.removeAttribute === "function") link.removeAttribute("download");
      else link.setAttribute("download", "");
      link.setAttribute("aria-disabled", "true");
      link.classList.add("is-disabled");
    }
  }

  function updateExportLinks() {
    const links = buildAuditExportLinks(activeMissionId, currentFilters(), {
      apiBase: base,
      nowMs: now(),
      payload: lastPayload,
    });
    const nameBase = `audit-${activeMissionId || "mission"}`;
    setExportLink(csvLink, links.csv, `${nameBase}.csv`);
    setExportLink(jsonLink, links.json, `${nameBase}.json`);
  }

  function applyVerified(v) {
    verifiedBanner.textContent = v.text;
    verifiedBanner.classList.toggle("is-ok", v.ok);
    verifiedBanner.classList.toggle("is-fail", !v.ok);
  }

  async function resolveMissionId() {
    if (activeMissionId) return activeMissionId;
    const picker = doc.getElementById?.("mission-picker");
    if (picker?.value) {
      activeMissionId = String(picker.value);
      return activeMissionId;
    }
    if (!doFetch) return "";
    try {
      const r = await doFetch(`${base}/missions`, { headers: { Accept: "application/json" } });
      if (!r.ok) return "";
      const d = await r.json();
      const ms = Array.isArray(d?.missions) ? d.missions : [];
      const active = ms.find((m) => m.state === "running" || m.state === "blocked" || m.state === "judging") ?? ms[0];
      activeMissionId = active?.mission_id ?? "";
      return activeMissionId;
    } catch {
      return "";
    }
  }

  function renderModel() {
    const model = buildAuditTableModel(lastPayload, currentFilters());
    applyVerified(model.verified);
    const rows = terminalOnly ? model.rows.filter((r) => r.terminal) : model.rows;
    renderTableRows(doc, tbody, rows, "No audit events in this view.");
  }

  async function refresh() {
    const missionId = await resolveMissionId();
    updateExportLinks();
    if (!missionId) {
      applyVerified({ ok: false, text: "Select a mission to view the audit ledger." });
      renderTableRows(doc, tbody, [], "No mission selected.");
      return;
    }
    if (activeCategories.size === 0) {
      if (lastPayload) applyVerified(formatVerifiedLine(lastPayload.verified));
      renderTableRows(doc, tbody, [], "No categories selected.");
      return;
    }
    if (!doFetch) {
      renderTableRows(doc, tbody, [], "No audit events yet.");
      return;
    }
    try {
      const url = buildAuditQuery(missionId, currentFilters(), { apiBase: base, nowMs: now() });
      const res = await doFetch(url, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = await res.json();
      lastPayload = payload;
      updateExportLinks();
      renderModel();
    } catch (err) {
      applyVerified({ ok: false, text: `Audit unavailable: ${err?.message ?? err}` });
      renderTableRows(doc, tbody, [], "Could not load audit events.");
    }
  }

  const picker = doc.getElementById?.("mission-picker");
  if (picker && typeof picker.addEventListener === "function") {
    picker.addEventListener("change", () => {
      activeMissionId = String(picker.value ?? "");
      lastPayload = null;
      void refresh();
    });
  }

  if (ES) {
    const es = new ES(`${base}/stream`);
    for (const evName of ["chat", "kanban", "mission_mode_set", "mission_recommendation"]) {
      es.addEventListener(evName, (ev) => {
        const data = parseStreamEvent(ev);
        if (shouldRefreshForStreamEvent(evName, data, activeMissionId)) void refresh();
      });
    }
  }

  void refresh();
}

export function registerAuditTab(register = sharedRegisterTab) {
  register({ id: "audit", label: "Audit", surfaces: ["page"], order: 60, render: renderAudit });
}

registerAuditTab();
