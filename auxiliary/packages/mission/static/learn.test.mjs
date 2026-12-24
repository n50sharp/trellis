// R84 (v0.11.2) "Watch/Learn" control: one button in Apprentice mode starts both steps (/learn/start) and data calls
// (/learn/api/start) on the same pane; Stop stops both and opens ONE review card with Steps + Data calls and one Save.
import assert from "node:assert/strict";
import fs, { readFileSync } from "node:fs";
import { test } from "node:test";
import { FakeDocument } from "../src/kanban/fakedom.ts";
import { learnVisible, mountLearn, splitSkillsByHealth, stepsText } from "./learn.mjs";
import { spawn } from "node:child_process";
import http from "node:http";
import path from "node:path";
import { mountMemory } from "./memory.mjs";
import { collectButtons, jsonResponse as json, tick as flush, waitFor } from "./test-kit.mjs";

function fixture({ mode = "advisor", alwaysShow = false, pane = { pane_id: "p1", label: "World map" }, failApiStart = false, failStepStart = false, setInterval, clearInterval } = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const told = [];
  const frame = { contentWindow: { postMessage: (m, origin) => told.push({ m, origin }) } };
  const server = {
    mode,
    skills: [],
    ops: [],
    nextSteps: 3,
    apiSession: null,
    stepSession: null,
    review: {
      id: "rev-1",
      session_id: "la-1",
      pane_id: "p1",
      app: { name: "World map", origin: "http://m" },
      at: "2026-11-30T00:01:00Z",
      state: "open",
      ops: [
        { id: "op-1", title: "Get cloud layers", takes: ["query"], calls: 2, verify: { state: "works", status: 200, detail: "worked" }, choice: null },
        { id: "op-2", title: "Get flight status", takes: [], calls: 1, verify: { state: "failed", status: 403, detail: "403 Forbidden" }, choice: null },
      ],
      seen_not_saved: [{ label: "Save layers", count: 1 }],
      refused: [],
      steps: 0,
    },
    apiStopResult: {
      reason: "owner",
      duration_ms: 1200,
      endpoints: [],
      linked: 1,
      capture: null,
      review_id: "rev-1",
      message: "Captured 2 ops.",
    },
  };
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith("/mode")) return json(200, { mode: server.mode });
    if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: server.skills, ops: server.ops });
    if (url.endsWith("/learn/api/start") && method === "POST") {
      if (failApiStart) return json(404, { error: { code: "E_NOT_FOUND", message: "no data-call capture for that app" } });
      server.apiSession = {
        id: "la-1",
        pane_id: body.pane_id,
        app: { name: body.app_name || "World map", origin: "http://m" },
        state: "learning",
        started_at: "2026-11-30T00:00:00Z",
        ends_at: "2026-11-30T00:10:00Z",
        seen: 0,
        calls: 0,
        writes: 0,
        dropped: {},
      };
      return json(200, { session: server.apiSession });
    }
    if (url.includes("/learn/api/status") && method === "GET") {
      return json(200, { learning: Boolean(server.apiSession), sessions: server.apiSession ? [server.apiSession] : [] });
    }
    if (url.endsWith("/learn/api/stop") && method === "POST") {
      const s = server.apiSession;
      server.apiSession = null;
      return json(200, { session: s, ...server.apiStopResult });
    }
    if (url.endsWith("/assist/learn-reviews") && method === "GET") {
      return json(200, { messages: server.review ? [{ msg_id: `lr-${server.review.id}`, role: "agent", text: "Review", at: server.review.at, review: server.review }] : [] });
    }
    if (url.endsWith("/assist/learn-review") && method === "POST") {
      const r = server.review;
      if (!r || body.review_id !== r.id) return json(404, { error: { code: "E_NOT_FOUND", message: "no such review" } });
      if (body.action === "save") {
        const kept = r.ops.filter((o) => o.choice === "keep");
        if (kept.length === 0) return json(400, { error: { code: "E_BAD_REQUEST", message: "Press Keep on at least one first" } });
        r.state = "saved";
        r.saved = { kept: kept.length, message: `Saved ${kept.length} learned op${kept.length === 1 ? "" : "s"}.` };
        return json(200, { review: r });
      }
      const op = r.ops.find((o) => o.id === body.op_id);
      if (!op) return json(404, { error: { code: "E_NOT_FOUND", message: "op not found" } });
      if (body.action === "keep") op.choice = "keep";
      else if (body.action === "drop") op.choice = "drop";
      else if (body.action === "rename") op.title = body.name;
      return json(200, { review: r });
    }
    if (url.endsWith("/learn/start")) {
      if (failStepStart || body.name === "clash") return json(409, { error: { code: "E_CONFLICT", message: "already watching you in this app" } });
      server.stepSession = { id: "lr-1", name: body.name, steps: 0, secrets: 0 };
      return json(200, { session: server.stepSession });
    }
    if (url.endsWith("/learn/lr-1") && method === "GET") {
      if (!server.stepSession) return json(404, { error: { code: "E_NOT_FOUND", message: "no such recording" } });
      return json(200, { session: { id: "lr-1", state: server.stepSession.state ?? "recording", steps: server.nextSteps, secrets: 1 } });
    }
    if (url.endsWith("/learn/lr-1/stop")) {
      server.stepSession = null;
      if (body.save === false) return json(200, { session: { state: "discarded" } });
      const skill = { id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 };
      server.skills = [skill];
      return json(200, { skill });
    }
    if (url.endsWith("/replay")) return json(200, { status: "done", message: "Ran 3 steps of World map: show cloud layer.", steps: [{ note: "" }, { note: '"Layers" was not found, used where it was' }] });
    if (url.endsWith("/rename")) {
      server.skills = server.skills.map((s) => ({ ...s, name: body.name, title: `World map: ${body.name}` }));
      return json(200, { skill: server.skills[0] });
    }
    if (method === "DELETE") {
      server.skills = [];
      return json(200, { ok: true });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, { fetch, alwaysShow, missionId: () => "m1", getPane: () => (pane ? { ...pane, frame } : null), pollMs: 0, setInterval, clearInterval, win: { location: { origin: "http://ui" } } });
  return { doc, slot, calls, told, server, handle };
}

const q = (root, sel) => root.querySelector(sel);

test("learnVisible: Apprentice mode (advisor) only", () => {
  assert.equal(learnVisible("advisor"), true);
  assert.equal(learnVisible("operator"), false);
  assert.equal(learnVisible("supervisor"), false);
  assert.equal(learnVisible(""), false);
  assert.equal(stepsText(1), "1 step");
  assert.equal(stepsText(3), "3 steps");
});

test("the control shows in Apprentice mode and is hidden in Operator and Supervisor", async () => {
  for (const [mode, hidden] of [["advisor", false], ["operator", true], ["supervisor", true]]) {
    const f = fixture({ mode });
    await flush();
    assert.equal(f.slot.hidden, hidden, mode);
    f.handle.destroy();
  }
  const f = fixture({ mode: "advisor" });
  await flush();
  assert.equal(f.slot.hidden, false);
  f.server.mode = "operator";
  await f.handle.refresh();
  assert.equal(f.slot.hidden, true, "switching mode hides it");
});

test("R84: one 'Watch/Learn' button only (no 'Watch me' / 'Learn API' labels left)", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();
  const root = q(f.slot, ".learn");
  const toggle = q(f.slot, ".learn-toggle");
  assert.ok(toggle, "the single Watch/Learn button exists");
  assert.equal(toggle.textContent, "Watch/Learn");
  assert.equal(q(f.slot, ".learn-api-toggle"), null, "no separate Learn API button");
  // No child button directly under .learn besides .learn-toggle
  const directButtons = root.children.filter((c) => c.tagName === "BUTTON");
  assert.equal(directButtons.length, 1);
  assert.equal(directButtons[0].textContent, "Watch/Learn");

  const src = readFileSync(new URL("./learn.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /"Watch me"|"Learn API"/, "no old button labels left in learn.mjs");
});

test("R84: clicking Watch/Learn posts both start calls with the same pane_id; Stop posts both stops and opens ONE review card with Steps and Data calls and one Save", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();

  // Click the single Watch/Learn button
  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();

  const stepStart = f.calls.find((c) => c.url.endsWith("/learn/start"));
  const apiStart = f.calls.find((c) => c.url.endsWith("/learn/api/start"));
  assert.ok(stepStart, "posted /learn/start");
  assert.ok(apiStart, "posted /learn/api/start");
  assert.equal(stepStart.body.pane_id, "p1");
  assert.equal(apiStart.body.pane_id, "p1");
  assert.deepEqual(f.told[0], { m: { type: "trellis-learn", session: "lr-1", on: true }, origin: "http://ui" });
  assert.equal(q(f.slot, ".learn-panel").hidden, false);
  assert.equal(q(f.slot, ".learn-rec").hidden, false);
  assert.match(q(f.slot, ".learn-toggle").className, /learn-live/);

  // Stop posts both stops
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  await flush();

  const stepStop = f.calls.find((c) => c.url.endsWith("/learn/lr-1/stop"));
  const apiStop = f.calls.find((c) => c.url.endsWith("/learn/api/stop"));
  assert.ok(stepStop, "posted /learn/lr-1/stop");
  assert.ok(apiStop, "posted /learn/api/stop");
  assert.deepEqual(apiStop.body, { session_id: "la-1", pane_id: "p1" });
  assert.deepEqual(f.told.at(-1), { m: { type: "trellis-learn", session: "lr-1", on: false }, origin: "http://ui" });
  assert.equal(q(f.slot, ".learn-toggle").textContent, "Watch/Learn");

  // ONE review card with two parts: Steps and Data calls, and one Save
  const card = q(f.slot, ".learn-review-card");
  assert.equal(card.hidden, false);
  const headings = [...card.querySelectorAll(".learn-review-section-title")].map((h) => h.textContent);
  assert.deepEqual(headings, ["Steps", "Data calls"]);
  assert.match(q(card, ".learn-review-step-title").textContent, /World map: show cloud layer/);
  assert.equal(card.querySelectorAll(".learn-review-item").length, 2);

  // Rename the recorded step skill, keep an op, then click the ONE Save
  q(card, ".learn-step-rename").click();
  q(card, ".learn-step-rename-input").value = "clouds on";
  q(card, ".learn-step-rename-save").click();
  await flush();
  assert.deepEqual(f.calls.find((c) => c.url.endsWith("/rename")).body, { name: "clouds on" });
  assert.match(q(card, ".learn-review-step-title").textContent, /World map: clouds on/);

  q(card, ".learn-review-item").querySelector(".learn-op-keep").click();
  await flush();
  await flush();

  const saveBtns = card.querySelectorAll(".learn-review-save");
  assert.equal(saveBtns.length, 1, "one Save button on the review card");
  saveBtns[0].click();
  await flush();
  await flush();

  const saveCall = f.calls.find((c) => c.url.endsWith("/assist/learn-review") && c.body?.action === "save");
  assert.deepEqual(saveCall.body, { review_id: "rev-1", action: "save" });
  assert.equal(card.hidden, true);
});

test("R84: a failed data-call start keeps the step recording running and shows a plain note", async () => {
  const f = fixture({ mode: "advisor", failApiStart: true });
  await flush();

  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();

  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/start")));
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/api/start")));
  assert.ok(f.handle.state().recording, "step recording stays active");
  assert.equal(f.handle.state().apiRecording, null, "data-call recording is null");
  assert.equal(q(f.slot, ".learn-rec").hidden, false);
  assert.match(q(f.slot, ".learn-msg").textContent, /no data-call capture for that app/);

  // Stopping still saves/reviews the steps part
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/lr-1/stop")));
  const card = q(f.slot, ".learn-review-card");
  assert.equal(card.hidden, false);
  assert.ok(q(card, ".learn-review-step-title"), "Steps section shown in review card");
  q(card, ".learn-review-save").click();
  await flush();
  assert.equal(card.hidden, true);
});

test("R84: dropping steps and keeping an op deletes the skill on Save and saves the op", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();

  const card = q(f.slot, ".learn-review-card");
  q(card, ".learn-step-drop").click();
  q(card, ".learn-review-item").querySelector(".learn-op-keep").click();
  await flush();
  await flush();
  q(card, ".learn-review-save").click();
  await flush();
  await flush();

  assert.equal(f.calls.filter((c) => c.method === "DELETE").length, 1, "dropped skill was deleted on Save");
  assert.ok(f.calls.some((c) => c.url.endsWith("/assist/learn-review") && c.body?.action === "save"));
  assert.equal(card.hidden, true);
});

test("Cancel discards both step recording and data-call recording without saving", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();
  q(f.slot, ".learn-cancel").click();
  await flush();
  await flush();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/lr-1/stop")).map((c) => c.body), [{ save: false }]);
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/api/stop")));
  assert.equal(f.told.at(-1).m.on, false);
  assert.equal(q(f.slot, ".learn-rec").hidden, true);
  assert.equal(q(f.slot, ".learn-review-card").hidden, true);
  assert.match(q(f.slot, ".learn-msg").textContent, /Nothing was saved/);
});

test("leaving Apprentice mode while recording ends both recordings without saving", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();
  f.server.mode = "operator";
  await f.handle.refresh();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/lr-1/stop")).map((c) => c.body), [{ save: false }]);
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/api/stop")));
  assert.equal(f.slot.hidden, true);
});

test("D96: the Learned skills list shows each skill's test status in plain words", async () => {
  const f = fixture();
  const app = { name: "World map", origin: "http://m" };
  f.server.skills = [
    { id: "a", title: "World map: show flights", name: "show flights", app, steps: 1, test: { status: "working" }, test_words: "working" },
    { id: "b", title: "World map: show weather", name: "show weather", app, steps: 1, test: { status: "not_working" }, test_words: "not working yet: Step 1: Weather not found on the page" },
    { id: "c", title: "World map: upload files", name: "upload files", app, steps: 1, test: { status: "untested" }, test_words: "untested: may change data (it uploads)" },
    { id: "d", title: "World map: old one", name: "old one", app, steps: 2 },
  ];
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  const words = f.slot.querySelectorAll ? [...f.slot.querySelectorAll(".learn-test")].map((n) => n.textContent) : [];
  assert.deepEqual(words, ["working", "not working yet: Step 1: Weather not found on the page", "untested: may change data (it uploads)", "untested"]);
});

test("list rows: Replay runs it in this pane, Rename sends the new name, Delete asks twice", async () => {
  const f = fixture({ pane: null });
  f.server.skills = [{ id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 }];
  await flush();
  // Open panel when no pane is open, then attach pane for Replay
  q(f.slot, ".learn-toggle").click();
  await flush();
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: show cloud layer");
  assert.equal(q(f.slot, ".learn-meta").textContent, "3 steps");

  // Re-mount with a pane and skills already present via refreshSkills
  f.handle.destroy();
  const f2 = fixture();
  f2.server.skills = [{ id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 }];
  await flush();
  await f2.handle.refreshSkills();

  q(f2.slot, ".learn-replay").click();
  await flush();
  await flush();
  const replay = f2.calls.find((c) => c.url.endsWith("/replay"));
  assert.deepEqual(replay.body, { pane_id: "p1" });
  assert.match(q(f2.slot, ".learn-msg").textContent, /Ran 3 steps.*"Layers" was not found, used where it was/);

  q(f2.slot, ".learn-rename").click();
  const input = q(f2.slot, ".learn-rename-input");
  assert.equal(input.value, "show cloud layer");
  input.value = "clouds on";
  q(f2.slot, ".learn-rename-save").click();
  await flush();
  await flush();
  assert.deepEqual(f2.calls.find((c) => c.url.endsWith("/rename")).body, { name: "clouds on" });
  assert.equal(q(f2.slot, ".learn-title").textContent, "World map: clouds on");

  q(f2.slot, ".learn-delete").click();
  assert.equal(q(f2.slot, ".learn-delete").textContent, "Really delete?");
  assert.equal(f2.calls.some((c) => c.method === "DELETE"), false);
  q(f2.slot, ".learn-delete").click();
  await flush();
  await flush();
  assert.equal(f2.calls.filter((c) => c.method === "DELETE").length, 1);
  assert.equal(q(f2.slot, ".learn-empty").textContent, "Nothing learned yet.");
});

test("no pane in the canvas: Start is disabled and says to open an app", async () => {
  const f = fixture({ pane: null });
  await flush();
  q(f.slot, ".learn-toggle").click();
  assert.equal(q(f.slot, ".learn-start-btn").disabled, true);
  assert.match(q(f.slot, ".learn-app").textContent, /Open an app/);
});

test("R75-9: Learned ops list also reads skill.read_ops (strings and objects) and shows empty state", async () => {
  const f = fixture({ mode: "advisor", pane: null });
  f.server.skills = [
    {
      id: "s1",
      title: "World map: show cloud layer",
      name: "show cloud layer",
      app: { name: "World map", origin: "http://m" },
      steps: 2,
      read_ops: ["search_layers", { name: "list_layers", method: "GET", path: "/api/layers", kind: "http" }],
    },
  ];
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  assert.equal(q(f.slot, ".learn-ops-head").textContent, "Learned ops");
  const opsItems = f.slot.querySelectorAll(".learn-op-item");
  assert.equal(opsItems.length, 2);
  assert.equal(opsItems[0].querySelector(".learn-op-name").textContent, "search_layers");
  assert.equal(opsItems[1].querySelector(".learn-op-name").textContent, "list_layers");
  assert.match(opsItems[1].querySelector(".learn-op-meta").textContent, /GET \/api\/layers/);
});

test("R75-9: learn.css styles .learn-review-card and .learn-op-status with ember tokens", () => {
  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  assert.doesNotMatch(css, /\.learn-api-badge\b/);
  assert.doesNotMatch(css, /\.learn-api-toggle\b/);
  assert.match(css, /\.learn-review-card\b/);
  assert.match(css, /\.learn-op-status\b/);
});

function hexLuminance(hex) {
  const [r, g, b] = hex
    .slice(1)
    .match(/../g)
    .map((x) => {
      const c = parseInt(x, 16) / 255;
      return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex, bgHex) {
  const l1 = hexLuminance(fgHex);
  const l2 = hexLuminance(bgHex);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

test("D43: Save sits outside the scrolling list and footer is sticky", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  await flush();
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  await flush();

  const card = q(f.slot, ".learn-review-card");
  assert.equal(card.hidden, false);
  const body = q(card, ".learn-review-body");
  assert.ok(body, "review card has a .learn-review-body scroll container");
  const list = q(body, ".learn-review-list");
  assert.ok(list, "review list sits inside .learn-review-body");
  const footer = q(card, ".learn-review-footer");
  assert.ok(footer, "review card has .learn-review-footer");
  assert.equal(body.querySelector(".learn-review-save"), null, "Save button must sit outside the scrolling body");
  assert.equal(list.querySelector(".learn-review-save"), null, "Save button must sit outside the scrolling list");
  assert.ok(footer.querySelector(".learn-review-save"), "Save button sits inside .learn-review-footer");

  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  const panelRule = css.match(/\.learn-panel\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(panelRule, /max-height\s*:\s*min\(360px/, ".learn-panel is taller than 360px");
  const bodyRule = css.match(/\.learn-review-body\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.match(bodyRule, /overflow-y\s*:\s*auto/, ".learn-review-body scrolls vertically");
  const footerRule = [...css.matchAll(/\.learn-review-footer\s*\{([^}]*)\}/g)].map((m) => m[1]).join("\n");
  assert.match(footerRule, /position\s*:\s*sticky/, ".learn-review-footer is sticky");
});

test("D43: review card text contrast is >= 4.5:1 on dark card background", () => {
  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  const ember = readFileSync(new URL("../../canvas/static/theme/ember.css", import.meta.url), "utf8");

  const tokenHex = (name) => {
    const m = ember.match(new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})`));
    assert.ok(m, `token ${name} found in ember.css`);
    return m[1];
  };

  const cardBg = tokenHex("--card");
  const card2Bg = tokenHex("--card-2");

  const metaRule = css.match(/\.learn-review-meta,[\s\S]*?\{([^}]*)\}/)?.[1] ?? "";
  const colorMatch = metaRule.match(/color\s*:\s*var\((--[a-z0-9-]+)(?:,\s*(#[0-9a-fA-F]{6}))?\)/);
  assert.ok(colorMatch, "meta text uses an ember color token");
  const fgHex = tokenHex(colorMatch[1]);
  assert.ok(contrastRatio(fgHex, cardBg) >= 4.5, `contrast on --card (${fgHex} on ${cardBg}) >= 4.5`);
  assert.ok(contrastRatio(fgHex, card2Bg) >= 4.5, `contrast on --card-2 (${fgHex} on ${card2Bg}) >= 4.5`);

  const droppedRule = css.match(/\.learn-review-item\.is-dropped\s*\{([^}]*)\}/)?.[1] ?? "";
  assert.doesNotMatch(droppedRule, /opacity\s*:\s*0\.62/, "dropped item no longer dims text to 0.62");
});

test("R94: Watch/Learn button is plain at mount, highlighted with aria-pressed=true while live, and plain again after Stop or session end", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();
  const toggle = q(f.slot, ".learn-toggle");
  const isHighlighted = () => toggle.classList.contains("btn-primary");

  assert.equal(isHighlighted(), false, "plain at mount");
  assert.equal(toggle.getAttribute("aria-pressed"), "false");

  // Start -> highlighted and aria-pressed="true"
  toggle.click();
  await flush();
  await flush();
  assert.equal(isHighlighted(), true, "highlighted while live");
  assert.equal(toggle.classList.contains("learn-live"), true);
  assert.equal(toggle.getAttribute("aria-pressed"), "true");

  // Stop -> not live (aria-pressed="false"), highlighted while review panel stays open, plain once closed
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  await flush();
  assert.equal(toggle.classList.contains("learn-live"), false);
  assert.equal(toggle.getAttribute("aria-pressed"), "false");
  assert.equal(isHighlighted(), true, "D61: highlighted while panel is open");
  toggle.click();
  await flush();
  assert.equal(isHighlighted(), false, "plain after panel closed");

  // Start again, then simulate session ending on the server (refresh finds no live session)
  const f2 = fixture({ mode: "advisor", failStepStart: true });
  await flush();
  const t2 = q(f2.slot, ".learn-toggle");
  assert.equal(t2.classList.contains("btn-primary"), false);
  assert.equal(t2.getAttribute("aria-pressed"), "false");
  t2.click();
  await flush();
  await flush();
  assert.equal(t2.classList.contains("btn-primary"), true, "highlighted while data-call session is live");
  assert.equal(t2.getAttribute("aria-pressed"), "true");

  f2.server.apiSession = null;
  await f2.handle.refresh();
  await flush();
  assert.equal(t2.classList.contains("learn-live"), false, "not live after session-ended refresh");
  assert.equal(t2.getAttribute("aria-pressed"), "false");
  t2.click();
  await flush();
  assert.equal(t2.classList.contains("btn-primary"), false, "plain after panel closed");
});

test("R94: step-recording poll clears highlight when state !== 'recording' or GET returns E_NOT_FOUND", async () => {
  // Case 1: poll returns E_NOT_FOUND (recording ended server-side and removed from live)
  const timers1 = [];
  const cleared1 = [];
  const f1 = fixture({
    mode: "advisor",
    failApiStart: true,
    setInterval: (fn) => { timers1.push(fn); return timers1.length; },
    clearInterval: (id) => cleared1.push(id),
  });
  await flush();
  const t1 = q(f1.slot, ".learn-toggle");
  t1.click();
  await flush();
  await flush();
  assert.equal(t1.classList.contains("btn-primary"), true, "highlighted while step recording is live");
  assert.equal(t1.getAttribute("aria-pressed"), "true");
  assert.equal(timers1.length, 1, "step poll timer started");

  // Still recording on first poll
  timers1[0]();
  await flush();
  assert.equal(t1.classList.contains("btn-primary"), true, "stays highlighted while state === 'recording'");

  // Server deletes recording from live -> GET /learn/lr-1 returns 404 E_NOT_FOUND
  f1.server.stepSession = null;
  timers1[0]();
  await flush();
  await flush();
  assert.equal(f1.handle.state().recording, null, "recording cleared on E_NOT_FOUND");
  assert.equal(cleared1.includes(1), true, "step poll timer cleared");
  assert.deepEqual(f1.told.at(-1), { m: { type: "trellis-learn", session: "lr-1", on: false }, origin: "http://ui" });
  assert.equal(t1.classList.contains("learn-live"), false, "not live after E_NOT_FOUND");
  assert.equal(t1.getAttribute("aria-pressed"), "false");
  t1.click();
  await flush();
  assert.equal(t1.classList.contains("btn-primary"), false, "plain after panel closed");

  // Case 2: poll returns state: "saved" (non-recording state)
  const timers2 = [];
  const cleared2 = [];
  const f2 = fixture({
    mode: "advisor",
    failApiStart: true,
    setInterval: (fn) => { timers2.push(fn); return timers2.length; },
    clearInterval: (id) => cleared2.push(id),
  });
  await flush();
  const t2 = q(f2.slot, ".learn-toggle");
  t2.click();
  await flush();
  await flush();
  assert.equal(t2.classList.contains("btn-primary"), true);

  f2.server.stepSession.state = "saved";
  timers2[0]();
  await flush();
  await flush();
  assert.equal(f2.handle.state().recording, null, "recording cleared when state !== 'recording'");
  assert.equal(cleared2.includes(1), true, "step poll timer cleared");
  assert.deepEqual(f2.told.at(-1), { m: { type: "trellis-learn", session: "lr-1", on: false }, origin: "http://ui" });
  assert.equal(t2.classList.contains("learn-live"), false, "not live after state !== 'recording'");
  assert.equal(t2.getAttribute("aria-pressed"), "false");
  t2.click();
  await flush();
  assert.equal(t2.classList.contains("btn-primary"), false, "plain after panel closed");
});

test("R97: with alwaysShow the slot is visible in every mode and can start/stop; without it only in advisor mode", async () => {
  for (const mode of ["", "operator", "supervisor", "advisor"]) {
    const fHidden = fixture({ mode, alwaysShow: false });
    await flush();
    assert.equal(fHidden.slot.hidden, mode !== "advisor", `without alwaysShow, mode=${mode || "(empty)"}`);

    const fShown = fixture({ mode, alwaysShow: true });
    await flush();
    assert.equal(fShown.slot.hidden, false, `with alwaysShow, mode=${mode || "(empty)"} is visible`);
  }

  // Starts and stops a Watch/Learn session even when mode is empty or operator
  const f = fixture({ mode: "", alwaysShow: true });
  await flush();
  const toggle = q(f.slot, ".learn-toggle");
  toggle.click();
  await flush();
  await flush();
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/start")), "starts step recording in empty mode");
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/api/start")), "starts data-call capture in empty mode");
  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/lr-1/stop")), "stops step recording in empty mode");
  assert.ok(f.calls.some((c) => c.url.endsWith("/learn/api/stop")), "stops data-call capture in empty mode");

  // With nothing to watch, button stays visible and says why when clicked
  const fNoPane = fixture({ mode: "operator", alwaysShow: true, pane: null });
  await flush();
  assert.equal(fNoPane.slot.hidden, false);
  q(fNoPane.slot, ".learn-toggle").click();
  await flush();
  assert.equal(fNoPane.slot.hidden, false);
  assert.equal(q(fNoPane.slot, ".learn-panel").hidden, false);
  assert.match(q(fNoPane.slot, ".learn-app").textContent, /Open an app on this machine in the canvas first/);
  assert.equal(q(fNoPane.slot, ".learn-start-btn").disabled, true);
});

test("D60 & D61: Watch/Learn button uses btn-small, is highlighted (btn-primary) while its panel is open or recording, and plain when closed", async () => {
  const f = fixture({ mode: "advisor", pane: null });
  await flush();
  const toggle = q(f.slot, ".learn-toggle");
  assert.equal(toggle.classList.contains("btn-small"), true, "uses btn-small like Open app");
  assert.equal(toggle.classList.contains("btn-primary"), false, "plain at mount");
  toggle.click();
  await flush();
  assert.equal(q(f.slot, ".learn-panel").hidden, false);
  assert.equal(toggle.classList.contains("btn-primary"), true, "highlighted while open");
  assert.equal(toggle.classList.contains("learn-live"), false, "not learn-live when only open");
  toggle.click();
  await flush();
  assert.equal(q(f.slot, ".learn-panel").hidden, true);
  assert.equal(toggle.classList.contains("btn-primary"), false, "plain when closed");
  f.handle.destroy();
});

test("D59: Watch/Learn on a browser_ext pane uses /mission/api/browser/learn/* for start, poll, stop, cancel and review", async () => {
  const calls = [];
  const server = {
    recSession: null,
    apiSession: null,
    nextSteps: 2,
    skills: [],
    review: null,
  };
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: server.skills });
    if (url.endsWith("/assist/learn-reviews")) {
      return json(200, { messages: server.review ? [{ msg_id: `lr-${server.review.id}`, role: "agent", text: "Review", at: server.review.at, review: server.review }] : [] });
    }
    if (url.endsWith("/assist/learn-review") && method === "POST") {
      if (body.action === "keep") server.review.ops[0].choice = "keep";
      if (body.action === "save") {
        server.review.state = "saved";
        server.review.saved = { kept: 1, message: "Saved 1 learned op." };
      }
      return json(200, { review: server.review });
    }
    if (url.includes("/browser/learn/status")) {
      return json(200, {
        attached: true,
        pane_id: "x-11-abc",
        mode: "advisor",
        api: { learning: Boolean(server.apiSession), session: server.apiSession },
        rec: { recording: Boolean(server.recSession), session: server.recSession },
      });
    }
    if (url.endsWith("/browser/learn/watch/start") && method === "POST") {
      server.recSession = { id: "lr-ext-1", name: body.name, state: "recording", steps: 0, secrets: 0, pane_id: body.pane_id };
      server.apiSession = { id: "la-ext-1", pane_id: body.pane_id, app: { name: body.app_name || "Chrome tab" }, state: "learning" };
      return json(200, { rec: { session: server.recSession }, api: { session: server.apiSession } });
    }
    if (url.endsWith("/browser/learn/rec/stop") && method === "POST") {
      server.recSession = null;
      if (body.save === false) return json(200, { session: { state: "discarded" } });
      const skill = { id: "learned-tab-task", title: "Chrome tab: task", name: "task", app: { name: "Chrome tab", origin: "https://ex" }, steps: 2 };
      server.skills = [skill];
      return json(200, { skill });
    }
    if (url.endsWith("/browser/learn/api/stop") && method === "POST") {
      server.apiSession = null;
      server.review = {
        id: "rev-ext-1",
        session_id: "la-ext-1",
        at: "2026-12-02T00:00:00Z",
        state: "pending",
        app: { name: "Chrome tab", origin: "https://ex" },
        ops: [{ id: "op-1", title: "List items", choice: "drop", verify: { state: "works" }, takes: [] }],
        seen_not_saved: [],
      };
      return json(200, { review_id: "rev-ext-1" });
    }
    return json(404, { error: { message: "nope" } });
  };
  const timers = [];
  const handle = mountLearn(doc, slot, {
    fetch,
    alwaysShow: true,
    missionId: () => "minion",
    getPane: () => ({ pane_id: "x-11-abc", label: "Chrome tab", source: "browser_ext" }),
    pollMs: 0,
    setInterval: (fn) => { timers.push(fn); return timers.length; },
    clearInterval: () => {},
  });
  await flush();

  const toggle = q(slot, ".learn-toggle");
  toggle.click();
  await flush();
  await flush();

  const watchStarts = calls.filter((c) => c.url === "/mission/api/browser/learn/watch/start");
  assert.equal(watchStarts.length, 1, "calls browser/learn/watch/start once");
  assert.equal(watchStarts[0].body.pane_id, "x-11-abc");
  assert.equal(calls.some((c) => c.url.endsWith("/browser/learn/rec/start")), false, "does not call browser/learn/rec/start");
  assert.equal(calls.some((c) => c.url.endsWith("/browser/learn/api/start")), false, "does not call browser/learn/api/start");
  assert.equal(calls.some((c) => c.url.endsWith("/learn/start")), false, "does not call local /learn/start");
  assert.equal(toggle.classList.contains("btn-primary"), true);
  assert.equal(toggle.classList.contains("learn-live"), true);

  // Stop -> browser/learn/rec/stop + browser/learn/api/stop -> review card opens
  q(slot, ".learn-stop").click();
  await flush();
  await flush();
  await flush();
  assert.ok(calls.some((c) => c.url === "/mission/api/browser/learn/rec/stop" && c.body.save === true));
  assert.ok(calls.some((c) => c.url === "/mission/api/browser/learn/api/stop" && c.body.pane_id === "x-11-abc"));
  assert.equal(q(slot, ".learn-review-card").hidden, false, "review card opens");

  // Keep op + Save review works
  q(slot, ".learn-op-keep").click();
  await flush();
  q(slot, ".learn-review-save").click();
  await flush();
  await flush();
  assert.ok(calls.some((c) => c.url === "/mission/api/assist/learn-review" && c.body.action === "save"));
  assert.equal(q(slot, ".learn-review-card").hidden, true);
  handle.destroy();
});

test("R106: Watch/Learn on a browser_ext pane when watch/start rejects with 403 E_DENIED starts neither and shows the denial message", async () => {
  const denyMsg = "the owner did not approve watching and learning this tab; nothing was recorded";
  const calls = [];
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    calls.push({ url, method });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/browser/learn/status")) {
      return json(200, {
        attached: true,
        pane_id: "x-11-abc",
        mode: "advisor",
        api: { learning: false, session: null },
        rec: { recording: false, session: null },
      });
    }
    if (url.endsWith("/browser/learn/watch/start") && method === "POST") {
      return json(403, { error: { code: "E_DENIED", message: denyMsg } });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, {
    fetch,
    alwaysShow: true,
    missionId: () => "minion",
    getPane: () => ({ pane_id: "x-11-abc", label: "Chrome tab", source: "browser_ext" }),
    pollMs: 0,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await flush();

  const toggle = q(slot, ".learn-toggle");
  toggle.click();
  await flush();
  await flush();

  assert.equal(calls.filter((c) => c.url === "/mission/api/browser/learn/watch/start").length, 1, "watch/start called once");
  assert.equal(toggle.classList.contains("learn-live"), false, "toggle is not .learn-live");
  assert.match(q(slot, ".learn-msg").textContent, /the owner did not approve watching and learning this tab; nothing was recorded/);
  handle.destroy();
});

test("Watch/Learn on a browser_ext pane handles partial failure from watch/start when api fails", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  let recSession = null;
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/browser/learn/status")) {
      return json(200, {
        attached: true,
        pane_id: "x-11-abc",
        mode: "advisor",
        api: { learning: false, session: null },
        rec: { recording: Boolean(recSession), session: recSession },
      });
    }
    if (url.endsWith("/browser/learn/watch/start") && method === "POST") {
      recSession = { id: "lr-ext-1", name: body.name, state: "recording", steps: 0, secrets: 0, pane_id: body.pane_id };
      return json(200, { rec: { session: recSession }, api: null, api_error: "tab closed" });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, {
    fetch,
    alwaysShow: true,
    missionId: () => "minion",
    getPane: () => ({ pane_id: "x-11-abc", label: "Chrome tab", source: "browser_ext" }),
    pollMs: 0,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await flush();

  const toggle = q(slot, ".learn-toggle");
  toggle.click();
  await flush();
  await flush();

  assert.equal(toggle.classList.contains("learn-live"), true, "toggle is .learn-live");
  assert.equal(q(slot, ".learn-msg").textContent, "Data calls could not start (tab closed); still watching steps.");
  handle.destroy();
});

// ===== merged from static/learn_health.test.mjs =====
{
// v1.1.0 C16 (docs/78-v110-design.md 5.2, 5.4, 5.7, 6.5): Read-only Skill health view in Learn panel + Memory Skills list.
// Covers all 6 fixture states (working, broken_after_working + held, broken_after_working + needs_attention, never_worked,
// retired, untested), zero <button> elements inside .learn-health-panel, lazy what_changed fetch on <details> open,
// Memory skill badges, and a D33 headless Chrome check at 1440x900.

function sixFixtureHealth() {
  return [
    {
      skill: "deploy-site",
      title: "Deploy site",
      state: "working",
      runs: 12,
      good_runs: 12,
      bad_runs: 0,
      last_run_at: "2026-12-09T10:00:00Z",
      last_good_run: "r-deploy-12",
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
    {
      skill: "sync-orders",
      title: "Sync orders",
      state: "broken_after_working",
      runs: 21,
      good_runs: 5,
      bad_runs: 16,
      last_run_at: "2026-12-09T11:00:00Z",
      last_good_run: "r-sync-5",
      first_bad_run: "r-sync-6",
      held: true,
      held_since: "2026-12-09T10:30:00Z",
      needs_attention: false,
      cause: "Login button missing after app update",
      action: "rollback",
      groups_summary: "14x the same way, 2 other ways",
      chat_words: "tell Kheira: roll back sync-orders",
    },
    {
      skill: "export-csv",
      title: "Export CSV",
      state: "broken_after_working",
      runs: 8,
      good_runs: 6,
      bad_runs: 2,
      last_run_at: "2026-12-09T09:00:00Z",
      last_good_run: "r-csv-6",
      first_bad_run: "r-csv-7",
      held: false,
      needs_attention: true,
      cause: "Export dialog moved to Settings",
      action: "needs_attention",
      groups_summary: "2x the same way",
      chat_words: "tell Kheira: repair export-csv",
    },
    {
      skill: "draft-invoice",
      title: "Draft invoice",
      state: "never_worked",
      runs: 4,
      good_runs: 0,
      bad_runs: 4,
      last_run_at: "2026-12-08T15:00:00Z",
      last_good_run: null,
      first_bad_run: "r-inv-1",
      held: false,
      needs_attention: false,
      cause: "It never worked.",
      action: "needs_attention",
    },
    {
      skill: "legacy-import",
      title: "Legacy import",
      state: "retired",
      runs: 9,
      good_runs: 7,
      bad_runs: 2,
      last_run_at: "2026-12-01T12:00:00Z",
      last_good_run: "r-leg-7",
      first_bad_run: "r-leg-8",
      held: false,
      retired: true,
      needs_attention: false,
      chat_words: "tell Kheira: restore skill legacy-import",
    },
    {
      skill: "check-alerts",
      title: "Check alerts",
      state: "untested",
      runs: 0,
      good_runs: 0,
      bad_runs: 0,
      last_run_at: null,
      last_good_run: null,
      first_bad_run: null,
      held: false,
      needs_attention: false,
    },
  ];
}

function sixFixtureLearnSkills() {
  return sixFixtureHealth().map((h) => ({
    id: h.skill,
    name: h.title,
    title: h.title,
    steps: 3,
    app: { name: "Console", origin: "http://app.local" },
  }));
}

function fixtureDetailsMap() {
  const list = sixFixtureHealth();
  return {
    "sync-orders": {
      skill: list[1],
      runs: [
        { run_id: "r-sync-6", at: "2026-12-09T10:05:00Z", result: "failed", via: "agent", error_text: "Button #submit missing" },
        { run_id: "r-sync-5", at: "2026-12-09T09:00:00Z", result: "worked", via: "agent" },
      ],
      groups: [
        { fp: "fp-1", count: 14, error_text: "Button #submit missing", failed_step: 2 },
        { fp: "fp-2", count: 2, error_text: "Timeout", failed_step: 3 },
      ],
      what_changed: [
        "skill steps changed (hash a1b2 -> c3d4)",
        "app version changed (1.4.0 -> 1.5.0)",
      ],
      review: {
        first_bad_run: "r-sync-6",
        cause: "Login button missing after app update",
        action: "rollback",
      },
      chat_words: "tell Kheira: roll back sync-orders",
    },
  };
}

test("C16: Learn panel shows health badges on Learned skills and Skill health panel, lazy what_changed, and 0 buttons in .learn-health-panel", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const healthList = sixFixtureHealth();
  const learnSkills = sixFixtureLearnSkills();
  const detailsMap = fixtureDetailsMap();

  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ method, url });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: learnSkills, ops: [] });
    if (url.endsWith("/skills/health")) {
      return json(200, { skills: healthList, chat_hint: "To act on a skill, tell Kheira in chat." });
    }
    const detailMatch = /\/skills\/health\/([^/?]+)$/.exec(url);
    if (detailMatch) {
      const name = decodeURIComponent(detailMatch[1]);
      if (detailsMap[name]) return json(200, detailsMap[name]);
      const summary = healthList.find((s) => s.skill === name);
      if (summary) return json(200, { skill: summary, runs: [], groups: [], what_changed: ["no recorded changes"], review: null, chat_words: summary.chat_words || "" });
      return json(404, { error: { code: "E_NOT_FOUND", message: "unknown skill" } });
    }
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/learn/api/status")) return json(200, { learning: false, sessions: [] });
    return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  mountLearn(doc, slot, { apiBase: "/mission/api", fetch, alwaysShow: true });
  slot.querySelector(".learn-toggle").click();
  await flush();
  await flush();

  const skillsList = slot.querySelector(".learn-list");
  assert.ok(skillsList, "Learned skills list exists");
  const skillsText = skillsList.textContent;
  for (const label of ["working", "broken after working", "on hold", "needs you", "never worked", "retired", "untested"]) {
    assert.ok(skillsText.includes(label), `Learned skills list shows "${label}"`);
  }

  const healthPanel = slot.querySelector(".learn-health-panel");
  assert.ok(healthPanel, "Skill health panel exists");
  assert.equal(collectButtons(healthPanel).length, 0, "Skill health panel has zero <button> elements");

  const healthText = healthPanel.textContent;
  for (const expected of [
    "working",
    "broken after working",
    "on hold",
    "needs you",
    "never worked",
    "retired",
    "untested",
    "r-sync-5",
    "r-sync-6",
    "Login button missing after app update",
    "14x the same way, 2 other ways",
    "tell Kheira: roll back sync-orders",
  ]) {
    assert.ok(healthText.includes(expected), `Skill health panel shows "${expected}"`);
  }

  const syncDetails = healthPanel.querySelector(".learn-health-changed");
  assert.ok(syncDetails, "<details class='learn-health-changed'> exists");
  syncDetails.open = true;
  syncDetails.dispatch("toggle");
  await flush();
  await flush();

  assert.ok(calls.some((c) => c.method === "GET" && c.url.includes("/mission/api/skills/health/sync-orders")), "opening details fetches detail endpoint");
  assert.ok(syncDetails.textContent.includes("skill steps changed (hash a1b2 -> c3d4)"), "renders what_changed line 1");
  assert.ok(syncDetails.textContent.includes("app version changed (1.4.0 -> 1.5.0)"), "renders what_changed line 2");
  assert.equal(collectButtons(healthPanel).length, 0, "still zero <button> elements after expanding details");
});

test("C16: Memory panel Skills list shows the same health badges (working, broken after working, never worked, retired, on hold, needs you)", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);

  const memorySkills = [
    { ref: "skill:deploy-site", text: "Deploy site", source: "overlord · skill", state: "active", health_state: "working" },
    { ref: "skill:sync-orders", text: "Sync orders", source: "overlord · skill", state: "active", health_state: "broken_after_working", held: true },
    { ref: "skill:export-csv", text: "Export CSV", source: "overlord · skill", state: "active", health_state: "broken_after_working", needs_attention: true },
    { ref: "skill:draft-invoice", text: "Draft invoice", source: "overlord · skill", state: "active", health_state: "never_worked" },
    { ref: "skill:legacy-import", text: "Legacy import", source: "overlord · archived skill", state: "archived", health_state: "retired" },
    { ref: "skill:check-alerts", text: "Check alerts", source: "overlord · skill", state: "active", health_state: "untested" },
  ];

  const fetch = async (url) => {
    const p = new URL(url, "http://ui.local").pathname;
    if (p.endsWith("/memory")) return json(200, { lists: ["items", "notes", "skills", "changes"], line: "Deleted memories stop being used." });
    if (p.endsWith("/memory/items")) return json(200, { items: [] });
    if (p.endsWith("/memory/notes")) return json(200, { notes: [] });
    if (p.endsWith("/memory/skills")) return json(200, { skills: memorySkills });
    if (p.endsWith("/memory/changes")) return json(200, { changes: [] });
    return json(404, { error: { code: "E_NOT_FOUND", message: "not found" } });
  };

  mountMemory(doc, slot, { apiBase: "/mission/api", fetch });
  slot.querySelector(".memory-toggle").click();
  await flush();
  await flush();

  const panel = slot.querySelector(".memory-panel");
  assert.ok(panel, "Memory panel exists");
  assert.equal(collectButtons(panel).length, 0, "Memory panel remains strictly read-only");
  const text = panel.textContent;
  for (const label of ["working", "broken after working", "never worked", "retired", "on hold", "needs you"]) {
    assert.ok(text.includes(label), `Memory Skills list shows "${label}"`);
  }
});

const CHROME_PATH = "/opt/trellis/chrome-headless-shell/chrome-headless-shell-linux64/chrome-headless-shell";

test("C16 D33 headless Chrome 1440x900: renders 6 skill health badges, groups_summary, chat_words, what_changed, and 0 buttons", { skip: !fs.existsSync(CHROME_PATH) }, async () => {
  const staticDir = import.meta.dirname;
  const MIME = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
  };
  const mission = {
    mission_id: "m-c16-test",
    objective: "Verify skill health view",
    state: "paused",
    stage: "run",
    mode: "advisor",
    archived: false,
  };
  const healthList = sixFixtureHealth();
  const learnSkills = sixFixtureLearnSkills();
  const detailsMap = fixtureDetailsMap();

  const server = http.createServer((req, res) => {
    const urlPath = (req.url || "/").split("?")[0];
    if (urlPath.startsWith("/mission/api/") || urlPath.startsWith("/api/") || urlPath.startsWith("/ops/")) {
      res.setHeader("Content-Type", "application/json");
      if (urlPath === "/mission/api/missions") {
        res.end(JSON.stringify({ login: "cheng@tailnet", missions: [mission], selected_id: mission.mission_id }));
        return;
      }
      if (urlPath === "/mission/api/missions/m-c16-test") {
        res.end(JSON.stringify({ mission }));
        return;
      }
      if (urlPath === "/mission/api/missions/m-c16-test/mode") {
        res.end(JSON.stringify({ mode: "advisor" }));
        return;
      }
      if (urlPath === "/mission/api/learn/skills") {
        res.end(JSON.stringify({ skills: learnSkills, ops: [] }));
        return;
      }
      if (urlPath === "/mission/api/skills/health") {
        res.end(JSON.stringify({ skills: healthList, chat_hint: "To act on a skill, tell Kheira in chat." }));
        return;
      }
      const dm = /^\/mission\/api\/skills\/health\/([^/]+)$/.exec(urlPath);
      if (dm) {
        const name = decodeURIComponent(dm[1]);
        const detail = detailsMap[name] ?? {
          skill: healthList.find((s) => s.skill === name),
          runs: [],
          groups: [],
          what_changed: ["no recorded changes"],
          review: null,
          chat_words: "",
        };
        res.end(JSON.stringify(detail));
        return;
      }
      if (urlPath === "/mission/api/assist/learn-reviews") {
        res.end(JSON.stringify({ messages: [] }));
        return;
      }
      if (urlPath.includes("/learn/api/status")) {
        res.end(JSON.stringify({ learning: false, sessions: [] }));
        return;
      }
      if (urlPath.includes("/canvas-state")) {
        res.end(JSON.stringify({ rev: "r-1", slots: {}, owner_panes: [], agent_panes: [] }));
        return;
      }
      if (urlPath.includes("/machines")) {
        res.end(JSON.stringify({ machines: [{ node_id: "effibit01", name: "effibit01", online: true, status: "online" }] }));
        return;
      }
      if (urlPath.includes("/flow")) {
        res.end(JSON.stringify({ role: "overlord", setup_complete: true, step: "operate", owner_login: "cheng@tailnet" }));
        return;
      }
      if (urlPath.includes("/events") || urlPath.includes("/stream")) {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        res.write(": ok\n\n");
        return;
      }
      res.end(JSON.stringify({}));
      return;
    }
    const rel = urlPath.replace(/^\/mission\//, "").replace(/^\/+/, "") || "operate.html";
    const canvasStaticDir = path.resolve(staticDir, "../../canvas/static");
    const candidate = rel.startsWith("theme/") ? path.resolve(canvasStaticDir, rel) : path.resolve(staticDir, rel);
    const allowedRoot = rel.startsWith("theme/") ? canvasStaticDir : staticDir;
    if (!candidate.startsWith(allowedRoot) || !fs.existsSync(candidate) || !fs.statSync(candidate).isFile()) {
      res.writeHead(404);
      res.end("Not found");
      return;
    }
    res.setHeader("Content-Type", MIME[path.extname(candidate)] || "application/octet-stream");
    res.end(fs.readFileSync(candidate));
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const userDataDir = fs.mkdtempSync("/tmp/c16-test-chrome-");
  const proc = spawn(CHROME_PATH, [
    "--headless",
    "--no-sandbox",
    "--disable-gpu",
    "--remote-debugging-port=0",
    `--user-data-dir=${userDataDir}`,
    "about:blank",
  ], { stdio: ["ignore", "pipe", "pipe"] });

  try {
    const wsUrl = await new Promise((resolve, reject) => {
      let buf = "";
      const onData = (chunk) => {
        buf += chunk.toString();
        const m = buf.match(/DevTools listening on (ws:\/\/[^\s]+)/);
        if (m) resolve(m[1]);
      };
      proc.stderr.on("data", onData);
      proc.stdout.on("data", onData);
      proc.on("exit", (code) => reject(new Error(`chrome exited ${code}: ${buf}`)));
    });
    const targets = await (await fetch(wsUrl.replace(/^ws:/, "http:").replace(/\/devtools\/browser\/.*$/, "/json/list"))).json();
    const pageTarget = targets.find((t) => t.type === "page");
    const ws = new WebSocket(pageTarget.webSocketDebuggerUrl);
    let nextId = 0;
    const pending = new Map();
    await new Promise((resolve, reject) => {
      ws.addEventListener("open", () => resolve());
      ws.addEventListener("error", () => reject(new Error("ws error")));
      ws.addEventListener("message", (ev) => {
        const msg = JSON.parse(String(ev.data));
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
          else p.resolve(msg.result);
        }
      });
    });
    const send = (method, params = {}) => {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        ws.send(JSON.stringify({ id, method, params }));
      });
    };

    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
    await send("Page.navigate", { url: `http://127.0.0.1:${port}/mission/operate.html` });

    let opened = false;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 80));
      const res = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const btn = document.querySelector(".learn-toggle");
          if (!btn || btn.closest("[hidden]")) return false;
          btn.click();
          return true;
        })()`,
      });
      if (res?.result?.value) {
        opened = true;
        break;
      }
    }
    assert.ok(opened, "Watch/Learn toggle became visible and clicked");

    let panelState = null;
    for (let attempt = 0; attempt < 30; attempt++) {
      await new Promise((r) => setTimeout(r, 80));
      const res = await send("Runtime.evaluate", {
        returnByValue: true,
        expression: `(() => {
          const panel = document.querySelector(".learn-health-panel");
          if (!panel || !panel.textContent.includes("sync-orders")) return null;
          const det = panel.querySelector("details.learn-health-changed");
          if (det && !det.open) {
            det.querySelector("summary")?.click();
            return null;
          }
          if (det && !det.textContent.includes("skill steps changed")) return null;
          return {
            text: panel.textContent,
            detailsText: det ? det.textContent : "",
            buttonCount: panel.querySelectorAll("button").length,
          };
        })()`,
      });
      if (res?.result?.value) {
        panelState = res.result.value;
        break;
      }
    }
    assert.ok(panelState, "Skill health panel rendered and expanded details");
    assert.equal(panelState.buttonCount, 0, "0 <button> elements in .learn-health-panel");
    for (const expected of [
      "working",
      "broken after working",
      "on hold",
      "needs you",
      "never worked",
      "retired",
      "untested",
      "14x the same way, 2 other ways",
      "tell Kheira: roll back sync-orders",
    ]) {
      assert.ok(panelState.text.includes(expected), `Chrome rendered "${expected}"`);
    }
    assert.ok(panelState.detailsText.includes("skill steps changed (hash a1b2 -> c3d4)"), "Chrome rendered what_changed");
    ws.close();
  } finally {
    proc.kill("SIGKILL");
    server.close();
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
}

// ===== merged from static/learn_r158.test.mjs =====
{
// R158: the Watch/Learn panel's "Planner lessons" section. Shown when GET /mission/api/planner/lessons answers (the machine that plans),
// hidden when it fails (404 elsewhere). Each lesson in plain words with Delete (asks "Really delete?" first) and, for a words lesson not
// yet accepted, "This was done". FakeDocument, fake fetch; the lessons are the Changi runs'.
const settle = async () => {
  for (let i = 0; i < 8; i++) await flush();
};

const APP = "http://127.0.0.1:42003";

const lessons = () => [
  {
    id: "way1",
    kind: "way",
    text: 'for "Singapore Changi Airport and its runways are in view on the map" use the app command "Show in gods eye view": it worked 1 time',
  },
  {
    id: "words1",
    kind: "words",
    text: 'the app did not show "ON" for "Live flights show over the map view" (refused 1 time); it showed: switch "Live Flights: FALLBACK"; text "76 aircraft"',
  },
];

function fixture({ planner = { apps: [{ app: APP, app_name: "God's Eye View", lessons: lessons(), dropped: [] }] } } = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const server = { planner };
  const fetch = async (url, init = {}) => {
    const method = init.method || "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: [], ops: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    if (url.includes("/learn/api/status")) return json(200, { learning: false, sessions: [] });
    if (url === "/mission/api/planner/lessons" && method === "GET") {
      if (!server.planner) return json(404, { error: { code: "E_NOT_FOUND", message: "This machine does not plan missions." } });
      return json(200, server.planner);
    }
    if (url === "/mission/api/planner/lessons/delete" && method === "POST") {
      for (const a of server.planner.apps) a.lessons = a.lessons.filter((l) => l.id !== body.id);
      return json(200, { deleted: body.id, message: "Lesson deleted. The planner will not use it again." });
    }
    if (url === "/mission/api/planner/lessons/accept" && method === "POST") {
      for (const a of server.planner.apps) for (const l of a.lessons) if (l.id === body.id) l.accepted = "owner";
      return json(200, { accepted: body.id, message: "Noted: the next check of a step like this accepts what the app showed." });
    }
    return json(404, { error: { message: "nope" } });
  };
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => ({ pane_id: "p1", label: "God's Eye View" }), pollMs: 0, win: { location: { origin: "http://ui" } } });
  return { doc, slot, calls, server, handle };
}

const qa = (root, sel) => root.querySelectorAll(sel);

const item = (slot, id) => qa(slot, ".learn-plan-item").find((li) => li.dataset.lesson === id);

test("R158: the Planner lessons section is hidden on a machine that does not plan (the lessons route answers 404)", async () => {
  const f = fixture({ planner: null });
  await settle();
  assert.ok(f.calls.some((c) => c.url === "/mission/api/planner/lessons"), "it asked after the skills list");
  assert.equal(q(f.slot, ".learn-plan-head").hidden, true);
  assert.equal(q(f.slot, ".learn-plan-note").hidden, true);
  assert.equal(q(f.slot, ".learn-plan-list").hidden, true);
  assert.equal(qa(f.slot, ".learn-plan-item").length, 0);
  f.handle.destroy();
});

test("R158: the planner's lessons show per app, in plain words, with Delete and 'This was done' only on a words lesson", async () => {
  const f = fixture();
  await settle();
  const head = q(f.slot, ".learn-plan-head");
  assert.equal(head.hidden, false);
  assert.equal(head.textContent, "Planner lessons");
  assert.equal(q(f.slot, ".learn-plan-list").hidden, false);
  const app = q(f.slot, ".learn-plan-app");
  assert.equal(app.dataset.app, APP);
  assert.equal(q(app, ".learn-plan-app-name").textContent, "God's Eye View");
  const items = qa(f.slot, ".learn-plan-item");
  assert.deepEqual(items.map((li) => li.dataset.lesson), ["way1", "words1"]);
  assert.equal(q(items[0], ".learn-plan-text").textContent, lessons()[0].text);
  assert.equal(q(items[1], ".learn-plan-text").textContent, lessons()[1].text);
  assert.equal(q(items[0], ".learn-plan-accept"), null, "a way lesson cannot be accepted");
  assert.equal(q(items[1], ".learn-plan-accept").textContent, "This was done");
  for (const li of items) assert.equal(q(li, ".learn-plan-delete").textContent, "Delete");
  f.handle.destroy();
});

test("R158: Delete asks once more ('Really delete?'), then posts the lesson's app and id and the list is read again", async () => {
  const f = fixture();
  await settle();
  q(item(f.slot, "way1"), ".learn-plan-delete").click();
  await settle();
  assert.ok(!f.calls.some((c) => c.url.endsWith("/planner/lessons/delete")), "nothing posted on the first click");
  const sure = q(item(f.slot, "way1"), ".learn-plan-delete");
  assert.equal(sure.textContent, "Really delete?");
  assert.ok(sure.classList.contains("btn-danger"));
  assert.equal(q(item(f.slot, "words1"), ".learn-plan-delete").textContent, "Delete", "only the clicked lesson asks");
  sure.click();
  await settle();
  const post = f.calls.find((c) => c.url === "/mission/api/planner/lessons/delete");
  assert.ok(post, JSON.stringify(f.calls.map((c) => c.url)));
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { app: APP, id: "way1" });
  assert.equal(item(f.slot, "way1"), undefined, "gone after the list is read again");
  assert.ok(item(f.slot, "words1"));
  assert.equal(q(f.slot, ".learn-msg").textContent, "Lesson deleted. The planner will not use it again.");
  f.handle.destroy();
});

test("R158: 'This was done' posts accept for the words lesson; then it has no such button", async () => {
  const f = fixture();
  await settle();
  q(item(f.slot, "words1"), ".learn-plan-accept").click();
  await settle();
  const post = f.calls.find((c) => c.url === "/mission/api/planner/lessons/accept");
  assert.ok(post);
  assert.equal(post.method, "POST");
  assert.deepEqual(post.body, { app: APP, id: "words1" });
  assert.equal(q(item(f.slot, "words1"), ".learn-plan-accept"), null);
  assert.match(q(f.slot, ".learn-msg").textContent, /^Noted/);
  f.handle.destroy();
});

test("R158: a planning machine with nothing learned yet says so", async () => {
  const f = fixture({ planner: { apps: [] } });
  await settle();
  assert.equal(q(f.slot, ".learn-plan-head").hidden, false);
  assert.match(q(f.slot, ".learn-plan-list").textContent, /^Nothing learned yet/);
  f.handle.destroy();
});
}

// ===== merged from static/learn_rx_review_t8abcdbbb.test.mjs =====
{
// Review t_8abcdbbb (independent reviewer) repro, turned around by card t_13f3b8df (v1.0.12 item 2): the overlord's Operation page
// (operate.mjs) passes the pane's `source`, and an attached browser-add-on tab always takes the add-on Watch/Learn route.
test("both pages' getPane passes the pane's `source` (the minion page mounts the panel since K15)", () => {
  const op = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  const line = op.split("\n").find((l) => l.includes("return { pane_id: key.split"));
  assert.ok(line, "found operate.mjs getPane return");
  assert.equal(/source: pane.source/.test(line), true, `operate.mjs getPane: ${line.trim()}`);
  const mi = readFileSync(new URL("./minion-operate.mjs", import.meta.url), "utf8");
  assert.match(mi, /pane_id: p\.pane_id, label: [^\n]*source: p\.source/, "minion-operate.mjs getPane");
});

test("Watch/Learn on the owner's attached tab posts /browser/learn/watch/start, never the local routes (even with no source given)", async () => {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
    if (url.endsWith("/learn/skills")) return json(200, { skills: [] });
    if (url.endsWith("/assist/learn-reviews")) return json(200, { messages: [] });
    // what Ryzen answered after the card was approved (chat 2026-12-06T16:47:49Z, same capture path)
    if (url.endsWith("/learn/api/start")) return json(404, { error: { code: "E_NOT_FOUND", message: "cannot look at the app's network: the browser did not answer in 30 s" } });
    if (url.endsWith("/learn/start")) return json(404, { error: { code: "E_NOT_FOUND", message: "cannot look at the app: the browser did not answer in 30 s" } });
    if (url.endsWith("/browser/learn/watch/start")) return json(503, { error: { code: "E_UNAVAILABLE", message: "your browser tab with God's Eye View is not answering" } });
    return json(404, { error: { message: "nope" } });
  };
  // the shape operate.mjs returned before the fix for the attached Edge tab of the evidence (x-225253142-a43f73): no source
  const handle = mountLearn(doc, slot, {
    fetch,
    alwaysShow: true,
    missionId: () => "m1",
    getPane: () => ({ pane_id: "x-225253142-a43f73", label: "God's Eye View", frame: {} }),
    pollMs: 0,
    setInterval: () => 1,
    clearInterval: () => {},
  });
  await flush();
  q(slot, ".learn-toggle").click();
  for (let i = 0; i < 5; i++) await flush();
  const urls = calls.filter((c) => c.method === "POST").map((c) => c.url);
  console.log("POSTs:", JSON.stringify(urls));
  console.log("panel message:", JSON.stringify(q(slot, ".learn-msg")?.textContent ?? ""));
  assert.equal(urls.some((u) => u.endsWith("/browser/learn/watch/start")), true, "uses the add-on route");
  assert.equal(urls.some((u) => u === "/mission/api/learn/api/start"), false, "never the local data-call route");
  assert.equal(urls.some((u) => u === "/mission/api/learn/start"), false, "never the local step route");
  handle.destroy?.();
});
}

// ===== merged from static/learn_share.test.mjs =====
{
// R134 SHARE-3: the skills page asks where to delete a shared skill, and says where each skill came from.
const flush = async () => {
  for (let i = 0; i < 6; i++) await new Promise((r) => setImmediate(r));
};

const SKILL = { id: "learned-quakes", title: "Quake Map: earthquakes today", name: "earthquakes today", app: { name: "Quake Map", origin: "http://q" }, steps: 1, made_on: "effibit01", made_by: "source", share_note: "kept local version, the shared one failed here: no answer" };

async function page(list) {
  const doc = new FakeDocument();
  const slot = doc.createElement("span");
  doc.body.append(slot);
  const calls = [];
  const json = (data) => ({ ok: true, status: 200, json: async () => data });
  const fetch = async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET" });
    if (url.endsWith("/learn/skills")) return json(list);
    if (init?.method === "DELETE") return json({ ok: true });
    return json({});
  };
  const handle = mountLearn(doc, slot, { fetch, alwaysShow: true, missionId: () => "m1", getPane: () => null, pollMs: 0, win: { location: { origin: "http://ui" } } });
  await handle.refresh();
  slot.querySelector(".learn-toggle").click();
  await flush();
  const q = (sel) => slot.querySelector(sel);
  const deletes = () => calls.filter((c) => c.method === "DELETE").map((c) => c.url);
  return { slot, q, deletes, handle };
}

test("a shared skill shows where it was made, 'from code' and why the local copy was kept; waiting skills are listed", async () => {
  const p = await page({ skills: [SKILL], sharing: true, waiting: [{ skill: "learned-other", title: "Other App: open it", reason: "waiting for the app on this machine", made_on: "ryzen" }] });
  assert.equal(p.q(".learn-made-on").textContent, "made on effibit01");
  assert.equal(p.q(".learn-from-code").textContent, "from code");
  assert.match(p.q(".learn-share-note").textContent, /^kept local version/);
  const waiting = p.q(".learn-item-waiting");
  assert.match(waiting.textContent, /Other App: open it/);
  assert.match(waiting.textContent, /made on ryzen/);
  assert.match(waiting.textContent, /waiting for the app on this machine/);
  p.handle.destroy();
});

for (const [button, scope] of [[".learn-delete-all", "all"], [".learn-delete-here", "here"]]) {
  test(`Delete on a shared skill asks the plain question; ${scope} sends scope=${scope}`, async () => {
    const p = await page({ skills: [SKILL], sharing: true, waiting: [] });
    p.q(".learn-delete").click();
    await flush();
    assert.equal(p.q(".learn-delete-question").textContent, "Remove from this machine only, or from every machine?");
    assert.deepEqual(p.deletes(), [], "nothing is deleted before the answer");
    p.q(button).click();
    await flush();
    assert.deepEqual(p.deletes(), [`/mission/api/learn/skills/learned-quakes?scope=${scope}`]);
    p.handle.destroy();
  });
}

test("Cancel deletes nothing; a node that does not share still asks 'Really delete?'", async () => {
  const p = await page({ skills: [SKILL], sharing: true, waiting: [] });
  p.q(".learn-delete").click();
  p.q(".learn-delete-cancel").click();
  await flush();
  assert.equal(p.q(".learn-delete-ask"), null);
  assert.deepEqual(p.deletes(), []);
  p.handle.destroy();

  const alone = await page({ skills: [SKILL] });
  alone.q(".learn-delete").click();
  assert.equal(alone.q(".learn-delete").textContent, "Really delete?");
  alone.q(".learn-delete").click();
  await flush();
  assert.deepEqual(alone.deletes(), ["/mission/api/learn/skills/learned-quakes"]);
  alone.handle.destroy();
});
}

test("K15: openList opens the learned skills list in any mode, never starts a watch, and Close puts it away", async () => {
  for (const mode of ["advisor", "operator"]) {
    const f = fixture({ mode });
    f.server.skills = [
      { id: "s1", title: "God's Eye View: clouds", name: "clouds", app: { name: "God's Eye View" }, steps: 2 },
      { id: "s2", title: "God's Eye View: ships", name: "ships", app: { name: "God's Eye View" }, steps: 3 },
      { id: "s3", title: "Notepad: save", name: "save", app: { name: "Notepad" }, steps: 1 },
    ];
    await flush();
    const panel = q(f.slot, ".learn-panel");
    const said = await panel.openList();
    assert.equal(said, "3 learned skills to review: 2 in God's Eye View, 1 in Notepad. The list is open.", mode);
    assert.equal(f.slot.hidden, false, mode);
    assert.equal(panel.hidden, false, mode);
    assert.equal(f.slot.querySelectorAll(".learn-item").length, 3, mode);
    assert.equal(q(f.slot, ".learn-start").hidden, mode === "operator", "Start is offered in Apprentice mode only");
    assert.equal(f.calls.some((c) => /\/learn\/(api\/)?start$/.test(c.url)), false, "no watch started");
    await f.handle.refresh();
    assert.equal(panel.hidden, false, "the mode poll keeps the list open");
    q(f.slot, ".learn-close").click();
    assert.equal(panel.hidden, true, mode);
    assert.equal(f.slot.hidden, mode === "operator", "closed: the mode rule applies again");
    f.handle.destroy();
  }
});

test("K15: openList says when nothing is learned", async () => {
  const f = fixture();
  await flush();
  assert.equal(await q(f.slot, ".learn-panel").openList(), "The learned skills list is open. Nothing is learned yet.");
  f.handle.destroy();
});

{
  function k18Mount(skills, healthSkills) {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    let currentSkills = skills.slice();
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: healthSkills });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (url.endsWith("/rename") && method === "POST") {
        currentSkills = currentSkills.map((s) => (url.includes(s.id) ? { ...s, name: body.name, title: `${s.app?.name ?? "App"}: ${body.name}` } : s));
        return json(200, { skill: currentSkills[0] });
      }
      if (method === "DELETE") {
        currentSkills = currentSkills.filter((s) => !url.includes(s.id));
        return json(200, { ok: true });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    return { doc, slot, handle };
  }

  function makeSkill(id, name) {
    return { id, title: `World map: ${name}`, name, app: { name: "World map", origin: "http://m" }, steps: 2 };
  }

  test("K18: splitSkillsByHealth puts working, untested, and retired first and broken_after_working and never_worked in notWorking, preserving order", () => {
    const skills = [
      makeSkill("s1", "one"),
      makeSkill("s2", "two"),
      makeSkill("s3", "three"),
      makeSkill("s4", "four"),
      makeSkill("s5", "five"),
      makeSkill("s6", "six"),
      makeSkill("s7", "missing-health"),
    ];
    const healthBySkill = new Map([
      ["s1", { skill: "s1", state: "working" }],
      ["s2", { skill: "s2", state: "broken_after_working" }],
      ["s3", { skill: "s3", state: "untested" }],
      ["s4", { skill: "s4", state: "never_worked" }],
      ["s5", { skill: "s5", state: "retired" }],
      ["s6", { skill: "s6", state: "broken_after_working" }],
    ]);

    const { working, notWorking } = splitSkillsByHealth(skills, healthBySkill);
    assert.deepEqual(
      working.map((s) => s.id),
      ["s1", "s3", "s5", "s7"],
    );
    assert.deepEqual(
      notWorking.map((s) => s.id),
      ["s2", "s4", "s6"],
    );
  });

  test("K18: mixed-state skills list shows working first and the not-working group collapsed below with its count", async () => {
    const skills = [
      makeSkill("s1", "alpha"),
      makeSkill("s2", "bravo"),
      makeSkill("s3", "charlie"),
      makeSkill("s4", "delta"),
      makeSkill("s5", "echo"),
      makeSkill("s6", "foxtrot"),
    ];
    const health = [
      { skill: "s1", state: "working" },
      { skill: "s2", state: "broken_after_working" },
      { skill: "s3", state: "untested" },
      { skill: "s4", state: "never_worked" },
      { skill: "s5", state: "retired" },
      { skill: "s6", state: "broken_after_working" },
    ];
    const { slot, handle } = k18Mount(skills, health);
    await flush();
    await q(slot, ".learn-panel").openList();

    const listEl = q(slot, ".learn-list");
    const directWorking = listEl.children.filter((el) => el.classList.contains("learn-item"));
    assert.deepEqual(
      directWorking.map((el) => el.dataset.skill),
      ["s1", "s3", "s5"],
      "working, untested, and retired rows appear first in original order",
    );

    const notWorkingSection = q(slot, ".learn-not-working");
    assert.ok(notWorkingSection, ".learn-not-working section exists");
    assert.equal(listEl.children.at(-1), notWorkingSection, ".learn-not-working sits after working rows inside .learn-list");

    const toggle = q(slot, ".learn-not-working-toggle");
    assert.equal(toggle.tagName, "BUTTON");
    assert.equal(toggle.getAttribute("type"), "button");
    assert.equal(toggle.textContent, "Not working (3)");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");

    const notWorkingList = q(slot, ".learn-not-working-list");
    assert.equal(notWorkingList.hidden, true);

    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(notWorkingList.hidden, false);

    const notWorkingRows = notWorkingList.querySelectorAll(".learn-item");
    assert.deepEqual(
      notWorkingRows.map((el) => el.dataset.skill),
      ["s2", "s4", "s6"],
      "not-working rows appear in original order",
    );

    for (const row of notWorkingRows) {
      assert.ok(q(row, ".learn-replay"), "not-working row has replay button");
      assert.ok(q(row, ".learn-rename"), "not-working row has rename button");
      assert.ok(q(row, ".learn-delete"), "not-working row has delete button");
      assert.ok(q(row, ".learn-health-badge"), "not-working row has health badge");
    }

    q(notWorkingRows[0], ".learn-delete").click();
    const reopenedList = q(slot, ".learn-not-working-list");
    const reopenedToggle = q(slot, ".learn-not-working-toggle");
    assert.equal(reopenedList.hidden, false, ".learn-not-working-list stays open after clicking Delete");
    assert.equal(reopenedToggle.getAttribute("aria-expanded"), "true");
    assert.equal(q(reopenedList.querySelectorAll(".learn-item")[0], ".learn-delete").textContent, "Really delete?");

    reopenedToggle.click();
    assert.equal(q(slot, ".learn-not-working-toggle").getAttribute("aria-expanded"), "false");
    assert.equal(q(slot, ".learn-not-working-list").hidden, true);

    handle.destroy();
  });

  test("K18: N=0 shows no Not working section, and all-not-working list does not show Nothing learned yet", async () => {
    const workingOnly = k18Mount(
      [makeSkill("s1", "one"), makeSkill("s2", "two"), makeSkill("s3", "three")],
      [
        { skill: "s1", state: "working" },
        { skill: "s2", state: "untested" },
        { skill: "s3", state: "retired" },
      ],
    );
    await flush();
    await q(workingOnly.slot, ".learn-panel").openList();
    assert.equal(workingOnly.slot.querySelector(".learn-not-working"), null);
    assert.equal(workingOnly.slot.querySelector(".learn-not-working-toggle"), null);
    assert.deepEqual(
      q(workingOnly.slot, ".learn-list").children.map((el) => el.dataset.skill),
      ["s1", "s2", "s3"],
    );
    workingOnly.handle.destroy();

    const allBroken = k18Mount(
      [makeSkill("b1", "broken"), makeSkill("b2", "never")],
      [
        { skill: "b1", state: "broken_after_working" },
        { skill: "b2", state: "never_worked" },
      ],
    );
    await flush();
    await q(allBroken.slot, ".learn-panel").openList();
    assert.equal(q(allBroken.slot, ".learn-list").querySelector(".learn-empty"), null);
    const toggle = q(allBroken.slot, ".learn-not-working-toggle");
    assert.equal(toggle.textContent, "Not working (2)");
    assert.equal(toggle.getAttribute("aria-expanded"), "false");
    assert.equal(q(allBroken.slot, ".learn-not-working-list").hidden, true);
    toggle.click();
    assert.equal(toggle.getAttribute("aria-expanded"), "true");
    assert.equal(q(allBroken.slot, ".learn-not-working-list").hidden, false);
    assert.deepEqual(
      q(allBroken.slot, ".learn-not-working-list").querySelectorAll(".learn-item").map((el) => el.dataset.skill),
      ["b1", "b2"],
    );
    allBroken.handle.destroy();
  });

  test("K19: Delete all not working button shows only when N>0, confirm deletes only broken_after_working and never_worked, cancel deletes none", async () => {
    const workingOnly = k18Mount([makeSkill("w1", "ok")], [{ skill: "w1", state: "working" }]);
    await flush();
    await q(workingOnly.slot, ".learn-panel").openList();
    assert.equal(q(workingOnly.slot, ".learn-delete-all-not-working"), null);
    workingOnly.handle.destroy();

    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    let currentSkills = [
      makeSkill("w1", "working-one"),
      makeSkill("u1", "untested-one"),
      makeSkill("r1", "retired-one"),
      makeSkill("b1", "broken-one"),
      makeSkill("n1", "never-one"),
    ];
    let currentHealth = [
      { skill: "w1", state: "working" },
      { skill: "u1", state: "untested" },
      { skill: "r1", state: "retired" },
      { skill: "b1", state: "broken_after_working" },
      { skill: "n1", state: "never_worked" },
    ];
    const deleted = [];
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "DELETE") {
        const id = decodeURIComponent(url.split("/learn/skills/")[1].split("?")[0]);
        deleted.push(id);
        currentSkills = currentSkills.filter((s) => s.id !== id);
        return json(200, { ok: true });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    const btn = q(slot, ".learn-delete-all-not-working");
    assert.ok(btn);
    assert.equal(btn.textContent, "Delete all not working (2)");

    btn.click();
    const confirmBox = q(slot, ".learn-delete-all-confirm");
    assert.ok(confirmBox);
    assert.equal(confirmBox.hidden, false);
    assert.match(confirmBox.textContent, /2/);
    assert.match(confirmBox.textContent, /World map/);
    assert.match(confirmBox.textContent, /cannot be undone/i);

    q(slot, ".learn-delete-all-confirm-no").click();
    assert.equal(deleted.length, 0);
    assert.equal(q(slot, ".learn-delete-all-confirm").hidden, true);

    btn.click();
    q(slot, ".learn-delete-all-confirm-yes").click();
    await flush();
    assert.deepEqual(deleted, ["b1", "n1"]);
    assert.deepEqual(currentSkills.map((s) => s.id), ["w1", "u1", "r1"]);
    handle.destroy();
  });

  test("K19: failed delete keeps going and reports count + names; skill that became working is skipped", async () => {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    let currentSkills = [
      makeSkill("b1", "broken-one"),
      makeSkill("b2", "broken-two"),
      makeSkill("n1", "never-one"),
    ];
    let currentHealth = [
      { skill: "b1", state: "broken_after_working" },
      { skill: "b2", state: "broken_after_working" },
      { skill: "n1", state: "never_worked" },
    ];
    const deleted = [];
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "DELETE") {
        const id = decodeURIComponent(url.split("/learn/skills/")[1].split("?")[0]);
        if (id === "b1") return json(500, { error: "disk error" });
        deleted.push(id);
        currentSkills = currentSkills.filter((s) => s.id !== id);
        return json(200, { ok: true });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    q(slot, ".learn-delete-all-not-working").click();
    // Before confirming, n1 turns working
    currentHealth = [
      { skill: "b1", state: "broken_after_working" },
      { skill: "b2", state: "broken_after_working" },
      { skill: "n1", state: "working" },
    ];
    q(slot, ".learn-delete-all-confirm-yes").click();
    await flush();

    assert.deepEqual(deleted, ["b2"]);
    const msg = q(slot, ".learn-msg")?.textContent ?? "";
    assert.match(msg, /Deleted 1 of 2; 1 could not be deleted/);
    assert.match(msg, /broken-one/);
    handle.destroy();
  });

  test("K20: Try again button shows only when N>0, click asks for confirm in plain words, cancel runs nothing", async () => {
    const workingOnly = k18Mount(
      [makeSkill("w1", "ok"), makeSkill("u1", "untested"), makeSkill("r1", "retired")],
      [
        { skill: "w1", state: "working" },
        { skill: "u1", state: "untested" },
        { skill: "r1", state: "retired" },
      ],
    );
    await flush();
    await q(workingOnly.slot, ".learn-panel").openList();
    assert.equal(workingOnly.slot.querySelector(".learn-try-again-not-working"), null);
    workingOnly.handle.destroy();

    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const currentSkills = [
      makeSkill("w1", "working-one"),
      makeSkill("u1", "untested-one"),
      makeSkill("r1", "retired-one"),
      makeSkill("b1", "broken-one"),
      makeSkill("n1", "never-one"),
    ];
    const currentHealth = [
      { skill: "w1", state: "working" },
      { skill: "u1", state: "untested" },
      { skill: "r1", state: "retired" },
      { skill: "b1", state: "broken_after_working" },
      { skill: "n1", state: "never_worked" },
    ];
    const relearnCalls = [];
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "POST" && url.includes("/relearn")) {
        relearnCalls.push(url);
        return json(200, { ok: true });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    const btn = q(slot, ".learn-try-again-not-working");
    assert.ok(btn);
    assert.equal(btn.textContent, "Try again (2)");

    btn.click();
    const confirmBox = q(slot, ".learn-try-again-confirm");
    assert.ok(confirmBox);
    assert.equal(confirmBox.hidden, false);
    assert.match(confirmBox.textContent, /2/);
    assert.match(confirmBox.textContent, /from scratch/i);
    assert.match(confirmBox.textContent, /several minutes/i);

    q(slot, ".learn-try-again-confirm-no").click();
    assert.equal(q(slot, ".learn-try-again-confirm").hidden, true);
    assert.equal(relearnCalls.length, 0);
    handle.destroy();
  });

  test("K20: confirm re-learns each not-working skill once in sequence and no working skill, shows progress k of N, and reports Now working / still not working with reasons", async () => {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const currentSkills = [
      makeSkill("w1", "working-one"),
      makeSkill("u1", "untested-one"),
      makeSkill("r1", "retired-one"),
      makeSkill("b1", "broken-one"),
      makeSkill("n1", "never-one"),
    ];
    let currentHealth = [
      { skill: "w1", state: "working" },
      { skill: "u1", state: "untested" },
      { skill: "r1", state: "retired" },
      { skill: "b1", state: "broken_after_working" },
      { skill: "n1", state: "never_worked" },
    ];
    const relearnedIds = [];
    let inFlight = 0;
    const resolvers = new Map();
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "POST" && url.includes("/learn/skills/") && url.split("?")[0].endsWith("/relearn")) {
        const id = decodeURIComponent(url.split("/learn/skills/")[1].split("/")[0]);
        assert.equal(inFlight, 0, "relearn requests must execute sequentially");
        inFlight += 1;
        relearnedIds.push(id);
        const res = await new Promise((resolve) => {
          resolvers.set(id, resolve);
        });
        inFlight -= 1;
        return res;
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    q(slot, ".learn-try-again-not-working").click();
    q(slot, ".learn-try-again-confirm-yes").click();

    await waitFor(() => relearnedIds.length >= 1, "b1 relearn started", 500);
    assert.equal(relearnedIds[0], "b1");
    assert.match(q(slot, ".learn-try-again-status")?.textContent ?? "", /1 of 2:/);

    currentHealth = currentHealth.map((h) => (h.skill === "b1" ? { skill: "b1", state: "working" } : h));
    resolvers.get("b1")(json(200, { skill: currentSkills.find((s) => s.id === "b1"), status: "working", replaced: true }));

    await waitFor(() => relearnedIds.length >= 2, "n1 relearn started", 500);
    assert.equal(relearnedIds[1], "n1");
    assert.match(q(slot, ".learn-try-again-status")?.textContent ?? "", /2 of 2:/);

    resolvers.get("n1")(
      json(200, {
        skill: currentSkills.find((s) => s.id === "n1"),
        status: "still_not_working",
        replaced: false,
        reason: "button gone",
      }),
    );

    await flush();
    await waitFor(() => /Now working:/.test(q(slot, ".learn-msg")?.textContent ?? ""), "final summary message", 500);
    assert.deepEqual(relearnedIds, ["b1", "n1"]);
    const msg = q(slot, ".learn-msg")?.textContent ?? "";
    assert.match(msg, /Now working: 1, still not working: 1/);
    assert.match(msg, /button gone/);
    assert.match(msg, /never-one/);
    handle.destroy();
  });

  test("K20: stop ends the run after the current skill", async () => {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const currentSkills = [
      makeSkill("b1", "broken-one"),
      makeSkill("b2", "broken-two"),
      makeSkill("n1", "never-one"),
    ];
    let currentHealth = [
      { skill: "b1", state: "broken_after_working" },
      { skill: "b2", state: "broken_after_working" },
      { skill: "n1", state: "never_worked" },
    ];
    const relearnedIds = [];
    const resolvers = new Map();
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "POST" && url.includes("/learn/skills/") && url.split("?")[0].endsWith("/relearn")) {
        const id = decodeURIComponent(url.split("/learn/skills/")[1].split("/")[0]);
        relearnedIds.push(id);
        return await new Promise((resolve) => {
          resolvers.set(id, resolve);
        });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPane: () => ({ pane_id: "p1", label: "World map" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    q(slot, ".learn-try-again-not-working").click();
    q(slot, ".learn-try-again-confirm-yes").click();

    await waitFor(() => relearnedIds.length >= 1, "b1 relearn started", 500);
    q(slot, ".learn-try-again-stop").click();

    currentHealth = currentHealth.map((h) => (h.skill === "b1" ? { skill: "b1", state: "working" } : h));
    resolvers.get("b1")(json(200, { skill: currentSkills.find((s) => s.id === "b1"), status: "working", replaced: true }));
    await flush();

    assert.deepEqual(relearnedIds, ["b1"]);
    const msg = q(slot, ".learn-msg")?.textContent ?? "";
    assert.match(msg, /Now working: 1, still not working: 0/);
    handle.destroy();
  });

  test("K20: Try again skips skill that turned working before confirm and uses getPanes origin match", async () => {
    const doc = new FakeDocument();
    const slot = doc.createElement("span");
    doc.body.append(slot);
    const currentSkills = [
      { ...makeSkill("b1", "broken-a"), title: "App A: broken-a", app: { name: "App A", origin: "http://app-a.test" } },
      { ...makeSkill("b2", "broken-b"), title: "App B: broken-b", app: { name: "App B", origin: "http://app-b.test" } },
    ];
    let currentHealth = [
      { skill: "b1", state: "broken_after_working" },
      { skill: "b2", state: "broken_after_working" },
    ];
    const relearnCalls = [];
    const fetch = async (url, init = {}) => {
      const method = init.method || "GET";
      const body = init.body ? JSON.parse(init.body) : undefined;
      if (url.endsWith("/mode")) return json(200, { mode: "advisor" });
      if (url.endsWith("/learn/skills") && method === "GET") return json(200, { skills: currentSkills, ops: [] });
      if (url.endsWith("/skills/health") && method === "GET") return json(200, { skills: currentHealth });
      if (url.endsWith("/assist/learn-reviews") && method === "GET") return json(200, { messages: [] });
      if (url.includes("/learn/api/status") && method === "GET") return json(200, { learning: false, sessions: [] });
      if (method === "POST" && url.includes("/learn/skills/") && url.split("?")[0].endsWith("/relearn")) {
        const id = decodeURIComponent(url.split("/learn/skills/")[1].split("/")[0]);
        relearnCalls.push({ id, body });
        currentHealth = currentHealth.map((h) => (h.skill === id ? { skill: id, state: "working" } : h));
        return json(200, { skill: currentSkills.find((s) => s.id === id), status: "working", replaced: true });
      }
      return json(200, {});
    };
    const handle = mountLearn(doc, slot, {
      fetch,
      alwaysShow: true,
      missionId: () => "m1",
      getPanes: () => [
        { pane_id: "p-a", origin: "http://app-a.test" },
        { pane_id: "p-b", origin: "http://app-b.test" },
      ],
      getPane: () => ({ pane_id: "p-a", origin: "http://app-a.test", label: "App A" }),
      pollMs: 0,
      win: { location: { origin: "http://ui" } },
    });
    await flush();
    await q(slot, ".learn-panel").openList();

    q(slot, ".learn-try-again-not-working").click();
    currentHealth = [
      { skill: "b1", state: "working" },
      { skill: "b2", state: "broken_after_working" },
    ];
    q(slot, ".learn-try-again-confirm-yes").click();

    await waitFor(() => /Now working:/.test(q(slot, ".learn-msg")?.textContent ?? ""), "final summary message", 500);
    assert.equal(relearnCalls.length, 1);
    assert.equal(relearnCalls[0].id, "b2");
    assert.equal(relearnCalls[0].body.pane_id, "p-b");
    handle.destroy();
  });
}
