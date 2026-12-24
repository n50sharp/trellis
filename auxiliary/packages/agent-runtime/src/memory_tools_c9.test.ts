// The live wiring of memory_manage and skill_health. A real
// AgentRuntime turn (fake core + fake model upstream, real bus peers) calls both tools; each reaches the node over the
// agent bus through the ToolCore.busRequest loop.ts sets (memory.manage / skill.health), and the node's answer is the
// tool result the model reads next. Only those two and take_work's fleet.take_work pass that door (TOOL_BUS_METHODS).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { ToolContext } from "@trellis/tools";
import { connectBus } from "./bus.ts";
import { AgentRuntime, TOOL_BUS_METHODS } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const MODEL: CatalogModel = {
  id: "claude-test",
  provider: "anthropic",
  api: "anthropic-messages",
  egress_profile: "anthropic",
  context_window: 200_000,
  max_output: 4096,
  cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
  capabilities: ["tools"],
};

const PROFILE: AgentProfile = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  toolsets: ["memory"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 600 },
};

async function createHarness() {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c9-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c9-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: [MODEL] }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  // the node side of the bus: what the runtime asked, in order
  const calls: Array<{ method: string; params: Record<string, unknown> }> = [];
  auxBus.onRequest((method, params) => {
    const p = (params ?? {}) as Record<string, unknown>;
    if (method === "memory.recall") return { hits: [] };
    calls.push({ method, params: p });
    if (method === "memory.manage") return { text: `Changed ${String(p.ref)} to: ${String(p.text)}`, ref: p.ref };
    if (method === "skill.health") return { text: `${String(p.skill)} works; last run worked.`, state: "ok" };
    if (method === "fleet.take_work") return { done: true, ok: true, text: "Done on effibit01." };
    throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    stateDir: home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [10, 20, 40],
  });
  const toolCtxOf = (sessionId: string): ToolContext | undefined =>
    (runtime as unknown as { sessions: Map<string, { toolCtx?: ToolContext }> }).sessions.get(sessionId)?.toolCtx;
  return {
    fake,
    auxBus,
    calls,
    toolCtxOf,
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("C9 memory_manage and skill_health in a real chat turn", () => {
  test("both tools are offered and reach the node over the agent bus; the node's answer is the tool result", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        { id: "tc-mm", name: "memory_manage", input: { action: "edit", ref: "item:3f2a", text: "The owner's dog is called Bo." } },
        { id: "tc-sh", name: "skill_health", input: { action: "status", skill: "release-check" } },
      ],
      usage: { input_tokens: 100, output_tokens: 10 },
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done, I changed it."], usage: { input_tokens: 150, output_tokens: 6 } });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s-c9", turn_id: "t-1", text: "change item 3f2a: my dog is called Bo" });
    assert.equal(res.stop_reason, "end");

    // offered to the model in the memory toolset
    const offered = ((h.fake.upstreamRequests[0]!.parsedBody!.tools ?? []) as Array<{ name: string }>).map((t) => t.name);
    assert.ok(offered.includes("memory_manage"), `memory_manage offered: ${offered.join(", ")}`);
    assert.ok(offered.includes("skill_health"), `skill_health offered: ${offered.join(", ")}`);

    // each call went over the bus once, with the turn's session
    const mm = h.calls.filter((c) => c.method === "memory.manage");
    const sh = h.calls.filter((c) => c.method === "skill.health");
    assert.equal(mm.length, 1, JSON.stringify(h.calls));
    assert.equal(sh.length, 1, JSON.stringify(h.calls));
    assert.deepEqual(mm[0]!.params, { action: "edit", ref: "item:3f2a", text: "The owner's dog is called Bo.", session_id: "s-c9" });
    assert.deepEqual(sh[0]!.params, { action: "status", skill: "release-check", session_id: "s-c9" });

    // the node's answers are what the model reads next (not E_UNAVAILABLE)
    const next = JSON.stringify(h.fake.upstreamRequests[1]!.parsedBody!.messages);
    assert.ok(next.includes("Changed item:3f2a to: The owner's dog is called Bo."), next);
    assert.ok(next.includes("release-check works; last run worked."), next);
    assert.ok(!next.includes("E_UNAVAILABLE") && !next.includes("cannot reach"), next);
    console.log(`MEMEVAL c9_turn_bus_calls=${h.calls.length}`);
  });

  test("a tool's busRequest passes only memory.manage, skill.health and fleet.take_work", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Hello."], usage: { input_tokens: 90, output_tokens: 2 } });
    await h.auxBus.call("turn.run", { session_id: "s-c9b", turn_id: "t-1", text: "hello there" });
    const core = h.toolCtxOf("s-c9b")?.core;
    assert.equal(typeof core?.busRequest, "function", "the runtime sets ToolCore.busRequest");
    assert.deepEqual([...TOOL_BUS_METHODS].sort(), ["fleet.take_work", "memory.manage", "skill.health"]);
    for (const m of ["turn.run", "owner.profile", "exec_approval.notice", "cleanup.clean"]) {
      await assert.rejects(core!.busRequest!(m, {}), (e: { code?: string }) => e.code === "E_FORBIDDEN", m);
    }
    assert.deepEqual(h.calls, [], "a refused method never reaches the node");
    const r = (await core!.busRequest!("memory.manage", { action: "list" })) as { text?: string };
    assert.match(String(r.text), /^Changed/);
    assert.equal(h.calls.length, 1);
    const params = { session_id: "s-c9b", machine: "effibit01", instruction: "open it" };
    assert.deepEqual(await core!.busRequest!("fleet.take_work", params), { done: true, ok: true, text: "Done on effibit01." });
    assert.deepEqual(h.calls[1], { method: "fleet.take_work", params });
  });
});
