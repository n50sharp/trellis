// Recommended-action card renderer (spec 012 T165).
// Specification references:
// - specs/012-trust-modes/spec.md scenario 2 & design decision 6
// - specs/012-trust-modes/tasks.md "HTTP shapes": POST /mission/api/<id>/recommendations/<rec_id>/<done|dismiss>
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

import { registerApprovalRenderer } from "./change-card.mjs";
import { bareMinionId, canvasHref } from "./chat.mjs";

const API_BASE = "/mission/api";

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

/** Derive the pure view model for a recommendation chat message. */
export function deriveRecommendCardModel(msg = {}, opts = {}) {
  const refs = msg.refs ?? {};
  const msgId = String(msg.msg_id ?? "");
  const recId = String(refs.rec_id || (msgId.startsWith("rec:") ? msgId.slice(4) : msgId));
  const missionId = String(opts.missionId ?? msg.mission_id ?? "");
  const minion = bareMinionId(refs.minion || msg.from || "overlord") || "overlord";
  const origin = String(refs.origin ?? msg.origin ?? "");
  const paneId = String(refs.pane_id ?? opts.paneId ?? opts.boardCtx?.minionPanes?.get?.(minion) ?? "");
  const canvasUrl = paneId ? canvasHref(paneId) : "";
  const actionText = String(msg.text ?? msg.action ?? "");
  const why = String(msg.why ?? refs.why ?? "");

  let state = "pending";
  let decisionText = "";
  const doneAct = Array.isArray(msg.actions) ? msg.actions.find((a) => a?.done) : null;
  if (doneAct?.done) {
    const raw = String(doneAct.done);
    if (/^dismiss/i.test(raw)) {
      state = "dismissed";
      decisionText = "Dismissed";
    } else {
      state = "done";
      decisionText = raw;
    }
  }

  return {
    recId,
    missionId,
    minion,
    origin,
    paneId,
    canvasUrl,
    actionText,
    why,
    state,
    isDecided: state !== "pending",
    decisionText,
  };
}

/** Create a recommendation card element and controller. */
export function createRecommendCard(doc, opts = {}) {
  ensureStylesheet(doc);
  const base = opts.apiBase ?? opts.api?.base ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const navigate =
    opts.navigate ??
    ((href) => {
      if (typeof window !== "undefined") window.location.assign(href);
    });

  let model = deriveRecommendCardModel(opts.msg, opts);

  const card = el(doc, "article", "card rec-card");
  card.dataset.recId = model.recId;
  card.dataset.state = model.state;

  const head = el(doc, "div", "rec-head");
  const minionEl = el(doc, "span", "rec-minion", model.minion);
  head.append(minionEl);
  if (model.origin) {
    head.append(el(doc, "span", "rec-origin", model.origin));
  }
  head.append(el(doc, "span", "rec-badge", "Recommended"));
  card.append(head);

  const actionEl = el(doc, "p", "rec-action-text", model.actionText);
  card.append(actionEl);

  const whyEl = model.why ? el(doc, "p", "rec-why", `Why: ${model.why}`) : null;
  if (whyEl) card.append(whyEl);

  const actionsBox = el(doc, "div", "rec-actions");
  const takeOverBtn = el(doc, "button", "btn rec-btn rec-take-over", "Take over");
  takeOverBtn.type = "button";
  if (model.canvasUrl) takeOverBtn.dataset.href = model.canvasUrl;
  takeOverBtn.disabled = !model.canvasUrl;

  const doneBtn = el(doc, "button", "btn rec-btn rec-done", "Mark done");
  doneBtn.type = "button";

  const dismissBtn = el(doc, "button", "btn rec-btn rec-dismiss", "Dismiss");
  dismissBtn.type = "button";

  const errEl = el(doc, "p", "rec-err");
  actionsBox.append(takeOverBtn, doneBtn, dismissBtn);

  const statusEl = el(doc, "p", "rec-status");
  card.append(actionsBox, statusEl, errEl);

  let busy = false;

  function syncView() {
    card.dataset.state = model.state;
    if (model.isDecided) {
      actionsBox.hidden = true;
      statusEl.hidden = false;
      statusEl.textContent = model.decisionText;
    } else {
      actionsBox.hidden = false;
      statusEl.hidden = true;
      statusEl.textContent = "";
    }
  }

  syncView();

  takeOverBtn.addEventListener("click", () => {
    if (!model.canvasUrl) return;
    if (typeof opts.onTakeOver === "function") {
      opts.onTakeOver(model.canvasUrl, model.paneId);
      return;
    }
    navigate(model.canvasUrl);
  });

  async function decide(outcome) {
    if (busy || model.isDecided) return;
    busy = true;
    errEl.textContent = "";
    doneBtn.disabled = true;
    dismissBtn.disabled = true;

    const actionPath = outcome === "done" ? "done" : "dismiss";
    const url = `${base}/${encodeURIComponent(model.missionId)}/recommendations/${encodeURIComponent(model.recId)}/${actionPath}`;
    const headers = { "Content-Type": "application/json" };
    if (opts.login) headers["Trellis-Login"] = opts.login;

    try {
      let resJson = null;
      if (doFetch) {
        const res = await doFetch(url, {
          method: "POST",
          headers,
          body: JSON.stringify({}),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          throw new Error(errData?.error?.message ?? errData?.message ?? `HTTP ${res.status}`);
        }
        resJson = await res.json().catch(() => null);
      }

      model = {
        ...model,
        state: outcome === "done" ? "done" : "dismissed",
        isDecided: true,
        decisionText:
          outcome === "done"
            ? `Done by ${resJson?.by || opts.login || "owner"}`
            : "Dismissed",
      };
      syncView();
      opts.onDecide?.(outcome, model);
    } catch (err) {
      busy = false;
      doneBtn.disabled = false;
      dismissBtn.disabled = false;
      errEl.textContent = err?.message ?? String(err);
    }
  }

  doneBtn.addEventListener("click", () => void decide("done"));
  dismissBtn.addEventListener("click", () => void decide("dismiss"));

  return {
    card,
    get model() {
      return model;
    },
    takeOverBtn,
    doneBtn,
    dismissBtn,
    statusEl,
    errEl,
    decide,
    update(nextMsg) {
      model = deriveRecommendCardModel(nextMsg, opts);
      syncView();
      return model;
    },
  };
}

/** Render a recommendation card into a container element. */
export function renderRecommendCard(container, opts = {}) {
  const doc = container?.ownerDocument ?? opts.doc;
  const instance = createRecommendCard(doc, opts);
  if (container) container.append(instance.card);
  return instance;
}

/** Register the recommendation card renderer on the chat approval renderer registry. */
export function registerRecommendCardRenderer(register = registerApprovalRenderer) {
  register((msg) => msg?.type === "recommendation", renderRecommendCard);
}

registerRecommendCardRenderer();
