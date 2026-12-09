// v1.1.0 C9 (docs/78-v110-design.md 6.5): memory_manage through the real registry path (createDefaultRegistry -> runTool, as the
// chat agent's loop runs it): in the `memory` toolset, hidden without the node's bus, refs only, one memory.manage request.
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { createDefaultRegistry, type ToolContext } from "./index.ts";

function ctxWith(calls: Array<{ method: string; params: Record<string, unknown> }>, answer: (m: string, p: Record<string, unknown>) => unknown = () => ({ text: "ok" })): ToolContext {
  return {
    agentId: "overlord",
    sessionId: "s1",
    turnId: "t1",
    workspace: os.tmpdir(),
    core: {
      busRequest: async (method, params) => {
        calls.push({ method, params });
        return answer(method, params);
      },
    },
  };
}

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

test("memory_manage is registered in the memory toolset of the default registry; without the node's bus it answers E_UNAVAILABLE", async () => {
  const reg = createDefaultRegistry();
  const spec = reg.get("memory_manage");
  assert.ok(spec, "registered by createDefaultRegistry (the registry loop.ts builds)");
  assert.equal(spec.toolset, "memory");
  const withBus = await reg.toAgentTools(ctxWith([]), ["memory"]);
  assert.ok(withBus.some((t) => t.name === "memory_manage"));
  const bare = await reg.runTool("memory_manage", { action: "list" }, { agentId: "a", sessionId: "s", workspace: os.tmpdir(), toolCallId: "b" });
  assert.equal(bare.isError, true);
  assert.match(text(bare), /^E_UNAVAILABLE memory_manage needs this machine's memory service/);
});

test("forget and edit send one memory.manage request with the ref, the text and the session; the answer is the tool's text", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith(calls, (_m, p) => ({ text: p.action === "edit" ? "Changed: item:i1 is now item:i2." : "Forgotten: item:i1 is no longer used.", item_id: "i2" }));
  const f = await reg.runTool("memory_manage", { action: "forget", ref: "item:i1" }, { ...ctx, toolCallId: "c1" });
  assert.equal(f.isError, undefined, text(f));
  assert.match(text(f), /Forgotten: item:i1/);
  const e = await reg.runTool("memory_manage", { action: "edit", ref: " item:i1 ", text: "Owner deploys with bun." }, { ...ctx, toolCallId: "c2" });
  assert.match(text(e), /Changed: item:i1 is now item:i2/);
  assert.deepEqual(calls, [
    { method: "memory.manage", params: { action: "forget", session_id: "s1", ref: "item:i1" } },
    { method: "memory.manage", params: { action: "edit", session_id: "s1", ref: "item:i1", text: "Owner deploys with bun." } },
  ]);
});

test("refs only: a free-text target or an edit without text is refused before any request; list needs no ref", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith(calls, () => ({ text: "item:i1: Owner deploys with pnpm." }));
  for (const args of [{ action: "forget", ref: "the deploy fact" }, { action: "forget" }, { action: "edit", ref: "item:i1" }, { action: "undo", ref: "7" }]) {
    const r = await reg.runTool("memory_manage", args, { ...ctx, toolCallId: "x" });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /^E_BAD_REQUEST/);
  }
  assert.equal(calls.length, 0, "nothing reached the node");
  const l = await reg.runTool("memory_manage", { action: "list", query: "deploy" }, { ...ctx, toolCallId: "l" });
  assert.match(text(l), /item:i1/);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "list", session_id: "s1", query: "deploy" } }]);
});

test("a node error keeps its code and words (a queued skill restore answers in plain words)", async () => {
  const reg = createDefaultRegistry();
  const ctx = ctxWith([], () => {
    throw Object.assign(new Error("Background work is not running on this machine, so nothing was changed."), { code: "E_UNAVAILABLE" });
  });
  const r = await reg.runTool("memory_manage", { action: "restore", ref: "skill:deploy" }, { ...ctx, toolCallId: "r" });
  assert.equal(r.isError, true);
  assert.match(text(r), /^E_UNAVAILABLE Background work is not running/);
});
