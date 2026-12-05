// R80 (v0.11.1): every approval is an Agent Chat message with Approve / Deny inside it (run, Learn API, terminal, pane).
import assert from "node:assert/strict";
import http from "node:http";
import { test } from "node:test";

import { createChatApprovals, handleChatApprovalHttp, approvalText, type ApprovalNoticeIn } from "./approvals.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";

const T0 = new Date("2026-11-30T10:00:00.000Z");
const clock = (): (() => Date) => {
  let t = T0.getTime();
  return () => new Date((t += 1000));
};

function notice(over: Partial<ApprovalNoticeIn> = {}): ApprovalNoticeIn {
  return { request_id: "req-1", state: "pending", pane_id: "p1", step: 1, kind: "click", label: "Click Pay", summary: "Click the Pay button", wait_ms: 120_000, deadline: T0.getTime() + 120_000, ...over };
}

function setup() {
  const ra = createRunApprovals(clock());
  const decided: string[] = [];
  const chat = createChatApprovals({ runApprovals: ra, decide: async (id, d) => void decided.push(`${id}:${d}`), now: clock() });
  return { ra, chat, decided };
}

test("a run approval and a Learn API approval are chat messages with their own kind", () => {
  const { ra, chat } = setup();
  ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "Open the price list on effibit01" });
  ra.request({ mission_id: "m1", task_id: "learn-api:p9:1", minion: "effibit01", what: "Learn how the Orders app talks to its server" });
  const msgs = chat.messages();
  assert.deepEqual(msgs.map((m) => [m.approval.request_id, m.approval.kind, m.approval.state]), [["run:1", "run", "pending"], ["run:2", "learn_api", "pending"]]);
  assert.equal(msgs[0]!.role, "agent");
  assert.equal(msgs[0]!.approval.summary, "Open the price list on effibit01");
  assert.match(msgs[0]!.text, /Open the price list on effibit01/);
  assert.ok(msgs[0]!.approval.expires_at, "R113k: a run approval has an end time too (15 minutes)");
  assert.doesNotMatch(msgs[0]!.text, /Timed out/);
  assert.match(msgs[0]!.text, /15 minutes/);
});

test("the owner decides a run approval from the chat: the waiting task is released and the message says who and when", async () => {
  const { ra, chat } = setup();
  const a = ra.request({ mission_id: "m1", task_id: "t1", minion: "effibit01", what: "save it" });
  const out = await chat.decide("run:1", "approve", "sam");
  assert.equal(out.state, "approved");
  assert.equal(await a.decision, "approve");
  const m = chat.messages()[0]!;
  assert.equal(m.approval.state, "approved");
  assert.equal(m.approval.decided_by, "sam");
  assert.match(m.approval.decided_at ?? "", /^2026-11-30T/);
  await assert.rejects(chat.decide("run:1", "deny"), (e: { code?: string }) => e.code === "E_CONFLICT");
  await assert.rejects(chat.decide("run:99", "deny"), (e: { code?: string }) => e.code === "E_NOT_FOUND");
});

test("a Learn API approval is denied from the chat", async () => {
  const { ra, chat } = setup();
  const a = ra.request({ mission_id: "m1", task_id: "learn-api:p9:1", minion: "effibit01", what: "Learn the Orders API" });
  await chat.decide("run:1", "deny");
  assert.equal(await a.decision, "deny");
  const m = chat.messages()[0]!;
  assert.equal(m.approval.state, "denied");
  assert.equal(m.approval.kind, "learn_api");
  assert.match(m.text, /^Denied/);
});

test("a stopped task closes its run approval in the chat", () => {
  const { ra, chat } = setup();
  ra.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  ra.cancelTask("t1");
  assert.equal(chat.messages()[0]!.approval.state, "cancelled");
  assert.match(chat.messages()[0]!.text, /^Cancelled/);
});

test("terminal and pane approvals keep their kind, get expires_at and record who decided and when", async () => {
  const { chat, decided } = setup();
  chat.notice(notice({ request_id: "term-1", pane_id: "terminal", kind: "terminal", summary: "Run in the terminal: ls" }));
  chat.notice(notice({ request_id: "pane-1" }));
  const msgs = chat.messages();
  assert.equal(msgs[0]!.approval.kind, "terminal");
  assert.equal(msgs[0]!.approval.expires_at, new Date(T0.getTime() + 120_000).toISOString());
  await chat.decide("pane-1", "deny", "sam");
  assert.deepEqual(decided, ["pane-1:deny"]);
  const p = chat.messages().find((m) => m.approval.request_id === "pane-1")!;
  assert.equal(p.approval.decided_by, "sam");
  assert.ok(p.approval.decided_at);
  // the agent's own notice that follows keeps who and when
  chat.notice(notice({ request_id: "pane-1", state: "denied" }));
  const after = chat.messages().find((m) => m.approval.request_id === "pane-1")!;
  assert.equal(after.approval.state, "denied");
  assert.equal(after.approval.decided_by, "sam");
});

test("a request the agent gave up on ends as 'ran out of time' in the same message", async () => {
  const { chat } = setup();
  chat.notice(notice());
  chat.notice(notice({ state: "timeout" }));
  const m = chat.messages()[0]!;
  assert.equal(m.approval.state, "expired");
  assert.match(m.text, /^Ran out of time/);
  assert.equal(chat.messages().length, 1, "no separate line, no Timed out row");
  assert.match(approvalText({ ...m.approval, state: "approved" }), /^Approved:/);
});

test("POST /mission/api/assist/approval decides a run approval", async () => {
  const { ra, chat } = setup();
  const a = ra.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  const server = http.createServer((req, res) => void handleChatApprovalHttp(chat, req, res).then((ok) => ok || res.writeHead(404).end()));
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  try {
    const r = await fetch(`http://127.0.0.1:${port}/mission/api/assist/approval`, { method: "POST", body: JSON.stringify({ request_id: "run:1", decision: "approve" }) });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as { state: string }).state, "approved");
    assert.equal(await a.decision, "approve");
    const again = await fetch(`http://127.0.0.1:${port}/mission/api/assist/approval`, { method: "POST", body: JSON.stringify({ request_id: "run:1", decision: "deny" }) });
    assert.equal(again.status, 409);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
});
