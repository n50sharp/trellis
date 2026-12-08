// R43: Maximize / minimize tests for Main Canvas, Terminal, and Canvas 2 (Agent Chat stays fixed).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountCardSize } from "./card-size.mjs";
import { mountTerminal } from "./terminal.mjs";

function makeCardLayoutDom() {
  const doc = new FakeDocument();
  const make = (tag, id, cls = "") => {
    const el = doc.createElement(tag);
    if (id) el.id = id;
    if (cls) el.className = cls;
    return el;
  };

  const shell = make("main", "operate-root", "operate-shell");
  const left = make("div", "", "operate-left");
  const strip = make("div", "operate-minimized-strip", "minimized-strip");
  strip.hidden = true;

  const mainPanel = make("section", "canvas-main", "card panel canvas-panel");
  const mainSlot = make("span", "card-size-slot-main", "card-size-actions");
  const frameMain = make("iframe", "canvas-frame-main");
  frameMain.src = "/canvas/?pane=p1&embed=1";
  mainPanel.append(mainSlot, frameMain);

  const bottom = make("div", "", "operate-bottom");
  const termPanel = make("section", "terminal-panel", "card panel terminal-panel");
  const termSlot = make("div", "terminal-slot", "terminal-slot");
  termPanel.append(termSlot);

  const secondPanel = make("section", "canvas-second", "card panel canvas-panel");
  const secondSlot = make("span", "card-size-slot-second", "card-size-actions");
  const frameSecond = make("iframe", "canvas-frame-second");
  frameSecond.src = "/canvas/?pane=p2&embed=1";
  secondPanel.append(secondSlot, frameSecond);

  bottom.append(termPanel, secondPanel);
  left.append(strip, mainPanel, bottom);

  const assistPanel = make("aside", "assist-panel", "card panel assist-panel");
  const assistSlot = make("div", "assist-slot", "assist-slot");
  assistPanel.append(assistSlot);

  shell.append(left, assistPanel);
  doc.body.append(shell);

  return {
    doc,
    shell,
    left,
    strip,
    mainPanel,
    mainSlot,
    frameMain,
    bottom,
    termPanel,
    termSlot,
    secondPanel,
    secondSlot,
    frameSecond,
    assistPanel,
  };
}

test("R43: operate.html and operate.css wire card-size slots, 16:9 scroll, and ember tokens", () => {
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  assert.match(html, /id="operate-minimized-strip"/);
  assert.match(html, /id="card-size-slot-main"/);
  assert.doesNotMatch(html, /id="card-size-slot-second"/, "R180 item 6: the Operation page has one canvas");
  assert.doesNotMatch(html, /id="card-size-slot-assist"/);
  assert.match(css, /\.canvas-view\s*\{[^}]*overflow:\s*auto/s);
  assert.match(css, /\.canvas-view iframe\s*\{[^}]*aspect-ratio:\s*16\s*\/\s*9/s);
  assert.match(css, /\.card-size-btn,\s*\.card-size-chip\s*\{[^}]*border-radius:\s*8px/s);
  assert.match(css, /\.card-size-btn:focus-visible/);
});

test("R43: buttons on Main Canvas, Terminal, and Canvas 2 only; Agent Chat has none", () => {
  const d = makeCardLayoutDom();
  const handle = mountCardSize(d.doc, {
    leftEl: d.left,
    bottomEl: d.bottom,
    stripEl: d.strip,
    cards: {
      main: { panel: d.mainPanel, slot: d.mainSlot },
      terminal: { panel: d.termPanel },
      second: { panel: d.secondPanel, slot: d.secondSlot },
    },
  });

  // Mount terminal with headerActions to verify buttons appear in .term-bar
  const term = mountTerminal(d.termSlot, {
    doc: d.doc,
    headerActions: handle.terminalActions,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({ machines: [], rows: [], stopped: false }) }),
    EventSource: null,
  });

  for (const [panel, label] of [
    [d.mainPanel, "Main Canvas"],
    [d.termPanel, "Terminal"],
    [d.secondPanel, "Canvas 2"],
  ]) {
    const btns = panel.querySelectorAll(".card-size-btn");
    assert.equal(btns.length, 2, `${label} should have minimize and maximize buttons`);
    assert.equal(btns[0].getAttribute("aria-label"), `Minimize ${label}`);
    assert.equal(btns[1].getAttribute("aria-label"), `Maximize ${label}`);
    assert.equal(btns[0].getAttribute("title"), `Minimize ${label}`);
    assert.equal(btns[1].getAttribute("title"), `Maximize ${label}`);
  }

  assert.equal(d.assistPanel.querySelectorAll(".card-size-btn").length, 0);
  assert.equal(d.assistPanel.querySelectorAll(".card-size-actions").length, 0);

  term.close();
  handle.destroy();
});

test("R43: maximize makes others icons in strip, restore & icon click restore, iframe identity unchanged", () => {
  const d = makeCardLayoutDom();
  const handle = mountCardSize(d.doc, {
    leftEl: d.left,
    bottomEl: d.bottom,
    stripEl: d.strip,
    cards: {
      main: { panel: d.mainPanel, slot: d.mainSlot },
      terminal: { panel: d.termPanel },
      second: { panel: d.secondPanel, slot: d.secondSlot },
    },
  });

  const originalMainFrame = d.frameMain;
  const originalSecondFrame = d.frameSecond;

  // Maximize Main Canvas
  const maxMainBtn = d.mainPanel.querySelector(".card-size-maximize");
  maxMainBtn.click();

  assert.equal(d.mainPanel.hidden, false);
  assert.equal(d.mainPanel.classList.contains("is-maximized"), true);
  assert.equal(d.termPanel.hidden, true);
  assert.equal(d.secondPanel.hidden, true);
  assert.equal(d.bottom.hidden, true);
  assert.equal(d.left.classList.contains("has-maximized"), true);
  assert.equal(d.strip.hidden, false);
  assert.equal(maxMainBtn.getAttribute("aria-label"), "Restore Main Canvas");
  assert.equal(maxMainBtn.getAttribute("aria-pressed"), "true");

  // Agent Chat untouched
  assert.equal(d.assistPanel.hidden, false);
  assert.equal(d.assistPanel.classList.contains("is-minimized"), false);
  assert.equal(d.assistPanel.classList.contains("is-maximized"), false);

  const chips = d.strip.querySelectorAll(".card-size-chip");
  assert.equal(chips.length, 2);
  assert.equal(chips[0].getAttribute("aria-label"), "Restore Terminal");
  assert.equal(chips[1].getAttribute("aria-label"), "Restore Canvas 2");

  // Iframe element identity & src preserved (no reload)
  assert.equal(d.mainPanel.querySelector("#canvas-frame-main"), originalMainFrame);
  assert.equal(d.secondPanel.querySelector("#canvas-frame-second"), originalSecondFrame);
  assert.equal(originalMainFrame.src, "/canvas/?pane=p1&embed=1");
  assert.equal(originalSecondFrame.src, "/canvas/?pane=p2&embed=1");

  // Clicking chip in strip restores layout
  chips[0].click();
  assert.equal(d.mainPanel.hidden, false);
  assert.equal(d.termPanel.hidden, false);
  assert.equal(d.secondPanel.hidden, false);
  assert.equal(d.bottom.hidden, false);
  assert.equal(d.strip.hidden, true);
  assert.equal(d.mainPanel.classList.contains("is-maximized"), false);
  assert.equal(maxMainBtn.getAttribute("aria-label"), "Maximize Main Canvas");

  // Maximize Canvas 2, then click Restore button on Canvas 2
  const maxSecondBtn = d.secondPanel.querySelector(".card-size-maximize");
  maxSecondBtn.click();
  assert.equal(d.secondPanel.hidden, false);
  assert.equal(d.secondPanel.classList.contains("is-maximized"), true);
  assert.equal(d.mainPanel.hidden, true);
  assert.equal(d.termPanel.hidden, true);
  assert.equal(d.bottom.hidden, false);
  assert.equal(d.bottom.classList.contains("single-visible"), true);
  assert.equal(d.strip.querySelectorAll(".card-size-chip").length, 2);

  maxSecondBtn.click();
  assert.equal(d.mainPanel.hidden, false);
  assert.equal(d.termPanel.hidden, false);
  assert.equal(d.secondPanel.hidden, false);
  assert.equal(d.strip.hidden, true);
  assert.equal(d.secondPanel.querySelector("#canvas-frame-second"), originalSecondFrame);

  handle.destroy();
});

test("R43: minimize shrinks card to icon in strip and others take its space; icon click restores", () => {
  const d = makeCardLayoutDom();
  const handle = mountCardSize(d.doc, {
    leftEl: d.left,
    bottomEl: d.bottom,
    stripEl: d.strip,
    cards: {
      main: { panel: d.mainPanel, slot: d.mainSlot },
      terminal: { panel: d.termPanel },
      second: { panel: d.secondPanel, slot: d.secondSlot },
    },
  });

  // Minimize Terminal -> Canvas 2 takes full bottom row
  const minTermBtn = handle.terminalActions.querySelector(".card-size-minimize");
  minTermBtn.click();
  assert.equal(d.termPanel.hidden, true);
  assert.equal(d.secondPanel.hidden, false);
  assert.equal(d.bottom.classList.contains("single-visible"), true);
  assert.equal(d.left.classList.contains("has-strip"), true);
  assert.equal(d.strip.hidden, false);

  const chips = d.strip.querySelectorAll(".card-size-chip");
  assert.equal(chips.length, 1);
  assert.equal(chips[0].getAttribute("aria-label"), "Restore Terminal");

  // Click chip -> restores Terminal
  chips[0].click();
  assert.equal(d.termPanel.hidden, false);
  assert.equal(d.bottom.classList.contains("single-visible"), false);
  assert.equal(d.strip.hidden, true);

  handle.destroy();
});
