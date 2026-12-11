// R198-C2 / T159 DOM-free & FakeDocument tests for mode.mjs and mode.css (run through src/trust/mode.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  MODE_DESCRIPTIONS,
  MODE_LABELS,
  MINION_MODE_RULES,
  buildModeControlModel,
  confirmModeChange,
  effectiveModeForSurface,
  formatModeChipText,
  renderModeChip,
  renderModeControl,
} from "./mode.mjs";
import { mountStop } from "./stop.mjs";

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

test("mode.mjs never uses innerHTML or HTML sinks, and mode.css uses ember tokens without page background", () => {
  const src = readFileSync(new URL("./mode.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./mode.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("mode.mjs keeps 'advisor' as the wire value while displaying 'Apprentice'", () => {
  const src = readFileSync(new URL("./mode.mjs", import.meta.url), "utf8");
  assert.match(src, /MODES\s*=\s*\[\s*"advisor"/);
  assert.match(src, /advisor:\s*"Apprentice"/);
});

test("buildModeControlModel builds control model from GET mode answer (mode, overrides, counts, strip)", () => {
  const opModel = buildModeControlModel({
    mission_id: "M1",
    mode: "operator",
    sops: [],
    minions: [
      { minion: "m1", mode: "operator", override: false, sops: [] },
      { minion: "m2", mode: "advisor", override: true, sops: [] },
    ],
    counts: { sop_acts_5m: 0, pending_confirmations: 2, open_recommendations: 0 },
  });

  assert.equal(opModel.mode, "operator");
  assert.equal(opModel.description, MODE_DESCRIPTIONS.operator);
  assert.equal(opModel.showSopPicker, false);
  assert.equal(opModel.showOverrideStrip, false);
  assert.equal(opModel.minions.length, 2);
  assert.equal(opModel.minions[1].override, true);
  assert.equal(opModel.minions[1].mode, "advisor");

  const supModel = buildModeControlModel(
    {
      mission_id: "M1",
      mode: "supervisor",
      sops: [{ name: "routine-check", version: 1 }],
      minions: [{ minion: "m1", mode: "supervisor", override: false, sops: ["routine-check"], pane_id: "p1" }],
      counts: { sop_acts_5m: 7, pending_confirmations: 0, open_recommendations: 0 },
    },
    [{ name: "routine-check", description: "Read and acknowledge alerts", version: 1, entries: 2, valid: true }],
  );

  assert.equal(supModel.mode, "supervisor");
  assert.equal(supModel.description, MODE_DESCRIPTIONS.supervisor);
  assert.equal(supModel.showSopPicker, true);
  assert.equal(supModel.showOverrideStrip, true);
  assert.equal(supModel.stripText, "Supervising: 7 SOP actions in the last 5 min");
  assert.equal(supModel.takeOverHref, "/canvas/?pane=p1");
  assert.equal(supModel.availableSops[0].selected, true);

  // Strip also shows when mission is operator but a minion has supervisor override
  const overrideSupModel = buildModeControlModel({
    mission_id: "M1",
    mode: "operator",
    sops: [],
    minions: [{ minion: "m1", mode: "supervisor", override: true, sops: [] }],
    counts: { sop_acts_5m: 3, pending_confirmations: 0, open_recommendations: 0 },
  });
  assert.equal(overrideSupModel.showOverrideStrip, true);
  assert.equal(overrideSupModel.stripText, "Supervising: 3 SOP actions in the last 5 min");
});

test("effectiveModeForSurface and formatModeChipText return mission mode for overlord and effective mode for minion", () => {
  const modeData = {
    mission_id: "M1",
    mode: "operator",
    minions: [
      { minion: "m1", mode: "operator", override: false },
      { minion: "minion:m2", mode: "advisor", override: true },
    ],
  };

  assert.equal(effectiveModeForSurface(modeData, ""), "operator");
  assert.equal(formatModeChipText(modeData, ""), "Operator");
  assert.equal(effectiveModeForSurface(modeData, "m2"), "advisor");
  assert.equal(formatModeChipText(modeData, "m2"), "Apprentice");
  assert.equal(effectiveModeForSurface(modeData, "minion:m1"), "operator");
  assert.equal(formatModeChipText(modeData, "minion:m1"), "Operator");
});

test("R198-C2: one #estop only (#mode-slot has zero Stop buttons), direction confirm, SOP picker, and per-minion overrides", async () => {
  const doc = makeTestDoc();
  const stopSlot = doc.createElement("div");
  stopSlot.id = "stop-slot";
  const slot = doc.createElement("div");
  slot.id = "mode-slot";
  doc.body.append(stopSlot, slot);

  let currentMode = {
    mission_id: "M1",
    mode: "operator",
    sops: [],
    minions: [{ minion: "effibit01", mode: "operator", override: false, sops: [], pane_id: "p1" }],
    counts: { sop_acts_5m: 0, pending_confirmations: 0, open_recommendations: 0 },
  };
  const posts = [];

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/ops/stop") {
      return jsonResponse(200, { stopped: false, kill_inflight: true, local: false, nodes: [] });
    }
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, currentMode);
    }
    if (method === "GET" && url === "/mission/api/sops") {
      return jsonResponse(200, {
        sops: [
          { name: "ack-alerts", description: "Acknowledge benign alerts", version: 1, entries: 1, valid: true },
          { name: "deploy-check", description: "Verify health page", version: 1, entries: 2, valid: true },
        ],
      });
    }
    if (method === "GET" && (url === "/mission/api/machines" || url === "/api/machines")) {
      return jsonResponse(200, { machines: [{ node_id: "effibit01", host: "effibit01" }] });
    }
    if (method === "POST" && url === "/mission/api/M1/mode") {
      const body = JSON.parse(init.body);
      posts.push(body);
      if (body.scope === "minion") {
        currentMode = {
          ...currentMode,
          minions: currentMode.minions.map((m) =>
            m.minion === body.minion
              ? { ...m, mode: body.mode ?? currentMode.mode, override: body.mode !== null }
              : m,
          ),
        };
      } else {
        const sops = Array.isArray(body.sops) ? body.sops.map((name) => ({ name, version: 1 })) : [];
        currentMode = {
          ...currentMode,
          mode: body.mode,
          sops,
          minions: currentMode.minions.map((m) => (m.override ? m : { ...m, mode: body.mode })),
          counts: { ...currentMode.counts, sop_acts_5m: body.mode === "supervisor" ? 4 : 0 },
        };
      }
      return jsonResponse(200, { ok: true, event_id: "e1", from: "operator", to: body.mode });
    }
    throw new Error(`unexpected fetch ${method} ${url}`);
  };

  const stopMounted = mountStop(stopSlot, { fetch: fakeFetch, autoRefresh: false });
  const mounted = renderModeControl(slot, { missionId: "M1", fetch: fakeFetch, autoRefresh: false });
  await flushMicrotasks();

  // One #estop check: #mode-slot has ZERO #estop / .stop-btn; total #estop on page is 1
  assert.equal(slot.querySelector("#estop"), null, "#mode-slot must not contain #estop");
  assert.equal(slot.querySelector(".stop-btn"), null, "#mode-slot must not contain .stop-btn");
  assert.equal(doc.body.querySelectorAll("#estop").length, 1, "exactly one #estop on the page");

  // Initially operator: strip hidden
  const strip = slot.querySelector(".mode-override-strip");
  assert.ok(strip);
  assert.equal(strip.hidden, true);
  assert.equal(slot.querySelector(".mode-desc")?.textContent, MODE_DESCRIPTIONS.operator);

  // Operator -> Apprentice (more checks): ONE TAP with no confirm dialog
  assert.equal(MODE_LABELS.advisor, "Apprentice");
  const advisorBtn = slot.querySelector('[data-mode="advisor"]');
  assert.ok(advisorBtn);
  assert.equal(advisorBtn.textContent, "Apprentice");
  advisorBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.deepEqual(posts[0], { mode: "advisor", scope: "mission" });
  assert.equal(slot.querySelector(".mode-desc")?.textContent, MODE_DESCRIPTIONS.advisor);
  assert.equal(strip.hidden, true);

  // Apprentice -> Supervisor (fewer checks): asks confirm naming machine, then opens SOP picker & shows override strip
  const supBtn = slot.querySelector('[data-mode="supervisor"]');
  assert.ok(supBtn);
  supBtn.click();
  const supDlg = doc.body.querySelector(".mode-confirm-dialog");
  assert.ok(supDlg);
  assert.match(supDlg.textContent, /Let effibit01 run without asking you\?/);
  supDlg.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[1], { mode: "supervisor", scope: "mission", sops: [] });
  assert.equal(strip.hidden, false);
  assert.match(strip.textContent, /Supervising: 4 SOP actions in the last 5 min/);
  assert.ok(strip.querySelector(".mode-takeover-link"));
  assert.equal(strip.querySelector(".stop-btn"), null);

  // Pick an SOP -> posts picked SOP names
  const sopCheckboxes = slot.querySelectorAll(".mode-sop-checkbox");
  assert.equal(sopCheckboxes.length, 2);
  sopCheckboxes[0].checked = true;
  sopCheckboxes[0].dispatch("change");
  await flushMicrotasks();
  assert.deepEqual(posts[2], { mode: "supervisor", scope: "mission", sops: ["ack-alerts"] });

  // Switch to Operator button in override strip (Supervisor -> Operator, more checks): ONE TAP, no confirm dialog
  const switchOpBtn = strip.querySelector(".mode-switch-operator-btn");
  assert.ok(switchOpBtn);
  switchOpBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.deepEqual(posts[3], { mode: "operator", scope: "mission" });
  assert.equal(strip.hidden, true);

  // Per-minion override select sets and clears scope minion override
  const minionSelect = slot.querySelector(".mode-minion-select");
  assert.ok(minionSelect);
  minionSelect.value = "advisor";
  minionSelect.dispatch("change");
  await flushMicrotasks();
  assert.deepEqual(posts[4], { mode: "advisor", scope: "minion", minion: "effibit01" });

  minionSelect.value = "";
  minionSelect.dispatch("change");
  await flushMicrotasks();
  assert.deepEqual(posts[5], { mode: null, scope: "minion", minion: "effibit01" });

  mounted.destroy();
  stopMounted.destroy();
});

test("renderModeChip shows effective mode per surface and refreshes on SSE mission_mode_set", async () => {
  const doc = new FakeDocument();
  const overlordHead = doc.createElement("div");
  const minionHead = doc.createElement("div");
  doc.body.append(overlordHead, minionHead);

  let currentMode = {
    mission_id: "M1",
    mode: "operator",
    minions: [{ minion: "m1", mode: "advisor", override: true }],
  };
  const listeners = [];

  class FakeES {
    constructor(url) {
      this.url = url;
    }
    addEventListener(type, fn) {
      listeners.push({ type, fn });
    }
    close() {}
  }

  const fakeFetch = async (url) => {
    if (url === "/mission/api/M1/mode") return jsonResponse(200, currentMode);
    throw new Error(`unexpected ${url}`);
  };

  const c1 = renderModeChip(overlordHead, { missionId: "M1", fetch: fakeFetch, EventSource: FakeES });
  const c2 = renderModeChip(minionHead, { missionId: "M1", minion: "m1", fetch: fakeFetch, EventSource: FakeES });
  await flushMicrotasks();

  assert.equal(overlordHead.querySelector(".mode-chip")?.textContent, "Operator");
  assert.equal(minionHead.querySelector(".mode-chip")?.textContent, "Apprentice");

  // SSE mission_mode_set refreshes both chips
  currentMode = {
    mission_id: "M1",
    mode: "supervisor",
    minions: [{ minion: "m1", mode: "supervisor", override: false }],
  };
  for (const l of listeners) {
    if (l.type === "mission_mode_set") {
      l.fn({ data: JSON.stringify({ mission_id: "M1", to: "supervisor" }) });
    }
  }
  await flushMicrotasks();

  assert.equal(overlordHead.querySelector(".mode-chip")?.textContent, "Supervisor");
  assert.equal(minionHead.querySelector(".mode-chip")?.textContent, "Supervisor");

  c1.destroy();
  c2.destroy();
});

test("R198-C2: confirmModeChange supports Esc/Cancel and renderModeControl confirms only toward fewer checks", async () => {
  const doc = makeTestDoc();

  // Direct confirmModeChange: Esc cancels, Cancel button cancels
  const pEsc = confirmModeChange(doc, { from: "advisor", to: "supervisor", machine: "effibit01" });
  const dlgEsc = doc.body.querySelector('[role="dialog"]');
  assert.ok(dlgEsc);
  assert.match(dlgEsc.textContent, /Let effibit01 run without asking you\?/);
  dlgEsc.dispatch("keydown", { key: "Escape" });
  doc.dispatchDoc("keydown", { key: "Escape" });
  assert.equal(await pEsc, false);
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);

  const pCancel = confirmModeChange(doc, { from: "operator", to: "supervisor", machine: "effibit01" });
  const dlgCancel = doc.body.querySelector('[role="dialog"]');
  assert.ok(dlgCancel);
  dlgCancel.querySelector(".mode-confirm-cancel")?.click();
  assert.equal(await pCancel, false);
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);

  // renderModeControl: Supervisor -> Apprentice is ONE TAP; Apprentice -> Supervisor confirms naming effibit01
  const slot = doc.createElement("div");
  doc.body.append(slot);
  let mode = "supervisor";
  const posts = [];

  const fakeFetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET" && url === "/mission/api/M1/mode") {
      return jsonResponse(200, {
        mission_id: "M1",
        mode,
        sops: [],
        minions: [{ minion: "effibit01", mode, override: false }],
      });
    }
    if (method === "GET" && url === "/mission/api/sops") {
      return jsonResponse(200, { sops: [] });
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

  const mounted = renderModeControl(slot, { missionId: "M1", fetch: fakeFetch, autoRefresh: false });
  await flushMicrotasks();

  const advisorBtn = slot.querySelector('[data-mode="advisor"]');
  const supBtn = slot.querySelector('[data-mode="supervisor"]');
  assert.equal(supBtn.getAttribute("aria-pressed"), "true");

  // Same-mode click -> no dialog, no fetch
  supBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.equal(posts.length, 0);

  // Supervisor -> Apprentice (more checks): ONE TAP, no confirm dialog
  advisorBtn.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.deepEqual(posts, [{ mode: "advisor", scope: "mission" }]);
  assert.equal(advisorBtn.getAttribute("aria-pressed"), "true");

  // Apprentice -> Supervisor (fewer checks): asks "Let effibit01 run without asking you?"
  supBtn.click();
  const dialog = doc.body.querySelector('[role="dialog"]');
  assert.ok(dialog);
  assert.match(dialog.textContent, /Let effibit01 run without asking you\?/);
  assert.equal(posts.length, 1);

  // Cancel -> no fetch and Apprentice stays pressed
  dialog.querySelector(".mode-confirm-cancel")?.click();
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.equal(posts.length, 1);
  assert.equal(advisorBtn.getAttribute("aria-pressed"), "true");
  assert.equal(supBtn.getAttribute("aria-pressed"), "false");

  // Esc -> no fetch and Apprentice stays pressed
  supBtn.click();
  const dialogEsc = doc.body.querySelector('[role="dialog"]');
  assert.ok(dialogEsc);
  dialogEsc.dispatch("keydown", { key: "Escape" });
  doc.dispatchDoc("keydown", { key: "Escape" });
  await flushMicrotasks();
  assert.equal(doc.body.querySelector(".mode-confirm-dialog"), null);
  assert.equal(posts.length, 1);
  assert.equal(advisorBtn.getAttribute("aria-pressed"), "true");

  // Confirm -> posts { mode: "supervisor", scope: "mission", sops: [] }
  supBtn.click();
  const dialog2 = doc.body.querySelector('[role="dialog"]');
  assert.ok(dialog2);
  dialog2.querySelector(".mode-confirm-submit")?.click();
  await flushMicrotasks();
  assert.deepEqual(posts[1], { mode: "supervisor", scope: "mission", sops: [] });
  assert.equal(supBtn.getAttribute("aria-pressed"), "true");

  mounted.destroy();
});

// R73 (Cheng 30 Nov): the three modes in Cheng's words; nothing that contradicts them is left in the texts.
test("R73 mode descriptions follow Cheng's definitions", () => {
  assert.deepEqual(Object.values(MODE_LABELS), ["Apprentice", "Operator", "Supervisor"]);
  assert.match(MODE_DESCRIPTIONS.advisor, /Every run needs your approval, in Agent Chat or the approval panel/);
  assert.match(MODE_DESCRIPTIONS.advisor, /waits for your approval on that minion/);
  assert.match(MODE_DESCRIPTIONS.operator, /approve running the mission and oversee any approval requests/);
  assert.match(MODE_DESCRIPTIONS.operator, /Minions need no approval/);
  assert.match(MODE_DESCRIPTIONS.supervisor, /Fully automatic/);
  assert.match(MODE_DESCRIPTIONS.supervisor, /One approval, to start/);
  for (const text of [...Object.values(MODE_DESCRIPTIONS), ...Object.values(MINION_MODE_RULES)]) {
    assert.doesNotMatch(text, /draft|one-tap|execute every action|everything else asks/i, text);
  }
});

test("R73 on a minion the mode only has a rule to read: Apprentice waits, Operator and Supervisor do not ask", () => {
  assert.match(MINION_MODE_RULES.advisor, /waits for your approval on this machine before it is carried out/);
  assert.match(MINION_MODE_RULES.operator, /No approval here/);
  assert.match(MINION_MODE_RULES.supervisor, /only reports back/);
});

test("R73 the SOP picker no longer says every act asks", () => {
  const src = readFileSync(new URL("./mode.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /ask on every act|everything asks you/);
});
