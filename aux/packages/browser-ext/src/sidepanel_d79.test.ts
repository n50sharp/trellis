// D79: sidepanel normalizes approval `deadline` into `expires_at` via `withApprovalDeadlines`.
import assert from "node:assert/strict";
import test from "node:test";

import { buildChatItems, type AssistChatMessage } from "./sidepanel_api.ts";

function makeStubEl(): any {
  const el: any = {
    textContent: "",
    hidden: false,
    disabled: false,
    value: "",
    className: "",
    scrollTop: 0,
    scrollHeight: 0,
    clientHeight: 0,
    addEventListener: () => {},
    closest: () => makeStubEl(),
    append: () => {},
    querySelector: () => makeStubEl(),
    requestSubmit: () => {},
  };
  return el;
}

const chatLogEl = makeStubEl();
let chatLogClearCount = 0;
let chatLogText = "";
Object.defineProperty(chatLogEl, "textContent", {
  get: () => chatLogText,
  set: (v: string) => {
    chatLogText = v;
    if (v === "") chatLogClearCount += 1;
  },
});

if (!(globalThis as any).document) {
  (globalThis as any).document = {
    title: "",
    getElementById: (id: string) => (id === "chat-log" ? chatLogEl : makeStubEl()),
    querySelector: () => makeStubEl(),
    createElement: () => makeStubEl(),
  };
}
if (!(globalThis as any).chrome) {
  (globalThis as any).chrome = {
    runtime: {
      getManifest: () => ({ version: "1.0.0" }),
      sendMessage: async () => ({ ok: false }),
      onMessage: { addListener: () => {} },
    },
    tabs: {
      query: async () => [],
      onActivated: { addListener: () => {} },
    },
    permissions: {
      contains: async () => false,
      request: async () => false,
    },
  };
}

const origSetInterval = globalThis.setInterval;
globalThis.setInterval = ((...args: unknown[]) => {
  const t = (origSetInterval as (...a: unknown[]) => { unref?: () => void })(...args);
  t?.unref?.();
  return t;
}) as typeof globalThis.setInterval;

const sidepanelMod = (await import("./sidepanel.ts")) as Record<string, any>;
globalThis.setInterval = origSetInterval;

test("D79: withApprovalDeadlines normalizes deadline so buildChatItems shows timeout note only after deadline", () => {
  const withApprovalDeadlines = sidepanelMod.withApprovalDeadlines;
  assert.equal(typeof withApprovalDeadlines, "function", "withApprovalDeadlines must be exported from sidepanel.ts");

  const msg: AssistChatMessage & { approval: { deadline?: string } } = {
    msg_id: "apr-run:7",
    role: "agent",
    text: "I need your approval to do this: explore the Inbox page.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:7",
      state: "pending",
      summary: "explore the Inbox page",
      deadline: "2026-12-03T10:01:00.000Z",
    },
  };

  const normalized = withApprovalDeadlines([msg]);
  const expired = buildChatItems(normalized, {
    thinking: false,
    nowMs: Date.parse("2026-12-03T10:02:00.000Z"),
  });
  assert.match(expired[0]!.note, /This request ran out of time/);

  const active = buildChatItems(normalized, {
    thinking: false,
    nowMs: Date.parse("2026-12-03T10:00:30.000Z"),
  });
  assert.match(active[0]!.note ?? "", /Runs out of time in less than a minute/, "R113k: while it waits the line shows how long is left");
});

test("D79b: withApprovalDeadlines accepts epoch-ms deadline and shows timeout note after deadline", () => {
  const withApprovalDeadlines = sidepanelMod.withApprovalDeadlines;
  const deadlineMs = Date.parse("2026-12-03T10:01:00.000Z");

  const msg: AssistChatMessage & { approval: { deadline?: number } } = {
    msg_id: "apr-run:8",
    role: "agent",
    text: "I need your approval to do this: click Send.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:8",
      state: "pending",
      summary: "click Send",
      deadline: deadlineMs,
    },
  };

  const normalized = withApprovalDeadlines([msg]);
  const expired = buildChatItems(normalized, {
    thinking: false,
    nowMs: deadlineMs + 60_000,
  });
  assert.match(expired[0]!.note ?? "", /This request ran out of time/);

  const active = buildChatItems(normalized, {
    thinking: false,
    nowMs: deadlineMs - 30_000,
  });
  assert.match(active[0]!.note ?? "", /Runs out of time in less than a minute/, "R113k: while it waits the line shows how long is left");
});

test("D79b: unchanged poll with pending approval does not re-render or reset owner scroll", () => {
  const applyPoll = sidepanelMod.applyPoll;
  const renderChat = sidepanelMod.renderChat;
  assert.equal(typeof applyPoll, "function", "applyPoll must be exported from sidepanel.ts");
  assert.equal(typeof renderChat, "function", "renderChat must be exported from sidepanel.ts");

  const futureDeadline = Date.now() + 300_000;
  const pendingMsg: AssistChatMessage & { approval: { deadline?: number } } = {
    msg_id: "apr-run:9",
    role: "agent",
    text: "I need your approval to do this: open tab.",
    at: "2026-12-03T10:00:00.000Z",
    approval: {
      request_id: "run:9",
      state: "pending",
      summary: "open tab",
      deadline: futureDeadline,
    },
  };

  // Initial poll with new approval renders and scrolls to bottom
  chatLogEl.scrollHeight = 500;
  chatLogEl.clientHeight = 200;
  chatLogEl.scrollTop = 0;
  applyPoll({ messages: [pendingMsg], working: false });
  assert.equal(chatLogEl.scrollTop, 500, "new approval message should scroll to bottom");

  // Owner scrolls up
  chatLogEl.scrollTop = 100;
  const rendersBefore = chatLogClearCount;

  // Unchanged poll while approval is still pending: no re-render, scroll kept
  applyPoll({ messages: [pendingMsg], working: false });
  assert.equal(chatLogClearCount, rendersBefore, "unchanged poll must not re-render");
  assert.equal(chatLogEl.scrollTop, 100, "unchanged poll must keep owner scroll position");

  // Re-render without a new message (e.g. approval state updated) still keeps owner scroll
  const approvedMsg: AssistChatMessage = {
    ...pendingMsg,
    text: "Approved: open tab.",
    approval: { request_id: "run:9", state: "approved", decided_at: "2026-12-03T10:00:10.000Z" },
  };
  applyPoll({ messages: [approvedMsg], working: false });
  assert.equal(chatLogClearCount, rendersBefore + 1, "changed approval should re-render");
  assert.equal(chatLogEl.scrollTop, 100, "updating existing message must keep owner scroll position");

  // A new message arriving scrolls to bottom even if owner was scrolled up
  const secondMsg: AssistChatMessage = {
    msg_id: "apr-run:10",
    role: "agent",
    text: "I need your approval to do this: submit form.",
    at: "2026-12-03T10:00:20.000Z",
    approval: {
      request_id: "run:10",
      state: "pending",
      summary: "submit form",
      deadline: futureDeadline,
    },
  };
  applyPoll({ messages: [approvedMsg, secondMsg], working: false });
  assert.equal(chatLogEl.scrollTop, 500, "new message arriving should scroll to bottom");
});
