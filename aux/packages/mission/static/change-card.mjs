// Change card (spec 011 T150: the approval card for a proposed change).
// Specification references:
// - specs/011-mission-changes-code/spec.md scenario 5 & design decision 6
// - specs/011-mission-changes-code/tasks.md "HTTP shapes": GET /mission/api/changes
// - Mockup S05-self-change-review.html and S41 two-tap approval pattern.
//
// Plain ES module, no build. All text goes in through textContent; this file never writes HTML strings.

const API_BASE = "/mission/api";

function el(doc, tag, cls, text) {
  const n = doc.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null && text !== "") n.textContent = String(text);
  return n;
}

function ensureStylesheet(doc) {
  const target = doc?.head ?? doc?.body;
  if (!target || typeof target.querySelector !== "function") return;
  if (target.querySelector('link[data-change-card-css="1"]')) return;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = new URL("./change-card.css", import.meta.url).href;
  link.setAttribute("data-change-card-css", "1");
  target.append(link);
}

const approvalRenderers = new Map();

/** Register a renderer for chat approval messages. Default pattern or prefix "change:". */
export function registerApprovalRenderer(prefixOrFilter, renderer) {
  approvalRenderers.set(prefixOrFilter, renderer);
}

/** Look up a renderer for a chat message. */
export function findApprovalRenderer(msg) {
  const reqId = msg?.refs?.request_id || "";
  for (const [key, renderer] of approvalRenderers.entries()) {
    if (typeof key === "function") {
      if (key(msg)) return renderer;
    } else if (typeof key === "string") {
      if (reqId.startsWith(key)) return renderer;
    }
  }
  return null;
}

/** Derive the pure data model for a change card from an approval message and change data. */
export function deriveChangeCardModel(msg = {}, changeOrChanges = null) {
  let change = null;
  const requestId = msg?.refs?.request_id || "";
  const proposalIdFromMsg = requestId.startsWith("change:") ? requestId.slice("change:".length) : requestId;

  if (changeOrChanges) {
    if (Array.isArray(changeOrChanges.changes)) {
      change =
        changeOrChanges.changes.find((c) => c && (c.proposal_id === proposalIdFromMsg || !proposalIdFromMsg)) ?? null;
    } else if (changeOrChanges.proposal_id || changeOrChanges.what || changeOrChanges.summary) {
      change = changeOrChanges;
    }
  }
  if (!change) {
    change = msg?.change ?? msg?.proposal ?? {};
  }

  const proposalId = change.proposal_id || proposalIdFromMsg || "";
  const what = change.what || msg.what || msg.reason || proposalId || "unspecified change";
  const sentence = `To do this I need to add ${what}; approve?`;
  const tier = change.tier || "T1";

  // Summary
  const summaryRaw = change.summary ?? {};
  let files = [];
  if (Array.isArray(summaryRaw.files)) {
    files = summaryRaw.files.map(String);
  } else if (summaryRaw.files) {
    files = [String(summaryRaw.files)];
  }
  const added = Number(summaryRaw.added ?? 0);
  const removed = Number(summaryRaw.removed ?? 0);
  const skillText = String(change.skill_text || change.skill || change.diff || change.text || "");
  const skillLines = skillText.split("\n");
  const skillPreview = skillLines.slice(0, 10).join("\n");

  // Gate result
  const gateRaw = change.gate ?? {};
  const gateResult =
    gateRaw.result === "pass" ? "pass" : gateRaw.result === "fail" ? "fail" : (gateRaw.result ?? "pass");
  const checks = Array.isArray(gateRaw.checks) ? gateRaw.checks : [];
  const failingChecks = checks.filter((c) => c && c.ok === false).map((c) => c.name || "unknown");
  const gatePassed = gateResult === "pass";

  let gateLine = "pass";
  if (!gatePassed) {
    gateLine = failingChecks.length > 0 ? failingChecks.join(", ") : "failed";
  }

  // State & Decisions
  let state = change.state || "pending";
  if (msg?.actions) {
    const doneAction = msg.actions.find((a) => a?.done);
    if (doneAction) {
      const lower = doneAction.done.toLowerCase();
      if (lower.includes("approved") || lower.includes("approve")) state = "approved";
      else if (
        lower.includes("denied") ||
        lower.includes("rejected") ||
        lower.includes("deny") ||
        lower.includes("reject")
      ) {
        state = "rejected";
      }
    }
  }

  const isApproved = state === "approved";
  const isRejected = state === "rejected" || state === "denied";
  const isDecided = isApproved || isRejected;

  let decidedBy = change.decided_by || "";
  if (!decidedBy && isApproved && msg?.actions) {
    const act = msg.actions.find((a) => a?.done && /by\s+(\S+)/i.test(a.done));
    if (act) {
      const m = /by\s+(\S+)/i.exec(act.done);
      if (m) decidedBy = m[1];
    }
  }

  let note = change.note || "";
  let decisionText = "";
  if (isApproved) {
    decisionText = `Approved by ${decidedBy || "owner"}`;
  } else if (isRejected) {
    decisionText = note ? `Rejected: ${note}` : "Rejected";
  }

  // Rollout
  const rollout = change.rollout ?? null;
  let rolloutLine = "";
  if (rollout && typeof rollout.minions_updated === "number") {
    rolloutLine = `${rollout.minions_updated} minions updated`;
  }

  return {
    proposalId,
    what,
    sentence,
    tier,
    summary: {
      files,
      added,
      removed,
      diffLines: `+${added} / -${removed}`,
      skillText,
      skillPreview,
    },
    gate: {
      result: gateResult,
      passed: gatePassed,
      checks,
      failingChecks,
      gateLine,
    },
    state,
    isDecided,
    isApproved,
    isRejected,
    decidedBy,
    note,
    decisionText,
    rollout,
    rolloutLine,
  };
}

/**
 * Create a change card element and controller.
 */
export function createChangeCard(doc, opts = {}) {
  ensureStylesheet(doc);
  const base = opts.apiBase ?? opts.api?.base ?? API_BASE;
  const doFetch = opts.fetch ?? (typeof fetch === "function" ? fetch.bind(globalThis) : null);
  const missionId = opts.missionId ?? opts.msg?.mission_id ?? "default";
  const msgId = opts.msg?.msg_id ?? "";

  let currentModel = deriveChangeCardModel(opts.msg, opts.change ?? opts.changes);

  const card = el(doc, "article", "card change-card");
  card.dataset.requestId = opts.msg?.refs?.request_id ?? `change:${currentModel.proposalId}`;
  card.dataset.proposalId = currentModel.proposalId;
  card.dataset.state = currentModel.state;

  // Header: tier chip + sentence
  const head = el(doc, "div", "change-card-head");
  const tierChip = el(doc, "span", `change-tier tier-${currentModel.tier.toLowerCase()}`, currentModel.tier);
  const sentenceEl = el(doc, "p", "change-sentence", currentModel.sentence);
  head.append(tierChip, sentenceEl);
  card.append(head);

  // Diff summary: short list
  const diffBox = el(doc, "div", "change-diff-summary");
  const diffList = el(doc, "ul", "change-diff-list");

  // Files item
  const filesItem = el(doc, "li", "change-diff-item change-files-item");
  const filesLabel = el(doc, "span", "change-item-label", "Files: ");
  const filesVal = el(
    doc,
    "span",
    "change-files-val",
    currentModel.summary.files.length > 0 ? currentModel.summary.files.join(", ") : "none"
  );
  filesItem.append(filesLabel, filesVal);
  diffList.append(filesItem);

  // Lines item (+/- lines)
  const linesItem = el(doc, "li", "change-diff-item change-lines-item");
  const linesLabel = el(doc, "span", "change-item-label", "Lines: ");
  const addSpan = el(doc, "span", "change-diff-add", `+${currentModel.summary.added}`);
  const sepSpan = el(doc, "span", "change-diff-sep", " / ");
  const delSpan = el(doc, "span", "change-diff-del", `-${currentModel.summary.removed}`);
  linesItem.append(linesLabel, addSpan, sepSpan, delSpan);
  diffList.append(linesItem);

  diffBox.append(diffList);

  // First lines of skill text in a collapsed block
  if (currentModel.summary.skillText) {
    const details = el(doc, "details", "change-skill-collapsed");
    const summary = el(doc, "summary", "change-skill-summary", "Skill text preview");
    const pre = el(doc, "pre", "change-skill-preview", currentModel.summary.skillPreview);
    details.append(summary, pre);
    diffBox.append(details);
  }
  card.append(diffBox);

  // Gate result as one line: pass, or failing check names in grey/red accent
  const gateRow = el(doc, "div", "change-gate-row");
  const gateLabel = el(doc, "span", "change-gate-label", "Gate: ");
  const gateStatus = el(
    doc,
    "span",
    `change-gate-status ${currentModel.gate.passed ? "gate-pass" : "gate-fail"}`,
    currentModel.gate.passed ? "pass" : currentModel.gate.gateLine
  );
  gateRow.append(gateLabel, gateStatus);
  card.append(gateRow);

  // Decisions / Actions
  const actionsBox = el(doc, "div", "change-actions");
  const decidedBox = el(doc, "div", "change-decided");
  const decisionStatus = el(doc, "p", "change-decision-status");
  const rolloutEl = el(doc, "p", "change-rollout");
  decidedBox.append(decisionStatus, rolloutEl);

  const noteInput = el(doc, "input", "change-note-input");
  noteInput.type = "text";
  noteInput.placeholder = "Optional note for reject";
  noteInput.setAttribute("aria-label", "Optional note for reject");

  const approveBtn = el(doc, "button", "btn change-approve", "Approve");
  approveBtn.type = "button";
  const rejectBtn = el(doc, "button", "btn change-reject", "Reject");
  rejectBtn.type = "button";
  const errEl = el(doc, "p", "change-err");

  actionsBox.append(noteInput, approveBtn, rejectBtn, errEl);
  card.append(actionsBox, decidedBox);

  let armed = null; // null | "approve" | "reject"
  let busy = false;

  function disarm() {
    armed = null;
    approveBtn.textContent = "Approve";
    rejectBtn.textContent = "Reject";
    approveBtn.classList.remove("confirming");
    rejectBtn.classList.remove("confirming");
  }

  function updateDecidedView(model) {
    card.dataset.state = model.state;
    if (model.isDecided) {
      actionsBox.hidden = true;
      decidedBox.hidden = false;
      decisionStatus.textContent = model.decisionText;
      if (model.rolloutLine) {
        rolloutEl.textContent = model.rolloutLine;
        rolloutEl.hidden = false;
      } else {
        rolloutEl.textContent = "";
        rolloutEl.hidden = true;
      }
    } else {
      actionsBox.hidden = false;
      decidedBox.hidden = true;
    }
  }

  updateDecidedView(currentModel);

  async function decide(action) {
    if (busy || currentModel.isDecided) return;

    if (armed !== action) {
      disarm();
      armed = action;
      if (action === "approve") {
        approveBtn.textContent = "Confirm approve";
        approveBtn.classList.add("confirming");
      } else {
        rejectBtn.textContent = "Confirm reject";
        rejectBtn.classList.add("confirming");
      }
      return;
    }

    // Two taps confirmed
    busy = true;
    errEl.textContent = "";
    approveBtn.disabled = true;
    rejectBtn.disabled = true;

    // HTTP POST /mission/api/<mission>/chat/<msg_id>/<approve|deny>
    const httpAction = action === "approve" ? "approve" : "deny";
    const url = `${base}/${encodeURIComponent(missionId)}/chat/${encodeURIComponent(msgId)}/${httpAction}`;
    const rawNote = noteInput.value ?? noteInput.getAttribute?.("value") ?? "";
    const noteVal = typeof rawNote === "string" ? rawNote.trim() : "";
    const bodyPayload = {};
    if (noteVal) bodyPayload.note = noteVal;

    try {
      let resJson = null;
      if (doFetch) {
        const res = await doFetch(url, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(bodyPayload),
        });
        if (!res.ok) {
          const errData = await res.json().catch(() => null);
          throw new Error(errData?.error?.message ?? errData?.message ?? `HTTP ${res.status}`);
        }
        resJson = await res.json().catch(() => null);
      }

      currentModel.state = action === "approve" ? "approved" : "rejected";
      currentModel.isDecided = true;
      currentModel.isApproved = action === "approve";
      currentModel.isRejected = action === "reject";
      if (noteVal) currentModel.note = noteVal;
      if (action === "approve") {
        const who = resJson?.decided_by || resJson?.approver || currentModel.decidedBy || "owner";
        currentModel.decidedBy = who;
        currentModel.decisionText = `Approved by ${who}`;
      } else {
        currentModel.decisionText = noteVal ? `Rejected: ${noteVal}` : "Rejected";
      }

      // Refresh rollout info from GET /mission/api/changes if available
      if (doFetch && missionId) {
        try {
          const chRes = await doFetch(`${base}/changes?mission_id=${encodeURIComponent(missionId)}&state=all`);
          if (chRes && chRes.ok) {
            const chData = await chRes.json();
            if (chData && Array.isArray(chData.changes)) {
              const updated = chData.changes.find((c) => c && c.proposal_id === currentModel.proposalId);
              if (updated) {
                currentModel = deriveChangeCardModel(opts.msg, updated);
              }
            }
          }
        } catch (_) {
          // ignore refresh error
        }
      }

      disarm();
      updateDecidedView(currentModel);
      opts.onDecide?.(action, { note: noteVal, model: currentModel });
    } catch (err) {
      busy = false;
      disarm();
      approveBtn.disabled = false;
      rejectBtn.disabled = false;
      errEl.textContent = err?.message ?? String(err);
    }
  }

  approveBtn.addEventListener("click", () => void decide("approve"));
  rejectBtn.addEventListener("click", () => void decide("reject"));

  return {
    card,
    get model() {
      return currentModel;
    },
    approveBtn,
    rejectBtn,
    noteInput,
    errEl,
    disarm,
    decide,
    refreshModel(newChange) {
      currentModel = deriveChangeCardModel(opts.msg, newChange);
      updateDecidedView(currentModel);
      return currentModel;
    },
  };
}

/**
 * Render a change card into a container element.
 */
export function renderChangeCard(container, opts = {}) {
  const doc = container?.ownerDocument ?? opts.doc;
  const instance = createChangeCard(doc, opts);
  if (container) {
    container.append(instance.card);
  }
  return instance;
}

/** Register the change card renderer for chat messages. */
export function registerChangeCardRenderer(register = registerApprovalRenderer) {
  register("change:", renderChangeCard);
}

// Automatically register for chat approval messages whose request_id starts with "change:"
registerChangeCardRenderer();
