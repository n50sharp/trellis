// v1.1.1 D2 (research/v1.1-memory-skills/05-v1.1.1-design.md D2, decision 2): the owner settles a flagged conflict in chat.
// memory_manage action conflicts (no ref) and keep <item ref> through the real registry path (createDefaultRegistry ->
// runTool): one memory.manage request each; keep refuses anything but an item ref before any request.
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { createDefaultRegistry, MEMORY_MANAGE_ACTIONS, type ToolContext } from "./index.ts";

function ctxWith(calls: Array<{ method: string; params: Record<string, unknown> }>, answer: (p: Record<string, unknown>) => unknown): ToolContext & { toolCallId: string } {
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

test("D2 memory_manage conflicts and keep: one memory.manage request each; the answer is the tool's text", async () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("conflicts"));
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("keep"));
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const listed = "item:a and item:b disagree (vegetarian vs eats steak):\n  item:a: The owner is vegetarian.\n  item:b: The owner eats steak.";
  const ctx = ctxWith(calls, (p) => (p.action === "conflicts" ? { text: listed, conflicts: [] } : { text: "Kept item:b. No longer used: item:a.", kept: "item:b", closed: ["item:a"] }));

  const r1 = await reg.runTool("memory_manage", { action: "conflicts" }, ctx);
  assert.equal(r1.isError, undefined, text(r1));
  assert.equal(text(r1), listed);

  const r2 = await reg.runTool("memory_manage", { action: "keep", ref: " item:b " }, { ...ctx, toolCallId: "c2" });
  assert.equal(r2.isError, undefined, text(r2));
  assert.match(text(r2), /^Kept item:b\. No longer used: item:a\./);
  assert.deepEqual(calls, [
    { method: "memory.manage", params: { action: "conflicts", session_id: "s1" } },
    { method: "memory.manage", params: { action: "keep", session_id: "s1", ref: "item:b" } },
  ]);
});

test("D2 memory_manage keep needs an item ref: no ref, a skill or note ref is refused before any bus request", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith(calls, () => ({ text: "x" }));
  for (const args of [{ action: "keep" }, { action: "keep", ref: "skill:deploy" }, { action: "keep", ref: "the vegetarian one" }]) {
    const r = await reg.runTool("memory_manage", args, ctx);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /keep needs the item ref to keep/);
  }
  assert.equal(calls.length, 0);
});
