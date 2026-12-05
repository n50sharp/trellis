// D108i step 3 (R125 review note): caps.turns and caps.input_tokens stretch to 3x for an owner's long task, like
// caps.tool_calls. Unattended turns (fleet, cron, mission) keep 1x. Real AgentRuntime over the fake sockets.

import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, type FakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

delete process.env.TRELLIS_SHARED_SKILLS_DIR;

const TIMEOUT = { timeout: 120_000 };

const CATALOG: CatalogModel[] = [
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

async function harness(t: TestContext, caps: NonNullable<AgentProfile["caps"]>) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d108i-caps-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-d108i-caps-home-"));
  const fake = await startFakeCoreAndUpstream();
  const profile: AgentProfile = {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files"],
    caps,
    learning: { review: false, curator: false },
  };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, stateDir: home, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });
  const run = (extra: Record<string, unknown> = {}) => auxBus.call<TurnRunResult>("turn.run", { session_id: "s-caps", turn_id: "t1", text: "a long task", ...extra });
  return { workspace, fake, run };
}

/** `n` model replies with one tool call each (usage: 100 input tokens per call), then a text answer. */
function script(fake: FakeCoreAndUpstream, n: number): void {
  for (let i = 1; i <= n; i++) {
    fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `f${i}.txt`, content: "x" } }] });
  }
  fake.enqueueStep({ type: "anthropic_text", chunks: ["All done"] });
}

const guardDetails = (fake: FakeCoreAndUpstream) => fake.ledgerEvents.filter((e) => e.kind === "guard_notice").map((e) => (e.payload as { detail?: string }).detail ?? "");

test("D108i: a 120-step owner task under turns 50, tool_calls 50 and an input cap below its use ends normally", TIMEOUT, async (t) => {
  // 121 model calls x 100 input tokens = 12,100: above 1x (6,000), below 3x (18,000)
  const h = await harness(t, { turns: 50, tool_calls: 50, input_tokens: 6_000, wall_s: 300 });
  script(h.fake, 120);
  const res = await h.run();
  assert.equal(res.stop_reason, "end", guardDetails(h.fake).join("; "));
  assert.equal(h.fake.upstreamRequests.length, 121);
  assert.ok(existsSync(join(h.workspace, "f120.txt")));
  assert.ok(res.usage.input > 6_000 && res.usage.input < 18_000, `used ${res.usage.input}`);
});

test("D108i: an owner turn still stops at 3x caps.turns", TIMEOUT, async (t) => {
  const h = await harness(t, { turns: 2, tool_calls: 50, input_tokens: 1_000_000, wall_s: 300 });
  script(h.fake, 8);
  assert.equal((await h.run()).stop_reason, "turn_cap");
  assert.equal(h.fake.upstreamRequests.length, 6);
});

test("D108i: an owner turn still stops at 3x caps.input_tokens", TIMEOUT, async (t) => {
  const h = await harness(t, { turns: 50, tool_calls: 50, input_tokens: 200, wall_s: 300 });
  script(h.fake, 8);
  assert.equal((await h.run()).stop_reason, "token_cap");
  assert.equal(h.fake.upstreamRequests.length, 6);
});

for (const [label, extra] of [
  ["fleet", { trigger: "fleet" }],
  ["cron", { trigger: "cron" }],
  ["mission", { mission: { mission_id: "m1", task_id: "k1" } }],
] as const) {
  test(`D108i: a ${label} turn keeps 1x caps.turns (guard, passes before the change)`, TIMEOUT, async (t) => {
    const h = await harness(t, { turns: 2, tool_calls: 50, input_tokens: 1_000_000, wall_s: 300 });
    script(h.fake, 4);
    assert.equal((await h.run(extra)).stop_reason, "turn_cap");
    assert.equal(h.fake.upstreamRequests.length, 2);
  });

  test(`D108i: a ${label} turn keeps 1x caps.input_tokens (guard, passes before the change)`, TIMEOUT, async (t) => {
    const h = await harness(t, { turns: 50, tool_calls: 50, input_tokens: 200, wall_s: 300 });
    script(h.fake, 4);
    assert.equal((await h.run(extra)).stop_reason, "token_cap");
    assert.equal(h.fake.upstreamRequests.length, 2);
  });
}
