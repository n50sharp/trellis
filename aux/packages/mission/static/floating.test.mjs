// R199-G floating mode (docs/ux/v112/r198-spec.md 3 card G, 6 fixes 2.6 2.7 4.2-4.5; r199-floating.html 1-5).
// Runs through src/ui/floating.static.test.ts. A FakeDocument (src/kanban/fakedom.ts) with the few browser parts floating.mjs
// touches added here: style, focus, document events, the Fullscreen API and navigator.keyboard.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  ACTIVE_ALPHA,
  FLOAT_EDGE,
  FLOAT_H,
  FLOAT_W,
  HOTKEY,
  IDLE_ALPHA,
  SAFE_ALPHA,
  blendOver,
  contrastRatio,
  cornerPosition,
  cornerStorageKey,
  idleAlphaFor,
  mountFloating,
  snapCorner,
} from "./floating.mjs";
import { operateFloatingDeps } from "./operate.mjs";
import { minionFloatingDeps } from "./minion-operate.mjs";

const here = new URL(".", import.meta.url);
const read = (f) => readFileSync(new URL(f, here), "utf8");

// ---------- a small browser around FakeDocument ----------

function makeDoc() {
  const doc = new FakeDocument();
  const listeners = new Map();
  doc.addEventListener = (t, f) => listeners.set(t, [...(listeners.get(t) ?? []), f]);
  doc.removeEventListener = (t, f) => listeners.set(t, (listeners.get(t) ?? []).filter((x) => x !== f));
  doc.dispatchEvent = (ev) => {
    for (const f of listeners.get(ev.type) ?? []) f(ev);
    return !ev.defaultPrevented;
  };
  doc.focusCalls = [];
  const decorate = (e) => {
    const props = {};
    e.style = { props, setProperty: (k, v) => { props[k] = String(v); }, removeProperty: (k) => { delete props[k]; } };
    e.focus = () => {
      doc.focusCalls.push(e);
      doc.activeElement = e;
    };
    e.removeEventListener = (t, f) => e.listeners.set(t, (e.listeners.get(t) ?? []).filter((x) => x !== f));
    return e;
  };
  const make = doc.createElement.bind(doc);
  doc.createElement = (tag) => decorate(make(tag));
  decorate(doc.body);
  doc.head = doc.createElement("head");
  doc.activeElement = doc.body;
  doc.fullscreenElement = null;
  doc.fsCalls = { request: 0, exit: 0 };
  doc.documentElement = {
    requestFullscreen: async () => {
      doc.fsCalls.request++;
      if (doc.refuseFullscreen) throw new Error("no user activation");
      doc.fullscreenElement = doc.documentElement;
    },
  };
  doc.exitFullscreen = async () => {
    doc.fsCalls.exit++;
    doc.fullscreenElement = null;
  };
  return doc;
}

function makeWin({ keyboard = true, reduceMotion = false, w = 1440, h = 900 } = {}) {
  const locks = [];
  let unlocked = 0;
  return {
    innerWidth: w,
    innerHeight: h,
    locks,
    unlocked: () => unlocked,
    matchMedia: (q) => ({ matches: reduceMotion && /reduced-motion/.test(q) }),
    navigator: keyboard ? { keyboard: { lock: async (keys) => { locks.push(keys); }, unlock: () => { unlocked++; } } } : {},
  };
}

function makeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), map: m };
}

function el(doc, tag, { id, cls, text } = {}) {
  const e = doc.createElement(tag);
  if (id) e.id = id;
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
}

/** The parts of the Operation page floating mode works with: canvas, chat panel (Talk to + log + input), Stop, banner. */
function overlordPage() {
  const doc = makeDoc();
  const canvas = el(doc, "section", { id: "canvas-main", cls: "canvas-panel" });
  const bar = el(doc, "div", { cls: "canvas-bar" });
  const picker = el(doc, "select", { id: "pane-picker-main" });
  picker.value = "n-local\0p-notepad";
  bar.append(picker);
  canvas.append(bar, el(doc, "div", { id: "canvas-view-main", cls: "canvas-view" }));
  const panel = el(doc, "aside", { id: "assist-panel", cls: "assist-panel" });
  const slot = el(doc, "div", { id: "assist-slot" });
  const talk = el(doc, "div", { cls: "at-row" });
  talk.append(el(doc, "select", { cls: "at-select" }));
  const log = el(doc, "div", { cls: "assist-log" });
  const input = el(doc, "textarea", { cls: "assist-input" });
  slot.append(talk, log, input);
  panel.append(slot);
  const stopSlot = el(doc, "div", { id: "stop-slot" });
  const estop = el(doc, "button", { id: "estop", cls: "stop-btn", text: "Stop" });
  stopSlot.append(estop);
  const missionName = el(doc, "span", { id: "mission-select-name", text: "Order printer paper" });
  const missionState = el(doc, "span", { id: "mission-state", text: "Running" });
  const stage = el(doc, "div", { id: "stage-bar" });
  stage.append(el(doc, "button", { cls: "stage-bar-btn", text: "Operator" }), el(doc, "button", { cls: "stage-bar-btn is-active", text: "Apprentice" }));
  doc.body.append(missionName, missionState, stage, stopSlot, canvas, panel);
  return { doc, canvas, bar, picker, panel, log, input, estop };
}

function addApproval(doc, log) {
  const card = el(doc, "div", { cls: "assist-msg assist-msg-agent assist-msg-approval" });
  card.append(el(doc, "p", { cls: "assist-msg-text", text: "Approve step 4? Type the toner line." }));
  const row = el(doc, "div", { cls: "assist-approval-actions" });
  const approve = el(doc, "button", { cls: "btn assist-approve", text: "Approve" });
  row.append(approve, el(doc, "button", { cls: "btn assist-deny", text: "Deny" }));
  card.append(row);
  log.append(card);
  return { card, approve };
}

function pageAction(doc, page_action, args) {
  const ev = new CustomEvent("kheira:page-action", { cancelable: true, detail: { page_action, args, said: "" } });
  doc.dispatchEvent(ev);
  return { taken: ev.defaultPrevented, said: ev.detail.said };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

function mountOverlord(extra = {}) {
  const page = overlordPage();
  const win = extra.win ?? makeWin();
  const storage = extra.storage ?? makeStorage();
  const timers = [];
  const handle = mountFloating(page.doc, {
    ...operateFloatingDeps(page.doc, { fetch: extra.fetch }),
    window: win,
    storage,
    setTimeout: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimeout: () => {},
    every: null,
  });
  return { ...page, win, storage, handle, timers };
}

const q = (root, cls) => root.querySelector(`.${cls}`);

// ---------- pure parts ----------

test("R199-G sizes: 360 x 520, 20 px from the edges, idle 78% and active 94% (tokens with these defaults)", () => {
  assert.equal(FLOAT_W, 360);
  assert.equal(FLOAT_H, 520);
  assert.equal(FLOAT_EDGE, 20);
  assert.equal(IDLE_ALPHA, 0.78);
  assert.equal(ACTIVE_ALPHA, 0.94);
  assert.equal(SAFE_ALPHA, 0.85);
  assert.deepEqual(cornerPosition("br", { vw: 1440, vh: 900 }), { left: 1060, top: 360 });
  assert.deepEqual(cornerPosition("tl", { vw: 1440, vh: 900 }), { left: 20, top: 20 });
  assert.deepEqual(cornerPosition("br", { vw: 1920, vh: 1080 }), { left: 1540, top: 540 });
  assert.deepEqual(cornerPosition("tr", { vw: 1920, vh: 1080 }), { left: 1540, top: 20 });
});

test("R199-G corner snap: the nearest of four corners, using where a flick would land", () => {
  const vw = 1440;
  const vh = 900;
  assert.equal(snapCorner({ x: 100, y: 80, vw, vh }), "tl");
  assert.equal(snapCorner({ x: 1000, y: 60, vw, vh }), "tr");
  assert.equal(snapCorner({ x: 50, y: 360, vw, vh }), "bl");
  assert.equal(snapCorner({ x: 1060, y: 360, vw, vh }), "br");
  // bottom left where it was let go, but flicked right and up fast: lands top right
  assert.equal(snapCorner({ x: 400, y: 300, vw, vh, vx: 3, vy: -2 }), "tr");
  // a slow drag stays where it is
  assert.equal(snapCorner({ x: 400, y: 300, vw, vh, vx: 0.01, vy: 0 }), "bl");
});

test("R199-G measured contrast: idle text over white, #808080 and a busy photo (78% passes; a dim colour falls back to 85%)", () => {
  const panel = "#2b1b12";
  // a busy photo: a deterministic 32 x 32 patch of every kind of colour, bright sky and white highlights included
  const photo = [];
  let s = 7;
  for (let i = 0; i < 1024; i++) {
    s = (s * 1103515245 + 12345) % 2147483648;
    photo.push([s % 256, (s >> 8) % 256, (s >> 16) % 256]);
  }
  photo.push([255, 255, 255], [250, 246, 238]);
  const behind = ["#ffffff", "#808080", ...photo];
  const texts = ["#f6e4cf", "#e6cfb3"];
  assert.equal(idleAlphaFor({ panel, texts, behind }), IDLE_ALPHA);
  for (const b of ["#ffffff", "#808080"]) {
    for (const t of texts) assert.ok(contrastRatio(t, blendOver(panel, b, IDLE_ALPHA)) >= 4.5, `${t} over ${b}`);
  }
  // the old dim text colour fails at 78% over white: the rule picks 85% (or solid) behind it
  assert.ok(contrastRatio("#cfb294", blendOver(panel, "#ffffff", IDLE_ALPHA)) < 4.5);
  assert.equal(idleAlphaFor({ panel, texts: ["#cfb294"], behind }), SAFE_ALPHA);
  assert.equal(idleAlphaFor({ panel, texts: ["#7a6a5a"], behind }), 1);
  assert.equal(cornerStorageKey("overlord", 1440, 900), "kheira.floating.corner.overlord.1440x900");
});

// ---------- enter and leave ----------

test("R199-G enter and leave by the full-screen icon: Fullscreen API, Esc handed to the page, never a focus move", async () => {
  const { doc, bar, handle, win, panel } = mountOverlord();
  const icon = q(bar, "float-enter-btn");
  assert.ok(icon, "the full-screen icon sits in the canvas header");
  assert.equal(icon.hidden, false, "shown while an app is on the canvas");
  assert.match(icon.getAttribute("aria-label"), /full screen/i);
  assert.equal(handle.isOn(), false);
  icon.click();
  await tick();
  assert.equal(handle.isOn(), true);
  assert.ok(doc.body.classList.contains("kh-floating"));
  assert.ok(panel.classList.contains("float-panel"));
  assert.equal(doc.fsCalls.request, 1);
  assert.deepEqual(win.locks, [["Escape"]], "navigator.keyboard.lock(['Escape']) where the browser has it");
  assert.equal(panel.dataset.corner, "br", "bottom right by default");
  assert.equal(doc.focusCalls.length, 0);
  const leave = q(panel, "float-leave-btn");
  assert.match(leave.getAttribute("aria-label"), /leave full screen/i);
  leave.click();
  await tick();
  assert.equal(handle.isOn(), false);
  assert.ok(!doc.body.classList.contains("kh-floating"));
  assert.equal(doc.fsCalls.exit, 1);
  assert.equal(win.unlocked(), 1);
  handle.destroy();
});

test("R199-G the icon hides while nothing is on the canvas", () => {
  const { bar, picker, handle } = mountOverlord();
  picker.value = "";
  handle.update();
  assert.equal(q(bar, "float-enter-btn").hidden, true);
  handle.destroy();
});

test("R199-G enter and leave by chat words (a2 page actions full_screen on/off)", async () => {
  const { doc, handle } = mountOverlord();
  const on = pageAction(doc, "full_screen", { on: true });
  assert.equal(on.taken, true, "the floating shell takes the chat's full_screen action");
  assert.match(on.said, /floats/i);
  await tick();
  assert.equal(handle.isOn(), true);
  const again = pageAction(doc, "full_screen", { on: true });
  assert.match(again.said, /already/i);
  const off = pageAction(doc, "full_screen", { on: false });
  assert.equal(off.taken, true);
  assert.match(off.said, /off/i);
  await tick();
  assert.equal(handle.isOn(), false);
  handle.destroy();
});

test("R199-G the browser refuses full screen from the chat: Kheira still floats in the window and says how to get the whole screen", async () => {
  const page = overlordPage();
  page.doc.refuseFullscreen = true;
  const handle = mountFloating(page.doc, { ...operateFloatingDeps(page.doc, {}), window: makeWin(), storage: makeStorage() });
  pageAction(page.doc, "full_screen", { on: true });
  await tick();
  await tick();
  assert.equal(handle.isOn(), true);
  assert.match(q(page.panel, "float-note").textContent, /F11/);
  handle.destroy();
});

test("R199-G Esc without keyboard lock: a plain message, not a silent exit", async () => {
  const { panel, handle } = mountOverlord({ win: makeWin({ keyboard: false }) });
  await handle.enter("icon");
  const note = q(panel, "float-note");
  assert.equal(note.hidden, false);
  assert.match(note.textContent, /Esc/);
  assert.match(note.textContent, /exit full screen/);
  handle.destroy();
});

// ---------- drag and corners ----------

test("R199-G drag the header: tracks 1:1, snaps to the nearest corner 20 px from the edges, remembered per machine and screen size", async () => {
  const { panel, handle, storage, doc } = mountOverlord();
  await handle.enter("icon");
  const head = q(panel, "float-head");
  head.dispatch("pointerdown", { clientX: 1200, clientY: 400, button: 0, pointerId: 1, timeStamp: 0 });
  head.dispatch("pointermove", { clientX: 700, clientY: 300, pointerId: 1, timeStamp: 100 });
  assert.equal(panel.style.props.transform, "translate(-500px, -100px)", "1:1 from the grab point");
  head.dispatch("pointermove", { clientX: 300, clientY: 150, pointerId: 1, timeStamp: 400 });
  head.dispatch("pointerup", { clientX: 300, clientY: 150, pointerId: 1, timeStamp: 420 });
  assert.equal(panel.dataset.corner, "tl");
  assert.equal(panel.style.props.transform, undefined, "the corner class places it, not a leftover drag offset");
  assert.equal(storage.getItem(cornerStorageKey("overlord", 1440, 900)), "tl");
  handle.destroy();
  // a new page on the same machine and screen size starts in that corner
  const again = mountFloating(doc, { ...operateFloatingDeps(doc, {}), window: makeWin(), storage });
  await again.enter("icon");
  assert.equal(panel.dataset.corner, "tl");
  again.destroy();
});

test("R199-G one hotkey and a Move to corner menu for keyboard users", async () => {
  const { doc, panel, handle, input } = mountOverlord();
  await handle.enter("icon");
  assert.deepEqual(HOTKEY, { key: "K", altKey: true, shiftKey: true, label: "Alt+Shift+K" });
  const menuBtn = q(panel, "float-corner-btn");
  assert.match(menuBtn.getAttribute("aria-label"), /Move to corner/);
  menuBtn.click();
  const menu = q(panel, "float-corner-menu");
  assert.equal(menu.hidden, false);
  const items = menu.querySelectorAll("button");
  assert.deepEqual(items.map((b) => b.textContent), ["Top left", "Top right", "Bottom left", "Bottom right"]);
  items[1].click();
  assert.equal(panel.dataset.corner, "tr");
  assert.equal(menu.hidden, true);
  // the hotkey collapses to the pill and brings the panel back (the owner pressed it: focus goes to the chat input)
  doc.dispatchEvent({ type: "keydown", key: "K", altKey: true, shiftKey: true, preventDefault() {} });
  assert.ok(panel.classList.contains("is-collapsed"));
  doc.dispatchEvent({ type: "keydown", key: "K", altKey: true, shiftKey: true, preventDefault() {} });
  assert.ok(!panel.classList.contains("is-collapsed"));
  assert.equal(doc.activeElement, input);
  handle.destroy();
});

// ---------- the panel's essentials ----------

test("R199-G focus order: Stop, Take over, then the chat input; the header buttons come after", async () => {
  const { panel, handle, input } = mountOverlord();
  await handle.enter("icon");
  const order = panel.all();
  const stop = q(panel, "float-stop-btn");
  const take = q(panel, "float-take-btn");
  const leave = q(panel, "float-leave-btn");
  assert.ok(order.indexOf(stop) < order.indexOf(take), "Stop first");
  assert.ok(order.indexOf(take) < order.indexOf(input), "then Take over, then the chat input");
  assert.ok(order.indexOf(input) < order.indexOf(leave), "header controls after the input in tab order (drawn on top by CSS)");
  assert.equal(q(panel, "float-mode-chip").textContent, "Apprentice");
  assert.equal(q(panel, "float-mode-chip").getAttribute("aria-readonly"), "true");
  assert.equal(q(panel, "float-name").textContent, "Order printer paper");
  handle.destroy();
});

test("R199-G auto see-through: idle 78%, 94% under the pointer or focus; chat words step it (solid / auto / more see-through)", async () => {
  const { doc, panel, handle } = mountOverlord();
  await handle.enter("icon");
  assert.equal(panel.dataset.level, "auto");
  assert.equal(panel.style.props["--kh-float-idle"], "0.78");
  assert.ok(!panel.classList.contains("is-active"));
  panel.dispatch("pointerenter");
  assert.ok(panel.classList.contains("is-active"));
  panel.dispatch("pointerleave");
  assert.ok(!panel.classList.contains("is-active"));
  panel.dispatch("focusin");
  assert.ok(panel.classList.contains("is-active"));
  panel.dispatch("focusout");
  assert.match(pageAction(doc, "see_through", { more: false }).said, /solid/i);
  assert.equal(panel.dataset.level, "solid");
  pageAction(doc, "see_through", { more: true });
  assert.equal(panel.dataset.level, "auto");
  assert.match(pageAction(doc, "see_through", { more: true }).said, /see-through/i);
  assert.equal(panel.dataset.level, "clear");
  handle.destroy();
});

test("R199-G an approval forces solid, pulses once and NEVER takes keyboard focus (open and collapsed)", async () => {
  const { doc, panel, handle, log, timers } = mountOverlord();
  await handle.enter("icon");
  // the owner is typing in the app (the canvas frame) when the approval arrives
  const frame = doc.createElement("iframe");
  doc.activeElement = frame;
  const { approve } = addApproval(doc, log);
  doc.dispatchEvent(new CustomEvent("kheira:chat-needs-you", { detail: { count: 1, text: "Approve step 4?" } }));
  assert.ok(panel.classList.contains("needs-you"));
  assert.ok(panel.classList.contains("is-active"), "solid while it waits");
  assert.ok(panel.classList.contains("pulse-once"));
  assert.ok(timers.some((t) => t.ms >= 1000), "the pulse class is taken off again (one pulse, no loop)");
  assert.equal(doc.focusCalls.length, 0);
  assert.equal(doc.activeElement, frame);
  // collapsed: the pill turns amber and says what it needs, still no focus move
  handle.collapse();
  const pill = doc.body.querySelector(".float-pill");
  assert.equal(pill.hidden, false);
  assert.ok(pill.classList.contains("needs-you"));
  assert.match(pill.textContent, /1 needs you · Approve step 4\?/);
  assert.equal(doc.focusCalls.length, 0);
  // one tap on the pill opens the card, still without moving focus; Approve works by click
  q(pill, "float-pill-text").click();
  assert.ok(!panel.classList.contains("is-collapsed"));
  assert.equal(doc.focusCalls.length, 0);
  let decided = 0;
  approve.addEventListener("click", () => decided++);
  approve.click();
  assert.equal(decided, 1);
  // the approval is answered: back to auto see-through
  log.replaceChildren();
  handle.update();
  assert.ok(!panel.classList.contains("needs-you"));
  handle.destroy();
});

test("R199-G Stop on the panel and on the pill acts at once; stopped: the pill turns red with Resume", async () => {
  const { doc, panel, handle, estop } = mountOverlord();
  let stops = 0;
  estop.addEventListener("click", () => stops++);
  await handle.enter("icon");
  q(panel, "float-stop-btn").click();
  assert.equal(stops, 1, "no question first");
  handle.collapse();
  const pill = doc.body.querySelector(".float-pill");
  q(pill, "float-pill-act").click();
  assert.equal(stops, 2);
  // stop.mjs drew its stopped banner
  doc.body.classList.add("fleet-stopped");
  const banner = el(doc, "section", { id: "stop-banner", cls: "stop-banner is-stopped" });
  banner.append(el(doc, "strong", { cls: "stop-banner-title", text: "Order printer paper is stopped" }));
  const resume = el(doc, "button", { cls: "stop-resume-btn", text: "Resume" });
  const all = el(doc, "button", { cls: "stop-all-btn", text: "Stop everything too" });
  banner.append(resume, all);
  doc.body.append(banner);
  let resumed = 0;
  resume.addEventListener("click", () => resumed++);
  handle.update();
  assert.ok(pill.classList.contains("is-stopped"));
  assert.match(q(pill, "float-pill-text").textContent, /Stopped · Order printer paper/);
  assert.equal(q(pill, "float-pill-act").textContent, "Resume");
  q(pill, "float-pill-act").click();
  assert.equal(resumed, 1);
  // the open panel carries the same stopped row
  handle.expand();
  assert.equal(q(panel, "float-stopped").hidden, false);
  assert.equal(q(panel, "float-stop-all-btn").textContent, "Stop everything too");
  handle.destroy();
});

test("R199-G Take over toggles to Give back in the same slot (the pane lease)", async () => {
  const calls = [];
  const fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body });
    return { ok: true, status: 200, json: async () => (body.op === "take_over" ? { ok: true, state: "human", lease_id: "L-1" } : { ok: true, state: "agent" }) };
  };
  const { panel, handle } = mountOverlord({ fetch });
  await handle.enter("icon");
  const take = q(panel, "float-take-btn");
  assert.equal(take.textContent, "Take over");
  take.click();
  await tick();
  await tick();
  assert.deepEqual(calls[0], { url: "/canvas/n-local/p-notepad/lease", body: { op: "take_over" } });
  assert.equal(take.textContent, "Give back");
  assert.equal(take.getAttribute("aria-pressed"), "true");
  take.click();
  await tick();
  await tick();
  assert.deepEqual(calls[1].body, { op: "hand_back", lease_id: "L-1" });
  assert.equal(take.textContent, "Take over");
  handle.destroy();
});

test("R199-G a Recording · Stop pill sits in the essentials row while learn runs", async () => {
  const { doc, panel, handle } = mountOverlord();
  await handle.enter("icon");
  const rec = q(panel, "float-rec-btn");
  assert.equal(rec.hidden, true);
  const learnRec = el(doc, "span", { cls: "learn-rec" });
  const learnStop = el(doc, "button", { cls: "learn-stop" });
  let stopped = 0;
  learnStop.addEventListener("click", () => stopped++);
  doc.body.append(learnRec, learnStop);
  handle.update();
  assert.equal(rec.hidden, false);
  assert.equal(rec.textContent, "Recording · Stop");
  rec.click();
  assert.equal(stopped, 1);
  handle.destroy();
});

test("R199-G reduced motion: cross-fade, no pulse; reduced transparency: always solid (CSS)", async () => {
  const { doc, panel, handle, log } = mountOverlord({ win: makeWin({ reduceMotion: true }) });
  await handle.enter("icon");
  assert.ok(panel.classList.contains("reduce-motion"));
  addApproval(doc, log);
  handle.update();
  assert.ok(panel.classList.contains("needs-you"));
  assert.ok(!panel.classList.contains("pulse-once"), "no pulse when the owner asked for less motion");
  const css = read("./floating.css");
  assert.match(css, /@media \(prefers-reduced-motion: reduce\)/);
  assert.match(css, /@media \(prefers-reduced-transparency: reduce\)/);
  assert.match(css, /var\(--float-w, 360px\)/);
  assert.match(css, /var\(--float-h, 520px\)/);
  assert.match(css, /var\(--float-edge, 20px\)/);
  assert.match(css, /var\(--float-bg-active, 0\.94\)/);
  assert.match(css, /#e6cfb3/, "secondary text at the measured colour");
  handle.destroy();
});

test("R199-G the page parts: operate and minion mount the shell, the chat says when an approval waits", () => {
  const op = read("./operate.mjs");
  assert.match(op, /floating\.mjs/);
  assert.match(op, /export function operateFloatingDeps/);
  const min = read("./minion-operate.mjs");
  assert.match(min, /import\("\.\/floating\.mjs"\)/);
  assert.match(min, /export function minionFloatingDeps/);
  const ap = read("./assist-panel.mjs");
  assert.match(ap, /kheira:chat-needs-you/);
  assert.match(read("./floating.mjs"), /floating\.css/);
});

// ---------- the minion page (Cheng 11 Dec: "don't forget the full app page and floating chat for minion also") ----------

test("R199-G minion: the same full-screen app with the floating chat; Stop is this machine, the mode chip is read-only, the step approval is answered here", async () => {
  const doc = makeDoc();
  const canvas = el(doc, "section", { id: "canvas-main", cls: "canvas-panel" });
  const controls = el(doc, "div", { cls: "canvas-controls" });
  const picker = el(doc, "select", { id: "pane-picker" });
  picker.value = "n-local\0p-calc";
  controls.append(picker);
  canvas.append(controls);
  const panel = el(doc, "aside", { id: "assist-panel" });
  const slot = el(doc, "div", { id: "assist-slot" });
  const log = el(doc, "div", { cls: "assist-log" });
  slot.append(log, el(doc, "textarea", { cls: "assist-input" }));
  panel.append(slot);
  const modePill = el(doc, "span", { id: "mode-pill", text: "Mode: Apprentice" });
  modePill.dataset.mode = "apprentice";
  doc.body.append(modePill, canvas, panel);
  const calls = [];
  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method ?? "GET", body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, json: async () => ({ stopped: init.method === "POST" }) };
  };
  const handle = mountFloating(doc, { ...minionFloatingDeps(doc, { fetch }), window: makeWin(), storage: makeStorage() });
  const icon = q(controls, "float-enter-btn");
  assert.ok(icon && !icon.hidden, "the full-screen icon on the minion's canvas");
  icon.click();
  await tick();
  assert.ok(doc.body.classList.contains("kh-floating"));
  assert.equal(q(panel, "float-mode-chip").textContent, "Apprentice");
  assert.match(q(panel, "float-mode-chip").getAttribute("title"), /set on the overlord/);
  assert.equal(q(panel, "float-caption").textContent, "This machine");
  // Stop acts at once on this machine only (the minion's own POST /ops/stop)
  q(panel, "float-stop-btn").click();
  await tick();
  await tick();
  assert.deepEqual(calls.find((c) => c.url === "/ops/stop"), { url: "/ops/stop", method: "POST", body: { kill_inflight: true } });
  handle.collapse();
  assert.equal(q(doc.body.querySelector(".float-pill"), "float-pill-act").textContent, "Resume");
  // the Apprentice step approval arrives in this machine's chat: solid, no focus move, answered here by click
  handle.expand();
  const { approve } = addApproval(doc, log);
  handle.update();
  assert.ok(panel.classList.contains("needs-you"));
  assert.equal(doc.focusCalls.length, 0);
  let decided = 0;
  approve.addEventListener("click", () => decided++);
  approve.click();
  assert.equal(decided, 1);
  // leave by the icon in the panel header; on the minion also the words work
  assert.equal(pageAction(doc, "full_screen", { on: false }).taken, true);
  await tick();
  assert.ok(!doc.body.classList.contains("kh-floating"));
  handle.destroy();
});

test("R199-G minion with R198-E's own Stop and mode chip: floating presses #estop, reads the stopped banner, Resume is the banner's", async () => {
  const doc = makeDoc();
  const canvas = el(doc, "section", { id: "canvas-main" });
  const controls = el(doc, "div", { cls: "canvas-controls" });
  const picker = el(doc, "select", { id: "pane-picker" });
  picker.value = "n-local\0p-calc";
  controls.append(picker);
  canvas.append(controls);
  const panel = el(doc, "aside", { id: "assist-panel" });
  panel.append(el(doc, "textarea", { cls: "assist-input" }));
  const chip = el(doc, "span", { id: "mode-chip", cls: "mode-chip minion-mode-chip" });
  chip.append(el(doc, "span", { cls: "mode-chip-scope", text: "Mode · set on the overlord" }), el(doc, "span", { cls: "mode-chip-value", text: "Operator" }));
  const estop = el(doc, "button", { id: "estop", cls: "stop-btn", text: "Stop" });
  const banner = el(doc, "section", { id: "stop-banner", cls: "card stop-banner" });
  banner.hidden = true;
  doc.body.append(chip, estop, banner, canvas, panel);
  let stops = 0;
  estop.addEventListener("click", () => {
    stops++;
    // mountMinionStop draws its stopped banner with Resume
    banner.hidden = false;
    banner.classList.add("is-stopped");
    banner.append(el(doc, "button", { cls: "stop-resume-btn", text: "Resume" }));
  });
  const calls = [];
  const handle = mountFloating(doc, { ...minionFloatingDeps(doc, { fetch: async (url) => (calls.push(url), { ok: true, json: async () => ({}) }) }), window: makeWin(), storage: makeStorage(), every: null });
  await handle.enter("icon");
  assert.equal(q(panel, "float-mode-chip").textContent, "Operator");
  q(panel, "float-stop-btn").click();
  await tick();
  assert.equal(stops, 1);
  assert.deepEqual(calls, [], "the page's own Stop did the request, not a second one");
  handle.collapse();
  const act = q(doc.body.querySelector(".float-pill"), "float-pill-act");
  assert.equal(act.textContent, "Resume");
  let resumed = 0;
  banner.querySelector(".stop-resume-btn").addEventListener("click", () => resumed++);
  act.click();
  await tick();
  assert.equal(resumed, 1);
  handle.destroy();
});
