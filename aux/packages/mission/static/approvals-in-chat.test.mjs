// R113b (Kheira v1.0.7): approvals live only in Agent Chat. A pending approval shows in the chat with Approve / Deny; the
// Operation page drawer has Alerts, Audit and Findings but no Approvals tab or badge (the drawer test is in operate.test.mjs).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

function buttons(root) {
  const out = [];
  const walk = (n) => {
    if (n?.tagName === "BUTTON") out.push(n);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

test("R113b: a pending approval shows in Agent Chat with Approve and Deny", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  const fetch = async (url) => {
    if (url === "/mission/api/assist?screen=operate") {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          messages: [
            {
              msg_id: "ap-run:1",
              role: "agent",
              text: "May I restart the database?",
              at: "2026-12-05T10:00:00.000Z",
              approval: { request_id: "run:1", state: "pending", label: "Restart db", summary: "Restart db", kind: "run", wait_s: 0, deadline: 0 },
            },
          ],
        }),
      };
    }
    return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
  };
  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  const labels = buttons(host).map((b) => b.textContent);
  assert.ok(labels.includes("Approve"), "chat has Approve");
  assert.ok(labels.includes("Deny"), "chat has Deny");
});

test("R113b: nothing else shows approvals: the old tab, cards and badge are gone", () => {
  const here = (p) => new URL(p, import.meta.url);
  const operate = readFileSync(here("./operate.mjs"), "utf8");
  const html = readFileSync(here("./operate.html"), "utf8");
  const ops = readFileSync(here("./ops.mjs"), "utf8");
  assert.doesNotMatch(operate, /id:\s*"approvals"/, "no approvals tab registered in the drawer");
  assert.doesNotMatch(operate, /tabs-approvals|approvalsBadge|menuApprovalsBadge/);
  assert.doesNotMatch(html, /approvals/i, "no approvals tab, label or badge in operate.html");
  assert.doesNotMatch(ops, /tabs-approvals|change-card|recommend-card|confirm-card|tabs-machines/);
  for (const gone of [
    "tabs-approvals.mjs", "approvals.css", "change-card.mjs", "recommend-card.mjs", "confirm-card.mjs", "trust-cards.css",
    "sidepanel.mjs", "tabs-machines.mjs", "backup-card.mjs", "updates.mjs",
  ]) {
    assert.equal(existsSync(here(`./${gone}`)), false, `${gone} is deleted`);
  }
});
