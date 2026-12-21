// v1.4.0 cu17a: one model selection, no fallback, one model path. The runtime half, over a real AgentRuntime and the fake core:
// an agent whose model is not in models.toml does not start, and vision_analyze asks the model of the chat turn through the
// same client as the chat turn (the Claude bridge answers only text/event-stream, core/internal/egress/bridge.go).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

const model = (id: string, over: Partial<CatalogModel> = {}): CatalogModel => ({
  id, provider: "claude", api: "anthropic-messages", egress_profile: "claude", context_window: 200_000, max_output: 4096,
  cost: { input: 0, output: 0, cache_read: 0, cache_write: 0 }, capabilities: ["text", "tools"], ...over,
});
const FIRST = model("first-in-the-list");
const PICKED = model("claude-picked");

const profileOf = (id: string): AgentProfile => ({
  persona: "p", role: "worker", model: id, toolsets: ["files", "vision"], learning: { review: false, curator: false },
  caps: { turns: 20, tool_calls: 40, input_tokens: 1_000_000, wall_s: 60 },
});

async function start(t: TestContext, profile: AgentProfile, catalog: CatalogModel[], agentId = "overlord-plan") {
  const dir = mkdtempSync(join(tmpdir(), "trellis-cu17a-"));
  writeFileSync(join(dir, "shot.png"), PNG);
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus(agentId, "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog }));
  await bus.request("bus.hello", { agent: agentId, launch_id: "launch-1", version: "0.0.0" });
  let runtime: AgentRuntime | undefined;
  t.after(async () => {
    await runtime?.close();
    await bus.close();
    await auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  runtime = new AgentRuntime({ agentId, workspace: dir, home: dir, stateDir: dir, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog, retryBackoffsMs: [10] });
  return { fake, auxBus };
}

type Fake = Awaited<ReturnType<typeof startFakeCoreAndUpstream>>;
const askedModels = (fake: Fake) => fake.upstreamRequests.map((r) => (r.parsedBody as { model?: string }).model);
const toolResults = (fake: Fake): string[] => {
  const msgs = (fake.upstreamRequests.at(-1)!.parsedBody as { messages: Array<{ content: unknown }> }).messages;
  return msgs.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result").map((b) => JSON.stringify(b.content));
};
const look = { type: "anthropic_tool_calls" as const, calls: [{ id: "tc-1", name: "vision_analyze", input: { image: "shot.png", question: "what is it?" } }] };

test("cu17a: an agent whose model is not in models.toml does not start; the error names the agent and the model, no other model is used", async (t) => {
  await assert.rejects(
    () => start(t, profileOf("claude-gone"), [FIRST, PICKED]),
    (e: Error) => /overlord-plan/.test(e.message) && /claude-gone/.test(e.message) && /models\.toml/.test(e.message) && !e.message.includes(FIRST.id),
  );
});

test("cu17a: vision_analyze reads the Claude bridge's event-stream reply (the chat turn's client), with the agent's own model", async (t) => {
  const { fake, auxBus } = await start(t, profileOf(PICKED.id), [FIRST, PICKED]);
  fake.enqueueStep(look);
  fake.enqueueStep({ type: "anthropic_text", chunks: ["the word ", "Google"] });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["It says Google."] });
  const res = (await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "look" })) as TurnRunResult;
  assert.equal(res.stop_reason, "end");
  assert.match(toolResults(fake)[0]!, /the word Google/);
  assert.deepEqual(askedModels(fake), [PICKED.id, PICKED.id, PICKED.id]);
  // the picture call is in the ledger with the model that answered it, like every other model call
  const usage = fake.ledgerEvents.filter((e) => e.kind === "usage").map((e) => e.payload as { model: string; lane: string });
  assert.deepEqual(usage.filter((u) => u.lane === "vision").map((u) => u.model), [PICKED.id]);
});

test("cu17a: an openai-completions model reads a picture through the same client", async (t) => {
  const gpt = model("gpt-picked", { provider: "openai", egress_profile: "openai", api: "openai-completions" });
  const { fake, auxBus } = await start(t, profileOf(gpt.id), [FIRST, gpt]);
  fake.enqueueStep({ type: "openai_tool_calls", calls: [{ id: "tc-1", name: "vision_analyze", arguments: { image: "shot.png" } }] });
  fake.enqueueStep({ type: "openai_text", chunks: ["a blue ", "square"] });
  fake.enqueueStep({ type: "openai_text", chunks: ["done"] });
  await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "look" });
  assert.match(JSON.stringify(fake.upstreamRequests[1]!.parsedBody), /data:image\/png;base64,/);
  assert.match(JSON.stringify(fake.upstreamRequests[2]!.parsedBody), /a blue square/);
  assert.deepEqual(askedModels(fake), [gpt.id, gpt.id, gpt.id]);
});

test("cu17a: a model chosen for the chat session also looks at that session's pictures", async (t) => {
  const { fake, auxBus } = await start(t, profileOf(FIRST.id), [FIRST, PICKED]);
  await auxBus.call("model.set", { scope: "session", session_id: "s1", model: PICKED.id });
  fake.enqueueStep(look);
  fake.enqueueStep({ type: "anthropic_text", chunks: ["a dot"] });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["done"] });
  await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "look" });
  assert.deepEqual(askedModels(fake), [PICKED.id, PICKED.id, PICKED.id]);
});

test("cu17a: a model that refuses the picture is one plain error with the provider's words, and no other model is asked", async (t) => {
  const { fake, auxBus } = await start(t, profileOf(PICKED.id), [FIRST, PICKED]);
  fake.enqueueStep(look);
  fake.enqueueStep({ type: "http_error", status: 400, body: JSON.stringify({ error: { message: "image input is not supported by this model" } }) });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["I cannot look."] });
  await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "look" });
  assert.match(toolResults(fake)[0]!, /vision model claude-picked answered HTTP 400: image input is not supported by this model/);
  assert.deepEqual(askedModels(fake), [PICKED.id, PICKED.id, PICKED.id]);
});
