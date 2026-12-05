// R84 (v0.11.2) "Watch/Learn" control: one button in Apprentice mode starts both steps (/learn/start) and data calls
// (/learn/api/start) on the same pane; Stop stops both and opens ONE review card with Steps + Data calls and one Save.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { learnVisible, mountLearn, stepsText } from "./learn.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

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

test("learn.mjs and learn.css use no HTML sinks and ember tokens, no page background", () => {
  const src = readFileSync(new URL("./learn.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground/i.test(css), false);
});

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
