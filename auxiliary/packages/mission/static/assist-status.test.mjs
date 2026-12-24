import assert from "node:assert/strict";
import test from "node:test";
import { formatAssistStatus } from "./assist-status.mjs";

test("assist-status: idle chat shows nothing", () => {
  assert.equal(formatAssistStatus({ working: false, steps: [], approvals: 0, now: 100_000 }), "");
});

test("assist-status: working with no steps for 100 s shows waiting for model reply", () => {
  assert.equal(
    formatAssistStatus({
      working: true,
      steps: [],
      startedAt: 0,
      now: 100_000,
    }),
    "Waiting for the model's reply, 1 min 40 s",
  );
});

test("assist-status: action with no result shows running with elapsed time", () => {
  assert.equal(
    formatAssistStatus({
      working: true,
      steps: [{ at: 80_000, kind: "action", text: "looked at the open apps" }],
      now: 100_000,
    }),
    "Running: looked at the open apps, 20 s",
  );
});

test("assist-status: 3 identical failed results shows repeated failure count", () => {
  const failText = "failed: Not run: the same pane_list call with the same arguments is already i…";
  assert.equal(
    formatAssistStatus({
      working: true,
      steps: [
        { at: 10_000, kind: "action", text: "looked at the open apps" },
        { at: 11_000, kind: "result", text: failText, ok: false },
        { at: 12_000, kind: "action", text: "looked at the open apps" },
        { at: 13_000, kind: "result", text: failText, ok: false },
        { at: 14_000, kind: "action", text: "looked at the open apps" },
        { at: 15_000, kind: "result", text: failText, ok: false },
      ],
      now: 20_000,
    }),
    "Tried looked at the open apps 3 times, refused each time",
  );
});

test("assist-status: pending approval takes precedence", () => {
  assert.equal(
    formatAssistStatus({
      working: true,
      steps: [{ at: 80_000, kind: "action", text: "looked at the open apps" }],
      approvals: [{ approval: { state: "pending" } }],
      now: 100_000,
    }),
    "Waiting for your approval",
  );
});

test("assist-status: watching the page when idle and watching", () => {
  assert.equal(
    formatAssistStatus({
      working: false,
      watching: true,
      now: 100_000,
    }),
    "Watching the page",
  );
});
