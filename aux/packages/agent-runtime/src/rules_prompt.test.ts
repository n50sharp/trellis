// R31: the default rules are in the system prompt of every agent kind (frozen prefix, right after the persona).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { ensureRulesFile } from "./default_rules.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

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

async function systemPromptFor(role: string, persona: string, state: (dir: string) => void, profileRules?: string): Promise<string> {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r31-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-r31-home-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-r31-state-"));
  state(stateDir);
  const profile: AgentProfile = {
    persona,
    ...(profileRules !== undefined ? { rules: profileRules } : {}),
    role,
    model: "claude-test",
    toolsets: ["files"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, stateDir, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "hi" });
    const sys = fake.upstreamRequests[0]!.parsedBody!.system as unknown;
    return typeof sys === "string" ? sys : JSON.stringify(sys);
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home, stateDir]) rmSync(d, { recursive: true, force: true });
  }
}

for (const [kind, persona, role] of [
  ["overlord", "You are the overlord.", "overlord"],
  ["overlord-assist", "You are the assistant.", "assistant"],
  ["worker", "You are a worker.", "worker"],
  ["missioner", "You are the missioner on a minion.", "missioner"],
  ["browser side panel chat", "You are the side panel agent.", "assistant"],
] as const) {
  test(`${kind}: rules sit right after the persona, name from Welcome`, async () => {
    const sys = await systemPromptFor(role, persona, (d) => {
      ensureRulesFile(d);
      writeFileSync(join(d, "welcome.json"), JSON.stringify({ name: "Ada" }));
    });
    const p = sys.indexOf(persona);
    const r = sys.indexOf("Least attention, most value");
    assert.ok(p >= 0 && r > p, "rules come after the persona");
    assert.ok(r < sys.indexOf(`Role: ${role}`), "rules come before the role line");
    assert.match(sys, /Start every reply with your name: \\"Ada: \\"/);
    assert.ok(!sys.includes("{{name}}"));
    // R160: the standing rule to use learned skills is in the prompt of every agent kind
    assert.match(sys, /5\. Use learned skills: before you work a page or app step/);
    assert.match(sys, /Always say in the chat which skill you used, or that none fit\./);
    // R169: the built-in never-fabricate rule is in the prompt of every agent kind, once
    assert.match(sys, /Never fabricate \(built in, always on\)/);
    assert.equal(sys.split("Never fabricate").length - 1, 1);
  });
}

test("no Welcome name: Kheira; owner edit wins; empty file = no rules", async () => {
  assert.match(await systemPromptFor("worker", "P1.", (d) => ensureRulesFile(d)), /Start every reply with your name: \\"Kheira: \\"/);
  const edited = await systemPromptFor("worker", "P2.", (d) => {
    ensureRulesFile(d);
    writeFileSync(join(d, "rules.md"), "Owner rule for {{name}}.");
  });
  assert.match(edited, /Owner rule for Kheira\./);
  assert.ok(!edited.includes("Least attention"));
  const none = await systemPromptFor("worker", "P3.", (d) => {
    ensureRulesFile(d);
    writeFileSync(join(d, "rules.md"), "");
  });
  assert.ok(!none.includes("Least attention") && none.includes("P3."));
});

test("rules delivered in the bus.hello profile win over the state dir (the agent user cannot read <state>)", async () => {
  const sys = await systemPromptFor("worker", "P4.", (d) => writeFileSync(join(d, "rules.md"), "State copy."), "Node rule: Ada: ");
  assert.match(sys, /Node rule: Ada: /);
  assert.ok(!sys.includes("State copy.") && !sys.includes("Least attention"));
  const none = await systemPromptFor("worker", "P5.", (d) => ensureRulesFile(d), "");
  assert.ok(!none.includes("Least attention") && none.includes("P5."));
});

test("R169: every agent kind keeps Never fabricate and rule 5 when rules.md is edited, emptied, or the profile rules are empty/custom", async () => {
  for (const role of ["overlord", "assistant", "worker", "missioner"]) {
    const edited = await systemPromptFor(role, "PE.", (d) => writeFileSync(join(d, "rules.md"), "Owner rule."));
    assert.match(edited, /Owner rule\./);
    assert.match(edited, /Never fabricate \(built in, always on\)/);
    assert.match(edited, /Use learned skills/);
    assert.match(await systemPromptFor(role, "PF.", (d) => writeFileSync(join(d, "rules.md"), ""), ""), /Never fabricate/);
    const custom = await systemPromptFor(role, "PG.", () => {}, "Node rule: Ada: ");
    assert.match(custom, /Node rule: Ada: /);
    assert.equal(custom.split("Never fabricate").length - 1, 1);
  }
});
