// T150 step 3 tests: change card for mission self-changes.
// Specification references:
// - specs/011-mission-changes-code/spec.md scenario 5 & design decision 6
// - specs/011-mission-changes-code/tasks.md "HTTP shapes": GET /mission/api/changes
// - Mockup S05-self-change-review.html and S41 two-tap approval pattern.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import {
  deriveChangeCardModel,
  findApprovalRenderer,
  registerApprovalRenderer,
  renderChangeCard,
} from "./change-card.mjs";

test("render model from a fake approval message and changes answer (DOM-free)", () => {
  const fakeMsg = {
    msg_id: "msg-101",
    mission_id: "m-alpha",
    type: "approval",
    refs: {
      request_id: "change:prop-42",
      task_id: "task-9",
    },
    from: "minion:m1",
  };

  const fakeChanges = {
    changes: [
      {
        proposal_id: "prop-42",
        mission_id: "m-alpha",
        task_id: "task-9",
        minion: "minion:m1",
        tier: "T1",
        what: "app driver for inventory.test",
        summary: {
          files: ["skills/driver-inventory.md"],
          added: 35,
          removed: 4,
        },
        gate: {
          result: "pass",
          checks: [
            { name: "lint", ok: true },
            { name: "test_cases", ok: true },
            { name: "prompt_snapshot", ok: true },
          ],
        },
        rationale: "Step blocked by capability gap",
        skill_text: "---\napp_origins:\n  - inventory.test\n---\nUse inventory tool",
        state: "pending",
        requested_at: "2026-11-25T01:00:00Z",
      },
    ],
  };

  const model = deriveChangeCardModel(fakeMsg, fakeChanges);

  assert.equal(model.proposalId, "prop-42");
  assert.equal(model.what, "app driver for inventory.test");
  assert.equal(model.sentence, "To do this I need to add app driver for inventory.test; approve?");
  assert.equal(model.tier, "T1");
  assert.deepEqual(model.summary.files, ["skills/driver-inventory.md"]);
  assert.equal(model.summary.added, 35);
  assert.equal(model.summary.removed, 4);
  assert.equal(model.summary.diffLines, "+35 / -4");
  assert.match(model.summary.skillPreview, /inventory\.test/);
  assert.equal(model.gate.result, "pass");
  assert.equal(model.gate.passed, true);
  assert.equal(model.gate.gateLine, "pass");
  assert.equal(model.state, "pending");
  assert.equal(model.isDecided, false);
});

test("render model extracts failing check names when gate fails", () => {
  const fakeMsg = {
    msg_id: "msg-102",
    refs: { request_id: "change:prop-bad" },
  };

  const fakeChange = {
    proposal_id: "prop-bad",
    what: "broken driver",
    tier: "T1",
    gate: {
      result: "fail",
      checks: [
        { name: "lint", ok: false, detail: "syntax error" },
        { name: "test_cases", ok: true },
        { name: "prompt_snapshot", ok: false, detail: "hash mismatch" },
      ],
    },
    state: "pending",
  };

  const model = deriveChangeCardModel(fakeMsg, fakeChange);

  assert.equal(model.gate.result, "fail");
  assert.equal(model.gate.passed, false);
  assert.deepEqual(model.gate.failingChecks, ["lint", "prompt_snapshot"]);
  assert.equal(model.gate.gateLine, "lint, prompt_snapshot");
});

test("render model derives decision text and rollout line", () => {
  const fakeMsg = {
    msg_id: "msg-103",
    refs: { request_id: "change:prop-decided" },
  };

  const approvedChange = {
    proposal_id: "prop-decided",
    what: "valid skill",
    state: "approved",
    decided_by: "alice",
    rollout: {
      minions_updated: 3,
      minions_total: 5,
    },
  };

  const model = deriveChangeCardModel(fakeMsg, approvedChange);
  assert.equal(model.isDecided, true);
  assert.equal(model.isApproved, true);
  assert.equal(model.decisionText, "Approved by alice");
  assert.equal(model.rolloutLine, "3 minions updated");

  const rejectedChange = {
    proposal_id: "prop-decided",
    what: "rejected skill",
    state: "rejected",
    note: "unneeded driver",
  };

  const rejectedModel = deriveChangeCardModel(fakeMsg, rejectedChange);
  assert.equal(rejectedModel.isDecided, true);
  assert.equal(rejectedModel.isRejected, true);
  assert.equal(rejectedModel.decisionText, "Rejected: unneeded driver");
});

test("no innerHTML or HTML sinks in change-card.mjs, and change-card.css uses ember tokens", () => {
  const src = readFileSync(new URL("./change-card.mjs", import.meta.url), "utf8");
  assert.doesNotMatch(src, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(src, /\.textContent\b/);

  const css = readFileSync(new URL("./change-card.css", import.meta.url), "utf8");
  assert.match(css, /var\(--/);
  assert.match(css, /\.change-card\b/);
  assert.doesNotMatch(css, /\b(html|body)\s*\{[^}]*background/);
});

test("two taps needed for approve: first arms, second posts to chat approve route", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    if (url.includes("/chat/")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ ok: true, decided_by: "overlord" }),
      };
    }
    if (url.includes("/changes")) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          changes: [
            {
              proposal_id: "p-1",
              state: "approved",
              decided_by: "overlord",
              rollout: { minions_updated: 1, minions_total: 2 },
            },
          ],
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({}) };
  };

  const fakeMsg = {
    msg_id: "msg-app-1",
    mission_id: "m-1",
    refs: { request_id: "change:p-1" },
  };
  const fakeChange = {
    proposal_id: "p-1",
    what: "tool driver",
    tier: "T1",
    summary: { files: ["tool.md"], added: 10, removed: 0 },
    gate: { result: "pass", checks: [{ name: "lint", ok: true }] },
    state: "pending",
  };

  const ctrl = renderChangeCard(host, {
    doc,
    msg: fakeMsg,
    change: fakeChange,
    fetch: fakeFetch,
    apiBase: "/mission/api",
  });

  const approveBtn = ctrl.approveBtn;
  const rejectBtn = ctrl.rejectBtn;
  assert.ok(approveBtn);
  assert.ok(rejectBtn);

  assert.equal(approveBtn.textContent, "Approve");
  assert.equal(calls.length, 0);

  // First tap: arm approve
  approveBtn.click();
  assert.equal(calls.length, 0, "first tap must not make network request");
  assert.equal(approveBtn.textContent, "Confirm approve");
  assert.ok(approveBtn.classList.contains("confirming"));

  // Second tap: execute approve
  approveBtn.click();
  await new Promise((r) => setTimeout(r, 0));

  const postCalls = calls.filter((c) => c.opts?.method === "POST");
  assert.equal(postCalls.length, 1, "second tap executes POST");
  assert.equal(postCalls[0].url, "/mission/api/m-1/chat/msg-app-1/approve");

  // After decision
  const statusEl = ctrl.card.querySelector(".change-decision-status");
  assert.ok(statusEl);
  assert.match(statusEl.textContent, /^Approved by /);
});

test("disarm resets confirmation state when switching between approve and reject", () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const ctrl = renderChangeCard(host, {
    doc,
    msg: { msg_id: "msg-switch", mission_id: "m-1", refs: { request_id: "change:p-2" } },
    change: { proposal_id: "p-2", what: "skill X", state: "pending", gate: { result: "pass" } },
  });

  ctrl.approveBtn.click();
  assert.equal(ctrl.approveBtn.textContent, "Confirm approve");
  assert.equal(ctrl.rejectBtn.textContent, "Reject");

  // Clicking reject switches arming
  ctrl.rejectBtn.click();
  assert.equal(ctrl.approveBtn.textContent, "Approve");
  assert.equal(ctrl.approveBtn.classList.contains("confirming"), false);
  assert.equal(ctrl.rejectBtn.textContent, "Confirm reject");
  assert.equal(ctrl.rejectBtn.classList.contains("confirming"), true);
});

test("two taps needed for reject and optional note is sent", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({ url, opts });
    return {
      ok: true,
      status: 200,
      json: async () => ({ ok: true }),
    };
  };

  const fakeMsg = {
    msg_id: "msg-rej-1",
    mission_id: "m-2",
    refs: { request_id: "change:p-rej" },
  };
  const fakeChange = {
    proposal_id: "p-rej",
    what: "driver candidate",
    tier: "T1",
    state: "pending",
    gate: { result: "pass" },
  };

  const ctrl = renderChangeCard(host, {
    doc,
    msg: fakeMsg,
    change: fakeChange,
    fetch: fakeFetch,
    apiBase: "/mission/api",
  });

  ctrl.noteInput.value = "Missing timeout parameter";

  // First tap: arm reject
  ctrl.rejectBtn.click();
  assert.equal(calls.length, 0);
  assert.equal(ctrl.rejectBtn.textContent, "Confirm reject");

  // Second tap: execute reject
  ctrl.rejectBtn.click();
  await new Promise((r) => setTimeout(r, 0));

  const postCalls = calls.filter((c) => c.opts?.method === "POST");
  assert.equal(postCalls.length, 1);
  assert.equal(postCalls[0].url, "/mission/api/m-2/chat/msg-rej-1/deny");

  const sentBody = JSON.parse(postCalls[0].opts.body);
  assert.equal(sentBody.note, "Missing timeout parameter");

  const statusEl = ctrl.card.querySelector(".change-decision-status");
  assert.equal(statusEl.textContent, "Rejected: Missing timeout parameter");
});

test("failed gate shows its check names in grey/red accent", () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const fakeMsg = {
    msg_id: "msg-gate-fail",
    mission_id: "m-1",
    refs: { request_id: "change:p-gate" },
  };
  const fakeChange = {
    proposal_id: "p-gate",
    what: "untested skill",
    tier: "T1",
    gate: {
      result: "fail",
      checks: [
        { name: "lint_check", ok: false },
        { name: "cases_check", ok: true },
        { name: "snapshot_check", ok: false },
      ],
    },
    state: "pending",
  };

  const ctrl = renderChangeCard(host, {
    doc,
    msg: fakeMsg,
    change: fakeChange,
  });

  const gateEl = ctrl.card.querySelector(".change-gate-status");
  assert.ok(gateEl);
  assert.ok(gateEl.classList.contains("gate-fail"));
  assert.match(gateEl.textContent, /lint_check/);
  assert.match(gateEl.textContent, /snapshot_check/);
  assert.doesNotMatch(gateEl.textContent, /cases_check/);
});

test("shows rollout line '<n> minions updated' when GET /mission/api/changes says so", () => {
  const doc = new FakeDocument();
  const host = doc.createElement("div");

  const fakeMsg = {
    msg_id: "msg-rollout",
    mission_id: "m-1",
    refs: { request_id: "change:p-rollout" },
  };
  const fakeChange = {
    proposal_id: "p-rollout",
    what: "fleet skill",
    tier: "T1",
    state: "approved",
    decided_by: "admin",
    rollout: {
      minions_updated: 7,
      minions_total: 10,
    },
  };

  const ctrl = renderChangeCard(host, {
    doc,
    msg: fakeMsg,
    change: fakeChange,
  });

  const rolloutEl = ctrl.card.querySelector(".change-rollout");
  assert.ok(rolloutEl);
  assert.equal(rolloutEl.textContent, "7 minions updated");
});

test("approval renderer registry registers change: prefix and dispatches", () => {
  const msg = {
    refs: { request_id: "change:custom-proposal" },
  };
  const renderer = findApprovalRenderer(msg);
  assert.equal(renderer, renderChangeCard);

  const nonChangeMsg = {
    refs: { request_id: "task-approval-42" },
  };
  assert.equal(findApprovalRenderer(nonChangeMsg), null);
});
