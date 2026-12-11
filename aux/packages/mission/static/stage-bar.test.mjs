// R198-C2 / T208 DOM-free & FakeDocument tests for stage-bar.mjs and stage-bar.css (run through src/ui/stage-bar.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { STAGES, mountStageBar, stageOf } from "./stage-bar.mjs";

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function flushMicrotasks() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeTestDoc() {
  const doc = new FakeDocument();
  const docListeners = new Map();
  doc.activeElement = null;
  doc.addEventListener = (type, fn) => {
    if (!docListeners.has(type)) docListeners.set(type, new Set());
    docListeners.get(type).add(fn);
  };
  doc.removeEventListener = (type, fn) => {
    docListeners.get(type)?.delete(fn);
  };
  doc.dispatchDoc = (type, extra = {}) => {
    const ev = {
      type,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      ...extra,
    };
    for (const fn of docListeners.get(type) ?? []) fn(ev);
    return ev;
  };
  const origCreate = doc.createElement.bind(doc);
  doc.createElement = (tag) => {
    const el = origCreate(tag);
    el.focus = () => {
      doc.activeElement = el;
    };
    return el;
  };
  return doc;
}

function makeFakeWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const type = typeof ev === "string" ? ev : ev?.type;
      for (const fn of listeners.get(type) ?? []) fn(ev);
    },
  };
}

test("stage-bar.mjs never uses innerHTML or HTML sinks, and stage-bar.css uses ember tokens without page background", () => {
  const src = readFileSync(new URL("./stage-bar.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./stage-bar.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("stageOf maps draft, planned, and running to wire mode, and missing mode to operator", () => {
  assert.equal(stageOf("draft", "advisor"), "advisor");
  assert.equal(stageOf("planned", "supervisor"), "supervisor");
  assert.equal(stageOf({ state: "draft" }, "operator"), "operator");
  assert.equal(stageOf({ state: "planned" }, "advisor"), "advisor");

  assert.equal(stageOf("running", "advisor"), "advisor");
  assert.equal(stageOf("running", "operator"), "operator");
  assert.equal(stageOf("running", "supervisor"), "supervisor");
  assert.equal(stageOf({ state: "running" }, undefined), "operator");
  assert.equal(stageOf({ state: "running" }, ""), "operator");
});

test("R198-C2: mountStageBar renders 3 mode buttons only (no Setting-up) and posts wire mode", async () => {
  const doc = makeTestDoc();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const posts = [];
  const changes = [];
  let currentMode = "";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, {
        mission_id: "M1",
        mode: currentMode,
        sops: [],
        minions: [{ minion: "effibit01", mode: currentMode || "operator" }],
      });
    }
    if (method === "GET" && (url === "/mission/api/machines" || url === "/api/machines")) {
      return jsonResponse(200, { machines: [{ node_id: "effibit01", host: "effibit01" }] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      const body = JSON.parse(init.body);
      posts.push(body);
      currentMode = body.mode;
      return jsonResponse(200, { ok: true, to: body.mode });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };

  const mounted = mountStageBar(slot, {
    missionId: "M1",
    fetch: fakeFetch,
    doc,
    onChange: (ev) => changes.push(ev),
  });
  await flushMicrotasks();

  assert.deepEqual(STAGES, ["advisor", "operator", "supervisor"]);
  const btns = slot.querySelectorAll(".stage-bar-btn");
  assert.deepEqual(
    btns.map((b) => b.textContent),
    ["Apprentice", "Operator", "Supervisor"],
  );
  assert.deepEqual(
    btns.map((b) => b.dataset.stage),
    STAGES,
  );
  assert.equal(slot.querySelector('[data-stage="setting_up"]'), null);

  // Running mission with no mode yet defaults to Operator
  const apprenticeBtn = btns[0];
  const operatorBtn = btns[1];
  const supervisorBtn = btns[2];

  assert.equal(operatorBtn.classList.contains("is-active"), true);
  assert.equal(operatorBtn.getAttribute("aria-pressed"), "true");

  // Operator -> Apprentice (more checks) is one tap, no dialog
  apprenticeBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.deepEqual(posts[0], { mode: "advisor", scope: "mission" });
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(changes.at(-1)?.stage, "advisor");

  // Apprentice -> Supervisor (fewer checks) confirms in-place and posts "supervisor"
  supervisorBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[1], { mode: "supervisor", scope: "mission", sops: [] });
  assert.equal(supervisorBtn.classList.contains("is-active"), true);

  mounted.destroy();
});

test("R198-C2: .stage-scope-label shows mission vs default-for-new-missions scope", async () => {
  const doc = makeTestDoc();
  const fakeWin = makeFakeWindow();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const fakeFetch = async (url) => {
    if (url === "/mission/api/missions") {
      return jsonResponse(200, {
        missions: [
          { mission_id: "M1", state: "running" },
          { mission_id: "M2", state: "draft" },
        ],
      });
    }
    if (url.endsWith("/mode")) {
      return jsonResponse(200, { mode: "operator", sops: [], minions: [] });
    }
    if (url === "/mission/api/machines" || url === "/api/machines") {
      return jsonResponse(200, { machines: [] });
    }
    throw new Error(`unexpected fetch ${url}`);
  };

  const mounted = mountStageBar(slot, { missionId: "M1", fetch: fakeFetch, doc, window: fakeWin });
  await flushMicrotasks();

  const scopeLabel = slot.querySelector(".stage-scope-label");
  assert.ok(scopeLabel);
  assert.equal(scopeLabel.textContent, "Mode · this mission");

  mounted.setMission("");
  await flushMicrotasks();
  assert.equal(scopeLabel.textContent, "Mode · default for new missions");

  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "M2", missionName: "Second", source: "picker" },
  });
  await flushMicrotasks();
  assert.equal(scopeLabel.textContent, "Mode · this mission");

  fakeWin.dispatchEvent({
    type: "kheira:mission-selected",
    detail: { missionId: "", source: "picker" },
  });
  await flushMicrotasks();
  assert.equal(scopeLabel.textContent, "Mode · default for new missions");

  mounted.destroy();
});

test("R198-C2: confirm direction rule — more checks is one tap; fewer checks confirms in-place naming the machine; same-mode is no-op", async () => {
  const doc = makeTestDoc();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let mode = "supervisor";
  const posts = [];

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, {
        mission_id: "M1",
        mode,
        sops: [],
        minions: [{ minion: "effibit01", mode, override: false }],
      });
    }
    if (method === "GET" && (url === "/mission/api/machines" || url === "/api/machines")) {
      return jsonResponse(200, { machines: [{ node_id: "effibit01", host: "effibit01" }] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      const body = JSON.parse(init.body);
      posts.push(body);
      mode = body.mode;
      return jsonResponse(200, { ok: true, to: body.mode });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  const mounted = mountStageBar(slot, { missionId: "M1", fetch: fakeFetch, doc });
  await flushMicrotasks();

  const apprenticeBtn = slot.querySelector('[data-stage="advisor"]');
  const operatorBtn = slot.querySelector('[data-stage="operator"]');
  const supervisorBtn = slot.querySelector('[data-stage="supervisor"]');
  const wrap = slot.querySelector(".stage-bar-wrap");
  assert.ok(wrap);

  // Same-mode click (Supervisor -> Supervisor) does nothing
  supervisorBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.equal(posts.length, 0);

  // Moving toward MORE checks: Supervisor -> Operator (one tap, no dialog)
  operatorBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.deepEqual(posts, [{ mode: "operator", scope: "mission" }]);
  assert.equal(operatorBtn.classList.contains("is-active"), true);

  // Operator -> Apprentice (one tap, no dialog)
  apprenticeBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.deepEqual(posts[1], { mode: "advisor", scope: "mission" });
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);

  // Moving toward FEWER checks: Apprentice -> Operator shows in-place confirm inside .stage-bar-wrap (no backdrop)
  operatorBtn.click();
  const dialog1 = wrap.querySelector('[role="dialog"]');
  assert.ok(dialog1, "in-place confirm mounts inside .stage-bar-wrap");
  assert.equal(doc.body.querySelector(".mode-confirm-backdrop"), null, "no full-screen backdrop modal");
  assert.match(dialog1.textContent, /Let effibit01 run without asking you\?/);
  const cancelBtn1 = dialog1.querySelector(".mode-confirm-cancel");
  assert.ok(cancelBtn1);
  assert.equal(doc.activeElement, cancelBtn1);
  assert.equal(posts.length, 2);

  // Esc cancels without POST
  dialog1.dispatch("keydown", { key: "Escape" });
  doc.dispatchDoc("keydown", { key: "Escape" });
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.equal(posts.length, 2);
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(apprenticeBtn.getAttribute("aria-pressed"), "true");

  // Cancel button cancels without POST
  operatorBtn.click();
  const dialog2 = wrap.querySelector('[role="dialog"]');
  assert.ok(dialog2);
  dialog2.querySelector(".mode-confirm-cancel")?.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.equal(posts.length, 2);

  // Confirm posts { mode: "operator", scope: "mission" }
  operatorBtn.click();
  wrap.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.deepEqual(posts[2], { mode: "operator", scope: "mission" });
  assert.equal(operatorBtn.classList.contains("is-active"), true);

  // Operator -> Supervisor (fewer checks) shows confirm dialog
  supervisorBtn.click();
  const dialog3 = wrap.querySelector('[role="dialog"]');
  assert.ok(dialog3);
  assert.match(dialog3.textContent, /Let effibit01 run without asking you\?/);
  dialog3.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[3], { mode: "supervisor", scope: "mission", sops: [] });
  assert.equal(supervisorBtn.classList.contains("is-active"), true);

  // Supervisor -> Apprentice (more checks) is one tap with no dialog
  apprenticeBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.deepEqual(posts[4], { mode: "advisor", scope: "mission" });

  // Apprentice -> Supervisor (fewer checks) shows confirm dialog
  supervisorBtn.click();
  const dialog4 = wrap.querySelector('[role="dialog"]');
  assert.ok(dialog4);
  dialog4.querySelector(".mode-confirm-cancel")?.click();
  await flushMicrotasks();

  mounted.destroy();
});

test("mountStageBar reads body.error.code on HTTP error and falls back to Sample data when backend is unavailable", async () => {
  const doc = makeTestDoc();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  // Backend unavailable on GET -> Sample data fallback
  const downFetch = async () => {
    throw new Error("ECONNREFUSED");
  };
  const sampleMount = mountStageBar(slot, { missionId: "M1", fetch: downFetch, doc });
  await flushMicrotasks();
  const sampleTag = slot.querySelector(".stage-sample-tag");
  assert.ok(sampleTag);
  assert.equal(sampleTag.hidden, false);
  assert.equal(sampleTag.textContent, "Sample data");
  sampleMount.destroy();

  // HTTP error envelope on POST -> reads body.error.code (Operator -> Apprentice posts in one tap)
  const errChanges = [];
  const errFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode: "operator", sops: [] });
    }
    if (method === "GET" && (url === "/mission/api/machines" || url === "/api/machines")) {
      return jsonResponse(200, { machines: [] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      return jsonResponse(409, { error: { code: "E_CONFLICT", message: "mode locked" } });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };
  const errMount = mountStageBar(slot, {
    missionId: "M1",
    fetch: errFetch,
    doc,
    onChange: (ev) => errChanges.push(ev),
  });
  await flushMicrotasks();

  slot.querySelector('[data-stage="advisor"]').click();
  await flushMicrotasks();
  const errEl = slot.querySelector(".stage-error");
  assert.ok(errEl);
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /E_CONFLICT/);
  errMount.destroy();
});

test("R39 + R41: stage-bar highlights active mode after reload and shows loading indicator during slow POST", async () => {
  const doc = makeTestDoc();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let releasePost = null;
  const slowFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode: "advisor", sops: [], minions: [{ minion: "effibit01", mode: "advisor" }] });
    }
    if (method === "GET" && (url === "/mission/api/machines" || url === "/api/machines")) {
      return jsonResponse(200, { machines: [{ node_id: "effibit01", host: "effibit01" }] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      return new Promise((resolve) => {
        releasePost = () => resolve(jsonResponse(200, { ok: true, to: "supervisor" }));
      });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  const mounted = mountStageBar(slot, { missionId: "M1", fetch: slowFetch, doc });
  await flushMicrotasks();

  const apprenticeBtn = slot.querySelector('[data-stage="advisor"]');
  const supervisorBtn = slot.querySelector('[data-stage="supervisor"]');
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(apprenticeBtn.getAttribute("aria-pressed"), "true");

  // Apprentice -> Supervisor (fewer checks) opens confirm dialog
  supervisorBtn.click();
  slot.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();

  assert.equal(supervisorBtn.disabled, true);
  assert.equal(supervisorBtn.classList.contains("is-loading"), true);
  assert.equal(supervisorBtn.getAttribute("aria-busy"), "true");
  assert.equal(doc.body.querySelector(".trellis-progress-bar").hidden, false);

  releasePost?.();
  await flushMicrotasks();

  assert.equal(supervisorBtn.disabled, false);
  assert.equal(supervisorBtn.classList.contains("is-loading"), false);
  assert.equal(supervisorBtn.classList.contains("is-active"), true);
  assert.equal(supervisorBtn.getAttribute("aria-pressed"), "true");
  assert.equal(doc.body.querySelector(".trellis-progress-bar").hidden, true);

  mounted.close();
});
