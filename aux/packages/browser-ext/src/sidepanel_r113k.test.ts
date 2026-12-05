// R113k (Kheira v1.0.7): the side panel shows the same 15 minute countdown and end as Agent Chat, and slows its poll for an old approval.
import assert from "node:assert/strict";
import test from "node:test";

import { type AssistChatMessage, approvalIsOpen, approvalNote, buildChatItems, chatPollDelayMs } from "./sidepanel_api.ts";

const MIN = 60_000;
const T0 = Date.parse("2026-12-05T10:00:00.000Z");

const approvalMsg = (over: Partial<NonNullable<AssistChatMessage["approval"]>> = {}): AssistChatMessage => ({
  msg_id: "apr-run:7",
  role: "agent",
  text: "I need your approval to do this: explore the Inbox page. You have 15 minutes to answer.",
  at: new Date(T0).toISOString(),
  approval: { request_id: "run:7", state: "pending", summary: "explore the Inbox page", expires_at: new Date(T0 + 15 * MIN).toISOString(), ...over },
});

test("an open approval shows how long is left and keeps Approve / Deny; at 15 minutes it says it ran out of time and the buttons go", () => {
  const m = approvalMsg();
  const early = buildChatItems([m], { thinking: false, nowMs: T0 + 2 * MIN })[0]!;
  assert.equal(early.note, "Runs out of time in 13 minutes.");
  assert.deepEqual(early.approval?.actions.map((a) => a.label), ["Approve", "Deny"]);
  const late = buildChatItems([m], { thinking: false, nowMs: T0 + 15 * MIN })[0]!;
  assert.equal(late.note, "This request ran out of time. Nothing was done.");
  assert.equal(late.approval, undefined, "nothing to approve after the end");
});

test("an approval the node closed as expired or stopped says so and has no buttons", () => {
  const expired = buildChatItems([approvalMsg({ state: "expired" })], { thinking: false, nowMs: T0 + 16 * MIN })[0]!;
  assert.equal(expired.note, "Ran out of time. Nothing was done.");
  assert.equal(expired.approval, undefined);
  const stopped = buildChatItems([approvalMsg({ state: "cancelled", stopped: true })], { thinking: false, nowMs: T0 + MIN })[0]!;
  assert.equal(stopped.note, "Stopped. Nothing was done.");
  assert.equal(stopped.approval, undefined);
  assert.equal(approvalIsOpen(approvalMsg().approval, T0), true);
  assert.equal(approvalIsOpen(approvalMsg({ state: "expired" }).approval, T0), false);
  assert.equal(approvalNote({ request_id: "x", state: "pending" }, 0), "", "no end time, no line");
});

test("the panel polls every 1.5 s at first, at most every 5 s once an approval has been open for more than a minute, and not at all after it ended", () => {
  const idle = { waiting: false, remoteWorking: false };
  const m = approvalMsg();
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + 10_000 }), 1500);
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + MIN }), 1500, "one minute exactly is still fast");
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + MIN + 1000 }), 5000);
  assert.equal(chatPollDelayMs([m], { waiting: true, remoteWorking: false, nowMs: T0 + 5 * MIN }), 5000, "the agent working does not make it faster");
  assert.equal(chatPollDelayMs([m], { ...idle, nowMs: T0 + 15 * MIN }), 0, "past its end");
  assert.equal(chatPollDelayMs([approvalMsg({ state: "expired" })], { ...idle, nowMs: T0 + 3 * MIN }), 0);
  assert.equal(chatPollDelayMs([approvalMsg({ state: "cancelled", stopped: true })], { ...idle, nowMs: T0 + 3 * MIN }), 0);
  assert.equal(chatPollDelayMs([], { waiting: true, remoteWorking: false, nowMs: T0 }), 1500, "the agent answering still polls fast with no approval");
  assert.equal(chatPollDelayMs([], { ...idle, nowMs: T0 }), 0);
});
