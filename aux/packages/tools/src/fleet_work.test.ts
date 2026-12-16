// take_work through the real registry path (createDefaultRegistry -> runTool, as the Overlord chat agent's loop runs it):
// in the `fleet` toolset, one fleet.take_work request and then polls of the job, plain refusals. Design 5.4 (card t_b72683f0).
import assert from "node:assert/strict";
import os from "node:os";
import { test } from "node:test";

import { builtinTools, createDefaultRegistry, type ToolContext, type ToolSpec } from "./index.ts";

type Call = { method: string; params: Record<string, unknown> };

function ctxWith(calls: Call[], answer: (p: Record<string, unknown>) => unknown): ToolContext {
  return {
    agentId: "overlord-assist",
    sessionId: "s1",
    turnId: "t1",
    workspace: os.tmpdir(),
    core: {
      busRequest: async (method, params) => {
        calls.push({ method, params });
        return answer(params);
      },
    },
  };
}

const text = (r: { content: Array<{ type: string; text?: string }> }) => r.content.map((c) => c.text ?? "").join("");

test("take_work is in the fleet toolset of the default registry only, and its answer is marked as data", async () => {
  const reg = createDefaultRegistry();
  const spec = reg.get("take_work");
  assert.ok(spec, "registered by createDefaultRegistry (the registry loop.ts builds)");
  assert.equal(spec.toolset, "fleet");
  assert.equal(spec.untrusted, true);
  assert.equal(builtinTools().some((t) => t.name === "take_work"), false);
  assert.ok((await reg.toAgentTools(ctxWith([], () => null), ["fleet"])).some((t) => t.name === "take_work"));
  assert.equal((await reg.toAgentTools(ctxWith([], () => null), ["memory", "pane"])).some((t) => t.name === "take_work"), false);
});

test("the tool calls the bus with the machine, the instruction and the steps and returns the machine agent's whole answer", async () => {
  const calls: Call[] = [];
  const long = `Scout runs on deepseek. ${"detail ".repeat(500)}END`;
  const reg = createDefaultRegistry();
  const r = await reg.runTool("take_work", { machine: " effibit01 ", instruction: " open Mission Control ", steps: ["open it", "read the model"] }, { ...ctxWith(calls, () => ({ done: true, ok: true, text: long })), toolCallId: "c1" });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), long);
  assert.deepEqual(calls, [{ method: "fleet.take_work", params: { session_id: "s1", machine: "effibit01", instruction: "open Mission Control", steps: ["open it", "read the model"] } }]);
});

test("while the machine still works the tool asks again for the same job, and sends no steps key when there are none", async () => {
  const calls: Call[] = [];
  const replies: unknown[] = [{ done: false, job: "j1" }, { done: false, job: "j1" }, { done: true, ok: true, text: "Done on effibit01." }];
  const reg = createDefaultRegistry();
  const r = await reg.runTool("take_work", { machine: "effibit01", instruction: "open it", steps: [] }, { ...ctxWith(calls, () => replies.shift()), toolCallId: "c2" });
  assert.equal(text(r), "Done on effibit01.");
  assert.deepEqual(calls.map((c) => c.params), [
    { session_id: "s1", machine: "effibit01", instruction: "open it" },
    { session_id: "s1", job: "j1" },
    { session_id: "s1", job: "j1" },
  ]);
});

test("an unknown machine is a plain refusal", async () => {
  const reg = createDefaultRegistry();
  const r = await reg.runTool("take_work", { machine: "nope", instruction: "open it" }, { ...ctxWith([], () => ({ done: true, ok: false, text: "No machine called nope." })), toolCallId: "c3" });
  assert.equal(r.isError, undefined, text(r));
  assert.equal(text(r), "No machine called nope.");
});

test("no bus is E_UNAVAILABLE, a bus error keeps its code, and a blank machine or instruction never reaches the node", async () => {
  const reg = createDefaultRegistry();
  const bare = await reg.runTool("take_work", { machine: "effibit01", instruction: "open it" }, { agentId: "a", sessionId: "s", workspace: os.tmpdir(), toolCallId: "b" });
  assert.equal(bare.isError, true);
  assert.match(text(bare), /^E_UNAVAILABLE /);
  const refused = await reg.runTool("take_work", { machine: "effibit01", instruction: "open it" }, { ...ctxWith([], () => {
    throw Object.assign(new Error("a tool may not call bus method fleet.take_work"), { code: "E_FORBIDDEN" });
  }), toolCallId: "e" });
  assert.equal(refused.isError, true);
  assert.match(text(refused), /^E_FORBIDDEN a tool may not call bus method fleet.take_work/);
  const calls: Call[] = [];
  for (const args of [{ machine: "  ", instruction: "open it" }, { machine: "effibit01", instruction: "  " }]) {
    const r = await reg.runTool("take_work", args, { ...ctxWith(calls, () => null), toolCallId: "x" });
    assert.equal(r.isError, true, JSON.stringify(args));
    assert.match(text(r), /^E_BAD_REQUEST/);
  }
  assert.equal(calls.length, 0);
});

test("a stopped turn stops asking the node", async () => {
  const calls: Call[] = [];
  const stop = new AbortController();
  const spec = createDefaultRegistry().get("take_work") as ToolSpec;
  const ctx = ctxWith(calls, () => {
    stop.abort();
    return { done: false, job: "j1" };
  });
  await assert.rejects(Promise.resolve(spec.run({ machine: "effibit01", instruction: "open it" }, { ...ctx, toolCallId: "s", state: {} as never }, stop.signal)));
  assert.equal(calls.length, 1);
});
