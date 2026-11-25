// T165 DOM-free & FakeDocument tests for recommend-card.mjs, confirm-card.mjs, and trust-cards.css
// (run through src/trust/cards.static.test.ts).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { findApprovalRenderer } from "./change-card.mjs";
import {
  deriveOrderCardModel,
  renderOrderCard,
} from "./confirm-card.mjs";
import {
  deriveRecommendCardModel,
  renderRecommendCard,
} from "./recommend-card.mjs";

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

test("recommend-card.mjs and confirm-card.mjs never use innerHTML or HTML sinks, and trust-cards.css uses ember tokens", () => {
  for (const file of ["./recommend-card.mjs", "./confirm-card.mjs"]) {
    const src = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
    assert.match(src, /\.textContent\b/);
  }
  const css = readFileSync(new URL("./trust-cards.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.equal(/\b(?:html|body)[^{]*\{[^}]*\bbackground(?:-color|-image)?\s*:/i.test(css), false);
});

test("registerApprovalRenderer registers recommendation and order: renderers", () => {
  const recMsg = { msg_id: "rec:r1", type: "recommendation", refs: { rec_id: "r1" } };
  const orderMsg = { msg_id: "order:m1:1", type: "approval", refs: { request_id: "order:m1:1" } };
  assert.equal(findApprovalRenderer(recMsg), renderRecommendCard);
  assert.equal(findApprovalRenderer(orderMsg), renderOrderCard);
});

test("deriveRecommendCardModel extracts minion, origin, action, why, canvasHref, and decision state", () => {
  const openMsg = {
    msg_id: "rec:r1",
    mission_id: "m1",
    from: "minion:alpha",
    type: "recommendation",
    refs: {
      rec_id: "r1",
      minion: "alpha",
      pane_id: "p-alpha",
      origin: "https://console.example.test",
    },
    text: "Submit the pending form",
    why: "Both consoles show the draft ready",
    actions: [
      { action: "take_over", label: "Take over" },
      { action: "done", label: "Mark done" },
      { action: "dismiss", label: "Dismiss" },
    ],
  };

  const model = deriveRecommendCardModel(openMsg);
  assert.equal(model.recId, "r1");
  assert.equal(model.missionId, "m1");
  assert.equal(model.minion, "alpha");
  assert.equal(model.origin, "https://console.example.test");
  assert.equal(model.actionText, "Submit the pending form");
  assert.equal(model.why, "Both consoles show the draft ready");
  assert.equal(model.canvasUrl, "/canvas/?pane=p-alpha");
  assert.equal(model.state, "pending");
  assert.equal(model.isDecided, false);

  const doneMsg = {
    ...openMsg,
    actions: [{ action: "done", label: "Mark done", done: "Done by alice" }],
  };
  const doneModel = deriveRecommendCardModel(doneMsg);
  assert.equal(doneModel.state, "done");
  assert.equal(doneModel.isDecided, true);
  assert.equal(doneModel.decisionText, "Done by alice");

  const dismissedMsg = {
    ...openMsg,
    actions: [{ action: "dismiss", label: "Dismiss", done: "Dismissed by alice" }],
  };
  const dismissedModel = deriveRecommendCardModel(dismissedMsg);
  assert.equal(dismissedModel.state, "dismissed");
  assert.equal(dismissedModel.isDecided, true);
  assert.equal(dismissedModel.decisionText, "Dismissed");
});

test("recommendation buttons: Take over opens canvasHref; Mark done and Dismiss post the right routes", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const posts = [];
  const navigated = [];

  const msg = {
    msg_id: "rec:r42",
    mission_id: "m-ops",
    from: "minion:beta",
    type: "recommendation",
    refs: {
      rec_id: "r42",
      minion: "beta",
      pane_id: "pane-7",
      origin: "https://portal.example.test",
    },
    text: "Click Confirm on order #9",
    why: "Correlated with console alpha",
  };

  const ctrl = renderRecommendCard(host, {
    doc,
    msg,
    login: "owner",
    navigate: (href) => navigated.push(href),
    fetch: async (url, opts) => {
      posts.push({ url, opts });
      return jsonResponse(200, { ok: true });
    },
  });

  assert.match(ctrl.card.textContent, /beta/);
  assert.match(ctrl.card.textContent, /https:\/\/portal\.example\.test/);
  assert.match(ctrl.card.textContent, /Click Confirm on order #9/);
  assert.match(ctrl.card.textContent, /Correlated with console alpha/);

  ctrl.takeOverBtn.click();
  assert.deepEqual(navigated, ["/canvas/?pane=pane-7"]);

  ctrl.doneBtn.click();
  await flushMicrotasks();
  assert.equal(posts.length, 1);
  assert.equal(posts[0].url, "/mission/api/m-ops/recommendations/r42/done");
  assert.equal(posts[0].opts.method, "POST");
  assert.equal(ctrl.model.state, "done");
  assert.equal(ctrl.statusEl.textContent, "Done by owner");

  // Second card tests Dismiss
  const host2 = doc.createElement("div");
  const posts2 = [];
  const ctrl2 = renderRecommendCard(host2, {
    doc,
    msg: { ...msg, msg_id: "rec:r43", refs: { ...msg.refs, rec_id: "r43" } },
    fetch: async (url, opts) => {
      posts2.push({ url, opts });
      return jsonResponse(200, { ok: true });
    },
  });
  ctrl2.dismissBtn.click();
  await flushMicrotasks();
  assert.equal(posts2.length, 1);
  assert.equal(posts2[0].url, "/mission/api/m-ops/recommendations/r43/dismiss");
  assert.equal(ctrl2.model.state, "dismissed");
  assert.equal(ctrl2.statusEl.textContent, "Dismissed");
});

test("deriveOrderCardModel counts pending actions and consoles, flags expired rows, and omits none chip", () => {
  const nowMs = Date.parse("2026-11-25T10:00:30Z");
  const msg = {
    msg_id: "order:m1:1",
    mission_id: "m1",
    type: "approval",
    refs: { request_id: "order:m1:1" },
    rows: [
      {
        request_id: "req-1",
        node: "n1",
        minion: "n1",
        what: "Click Save",
        irreversible_class: "none",
        expires_at: "2026-11-25T10:02:00Z",
        state: "pending",
      },
      {
        request_id: "req-2",
        node: "n2",
        minion: "n2",
        what: "Submit refund",
        irreversible_class: "payment",
        expires_at: "2026-11-25T10:01:30Z",
        state: "pending",
      },
      {
        request_id: "req-3",
        node: "n3",
        minion: "n3",
        what: "Old action",
        irreversible_class: "delete",
        expires_at: "2026-11-25T10:00:10Z",
        state: "pending",
      },
    ],
  };

  const model = deriveOrderCardModel(msg, nowMs);
  assert.equal(model.pendingCount, 2);
  assert.equal(model.consoleCount, 2);
  assert.equal(model.title, "Confirm 2 actions on 2 consoles");
  assert.equal(model.rows[0].showIrrevChip, false);
  assert.equal(model.rows[1].showIrrevChip, true);
  assert.equal(model.rows[1].irreversibleClass, "payment");
  assert.equal(model.rows[2].isExpired, true);
  assert.equal(model.rows[2].timeLeftText, "Expired");
});

test("Confirm all posts one approve per pending non-expired row with its node and skips expired rows", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const nowMs = Date.parse("2026-11-25T10:00:30Z");
  const posts = [];

  const msg = {
    msg_id: "order:m1:1",
    mission_id: "m1",
    type: "approval",
    refs: { request_id: "order:m1:1" },
    rows: [
      {
        request_id: "req-1",
        node: "node-a",
        minion: "node-a",
        what: "Click Save",
        irreversible_class: "none",
        expires_at: "2026-11-25T10:02:00Z",
        state: "pending",
      },
      {
        request_id: "req-2",
        node: "node-b",
        minion: "node-b",
        what: "Send invoice",
        irreversible_class: "financial",
        expires_at: "2026-11-25T10:02:00Z",
        state: "pending",
      },
      {
        request_id: "req-exp",
        node: "node-c",
        minion: "node-c",
        what: "Expired step",
        irreversible_class: "none",
        expires_at: "2026-11-25T10:00:10Z",
        state: "pending",
      },
    ],
  };

  const ctrl = renderOrderCard(host, {
    doc,
    msg,
    now: () => nowMs,
    fetch: async (url, opts) => {
      posts.push({ url, body: JSON.parse(opts.body) });
      return jsonResponse(200, { ok: true });
    },
  });

  assert.equal(ctrl.titleEl.textContent, "Confirm 2 actions on 2 consoles");
  assert.equal(ctrl.card.querySelectorAll(".order-irrev-chip").length, 1);

  ctrl.confirmAllBtn.click();
  await flushMicrotasks();

  assert.equal(posts.length, 2);
  assert.deepEqual(posts, [
    { url: "/canvas/approvals/req-1", body: { decision: "approve", node: "node-a" } },
    { url: "/canvas/approvals/req-2", body: { decision: "approve", node: "node-b" } },
  ]);
  assert.equal(ctrl.model.rows[0].state, "approved");
  assert.equal(ctrl.model.rows[1].state, "approved");
  assert.equal(ctrl.model.rows[2].isExpired, true);
});

test("row Deny posts one deny request and update() adds rows that join while card is open", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");
  const nowMs = Date.parse("2026-11-25T10:00:30Z");
  const posts = [];

  const msg1 = {
    msg_id: "order:m1:1",
    mission_id: "m1",
    type: "approval",
    refs: { request_id: "order:m1:1" },
    rows: [
      {
        request_id: "req-1",
        node: "node-a",
        minion: "node-a",
        what: "Click Save",
        irreversible_class: "none",
        expires_at: "2026-11-25T10:02:00Z",
        state: "pending",
      },
    ],
  };

  const ctrl = renderOrderCard(host, {
    doc,
    msg: msg1,
    now: () => nowMs,
    fetch: async (url, opts) => {
      posts.push({ url, body: JSON.parse(opts.body) });
      return jsonResponse(200, { ok: true });
    },
  });

  assert.equal(ctrl.titleEl.textContent, "Confirm 1 action on 1 console");

  // Second row joins while the card is open
  ctrl.update({
    ...msg1,
    rows: [
      ...msg1.rows,
      {
        request_id: "req-2",
        node: "node-b",
        minion: "node-b",
        what: "Delete draft",
        irreversible_class: "delete",
        expires_at: "2026-11-25T10:02:00Z",
        state: "pending",
      },
    ],
  });

  assert.equal(ctrl.titleEl.textContent, "Confirm 2 actions on 2 consoles");
  assert.equal(ctrl.card.querySelectorAll(".order-row").length, 2);

  // Deny only the second row
  const denyBtns = ctrl.card.querySelectorAll(".order-row-deny");
  assert.equal(denyBtns.length, 2);
  denyBtns[1].click();
  await flushMicrotasks();

  assert.equal(posts.length, 1);
  assert.deepEqual(posts[0], {
    url: "/canvas/approvals/req-2",
    body: { decision: "deny", node: "node-b" },
  });
  assert.equal(ctrl.model.rows[1].state, "denied");
  assert.equal(ctrl.titleEl.textContent, "Confirm 1 action on 1 console");
});
