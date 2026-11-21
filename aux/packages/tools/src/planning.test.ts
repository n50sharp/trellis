import { test } from "node:test";
import assert from "node:assert/strict";
import { harness, text } from "./testutil.ts";
import { isClarifyResult } from "./planning.ts";

test("todo: empty, replace, read back; state is per session", async () => {
  const h = harness();
  try {
    assert.equal(text(await h.call("todo", {})), "todo list is empty");
    const set = await h.call("todo", {
      todos: [
        { content: "write tests", status: "done" },
        { content: "implement", status: "in_progress" },
        { content: "commit", status: "pending" },
      ],
    });
    assert.equal(text(set), "1/3 done\n1. [x] write tests\n2. [~] implement\n3. [ ] commit");
    assert.match(text(await h.call("todo", { todos: [] })), /empty/);
    await h.call("todo", { todos: [{ content: "x", status: "pending" }] });
    const other = await h.reg.runTool("todo", {}, { ...h.ctx, sessionId: "another", toolCallId: "z" });
    assert.equal(text(other), "todo list is empty");
    const two = await h.call("todo", { todos: [{ content: "a", status: "in_progress" }, { content: "b", status: "in_progress" }] });
    assert.equal(two.isError, true);
    const bad = await h.call("todo", { todos: [{ content: "a", status: "later" }] });
    assert.match(text(bad), /^E_BAD_REQUEST invalid arguments/);
  } finally {
    await h.reg.endSession("another");
    await h.done();
  }
});

test("clarify: marker result that ends the turn with the question", async () => {
  const h = harness();
  try {
    const r = await h.call("clarify", { question: "Which branch?", options: ["main", "dev"] });
    assert.notEqual(r.isError, true);
    assert.equal(r.terminate, true);
    assert.equal(isClarifyResult(r), true);
    assert.deepEqual(r.details.data, { kind: "clarify", question: "Which branch?", options: ["main", "dev"] });
    assert.equal(text(r), "question for the user: Which branch?\n1. main\n2. dev\n(waiting for the answer)");
    assert.equal(isClarifyResult(await h.call("todo", {})), false);
  } finally {
    await h.done();
  }
});
