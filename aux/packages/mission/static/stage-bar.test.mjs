// T208 DOM-free & FakeDocument tests for stage-bar.mjs and stage-bar.css (run through src/ui/stage-bar.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { SETTING_UP_TOOLTIP, STAGES, mountStageBar, stageOf } from "./stage-bar.mjs";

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

  // Clicking Apprentice posts wire value "advisor"
  apprenticeBtn.click();
  await flushMicrotasks();
  assert.deepEqual(posts[0], { mode: "advisor", scope: "mission" });
  assert.equal(apprenticeBtn.classList.contains("is-active"), true);
  assert.equal(changes.at(-1)?.stage, "advisor");

  // Clicking Supervisor posts "supervisor"
  supervisorBtn.click();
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
  await flushMicrotasks();
  const errEl = slot.querySelector(".stage-error");
  assert.ok(errEl);
  assert.equal(errEl.hidden, false);
  assert.match(errEl.textContent, /E_CONFLICT/);
  errMount.destroy();
});
