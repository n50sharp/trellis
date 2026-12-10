// v1.1.1 D1 (research/v1.1-memory-skills/05-v1.1.1-design.md D1): memory_manage action history {subject, kind?} through the real
// registry path (createDefaultRegistry -> runTool): one memory.manage request with the subject and kind; no ref needed.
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

test("D1 memory_manage history sends subject and kind in one memory.manage request; the answer is the tool's text", async () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("history"));
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:a owner timezone, 2026-12-02 to 2026-12-09: Europe/Paris\nitem:b owner timezone, 2026-12-09 to now: Asia/Bangkok";
  const ctx = ctxWith(calls, () => ({ text: answer, facts: [] }));
  const r = await reg.runTool("memory_manage", { action: "history", subject: " owner ", kind: "timezone" }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), answer);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "history", session_id: "s1", subject: "owner", kind: "timezone" } }]);

  // kind left out: every kind of the subject
  const r2 = await reg.runTool("memory_manage", { action: "history", subject: "owner" }, { ...ctx, toolCallId: "c2" });
  assert.equal(r2.isError, undefined, text(r2));
  assert.deepEqual(calls[1]!.params, { action: "history", session_id: "s1", subject: "owner" });
});

test("D1 memory_manage history without a subject is refused in plain words before any bus call", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const r = await reg.runTool("memory_manage", { action: "history", kind: "timezone" }, ctxWith(calls, () => ({ text: "x" })));
  assert.equal(r.isError, true);
  assert.match(text(r), /^E_BAD_REQUEST history needs a subject/);
  assert.equal(calls.length, 0);
});
