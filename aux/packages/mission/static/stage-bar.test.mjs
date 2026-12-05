// T208 DOM-free & FakeDocument tests for stage-bar.mjs and stage-bar.css (run through src/ui/stage-bar.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { SETTING_UP_OPEN_TOOLTIP, SETTING_UP_TOOLTIP, STAGES, mountStageBar, setupUrl, stageOf } from "./stage-bar.mjs";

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

test("stage-bar.mjs never uses innerHTML or HTML sinks, and stage-bar.css uses ember tokens without page background", () => {
  const src = readFileSync(new URL("./stage-bar.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./stage-bar.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("stageOf maps draft and planned to setting_up, running modes to wire mode, and missing mode to operator", () => {
  assert.equal(stageOf("draft", "advisor"), "setting_up");
  assert.equal(stageOf("planned", "supervisor"), "setting_up");
  assert.equal(stageOf({ state: "draft" }, "operator"), "setting_up");
  assert.equal(stageOf({ state: "planned" }, "advisor"), "setting_up");

  assert.equal(stageOf("running", "advisor"), "advisor");
  assert.equal(stageOf("running", "operator"), "operator");
  assert.equal(stageOf("running", "supervisor"), "supervisor");
  assert.equal(stageOf({ state: "running" }, undefined), "operator");
  assert.equal(stageOf({ state: "running" }, ""), "operator");
});

test("mountStageBar renders four stages in order, disables Setting-up with tooltip, and posts wire mode on click", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  const posts = [];
  const changes = [];
  let missionState = "running";
  let currentMode = "";

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: missionState }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode: currentMode, sops: [] });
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

  const btns = slot.querySelectorAll(".stage-bar-btn");
  assert.deepEqual(
    btns.map((b) => b.textContent),
    ["Setting-up", "Apprentice", "Operator", "Supervisor"],
  );
  assert.deepEqual(
    btns.map((b) => b.dataset.stage),
    STAGES,
  );

  // Running mission with no mode yet defaults to Operator
  const settingUpBtn = btns[0];
  const apprenticeBtn = btns[1];
  const operatorBtn = btns[2];
  const supervisorBtn = btns[3];

  assert.equal(settingUpBtn.disabled, true);
  assert.equal(settingUpBtn.getAttribute("title"), SETTING_UP_TOOLTIP);
  assert.equal(operatorBtn.classList.contains("is-active"), true);
  assert.equal(settingUpBtn.classList.contains("is-done"), true);

  // Clicking Setting-up does nothing
  settingUpBtn.click();
  await flushMicrotasks();
  assert.equal(posts.length, 0);

  // Clicking Apprentice -> confirm dialog -> posts wire value "advisor"
  apprenticeBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[0], { mode: "advisor", scope: "mission" });
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(changes.at(-1)?.stage, "advisor");

  // Clicking Supervisor -> confirm dialog -> posts "supervisor"
  supervisorBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[1], { mode: "supervisor", scope: "mission", sops: [] });
  assert.equal(supervisorBtn.classList.contains("is-active"), true);

  // Planned mission state shows Setting-up as active
  missionState = "planned";
  await mounted.refresh();
  assert.equal(settingUpBtn.classList.contains("is-active"), true);
  assert.equal(changes.at(-1)?.stage, "setting_up");

  mounted.destroy();
});

test("mountStageBar reads body.error.code on HTTP error and falls back to Sample data when backend is unavailable", async () => {
  const doc = new FakeDocument();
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

  // HTTP error envelope on POST -> reads body.error.code
  const errChanges = [];
  const errFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode: "operator", sops: [] });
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
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  const errEl = slot.querySelector(".stage-error");
  assert.ok(errEl);
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /E_CONFLICT/);
  errMount.destroy();
});

test("mountStageBar confirms before POST, cancels cleanly, and skips dialog on same-mode click", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let mode = "advisor";
  const posts = [];

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode, sops: [] });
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
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);

  // Same-mode click -> no dialog, no fetch
  apprenticeBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.equal(posts.length, 0);

  // Click Operator while Apprentice -> dialog shown naming Apprentice and Operator, no fetch yet
  operatorBtn.click();
  const dialog = doc.body.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /Apprentice/);
  assert.match(dialog.textContent, /Operator/);
  assert.equal(posts.length, 0);

  // Cancel -> no fetch and old mode still active
  dialog.querySelector(".mode-confirm-cancel")?.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector('[role="dialog"]'), null);
  assert.equal(posts.length, 0);
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(apprenticeBtn.getAttribute("aria-pressed"), "true");

  // Confirm -> exactly one POST with the new mode
  operatorBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts, [{ mode: "operator", scope: "mission" }]);
  assert.equal(operatorBtn.classList.contains("is-active"), true);

  mounted.destroy();
});

test("R39 + R41: stage-bar highlights active mode after reload and shows loading indicator during slow POST", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let releasePost = null;
  const slowFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "running" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode: "advisor", sops: [] });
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

  supervisorBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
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

test("D23: active mode button (Apprentice / Operator / Supervisor) is highlighted after page load and mode change even during draft/planned", async () => {
  const css = readFileSync(new URL("./stage-bar.css", import.meta.url), "utf8");
  assert.match(css, /\.stage-bar-btn\.is-active,\s*\.stage-bar-btn\[aria-pressed="true"\]\s*\{[^}]*background:\s*var\(--accent\)/s);
  assert.match(css, /\.stage-bar-btn\.is-active,\s*\.stage-bar-btn\[aria-pressed="true"\]\s*\{[^}]*opacity:\s*1/s);

  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);

  let mode = "advisor";
  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/missions") {
      return jsonResponse(200, { missions: [{ mission_id: "M1", state: "draft" }] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, { mission_id: "M1", mode, sops: [] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      mode = JSON.parse(init.body).mode;
      return jsonResponse(200, { ok: true, to: mode });
    }
    throw new Error(`unexpected ${method} ${url}`);
  };

  const mounted = mountStageBar(slot, { missionId: "M1", fetch: fakeFetch, doc });
  await flushMicrotasks();

  const settingUpBtn = slot.querySelector('[data-stage="setting_up"]');
  const apprenticeBtn = slot.querySelector('[data-stage="advisor"]');
  const operatorBtn = slot.querySelector('[data-stage="operator"]');
  const supervisorBtn = slot.querySelector('[data-stage="supervisor"]');

  assert.equal(settingUpBtn.classList.contains("is-active"), true);
  assert.equal(apprenticeBtn.getAttribute("aria-pressed"), "true");
  assert.equal(operatorBtn.getAttribute("aria-pressed"), "false");
  assert.equal(supervisorBtn.getAttribute("aria-pressed"), "false");

  // Mode change while still in draft moves aria-pressed="true" to the new mode
  supervisorBtn.click();
  doc.body.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();

  assert.equal(apprenticeBtn.getAttribute("aria-pressed"), "false");
  assert.equal(supervisorBtn.getAttribute("aria-pressed"), "true");

  mounted.close();
});

test("D29/R122: Setting-up is clickable for a draft, planned or ended mission, and opens THAT mission's setup page", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  let missionState = "draft";
  const visited = [];
  const fakeFetch = async (url) => {
    if (url === "/mission/api/missions") return jsonResponse(200, { missions: [{ mission_id: "m-A/1", state: missionState }] });
    if (url.endsWith("/mode")) return jsonResponse(200, { mission_id: "m-A/1", mode: "", sops: [] });
    throw new Error(`unexpected fetch ${url}`);
  };
  const mounted = mountStageBar(slot, { missionId: "m-A/1", fetch: fakeFetch, doc, navigate: (u) => visited.push(u) });
  await flushMicrotasks();
  const btn = slot.querySelector('[data-stage="setting_up"]');

  assert.equal(btn.disabled, false, "draft: enabled");
  assert.equal(btn.getAttribute("title"), SETTING_UP_OPEN_TOOLTIP);
  btn.click();
  assert.deepEqual(visited, ["/mission/static/mission-setup.html?mission=m-A%2F1"]);
  assert.equal(setupUrl("m-1"), "/mission/static/mission-setup.html?mission=m-1");

  missionState = "planned";
  await mounted.refresh();
  assert.equal(btn.disabled, false, "planned: enabled");

  // R122: an ended mission can be set up again to rerun
  for (const st of ["done", "failed"]) {
    missionState = st;
    await mounted.refresh();
    assert.equal(btn.disabled, false, `${st}: enabled (set up again)`);
  }

  for (const st of ["running", "blocked", "judging"]) {
    missionState = st;
    await mounted.refresh();
    assert.equal(btn.disabled, true, `${st}: disabled`);
    assert.equal(btn.getAttribute("title"), SETTING_UP_TOOLTIP);
    btn.click();
  }
  assert.equal(visited.length, 1, "a disabled Setting-up opens nothing");
  mounted.destroy();
});

test("D29: with no mission selected Setting-up stays disabled", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  doc.body.append(slot);
  const mounted = mountStageBar(slot, { missionId: "", missionState: "draft", doc, fetch: async () => jsonResponse(200, { missions: [] }) });
  await flushMicrotasks();
  assert.equal(slot.querySelector('[data-stage="setting_up"]').disabled, true);
  mounted.destroy();
});
