// The one count source for badges and the top-bar summary (T132, E17-S05o).
// Specification references:
// - specs/010-ops-setup/spec.md design decision 7 ("Calm cards checklist"):
//   One count source (counts.mjs) writes every badge and the top-bar summary;
//   pages never render their own totals; a zero badge is hidden; one accent colour;
//   red only for Stop and expired; no blinking; numbers right-aligned.
// - specs/010-ops-setup/tasks.md "HTTP shapes":
//   GET /mission/api/<id>/kanban, GET /mission/api/approvals, GET /mission/api/machines,
//   and SSE /mission/api/stream event `kanban`.
//
// Plain ES module, no build step. All DOM text goes through textContent; never innerHTML.
import { pageEventSource } from "./shared-es.mjs";

export const POLL_INTERVAL_MS = 3000;
export const API_BASE = "/mission/api";

/** Ensure calm.css stylesheet is inserted at start of document head. */
export function ensureCalmStylesheet(doc) {
  const head = doc?.head || doc?.querySelector?.("head") || doc?.body?.querySelector?.("head");
  if (!head) return null;
  const findLink = (h) => {
    if (typeof h.querySelector === "function") {
      const found = h.querySelector('[data-calm-css="1"]');
      if (found) return found;
    }
    if (Array.isArray(h.children)) {
      const found = h.children.find((c) => c.getAttribute?.("data-calm-css") === "1" || c.attrs?.get?.("data-calm-css") === "1");
      if (found) return found;
    }
    return null;
  };

  let link = findLink(head);
  if (link) return link;

  link = doc.createElement("link");
  link.rel = "stylesheet";
  link.setAttribute("rel", "stylesheet");
  try {
    link.href = new URL("./calm.css", import.meta.url).href;
  } catch {
    link.href = "./calm.css";
  }
  link.setAttribute("data-calm-css", "1");

  if (typeof head.prepend === "function") {
    head.prepend(link);
  } else if (head.children && head.children.length > 0) {
    head.children.unshift(link);
    link.parentNode = head;
  } else {
    head.append(link);
  }
  return link;
}

/** Pure function to compute {needs_you, approvals_pending, machines_online, machines_total} from HTTP answers. */
export function computeCounts(answers = {}) {
  let kanban = null;
  let approvals = null;
  let machines = null;

  if (Array.isArray(answers)) {
    [kanban, approvals, machines] = answers;
  } else if (answers && typeof answers === "object") {
    if ("kanban" in answers || "approvals" in answers || "machines" in answers) {
      kanban = answers.kanban;
      approvals = answers.approvals;
      machines = answers.machines;
    } else {
      if ("columns" in answers) kanban = answers;
      if ("approvals" in answers) approvals = answers;
      if ("machines" in answers) machines = answers;
    }
  }

  // 1. needs_you
  let needs_you = 0;
  if (kanban) {
    if (typeof kanban.needs_you === "number") {
      needs_you = kanban.needs_you;
    } else if (Array.isArray(kanban.needs_you)) {
      needs_you = kanban.needs_you.length;
    } else if (kanban.columns) {
      if (typeof kanban.columns.needs_you === "number") {
        needs_you = kanban.columns.needs_you;
      } else if (Array.isArray(kanban.columns.needs_you)) {
        needs_you = kanban.columns.needs_you.length;
      }
    } else if (typeof kanban.needs_you_count === "number") {
      needs_you = kanban.needs_you_count;
    }
  }

  // 2. approvals_pending
  let approvals_pending = 0;
  if (approvals) {
    const list = Array.isArray(approvals)
      ? approvals
      : Array.isArray(approvals.approvals)
        ? approvals.approvals
        : null;
    if (list) {
      approvals_pending = list.filter((a) => !a.state || a.state === "pending").length;
    } else if (typeof approvals.approvals_pending === "number") {
      approvals_pending = approvals.approvals_pending;
    } else if (typeof approvals.pending === "number") {
      approvals_pending = approvals.pending;
    } else if (typeof approvals.count === "number") {
      approvals_pending = approvals.count;
    }
  }

  // 3. machines_online and machines_total
  let machines_online = 0;
  let machines_total = 0;
  if (machines) {
    const list = Array.isArray(machines)
      ? machines
      : Array.isArray(machines.machines)
        ? machines.machines
        : null;
    if (list) {
      machines_total = list.length;
      machines_online = list.filter((m) => Boolean(m.online) === true).length;
    } else {
      if (typeof machines.machines_total === "number") machines_total = machines.machines_total;
      else if (typeof machines.total === "number") machines_total = machines.total;
      if (typeof machines.machines_online === "number") machines_online = machines.machines_online;
      else if (typeof machines.online === "number") machines_online = machines.online;
    }
  }

  return {
    needs_you: Math.max(0, Math.floor(Number(needs_you) || 0)),
    approvals_pending: Math.max(0, Math.floor(Number(approvals_pending) || 0)),
    machines_online: Math.max(0, Math.floor(Number(machines_online) || 0)),
    machines_total: Math.max(0, Math.floor(Number(machines_total) || 0)),
  };
}

export function formatSummary(counts) {
  const needs = `${counts.needs_you} needs you`;
  const approvals = `${counts.approvals_pending} pending approval${counts.approvals_pending === 1 ? "" : "s"}`;
  const machines = `${counts.machines_online} machine${counts.machines_online === 1 ? "" : "s"} online`;
  return `${needs} · ${approvals} · ${machines}`;
}

export function writeTabBadge(btn, count, doc = btn.ownerDocument) {
  if (!btn) return null;
  // Ensure at most one badge per tab
  const existingBadges = btn.querySelectorAll
    ? Array.from(btn.querySelectorAll(".tab-badge"))
    : btn.children?.filter?.((c) => c.classList?.contains?.("tab-badge") || c.className?.includes?.("tab-badge")) || [];

  if (existingBadges.length > 1) {
    for (let i = 1; i < existingBadges.length; i++) existingBadges[i].remove();
  }

  let badge = existingBadges[0];
  if (!badge) {
    badge = doc.createElement("span");
    badge.className = "tab-badge";
    badge.setAttribute("class", "tab-badge");
    btn.append(badge);
  }

  badge.textContent = String(count);
  badge.dataset.count = String(count);
  badge.setAttribute("data-count", String(count));

  // A badge with 0 is hidden
  if (count === 0) {
    badge.hidden = true;
    badge.setAttribute("hidden", "");
    if (badge.style) badge.style.display = "none";
  } else {
    badge.hidden = false;
    badge.removeAttribute?.("hidden");
    if (badge.style) badge.style.display = "";
  }
  return badge;
}

function findTabButtons(root, tabId) {
  const matches = [];
  const sel = `[data-tab="${tabId}"]`;
  let candidates = [];
  if (typeof root.querySelectorAll === "function") {
    candidates = Array.from(root.querySelectorAll(sel));
  } else if (typeof root.body?.querySelectorAll === "function") {
    candidates = Array.from(root.body.querySelectorAll(sel));
  } else if (typeof root.all === "function") {
    candidates = root.all().filter((e) => e.matches?.(sel) || e.dataset?.tab === tabId || e.getAttribute?.("data-tab") === tabId);
  }
  for (const el of candidates) {
    const tag = (el.tagName || "").toUpperCase();
    if (tag === "BUTTON" || el.getAttribute?.("role") === "tab" || el.classList?.contains?.("tabs-btn") || el.classList?.contains?.("tab-btn")) {
      matches.push(el);
    }
  }
  return matches;
}

export function writeBadges(rootOrDoc, counts) {
  const doc = rootOrDoc.ownerDocument || rootOrDoc;
  const missionBtns = findTabButtons(rootOrDoc, "mission");
  for (const btn of missionBtns) {
    writeTabBadge(btn, counts.needs_you, doc);
  }

  const approvalsBtns = findTabButtons(rootOrDoc, "approvals");
  for (const btn of approvalsBtns) {
    writeTabBadge(btn, counts.approvals_pending, doc);
  }

  const machinesBtns = findTabButtons(rootOrDoc, "machines");
  for (const btn of machinesBtns) {
    writeTabBadge(btn, counts.machines_online, doc);
  }
}

export function renderSummary(summaryEl, counts, doc = summaryEl.ownerDocument) {
  if (!summaryEl) return;
  summaryEl.dataset.needsYou = String(counts.needs_you);
  summaryEl.dataset.approvalsPending = String(counts.approvals_pending);
  summaryEl.dataset.machinesOnline = String(counts.machines_online);
  summaryEl.dataset.machinesTotal = String(counts.machines_total);

  const itemNeeds = doc.createElement("span");
  itemNeeds.className = "summary-item summary-item-mission";
  itemNeeds.setAttribute("class", "summary-item summary-item-mission");
  itemNeeds.setAttribute("data-count", "mission");
  const numNeeds = doc.createElement("span");
  numNeeds.className = "count-num";
  numNeeds.setAttribute("class", "count-num");
  numNeeds.textContent = String(counts.needs_you);
  itemNeeds.append(numNeeds, ` needs you`);

  const sep1 = doc.createElement("span");
  sep1.className = "summary-sep";
  sep1.setAttribute("class", "summary-sep");
  sep1.textContent = " · ";

  const itemApprovals = doc.createElement("span");
  itemApprovals.className = "summary-item summary-item-approvals";
  itemApprovals.setAttribute("class", "summary-item summary-item-approvals");
  itemApprovals.setAttribute("data-count", "approvals");
  const numApprovals = doc.createElement("span");
  numApprovals.className = "count-num";
  numApprovals.setAttribute("class", "count-num");
  numApprovals.textContent = String(counts.approvals_pending);
  itemApprovals.append(numApprovals, ` pending approval${counts.approvals_pending === 1 ? "" : "s"}`);

  const sep2 = doc.createElement("span");
  sep2.className = "summary-sep";
  sep2.setAttribute("class", "summary-sep");
  sep2.textContent = " · ";

  const itemMachines = doc.createElement("span");
  itemMachines.className = "summary-item summary-item-machines";
  itemMachines.setAttribute("class", "summary-item summary-item-machines");
  itemMachines.setAttribute("data-count", "machines");
  const numMachines = doc.createElement("span");
  numMachines.className = "count-num";
  numMachines.setAttribute("class", "count-num");
  numMachines.textContent = String(counts.machines_online);
  itemMachines.append(numMachines, ` machine${counts.machines_online === 1 ? "" : "s"} online`);

  summaryEl.replaceChildren(itemNeeds, sep1, itemApprovals, sep2, itemMachines);
}

export function writeTopBarSummary(rootOrDoc, counts) {
  const doc = rootOrDoc.ownerDocument || rootOrDoc;
  let summaryEl = doc.getElementById?.("topbar-summary");
  if (!summaryEl) {
    if (typeof rootOrDoc.querySelector === "function") {
      summaryEl = rootOrDoc.querySelector("#topbar-summary") || rootOrDoc.querySelector(".topbar-summary");
    } else if (typeof rootOrDoc.body?.querySelector === "function") {
      summaryEl = rootOrDoc.body.querySelector("#topbar-summary") || rootOrDoc.body.querySelector(".topbar-summary");
    }
  }

  if (!summaryEl) {
    const container =
      doc.getElementById?.("stop-slot")?.parentNode ||
      (typeof rootOrDoc.querySelector === "function" ? rootOrDoc.querySelector(".topbar-controls") || rootOrDoc.querySelector(".topbar") : null) ||
      (typeof rootOrDoc.body?.querySelector === "function" ? rootOrDoc.body.querySelector(".topbar-controls") || rootOrDoc.body.querySelector(".topbar") : null);

    if (container) {
      summaryEl = doc.createElement("div");
      summaryEl.id = "topbar-summary";
      summaryEl.className = "topbar-summary counts-summary";
      summaryEl.setAttribute("id", "topbar-summary");
      summaryEl.setAttribute("class", "topbar-summary counts-summary");
      const stopSlot = doc.getElementById?.("stop-slot") || (container.querySelector ? container.querySelector("#stop-slot") : null);
      if (stopSlot && stopSlot.parentNode === container) {
        if (typeof container.insertBefore === "function") {
          container.insertBefore(summaryEl, stopSlot);
        } else {
          container.append(summaryEl);
        }
      } else {
        container.append(summaryEl);
      }
    }
  }

  if (summaryEl) {
    renderSummary(summaryEl, counts, doc);
  }
  return summaryEl;
}

export function writeCounts(rootOrDoc, counts) {
  writeBadges(rootOrDoc, counts);
  writeTopBarSummary(rootOrDoc, counts);
}

export function missionFromLocation(loc) {
  const q = new URLSearchParams(loc?.search || "").get("mission");
  if (q) return q;
  const m = /^\/mission\/([^/]+)\/?$/.exec(loc?.pathname || "");
  return m && m[1] !== "static" && m[1] !== "api" && !m[1].includes(".") ? decodeURIComponent(m[1]) : "";
}

export function getActiveMissionId(doc = typeof document !== "undefined" ? document : null) {
  const picker = doc?.getElementById?.("mission-picker");
  if (picker?.value) return picker.value;
  if (typeof window !== "undefined") {
    const locId = missionFromLocation(window.location);
    if (locId) return locId;
  }
  return "";
}

export async function fetchAnswers({ apiBase = API_BASE, missionId = "", fetch = globalThis.fetch } = {}) {
  const headers = { Accept: "application/json" };
  const kanbanPromise = missionId
    ? fetch(`${apiBase}/${encodeURIComponent(missionId)}/kanban`, { headers })
        .then((r) => (r.ok ? r.json() : null))
        .catch(() => null)
    : Promise.resolve(null);

  const approvalsPromise = fetch(`${apiBase}/approvals`, { headers })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  const machinesPromise = fetch(`${apiBase}/machines`, { headers })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  const [kanban, approvals, machines] = await Promise.all([kanbanPromise, approvalsPromise, machinesPromise]);
  return { kanban, approvals, machines };
}

export function createCountsController(opts = {}) {
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : null);
  const doFetch = opts.fetch ?? (typeof fetch !== "undefined" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(opts.EventSource);
  const apiBase = opts.apiBase ?? API_BASE;
  const intervalMs = opts.intervalMs ?? POLL_INTERVAL_MS;
  let closed = false;
  let timer = null;
  let es = null;
  let currentCounts = { needs_you: 0, approvals_pending: 0, machines_online: 0, machines_total: 0 };

  async function refresh() {
    if (closed || !doFetch) return currentCounts;
    const mid = opts.getMissionId ? opts.getMissionId() : opts.missionId ?? getActiveMissionId(doc);
    try {
      const answers = await fetchAnswers({ apiBase, missionId: mid, fetch: doFetch });
      currentCounts = computeCounts(answers);
      if (doc) writeCounts(doc, currentCounts);
      if (typeof opts.onCounts === "function") opts.onCounts(currentCounts);
    } catch {}
    return currentCounts;
  }

  if (opts.autoStart !== false) {
    void refresh();
    if (typeof setInterval !== "undefined") {
      timer = setInterval(() => {
        if (!closed) void refresh();
      }, intervalMs);
      timer?.unref?.();
    }
    if (ES) {
      try {
        es = new ES(`${apiBase}/stream`);
        es.addEventListener("kanban", () => {
          if (!closed) void refresh();
        });
      } catch {}
    }
  }

  return {
    refresh,
    getCounts: () => ({ ...currentCounts }),
    close() {
      closed = true;
      if (timer) clearInterval(timer);
      es?.close?.();
    },
  };
}

if (typeof document !== "undefined") {
  ensureCalmStylesheet(document);
  if (typeof window !== "undefined" && !document.dataset?.countsMounted) {
    if (document.dataset) document.dataset.countsMounted = "1";
    createCountsController({ doc: document });
  }
}
