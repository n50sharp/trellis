// R148(b) (Cheng: "the plan when approved should remain the chat and not disappear"): after Approve, Agent Chat keeps the plan message
// with every step and an "Approved at hh:mm" mark, both right after the click and after the next poll brings the server's text.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

const PLAN = [
  "Plan for Changi departure (2 steps):",
  "1. Put Singapore Changi Airport in view\n   Machine: effibit01, in God's Eye View\n   Skill: \"Search and fly to a place\" with place: Singapore Changi Airport.\n   Done when: the place readout shows Singapore Changi Airport",
  "2. Track the chosen aircraft for 10 minutes\n   Machine: effibit01, in God's Eye View\n   App command: \"Get aircraft track\" (the app answers by itself, no clicks) with icao24: the id an earlier step found, run again at every check.\n   Done when: each answer has newer track points\n   Repeats: checks every 30 s for 10 min",
].join("\n\n");
const DECIDED = "2026-12-07T00:15:00.000Z";
const hhmm = (iso) => {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function texts(root) {
  const out = [];
  const walk = (n) => {
    if (n?.classList?.contains?.("assist-msg-text")) out.push(n.textContent);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}
function buttons(root) {
  const out = [];
  const walk = (n) => {
    if (n?.tagName === "BUTTON") out.push(n);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

test("R148(b): the approved plan stays in Agent Chat with every step and the time it was approved", async () => {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  doc.body.append(host);
  let state = "pending";
  let failNext = false;
  const serverText = () => (state === "pending" ? `${PLAN}\n\nApprove to run, Change to revise, or Cancel to stop.` : `Approved at ${hhmm(DECIDED)}. Running now.\n\n${PLAN}`);
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    if (method === "GET" && url.startsWith("/mission/api/assist?")) {
      // the poll right after the click does not get through: the panel's own text must already hold the whole plan
      if (failNext) {
        failNext = false;
        return { ok: false, status: 503, json: async () => ({}) };
      }
      const approval = { request_id: "plan:m1:r1", state, label: "", summary: PLAN, kind: "plan", wait_s: 900, deadline: 0, mission_id: "m1", revision: 1, ...(state !== "pending" ? { decided_at: DECIDED, decided_by: "cheng" } : {}) };
      return { ok: true, status: 200, json: async () => ({ messages: [{ msg_id: "ap-plan:m1:r1", role: "agent", text: serverText(), at: "2026-12-07T00:14:00.000Z", approval }] }) };
    }
    if (method === "POST" && url === "/mission/api/assist/approval") {
      state = "approved";
      failNext = true;
      return { ok: true, status: 200, json: async () => ({ request_id: "plan:m1:r1", state, decided_by: "cheng", decided_at: DECIDED }) };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const panel = mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));
  buttons(host).find((b) => b.textContent === "Approve").click();
  await new Promise((r) => setTimeout(r, 30));
  for (const when of ["right after the click (its poll failed)", "after the next poll brings the server's text"]) {
    const plan = texts(host).filter((t) => t.includes("Plan for Changi departure"));
    assert.equal(plan.length, 1, when);
    assert.ok(plan[0].startsWith(`Approved at ${hhmm(DECIDED)}. Running now.`), `${when}: ${plan[0].slice(0, 60)}`);
    assert.match(plan[0], /1\. Put Singapore Changi Airport in view\n   Machine: effibit01/, when);
    assert.match(plan[0], /App command: "Get aircraft track" .* with icao24: the id an earlier step found/, when);
    assert.match(plan[0], /Done when: each answer has newer track points/, when);
    assert.ok(!buttons(host).some((b) => b.textContent === "Approve"), "no buttons once approved");
    await panel?.refresh?.();
    await new Promise((r) => setTimeout(r, 20));
  }
});
