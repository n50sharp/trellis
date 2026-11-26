// Approvals in Agent Chat (card t_62ed9b76): the messages, Approve / Deny, timeout text and the HTTP route.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { createChatApprovals, handleChatApprovalHttp, type ApprovalNoticeIn } from "./approvals.ts";

const notice = (over: Partial<ApprovalNoticeIn> = {}): ApprovalNoticeIn => ({
  request_id: "req-1",
  state: "pending",
  pane_id: "p-1",
  step: 1,
  kind: "click",
  label: 'link "Agents"',
  summary: 'Clicked link "Agents"',
  wait_ms: 120_000,
  deadline: Date.now() + 120_000,
  ...over,
});

test("a pending approval is a chat message from the agent with its request id", () => {
  const a = createChatApprovals({ decide: async () => ({}), now: () => new Date("2026-11-27T10:00:00Z") });
  a.notice(notice());
  const [m] = a.messages();
  assert.equal(m!.role, "agent");
  assert.equal(m!.at, "2026-11-27T10:00:00.000Z");
  assert.equal(m!.approval.state, "pending");
  assert.equal(m!.approval.request_id, "req-1");
  assert.match(m!.text, /approval/i);
  assert.match(m!.text, /Clicked link "Agents"/);
  assert.match(m!.text, /120 s/);
});

test("Approve asks the core and shows approved; a second decision is a conflict", async () => {
  const calls: unknown[] = [];
  const a = createChatApprovals({ decide: async (id, d) => void calls.push([id, d]) });
  a.notice(notice());
  assert.deepEqual(await a.decide("req-1", "approve"), { request_id: "req-1", state: "approved" });
  assert.deepEqual(calls, [["req-1", "approve"]]);
  assert.equal(a.messages()[0]!.approval.state, "approved");
  await assert.rejects(a.decide("req-1", "deny"), { code: "E_CONFLICT" });
  assert.equal(calls.length, 1);
});

test("Deny says the action did not run", async () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  a.notice(notice());
  await a.decide("req-1", "deny");
  assert.match(a.messages()[0]!.text, /Denied.*did not run/);
});

test("unknown id and bad decision are refused", async () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  await assert.rejects(a.decide("nope", "approve"), { code: "E_NOT_FOUND" });
  a.notice(notice());
  await assert.rejects(a.decide("req-1", "maybe" as never), { code: "E_BAD_REQUEST" });
});

test("a core refusal leaves the approval pending", async () => {
  const a = createChatApprovals({ decide: async () => { throw new Error("core said no"); } });
  a.notice(notice());
  await assert.rejects(a.decide("req-1", "approve"), /core said no/);
  assert.equal(a.messages()[0]!.approval.state, "pending");
});

test("timeout: the chat says plainly that it timed out and nothing ran", () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  a.notice(notice());
  a.notice(notice({ state: "timeout" }));
  const [m] = a.messages();
  assert.equal(a.messages().length, 1);
  assert.equal(m!.approval.state, "timeout");
  assert.match(m!.text, /Timed out: no decision within 120 s/);
  assert.match(m!.text, /did not run/);
});

test("the agent's own notice (approved elsewhere, e.g. Plan & approvals) updates the message", () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  a.notice(notice());
  a.notice(notice({ state: "approved" }));
  assert.equal(a.messages()[0]!.approval.state, "approved");
});

test("POST /mission/api/assist/approval decides; other routes are not handled", async () => {
  const seen: unknown[] = [];
  const a = createChatApprovals({ decide: async (id, d) => void seen.push([id, d]) });
  a.notice(notice());
  const srv = http.createServer((req, res) => void handleChatApprovalHttp(a, req, res).then((h) => { if (!h) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  try {
    const post = (b: unknown) => fetch(`${base}/mission/api/assist/approval`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });
    assert.equal((await post({ decision: "approve" })).status, 400);
    assert.equal((await post({ request_id: "zzz", decision: "approve" })).status, 404);
    const ok = await post({ request_id: "req-1", decision: "approve" });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { request_id: "req-1", state: "approved" });
    assert.equal((await post({ request_id: "req-1", decision: "approve" })).status, 409);
    assert.deepEqual(seen, [["req-1", "approve"]]);
    assert.equal((await fetch(`${base}/other`)).status, 404);
  } finally {
    srv.close();
  }
});
