// R72 "Watch me" control: only in Apprentice mode; start -> canvas told -> stop saves; list, replay, rename, delete.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { learnVisible, mountLearn, stepsText } from "./learn.mjs";

const flush = () => new Promise((r) => setTimeout(r, 0));
const json = (status, body) => ({ ok: status < 400, status, json: async () => body });

function fixture({ mode = "advisor", pane = { pane_id: "p1", label: "World map" } } = {}) {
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
      if (body.name === "clash") return json(409, { error: { code: "E_CONFLICT", message: "already watching you in this app" } });
      return json(200, { session: { id: "lr-1", name: body.name, steps: 0, secrets: 0 } });
    }
    if (url.endsWith("/learn/lr-1") && method === "GET") return json(200, { session: { id: "lr-1", steps: server.nextSteps, secrets: 1 } });
    if (url.endsWith("/learn/lr-1/stop")) {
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
  const handle = mountLearn(doc, slot, { fetch, missionId: () => "m1", getPane: () => (pane ? { ...pane, frame } : null), pollMs: 0, win: { location: { origin: "http://ui" } } });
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

test("Start needs a name; then the canvas is told the session; Stop and save names the skill tied to the app", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  const panel = q(f.slot, ".learn-panel");
  assert.equal(panel.hidden, false);
  assert.equal(q(f.slot, ".learn-app").textContent, "App: World map");

  q(f.slot, ".learn-start-btn").click();
  await flush();
  assert.equal(f.calls.some((c) => c.url.endsWith("/learn/start")), false, "no name, no start");
  assert.match(q(f.slot, ".learn-msg").textContent, /Give the skill a name/);

  q(f.slot, ".learn-name").value = "  show cloud layer ";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  const start = f.calls.find((c) => c.url.endsWith("/learn/start"));
  assert.deepEqual(start.body, { name: "show cloud layer", pane_id: "p1" });
  assert.deepEqual(f.told[0], { m: { type: "trellis-learn", session: "lr-1", on: true }, origin: "http://ui" });
  assert.equal(q(f.slot, ".learn-rec").hidden, false);
  assert.equal(q(f.slot, ".learn-start").hidden, true);
  assert.equal(q(f.slot, ".learn-toggle").textContent, "Watching…");
  assert.match(q(f.slot, ".learn-toggle").className, /learn-live/);
  assert.match(q(f.slot, ".learn-rec-status").textContent, /^Watching: show cloud layer · 0 steps/);

  q(f.slot, ".learn-stop").click();
  await flush();
  await flush();
  assert.deepEqual(f.told.at(-1), { m: { type: "trellis-learn", session: "lr-1", on: false }, origin: "http://ui" });
  assert.match(q(f.slot, ".learn-msg").textContent, /Saved: World map: show cloud layer \(3 steps\)/);
  assert.equal(q(f.slot, ".learn-rec").hidden, true);
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: show cloud layer");
  assert.equal(q(f.slot, ".learn-toggle").textContent, "Watch me");
  // found in the real browser: the new row was drawn while the save was still busy, so Replay stayed disabled
  assert.equal(q(f.slot, ".learn-replay").disabled, false, "Replay is usable right after saving");
});

test("a refused start says why and records nothing; Cancel discards", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  q(f.slot, ".learn-name").value = "clash";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  assert.match(q(f.slot, ".learn-msg").textContent, /Could not start: already watching you/);
  assert.equal(f.told.length, 0);

  q(f.slot, ".learn-name").value = "try";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  q(f.slot, ".learn-cancel").click();
  await flush();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/stop")).map((c) => c.body), [{ save: false }]);
  assert.equal(f.told.at(-1).m.on, false);
  assert.equal(q(f.slot, ".learn-rec").hidden, true);
  assert.match(q(f.slot, ".learn-msg").textContent, /Nothing was saved/);
});

test("leaving Apprentice mode while recording ends the recording without saving", async () => {
  const f = fixture();
  await flush();
  q(f.slot, ".learn-toggle").click();
  q(f.slot, ".learn-name").value = "try";
  q(f.slot, ".learn-start-btn").click();
  await flush();
  f.server.mode = "operator";
  await f.handle.refresh();
  assert.deepEqual(f.calls.filter((c) => c.url.endsWith("/stop")).map((c) => c.body), [{ save: false }]);
  assert.equal(f.slot.hidden, true);
});

test("list rows: Replay runs it in this pane, Rename sends the new name, Delete asks twice", async () => {
  const f = fixture();
  f.server.skills = [{ id: "learned-world-map-show-cloud-layer", title: "World map: show cloud layer", name: "show cloud layer", app: { name: "World map", origin: "http://m" }, steps: 3 }];
  await flush();
  q(f.slot, ".learn-toggle").click();
  await flush();
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: show cloud layer");
  assert.equal(q(f.slot, ".learn-meta").textContent, "3 steps");

  q(f.slot, ".learn-replay").click();
  await flush();
  await flush();
  const replay = f.calls.find((c) => c.url.endsWith("/replay"));
  assert.deepEqual(replay.body, { pane_id: "p1" });
  assert.match(q(f.slot, ".learn-msg").textContent, /Ran 3 steps.*"Layers" was not found, used where it was/);

  q(f.slot, ".learn-rename").click();
  const input = q(f.slot, ".learn-rename-input");
  assert.equal(input.value, "show cloud layer");
  input.value = "clouds on";
  q(f.slot, ".learn-rename-save").click();
  await flush();
  await flush();
  assert.deepEqual(f.calls.find((c) => c.url.endsWith("/rename")).body, { name: "clouds on" });
  assert.equal(q(f.slot, ".learn-title").textContent, "World map: clouds on");

  q(f.slot, ".learn-delete").click();
  assert.equal(q(f.slot, ".learn-delete").textContent, "Really delete?");
  assert.equal(f.calls.some((c) => c.method === "DELETE"), false);
  q(f.slot, ".learn-delete").click();
  await flush();
  await flush();
  assert.equal(f.calls.filter((c) => c.method === "DELETE").length, 1);
  assert.equal(q(f.slot, ".learn-empty").textContent, "Nothing learned yet.");
});

test("no pane in the canvas: Start is disabled and says to open an app", async () => {
  const f = fixture({ pane: null });
  await flush();
  q(f.slot, ".learn-toggle").click();
  assert.equal(q(f.slot, ".learn-start-btn").disabled, true);
  assert.match(q(f.slot, ".learn-app").textContent, /Open an app/);
});

test("R75-9: Learn API toggle sits beside Watch me (Apprentice only), shows red Learning API badge while on, and opens review card on stop", async () => {
  const f = fixture({ mode: "advisor" });
  await flush();

  const watchBtn = q(f.slot, ".learn-toggle");
  const apiBtn = q(f.slot, ".learn-api-toggle");
  const badge = q(f.slot, ".learn-api-badge");
  assert.ok(watchBtn && apiBtn, "both Watch me and Learn API toggles exist");
  assert.equal(apiBtn.textContent, "Learn API");
  assert.equal(apiBtn.getAttribute("aria-pressed"), "false");
  assert.equal(badge.hidden, true);
  assert.equal(badge.textContent, "Learning API");

  // Start Learn API
  apiBtn.click();
  await flush();
  const startCall = f.calls.find((c) => c.url.endsWith("/learn/api/start"));
  assert.deepEqual(startCall.body, { pane_id: "p1", app_name: "World map" });
  assert.equal(badge.hidden, false);
  assert.equal(apiBtn.getAttribute("aria-pressed"), "true");
  assert.match(apiBtn.className, /learn-api-live/);

  // Stop Learn API -> badge hides, review card opens with works/failed + Keep/Drop/Rename + Seen not saved
  apiBtn.click();
  await flush();
  await flush();
  const stopCall = f.calls.find((c) => c.url.endsWith("/learn/api/stop"));
  assert.deepEqual(stopCall.body, { session_id: "la-1", pane_id: "p1" });
  assert.equal(badge.hidden, true);
  assert.equal(apiBtn.getAttribute("aria-pressed"), "false");

  const card = q(f.slot, ".learn-review-card");
  assert.equal(card.hidden, false);
  const items = card.querySelectorAll(".learn-review-item");
  assert.equal(items.length, 2);
  assert.equal(items[0].querySelector(".learn-op-status").textContent, "works");
  assert.equal(items[1].querySelector(".learn-op-status").textContent, "failed");
  assert.equal(items[0].querySelector(".learn-op-keep").getAttribute("aria-pressed"), "false");
  assert.equal(items[1].querySelector(".learn-op-keep").getAttribute("aria-pressed"), "false");
  assert.match(card.querySelector(".learn-review-writes").textContent, /Save layers/);

  // Rename first op, keep first op, drop second op, then save via /assist/learn-review
  items[0].querySelector(".learn-op-rename").click();
  const renInput = q(card, ".learn-op-rename-input");
  renInput.value = "Fetch cloud layers";
  q(card, ".learn-op-rename-save").click();
  await flush();
  await flush();
  assert.equal(q(card, ".learn-review-item").querySelector(".learn-review-name").textContent, "Fetch cloud layers");

  q(card, ".learn-review-item").querySelector(".learn-op-keep").click();
  await flush();
  await flush();
  assert.equal(q(card, ".learn-review-item").querySelector(".learn-op-keep").getAttribute("aria-pressed"), "true");
  card.querySelectorAll(".learn-review-item")[1].querySelector(".learn-op-drop").click();
  await flush();
  await flush();
  assert.equal(card.querySelectorAll(".learn-review-item")[1].querySelector(".learn-op-drop").getAttribute("aria-pressed"), "true");

  q(card, ".learn-review-save").click();
  await flush();
  await flush();
  const saveCall = f.calls.find((c) => c.url.endsWith("/assist/learn-review") && c.body?.action === "save");
  assert.deepEqual(saveCall.body, { review_id: "rev-1", action: "save" });
  assert.equal(f.calls.some((c) => c.url.endsWith("/learn/api/save")), false);
  assert.equal(card.hidden, true);

  // Learned ops list shows saved op from learn-reviews
  const opsItems = f.slot.querySelectorAll(".learn-op-item");
  assert.equal(opsItems.length, 1);
  assert.equal(opsItems[0].querySelector(".learn-op-name").textContent, "Fetch cloud layers");
});

test("R75-9: Learned ops list also reads skill.read_ops (strings and objects) and shows empty state", async () => {
  const f = fixture({ mode: "advisor" });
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

test("R75-9: learn.css styles .learn-api-badge and .learn-review-card with ember tokens", () => {
  const css = readFileSync(new URL("./learn.css", import.meta.url), "utf8");
  assert.match(css, /\.learn-api-badge\b/);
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
  const apiBtn = q(f.slot, ".learn-api-toggle");
  apiBtn.click();
  await flush();
  apiBtn.click();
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
