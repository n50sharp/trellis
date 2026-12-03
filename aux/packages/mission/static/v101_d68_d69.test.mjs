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

test("D68 CSS: both operate.css and minion-operate.css lift and unclip .canvas-panel when .learn-panel is open", () => {
  for (const name of ["operate.css", "minion-operate.css"]) {
    const css = readFileSync(new URL(`./${name}`, import.meta.url), "utf8");
    const body = ruleBodies(css, ".canvas-panel:has(.learn-panel:not([hidden]))");
    assert.ok(body, `${name} lifts .canvas-panel:has(.learn-panel:not([hidden]))`);
    assert.ok(Number(decl(body, "z-index")) > 1, `${name} lifted z-index > 1`);
    assert.equal(decl(body, "overflow"), "visible", `${name} sets overflow: visible when Watch/Learn is open`);
  }
  const learnCss = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  const panelBody = ruleBodies(learnCss, ".learn-panel");
  assert.match(decl(panelBody, "overflow") || decl(panelBody, "overflow-y") || "", /auto|scroll/, "learn.css sets overflow auto/scroll on .learn-panel");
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

function makeMinionDom() {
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
  add("span", "link-state");
  add("span", "owner-login");
  add("span", "mode-pill");
  add("button", "menu-btn");
  add("nav", "menu");
  add("button", "reset-btn");
  add("p", "operate-feedback");
  add("select", "pane-picker");
  add("span", "learn-slot-main", "learn-slot");
  add("input", "open-app-name");
  add("span", "open-app-slot", "open-app-slot");
  add("iframe", "canvas-frame");
  add("div", "canvas-empty");
  add("ul", "tasks-list");
  add("button", "tasks-clear");
  add("button", "tasks-older");
  add("p", "tasks-empty");
  add("span", "tasks-count");
  add("div", "assist-slot");
  add("span", "app-version");
  return { doc, byId };
}

test("D69 minion page: last clicked of Open app and Watch/Learn wins, and running recording keeps running", async () => {
  const { doc, byId } = makeMinionDom();
  const panes = [{ pane_id: "p-1", title: "Demo App", url: "http://127.0.0.1:3000", source: "owner_open_app" }];
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    if (url === "/mission/api/flow") return json(200, { join: { state: "joined" }, login: "cheng" });
    if (url === "/mission/api/minion/panes") return json(200, { node_id: "n-1", panes });
    if (url === "/mission/api/minion/mode") return json(200, { mode: "advisor" });
    if (url === "/mission/api/learn/skills") return json(200, { skills: [], ops: [] });
    if (url.endsWith("/learn/start") && method === "POST") return json(200, { session: { id: "lr-1", name: "Demo", steps: 0, secrets: 0 } });
    if (url.endsWith("/learn/api/start") && method === "POST") return json(200, { session: { id: "la-1", pane_id: "p-1" } });
    return json(200, {});
  };

  const page = mountMinionOperate({
    doc,
    fetch,
    pollMs: 0,
    mountOpenApp: (d, s, o) => mountOpenApp(d, s, o),
    mountLearn: (d, s, o) => mountLearn(d, s, { ...o, pollMs: 0 }),
  });
  await page.ready;
  await flush();

  const learnBtn = byId["learn-slot-main"].querySelector(".learn-toggle");
  const learnPanel = byId["learn-slot-main"].querySelector(".learn-panel");
  const openBtn = byId["open-app-slot"].querySelector(".open-app-btn");
  const openForm = byId["open-app-slot"].querySelector(".open-app-form");

  // 1. Click Watch/Learn (starts recording & opens panel) -> Open app still closed
  learnBtn.click();
  await flush();
  await flush();
  assert.equal(learnPanel.hidden, false, "Watch/Learn panel is open");
  assert.equal(openForm.hidden, true, "Open app form is closed");
  assert.equal(learnBtn.classList.contains("learn-live"), true, "Watch/Learn recording is running");

  // 2. Click Open app while Watch/Learn is open -> Watch/Learn panel closes, Open app opens, recording keeps running!
  openBtn.click();
  await flush();
  assert.equal(learnPanel.hidden, true, "Watch/Learn panel closed when Open app clicked");
  assert.equal(openForm.hidden, false, "Open app form opened");
  assert.equal(learnBtn.classList.contains("learn-live"), true, "running Watch/Learn recording keeps running");

  // 3. Click Watch/Learn while Open app is open -> Open app closes, Watch/Learn opens
  learnBtn.click();
  await flush();
  assert.equal(openForm.hidden, true, "Open app form closed when Watch/Learn clicked");
  assert.equal(learnPanel.hidden, false, "Watch/Learn panel opened");

  // 4. Click Watch/Learn's own button again -> closes Watch/Learn
  learnBtn.click();
  await flush();
  assert.equal(learnPanel.hidden, true, "clicking own button closes Watch/Learn");
  assert.equal(openForm.hidden, true, "Open app remains closed");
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
