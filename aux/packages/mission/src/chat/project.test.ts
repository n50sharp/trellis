// T110 step 1 tests: one chat message per listed kind (spec 009 decision 6).
import assert from "node:assert/strict";
import { test } from "node:test";

import { CHAT_KINDS, projectChat, type ChatContext, type ChatEvent, type ChatTaskInfo } from "./project.ts";

const TASKS: Record<string, ChatTaskInfo> = {
  t1: { task_id: "t1", mission_id: "m1", assignee: "minion:m-a", state: "running", instruction: "watch the flight" },
  t9: { task_id: "t9", mission_id: "m2", assignee: "minion:m-b" },
};
const ctx: ChatContext = { task: (id) => TASKS[id] ?? null };

function ev(seq: number, kind: string, payload: Record<string, unknown>): ChatEvent {
  return { seq, event_id: `e${seq}`, kind, payload };
}

const EVENTS: ChatEvent[] = [
  ev(1, "mission_msg", { mission_id: "m1", msg_id: "c1", from: "human:cheng", text: "hello all" }),
  ev(2, "task_assigned", { task_id: "t1", run_id: "r1" }),
  ev(3, "steer", { task_id: "t1", text: "look at gate 4", by: "human:cheng" }),
  ev(4, "follow_up", { task_id: "t1", text: "then report", by: "overlord" }),
  ev(5, "task_progress", { task_id: "t1", run_id: "r1", text: "opened the app" }),
  ev(6, "mission_finding", { mission_id: "m1", task_id: "t1", finding_id: "f1", text: "delay posted", evidence_refs: [] }),
  ev(7, "task_blocked", { task_id: "t1", run_id: "r1", block_reason: "capability_gap", text: "no PDF reader" }),
  ev(8, "approval_requested", { task_id: "t1", request_id: "a1", digest: "d", risk: "medium", reason: "click submit" }),
  ev(9, "approval_decided", { task_id: "t1", request_id: "a1", digest: "d", risk: "medium", reason: "ok", decision: "approved", approver: "human:cheng" }),
  ev(10, "approval_expired", { task_id: "t1", request_id: "a2", digest: "d", risk: "low", reason: "late" }),
  ev(11, "task_result", { task_id: "t1", run_id: "r1", summary: "done watching" }),
  ev(12, "mission_goal_judgement", { mission_id: "m1", text: "criteria met" }),
  ev(13, "mission_msg", { mission_id: "m2", msg_id: "other", from: "overlord", text: "not this mission" }),
  ev(14, "tool_call", { mission_id: "m1" }),
  ev(15, "task_progress", { task_id: "t9", run_id: "r9", text: "other mission" }),
];

test("projection: one message per listed kind, oldest first, typed", () => {
  const msgs = projectChat([...EVENTS].reverse(), ctx, { mission_id: "m1" });
  assert.deepEqual(
    msgs.map((m) => [m.msg_id, m.type, m.from]),
    [
      ["c1", "text", "human:cheng"],
      ["ev:e2", "instruction", "overlord"],
      ["ev:e3", "instruction", "human:cheng"],
      ["ev:e4", "instruction", "overlord"],
      ["ev:e5", "report", "minion:m-a"],
      ["ev:e6", "finding", "minion:m-a"],
      ["ev:e7", "alert", "minion:m-a"],
      ["ev:e8", "approval", "minion:m-a"],
      ["ev:e9", "approval", "human:cheng"],
      ["ev:e10", "approval", "overlord"],
      ["ev:e11", "report", "minion:m-a"],
      ["ev:e12", "judgement", "overlord"],
    ],
  );
  const seen = new Set(EVENTS.slice(0, 12).map((e) => e.kind));
  assert.deepEqual([...seen].sort(), CHAT_KINDS.filter((k) => !k.startsWith("change_")).sort());
  const by = Object.fromEntries(msgs.map((m) => [m.msg_id, m]));
  assert.equal(by["ev:e2"]!.text, "Asked m-a: watch the flight"); // R78: one short request line
  assert.equal(by["ev:e2"]!.to, "minion:m-a");
  assert.deepEqual(by["ev:e6"]!.refs, { task_id: "t1", finding_id: "f1" });
  assert.match(by["ev:e7"]!.text, /capability_gap/);
  // approval_requested carries Approve/Deny, closed by the decision: the outcome replaces the button
  assert.deepEqual(by["ev:e8"]!.refs, { task_id: "t1", request_id: "a1" });
  assert.deepEqual(by["ev:e8"]!.actions.map((a) => [a.action, a.done]), [["approve", "Approved by human:cheng"], ["deny", "Approved by human:cheng"]]);
});

test("projection: an open approval shows its buttons; minion and after filters", () => {
  const open = projectChat(EVENTS.filter((e) => e.seq !== 9), ctx, { mission_id: "m1" });
  const req = open.find((m) => m.msg_id === "ev:e8")!;
  assert.deepEqual(req.actions, [{ action: "approve", label: "Approve" }, { action: "deny", label: "Deny" }]);

  const mine = projectChat(EVENTS, ctx, { mission_id: "m1", minion: "m-a" });
  assert.ok(!mine.some((m) => m.msg_id === "c1"), "owner broadcast is not to or from the minion");
  assert.ok(mine.some((m) => m.msg_id === "ev:e5"));

  const after = projectChat(EVENTS, ctx, { mission_id: "m1", after: "ev:e10" });
  assert.deepEqual(after.map((m) => m.msg_id), ["ev:e11", "ev:e12"]);
});

test("change_proposed T1 is one approval message, closed by change_decided", () => {
  const evs = [
    { seq: 1, event_id: "e1", kind: "change_proposed", payload: { proposal_id: "p1", mission_id: "m1", tier: "T1", what: "skill x.test", gate: { result: "pass" }, diff_summary: { files: 1, added: 2, removed: 0 } } },
    { seq: 2, event_id: "e2", kind: "change_proposed", payload: { proposal_id: "p2", mission_id: "m1", tier: "T2" } },
  ];
  let msgs = projectChat(evs, { task: () => null }, { mission_id: "m1" });
  assert.equal(msgs.length, 1);
  assert.equal(msgs[0]!.type, "approval");
  assert.equal(msgs[0]!.refs.request_id, "change:p1");
  assert.equal(msgs[0]!.text, "To do this I need to add skill x.test; approve? tier T1, gate pass");
  assert.deepEqual(msgs[0]!.actions.map((a) => a.action), ["approve", "deny"]);
  msgs = projectChat([...evs, { seq: 3, event_id: "e3", kind: "change_decided", payload: { proposal_id: "p1", mission_id: "m1", decision: "approved", decided_by: "human:cheng" } }], { task: () => null }, { mission_id: "m1" });
  assert.ok(msgs[0]!.actions.every((a) => a.done));
});
