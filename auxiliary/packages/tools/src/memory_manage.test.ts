// memory_manage through the real registry path (createDefaultRegistry -> runTool, as the
// chat agent's loop runs it): in the `memory` toolset, hidden without the node's bus, refs only, one memory.manage request.
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { createDefaultRegistry, type ToolContext, MEMORY_MANAGE_ACTIONS } from "./index.ts";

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

// memory_manage action lessons {days?} through the real registry path
// (createDefaultRegistry -> runTool): one memory.manage request without ref, optional positive integer days,
// invalid days rejected before any bus call, and existing forget action preserved.
function ctxWith_m10(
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

test("M10b MEMORY_MANAGE_ACTIONS includes lessons", () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("lessons"));
});

test("M10b memory_manage lessons without days sends { action: 'lessons', session_id: 's1' } and returns bus text", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:lesson-1 (used 3, helped 2, hurt 1): Lesson: Always check mount before upload.";
  const ctx = ctxWith_m10(calls, () => ({ text: answer, lessons: [] }));

  const r = await reg.runTool("memory_manage", { action: "lessons" }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), answer);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "lessons", session_id: "s1" } }]);
});

test("M10b memory_manage lessons with days: 7 sends { action: 'lessons', session_id: 's1', days: 7 }", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:lesson-1 (used 2, helped 2, hurt 0): Lesson: Check disk space first.";
  const ctx = ctxWith_m10(calls, () => ({ text: answer, lessons: [] }));

  const r = await reg.runTool("memory_manage", { action: "lessons", days: 7 }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), answer);
  assert.deepEqual(calls, [{ method: "memory.manage", params: { action: "lessons", session_id: "s1", days: 7 } }]);
});

test("M10b memory_manage lessons rejects invalid days before any bus call", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith_m10(calls, () => ({ text: "x" }));

  for (const days of [0, -1]) {
    const r = await reg.runTool("memory_manage", { action: "lessons", days }, ctx);
    assert.equal(r.isError, true, `expected error for days=${days}`);
    assert.equal(calls.length, 0);
  }
});

test("M10b memory_manage forget still sends { action: 'forget', session_id: 's1', ref: 'item:lesson-1' }", async () => {
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const ctx = ctxWith_m10(calls, () => ({ text: "Forgotten item:lesson-1." }));

  const r = await reg.runTool("memory_manage", { action: "forget", ref: "item:lesson-1" }, ctx);
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), "Forgotten item:lesson-1.");
  assert.deepEqual(calls, [
    { method: "memory.manage", params: { action: "forget", session_id: "s1", ref: "item:lesson-1" } },
  ]);
});

// The owner settles a flagged conflict in chat.
// memory_manage action conflicts (no ref) and keep <item ref> through the real registry path (createDefaultRegistry ->
// runTool): one memory.manage request each; keep refuses anything but an item ref before any request.
function ctxWith_m7(calls: Array<{ method: string; params: Record<string, unknown> }>, answer: (p: Record<string, unknown>) => unknown): ToolContext & { toolCallId: string } {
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

test("D2 memory_manage conflicts and keep: one memory.manage request each; the answer is the tool's text", async () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("conflicts"));
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("keep"));
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const listed = "item:a and item:b disagree (vegetarian vs eats steak):\n  item:a: The owner is vegetarian.\n  item:b: The owner eats steak.";
  const ctx = ctxWith_m7(calls, (p) => (p.action === "conflicts" ? { text: listed, conflicts: [] } : { text: "Kept item:b. No longer used: item:a.", kept: "item:b", closed: ["item:a"] }));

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
  const ctx = ctxWith_m7(calls, () => ({ text: "x" }));
  for (const args of [{ action: "keep" }, { action: "keep", ref: "skill:deploy" }, { action: "keep", ref: "the vegetarian one" }]) {
    const r = await reg.runTool("memory_manage", args, ctx);
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /keep needs the item ref to keep/);
  }
  assert.equal(calls.length, 0);
});

// memory_manage action history {subject, kind?} through the real
// registry path (createDefaultRegistry -> runTool): one memory.manage request with the subject and kind; no ref needed.
test("D1 memory_manage history sends subject and kind in one memory.manage request; the answer is the tool's text", async () => {
  assert.ok((MEMORY_MANAGE_ACTIONS as readonly string[]).includes("history"));
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  const reg = createDefaultRegistry();
  const answer = "item:a owner timezone, 2026-12-02 to 2026-12-09: Europe/Paris\nitem:b owner timezone, 2026-12-09 to now: Asia/Bangkok";
  const ctx = ctxWith_m7(calls, () => ({ text: answer, facts: [] }));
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
  const r = await reg.runTool("memory_manage", { action: "history", kind: "timezone" }, ctxWith_m7(calls, () => ({ text: "x" })));
  assert.equal(r.isError, true);
  assert.match(text(r), /^E_BAD_REQUEST history needs a subject/);
  assert.equal(calls.length, 0);
});
