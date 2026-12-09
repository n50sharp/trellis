// v1.1.0 C18 H1 (R189, Cheng 9 Dec: "No need to set token limit for the helpers"): a task helper (delegate_task child)
// has no token cap, and its tokens do not count toward the parent turn's input cap. They are still recorded as `usage`
// events with lane "delegate" and are part of the turn's reported usage. The wall, turn and tool-call caps stay
// (delegate.test.ts covers the tool-call cap).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
];
/** An explicit owner value is used as written (model_table.ts effectiveTurnInputCap); an owner chat turn gets 3x. */
const INPUT_CAP = 10_000;

async function harness() {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-h1-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-h1-state-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const profile: AgentProfile = { persona: "test", role: "worker", model: "claude-test", toolsets: ["files", "delegate"], caps: { turns: 10, tool_calls: 20, input_tokens: INPUT_CAP, wall_s: 60 } };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home: stateDir, stateDir, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog });
  return {
    fake,
    auxBus,
    async cleanup() {
      await runtime.close();
      bus.close();
      auxBus.close();
      await core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(stateDir, { recursive: true, force: true });
    },
  };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("H1: no token cap for task helpers", () => {
  test("a delegated child using 10x the parent input cap finishes and the parent turn is not cut by token_cap", async () => {
    const h = await harness();
    cleanups.push(() => h.cleanup());
    const childInput = 10 * 3 * INPUT_CAP; // 10x even the carried-on owner-chat cap
    h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-d", name: "delegate_task", input: { goal: "Read a lot" } }], usage: { input_tokens: 100, output_tokens: 10 } });
    // the child works through two model calls, each far over the parent's cap
    h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-c1", name: "read_file", input: { path: "notes.txt" } }], usage: { input_tokens: childInput / 2, output_tokens: 10 } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Child read everything."], usage: { input_tokens: childInput / 2, output_tokens: 10 } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Parent done."], usage: { input_tokens: 200, output_tokens: 10 } });

    const res = (await h.auxBus.call("turn.run", { session_id: "s-h1", turn_id: "t-h1", text: "Delegate a big read" })) as TurnRunResult;

    assert.equal(res.stop_reason, "end", "the parent turn is not cut by the child's tokens");
    assert.equal(h.fake.upstreamRequests.length, 4, "the child made both calls and the parent answered");
    const end = h.fake.ledgerEvents.find((e) => e.kind === "delegate_end" && e.turn_id === "t-h1");
    assert.equal((end?.payload as { status?: string }).status, "ok", "the child finished (no token_cap end)");
    assert.equal((end?.payload as { turns_used?: number }).turns_used, 2);
    const childUsage = h.fake.ledgerEvents.filter((e) => e.kind === "usage" && (e.payload as { lane?: string }).lane === "delegate");
    assert.equal(childUsage.length, 2, "each child call is still a usage event on lane delegate");
    assert.equal(childUsage.reduce((n, e) => n + ((e.payload as { input?: number }).input ?? 0), 0), childInput);
    assert.ok(res.usage.input >= childInput, "the child's tokens are still part of the turn's reported usage");
    assert.ok(!h.fake.ledgerEvents.some((e) => JSON.stringify(e.payload ?? "").includes("token_cap")), "no token_cap anywhere");
  });
});
