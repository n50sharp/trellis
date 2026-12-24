// Approvals in Agent Chat: the messages, Approve / Deny, timeout text and the HTTP route.
import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { approvalText, createChatApprovals, handleChatApprovalHttp, type ApprovalNoticeIn } from "./approvals.ts";
import { createRunApprovals } from "../trust/run_approvals.ts";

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
  assert.match(m!.text, /2 minutes/);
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

test("R113k: when the agent's wait runs out the card ends as 'ran out of time' (R73's reopening as 'late' is gone)", () => {
  for (const state of ["timeout", "expired"] as const) {
    const a = createChatApprovals({ decide: async () => ({}) });
    a.notice(notice());
    a.notice(notice({ state }));
    const [m] = a.messages();
    assert.equal(a.messages().length, 1, "one message, no separate Timed out row");
    assert.equal(m!.approval.state, "expired", state);
    assert.equal(m!.approval.late, undefined);
    assert.doesNotMatch(m!.text, /Timed out/i);
    assert.match(m!.text, /^Ran out of time:/);
    assert.match(m!.text, /did not do it/);
  }
});

test("R113k: Approve on a request that ran out of time is refused in plain words; the waiting action is not released and onLate is not called", async () => {
  const seen: unknown[] = [];
  const told: unknown[] = [];
  const a = createChatApprovals({
    decide: async (id, d) => void seen.push([id, d]),
    onLate: (ap, d) => void told.push([ap.request_id, d]),
  });
  a.notice(notice());
  a.notice(notice({ state: "timeout" }));
  await assert.rejects(a.decide("req-1", "approve"), (e: { code?: string; message?: string }) => e.code === "E_CONFLICT" && /ran out of time/.test(e.message ?? ""));
  assert.deepEqual(seen, []);
  assert.deepEqual(told, []);
  // a notice that arrives after the end does not reopen it
  a.notice(notice({ state: "pending" }));
  assert.equal(a.messages()[0]!.approval.state, "expired");
});

test("R73: a stopped run closes open requests (one or all); a decided one is left alone", async () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  a.notice(notice({ request_id: "r1" }));
  a.notice(notice({ request_id: "r2" }));
  a.notice(notice({ request_id: "r3" }));
  await a.decide("r3", "approve");
  assert.equal(a.cancel("r1"), true);
  assert.equal(a.cancel("r1"), false);
  assert.equal(a.cancelAll(), 1); // r2 is the one still open; r1 was cancelled, r3 was decided
  const by = Object.fromEntries(a.messages().map((m) => [m.approval.request_id, m.approval.state]));
  assert.deepEqual(by, { r1: "cancelled", r2: "cancelled", r3: "approved" });
  assert.match(a.messages()[0]!.text, /^Cancelled: the run was stopped/);
  await assert.rejects(a.decide("r1", "approve"), { code: "E_CONFLICT" });
  a.notice(notice({ request_id: "r1", state: "timeout" })); // a late notice does not reopen a cancelled request
  assert.equal(a.messages()[0]!.approval.state, "cancelled");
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

test("R73: the HTTP route cancels one or every open request", async () => {
  const a = createChatApprovals({ decide: async () => ({}) });
  a.notice(notice({ request_id: "r1" }));
  a.notice(notice({ request_id: "r2" }));
  const srv = http.createServer((req, res) => void handleChatApprovalHttp(a, req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }));
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/mission/api/assist/approval`;
  const post = (b: unknown) => fetch(base, { method: "POST", body: JSON.stringify(b) }).then(async (r) => ({ status: r.status, body: await r.json() }));
  try {
    assert.deepEqual((await post({ decision: "cancel", request_id: "r1" })).body, { cancelled: 1 });
    assert.deepEqual((await post({ decision: "cancel", all: true })).body, { cancelled: 1 });
    assert.equal((await post({ decision: "cancel" })).status, 400);
  } finally {
    srv.close();
  }
});

test("R111b: open() lists the pending requests with the pane each waits on, and leaves decided and cancelled ones out", async () => {
  const a = createChatApprovals({ decide: async () => ({}), runApprovals: null });
  a.notice(notice({ request_id: "r-a", pane_id: "p-a" }));
  a.notice(notice({ request_id: "r-b", pane_id: "p-b" }));
  a.notice(notice({ request_id: "r-c", pane_id: "p-c" }));
  await a.decide("r-b", "approve");
  assert.equal(a.cancel("r-c"), true);
  assert.deepEqual(a.open!(), [{ request_id: "r-a", pane_id: "p-a" }]);
  a.notice(notice({ request_id: "r-a", pane_id: "" })); // a later notice without a pane keeps the one it had
  assert.deepEqual(a.open!(), [{ request_id: "r-a", pane_id: "p-a" }]);
});

test("approval text: a summary that ends with a full stop gets one, not two", () => {
  const t = approvalText({ request_id: "run:1", kind: "learn_api", state: "pending", summary: "Explore Example Domain for up to 2 minutes. Stop any time." } as never);
  assert.match(t, /Stop any time\. You have 15 minutes to answer\./);
  assert.doesNotMatch(t, /\.\./);
});

// ---- R80: every approval is an Agent Chat message (merged from approvals_r80.test.ts) ----

const T0 = new Date("2026-11-30T10:00:00.000Z");
const clock = (): (() => Date) => {
  let t = T0.getTime();
  return () => new Date((t += 1000));
};

function setupR80() {
  const ra = createRunApprovals(clock());
  const decided: string[] = [];
  const chat = createChatApprovals({ runApprovals: ra, decide: async (id, d) => void decided.push(`${id}:${d}`), now: clock() });
  return { ra, chat, decided };
}

test("a run approval and a Learn API approval are chat messages with their own kind", () => {
  const { ra, chat } = setupR80();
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
  const { ra, chat } = setupR80();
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
  const { ra, chat } = setupR80();
  const a = ra.request({ mission_id: "m1", task_id: "learn-api:p9:1", minion: "effibit01", what: "Learn the Orders API" });
  await chat.decide("run:1", "deny");
  assert.equal(await a.decision, "deny");
  const m = chat.messages()[0]!;
  assert.equal(m.approval.state, "denied");
  assert.equal(m.approval.kind, "learn_api");
  assert.match(m.text, /^Denied/);
});

test("a stopped task closes its run approval in the chat", () => {
  const { ra, chat } = setupR80();
  ra.request({ mission_id: "m1", task_id: "t1", minion: "m", what: "x" });
  ra.cancelTask("t1");
  assert.equal(chat.messages()[0]!.approval.state, "cancelled");
  assert.match(chat.messages()[0]!.text, /^Cancelled/);
});

test("terminal and pane approvals keep their kind, get expires_at and record who decided and when", async () => {
  const { chat, decided } = setupR80();
  const dl = T0.getTime() + 120_000;
  chat.notice(notice({ request_id: "term-1", pane_id: "terminal", kind: "terminal", label: "Click Pay", summary: "Run in the terminal: ls", deadline: dl }));
  chat.notice(notice({ request_id: "pane-1", pane_id: "p1", label: "Click Pay", summary: "Click the Pay button", deadline: dl }));
  const msgs = chat.messages();
  assert.equal(msgs[0]!.approval.kind, "terminal");
  assert.equal(msgs[0]!.approval.expires_at, new Date(dl).toISOString());
  await chat.decide("pane-1", "deny", "sam");
  assert.deepEqual(decided, ["pane-1:deny"]);
  const p = chat.messages().find((m) => m.approval.request_id === "pane-1")!;
  assert.equal(p.approval.decided_by, "sam");
  assert.ok(p.approval.decided_at);
  // the agent's own notice that follows keeps who and when
  chat.notice(notice({ request_id: "pane-1", pane_id: "p1", label: "Click Pay", summary: "Click the Pay button", deadline: dl, state: "denied" }));
  const after = chat.messages().find((m) => m.approval.request_id === "pane-1")!;
  assert.equal(after.approval.state, "denied");
  assert.equal(after.approval.decided_by, "sam");
});

test("a request the agent gave up on ends as 'ran out of time' in the same message", async () => {
  const { chat } = setupR80();
  const dl = T0.getTime() + 120_000;
  chat.notice(notice({ pane_id: "p1", label: "Click Pay", summary: "Click the Pay button", deadline: dl }));
  chat.notice(notice({ pane_id: "p1", label: "Click Pay", summary: "Click the Pay button", deadline: dl, state: "timeout" }));
  const m = chat.messages()[0]!;
  assert.equal(m.approval.state, "expired");
  assert.match(m.text, /^Ran out of time/);
  assert.equal(chat.messages().length, 1, "no separate line, no Timed out row");
  assert.match(approvalText({ ...m.approval, state: "approved" }), /^Approved:/);
});

test("POST /mission/api/assist/approval decides a run approval", async () => {
  const { ra, chat } = setupR80();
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
