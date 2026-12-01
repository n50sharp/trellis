// R87 (v0.11.2, Testrun 7): with no image-reading model the agent was told "no model" and still looked about 35 times.
// The first vision answer in a turn is clear and final, the 2nd and 3rd are short with no model call, the loop counts
// them, and after the 3rd any further vision call is blocked (the gate the caps use) so the turn moves on or ends.
// A machine WITH a vision model is unchanged. Real runtime and fake core/upstream.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import { NO_VISION_AGAIN_MESSAGE, NO_VISION_FIRST_MESSAGE } from "../../tools/src/vision.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

const NO_IMAGE_CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  },
];

const VISION_CATALOG: CatalogModel[] = [{ ...NO_IMAGE_CATALOG[0]!, capabilities: ["tools", "vision"] }];

function profileWith(): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "vision"],
    learning: { review: false, curator: false }, // the post-turn review would use up scripted model steps
    caps: { turns: 20, tool_calls: 40, input_tokens: 1_000_000, wall_s: 600 },
  };
}

async function createHarness(catalog: CatalogModel[]) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r87v-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-r87v-state-"));
  writeFileSync(join(workspace, "shot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const profile = profileWith();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home: stateDir,
    stateDir,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
  });
  return {
    fake,
    auxBus,
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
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


const look = (n: number) => ({ type: "anthropic_tool_calls" as const, calls: [{ id: `tc-${n}`, name: "vision_analyze", input: { image: "shot.png", question: `look ${n}` } }] });

/** The tool_result text the model was sent for each tool call id, read from the last request that carried them. */
function toolResultTexts(h: Awaited<ReturnType<typeof createHarness>>, ids: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const req of h.fake.upstreamRequests) {
    const msgs = ((req.parsedBody as { messages?: Array<{ content?: unknown }> } | undefined)?.messages ?? []) as Array<{ content?: unknown }>;
    for (const m of msgs) {
      if (!Array.isArray(m.content)) continue;
      for (const c of m.content as Array<{ type?: string; tool_use_id?: string; content?: unknown }>) {
        if (c.type === "tool_result" && c.tool_use_id && ids.includes(c.tool_use_id)) {
          out[c.tool_use_id] = typeof c.content === "string" ? c.content : JSON.stringify(c.content);
        }
      }
    }
  }
  return out;
}

describe("R87: no image-reading model", () => {
  test("1st answer is the full message, 2nd and 3rd the short one, the 4th call is blocked; the turn then ends normally", async () => {
    const h = await createHarness(NO_IMAGE_CATALOG);
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 4; i++) h.fake.enqueueStep(look(i));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["No image model here; I will use page text."] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v1", turn_id: "t-v1", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const r = toolResultTexts(h, ["tc-1", "tc-2", "tc-3", "tc-4"]);
    assert.ok(r["tc-1"]!.includes(NO_VISION_FIRST_MESSAGE), r["tc-1"]);
    assert.ok(r["tc-2"]!.includes(NO_VISION_AGAIN_MESSAGE) && !r["tc-2"]!.includes("Do not take more"), r["tc-2"]);
    assert.ok(r["tc-3"]!.includes(NO_VISION_AGAIN_MESSAGE), r["tc-3"]);
    assert.match(r["tc-4"]!, /vision/i);
    assert.ok(!r["tc-4"]!.includes(NO_VISION_AGAIN_MESSAGE), "the 4th is blocked at the gate, not answered by the tool");
    // The vision tool never reached a model: only the 5 chat requests were made.
    assert.equal(h.fake.upstreamRequests.length, 5);
  });

  test("a model that keeps looking anyway is stopped: the turn ends with one plain line for the owner", async () => {
    const h = await createHarness(NO_IMAGE_CATALOG);
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 12; i++) h.fake.enqueueStep(look(i));
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v2", turn_id: "t-v2", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    // 3 answered + 2 blocked looks = 5 model requests, not 12.
    assert.ok(h.fake.upstreamRequests.length <= 6, `model was asked ${h.fake.upstreamRequests.length} times`);
    const lines = JSON.stringify(h.fake.ledgerEvents).match(/No model on this machine can read images, so I stopped looking/g) ?? [];
    assert.ok(lines.length >= 1, "the owner gets a plain line");
  });

  test("the count is per turn: the next turn gets the full message again", async () => {
    const h = await createHarness(NO_IMAGE_CATALOG);
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 4; i++) h.fake.enqueueStep(look(i));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.auxBus.call("turn.run", { session_id: "s-v3", turn_id: "t-v3a", text: "look" });
    h.fake.enqueueStep(look(11));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok again"] });
    await h.auxBus.call("turn.run", { session_id: "s-v3", turn_id: "t-v3b", text: "look again" });
    const r = toolResultTexts(h, ["tc-11"]);
    assert.ok(r["tc-11"]!.includes(NO_VISION_FIRST_MESSAGE), r["tc-11"]);
  });

  test("a machine WITH a vision model is unchanged: five looks all reach the model backend and none is blocked or counted", async () => {
    const h = await createHarness(VISION_CATALOG);
    cleanups.push(() => h.cleanup());
    for (let i = 1; i <= 5; i++) {
      h.fake.enqueueStep(look(i));
      // The vision backend's own request to the model. The fake upstream only streams, so the backend answers E_UPSTREAM:
      // good enough to show the call went to the model (not answered by the no-model path, not blocked by the gate).
      h.fake.enqueueStep({ type: "anthropic_text", chunks: [`picture ${i}`] });
    }
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["all looked at"] });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-v4", turn_id: "t-v4", text: "look at the screen" })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
    const r = toolResultTexts(h, ["tc-1", "tc-2", "tc-3", "tc-4", "tc-5"]);
    for (let i = 1; i <= 5; i++) {
      assert.match(r[`tc-${i}`]!, /vision model sent no JSON/);
      assert.ok(!r[`tc-${i}`]!.includes("no image model") && !r[`tc-${i}`]!.includes("No model on this machine"), r[`tc-${i}`]);
    }
    assert.equal(h.fake.upstreamRequests.length, 11); // 6 chat requests + 5 vision-model requests
  });
});
