// R199-G floating mode, browser version (Fullscreen API): the app on the canvas fills the screen and Kheira floats on top with
// only the chat panel and a few essentials (Stop, Take over / Give back, the read-only mode, Recording · Stop).
// Spec: docs/ux/v112/r198-spec.md section 1 "R199 floating mode", 3 card G, 6 (fixes 2.6, 2.7, 4.2-4.5, 5.5);
//       docs/ux/v112/r199-floating.html sections 1-5 (360 x 520, bottom right, 20 px edges, idle 78% / active 94%).
// Owner words: CHANGELOG R199 (Cheng 11 Dec); Cheng's pick: the browser Fullscreen API version (card H is not in v1.1.2).
// Sources (REUSE FIRST): no floating / drag panel in Hermes Agent (Python, no browser UI), pi (terminal UI) or Kheira itself;
// ported here: the WCAG relative-luminance formula from canvas/static/theme/ember.test.mjs (contrast check) and the
// "load my stylesheet next to me once" pattern of stop.mjs / learn.mjs ensureCss. The chat's words arrive through
// chat-cards.mjs createPageActions (event kheira:page-action, actions full_screen and see_through).
//
// Layout is CSS only (floating.css keyed on body.kh-floating): no element is moved, so the canvas iframe never reloads.
// It never takes keyboard focus on its own: an approval makes the panel solid and pulses once, the owner may be typing in the app.

export const FLOAT_W = 360;
export const FLOAT_H = 520;
export const FLOAT_EDGE = 20;
/** Panel see-through while the pointer is away and nothing needs the owner (62% failed AA over a white app). */
export const IDLE_ALPHA = 0.78;
/** On hover, focus or a pending approval. */
export const ACTIVE_ALPHA = 0.94;
/** The fallback when a text colour fails 4.5:1 at IDLE_ALPHA over a measured background. */
export const SAFE_ALPHA = 0.85;
/** The one in-page hotkey: brings the panel back (or tucks it away); enters full screen while an app is on the canvas. */
export const HOTKEY = { key: "K", altKey: true, shiftKey: true, label: "Alt+Shift+K" };
export const CORNERS = ["tl", "tr", "bl", "br"];
export const NEEDS_YOU_EVENT = "kheira:chat-needs-you";
const PAGE_ACTION_EVENT = "kheira:page-action";
const MISSIONS_WAITING_EVENT = "kheira:missions-waiting";
const CORNER_NAMES = { tl: "Top left", tr: "Top right", bl: "Bottom left", br: "Bottom right" };
const LEVELS = ["solid", "auto", "clear"];
const PANEL_RGB = "#2b1b12"; // ember --surface-solid, the panel's own colour
const PANEL_TEXTS = ["#f6e4cf", "#e6cfb3"]; // ember --text and the floating secondary text (r198-spec 3b)
const MEASURED_BEHIND = ["#ffffff", "#808080"]; // the brightest background is the worst case for light text; a photo is no worse than white
const PULSE_MS = 1600;
const NOTE_MS = 9000;

// ---------- pure helpers (exported for the tests) ----------

/** Where a corner puts the panel's top-left point, `edge` px from both edges. */
export function cornerPosition(corner, { w = FLOAT_W, h = FLOAT_H, vw, vh, edge = FLOAT_EDGE } = {}) {
  const c = CORNERS.includes(corner) ? corner : "br";
  return { left: c[1] === "l" ? edge : vw - w - edge, top: c[0] === "t" ? edge : vh - h - edge };
}

/** The nearest of the four corners for a panel let go at (x, y), using where the flick would land (velocity in px/ms). */
export function snapCorner({ x, y, w = FLOAT_W, h = FLOAT_H, vw, vh, vx = 0, vy = 0, projectMs = 200 }) {
  const cx = x + vx * projectMs + w / 2;
  const cy = y + vy * projectMs + h / 2;
  return `${cy < vh / 2 ? "t" : "b"}${cx < vw / 2 ? "l" : "r"}`;
}

/** Remembered per machine and screen size (r199-floating.html 4). */
export function cornerStorageKey(machine, vw, vh) {
  return `kheira.floating.corner.${machine || "page"}.${Math.round(vw)}x${Math.round(vh)}`;
}

/** "node\0pane" (the canvas pickers' value) -> { node, pane }, or null. */
export function splitPaneKey(key) {
  const s = typeof key === "string" ? key : "";
  const i = s.indexOf("\0");
  if (i <= 0 || i === s.length - 1) return null;
  return { node: s.slice(0, i), pane: s.slice(i + 1) };
}

function rgbOf(c) {
  if (Array.isArray(c)) return c.map(Number);
  const h = String(c).replace(/^#/, "");
  const full = h.length === 3 ? h.split("").map((x) => x + x).join("") : h;
  return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
}

/** fg drawn at `alpha` over bg, as the browser composites it. */
export function blendOver(fg, bg, alpha) {
  const f = rgbOf(fg);
  const b = rgbOf(bg);
  return f.map((v, i) => v * alpha + b[i] * (1 - alpha));
}

function luminance(c) {
  const [r, g, b] = rgbOf(c).map((v) => {
    const s = Math.min(255, Math.max(0, v)) / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two colours (hex or [r, g, b]). */
export function contrastRatio(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

/** The first see-through level at which every text colour keeps `min`:1 over every background; 1 (solid) when none does. */
export function idleAlphaFor({ panel = PANEL_RGB, texts = PANEL_TEXTS, behind = MEASURED_BEHIND, alphas = [IDLE_ALPHA, SAFE_ALPHA, 1], min = 4.5 } = {}) {
  for (const a of alphas) {
    if (behind.every((b) => texts.every((t) => contrastRatio(t, blendOver(panel, b, a)) >= min))) return a;
  }
  return 1;
}

// ---------- page plumbing ----------

function node(doc, tag, cls, text) {
  const e = doc.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(doc, cls, text, label) {
  const b = node(doc, "button", cls, text);
  b.type = "button";
  if (label) {
    b.setAttribute("aria-label", label);
    b.title = label;
  }
  return b;
}

const textOf = (e) => String(e?.textContent ?? "").trim();

function isInside(target, container) {
  for (let n = target; n; n = n.parentNode ?? null) if (n === container) return true;
  return false;
}

function ensureCss(doc) {
  const head = doc.head ?? doc.body;
  if (!head || head.querySelector?.("[data-kh-floating-css]")) return;
  const link = doc.createElement("link");
  link.setAttribute("rel", "stylesheet");
  link.setAttribute("data-kh-floating-css", "1");
  let href = "./floating.css";
  try {
    href = new URL("./floating.css", import.meta.url).href;
  } catch {}
  link.setAttribute("href", href);
  head.append(link);
}

/** Stop through the page's own Stop (stop.mjs: #estop, the stopped banner's Resume and "Stop everything too"). */
export function domStop(doc) {
  const banner = () => doc.getElementById?.("stop-banner") ?? null;
  return {
    stop() {
      const b = doc.getElementById?.("estop");
      if (!b || b.disabled) return false;
      b.click();
      return true;
    },
    resume() {
      const b = banner()?.querySelector?.(".stop-resume-btn");
      b?.click?.();
      return Boolean(b);
    },
    stopAll() {
      const b = banner()?.querySelector?.(".stop-all-btn");
      b?.click?.();
      return Boolean(b);
    },
    state() {
      // the overlord's stop.mjs marks the body; the minion's mountMinionStop (R198-E) marks its banner
      const stopped = Boolean(doc.body?.classList?.contains?.("fleet-stopped")) || Boolean(banner()?.classList?.contains?.("is-stopped"));
      return { stopped, canStopAll: stopped && Boolean(banner()?.querySelector?.(".stop-all-btn")) };
    },
  };
}

/**
 * Mount floating mode on a page. deps (from operateFloatingDeps / minionFloatingDeps):
 *   panel (the chat aside), app (the canvas section), iconHost (where the full-screen icon goes), machine, caption,
 *   hasApp(), pane() -> {node, pane}, missionName(), modeName(), modeTitle, status(), stop (adapter, default domStop), fetch,
 *   window, storage, setTimeout / clearTimeout, every (interval function or null).
 */
export function mountFloating(doc, deps = {}) {
  const panel = deps.panel;
  if (!doc || !panel) return null;
  const win = deps.window ?? doc.defaultView ?? (typeof window !== "undefined" ? window : null);
  const nav = win?.navigator ?? (typeof navigator !== "undefined" ? navigator : null);
  const storage = deps.storage ?? (() => {
    try {
      return win?.localStorage ?? null;
    } catch {
      return null;
    }
  })();
  const later = deps.setTimeout ?? ((fn, ms) => {
    const t = setTimeout(fn, ms);
    t?.unref?.();
    return t;
  });
  const cancel = deps.clearTimeout ?? ((t) => clearTimeout(t));
  const every = deps.every === undefined ? (fn, ms) => setInterval(fn, ms) : deps.every;
  const stopEvery = deps.stopEvery ?? ((t) => clearInterval(t));
  const doFetch = deps.fetch ?? (typeof fetch === "function" ? fetch : null);
  const stopper = deps.stop ?? domStop(doc);
  const machine = deps.machine ?? "page";
  const call = (f, fallback = "") => {
    try {
      return typeof f === "function" ? (f() ?? fallback) : fallback;
    } catch {
      return fallback;
    }
  };
  const media = (q) => {
    try {
      return Boolean(win?.matchMedia?.(q)?.matches);
    } catch {
      return false;
    }
  };
  ensureCss(doc);
  const find = (sel) => (typeof doc.querySelector === "function" ? doc.querySelector(sel) : doc.body?.querySelector?.(sel)) ?? null;

  const state = {
    on: false,
    collapsed: false,
    corner: "br",
    level: "auto",
    hover: false,
    focus: false,
    needs: 0,
    needsText: "",
    waitingElsewhere: [],
    stopped: false,
    lease: null, // { key, lease_id } while the owner holds the app
    leaseBusy: false,
    enteredFs: false,
    locked: false,
    drag: null,
  };
  const reduceMotion = media("(prefers-reduced-motion: reduce)");
  const idleAlpha = idleAlphaFor();

  // ---- the full-screen icon (canvas header) ----
  const enterBtn = button(doc, "float-enter-btn", "⤢", "Full screen: the app fills the screen and the chat floats on top");
  enterBtn.setAttribute("aria-keyshortcuts", "Alt+Shift+K");
  (deps.iconHost ?? deps.app)?.append?.(enterBtn);

  // ---- essentials row: Stop, Take over / Give back, Recording · Stop, the read-only mode (focus order: Stop, Take over, chat input) ----
  const bar = node(doc, "div", "float-bar float-only");
  bar.setAttribute("role", "group");
  bar.setAttribute("aria-label", "Essentials");
  const stopBtn = button(doc, "float-stop-btn", "Stop");
  const takeBtn = button(doc, "float-take-btn", "Take over");
  takeBtn.setAttribute("aria-pressed", "false");
  const recBtn = button(doc, "float-rec-btn", "Recording · Stop", "Recording what you do. Stop recording");
  recBtn.hidden = true;
  const modeChip = node(doc, "span", "float-mode-chip");
  modeChip.setAttribute("aria-readonly", "true");
  modeChip.title = deps.modeTitle ?? "Mode · set on the overlord";
  bar.append(stopBtn, takeBtn, recBtn, modeChip);

  const stoppedRow = node(doc, "div", "float-stopped float-only");
  stoppedRow.setAttribute("role", "status");
  const stoppedText = node(doc, "span", "float-stopped-text");
  const resumeBtn = button(doc, "float-resume-btn", "Resume");
  const stopAllBtn = button(doc, "float-stop-all-btn", "Stop everything too");
  stoppedRow.append(stoppedText, resumeBtn, stopAllBtn);
  stoppedRow.hidden = true;

  const note = node(doc, "p", "float-note float-only");
  note.setAttribute("role", "status");
  note.setAttribute("aria-live", "polite");
  note.hidden = true;

  // ---- header (drag handle): caption + chat name, Talk to, Move to corner, collapse, leave. Last in the DOM, drawn first (CSS order). ----
  const head = node(doc, "div", "float-head float-only");
  const titleBox = node(doc, "div", "float-title");
  const caption = node(doc, "span", "float-caption", deps.caption ?? "Mission");
  const name = node(doc, "span", "float-name");
  titleBox.append(caption, name);
  const talkBtn = button(doc, "float-talk-btn", "▾ Talk to", "Show Talk to: pick which chat this is");
  talkBtn.setAttribute("aria-expanded", "false");
  const cornerBtn = button(doc, "float-corner-btn", "⋯", "Move to corner");
  cornerBtn.setAttribute("aria-haspopup", "menu");
  cornerBtn.setAttribute("aria-expanded", "false");
  const cornerMenu = node(doc, "div", "float-corner-menu");
  cornerMenu.setAttribute("role", "menu");
  cornerMenu.setAttribute("aria-label", "Move to corner");
  cornerMenu.hidden = true;
  for (const c of CORNERS) {
    const item = button(doc, "float-corner-item", CORNER_NAMES[c]);
    item.setAttribute("role", "menuitem");
    item.dataset.corner = c;
    item.addEventListener("click", () => {
      moveTo(c, { remember: true });
      setCornerMenu(false);
    });
    cornerMenu.append(item);
  }
  const collapseBtn = button(doc, "float-collapse-btn", "–", `Make small (${HOTKEY.label})`);
  const leaveBtn = button(doc, "float-leave-btn", "⤡", "Leave full screen");
  const headBtns = node(doc, "div", "float-head-btns");
  headBtns.append(talkBtn, cornerBtn, collapseBtn, leaveBtn);
  head.append(titleBox, headBtns, cornerMenu);

  for (const part of [bar, stoppedRow, note, head]) part.hidden = true;
  if (typeof panel.prepend === "function") panel.prepend(bar, stoppedRow, note);
  else panel.replaceChildren(bar, stoppedRow, note, ...panel.children);
  panel.append(head);

  // ---- the collapsed pill: dot, what is happening, Stop / Resume, leave ----
  const pill = node(doc, "div", "float-pill");
  pill.setAttribute("role", "group");
  pill.setAttribute("aria-label", "Kheira");
  pill.hidden = true;
  const pillDot = node(doc, "span", "float-pill-dot");
  pillDot.setAttribute("aria-hidden", "true");
  const pillBrand = node(doc, "span", "float-pill-brand", "Kheira");
  const pillText = button(doc, "float-pill-text", "");
  pillText.title = "Open the chat";
  const pillAct = button(doc, "float-pill-act", "Stop");
  const pillLeave = button(doc, "float-pill-leave", "⤡", "Leave full screen");
  pill.append(pillDot, pillBrand, pillText, pillAct, pillLeave);
  (doc.body ?? panel).append(pill);

  // ---- render ----
  function setNote(text, { keep = false } = {}) {
    if (state.noteTimer) cancel(state.noteTimer);
    state.noteTimer = null;
    note.textContent = text || "";
    note.hidden = !state.on || !text;
    if (text && !keep) state.noteTimer = later(() => {
      note.hidden = true;
    }, NOTE_MS);
  }

  function readPage() {
    const st = call(() => stopper.state?.(), {}) || {};
    state.stopped = Boolean(st.stopped);
    state.canStopAll = Boolean(st.canStopAll ?? stopper.stopAll);
    const cards = panel.querySelectorAll?.(".assist-approval-actions") ?? [];
    const before = state.needs;
    state.needs = cards.length;
    if (state.needs > 0 && !state.needsText) {
      let card = cards[0]?.parentNode ?? null;
      state.needsText = textOf(card?.querySelector?.(".assist-msg-text")).split(/\n/)[0].slice(0, 60);
    }
    if (state.needs === 0) state.needsText = "";
    if (before === 0 && state.needs > 0 && state.on && !reduceMotion) {
      panel.classList.add("pulse-once");
      if (state.pulseTimer) cancel(state.pulseTimer);
      state.pulseTimer = later(() => panel.classList.remove("pulse-once"), PULSE_MS);
    }
    const key = String(call(() => deps.pane?.() && `${deps.pane().node}\0${deps.pane().pane}`, ""));
    if (state.lease && state.lease.key !== key) state.lease = null;
  }

  function pillLine() {
    const mission = call(deps.missionName, "");
    // Stop withdraws the pending approvals (stop.mjs, D42), so a stopped mission says so first
    if (state.stopped) return `Stopped · ${mission || "everything"}`;
    if (state.needs > 0) return `${state.needs} needs you · ${state.needsText || "Approve a step?"}`;
    if (state.waitingElsewhere.length > 0) {
      const w = state.waitingElsewhere;
      return w.length === 1 ? `1 needs you · ${w[0].name || "a mission"} waits` : `${w.length} missions wait for you`;
    }
    const status = call(deps.status, "");
    return [mission, status].filter(Boolean).join(" · ") || "Working";
  }

  function render() {
    const on = state.on;
    doc.body?.classList?.toggle?.("kh-floating", on);
    panel.classList.toggle("float-panel", on);
    panel.classList.toggle("is-collapsed", on && state.collapsed);
    panel.classList.toggle("reduce-motion", reduceMotion);
    const needs = state.needs > 0 || state.waitingElsewhere.length > 0;
    panel.classList.toggle("needs-you", on && state.needs > 0);
    panel.classList.toggle("is-active", on && (state.hover || state.focus || state.needs > 0));
    panel.classList.toggle("is-stopped", on && state.stopped);
    panel.dataset.corner = state.corner;
    panel.dataset.level = state.level;
    panel.style?.setProperty?.("--kh-float-idle", String(idleAlpha));
    for (const part of [bar, head]) part.hidden = !on;
    if (!on) {
      note.hidden = true;
      stoppedRow.hidden = true;
    }
    enterBtn.hidden = on || !call(deps.hasApp, false);

    const mission = call(deps.missionName, "");
    name.textContent = mission || (deps.caption === "Mission" ? "No mission" : "Chat");
    modeChip.textContent = call(deps.modeName, "");
    modeChip.hidden = !modeChip.textContent;

    stopBtn.disabled = state.stopped;
    stopBtn.textContent = state.stopped ? "Stopped" : "Stop";
    stopBtn.setAttribute("aria-label", state.stopped ? "Stopped" : `Stop ${mission || "this machine's work"} at once`);
    stoppedRow.hidden = !on || !state.stopped;
    stoppedText.textContent = `Stopped · ${mission || "everything"}`;
    stopAllBtn.hidden = !state.canStopAll;

    const pane = call(deps.pane, null);
    const held = Boolean(state.lease);
    takeBtn.textContent = held ? "Give back" : "Take over";
    takeBtn.setAttribute("aria-pressed", held ? "true" : "false");
    takeBtn.disabled = state.leaseBusy || (!pane && !held);
    takeBtn.title = held ? "Give the app back to the agent" : pane ? "Pause the agent so you can use the app yourself" : "Open an app on the canvas first";

    const rec = find(".learn-rec");
    recBtn.hidden = !(rec && !rec.hidden);

    pill.hidden = !on || !state.collapsed;
    pill.dataset.corner = state.corner;
    pill.classList.toggle("needs-you", needs && !state.stopped);
    pill.classList.toggle("is-stopped", state.stopped);
    pillText.textContent = pillLine();
    pillAct.textContent = state.stopped ? "Resume" : "Stop";
    pillAct.classList.toggle("is-resume", state.stopped);
    pillAct.setAttribute("aria-label", state.stopped ? `Resume ${mission || "the work"}` : `Stop ${mission || "the work"} at once`);
  }

  function update(detail) {
    if (detail && typeof detail.text === "string" && detail.text) state.needsText = detail.text.slice(0, 60);
    readPage();
    render();
  }

  // ---- corners and drag ----
  const vp = () => ({ vw: Number(win?.innerWidth) || 1440, vh: Number(win?.innerHeight) || 900 });
  function moveTo(corner, { remember = false } = {}) {
    if (!CORNERS.includes(corner)) return;
    state.corner = corner;
    if (remember) {
      const { vw, vh } = vp();
      try {
        storage?.setItem?.(cornerStorageKey(machine, vw, vh), corner);
      } catch {}
    }
    render();
  }
  function restoreCorner() {
    const { vw, vh } = vp();
    let saved = null;
    try {
      saved = storage?.getItem?.(cornerStorageKey(machine, vw, vh)) ?? null;
    } catch {}
    state.corner = CORNERS.includes(saved) ? saved : "br";
  }
  function setCornerMenu(open) {
    cornerMenu.hidden = !open;
    cornerBtn.setAttribute("aria-expanded", open ? "true" : "false");
  }

  function onPointerDown(ev) {
    if (!state.on || state.collapsed || (ev?.button ?? 0) !== 0) return;
    for (let n = ev?.target; n && n !== head; n = n.parentNode ?? null) if (n.tagName === "BUTTON") return;
    const { vw, vh } = vp();
    const origin = cornerPosition(state.corner, { vw, vh });
    state.drag = { x0: ev.clientX, y0: ev.clientY, origin, samples: [{ x: ev.clientX, y: ev.clientY, t: ev.timeStamp ?? 0 }] };
    head.setPointerCapture?.(ev.pointerId);
    panel.classList.add("is-dragging");
  }
  function onPointerMove(ev) {
    const d = state.drag;
    if (!d) return;
    d.samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp ?? 0 });
    if (d.samples.length > 5) d.samples.shift();
    panel.style?.setProperty?.("transform", `translate(${ev.clientX - d.x0}px, ${ev.clientY - d.y0}px)`);
  }
  function onPointerUp(ev) {
    const d = state.drag;
    if (!d) return;
    state.drag = null;
    d.samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp ?? 0 });
    const a = d.samples[d.samples.length - 2];
    const b = d.samples[d.samples.length - 1];
    const dt = Math.max(1, b.t - a.t);
    const { vw, vh } = vp();
    const corner = snapCorner({
      x: d.origin.left + (ev.clientX - d.x0),
      y: d.origin.top + (ev.clientY - d.y0),
      vw,
      vh,
      vx: (b.x - a.x) / dt,
      vy: (b.y - a.y) / dt,
    });
    panel.style?.removeProperty?.("transform");
    panel.classList.remove("is-dragging");
    head.releasePointerCapture?.(ev.pointerId);
    moveTo(corner, { remember: true });
  }
  head.addEventListener("pointerdown", onPointerDown);
  head.addEventListener("pointermove", onPointerMove);
  head.addEventListener("pointerup", onPointerUp);
  head.addEventListener("pointercancel", onPointerUp);

  // ---- see-through ----
  const onEnterPanel = () => {
    state.hover = true;
    render();
  };
  const onLeavePanel = () => {
    state.hover = false;
    render();
  };
  const onFocusIn = () => {
    state.focus = true;
    render();
  };
  const onFocusOut = (ev) => {
    if (ev?.relatedTarget && isInside(ev.relatedTarget, panel)) return;
    state.focus = false;
    render();
  };
  panel.addEventListener("pointerenter", onEnterPanel);
  panel.addEventListener("pointerleave", onLeavePanel);
  panel.addEventListener("focusin", onFocusIn);
  panel.addEventListener("focusout", onFocusOut);

  function seeThrough(more) {
    const i = LEVELS.indexOf(state.level);
    state.level = LEVELS[Math.max(0, Math.min(LEVELS.length - 1, i + (more ? 1 : -1)))];
    render();
    const said = {
      solid: "Kheira is solid now. Say \"more see-through\" to see the app behind it again.",
      auto: "See-through is on auto: you see the app through Kheira while you work in it, and Kheira turns solid when you point at it.",
      clear: "More see-through: Kheira stays see-through even under the pointer (never so faint that the text is hard to read).",
    }[state.level];
    return state.on ? said : `${said} It shows while Kheira floats over a full-screen app.`;
  }

  // ---- enter and leave ----
  const ESC_LOCKED = "Esc now goes to your app. To leave, press ⤡ or say \"exit full screen\" (holding Esc also leaves).";
  const ESC_NO_LOCK = "In this browser Esc leaves full screen, so your app does not get it. To leave on purpose, press ⤡ or say \"exit full screen\".";
  const FS_REFUSED = "The browser did not allow full screen from here, so Kheira floats over the app in this window. Press F11 for the whole screen.";

  async function lockEscape() {
    const kb = nav?.keyboard;
    if (!kb || typeof kb.lock !== "function") return setNote(ESC_NO_LOCK);
    try {
      await kb.lock(["Escape"]);
      state.locked = true;
      setNote(ESC_LOCKED);
    } catch {
      setNote(ESC_NO_LOCK);
    }
  }

  function enter(how = "icon") {
    if (state.on) return Promise.resolve({ said: "Full screen is already on." });
    state.on = true;
    state.collapsed = false;
    restoreCorner();
    update();
    startTicks();
    const root = doc.documentElement;
    if (doc.fullscreenElement) return lockEscape().then(() => ({ said: "", how }));
    if (!root || typeof root.requestFullscreen !== "function") {
      setNote(FS_REFUSED, { keep: true });
      return Promise.resolve({ said: "", how });
    }
    // called before any await: the click (or key) that asked for it still counts as the owner's gesture
    let asked;
    try {
      asked = Promise.resolve(root.requestFullscreen());
    } catch (err) {
      asked = Promise.reject(err);
    }
    return asked.then(
      async () => {
        state.enteredFs = true;
        if (state.on) await lockEscape();
        return { said: "", how };
      },
      () => {
        if (state.on) setNote(FS_REFUSED, { keep: true });
        return { said: "", how };
      },
    );
  }

  async function leave() {
    if (!state.on) return { said: "Full screen is off." };
    state.on = false;
    state.collapsed = false;
    setCornerMenu(false);
    setNote("");
    if (state.locked) {
      state.locked = false;
      try {
        nav?.keyboard?.unlock?.();
      } catch {}
    }
    render();
    if (doc.fullscreenElement && typeof doc.exitFullscreen === "function") {
      state.enteredFs = false;
      try {
        await doc.exitFullscreen();
      } catch {}
    }
    return { said: "Full screen is off. Back to the page." };
  }

  function collapse() {
    if (!state.on) return;
    state.collapsed = true;
    setCornerMenu(false);
    update();
  }
  function expand({ focusInput = false } = {}) {
    if (!state.on) return;
    state.collapsed = false;
    update();
    // only when the owner asked for it with the hotkey: never on an approval, never on a pill tap
    if (focusInput) (deps.input?.() ?? panel.querySelector?.(".assist-input"))?.focus?.();
  }

  // ---- actions ----
  stopBtn.addEventListener("click", () => {
    void Promise.resolve(call(() => stopper.stop())).then(() => update());
  });
  resumeBtn.addEventListener("click", () => {
    void Promise.resolve(call(() => stopper.resume())).then(() => update());
  });
  stopAllBtn.addEventListener("click", () => {
    void Promise.resolve(call(() => stopper.stopAll?.())).then(() => update());
  });
  pillAct.addEventListener("click", () => {
    const act = state.stopped ? () => stopper.resume() : () => stopper.stop();
    void Promise.resolve(call(act)).then(() => update());
  });
  pillText.addEventListener("click", () => expand());
  pillLeave.addEventListener("click", () => void leave());
  recBtn.addEventListener("click", () => {
    find(".learn-stop")?.click?.();
    later(() => update(), 0);
  });
  collapseBtn.addEventListener("click", () => collapse());
  leaveBtn.addEventListener("click", () => void leave());
  enterBtn.addEventListener("click", () => void enter("icon"));
  cornerBtn.addEventListener("click", () => setCornerMenu(cornerMenu.hidden));
  talkBtn.addEventListener("click", () => {
    const open = !panel.classList.contains("show-talk");
    panel.classList.toggle("show-talk", open);
    talkBtn.setAttribute("aria-expanded", open ? "true" : "false");
  });

  takeBtn.addEventListener("click", async () => {
    const pane = call(deps.pane, null);
    if (!doFetch || state.leaseBusy || (!pane && !state.lease)) return;
    const giving = Boolean(state.lease);
    const target = pane ?? splitPaneKey(state.lease.key);
    const body = giving ? { op: "hand_back", ...(state.lease.lease_id ? { lease_id: state.lease.lease_id } : {}) } : { op: "take_over" };
    state.leaseBusy = true;
    render();
    try {
      const res = await doFetch(`/canvas/${encodeURIComponent(target.node)}/${encodeURIComponent(target.pane)}/lease`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json?.().catch?.(() => ({})) ?? {};
      if (!res.ok || data?.ok === false) {
        setNote(giving ? "Give back did not work. The app stays with you; try again." : `Take over did not work${data?.holder ? `: ${String(data.holder).replace(/^human:/, "")} holds the app` : ""}.`);
      } else if (giving) {
        state.lease = null;
      } else {
        state.lease = { key: `${target.node}\0${target.pane}`, lease_id: data?.lease_id ?? data?.lease?.lease_id ?? null };
      }
    } catch {
      setNote(giving ? "Give back did not reach the app. Try again." : "Take over did not reach the app. Try again.");
    } finally {
      state.leaseBusy = false;
      render();
    }
  });

  // ---- chat words, approvals, waiting missions, hotkey, fullscreen changes ----
  const onPageAction = (ev) => {
    const d = ev?.detail;
    if (!d || typeof d.page_action !== "string") return;
    if (d.page_action === "full_screen") {
      ev.preventDefault?.();
      if (d.args?.on === false) {
        d.said = state.on ? "Full screen is off. Back to the page." : "Full screen is off.";
        void leave();
      } else if (state.on) {
        d.said = "Full screen is already on.";
      } else if (!call(deps.hasApp, false)) {
        // the page still floats the chat over an empty canvas only if the owner asks again with an app open
        d.said = "Open an app on the canvas first; then say \"full screen\" and it fills the screen with Kheira floating on top.";
      } else {
        d.said = "Full screen is on: the app fills the screen and Kheira floats on top. Say \"exit full screen\" or press ⤡ to leave.";
        void enter("words");
      }
    } else if (d.page_action === "see_through") {
      ev.preventDefault?.();
      d.said = seeThrough(d.args?.more !== false);
    }
  };
  const onNeedsYou = (ev) => update(ev?.detail);
  const onWaiting = (ev) => {
    const list = Array.isArray(ev?.detail?.missions) ? ev.detail.missions : [];
    state.waitingElsewhere = list.filter((m) => m && m.missionId).map((m) => ({ missionId: m.missionId, name: String(m.name ?? "") }));
    render();
  };
  const onKeyDown = (ev) => {
    if (!ev?.altKey || !ev?.shiftKey || String(ev.key ?? "").toUpperCase() !== HOTKEY.key) return;
    ev.preventDefault?.();
    if (!state.on) {
      if (call(deps.hasApp, false)) void enter("hotkey");
      return;
    }
    if (state.collapsed) expand({ focusInput: true });
    else collapse();
  };
  const onFsChange = () => {
    if (doc.fullscreenElement || !state.on || !state.enteredFs) return;
    state.enteredFs = false;
    state.locked = false;
    setNote("The browser left full screen. Kheira still floats over the app in this window; press ⤡ to go back to the page.");
  };
  doc.addEventListener?.(PAGE_ACTION_EVENT, onPageAction);
  doc.addEventListener?.(NEEDS_YOU_EVENT, onNeedsYou);
  doc.addEventListener?.("keydown", onKeyDown);
  doc.addEventListener?.("fullscreenchange", onFsChange);
  const bus = typeof win?.addEventListener === "function" ? win : null;
  bus?.addEventListener(MISSIONS_WAITING_EVENT, onWaiting);

  // the page's own parts (the canvas picker, stop.mjs, learn.mjs, the chat) change under it: read them once a second
  // (a few DOM reads; while not floating only whether the full-screen icon shows)
  let tick = null;
  function onTick() {
    if (state.on) update();
    else enterBtn.hidden = !call(deps.hasApp, false);
  }
  function startTicks() {
    if (tick === null && typeof every === "function") {
      tick = every(onTick, 1000);
      tick?.unref?.();
    }
  }
  function stopTicks() {
    if (tick !== null) stopEvery(tick);
    tick = null;
  }

  update();
  startTicks();

  return {
    enter,
    leave,
    collapse,
    expand,
    moveTo: (c) => moveTo(c, { remember: true }),
    seeThrough,
    update: () => update(),
    isOn: () => state.on,
    corner: () => state.corner,
    level: () => state.level,
    destroy() {
      stopTicks();
      if (state.noteTimer) cancel(state.noteTimer);
      if (state.pulseTimer) cancel(state.pulseTimer);
      doc.removeEventListener?.(PAGE_ACTION_EVENT, onPageAction);
      doc.removeEventListener?.(NEEDS_YOU_EVENT, onNeedsYou);
      doc.removeEventListener?.("keydown", onKeyDown);
      doc.removeEventListener?.("fullscreenchange", onFsChange);
      bus?.removeEventListener?.(MISSIONS_WAITING_EVENT, onWaiting);
      if (state.on) {
        state.on = false;
        render();
      }
      for (const part of [bar, stoppedRow, note, head, pill, enterBtn]) part.remove?.();
      panel.classList.remove("float-panel", "is-collapsed", "needs-you", "is-active", "is-stopped", "pulse-once", "show-talk");
    },
  };
}
