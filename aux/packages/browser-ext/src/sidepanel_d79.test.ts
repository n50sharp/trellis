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
    addEventListener: () => {},
    closest: () => makeStubEl(),
    append: () => {},
    querySelector: () => makeStubEl(),
    requestSubmit: () => {},
  };
  return el;
}

if (!(globalThis as any).document) {
  (globalThis as any).document = {
    title: "",
    getElementById: () => makeStubEl(),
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
  assert.equal(active[0]!.note, undefined);
});
