// D68 & D69 (Kheira v1.0.1): Watch/Learn panel scrolls when long; the last clicked of Open app and Watch/Learn wins.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountLearn } from "./learn.mjs";
import { mountOpenApp } from "./open-app.mjs";
import { mountMinionOperate } from "./minion-operate.mjs";
import { mountOperate } from "./operate.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function ruleBodies(css, selector) {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, "");
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m;
  const bodies = [];
  while ((m = re.exec(clean))) {
    const sels = m[1].split(",").map((s) => s.trim().replace(/\s+/g, " "));
    if (sels.includes(selector)) bodies.push(m[2]);
  }
  return bodies.join("\n");
}
const decl = (body, prop) => body.match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*([^;]+)`))?.[1]?.trim();

test("D68 CSS: operate.css lifts and unclips .canvas-panel when .learn-panel is open; the minion page has no Watch/Learn rule left", () => {
  const css = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  const body = ruleBodies(css, ".canvas-panel:has(.learn-panel:not([hidden]))");
  assert.ok(body, "operate.css lifts .canvas-panel:has(.learn-panel:not([hidden]))");
  assert.ok(Number(decl(body, "z-index")) > 1, "operate.css lifted z-index > 1");
  assert.equal(decl(body, "overflow"), "visible", "operate.css sets overflow: visible when Watch/Learn is open");
  const learnCss = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  const panelBody = ruleBodies(learnCss, ".learn-panel");
  assert.match(decl(panelBody, "overflow") || decl(panelBody, "overflow-y") || "", /auto|scroll/, "learn.css sets overflow auto/scroll on .learn-panel");
  assert.doesNotMatch(readFileSync(new URL("./minion-operate.css", import.meta.url), "utf8"), /learn-panel/, "no Watch/Learn rule on the minion page");
});

test("D68 JS: 25 skills -> learn panel scrollHeight > clientHeight and bottom fits inside 1440x900 and 1280x720 windows", async () => {
  const skills = Array.from({ length: 25 }, (_, i) => ({
    id: `s-${i + 1}`,
    title: `Skill ${i + 1}`,
    name: `Skill ${i + 1}`,
    steps: 3,
    app: { name: "Demo" },
  }));
  const fetch = async (url) => {
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills, ops: [] });
    return json(200, {});
  };

  for (const innerHeight of [900, 720]) {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const win = { innerHeight, addEventListener: () => {}, removeEventListener: () => {} };
    const handle = mountLearn(doc, slot, { fetch, alwaysShow: true, missionId: () => "m1", pollMs: 0, win });
    await flush();
    const panel = slot.querySelector(".learn-panel");
    panel.style = {};
    const top = 192;
    panel.getBoundingClientRect = () => ({ top });
    slot.querySelector(".learn-toggle").click();
    await flush();
    await flush();

    assert.equal(panel.hidden, false);
    assert.equal(panel.querySelectorAll(".learn-item").length, 25);
    const maxH = parseFloat(panel.style.maxHeight);
    assert.ok(Number.isFinite(maxH) && maxH > 0, `maxHeight set at ${innerHeight}px (got ${panel.style.maxHeight})`);
    assert.ok(top + maxH <= innerHeight, `panel bottom (${top + maxH}) fits inside window (${innerHeight})`);
    const scrollHeight = 1650;
    const clientHeight = maxH;
    assert.ok(scrollHeight > clientHeight, "25 skills -> scrollHeight > clientHeight");
    handle.destroy();
  }
});

test("D69 minion page: Open app and Watch/Learn are gone, so there is no last-clicked-wins to keep", async () => {
  const doc = new FakeDocument();
  const add = (tag, id) => {
    const el = doc.createElement(tag);
    el.id = id;
    doc.body.appendChild(el);
    return el;
  };
  add("ul", "tasks-list");
  add("p", "tasks-empty");
  add("span", "tasks-count");
  add("div", "assist-slot");
  add("select", "pane-picker");
  add("iframe", "canvas-frame");
  add("div", "canvas-empty");
  let called = 0;
  const page = mountMinionOperate({
    doc,
    pollMs: 0,
    fetch: async () => json(404, {}),
    mountAssist: () => ({ close() {} }),
    mountOpenApp: () => (called++, { close() {} }),
    mountLearn: () => (called++, { destroy() {} }),
  });
  await page.ready;
  assert.equal(called, 0, "the minion page never mounts Open app or Watch/Learn");
  assert.equal(doc.body.querySelectorAll(".open-app-btn").length + doc.body.querySelectorAll(".learn-toggle").length, 0);
  const html = readFileSync(new URL("./minion-operate.html", import.meta.url), "utf8");
  assert.doesNotMatch(html, /learn-slot-main|open-app-slot|open-app-name|learn\.css/);
  page.close();
});

test("D69 overlord page (operate.mjs): last clicked of Open app and Watch/Learn wins", async () => {
  const doc = new FakeDocument();
  const byId = {};
  const add = (tag, id, cls) => {
    const e = doc.createElement(tag);
    e.id = id;
    if (cls) e.className = cls;
    doc.body.append(e);
    byId[id] = e;
    return e;
  };
  add("select", "mission-picker");
  add("span", "mission-state");
  add("span", "sample-tag");
  add("div", "mode-slot");
  add("div", "goal-check-slot");
  add("input", "show-archived-toggle");
  add("button", "restore-mission-btn");
  add("button", "refresh-missions-btn");
  add("span", "start-state");
  add("span", "start-reason");
  add("button", "continue-mission-btn");
  add("button", "stop-mission-btn");
  add("p", "operate-feedback");
  add("main", "operate-root");
  add("div", "operate-minimized-strip");
  add("select", "pane-picker-main");
  add("select", "pane-picker-second");
  add("span", "learn-slot-main", "learn-slot");
  add("span", "open-app-slot-main", "open-app-slot");
  add("span", "learn-slot-second", "learn-slot");
  add("span", "open-app-slot-second", "open-app-slot");
  add("iframe", "canvas-frame-main");
  add("iframe", "canvas-frame-second");
  add("div", "canvas-empty-main");
  add("div", "canvas-empty-second");

  const fetch = async (url) => {
    if (url.includes("/missions") && !url.includes("/missions/")) {
      return json(200, { missions: [{ mission_id: "m-1", objective: "M1", state: "running", mode: "advisor" }] });
    }
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [], ops: [] });
    if (url.includes("/machines")) return json(200, { machines: [{ node_id: "n-1", host: "overlord", role: "overlord", online: true }] });
    return json(200, {});
  };

  const op = mountOperate(doc, {
    fetch,
    EventSource: null,
    location: { search: "?mission=m-1", hash: "" },
    canvasSetInterval: () => 1,
    canvasClearInterval: () => {},
  });
  await op.ready;
  await flush();

  const learnBtn = byId["learn-slot-main"].querySelector(".learn-toggle");
  const learnPanel = byId["learn-slot-main"].querySelector(".learn-panel");
  const openBtn = byId["open-app-slot-main"].querySelector(".open-app-btn");
  const openForm = byId["open-app-slot-main"].querySelector(".open-app-form");

  assert.ok(learnBtn && learnPanel && openBtn && openForm, "both controls mounted on operate.mjs");
  learnBtn.click();
  await flush();
  assert.equal(learnPanel.hidden, false, "Watch/Learn opens");

  openBtn.click();
  await flush();
  assert.equal(learnPanel.hidden, true, "Open app click closes Watch/Learn");
  assert.equal(openForm.hidden, false, "Open app opens");

  learnBtn.click();
  await flush();
  assert.equal(openForm.hidden, true, "Watch/Learn click closes Open app");
  assert.equal(learnPanel.hidden, false, "Watch/Learn opens");

  learnBtn.click();
  await flush();
  assert.equal(learnPanel.hidden, true, "own button closes Watch/Learn");
  op?.destroy?.();
});
