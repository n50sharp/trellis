// T126 step 3 tests: approvals tab, countdown and expiry with fake clock, two-tap decide, no innerHTML.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument, fakeLocation } from "../src/kanban/fakedom.ts";
import { registerApprovalsTab, renderApprovals } from "./tabs-approvals.mjs";
import { registerBuiltinTabs } from "./tabs-builtin.mjs";
import { createTabRegistry, tabsFor } from "./tabs.mjs";

function makeFakeClock(startIso) {
  let nowMs = Date.parse(startIso);
  let nextId = 1;
  const timers = new Map();
  return {
    now: () => nowMs,
    advance(ms) {
      nowMs += ms;
      for (const fn of timers.values()) fn();
    },
    setInterval(fn) {
      const id = nextId++;
      timers.set(id, fn);
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
  };
}

class FakeEventSource {
  addEventListener() {}
  close() {}
}

test("tabs-approvals replaces the approvals tab on page and overlord_panel, with no totals", () => {
  assert.ok(tabsFor("page").some((t) => t.id === "approvals"));
  const r = createTabRegistry();
  registerBuiltinTabs(r.registerTab);
  registerApprovalsTab(r.replaceTab);

  assert.equal(r.tabsFor("page").find((t) => t.id === "approvals")?.render, renderApprovals);
  assert.equal(r.tabsFor("overlord_panel").find((t) => t.id === "approvals")?.render, renderApprovals);

  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const clock = makeFakeClock("2026-11-24T12:00:00.000Z");
  const shell = r.mountTabs(
    host,
    "overlord_panel",
    {
      fetch: async () => ({ ok: true, json: async () => ({ approvals: [] }) }),
      EventSource: FakeEventSource,
      now: clock.now,
      setInterval: clock.setInterval,
      clearInterval: clock.clearInterval,
    },
    { location: fakeLocation("#tab=approvals") },
  );
  assert.equal(shell.current(), "approvals");
  const panel = host.querySelector("#tab-approvals");
  assert.ok(panel.querySelector(".ap-root"));
  assert.equal(panel.querySelector(".count-pill"), null);
  assert.equal(panel.querySelector(".tot"), null);
});

test("approval card shows what, who, mission, risk, countdown, and turns grey 'Expired - not approved' on fake clock expiry", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const clock = makeFakeClock("2026-11-24T12:00:00.000Z");
  const rows = [
    {
      request_id: "req-1",
      msg_id: "ev:e10",
      mission_id: "m-flight",
      task_id: "t-1",
      minion: "ryzen",
      what: "Click Submit on gate form",
      risk: "high",
      reason: "submits arrival report",
      requested_at: "2026-11-24T12:00:00.000Z",
      expires_at: "2026-11-24T12:00:30.000Z",
      state: "pending",
    },
    {
      request_id: "req-0",
      msg_id: "ev:e2",
      mission_id: "m-flight",
      minion: "ryzen",
      what: "Read arrivals board",
      risk: "low",
      reason: "initial scan",
      requested_at: "2026-11-24T11:50:00.000Z",
      expires_at: "2026-11-24T11:52:00.000Z",
      state: "approved",
      decided_by: "human:cheng",
    },
  ];

  const ctrl = renderApprovals(host, {
    surface: "page",
    approvals: rows,
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    EventSource: FakeEventSource,
  });

  const pending = host.querySelector(".ap-pending");
  const recent = host.querySelector(".ap-recent");
  assert.equal(pending.querySelectorAll(".ap-card").length, 1);
  assert.equal(recent.querySelectorAll(".ap-card").length, 1);

  const card = pending.querySelector(".ap-card");
  assert.match(card.querySelector(".ap-what").textContent, /Click Submit on gate form/);
  assert.match(card.querySelector(".ap-risk-label").textContent, /High risk/);
  assert.match(card.querySelector(".ap-who").textContent, /ryzen/);
  assert.match(card.querySelector(".ap-who").textContent, /m-flight/);
  assert.match(card.querySelector(".ap-countdown").textContent, /Expires in 30s/);

  clock.advance(10_000);
  assert.match(card.querySelector(".ap-countdown").textContent, /Expires in 20s/);

  // Advance past expires_at without any server call: card turns grey and moves to Recent.
  clock.advance(20_000);
  assert.ok(card.classList.contains("expired"));
  assert.equal(card.querySelector(".ap-countdown").textContent, "Expired - not approved");
  assert.equal(card.querySelector(".ap-approve").disabled, true);
  assert.equal(card.querySelector(".ap-deny").disabled, true);
  assert.equal(pending.querySelectorAll(".ap-card").length, 0);
  assert.equal(recent.querySelectorAll(".ap-card").length, 2);

  ctrl.close();
});

test("Approve and Deny each require two taps before posting to /mission/api/<mission>/chat/<msg_id>/<approve|deny>", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const clock = makeFakeClock("2026-11-24T12:00:00.000Z");
  const posts = [];
  let serverRows = [
    {
      request_id: "req-a",
      msg_id: "ev:e20",
      mission_id: "m1",
      minion: "ryzen",
      what: "Send message",
      risk: "medium",
      reason: "notify desk",
      requested_at: "2026-11-24T12:00:00.000Z",
      expires_at: "2026-11-24T12:02:00.000Z",
      state: "pending",
    },
    {
      request_id: "req-b",
      msg_id: "ev:e21",
      mission_id: "m2",
      minion: "ryzen",
      what: "Delete clips",
      risk: "high",
      reason: "free disk",
      requested_at: "2026-11-24T11:59:00.000Z",
      expires_at: "2026-11-24T12:02:00.000Z",
      state: "pending",
    },
  ];

  const ctrl = renderApprovals(host, {
    surface: "page",
    now: clock.now,
    setInterval: clock.setInterval,
    clearInterval: clock.clearInterval,
    EventSource: FakeEventSource,
    fetch: async (url, init = {}) => {
      if ((init.method ?? "GET") === "GET") {
        return { ok: true, json: async () => ({ approvals: serverRows }) };
      }
      posts.push({ url, method: init.method, body: init.body });
      serverRows = serverRows.map((r) =>
        url.includes(encodeURIComponent(r.msg_id))
          ? { ...r, state: url.endsWith("/approve") ? "approved" : "denied", decided_by: "human:cheng" }
          : r,
      );
      return { ok: true, json: async () => ({ ok: true }) };
    },
  });

  await ctrl.refresh();
  const cards = host.querySelector(".ap-pending").querySelectorAll(".ap-card");
  assert.equal(cards.length, 2);

  // First card: Approve needs 2 taps.
  const appBtn = cards[0].querySelector(".ap-approve");
  assert.equal(appBtn.textContent, "Approve");
  appBtn.click();
  assert.equal(posts.length, 0);
  assert.equal(appBtn.textContent, "Confirm approve");

  // Second tap posts to the chat action route.
  appBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(posts.length, 1);
  assert.equal(posts[0].method, "POST");
  assert.equal(posts[0].url, "/mission/api/m1/chat/ev%3Ae20/approve");

  // Second card: Deny needs 2 taps.
  const remaining = host.querySelector(".ap-pending").querySelectorAll(".ap-card");
  assert.equal(remaining.length, 1);
  const denyBtn = remaining[0].querySelector(".ap-deny");
  assert.equal(denyBtn.textContent, "Deny");
  denyBtn.click();
  assert.equal(posts.length, 1);
  assert.equal(denyBtn.textContent, "Confirm deny");

  denyBtn.click();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(posts.length, 2);
  assert.equal(posts[1].url, "/mission/api/m2/chat/ev%3Ae21/deny");
  assert.equal(host.querySelector(".ap-pending").querySelectorAll(".ap-card").length, 0);
  assert.equal(host.querySelector(".ap-recent").querySelectorAll(".ap-card").length, 2);

  for (const el of host.all()) assert.equal(el.innerHTMLWrites, 0);
  ctrl.close();
});

test("tabs-approvals.mjs never uses innerHTML and approvals.css uses ember tokens only", () => {
  const src = readFileSync(new URL("./tabs-approvals.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./approvals.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});
