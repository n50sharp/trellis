// Order card renderer: one tap confirms every pending row of a multi-console order (spec 012 T165).
// Specification references:
// - specs/012-trust-modes/spec.md scenario 3 & design decision 6
// - specs/012-trust-modes/tasks.md "HTTP shapes": POST /canvas/approvals/<request_id> {decision: "approve"|"deny", node}
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { registerApprovalRenderer } from "./change-card.mjs";
import { formatCountdown } from "./tabs-approvals.mjs";

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function ensureStylesheet(doc) {
  if (!doc?.head || typeof doc.createElement !== "function") return;
  if (doc.querySelector?.('link[data-trust-cards-css="1"]')) return;
  const href = import.meta?.url ? new URL("./trust-cards.css", import.meta.url).href : "/mission/static/trust-cards.css";
  if (!href.startsWith("http:") && !href.startsWith("https:") && !href.startsWith("/")) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = href;
  link.setAttribute("data-trust-cards-css", "1");
  doc.head.append(link);
}

function deriveRowModel(rawRow, nowMs) {
  const requestId = String(rawRow?.request_id ?? "");
  const minion = String(rawRow?.minion || rawRow?.node || "overlord");
  const node = String(rawRow?.node || rawRow?.minion || minion);
  const what = String(rawRow?.what || requestId);
  const irreversibleClass = String(rawRow?.irreversible_class ?? "");
  const showIrrevChip = Boolean(irreversibleClass && irreversibleClass !== "none");

  const cd = formatCountdown(rawRow?.expires_at, nowMs);
  const rawState = String(rawRow?.state ?? "pending");
  const isExpired = rawState === "expired" || (rawState === "pending" && cd.expired);
  const state = isExpired ? "expired" : rawState;

  let timeLeftText;
  if (state === "expired") timeLeftText = "Expired";
  else if (state === "approved") timeLeftText = "Approved";
  else if (state === "denied") timeLeftText = "Denied";
  else timeLeftText = cd.text;

  return {
    requestId,
    node,
    minion,
    what,
    irreversibleClass,
    showIrrevChip,
    expiresAt: String(rawRow?.expires_at ?? ""),
    state,
    isPending: state === "pending",
    isExpired,
    timeLeftText,
  };
}

/** Derive the pure view model for an order:<mission>:<n> approval card. */
export function deriveOrderCardModel(msg = {}, nowMs = Date.now()) {
  const rawRows = Array.isArray(msg.rows) ? msg.rows : [];
  const rows = rawRows.map((r) => deriveRowModel(r, nowMs));
  const pendingRows = rows.filter((r) => r.isPending);
  const countScope = pendingRows.length > 0 ? pendingRows : rows;
  const n = pendingRows.length;
  const m = new Set(countScope.map((r) => r.node || r.minion).filter(Boolean)).size;
  const title = `Confirm ${n} action${n === 1 ? "" : "s"} on ${m} console${m === 1 ? "" : "s"}`;

  let statusText = "";
  if (rows.length > 0 && pendingRows.length === 0) {
    statusText = rows.every((r) => r.isExpired) ? "Expired" : "Decided";
  }

  return {
    requestId: String(msg.refs?.request_id ?? msg.msg_id ?? ""),
    rows,
    pendingCount: n,
    consoleCount: m,
    title,
    isDecided: rows.length > 0 && pendingRows.length === 0,
    statusText,
  };
}

/** Create an order confirmation card element and controller. */
export function createOrderCard(doc, opts = {}) {
  ensureStylesheet(doc);
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const now = opts.now ?? (() => Date.now());
  const setTimer = opts.setInterval ?? null;
  const clearTimer = opts.clearInterval ?? ((id) => globalThis.clearInterval(id));

  let currentMsg = opts.msg ?? {};
  let model = deriveOrderCardModel(currentMsg, now());

  const card = el(doc, "article", "card order-card");
  card.dataset.requestId = model.requestId;

  const head = el(doc, "div", "order-head");
  const titleEl = el(doc, "h4", "order-title", model.title);
  head.append(titleEl);
  card.append(head);

  const listEl = el(doc, "ul", "order-rows");
  card.append(listEl);

  const actionsBox = el(doc, "div", "order-actions");
  const confirmAllBtn = el(doc, "button", "btn order-confirm-all", "Confirm all");
  confirmAllBtn.type = "button";
  actionsBox.append(confirmAllBtn);

  const statusEl = el(doc, "p", "order-status");
  const errEl = el(doc, "p", "order-err");
  card.append(actionsBox, statusEl, errEl);

  let busy = false;
  let timerId = null;

  async function postDecision(row, decision) {
    const url = `/canvas/approvals/${encodeURIComponent(row.requestId)}`;
    const body = JSON.stringify({ decision, node: row.node });
    if (doFetch) {
      const res = await doFetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body,
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error?.message ?? errData?.message ?? `HTTP ${res.status}`);
      }
    }
    const target = (currentMsg.rows ?? []).find((r) => r && r.request_id === row.requestId);
    if (target) target.state = decision === "approve" ? "approved" : "denied";
  }

  function renderRows() {
    model = deriveOrderCardModel(currentMsg, now());
    titleEl.textContent = model.title;
    card.dataset.state = model.isDecided ? "decided" : "pending";

    const items = [];
    for (const row of model.rows) {
      const li = el(doc, "li", "order-row");
      li.dataset.requestId = row.requestId;
      li.dataset.state = row.state;

      li.append(el(doc, "span", "order-row-minion", row.minion));
      li.append(el(doc, "span", "order-row-what", row.what));

      if (row.showIrrevChip) {
        li.append(el(doc, "span", "order-irrev-chip", row.irreversibleClass));
      }

      const timeEl = el(doc, "span", `order-row-time${row.isExpired ? " is-expired" : ""}`, row.timeLeftText);
      li.append(timeEl);

      const denyBtn = el(doc, "button", "order-row-deny", "Deny");
      denyBtn.type = "button";
      denyBtn.disabled = busy || !row.isPending;
      denyBtn.addEventListener("click", () => void denyRow(row));
      li.append(denyBtn);

      items.push(li);
    }
    listEl.replaceChildren(...items);

    confirmAllBtn.disabled = busy || model.pendingCount === 0;
    actionsBox.hidden = model.isDecided;
    statusEl.hidden = !model.isDecided;
    statusEl.textContent = model.statusText;
  }

  async function denyRow(row) {
    if (busy || !row.isPending) return;
    busy = true;
    errEl.textContent = "";
    renderRows();
    try {
      await postDecision(row, "deny");
    } catch (err) {
      errEl.textContent = err?.message ?? String(err);
    } finally {
      busy = false;
      renderRows();
    }
  }

  async function confirmAll() {
    if (busy) return;
    model = deriveOrderCardModel(currentMsg, now());
    const targets = model.rows.filter((r) => r.isPending && !r.isExpired);
    if (targets.length === 0) return;

    busy = true;
    errEl.textContent = "";
    renderRows();
    try {
      for (const row of targets) {
        await postDecision(row, "approve");
      }
    } catch (err) {
      errEl.textContent = err?.message ?? String(err);
    } finally {
      busy = false;
      renderRows();
    }
  }

  confirmAllBtn.addEventListener("click", () => void confirmAll());
  renderRows();

  if (typeof setTimer === "function") {
    timerId = setTimer(() => {
      if (!model.isDecided) renderRows();
    }, 1000);
  }

  return {
    card,
    get model() {
      return model;
    },
    titleEl,
    confirmAllBtn,
    statusEl,
    errEl,
    confirmAll,
    denyRow,
    update(nextMsg) {
      currentMsg = nextMsg ?? currentMsg;
      renderRows();
      return model;
    },
    destroy() {
      if (timerId !== null) {
        clearTimer(timerId);
        timerId = null;
      }
    },
  };
}

/** Render an order card into a container element. */
export function renderOrderCard(container, opts = {}) {
  const doc = container?.ownerDocument ?? opts.doc;
  const instance = createOrderCard(doc, opts);
  if (container) container.append(instance.card);
  return instance;
}

/** Register the order card renderer for chat approval messages prefixed with "order:". */
export function registerOrderCardRenderer(register = registerApprovalRenderer) {
  register("order:", renderOrderCard);
}

registerOrderCardRenderer();
