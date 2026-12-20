// The live, read-only view of a pane open on a minion. The page asks the main machine for one small
// picture of the pane every 2 s and shows it. Mind the load: it asks only while the view is on screen (the tab is
// visible and a slot is showing it), and never has two requests in flight for one view.
// v1.4.0 cu9 (docs/v1.4.0/cu0-computer-use-design.md section 3 "Capture" and "Agent overlay"): a native window's frame answer
// carries Kheira's last act on it. While that act is recent the view asks 4 times a second for a window under about 2 million
// pixels and 2 times a second for a larger one or one whose size is unknown (the speeds PrintWindow reached on Ryzen,
// docs/v1.4.0/cu1-diagnose.md E7: Notepad 165 ms, Calculator 24 ms, Excel 333 ms, Earth up to 499 ms median); a slow
// picture drops the next tick instead of queueing it. On the picture it draws a ring at the act's point and a one-line label
// ("Kheira clicked Save") for 2 s, and a badge "Kheira is using Notepad" while acting. All of it is drawn in OUR canvas, never
// on the owner's screen, and none of it takes a click: no input goes from the canvas into a native window.
export const SHOT_EVERY_MS = 2000;
/** An act this recent (by the machine's own clock) means Kheira is acting: fast poll and the badge. */
export const ACTING_MS = 5000;
/** How long the ring and the label stay after the page first sees an act. */
export const ACT_SHOWN_MS = 2000;
/** 4 a second: a window under SMALL_WINDOW_PX (Notepad 1.6 M, Calculator 0.4 M in cu1). */
export const FAST_SMALL_MS = 250;
/** 2 a second: a larger window (Excel 2.7 M, Earth 4.9 M in cu1) or one whose size is not known. */
export const FAST_LARGE_MS = 500;
const SMALL_WINDOW_PX = 2_000_000;
const RING_PX = 28;

/** Plain words for why a picture could not be had. */
export function shotProblem(err, name) {
  const code = err?.code || "";
  const who = name || "That machine";
  if (code === "E_OFFLINE") return `${who} is offline. This view comes back when it does.`;
  if (code === "E_NOT_FOUND") return "That app has been closed on the machine.";
  if (code === "E_UNAVAILABLE" && /first picture/.test(err?.message || "")) return "Waiting for the first picture of this tab.";
  if (code === "E_UNAVAILABLE") return `${who} has no browser to show.`;
  return "Can't see this app right now. Trying again.";
}

// The driver's act words (pane desktop/driver.ts: `click on Button "Save" at 410,310`) said as what Kheira did.
const PAST = [
  ["double click on ", "double-clicked "],
  ["right click on ", "right-clicked "],
  ["click on ", "clicked "],
  ["invoke on ", "clicked "],
  ["toggle on ", "switched "],
  ["select on ", "picked "],
  ["expand on ", "opened "],
  ["collapse on ", "closed "],
  ["focus on ", "went to "],
  ["setvalue on ", "filled in "],
  ["scroll on ", "scrolled in "],
  ["type ", "typed "],
  ["press ", "pressed "],
  ["drag from ", "dragged from "],
];

/** One plain line for the act ("Kheira clicked Save"): a control's quoted name stands for it, points are left out. At most 80 characters. */
export function actLine(act) {
  const words = String(act?.label || "")
    .replace(/ at -?\d+,-?\d+/g, "")
    .replace(/\b[A-Z][A-Za-z]* "([^"]*)"/g, "$1")
    .trim();
  if (!words) return "";
  const hit = PAST.find(([from]) => words.startsWith(from));
  const line = hit ? `Kheira ${hit[1]}${words.slice(hit[0].length)}` : `Kheira: ${words}`;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/**
 * Where the ring goes, in pixels of the picture's box (the img element), for a picture shown with object-fit: contain.
 * x/y (or the centre of box) are shares of the window, 0..1 from its top-left. Null when there is no place or no layout yet.
 */
export function ringPlace({ boxW, boxH, picW, picH, x, y, box }) {
  if (!(boxW > 0 && boxH > 0 && picW > 0 && picH > 0)) return null;
  let cx = x;
  let cy = y;
  if (!(Number.isFinite(cx) && Number.isFinite(cy))) {
    if (!box) return null;
    cx = box.x + box.w / 2;
    cy = box.y + box.h / 2;
  }
  if (!(Number.isFinite(cx) && Number.isFinite(cy))) return null;
  const scale = Math.min(boxW / picW, boxH / picH);
  const w = picW * scale;
  const h = picH * scale;
  const round = (v) => Math.round(v * 10) / 10;
  return { left: round((boxW - w) / 2 + cx * w - RING_PX / 2), top: round((boxH - h) / 2 + cy * h - RING_PX / 2), size: RING_PX };
}

/** The poll interval for an answer's act: fast only while it is recent. */
function wantedMs(act, actedAt, now, idle) {
  if (!act || now - actedAt >= ACTING_MS) return idle;
  const px = act.win_w > 0 && act.win_h > 0 ? act.win_w * act.win_h : Infinity;
  return px < SMALL_WINDOW_PX ? FAST_SMALL_MS : FAST_LARGE_MS;
}

/**
 * The ring, the label and the badge, put beside the picture (in its parent, which the canvas positions). Each is hidden until
 * an act shows it and never takes a pointer: the canvas stays read-only. Null when the picture has no parent to put them in.
 */
export function makeShotOverlay(doc, img) {
  const parent = img?.parentNode;
  if (!parent?.appendChild || !doc?.createElement) return null;
  const make = (cls, css) => {
    const e = doc.createElement("div");
    e.className = cls;
    e.hidden = true;
    // a minimal test DOM (kanban/fakedom.ts) has no style: the element is still made, unstyled
    if (e.style) Object.assign(e.style, { position: "absolute", pointerEvents: "none", zIndex: "2", ...css });
    parent.appendChild(e);
    return e;
  };
  const pill = { padding: "3px 8px", borderRadius: "6px", background: "rgba(11, 6, 3, 0.82)", color: "#fff", font: "12px/1.4 system-ui, sans-serif", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", maxWidth: "70%" };
  const ring = make("canvas-act-ring", { width: `${RING_PX}px`, height: `${RING_PX}px`, boxSizing: "border-box", border: "3px solid #f5a623", borderRadius: "50%", boxShadow: "0 0 0 2px rgba(0, 0, 0, 0.45)" });
  ring.setAttribute?.("aria-hidden", "true");
  const label = make("canvas-act-label", { left: "8px", top: "8px", ...pill });
  label.setAttribute?.("role", "status");
  const badge = make("canvas-act-badge", { right: "8px", top: "8px", ...pill, background: "rgba(245, 166, 35, 0.92)", color: "#1b1206" });
  return { ring, label, badge };
}

/**
 * One slot's view. img/note: elements. fetchFrame(node, paneId) -> Promise<string data URL | {image, act?}>, rejects with {code}.
 * every/stopEvery: setInterval/clearInterval (injected for tests). visible(): false while the tab is hidden.
 * isOffline(node) -> name when the machine is known to be offline (says so at once, asks nothing).
 * overlay: {ring, label, badge} elements (makeShotOverlay), optional. now: the clock (tests).
 */
export function createShotView({ img, note, fetchFrame, every, stopEvery, visible = () => true, ms = SHOT_EVERY_MS, nameOf = () => "", isOffline = () => false, overlay = null, now = Date.now }) {
  let target = null; // {node, pane}
  let timer = null;
  let timerMs = 0;
  let inflight = -1; // the seq of the request in flight: one per shown pane
  let seq = 0;
  // the last act seen: its words, when it happened (page clock: received - its age) and when the page first saw it
  let act = null;
  let actedAt = 0;
  let firstSeen = 0;

  const say = (text) => {
    if (!note) return;
    note.textContent = text;
    note.hidden = !text;
  };
  const clearTimer = () => {
    if (timer !== null) stopEvery?.(timer);
    timer = null;
  };

  function hideOverlay() {
    for (const e of [overlay?.ring, overlay?.label, overlay?.badge]) if (e) e.hidden = true;
  }

  function draw() {
    if (!overlay) return;
    const t = now();
    const acting = act && t - actedAt < ACTING_MS;
    if (!acting) return hideOverlay();
    const { ring, label, badge } = overlay;
    const fresh = t - firstSeen < ACT_SHOWN_MS;
    if (badge) {
      badge.textContent = act.app ? `Kheira is using ${act.app}` : "Kheira is using this app";
      badge.hidden = false;
    }
    if (label) {
      label.textContent = actLine(act);
      label.hidden = !fresh || !label.textContent;
    }
    if (ring) {
      const at = fresh && img ? ringPlace({ boxW: img.clientWidth, boxH: img.clientHeight, picW: img.naturalWidth, picH: img.naturalHeight, x: act.x, y: act.y, box: act.box }) : null;
      if (at && ring.style) {
        ring.style.left = `${(img.offsetLeft || 0) + at.left}px`;
        ring.style.top = `${(img.offsetTop || 0) + at.top}px`;
      }
      ring.hidden = !at;
    }
  }

  /** Takes an answer's act (or none): a new one (by its own time) is shown afresh. */
  function takeAct(a) {
    if (!a || typeof a !== "object") {
      act = null;
      return;
    }
    const t = now();
    if (!act || act.at !== a.at || act.label !== a.label) firstSeen = t;
    act = a;
    actedAt = t - (Number.isFinite(a.age_ms) ? a.age_ms : 0);
  }

  async function tick() {
    if (!target || inflight === seq || !visible()) return;
    const { node, pane } = target;
    if (isOffline(node)) return say(shotProblem({ code: "E_OFFLINE" }, nameOf(node)));
    const mine = seq;
    inflight = mine;
    try {
      const answer = await fetchFrame(node, pane);
      if (mine !== seq) return;
      const url = typeof answer === "string" ? answer : answer?.image;
      if (img && url) {
        img.src = url;
        img.hidden = false;
      }
      takeAct(typeof answer === "string" ? null : answer?.act);
      say("");
    } catch (err) {
      if (mine === seq) say(shotProblem(err, nameOf(node)));
    } finally {
      if (inflight === mine) inflight = -1;
    }
    if (mine !== seq) return;
    draw();
    // while acting the view asks faster; the act ageing out brings it back to the idle rate
    if (timer !== null && wantedMs(act, actedAt, now(), ms) !== timerMs) arm();
  }

  function arm() {
    clearTimer();
    if (!target || !visible() || !every) return;
    timerMs = wantedMs(act, actedAt, now(), ms);
    timer = every(() => void tick(), timerMs);
    timer?.unref?.();
  }

  function reset() {
    act = null;
    hideOverlay();
  }

  return {
    /** Shows the pane `pane` of machine `node`: asks at once, then keeps asking while visible. */
    start(node, pane) {
      if (target && target.node === node && target.pane === pane) return;
      seq++;
      target = { node, pane };
      reset();
      if (img) {
        img.removeAttribute?.("src");
        img.hidden = true;
      }
      say("");
      arm();
      void tick();
    },
    stop() {
      seq++;
      target = null;
      clearTimer();
      reset();
      if (img) {
        img.removeAttribute?.("src");
        img.hidden = true;
      }
      say("");
    },
    /** The tab was hidden or shown again. */
    visibilityChanged() {
      if (!visible()) return clearTimer();
      arm();
      void tick();
    },
    get active() { return target !== null; },
    get polling() { return timer !== null; },
  };
}
