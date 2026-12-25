// Trellis App Canvas frontend (specs/008-app-control-slice design decisions 4, 5, 11;
// docs/spec/05-design.md sections 10.2-10.7).
// Plain ES module, no build step, no framework. Every DOM text write uses textContent;
// every canvas text write uses fillText.

import { parseFrameStream } from "./lib/stream-parser.mjs";
import { OverlayScheduler } from "./lib/overlay-scheduler.mjs";
import { formatStepText, StepListModel } from "./lib/step-list.mjs";
import { canvasToCss, cdpMods, InputBatcher, mouseButton } from "./lib/input-batcher.mjs";
import { chooseEmbedPane, parseEmbed } from "./lib/embed.mjs";
import { applyNavItem, mountNavError, navErrorOf } from "./lib/nav-error.mjs";
import { createViewGate, isViewable } from "./lib/view-gate.mjs";
import { closedMessage, isClosedAnswer, isClosedItem, mountClosedNote } from "./lib/closed-note.mjs";
import { createLearnTap } from "./lib/learn-tap.mjs";

const BASE_PREFIX = window.location.pathname.startsWith("/canvas") ? "/canvas" : "";
const embedOpts = parseEmbed(window.location?.search ?? "");
const APPROVAL_DEFAULT_TTL_MS = 120_000;
const LEASE_TIMEOUT_MS = 5_000;

const el = {
  panePicker: document.getElementById("pane-picker"),
  refreshPanesBtn: document.getElementById("refresh-panes-btn"),
  ownerLogin: document.getElementById("owner-login"),
  streamStatus: document.getElementById("stream-status"),
  leaseState: document.getElementById("lease-state"),
  leaseHolder: document.getElementById("lease-holder"),
  inputModeBadge: document.getElementById("input-mode-badge"),
  canvasPane: document.getElementById("canvas-pane"),
  canvasStage: document.getElementById("canvas-stage"),
  leaseControls: document.getElementById("lease-controls"),
  frameCanvas: document.getElementById("frame-canvas"),
  overlayCanvas: document.getElementById("overlay-canvas"),
  canvasEmpty: document.getElementById("canvas-empty"),
  taskTitle: document.getElementById("task-title"),
  taskOrigin: document.getElementById("task-origin"),
  stepCount: document.getElementById("step-count"),
  btnTakeOver: document.getElementById("btn-take-over"),
  btnPause: document.getElementById("btn-pause"),
  btnResume: document.getElementById("btn-resume"),
  handbackNote: document.getElementById("handback-note"),
  btnHandBack: document.getElementById("btn-hand-back"),
  leaseFeedback: document.getElementById("lease-feedback"),
  approvalCard: document.getElementById("approval-card"),
  approvalWhat: document.getElementById("approval-what"),
  approvalClass: document.getElementById("approval-class"),
  approvalLabel: document.getElementById("approval-label"),
  approvalOrigin: document.getElementById("approval-origin"),
  approvalExpiry: document.getElementById("approval-expiry"),
  btnApprove: document.getElementById("btn-approve"),
  btnDeny: document.getElementById("btn-deny"),
  stepsList: document.getElementById("steps-list"),
  chatFeed: document.getElementById("chat-feed"),
};

const frameCtx = el.frameCanvas.getContext("2d");
const overlayCtx = el.overlayCanvas.getContext("2d");

const scheduler = new OverlayScheduler();
const stepModel = new StepListModel();

const state = {
  ownerLogin: "",
  panes: [],
  selectedNode: "",
  selectedPane: "",
  lease: { state: "agent", holder: "agent", lease_id: null },
  pausedFrom: null,
  frameMeta: { w: 1280, h: 720, css_w: 1280, css_h: 720, t_ms: 0 },
  currentBitmap: null,
  decodeSeq: 0,
  withheldReason: null,
  currentOrigin: "",
  currentTitle: "",
  pendingApproval: null,
  streamAbort: null,
  rafId: null,
  seenFeedIds: new Set(),
};

const inputBatcher = new InputBatcher({
  onBatch: (batch) => {
    void sendInputBatch(batch);
  },
});

function inferApprovalClass(item) {
  if (typeof item.class === "string" && item.class.trim()) return item.class.trim();
  const hay = `${item.label ?? ""} ${item.summary ?? ""}`.toLowerCase();
  if (/\b(delete|remove|destroy|erase|purge)\b/.test(hay)) return "delete";
  if (/\b(pay|purchase|checkout|charge|buy|order)\b/.test(hay)) return "pay";
  if (/\b(send|email|post|publish|submit)\b/.test(hay)) return "send";
  if (/\b(accept|terms|agree|consent)\b/.test(hay)) return "accept_terms";
  return "submit_unknown_form";
}

function setStatusPill(text, tone) {
  el.streamStatus.textContent = text;
  el.streamStatus.className = `status-pill status-${tone}`;
}

function inferPausedFrom(lease) {
  if (!lease || typeof lease !== "object") return null;
  if (lease.paused_from === "human" || lease.paused_from === "agent") {
    return lease.paused_from;
  }
  if (lease.state === "human" || lease.state === "agent") {
    return lease.state;
  }
  const holder = typeof lease.holder === "string" ? lease.holder.trim() : "";
  if (holder === "agent" || holder.startsWith("agent:")) {
    return "agent";
  }
  if (holder === "human" || holder.startsWith("human:") || (holder && holder !== "paused")) {
    return "human";
  }
  if (lease.lease_id) {
    return "human";
  }
  return null;
}

function applyLeaseState(incoming, { reset = false } = {}) {
  if (!incoming || typeof incoming !== "object") return;
  const prevState = reset ? null : state.lease.state;
  const nextState = incoming.state || prevState || "agent";
  const nextHolder = incoming.holder || incoming.state || (reset ? nextState : state.lease.holder);

  if (nextState === "agent" || nextState === "human") {
    state.pausedFrom = nextState;
  } else if (nextState === "paused") {
    if (incoming.paused_from === "human" || incoming.paused_from === "agent") {
      state.pausedFrom = incoming.paused_from;
    } else if (!state.pausedFrom) {
      state.pausedFrom = inferPausedFrom({ ...incoming, state: nextState, holder: nextHolder });
    }
  }

  let nextLeaseId;
  if (incoming.lease_id !== undefined) {
    nextLeaseId = incoming.lease_id || null;
  } else if (reset) {
    nextLeaseId = null;
  } else if (nextState === "agent" && prevState !== "agent") {
    nextLeaseId = null;
  } else {
    nextLeaseId = state.lease.lease_id ?? null;
  }

  state.lease = {
    state: nextState,
    holder: nextHolder,
    lease_id: nextLeaseId,
    ...(incoming.paused_from ? { paused_from: incoming.paused_from } : {}),
  };
}

function isHumanLeaseActive() {
  return state.lease.state === "human" && Boolean(state.lease.lease_id);
}

function updateLeaseUi() {
  const leaseState = state.lease.state || "agent";
  const holder = state.lease.holder || leaseState;
  el.leaseState.textContent = leaseState;
  el.leaseState.className = `lease-badge lease-${leaseState}`;
  el.leaseHolder.textContent = holder;

  const humanActive = isHumanLeaseActive();
  el.canvasStage.classList.toggle("human-control", humanActive);
  el.inputModeBadge.classList.toggle("active-human", humanActive);
  el.inputModeBadge.textContent = humanActive
    ? "Human control active (mouse, wheel, keys, paste captured)"
    : leaseState === "paused"
      ? "Paused"
      : "Observing (agent control)";

  const hasPane = Boolean(state.selectedNode && state.selectedPane);
  el.btnTakeOver.disabled = !hasPane || leaseState === "human";
  el.btnHandBack.disabled = !hasPane || leaseState !== "human";
  el.btnPause.disabled = !hasPane || leaseState === "paused";
  el.btnResume.disabled = !hasPane || leaseState !== "paused";

  inputBatcher.setLease({
    paneId: state.selectedPane,
    leaseId: state.lease.lease_id ?? "",
  });
  if (!humanActive) {
    inputBatcher.clear();
  }
  postEmbedHeight();
}

function appendChatMessage(kind, meta, text, dedupeKey = null) {
  if (dedupeKey) {
    if (state.seenFeedIds.has(dedupeKey)) return;
    state.seenFeedIds.add(dedupeKey);
  }
  const row = document.createElement("div");
  row.className = `chat-msg chat-msg-${kind}`;

  const metaEl = document.createElement("span");
  metaEl.className = "chat-msg-meta";
  metaEl.textContent = meta;

  const bodyEl = document.createElement("span");
  bodyEl.textContent = text;

  row.appendChild(metaEl);
  row.appendChild(bodyEl);
  el.chatFeed.appendChild(row);
  el.chatFeed.scrollTop = el.chatFeed.scrollHeight;
}

function renderSteps() {
  const steps = stepModel.steps();
  el.stepCount.textContent = `${steps.length} ${steps.length === 1 ? "step" : "steps"}`;
  el.stepsList.textContent = "";

  for (const step of steps) {
    const li = document.createElement("li");
    li.className = "step-item";
    if (stepModel.selectedStep === step.step) {
      li.classList.add("selected");
    }
    li.dataset.step = String(step.step);

    const textSpan = document.createElement("span");
    textSpan.className = "step-text";
    textSpan.textContent = step.text || formatStepText(step);

    const badges = document.createElement("span");
    badges.className = "step-badges";

    if (step.tier) {
      const tierBadge = document.createElement("span");
      tierBadge.className = "badge";
      tierBadge.textContent = step.tier;
      badges.appendChild(tierBadge);
    }

    const resBadge = document.createElement("span");
    resBadge.className = `badge badge-${step.result || "ok"}`;
    resBadge.textContent = step.result || "ok";
    badges.appendChild(resBadge);

    li.appendChild(textSpan);
    li.appendChild(badges);
    li.addEventListener("click", () => {
      stepModel.selectStep(step.step);
      renderSteps();
    });

    el.stepsList.appendChild(li);
  }
}

function renderApprovalCard() {
  const apr = state.pendingApproval;
  if (!apr) {
    el.approvalCard.classList.add("hidden");
    return;
  }
  el.approvalCard.classList.remove("hidden");
  el.approvalWhat.textContent = apr.what || apr.summary || apr.kind || "Action";
  el.approvalClass.textContent = apr.class || "irreversible";
  el.approvalLabel.textContent = apr.label || "—";
  el.approvalOrigin.textContent = apr.origin || state.currentOrigin || "—";
  updateApprovalCountdown();
}

function updateApprovalCountdown() {
  const apr = state.pendingApproval;
  if (!apr) return;
  const remainingMs = apr.expiresAtMs - Date.now();
  if (remainingMs <= 0) {
    el.approvalExpiry.textContent = "Expired";
    el.btnApprove.disabled = true;
    el.btnDeny.disabled = true;
    return;
  }
  el.approvalExpiry.textContent = `${Math.ceil(remainingMs / 1000)}s remaining`;
  el.btnApprove.disabled = false;
  el.btnDeny.disabled = false;
}

function setPendingApprovalFromStep(step) {
  if (!step || step.result !== "waiting" || !step.approval_request_id) {
    return;
  }
  const expiresAtMs = step.expires_at ? Date.parse(step.expires_at) : Date.now() + APPROVAL_DEFAULT_TTL_MS;
  state.pendingApproval = {
    id: step.approval_request_id,
    event_id: step.event_id,
    what: step.summary || formatStepText(step),
    class: inferApprovalClass(step),
    label: step.label || "",
    origin: step.origin || state.currentOrigin || "",
    expiresAtMs: Number.isFinite(expiresAtMs) ? expiresAtMs : Date.now() + APPROVAL_DEFAULT_TTL_MS,
  };
  renderApprovalCard();
}

function syncPendingApprovalFromModel() {
  const pending = stepModel.pendingApprovals();
  if (pending.length === 0) {
    state.pendingApproval = null;
    renderApprovalCard();
    return;
  }
  const latest = pending[pending.length - 1];
  if (!state.pendingApproval || state.pendingApproval.event_id !== latest.event_id) {
    setPendingApprovalFromStep(latest);
  }
}

function clearPaneView() {
  if (state.streamAbort) {
    state.streamAbort.abort();
    state.streamAbort = null;
  }
  if (state.currentBitmap) {
    state.currentBitmap.close();
    state.currentBitmap = null;
  }
  state.decodeSeq += 1;
  state.withheldReason = null;
  state.pendingApproval = null;
  state.lease = { state: "agent", holder: "agent", lease_id: null };
  state.pausedFrom = null;
  state.seenFeedIds.clear();
  scheduler.clear();
  stepModel.clear();
  inputBatcher.clear();

  frameCtx.clearRect(0, 0, el.frameCanvas.width, el.frameCanvas.height);
  overlayCtx.clearRect(0, 0, el.overlayCanvas.width, el.overlayCanvas.height);
  el.canvasEmpty.classList.remove("hidden");
  el.chatFeed.textContent = "";
  el.leaseFeedback.textContent = "";
  renderSteps();
  renderApprovalCard();
  updateLeaseUi();
}

function drawWithheldVeil(reason) {
  const w = el.frameCanvas.width || 1280;
  const h = el.frameCanvas.height || 720;
  frameCtx.save();
  frameCtx.fillStyle = "rgba(18, 22, 29, 0.78)";
  frameCtx.fillRect(0, 0, w, h);
  frameCtx.fillStyle = "#e6edf5";
  frameCtx.font = "600 24px ui-sans-serif, system-ui, sans-serif";
  frameCtx.textAlign = "center";
  frameCtx.textBaseline = "middle";
  frameCtx.fillText("secret on screen", w / 2, h / 2 - 12);
  if (reason) {
    frameCtx.fillStyle = "#94a3b8";
    frameCtx.font = "13px ui-monospace, monospace";
    frameCtx.fillText(String(reason), w / 2, h / 2 + 18);
  }
  frameCtx.restore();
}

function ensureOverlayCanvasSize() {
  const cssW = Math.max(1, state.frameMeta.css_w || 1280);
  const cssH = Math.max(1, state.frameMeta.css_h || 720);
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const targetW = Math.round(cssW * dpr);
  const targetH = Math.round(cssH * dpr);
  if (el.overlayCanvas.width !== targetW || el.overlayCanvas.height !== targetH) {
    el.overlayCanvas.width = targetW;
    el.overlayCanvas.height = targetH;
  }
  overlayCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { cssW, cssH };
}

function drawOverlayFrame() {
  const { cssW, cssH } = ensureOverlayCanvasSize();
  overlayCtx.clearRect(0, 0, cssW, cssH);

  const nowMs = performance.now();
  const s = scheduler.stateAt(nowMs);

  // Selected step highlight
  if (stepModel.selectedStep !== null) {
    const sel = stepModel.getByStep(stepModel.selectedStep);
    if (sel) {
      overlayCtx.save();
      overlayCtx.strokeStyle = "#38bdf8";
      overlayCtx.lineWidth = 2.5;
      overlayCtx.setLineDash([6, 4]);
      if (sel.box) {
        overlayCtx.strokeRect(sel.box.x - 3, sel.box.y - 3, sel.box.w + 6, sel.box.h + 6);
      } else if (sel.point) {
        overlayCtx.beginPath();
        overlayCtx.arc(sel.point.x, sel.point.y, 18, 0, Math.PI * 2);
        overlayCtx.stroke();
      }
      overlayCtx.setLineDash([]);
      const anchorX = sel.box ? sel.box.x : sel.point ? sel.point.x : 16;
      const anchorY = sel.box ? Math.max(18, sel.box.y - 8) : sel.point ? Math.max(18, sel.point.y - 22) : 24;
      overlayCtx.fillStyle = "rgba(12, 16, 22, 0.9)";
      overlayCtx.fillRect(anchorX, anchorY - 14, 110, 18);
      overlayCtx.fillStyle = "#38bdf8";
      overlayCtx.font = "600 11px ui-sans-serif, system-ui, sans-serif";
      overlayCtx.fillText(`Selected step #${sel.step}`, anchorX + 6, anchorY - 1);
      overlayCtx.restore();
    }
  }

  // Click ripples
  for (const r of s.ripples) {
    overlayCtx.save();
    const alpha = 1 - r.progress;
    const radius = 8 + r.progress * 26;
    if (r.box) {
      overlayCtx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(3)})`;
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeRect(r.box.x, r.box.y, r.box.w, r.box.h);
    }
    overlayCtx.beginPath();
    overlayCtx.arc(r.x, r.y, radius, 0, Math.PI * 2);
    overlayCtx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(3)})`;
    overlayCtx.lineWidth = 2.5;
    overlayCtx.stroke();
    if (r.label) {
      overlayCtx.fillStyle = `rgba(12, 16, 22, ${(0.8 * alpha).toFixed(3)})`;
      overlayCtx.font = "12px ui-sans-serif, system-ui, sans-serif";
      const tw = Math.min(260, overlayCtx.measureText(r.label).width + 12);
      overlayCtx.fillRect(r.x + 12, r.y - 22, tw, 20);
      overlayCtx.fillStyle = `rgba(230, 237, 245, ${alpha.toFixed(3)})`;
      overlayCtx.fillText(r.label, r.x + 18, r.y - 8, 248);
    }
    overlayCtx.restore();
  }

  // Type bubble
  if (s.typeBubble) {
    const b = s.typeBubble;
    overlayCtx.save();
    if (b.box) {
      overlayCtx.strokeStyle = "#22c55e";
      overlayCtx.lineWidth = 2;
      overlayCtx.strokeRect(b.box.x, b.box.y, b.box.w, b.box.h);
    }
    const px = b.point ? b.point.x : b.box ? b.box.x : 20;
    const py = b.point ? b.point.y : b.box ? b.box.y : 40;
    const display = b.text || "";
    overlayCtx.font = "12px ui-monospace, monospace";
    const w = Math.min(300, Math.max(44, overlayCtx.measureText(display).width + 16));
    const bx = Math.min(cssW - w - 8, Math.max(8, px));
    const by = Math.max(8, py - 30);
    overlayCtx.fillStyle = "rgba(15, 23, 42, 0.92)";
    overlayCtx.fillRect(bx, by, w, 22);
    overlayCtx.strokeStyle = "#22c55e";
    overlayCtx.lineWidth = 1.5;
    overlayCtx.strokeRect(bx, by, w, 22);
    overlayCtx.fillStyle = "#e6edf5";
    overlayCtx.fillText(display, bx + 8, by + 15, w - 16);
    overlayCtx.restore();
  }

  // Locks (waiting for approval)
  for (const lock of s.locks) {
    overlayCtx.save();
    if (lock.box) {
      overlayCtx.strokeStyle = "#f59e0b";
      overlayCtx.lineWidth = 2.5;
      overlayCtx.strokeRect(lock.box.x, lock.box.y, lock.box.w, lock.box.h);
    }
    const lx = lock.box ? lock.box.x : lock.point ? lock.point.x : 24;
    const ly = lock.box ? Math.max(24, lock.box.y - 8) : lock.point ? Math.max(24, lock.point.y - 8) : 32;
    const tag = `LOCKED · ${lock.label || lock.summary || "Awaiting approval"}`;
    overlayCtx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
    const tw = Math.min(340, overlayCtx.measureText(tag).width + 16);
    overlayCtx.fillStyle = "rgba(120, 53, 15, 0.95)";
    overlayCtx.fillRect(lx, ly - 20, tw, 22);
    overlayCtx.strokeStyle = "#f59e0b";
    overlayCtx.strokeRect(lx, ly - 20, tw, 22);
    overlayCtx.fillStyle = "#fef3c7";
    overlayCtx.fillText(tag, lx + 8, ly - 5, 324);
    overlayCtx.restore();
  }

  // Scroll arrow
  if (s.scrollArrow) {
    const sa = s.scrollArrow;
    overlayCtx.save();
    const alpha = 1 - sa.progress;
    const cx = sa.point ? sa.point.x : cssW / 2;
    const cy = sa.point ? sa.point.y : cssH / 2;
    const mag = Math.hypot(sa.dx, sa.dy) || 1;
    const ux = (sa.dx / mag) * 32;
    const uy = (sa.dy / mag) * 32;
    overlayCtx.strokeStyle = `rgba(56, 189, 248, ${alpha.toFixed(3)})`;
    overlayCtx.lineWidth = 3;
    overlayCtx.beginPath();
    overlayCtx.moveTo(cx - ux * 0.5, cy - uy * 0.5);
    overlayCtx.lineTo(cx + ux * 0.5, cy + uy * 0.5);
    overlayCtx.stroke();
    overlayCtx.restore();
  }

  // Nav toast
  if (s.navToast) {
    const nt = s.navToast;
    overlayCtx.save();
    const text = `${nt.origin || ""}${nt.path || ""}${nt.title ? " — " + nt.title : ""}`;
    overlayCtx.font = "12px ui-sans-serif, system-ui, sans-serif";
    const tw = Math.min(cssW - 32, overlayCtx.measureText(text).width + 20);
    const tx = (cssW - tw) / 2;
    overlayCtx.fillStyle = "rgba(15, 23, 42, 0.9)";
    overlayCtx.fillRect(tx, 10, tw, 24);
    overlayCtx.strokeStyle = "#334155";
    overlayCtx.strokeRect(tx, 10, tw, 24);
    overlayCtx.fillStyle = "#e6edf5";
    overlayCtx.fillText(text, tx + 10, 26, tw - 20);
    overlayCtx.restore();
  }

  // Dialog banner
  if (s.dialog) {
    overlayCtx.save();
    const text = `[${s.dialog.type}] ${s.dialog.message}`;
    overlayCtx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
    const tw = Math.min(cssW - 32, overlayCtx.measureText(text).width + 20);
    overlayCtx.fillStyle = "rgba(30, 41, 59, 0.94)";
    overlayCtx.fillRect(16, 40, tw, 24);
    overlayCtx.fillStyle = "#fde68a";
    overlayCtx.fillText(text, 26, 56, tw - 20);
    overlayCtx.restore();
  }

  // Eased agent cursor
  if (s.cursor && s.cursor.visible) {
    const c = s.cursor;
    overlayCtx.save();
    overlayCtx.translate(c.x, c.y);
    overlayCtx.beginPath();
    overlayCtx.moveTo(0, 0);
    overlayCtx.lineTo(0, 16);
    overlayCtx.lineTo(5, 12);
    overlayCtx.lineTo(12, 12);
    overlayCtx.closePath();
    overlayCtx.fillStyle = "#38bdf8";
    overlayCtx.fill();
    overlayCtx.strokeStyle = "#0f172a";
    overlayCtx.lineWidth = 1.5;
    overlayCtx.stroke();
    overlayCtx.restore();
  }

  state.rafId = window.requestAnimationFrame(drawOverlayFrame);
}

async function handleLiveFrame(header, body) {
  el.canvasEmpty.classList.add("hidden");
  state.withheldReason = null;
  const seqToken = ++state.decodeSeq;

  const blob = new Blob([body], { type: "image/jpeg" });
  const bitmap = await createImageBitmap(blob);
  if (seqToken !== state.decodeSeq) {
    bitmap.close();
    return;
  }
  if (el.frameCanvas.width !== bitmap.width || el.frameCanvas.height !== bitmap.height) {
    el.frameCanvas.width = bitmap.width;
    el.frameCanvas.height = bitmap.height;
  }
  frameCtx.drawImage(bitmap, 0, 0);
  if (state.currentBitmap) {
    state.currentBitmap.close();
  }
  state.currentBitmap = bitmap;

  state.frameMeta = {
    w: header.w || bitmap.width,
    h: header.h || bitmap.height,
    css_w: header.css_w || bitmap.width,
    css_h: header.css_h || bitmap.height,
    t_ms: typeof header.t_ms === "number" ? header.t_ms : state.frameMeta.t_ms,
  };
  if (header.lease && typeof header.lease === "object") {
    if (
      state.pausedFrom === null ||
      header.lease.state !== state.lease.state ||
      header.lease.holder !== state.lease.holder
    ) {
      applyLeaseState(header.lease);
      updateLeaseUi();
    }
  }
  scheduler.onFrame(state.frameMeta.t_ms, performance.now());
}

// An unreachable address shows its reason over the stage instead of a blank frame; Try again asks the page that embeds
// this canvas (it owns the machine and the address) or, standalone, reloads.
let navError = null;
let navOkSeen = false;
const navOverlay = mountNavError(document, el.canvasStage, {
  onRetry: () => {
    if (embedOpts.embed && window.parent && window.parent !== window) window.parent.postMessage({ type: "trellis-canvas-retry" }, window.location.origin);
    else window.location.reload();
  },
});
function showNavError(next) {
  navError = next;
  if (next) navOverlay.show(next);
  else navOverlay.hide();
}
showNavError(navErrorOf(null, embedOpts.navError));

// A pane that was closed shows "This app was closed", is not retried, and the page around us drops the slot.
const closedNote = mountClosedNote(document, el.canvasStage);
let closedKey = "";
function showClosed(nodeId, paneId) {
  closedKey = `${nodeId}\0${paneId}`;
  closedNote.show();
  setStatusPill("Closed", "error");
  if (state.streamAbort) {
    state.streamAbort.abort();
    state.streamAbort = null;
  }
  if (embedOpts.embed && window.parent && window.parent !== window) {
    window.parent.postMessage(closedMessage(nodeId, paneId), window.location.origin);
  }
}

function handleLiveOverlay(item) {
  if (isClosedItem(item)) {
    showClosed(state.selectedNode, state.selectedPane);
    return;
  }
  if (item.item === "nav_error" || item.item === "nav_ok") {
    if (item.item === "nav_ok") navOkSeen = true;
    showNavError(applyNavItem(navError, item));
    return;
  }
  scheduler.push(item);
  if (item.item === "nav") {
    if (item.origin) state.currentOrigin = item.origin;
    if (item.title !== undefined) state.currentTitle = item.title;
    el.taskTitle.textContent = state.currentTitle || state.selectedPane || "Active pane";
    el.taskOrigin.textContent = state.currentOrigin || "—";
    return;
  }
  if (item.item === "lease") {
    applyLeaseState(item);
    updateLeaseUi();
    appendChatMessage(
      "lease",
      "Lease",
      `Lease is now ${state.lease.state} (${state.lease.holder})`,
      item.event_id ? `lease:${item.event_id}` : null,
    );
    return;
  }
  if (item.item === "action" || item.item === "action_update") {
    const updated = stepModel.apply(item);
    renderSteps();
    if (updated) {
      if (item.item === "action") {
        appendChatMessage(
          updated.result === "waiting" ? "approval" : "step",
          `Step ${updated.step} · ${updated.tier || "ax"}`,
          updated.text || updated.summary || "",
          `act:${updated.event_id}`,
        );
      } else {
        appendChatMessage(
          "approval",
          `Step ${updated.step} update`,
          `Result: ${updated.result}${updated.approval_state ? ` (${updated.approval_state})` : ""}`,
          `upd:${updated.event_id}:${updated.result}:${updated.approval_state || ""}`,
        );
      }
      if (updated.result === "waiting") {
        setPendingApprovalFromStep(updated);
      } else {
        syncPendingApprovalFromModel();
      }
    }
  }
}

async function openPaneStream(nodeId, paneId) {
  clearPaneView();
  closedNote.hide();
  closedKey = "";
  if (!nodeId || !paneId) return;

  const paneMeta = state.panes.find((p) => p.node_id === nodeId && p.pane_id === paneId);
  if (paneMeta) {
    state.currentOrigin = paneMeta.origin || "";
    state.currentTitle = paneMeta.title || "";
    applyLeaseState(paneMeta.lease, { reset: true });
    if (paneMeta.pending_approval) {
      const p = paneMeta.pending_approval;
      state.pendingApproval = {
        id: p.approval_request_id,
        event_id: p.event_id,
        what: p.summary || p.kind,
        class: p.class,
        label: p.label || "",
        origin: p.origin || state.currentOrigin,
        expiresAtMs: Date.parse(p.expires_at) || Date.now() + APPROVAL_DEFAULT_TTL_MS,
      };
    }
    el.taskTitle.textContent = state.currentTitle || paneId;
    el.taskOrigin.textContent = state.currentOrigin || `${paneMeta.node_name} · ${paneId}`;
    updateLeaseUi();
    renderApprovalCard();
  }

  // Hydrate cached steps
  try {
    const stepsResp = await fetch(
      `${BASE_PREFIX}/api/${encodeURIComponent(nodeId)}/${encodeURIComponent(paneId)}/steps`,
      { cache: "no-store" },
    );
    if (stepsResp.ok) {
      const data = await stepsResp.json();
      for (const s of data.steps || []) {
        const applied = stepModel.apply(s);
        if (applied) {
          appendChatMessage(
            applied.result === "waiting" ? "approval" : "step",
            `Step ${applied.step} · ${applied.tier || "ax"}`,
            applied.text || applied.summary || "",
            `act:${applied.event_id}`,
          );
        }
      }
      renderSteps();
      syncPendingApprovalFromModel();
    }
  } catch {
    // Non-fatal; live stream will populate steps
  }

  // Not on screen -> hold no connection; the view gate opens the stream when it is seen
  if (!isViewable(window, document)) {
    viewGate.check();
    return;
  }

  const controller = new AbortController();
  state.streamAbort = controller;
  setStatusPill("Connecting", "warn");

  try {
    const resp = await fetch(
      `${BASE_PREFIX}/${encodeURIComponent(nodeId)}/${encodeURIComponent(paneId)}/stream`,
      { signal: controller.signal, cache: "no-store" },
    );
    if (!resp.ok || !resp.body) {
      const answer = await resp.json().catch(() => null);
      if (isClosedAnswer(resp.status, answer)) {
        showClosed(nodeId, paneId);
        return;
      }
      setStatusPill(`Error ${resp.status}`, "error");
      return;
    }
    setStatusPill("Live", "live");
    for await (const msg of parseFrameStream(resp.body)) {
      if (controller.signal.aborted) break;
      const h = msg.header;
      if (h.kind === "live.frame") {
        await handleLiveFrame(h, msg.body);
      } else if (h.kind === "live.overlay") {
        const item = h.overlay && typeof h.overlay === "object" ? h.overlay : h;
        handleLiveOverlay(item);
      } else if (h.kind === "live.withheld") {
        state.withheldReason = h.reason || "secret_desktop";
        setStatusPill("Withheld", "warn");
        drawWithheldVeil(state.withheldReason);
      }
    }
    if (!controller.signal.aborted && closedKey !== `${nodeId}\0${paneId}`) {
      setStatusPill("Disconnected", "warn");
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      setStatusPill("Reconnecting", "warn");
    }
  }
}

// Budget guard: a canvas nobody can see (background tab, minimized card) lets go of its connection and takes it back when seen.
const viewGate = createViewGate(window, document, {
  pause() {
    if (state.streamAbort) {
      state.streamAbort.abort();
      state.streamAbort = null;
    }
    if (state.selectedNode && !closedKey) setStatusPill("Paused (not on screen)", "warn");
  },
  resume() {
    if (state.selectedNode && state.selectedPane && !closedKey) void openPaneStream(state.selectedNode, state.selectedPane);
  },
});
document.addEventListener?.("visibilitychange", () => viewGate.check());
window.addEventListener?.("resize", () => viewGate.check());

/** In a group on a local network the login is the word owner, not an address (v1.5.0 ax29). */
function showOwner(badge, login) {
  const local = login === "owner";
  badge.textContent = local ? "Owner" : login;
  badge.title = local ? "Signed in on this device" : "Tailnet owner";
}

async function refreshPanes() {
  try {
    const resp = await fetch(`${BASE_PREFIX}/api/panes`, { cache: "no-store" });
    if (!resp.ok) return;
    const data = await resp.json();
    if (typeof data.login === "string" && data.login) {
      state.ownerLogin = data.login;
      showOwner(el.ownerLogin, data.login);
    }
    state.panes = Array.isArray(data.panes) ? data.panes : [];

    const prevValue = `${state.selectedNode}\0${state.selectedPane}`;
    el.panePicker.textContent = "";
    // An embedded canvas that names its pane shows it even before the pane is listed (see chooseEmbedPane).
    const chosen = chooseEmbedPane(embedOpts.pane, state.panes, prevValue);
    if (!chosen) {
      const opt = document.createElement("option");
      opt.value = "";
      opt.textContent = "No panes active";
      el.panePicker.appendChild(opt);
      return;
    }

    const shown = chosen.unlisted ? [...state.panes, chosen] : state.panes;
    for (const p of shown) {
      const opt = document.createElement("option");
      opt.value = `${p.node_id}\0${p.pane_id}`;
      opt.textContent = `${p.node_name} · ${p.pane_id} (${p.lease?.state || "agent"})`;
      el.panePicker.appendChild(opt);
    }

    // a pane the api lists tells its own story (nav_error / cleared); the embed URL's message only holds until a nav_ok
    showNavError(navErrorOf(state.panes.find((p) => p.node_id === chosen.node_id && p.pane_id === chosen.pane_id), navOkSeen ? "" : embedOpts.navError));

    const chosenVal = `${chosen.node_id}\0${chosen.pane_id}`;
    el.panePicker.value = chosenVal;
    if (chosenVal !== prevValue) {
      state.selectedNode = chosen.node_id;
      state.selectedPane = chosen.pane_id;
      void openPaneStream(chosen.node_id, chosen.pane_id);
    }
  } catch {
    setStatusPill("Offline", "error");
  }
}

async function sendLeaseOp(op) {
  if (!state.selectedNode || !state.selectedPane) return;
  el.leaseFeedback.textContent = `Sending ${op}...`;

  const body = {
    op,
    ...(op === "hand_back" && el.handbackNote.value.trim()
      ? { note: el.handbackNote.value.trim().slice(0, 2000) }
      : {}),
    ...(state.lease.lease_id ? { lease_id: state.lease.lease_id } : {}),
  };

  try {
    const resp = await fetch(
      `/canvas/${encodeURIComponent(state.selectedNode)}/${encodeURIComponent(state.selectedPane)}/lease`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(LEASE_TIMEOUT_MS),
      },
    );
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok || data.ok === false) {
      const errCode = data.error || `HTTP ${resp.status}`;
      const holder = data.holder ? ` (holder: ${data.holder})` : "";
      el.leaseFeedback.textContent = `Lease ${op} rejected: ${errCode}${holder}`;
      return;
    }
    applyLeaseState(data);
    if (op === "hand_back") {
      el.handbackNote.value = "";
    }
    el.leaseFeedback.textContent =
      op === "take_over" && state.selectedPane.startsWith("x-")
        ? "This is a tab of your own browser: use it directly; the agent is paused"
        : `Lease updated: ${state.lease.state}`;
    updateLeaseUi();
    appendChatMessage("lease", "Lease", `${op} -> ${state.lease.state} (${state.lease.holder})`);
  } catch (err) {
    if (err && err.name === "TimeoutError") {
      el.leaseFeedback.textContent = "not taken";
    } else {
      el.leaseFeedback.textContent = "not taken";
    }
  }
}

async function sendApprovalDecision(decision) {
  const apr = state.pendingApproval;
  if (!apr) return;
  el.btnApprove.disabled = true;
  el.btnDeny.disabled = true;

  try {
    const resp = await fetch(`/canvas/approvals/${encodeURIComponent(apr.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        decision,
        ...(state.selectedNode ? { node_id: state.selectedNode } : {}),
      }),
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      el.leaseFeedback.textContent = `Approval ${decision} failed: ${data?.error?.code || resp.status}`;
      updateApprovalCountdown();
      return;
    }
    appendChatMessage("approval", "Decision", `Approval ${apr.id}: ${decision}`);
    state.pendingApproval = null;
    renderApprovalCard();
  } catch {
    el.leaseFeedback.textContent = `Approval ${decision} failed`;
    updateApprovalCountdown();
  }
}

let lastInputRefusalAt = 0;

// "Watch me": while the Operation page records a skill (it posts {type: "trellis-learn", session}), the owner's input is
// shown to the learn service first (the element under a click is read before the click lands), then delivered as usual.
const learnTap = createLearnTap({
  fetch: (...a) => fetch(...a),
  onProblem: (msg) => {
    el.leaseFeedback.textContent = msg;
  },
});
window.addEventListener?.("message", (ev) => {
  if (ev.origin !== window.location.origin || ev.source !== window.parent || ev.data?.type !== "trellis-learn") return;
  learnTap.set(ev.data.on === false ? "" : String(ev.data.session || ""));
});

async function sendInputBatch(batch) {
  if (!state.selectedNode || !state.selectedPane || !isHumanLeaseActive()) return;
  if (state.selectedPane.startsWith("x-")) {
    const now = Date.now();
    if (now - lastInputRefusalAt >= 1000) {
      lastInputRefusalAt = now;
      el.leaseFeedback.textContent = "This is a tab of your own browser: use it directly; the agent is paused";
    }
    return;
  }
  const { login: _omitLogin, seq: _omitSeq, ...wireBatch } = batch;
  if (learnTap.active()) await learnTap.tap(wireBatch.events);
  // The core route reads the lease from the query only (canvasState.input).
  const leaseQ = encodeURIComponent(state.lease.lease_id || wireBatch.lease_id || "");
  try {
    const resp = await fetch(
      `/canvas/${encodeURIComponent(state.selectedNode)}/${encodeURIComponent(state.selectedPane)}/input?lease_id=${leaseQ}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(wireBatch),
      },
    );
    if (!resp.ok) {
      const data = await resp.json().catch(() => ({}));
      const now = Date.now();
      if (now - lastInputRefusalAt >= 1000) {
        lastInputRefusalAt = now;
        el.leaseFeedback.textContent = `Input refused: ${data.message || data.error || `HTTP ${resp.status}`}`;
        if (data.error === "E_CONFLICT") void refreshPanes();
      }
    }
  } catch {
    // Dropped batches are handled by A10 / lease state
  }
}

function mapPointerEvent(ev) {
  const rect = el.overlayCanvas.getBoundingClientRect();
  return canvasToCss(
    ev.clientX - rect.left,
    ev.clientY - rect.top,
    rect.width,
    rect.height,
    state.frameMeta.css_w,
    state.frameMeta.css_h,
  );
}

el.overlayCanvas.addEventListener("mousedown", (ev) => {
  const pos = mapPointerEvent(ev);
  if (!isHumanLeaseActive()) {
    const hit = scheduler.hitTest(pos.x, pos.y, performance.now());
    if (hit && typeof hit.step === "number") {
      stepModel.selectStep(hit.step);
      renderSteps();
    }
    return;
  }
  // never scroll the page that frames the canvas: the lease bar (Hand back) would leave the screen
  el.overlayCanvas.focus({ preventScroll: true });
  inputBatcher.push({
    type: "down",
    x: pos.x,
    y: pos.y,
    button: mouseButton(ev.button),
    clicks: ev.detail || 1,
    mods: cdpMods(ev),
  });
});

el.overlayCanvas.addEventListener("mouseup", (ev) => {
  if (!isHumanLeaseActive()) return;
  const pos = mapPointerEvent(ev);
  inputBatcher.push({
    type: "up",
    x: pos.x,
    y: pos.y,
    button: mouseButton(ev.button),
    clicks: ev.detail || 1,
    mods: cdpMods(ev),
  });
});

el.overlayCanvas.addEventListener("mousemove", (ev) => {
  if (!isHumanLeaseActive()) return;
  const pos = mapPointerEvent(ev);
  inputBatcher.push({
    type: "move",
    x: pos.x,
    y: pos.y,
    mods: cdpMods(ev),
  });
});

el.overlayCanvas.addEventListener(
  "wheel",
  (ev) => {
    if (!isHumanLeaseActive()) return;
    ev.preventDefault();
    const pos = mapPointerEvent(ev);
    inputBatcher.push({
      type: "wheel",
      x: pos.x,
      y: pos.y,
      dx: ev.deltaX,
      dy: ev.deltaY,
      mods: cdpMods(ev),
    });
  },
  { passive: false },
);

el.overlayCanvas.addEventListener("keydown", (ev) => {
  if (!isHumanLeaseActive()) return;
  if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "v") {
    return; // let paste event deliver clipboard text
  }
  ev.preventDefault();
  const mods = cdpMods(ev);
  const hasPrintable = ev.key.length === 1 && !ev.ctrlKey && !ev.metaKey && !ev.altKey;
  inputBatcher.push({
    type: "key_down",
    key: ev.key,
    code: ev.code,
    mods,
    ...(hasPrintable ? { text: ev.key } : {}),
  });
});

el.overlayCanvas.addEventListener("keyup", (ev) => {
  if (!isHumanLeaseActive()) return;
  ev.preventDefault();
  inputBatcher.push({
    type: "key_up",
    key: ev.key,
    code: ev.code,
    mods: cdpMods(ev),
  });
});

el.overlayCanvas.addEventListener("paste", (ev) => {
  if (!isHumanLeaseActive()) return;
  ev.preventDefault();
  const text = ev.clipboardData?.getData("text/plain") ?? "";
  if (text.length > 0) {
    inputBatcher.push({ type: "text", text });
  }
});

el.panePicker.addEventListener("change", () => {
  const val = el.panePicker.value;
  if (!val) return;
  const sep = val.indexOf("\0");
  if (sep <= 0) return;
  state.selectedNode = val.slice(0, sep);
  state.selectedPane = val.slice(sep + 1);
  void openPaneStream(state.selectedNode, state.selectedPane);
});

el.refreshPanesBtn.addEventListener("click", () => {
  void refreshPanes();
});
el.btnTakeOver.addEventListener("click", () => {
  void sendLeaseOp("take_over");
});
el.btnHandBack.addEventListener("click", () => {
  void sendLeaseOp("hand_back");
});
el.btnPause.addEventListener("click", () => {
  void sendLeaseOp("pause");
});
el.btnResume.addEventListener("click", () => {
  const from = state.pausedFrom ?? inferPausedFrom(state.lease);
  const op = from === "human" ? "resume_human" : "resume_agent";
  void sendLeaseOp(op);
});
el.btnApprove.addEventListener("click", () => {
  void sendApprovalDecision("approve");
});
el.btnDeny.addEventListener("click", () => {
  void sendApprovalDecision("deny");
});

function postEmbedHeight() {
  if (!embedOpts.embed || typeof window === "undefined" || !window.parent || window.parent === window) return;
  const h = Math.ceil(el.canvasPane?.getBoundingClientRect?.().height || document.body?.scrollHeight || 0);
  if (h > 0) {
    window.parent.postMessage({ type: "trellis-canvas-height", height: h }, window.location.origin);
  }
}

if (embedOpts.embed) {
  document.body?.classList?.add("embed");
  if (el.leaseControls && el.canvasPane && el.canvasStage && typeof el.canvasPane.insertBefore === "function") {
    el.canvasPane.insertBefore(el.leaseControls, el.canvasStage);
  }
  if (typeof window !== "undefined") {
    window.addEventListener?.("resize", postEmbedHeight);
    if (typeof ResizeObserver === "function" && el.canvasPane) {
      const ro = new ResizeObserver(postEmbedHeight);
      ro.observe(el.canvasPane);
    }
    window.requestAnimationFrame?.(postEmbedHeight);
  }
}

window.setInterval(updateApprovalCountdown, 1000);
state.rafId = window.requestAnimationFrame(drawOverlayFrame);
updateLeaseUi();
void refreshPanes();
