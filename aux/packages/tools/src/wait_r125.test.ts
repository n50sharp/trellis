// R125: isWaitCall says which tool calls are only waiting (they do not count as steps of a turn).
import assert from "node:assert/strict";
import { test } from "node:test";
import { isWaitCall } from "./pane.ts";

const wait = { kind: "wait", ms: 10 };

test("R125: pane_act kind wait is a wait call", () => {
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", ...wait }), true);
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "wait", load: true }), true);
});

test("R125: a batch whose actions are all waits is a wait call", () => {
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "batch", actions: [wait] }), true);
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "batch", actions: [wait, { kind: "wait", load: true }] }), true);
});

test("R125: other actions, empty or mixed batches and other tools are not wait calls", () => {
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "click", ref: "e1" }), false);
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "batch", actions: [] }), false);
  assert.equal(isWaitCall("pane_act", { pane_id: "p1", kind: "batch", actions: [wait, { kind: "click", ref: "e1" }] }), false);
  assert.equal(isWaitCall("pane_snapshot", { pane_id: "p1", kind: "wait" }), false);
  assert.equal(isWaitCall("run_skill", { pane_id: "p1", name: "wait" }), false);
  assert.equal(isWaitCall("terminal", wait), false);
});

test("R125: bad arguments are not wait calls", () => {
  for (const args of [undefined, null, "wait", 5, [], [wait], {}, { kind: 5 }, { kind: "batch" }, { kind: "batch", actions: "wait" }, { kind: "batch", actions: [null] }, { kind: "batch", actions: ["wait"] }]) {
    assert.equal(isWaitCall("pane_act", args), false, JSON.stringify(args));
  }
});
