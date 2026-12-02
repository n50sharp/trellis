// Approvals tab for /mission/ page and overlord side panel (T126, mockup S41-approvals).
// Specification references:
// - specs/010-ops-setup/spec.md scenario 4 & design decision 4 (countdown, two-tap decide, expired shown as expired)
// - specs/010-ops-setup/tasks.md "HTTP shapes": GET /mission/api/approvals?state=pending|all
// - Replaces the "approvals" placeholder on surfaces: page, overlord_panel.
//
// Plain ES module, no build. All text goes in through textContent; never writes HTML strings.

import { parseStreamEvent } from "./chat.mjs";
import "./tabs-builtin.mjs";
import { replaceTab as sharedReplaceTab } from "./tabs.mjs";
import { pageEventSource } from "./shared-es.mjs";

const API_BASE = "/mission/api";
const RECENT_LIMIT = 10;

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.querySelector !== "function") return;
  if (doc.querySelector('link[data-approvals-css="1"]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./approvals.css", import.meta.url).href;
  link.setAttribute("data-approvals-css", "1");
  doc.head.append(link);
}

export function riskInfo(risk) {
  const low = String(risk ?? "").trim().toLowerCase();
  if (low === "high" || low === "hi") return { level: "high", bars: 4, label: "High risk" };
  if (low === "medium" || low === "med") return { level: "medium", bars: 3, label: "Medium risk" };
  if (low === "low") return { level: "low", bars: 1, label: "Low risk" };
  return { level: "medium", bars: 2, label: risk ? String(risk) : "Unknown risk" };
}

export function formatCountdown(expiresAt, nowMs) {
  const expMs = expiresAt ? Date.parse(expiresAt) : NaN;
  if (!Number.isFinite(expMs)) return { expired: false, text: "No expiry set", urgent: false };
  const diffMs = expMs - nowMs;
  if (diffMs <= 0) return { expired: true, text: "Expired - not approved", urgent: false };
  const totalSec = Math.ceil(diffMs / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  const hrs = Math.floor(mins / 60);
  let span;
  if (hrs > 0) {
    const remM = mins % 60;
    span = remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
  } else if (mins > 0) {
    span = `${mins}m ${secs}s`;
  } else {
    span = `${secs}s`;
  }
  return { expired: false, text: `Expires in ${span}`, urgent: totalSec <= 30 };
}

export function splitApprovals(rows, nowMs) {
  const pending = [];
  const recent = [];
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r) continue;
    const expMs = r.expires_at ? Date.parse(r.expires_at) : NaN;
    const isExpired = r.state === "expired" || (r.state === "pending" && Number.isFinite(expMs) && nowMs >= expMs);
    if (r.state === "pending" && !isExpired) {
      pending.push(r);
    } else {
      recent.push(isExpired && r.state === "pending" ? { ...r, state: "expired" } : r);
    }
  }
  return { pending, recent: recent.slice(0, RECENT_LIMIT) };
}

function buildRiskMeter(doc, risk) {
  const info = riskInfo(risk);
  const row = el(doc, "div", "ap-meter-row");
  const meter = el(doc, "span", "ap-meter");
  meter.setAttribute("role", "img");
  meter.setAttribute("aria-label", `Risk level: ${info.bars} of 5 — ${info.label}`);
  for (let i = 0; i < 5; i++) {
    meter.append(el(doc, "i", i < info.bars ? `ap-meter-bar risk-${info.level}` : "ap-meter-bar"));
  }
  const lbl = el(doc, "span", `ap-risk-label risk-${info.level}`, info.label);
  row.append(meter, lbl);
  return row;
}

function outcomeText(row) {
  if (row.state === "expired") return "Expired - not approved";
  const verb = row.state === "denied" ? "Denied" : "Approved";
  return row.decided_by ? `${verb} by ${row.decided_by}` : verb;
}

/** Render the Approvals tab for `page` or `overlord_panel`. Never renders total counts (T132 owns counts). */
export function renderApprovals(container, ctx = {}) {
  const doc = container.ownerDocument;
  ensureStylesheet(doc);

  const base = ctx.apiBase ?? ctx.api?.base ?? API_BASE;
  const doFetch = ctx.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const ES = pageEventSource(ctx.EventSource);
  const now = ctx.now ?? (() => Date.now());
  const setTimer = ctx.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms));
  const clearTimer = ctx.clearInterval ?? ((id) => globalThis.clearInterval(id));

  const surfaceCls = ctx.surface ? ` ap-surface-${ctx.surface}` : "";
  const root = el(doc, "div", `ap-root${surfaceCls}`);

  const head = el(doc, "div", "ap-head");
  head.append(el(doc, "h2", "ap-heading", "Approvals"));
  head.append(el(doc, "p", "ap-sub", "Each card says what will run, who asked, risk, and time left. Two taps to decide."));

  const pendingTitle = el(doc, "h3", "ap-sec-title", "Waiting on you");
  const pendingGrid = el(doc, "div", "ap-grid ap-pending");

  const recentTitle = el(doc, "h3", "ap-sec-title", "Recent");
  const recentList = el(doc, "div", "ap-recent");

  root.append(head, pendingTitle, pendingGrid, recentTitle, recentList);
  container.replaceChildren(root);

  let rows = Array.isArray(ctx.approvals) ? ctx.approvals.map((r) => ({ ...r })) : [];
  let cardEntries = [];
  let closed = false;

  function renderCard(row, isRecent) {
    const card = el(doc, "article", "card ap-card");
    card.dataset.requestId = row.request_id;
    card.dataset.state = row.state;

    const what = row.what || row.reason || row.request_id;
    card.append(el(doc, "h4", "ap-what", what));
    card.append(buildRiskMeter(doc, row.risk));

    if (row.reason && row.reason !== what) {
      card.append(el(doc, "p", "ap-why", `Why: ${row.reason}`));
    }

    const whoParts = [`Asked by ${row.minion || "overlord"}`, `mission ${row.mission_id}`];
    if (row.task_id) whoParts.push(`task ${row.task_id}`);
    card.append(el(doc, "p", "ap-who", whoParts.join(" · ")));

    const countdownEl = el(doc, "p", "ap-countdown");
    card.append(countdownEl);

    if (isRecent || row.state !== "pending") {
      if (row.state === "expired") {
        card.classList.add("expired");
        countdownEl.textContent = "Expired - not approved";
      } else {
        card.classList.add("decided");
        if (row.state === "denied") card.classList.add("ap-denied");
        countdownEl.textContent = outcomeText(row);
      }
      return { card, row, countdownEl, approveBtn: null, denyBtn: null, disarm: () => {} };
    }

    const actions = el(doc, "div", "ap-actions");
    const approveBtn = el(doc, "button", "btn ap-approve", "Approve");
    approveBtn.type = "button";
    const denyBtn = el(doc, "button", "btn ap-deny", "Deny");
    denyBtn.type = "button";
    const errEl = el(doc, "p", "ap-err");
    actions.append(approveBtn, denyBtn);
    card.append(actions, errEl);

    let armed = null; // null | "approve" | "deny"
    let busy = false;

    function disarm() {
      armed = null;
      approveBtn.textContent = "Approve";
      denyBtn.textContent = "Deny";
      approveBtn.classList.remove("confirming");
      denyBtn.classList.remove("confirming");
    }

    function markExpired() {
      if (row.state === "expired") return;
      row.state = "expired";
      card.dataset.state = "expired";
      card.classList.add("expired");
      countdownEl.classList.remove("urgent");
      countdownEl.textContent = "Expired - not approved";
      disarm();
      approveBtn.disabled = true;
      denyBtn.disabled = true;
      if (card.parentNode === pendingGrid) {
        recentList.append(card);
        syncEmptyStates();
      }
    }

    async function decide(action) {
      if (busy || row.state !== "pending") return;
      const cd = formatCountdown(row.expires_at, now());
      if (cd.expired) {
        markExpired();
        return;
      }
      if (armed !== action) {
        disarm();
        armed = action;
        if (action === "approve") {
          approveBtn.textContent = "Confirm approve";
          approveBtn.classList.add("confirming");
        } else {
          denyBtn.textContent = "Confirm deny";
          denyBtn.classList.add("confirming");
        }
        return;
      }

      if (!doFetch) return;
      busy = true;
      errEl.textContent = "";
      approveBtn.disabled = true;
      denyBtn.disabled = true;
      const url = `${base}/${encodeURIComponent(row.mission_id)}/chat/${encodeURIComponent(row.msg_id)}/${action}`;
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{}",
        });
        if (!res.ok) {
          const err = await res.json().catch(() => null);
          throw new Error(err?.error?.message ?? err?.message ?? `HTTP ${res.status}`);
        }
        row.state = action === "approve" ? "approved" : "denied";
        disarm();
        draw();
        void refresh();
      } catch (err) {
        busy = false;
        disarm();
        if (row.state === "pending") {
          approveBtn.disabled = false;
          denyBtn.disabled = false;
        }
        errEl.textContent = err?.message ?? String(err);
      }
    }

    approveBtn.addEventListener("click", () => void decide("approve"));
    denyBtn.addEventListener("click", () => void decide("deny"));

    const entry = { card, row, countdownEl, approveBtn, denyBtn, disarm, markExpired };
    updateEntryCountdown(entry, now());
    return entry;
  }

  function updateEntryCountdown(entry, nowMs) {
    if (entry.row.state !== "pending") return;
    const cd = formatCountdown(entry.row.expires_at, nowMs);
    if (cd.expired) {
      entry.markExpired?.();
      return;
    }
    entry.countdownEl.textContent = cd.text;
    entry.countdownEl.classList.toggle("urgent", cd.urgent);
  }

  function syncEmptyStates() {
    const hasPendingCards = pendingGrid.children.some((c) => c.classList.contains("ap-card"));
    if (!hasPendingCards && !pendingGrid.querySelector(".ap-empty")) {
      pendingGrid.replaceChildren(el(doc, "p", "ap-empty", "No pending approvals."));
    } else if (hasPendingCards) {
      for (const c of [...pendingGrid.children]) {
        if (c.classList.contains("ap-empty")) c.remove();
      }
    }
    const hasRecentCards = recentList.children.some((c) => c.classList.contains("ap-card"));
    if (!hasRecentCards && !recentList.querySelector(".ap-empty")) {
      recentList.replaceChildren(el(doc, "p", "ap-empty", "No recent decisions."));
    } else if (hasRecentCards) {
      for (const c of [...recentList.children]) {
        if (c.classList.contains("ap-empty")) c.remove();
      }
    }
  }

  function draw() {
    const nowMs = now();
    const { pending, recent } = splitApprovals(rows, nowMs);
    cardEntries = [];

    const pCards = pending.map((r) => {
      const entry = renderCard(r, false);
      cardEntries.push(entry);
      return entry.card;
    });
    pendingGrid.replaceChildren(...pCards);

    const rCards = recent.map((r) => {
      const entry = renderCard(r, true);
      cardEntries.push(entry);
      return entry.card;
    });
    recentList.replaceChildren(...rCards);
    syncEmptyStates();
  }

  function tick() {
    if (closed) return;
    if (typeof root.isConnected === "boolean" && !root.isConnected) {
      close();
      return;
    }
    const nowMs = now();
    for (const entry of cardEntries) {
      updateEntryCountdown(entry, nowMs);
    }
  }

  async function refresh() {
    if (closed || !doFetch) return;
    try {
      const res = await doFetch(`${base}/approvals?state=all`, { headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      rows = Array.isArray(data?.approvals) ? data.approvals : [];
      draw();
    } catch (err) {
      pendingGrid.replaceChildren(el(doc, "p", "ap-err", `Approvals unavailable: ${err?.message ?? err}`));
    }
  }

  const timerId = setTimer(tick, 1000);
  timerId?.unref?.();

  let es = null;
  if (ES) {
    es = new ES(`${base}/stream`);
    es.addEventListener("chat", (ev) => {
      if (closed) return;
      parseStreamEvent(ev);
      void refresh();
    });
  }

  function close() {
    closed = true;
    clearTimer(timerId);
    es?.close?.();
  }

  draw();
  if (!Array.isArray(ctx.approvals)) {
    void refresh();
  }

  return { refresh, tick, close };
}

export function registerApprovalsTab(replace = sharedReplaceTab) {
  replace({ id: "approvals", render: renderApprovals });
}

registerApprovalsTab();
