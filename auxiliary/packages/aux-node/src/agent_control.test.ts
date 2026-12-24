// Agent control from Agent Chat (card t_62ed9b76), node side: the owner turn is open while the owner's message runs,
// the chat reply says what the agent did, the history carries the approvals, and Approve / Deny over the minion page's HTTP route release the waiting pane action.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { PaneController } from "../../pane/src/index.ts";
import { fakeCore } from "../../pane/src/controller/fake.ts";
import { createAgentControl, reportLines } from "./agent_control.ts";
import { startMinionPages } from "./minion_pages.ts";
import { createMinionChat } from "./wire_ui_minion.ts";

const notice = (state: "pending" | "approved" | "timeout" = "pending") => ({
  request_id: "req-9",
  state,
  pane_id: "p-1",
  step: 2,
  kind: "click",
  label: 'link "Agents"',
  summary: 'Clicked link "Agents"',
  wait_ms: 120_000,
  deadline: Date.now() + 120_000,
});

test("an owner chat turn is open while the agent works and ends with the answer, even when the turn fails", async () => {
  const control = createAgentControl();
  const seen: boolean[] = [];
  const chat = createMinionChat({
    ...{ ownerTurns: control.ownerTurns, approvals: control.approvals },
    agent: async () => "worker",
    turns: async () => ({ turn: async () => (seen.push(control.ownerTurns.active("worker")), { stop_reason: "end", text: "ok" }) }),
  });
  await chat.ask("click Agents");
  assert.deepEqual(seen, [true]);
  assert.equal(control.ownerTurns.active("worker"), false);
  const failing = createMinionChat({
    ownerTurns: control.ownerTurns,
    agent: async () => "worker",
    turns: async () => ({ turn: async () => { throw new Error("boom"); } }),
  });
  // K31: a model error is not thrown at the owner: the chat says so in one plain closing line, and the turn is closed
  assert.equal(await failing.ask("again"), "The model stopped answering (boom), so the answer was not finished. What was already done on the page stays done; send it again if it did not work.");
  assert.equal(control.ownerTurns.active("worker"), false);
});

test("the chat reply reports what the agent did: the steps and the page it now shows", async () => {
  const control = createAgentControl();
  const chat = createMinionChat({
    ownerTurns: control.ownerTurns,
    agent: async () => "worker",
    turns: async () => ({
      turn: async () => {
        control.ownerTurns.report("worker", { pane_id: "p-1", step: 1, kind: "click", ok: true, summary: 'Clicked link "Agents"', url: "http://127.0.0.1:4480/mission/agents.html", title: "Agents" });
        control.ownerTurns.report("worker", { pane_id: "p-1", step: 2, kind: "type", ok: false, summary: "Typed 5 characters", error: { code: "stale_ref", message: "gone" } });
        return { stop_reason: "end", text: "Opened Agents." };
      },
    }),
  });
  const say = await chat.ask("click Agents in Mission Control");
  assert.match(say, /^Opened Agents\./);
  assert.match(say, /What I did:/);
  assert.match(say, /1\. Clicked link "Agents"/);
  assert.match(say, /2\. Typed 5 characters - did not work \(stale_ref: gone\)/);
  assert.match(say, /The page now shows: "Agents" at http:\/\/127\.0\.0\.1:4480\/mission\/agents\.html/);
  assert.equal(chat.history().at(-1)!.text, say);
});

test("a turn with no pane actions has no report", async () => {
  const control = createAgentControl();
  const chat = createMinionChat({ ownerTurns: control.ownerTurns, agent: async () => "w", turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "Just words." }) }) });
  assert.equal(await chat.ask("hi"), "Just words.");
  assert.deepEqual(reportLines([]), []);
});

test("chat history carries the approvals the agent waits on, in time order", async () => {
  const control = createAgentControl();
  const chat = createMinionChat({ ownerTurns: control.ownerTurns, approvals: control.approvals, agent: async () => "w", turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "x" }) }) });
  await chat.ask("go");
  control.onApprovalNotice("w", notice());
  const h = chat.history() as Array<{ role: string; approval?: { state: string } }>;
  assert.deepEqual(h.map((m) => m.role), ["owner", "agent", "agent"]);
  assert.equal(h[2]!.approval?.state, "pending");
});

// The real chain on a minion page: a pane controller whose click waits on an approval, the node's agent control, the
// minion page's own HTTP route. The fake core has no approvals.decide and never decides: only the page can release it.
async function minionPage() {
  const core = fakeCore({ decision: "never" });
  const control = createAgentControl();
  const ctl = new PaneController({ api: core.api, ownerTurns: control.ownerTurns, localDecisions: control.localDecisions, onApprovalNotice: control.onApprovalNotice, approvalWaitMs: 10_000 });
  ctl.setModeGate(() => ({ decision: "confirm", rule: "operator_rule", mode: "operator" }));
  const res = await ctl.open({ agentId: "w", sessionId: "s-1", url: "https://shop.example/orders", stamp: { mission_id: "m-1", task_id: "t-1" } });
  const id = res.pane.pane_id;
  const ref = (await ctl.get(id)!.actor.driver.snapshot()).refs.find((x) => x.name === "View order")!.ref;
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), "agentctl-"));
  const h = await startMinionPages({ stateDir, port: 0, join: async () => ({ state: "joined" }), login: () => "sam", approvals: control.approvals, chat: createMinionChat({ approvals: control.approvals, agent: async () => "w", turns: async () => ({ turn: async () => ({ stop_reason: "end", text: "x" }) }) }) });
  const base = `http://127.0.0.1:${h.port}`;
  const history = async () => ((await (await fetch(`${base}/mission/api/assist?screen=operate`)).json()) as { messages: Array<{ text: string; approval?: { state: string; request_id: string } }> }).messages;
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${base}/mission/api/assist/approval`, { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
  const pendingId = async () => {
    for (let i = 0; i < 100; i++) {
      const a = (await history()).find((m) => m.approval?.state === "pending");
      if (a) return a.approval!.request_id;
      await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no pending approval in the chat");
  };
  const close = async () => {
    await h.close();
    fs.rmSync(stateDir, { recursive: true, force: true });
  };
  return { core, ctl, id, ref, history, post, pendingId, close };
}

test("minion page: Approve in the chat releases the waiting pane action within 1 s (no core approvals.decide)", async () => {
  const m = await minionPage();
  try {
    const run = m.ctl.act(m.id, "w", { kind: "click", ref: m.ref });
    const rid = await m.pendingId();
    assert.ok(!m.core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "waits before the click");
    const bad = await m.post({ request_id: rid, decision: "deny" }, { Origin: "http://evil.example" });
    assert.equal(bad.status, 403, "a foreign Origin may not decide");
    const t0 = Date.now();
    const r = await m.post({ request_id: rid, decision: "approve" });
    assert.equal(r.status, 200);
    const out = await run;
    assert.equal(out.ok, true, JSON.stringify(out));
    assert.ok(Date.now() - t0 < 1_000, "released within 1 s");
    assert.ok(m.core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"));
    assert.ok(!m.core.calls.some((c) => c.method === "approvals.decide"));
    const shown = (await m.history()).find((x) => x.approval);
    assert.equal(shown?.approval?.state, "approved");
    assert.match(shown!.text, /Approved:/);
    assert.equal((await m.post({ request_id: rid, decision: "approve" })).status, 409, "a second decision is refused");
  } finally {
    await m.close();
  }
});

test("minion page: Deny in the chat refuses the waiting pane action within 1 s and the chat says so", async () => {
  const m = await minionPage();
  try {
    const run = m.ctl.act(m.id, "w", { kind: "click", ref: m.ref });
    const rid = await m.pendingId();
    const t0 = Date.now();
    assert.equal((await m.post({ request_id: rid, decision: "deny" })).status, 200);
    const out = await run;
    assert.equal(out.error?.code, "approval_denied");
    assert.ok(Date.now() - t0 < 1_000);
    assert.ok(!m.core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "the click never ran");
    const shown = (await m.history()).find((x) => x.approval);
    assert.equal(shown?.approval?.state, "denied");
    assert.match(shown!.text, /Denied:.*did not run it/);
  } finally {
    await m.close();
  }
});

test("a decision for an approval nothing waits on fails loudly and the approval stays pending", async () => {
  const control = createAgentControl();
  control.onApprovalNotice("w", notice());
  await assert.rejects(control.approvals.decide("req-9", "approve"), /no action on this node waits/);
  assert.equal(control.approvals.messages()[0]!.approval.state, "pending");
});

test("minion page New chat: reset starts a fresh agent session and clears the shown history", async () => {
  const sessions: string[] = [];
  const chat = createMinionChat({
    agent: async () => "worker",
    turns: async () => ({ turn: async (_a: string, _t: string, o?: { session_id?: string }) => (sessions.push(o?.session_id ?? ""), { stop_reason: "end", text: "ok" }) }),
  });
  await chat.ask("one");
  await chat.ask("two");
  assert.equal(sessions[0], sessions[1], "same session across messages");
  assert.equal(chat.history().length, 4);
  const fresh = chat.reset!();
  assert.equal(chat.history().length, 0);
  await chat.ask("three");
  assert.equal(sessions[2], fresh);
  assert.notEqual(sessions[2], sessions[0]);
});

// D14: the terminal OK. The agent process announces over the bus; the owner's Approve on the node ends the wait.
import { execApprovalBusHandlers } from "./agent_control.ts";

test("exec_approval bus: notice shows in the chat, Approve on this node ends the watch, Deny too", async () => {
  const control = createAgentControl();
  const h = execApprovalBusHandlers(control.approvals);
  await h["exec_approval.notice"]!("missioner", { request_id: "t-1", state: "pending", pane_id: "terminal", step: 1, kind: "terminal", label: "touch x", summary: "Run in the terminal: touch x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  assert.equal(control.approvals.messages().length, 1);
  const waiting = h["exec_approval.watch"]!("missioner", { request_id: "t-1", wait_ms: 5_000 });
  await control.approvals.decide("t-1", "approve");
  assert.deepEqual(await waiting, { decision: "approve" });
  await h["exec_approval.notice"]!("missioner", { request_id: "t-2", state: "pending", pane_id: "terminal", step: 2, kind: "terminal", label: "rm x", summary: "Run in the terminal: rm x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  const w2 = h["exec_approval.watch"]!("missioner", { request_id: "t-2", wait_ms: 5_000 });
  await control.approvals.decide("t-2", "deny");
  assert.deepEqual(await w2, { decision: "deny" });
  // unwatch and timeout answer null, the core escalation still decides
  const w3 = h["exec_approval.watch"]!("missioner", { request_id: "t-3", wait_ms: 5_000 });
  await h["exec_approval.unwatch"]!("missioner", { request_id: "t-3" });
  assert.deepEqual(await w3, { decision: null });
});

// D41: the owner's Stop closes every approval request still open, and the action that waits on one stops waiting with it.
test("D41 minion page: Stop (cancel all) closes the open request in the chat and ends the waiting pane action at once; nothing runs", async () => {
  const m = await minionPage();
  try {
    const run = m.ctl.act(m.id, "w", { kind: "click", ref: m.ref });
    await m.pendingId();
    const t0 = Date.now();
    const r = await m.post({ decision: "cancel", all: true });
    assert.deepEqual(await r.json(), { cancelled: 1 });
    const out = await run;
    assert.equal(out.ok, false);
    assert.equal(out.error?.code, "approval_stopped", JSON.stringify(out));
    assert.ok(Date.now() - t0 < 1_000, "the action did not wait for the 10 s approval wait");
    assert.ok(!m.core.sink.log.includes("cdp:Input.dispatchMouseEvent:mousePressed"), "the click never ran");
    const shown = (await m.history()).find((x) => x.approval);
    assert.equal(shown?.approval?.state, "cancelled", "the closing notice from the stopped action does not reopen the request");
    assert.match(shown!.text, /Cancelled/);
    assert.deepEqual(await (await m.post({ decision: "cancel", all: true })).json(), { cancelled: 0 });
  } finally {
    await m.close();
  }
});

test("D41 minion page: cancelling one request by id ends that action; a late request left open (agent gone) is closed too", async () => {
  const m = await minionPage();
  try {
    const run = m.ctl.act(m.id, "w", { kind: "click", ref: m.ref });
    const rid = await m.pendingId();
    assert.deepEqual(await (await m.post({ decision: "cancel", request_id: rid })).json(), { cancelled: 1 });
    assert.equal((await run).error?.code, "approval_stopped");
  } finally {
    await m.close();
  }
});

test("D41: stopAll() closes the chat requests, wakes a terminal OK watcher with a Deny and answers how many it closed", async () => {
  const control = createAgentControl();
  control.onApprovalNotice("w", notice());
  const h = execApprovalBusHandlers(control.approvals);
  await h["exec_approval.notice"]!("missioner", { request_id: "t-9", state: "pending", pane_id: "terminal", step: 1, kind: "terminal", label: "rm x", summary: "Run in the terminal: rm x", wait_ms: 120_000, deadline: Date.now() + 120_000 });
  const waiting = h["exec_approval.watch"]!("missioner", { request_id: "t-9", wait_ms: 5_000 });
  assert.equal(control.stopAll(), 2);
  assert.deepEqual(await waiting, { decision: "deny" });
  assert.deepEqual(control.approvals.messages().map((m) => m.approval.state), ["cancelled", "cancelled"]);
  assert.equal(control.stopAll(), 0, "nothing left open");
});
