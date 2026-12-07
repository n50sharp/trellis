// REVIEW repro (t_de76af60): the R148(b) trim keeps decided plans and evicts the first non-plan item, even a brand-new PENDING approval.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createChatApprovals } from "./approvals.ts";

test("review: with the store full of approved plans, a new pending run approval is evicted at once", async () => {
  const chat = createChatApprovals({ max: 2, now: () => new Date("2026-12-07T01:00:00Z") });
  for (let i = 1; i <= 2; i++) {
    chat.postPlan({ mission_id: `m-${i}`, revision: 1, title: `Mission ${i}`, steps: [{ step_no: 1, instruction: "Do it", assignee: "minion:n-local" }] });
    await chat.decide(`plan:m-${i}:r1`, "approve", "cheng");
  }
  assert.equal(chat.messages().filter((m) => m.approval.state === "approved").length, 2);
  chat.notice({ request_id: "x-1", state: "pending", pane_id: "p-1", step: 3, kind: "run", label: "click", summary: "run the risky click", wait_ms: 60000, deadline: Date.now() + 60000 });
  const ids = chat.messages().map((m) => `${m.approval.request_id}:${m.approval.state}`);
  console.log("messages after the notice:", JSON.stringify(ids));
  assert.ok(ids.some((x) => x.startsWith("x-1:")), `the new pending approval must stay visible, got ${JSON.stringify(ids)}`);
});
