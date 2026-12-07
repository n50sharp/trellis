// R112c: planned mission shows one plain approval message in Agent Chat with Approve / Change / Cancel.
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { createAssist } from "./assist.ts";
import { handleAssist } from "./api.ts";
import { createChatApprovals } from "./approvals.ts";
import { formatPlanDetail } from "../plan/plan_words.ts";

const T0 = new Date("2026-12-04T12:00:00.000Z");
const clock = (): (() => Date) => {
  let t = T0.getTime();
  return () => new Date((t += 1000));
};

async function withServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<boolean> | boolean,
  fn: (base: string) => Promise<void>,
): Promise<void> {
  const srv = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).then(
      (handled) => {
        if (!handled && !res.headersSent) res.writeHead(404).end();
      },
      (err) => {
        if (!res.headersSent) res.writeHead(500).end(String(err));
      },
    );
  });
  await new Promise<void>((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const addr = srv.address() as { port: number };
  try {
    await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
}

test("R112c: postPlan creates one plain approval message with numbered steps, done-when, machine, app and watch duration", () => {
  const chat = createChatApprovals({ runApprovals: null, decide: async () => {}, now: clock() });
  const msg = chat.postPlan({
    mission_id: "m-changi",
    revision: 1,
    title: "Track aircraft leaving Changi",
    steps: [
      {
        step_no: 1,
        instruction: "Go to Changi Airport",
        assignee: "minion:ryzen",
        app_origin: "https://map.example.test",
        done_when: "The map's place readout shows Changi",
        kind: "once",
      },
      {
        step_no: 2,
        instruction: "Follow the aircraft",
        assignee: "minion:effibit01",
        app_origin: "https://map.example.test",
        done_when: "Its details panel shows a fresh position",
        kind: "watch",
        every_s: 30,
        for_min: 10,
      },
    ],
  });
  assert.equal(msg.approval.kind, "plan");
  assert.equal(msg.approval.state, "pending");
  assert.equal(msg.approval.mission_id, "m-changi");
  assert.equal(msg.approval.revision, 1);
  // R161 (changed on purpose): one short line per step; machine, app address and done-when are in the full form only (plan_words.ts { full: true })
  assert.match(msg.text, /^Step 1: Go to Changi Airport$/m);
  assert.match(msg.text, /^Step 2: Follow the aircraft for 10 min$/m);
  assert.doesNotMatch(msg.text, /ryzen|effibit01|map\.example\.test|done when|every 30 s/i);
  assert.match(formatPlanDetail({ mission_id: "m-changi", title: "T", steps: [{ step_no: 1, instruction: "Go to Changi Airport", assignee: "minion:ryzen", app_origin: "https://map.example.test", done_when: "The map's place readout shows Changi" }] }, { full: true }), /ryzen[\s\S]*map\.example\.test[\s\S]*Done when: The map's place readout shows Changi/);
  assert.equal(chat.messages().length, 1);
});

test("R112c: Approve, Change and Cancel on a plan approval flow through /mission/api/assist/approval", async () => {
  const calls: Array<{ mission_id: string; revision: number; decision: string; by?: string; note?: string }> = [];
  const chat = createChatApprovals({
    runApprovals: null,
    decide: async () => {},
    now: clock(),
    onPlanDecision: async (p) => {
      calls.push(p);
    },
  });
  const assist = createAssist({});

  chat.postPlan({
    mission_id: "m-1",
    revision: 1,
    title: "Test mission",
    steps: [{ step_no: 1, instruction: "Open map", assignee: "minion:ryzen", app_origin: "https://map.test", done_when: "Map is open", kind: "once" }],
  });

  await withServer(
    (req, res) => handleAssist(req, res, { assist, approvals: chat, owner: () => "human:cheng" }),
    async (base) => {
      // GET /mission/api/assist includes the plan approval message
      const got = await (await fetch(`${base}/mission/api/assist?screen=operate&mission_id=m-1`)).json() as { messages: Array<{ approval?: { request_id: string; kind: string } }> };
      assert.equal(got.messages.length, 1);
      assert.equal(got.messages[0]!.approval?.kind, "plan");

      // Change requires owner's words
      const badChange = await fetch(`${base}/mission/api/assist/approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "plan:m-1:r1", decision: "change", note: "   " }),
      });
      assert.equal(badChange.status, 400);

      // Change with owner's words succeeds and marks message changed
      const okChange = await fetch(`${base}/mission/api/assist/approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "plan:m-1:r1", decision: "change", note: "Use effibit01 instead" }),
      });
      assert.equal(okChange.status, 200);
      assert.equal((await okChange.json() as { state: string }).state, "changed");

      // Re-plan posts r2, Approve starts it
      chat.postPlan({
        mission_id: "m-1",
        revision: 2,
        title: "Test mission",
        steps: [{ step_no: 1, instruction: "Open map", assignee: "minion:effibit01", app_origin: "https://map.test", done_when: "Map is open", kind: "once" }],
      });
      const okApprove = await fetch(`${base}/mission/api/assist/approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "plan:m-1:r2", decision: "approve" }),
      });
      assert.equal(okApprove.status, 200);
      assert.equal((await okApprove.json() as { state: string }).state, "approved");

      // Cancel on another plan ends it
      chat.postPlan({
        mission_id: "m-2",
        revision: 1,
        title: "Other",
        steps: [{ step_no: 1, instruction: "Look", assignee: "minion:ryzen", done_when: "Seen", kind: "once" }],
      });
      const okCancel = await fetch(`${base}/mission/api/assist/approval`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request_id: "plan:m-2:r1", decision: "cancel" }),
      });
      assert.equal(okCancel.status, 200);
      assert.equal((await okCancel.json() as { state: string }).state, "cancelled");
    },
  );

  assert.deepEqual(calls, [
    { mission_id: "m-1", revision: 1, decision: "change", by: "cheng", note: "Use effibit01 instead" },
    { mission_id: "m-1", revision: 2, decision: "approve", by: "cheng" },
    { mission_id: "m-2", revision: 1, decision: "cancel", by: "cheng" },
  ]);
});
