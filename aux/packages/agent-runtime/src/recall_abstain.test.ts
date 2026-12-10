// Card D4: when memory.recall returns no hits, the turn injects nothing and makes only one model call.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  {
    id: "claude-d4",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];

const PROFILE: AgentProfile = {
  persona: "You are a concise assistant.",
  role: "worker",
  model: "claude-d4",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
};

test("runTurn: when memory.recall returns no hits, the turn injects nothing and makes only one model call", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-d4-loop-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "d4-launch"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "d4-launch", version: "0.0.0" });

  auxBus.onRequest((method) => {
    if (method === "memory.recall") {
      return { hits: [] };
    }
    throw Object.assign(new Error(`unexpected ${method}`), { code: "E_NOT_FOUND" });
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace: join(dir, "ws"),
    home: mkdtempSync(join(dir, "home-")),
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: PROFILE,
    catalog: CATALOG,
    retryBackoffsMs: [10, 20],
  });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  fake.enqueueStep({
    type: "anthropic_text",
    chunks: ["I don't have that stored."],
    usage: { input_tokens: 100, output_tokens: 8, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    delayMs: 0,
  });

  await auxBus.call("turn.run", {
    session_id: "d4-s1",
    turn_id: "d4-t-1",
    text: "What is the Wi-Fi password for the Tokyo office?",
  });

  assert.equal(fake.upstreamRequests.length, 1);
  const body = fake.upstreamRequests[0]!.body;
  assert.equal(body.includes("(memory "), false);
  assert.equal(body.includes("(past episode "), false);
});
