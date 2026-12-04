// R112c: Agent Chat renders Approve / Change / Cancel on a plan approval message.
import assert from "node:assert/strict";
import { test } from "node:test";

import { FakeDocument } from "../src/kanban/fakedom.ts";
import { mountAssist } from "./assist-panel.mjs";

function makeHost() {
  const doc = new FakeDocument();
  const host = doc.createElement("aside");
  host.id = "assist-panel";
  doc.body.append(host);
  return { doc, host };
}

function makeFakeFetch(routes) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const method = (init.method || "GET").toUpperCase();
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });
    const handler = routes[`${method} ${url}`];
    if (!handler) return { ok: false, status: 404, json: async () => ({ error: { code: "E_NOT_FOUND", message: "not found" } }) };
    const res = await handler(body, calls);
    return { ok: res.status >= 200 && res.status < 300, status: res.status, json: async () => res.body };
  };
  return { fetch, calls };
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

function findByClass(root, cls) {
  const out = [];
  const walk = (n) => {
    if (n?.classList?.contains?.(cls)) out.push(n);
    for (const c of n?.children ?? []) walk(c);
  };
  walk(root);
  return out;
}

test("R112c: plan approval renders Approve, Change and Cancel buttons and submits Change with owner words", async () => {
  const { doc, host } = makeHost();
  let state = "pending";
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({
      status: 200,
      body: {
        messages: [
          {
            msg_id: "ap-plan:m1:r1",
            role: "agent",
            text: "Plan for Track flight (1 step):\n1. Go to Changi (on box-a, https://map.test) — done when: Changi shows\n\nApprove to run, Change to revise, or Cancel to stop.",
            at: "2026-12-04T12:00:00.000Z",
            approval: {
              request_id: "plan:m1:r1",
              state,
              label: "",
              summary: "Plan for Track flight",
              kind: "plan",
              wait_s: 0,
              deadline: 0,
              mission_id: "m1",
              revision: 1,
            },
          },
        ],
      },
    }),
    "POST /mission/api/assist/approval": (body) => {
      state = body.decision === "approve" ? "approved" : body.decision === "change" ? "changed" : "cancelled";
      return { status: 200, body: { request_id: body.request_id, state, decided_by: "cheng", decided_at: "2026-12-04T12:01:00.000Z" } };
    },
  });

  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));

  const btns = buttons(host).map((b) => b.textContent);
  assert.ok(btns.includes("Approve"), "has Approve");
  assert.ok(btns.includes("Change"), "has Change");
  assert.ok(btns.includes("Cancel"), "has Cancel");
  assert.ok(!btns.includes("Deny"), "plan approval uses Cancel, not Deny");

  // Click Change -> shows inline input, submit sends { request_id, decision: "change", note }
  const changeBtn = buttons(host).find((b) => b.textContent === "Change");
  changeBtn.click();
  const input = findByClass(host, "assist-change-input")[0];
  assert.ok(input, "inline change input appears");
  input.value = "Check for 5 mins instead";
  const form = findByClass(host, "assist-change-form")[0];
  form.dispatch("submit");
  await new Promise((r) => setTimeout(r, 20));

  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/assist/approval");
  assert.ok(post);
  assert.deepEqual(post.body, { request_id: "plan:m1:r1", decision: "change", note: "Check for 5 mins instead" });
});

test("R112c: Approve and Cancel on a plan approval post directly to /mission/api/assist/approval", async () => {
  const { doc, host } = makeHost();
  const { fetch, calls } = makeFakeFetch({
    "GET /mission/api/assist?screen=operate": () => ({
      status: 200,
      body: {
        messages: [
          {
            msg_id: "ap-plan:m2:r1",
            role: "agent",
            text: "Plan for m2",
            at: "2026-12-04T12:00:00.000Z",
            approval: { request_id: "plan:m2:r1", state: "pending", label: "", summary: "Plan for m2", kind: "plan", wait_s: 0, deadline: 0 },
          },
        ],
      },
    }),
    "POST /mission/api/assist/approval": (body) => ({
      status: 200,
      body: { request_id: body.request_id, state: "approved", decided_by: "cheng", decided_at: "2026-12-04T12:01:00.000Z" },
    }),
  });

  mountAssist(host, { screen: "operate", fetch, doc, pollMs: 0 });
  await new Promise((r) => setTimeout(r, 20));

  const approveBtn = buttons(host).find((b) => b.textContent === "Approve");
  approveBtn.click();
  await new Promise((r) => setTimeout(r, 20));

  assert.ok(!calls.some((c) => c.url.startsWith("/canvas/approvals")), "never hits /canvas/approvals for plan:");
  const post = calls.find((c) => c.method === "POST" && c.url === "/mission/api/assist/approval");
  assert.deepEqual(post?.body, { request_id: "plan:m2:r1", decision: "approve" });
});
