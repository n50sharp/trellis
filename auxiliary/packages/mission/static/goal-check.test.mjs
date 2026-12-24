// R78 (v0.11.1) goal check beside the mission picker on the Operation page (DOM-free, run through src/ui/goal-check.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountGoalCheck, verdictWord } from "./goal-check.mjs";

const settle = (ms = 15) => new Promise((r) => setTimeout(r, ms));

function waitingView(extra = {}) {
  return {
    judgement_id: "j-1",
    rows: [
      { criterion: 1, text: "The price is shown", verdict: "met" },
      { criterion: 2, text: "The page is saved", verdict: "unmet" },
    ],
    outcome: null,
    state: "judging",
    waiting_for_owner: true,
    ...extra,
  };
}

function makeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const h = routes[`${method} ${url}`];
    if (!h) return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "no judgement yet" } }) };
    const res = await h(body);
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
  };
  return { fetch, calls };
}

function mount(routes, extra = {}) {
  const doc = new FakeDocument();
  const slot = doc.createElement("div");
  slot.id = "goal-check-slot";
  doc.body.append(slot);
  const { fetch, calls } = makeFetch(routes);
  const changes = [];
  const gc = mountGoalCheck(slot, { doc, fetch, apiBase: "/mission/api", onChange: (v) => changes.push(v), ...extra });
  return { doc, slot, gc, calls, changes };
}

test("the goal check lists every goal as Met or Not met, with one Complete button and an Override with a note", async () => {
  const { doc, slot, gc } = mount({ "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }) });
  await gc.setMission("m-1", "judging");
  assert.equal(slot.hidden, false);
  const rows = slot.querySelectorAll(".goal-row");
  assert.equal(rows.length, 2);
  assert.match(rows[0].textContent, /Met/);
  assert.match(rows[0].textContent, /The price is shown/);
  assert.match(rows[1].textContent, /Not met/);
  assert.match(slot.textContent, /Waiting for you: check the goals and press Complete\./);
  const completes = slot.querySelectorAll("button").filter((b) => b.textContent === "Complete");
  assert.equal(completes.length, 1);
  assert.ok(doc.getElementById("goal-complete-btn"));
  assert.ok(doc.getElementById("goal-note"));
  assert.ok(doc.getElementById("goal-override-met-btn"));
  assert.ok(doc.getElementById("goal-override-unmet-btn"));
  assert.equal(verdictWord("unknown"), "Not clear");
});

test("Complete posts confirm, re-reads the judgement at once, and shows Done without a reload", async () => {
  let done = false;
  const { doc, slot, gc, calls, changes } = mount({
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: done ? waitingView({ state: "done", outcome: "done", waiting_for_owner: false, rows: [{ criterion: 1, text: "The price is shown", verdict: "met" }] }) : waitingView({ rows: [{ criterion: 1, text: "The price is shown", verdict: "unknown" }] }) }),
    "POST /mission/api/m-1/confirm": () => {
      done = true;
      return { status: 200, body: { mission_id: "m-1", state: "done", rows: [] } };
    },
  });
  await gc.setMission("m-1", "judging");
  doc.getElementById("goal-complete-btn").click();
  await settle();
  const order = calls.map((c) => `${c.method} ${c.url}`);
  assert.deepEqual(order, ["GET /mission/api/m-1/judgement", "POST /mission/api/m-1/confirm", "GET /mission/api/m-1/judgement"]);
  assert.match(slot.textContent, /Done/);
  assert.equal(doc.getElementById("goal-complete-btn"), null, "no Complete button once it is done");
  assert.equal(changes.length, 1, "the page is told to re-read the mission");
  assert.equal(changes[0].state, "done");
});

test("Override sends the verdict and the note; without a note nothing is sent", async () => {
  const { doc, slot, gc, calls } = mount({
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }),
    "POST /mission/api/m-1/override": () => ({ status: 200, body: { mission_id: "m-1", state: "done", rows: [] } }),
  });
  await gc.setMission("m-1", "judging");
  doc.getElementById("goal-override-met-btn").click();
  await settle();
  assert.equal(calls.some((c) => c.method === "POST"), false);
  assert.match(slot.textContent, /note/i);
  doc.getElementById("goal-note").value = "I checked the page by hand";
  doc.getElementById("goal-note").dispatch("input");
  doc.getElementById("goal-override-met-btn").click();
  await settle();
  const post = calls.find((c) => c.method === "POST");
  assert.equal(post.url, "/mission/api/m-1/override");
  assert.deepEqual(post.body, { verdict: "met", note: "I checked the page by hand" });
  assert.equal(calls.at(-1).method, "GET", "the judgement is read again at once");
  doc.getElementById("goal-note"); // still renders
});

test("a mission without a judgement hides the goal check; a failed post says so in plain words", async () => {
  const none = mount({});
  await none.gc.setMission("m-9", "judging");
  assert.equal(none.slot.hidden, true);
  const notJudging = mount({ "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }) });
  await notJudging.gc.setMission("m-1", "running");
  assert.equal(notJudging.slot.hidden, true);
  assert.equal(notJudging.calls.length, 0);

  const bad = mount({
    "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }),
    "POST /mission/api/m-1/confirm": () => ({ status: 409, body: { error: { code: "E_CONFLICT", message: "mission m-1 is done, not judging" } } }),
  });
  await bad.gc.setMission("m-1", "judging");
  bad.doc.getElementById("goal-complete-btn").click();
  await settle();
  assert.match(bad.slot.textContent, /Could not complete/);
});

test("the pill toggles the goal check open and closed", async () => {
  const { slot, gc } = mount({ "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }) });
  await gc.setMission("m-1", "judging");
  assert.equal(slot.querySelector(".goal-body").hidden, false);
  gc.toggle();
  assert.equal(slot.querySelector(".goal-body").hidden, true);
  gc.toggle();
  assert.equal(slot.querySelector(".goal-body").hidden, false);
});

test("goal-check.mjs uses textContent only, and operate.html places the slot right beside the mission picker", () => {
  const js = readFileSync(new URL("./goal-check.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|localStorage/);
  const html = readFileSync(new URL("./operate.html", import.meta.url), "utf8");
  const pick = html.indexOf('id="mission-picker"');
  const slot = html.indexOf('id="goal-check-slot"');
  assert.ok(pick >= 0 && slot > pick && slot - pick < 600, "goal-check-slot sits right after the picker");
  assert.match(html, /<link rel="stylesheet" href="\.\/goal-check\.css" \/>/);
  const opjs = readFileSync(new URL("./operate.mjs", import.meta.url), "utf8");
  assert.equal((opjs.match(/"Complete"/g) ?? []).length, 0, "operate.mjs has no second Complete button");
  assert.doesNotMatch(html, />\s*Complete\s*</, "operate.html has no second Complete button");
});

test("the top bar keeps only a one-line pill; the goal check body is a drop-down out of the 64px row", async () => {
  const { slot, gc } = mount({ "GET /mission/api/m-1/judgement": () => ({ status: 200, body: waitingView() }) });
  await gc.setMission("m-1", "judging");
  const pill = slot.querySelector(".goal-pill");
  assert.ok(pill, "a pill button");
  assert.equal(pill.textContent.includes("Goal check: waiting for you"), true);
  assert.equal(slot.querySelector(".goal-row").parentNode.parentNode.className.includes("goal-body"), true, "goal rows live in the body, not the pill");
  pill.click();
  assert.equal(slot.querySelector(".goal-body").hidden, true, "the pill closes it");
  slot.querySelector(".goal-pill").click();
  assert.equal(slot.querySelector(".goal-body").hidden, false, "and opens it again");

  const css = readFileSync(new URL("./goal-check.css", import.meta.url), "utf8");
  const rule = (sel) => css.match(new RegExp(`(?:^|\\n)${sel.replace(/[.]/g, "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  const body = rule(".goal-body");
  assert.match(body, /position:\s*absolute/, "the body is absolutely positioned, not in the 64px flow");
  assert.match(body, /top:\s*calc\(100% \+ 6px\)/);
  assert.match(body, /z-index:\s*\d{2,}/);
  assert.match(body, /max-height:\s*70vh/);
  assert.match(body, /overflow:\s*auto/);
  const bar = readFileSync(new URL("./operate.css", import.meta.url), "utf8");
  assert.match(bar, /\.topbar\s*\{[^}]*height:\s*64px/s, "the bar stays a fixed 64px row");
  assert.match(rule(".goal-check"), /height:\s*32px/, "the pill row is as high as the picker");
});
