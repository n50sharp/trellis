// v1.1.2 M10b (lessons ranked by use): memory_manage action lessons {days?} through the real registry path
// (createDefaultRegistry -> runTool): one memory.manage request without ref, optional positive integer days,
// invalid days rejected before any bus call, and existing forget action preserved.
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { createDefaultRegistry, MEMORY_MANAGE_ACTIONS, type ToolContext } from "./index.ts";

function ctxWith(
  calls: Array<{ method: string; params: Record<string, unknown> }>,
  answer: (p: Record<string, unknown>) => unknown,
): ToolContext & { toolCallId: string } {
  return {
    agentId: "overlord",
    sessionId: "s1",
    turnId: "t1",
    workspace: os.tmpdir(),
    toolCallId: "c1",
    core: {
      busRequest: async (method, params) => {
        calls.push({ method, params });
        return answer(params);
      },
    },
  };
}

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

test("M10b MEMORY_MANAGE_ACTIONS includes lessons", () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("lessons"));
});

test("M10b memory_manage lessons without days sends { action: 'lessons', session_id: 's1' } and returns bus text", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:lesson-1 (used 3, helped 2, hurt 1): Lesson: Always check mount before upload.";
  const ctx = ctxWith(calls, () => ({ text: answer, lessons: [] }));

  const r = await reg.runTool("memory_manage", { action: "lessons" }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), answer);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "lessons", session_id: "s1" } }]);
});

test("M10b memory_manage lessons with days: 7 sends { action: 'lessons', session_id: 's1', days: 7 }", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:lesson-1 (used 2, helped 2, hurt 0): Lesson: Check disk space first.";
  const ctx = ctxWith(calls, () => ({ text: answer, lessons: [] }));

  const r = await reg.runTool("memory_manage", { action: "lessons", days: 7 }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), answer);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "lessons", session_id: "s1", days: 7 } }]);
});

test("M10b memory_manage lessons rejects invalid days before any bus call", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith(calls, () => ({ text: "x" }));

  for (const days of [0, -1]) {
    const r = await reg.runTool("memory_manage", { action: "lessons", days }, ctx);
    assert.equal(r.isError, true, `expected error for days=${days}`);
    assert.equal(calls.length, 0);
  }
});

test("M10b memory_manage forget still sends { action: 'forget', session_id: 's1', ref: 'item:lesson-1' }", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith(calls, () => ({ text: "Forgotten item:lesson-1." }));

  const r = await reg.runTool("memory_manage", { action: "forget", ref: "item:lesson-1" }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), "Forgotten item:lesson-1.");
  assert.deepEqual(calls, [
    { method: "memory.manage", params: { action: "forget", session_id: "s1", ref: "item:lesson-1" } },
  ]);
});
