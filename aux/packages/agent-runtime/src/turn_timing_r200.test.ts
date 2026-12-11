// R200 F1: AgentRuntime turn.run result and turn_end event timing tests.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import type { PaneToolHost, PaneView } from "../../tools/src/pane.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  {
    id: "claude-timing-test",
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
  model: "claude-timing-test",
  toolsets: ["files"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
};

interface TimingPayload {
  pre_ms?: number;
  recall_ms?: number;
  model_ms?: number[];
  tools_ms?: number;
  ledger_ms?: number;
  total_ms?: number;
}

function assertValidTiming(timing: TimingPayload | undefined, label: string): void {
  assert.ok(timing, `expected ${label} timing object`);
  assert.equal(typeof timing.pre_ms, "number", `${label}.pre_ms`);
  assert.ok((timing.pre_ms ?? -1) >= 0, `${label}.pre_ms >= 0`);
  assert.equal(typeof timing.recall_ms, "number", `${label}.recall_ms`);
  assert.ok((timing.recall_ms ?? -1) >= 0, `${label}.recall_ms >= 0`);
  assert.ok(Array.isArray(timing.model_ms), `${label}.model_ms is array`);
  assert.equal(typeof timing.model_ms[0], "number", `${label}.model_ms[0]`);
  assert.ok((timing.model_ms[0] ?? -1) >= 0, `${label}.model_ms[0] >= 0`);
  assert.equal(typeof timing.total_ms, "number", `${label}.total_ms`);
  assert.ok((timing.total_ms ?? -1) >= 0, `${label}.total_ms >= 0`);
}

test("R200 F1: turn.run returns timing and turn_end bus event includes data.timing", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "trellis-turn-timing-r200-"));
  const workspace = join(dir, "ws");

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-timing" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([
    fake.attachBus("overlord", "timing-launch"),
    connectBus(fake.coreEndpoint),
  ]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "timing-launch", version: "0.0.0" });

  fake.setRpcHandler(async (method) => {
    if (method === "memory.recall") {
      return { hits: [] };
    }
    return RPC_UNHANDLED;
  });

  const runtime = new AgentRuntime({
    agentId: "overlord",
    workspace,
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
    chunks: ["Done."],
    usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    delayMs: 0,
  });

  const result = (await auxBus.call("turn.run", {
    session_id: "s-timing-r200",
    turn_id: "t-timing-r200",
    text: "Please summarize the current status of the workspace and report back.",
  })) as { timing?: TimingPayload };

  assertValidTiming(result?.timing, "turn.run result");

  const turnEnd = auxBus.notifications.find(
    (n) => n.method === "event" && n.params.turn_id === "t-timing-r200" && n.params.type === "turn_end",
  );
  assert.ok(turnEnd, "expected turn_end notification on auxBus");
  const eventData = turnEnd.params.data as { timing?: TimingPayload } | undefined;
  assertValidTiming(eventData?.timing, "turn_end event data");
});

// R200 F2 (docs/ux/v112/r200-chat-speed.md section 3, card F2): the learned-skills note of the owner's pane has a 300 ms limit; a pane
// list that hangs leaves the note out and the turn goes on.
test("R200 F2: a slow pane list does not hold the turn: ownerAppSkillsNote gives up after 300 ms", async (t) => {
  delete process.env.TRELLIS_SHARED_SKILLS_DIR;
  const dir = mkdtempSync(join(tmpdir(), "trellis-turn-skillsnote-r200-"));
  const workspace = join(dir, "ws");
  const home = join(dir, "home");
  const skillDir = join(home, "skills", "fly-there");
  mkdirSync(skillDir, { recursive: true });
  writeFileSync(
    join(skillDir, "SKILL.md"),
    ["---", "name: fly-there", 'description: "Learned by watching the owner."', "version: 0.1.0", "learned: true", 'app_name: "app.example"', 'spoken_name: "Fly there"', "app_origins:", '  - "https://app.example"', "---", "", "# app.example: Fly there", "", "Test run: working. Checked on 2026-12-01.", "", "## Steps", "", "1. Click button \"Go\"", ""].join("\n"),
  );
  const pane: PaneView = { pane_id: "p1", app: "app.example", url: "https://app.example/map", in_canvas: "main", source: "owner_open_app", lease: { state: "agent", holder: "a" } };
  let listed = 0;
  const paneHost: PaneToolHost = {
    open: async () => {
      throw new Error("not used");
    },
    snapshot: async () => ({ text: "page", url: "https://app.example/map" }),
    act: async () => ({ ok: true, step: 1, kind: "click", summary: "did" }),
    yieldLease: async () => ({ state: "paused", holder: "a" }),
    canvasShow: async (paneId, _agentId, canvas) => ({ pane_id: paneId, canvas }),
    list: () => {
      listed += 1;
      return new Promise<PaneView[]>((r) => setTimeout(() => r([pane]), 2000));
    },
  };

  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-timing" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord", "skillsnote-launch"), connectBus(fake.coreEndpoint)]);
  const profile: AgentProfile = { ...PROFILE, toolsets: ["files", "pane"], learning: { review: false, curator: false } };
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord", launch_id: "skillsnote-launch", version: "0.0.0" });
  fake.setRpcHandler(async (method) => (method === "memory.recall" ? { hits: [] } : RPC_UNHANDLED));
  const runtime = new AgentRuntime({ agentId: "overlord", workspace, home, stateDir: home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, paneHost, retryBackoffsMs: [10, 20] });
  t.after(async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });
  fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."], usage: { input_tokens: 100, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }, delayMs: 0 });

  const result = (await auxBus.call("turn.run", { session_id: "s-skillsnote-r200", turn_id: "t-skillsnote-r200", text: "fly to Paris" })) as { stop_reason?: string; timing?: TimingPayload };
  assert.equal(result.stop_reason, "end");
  assert.ok(listed >= 1, "the pane list was asked (a learned skill exists)");
  const pre = result.timing?.pre_ms ?? -1;
  t.diagnostic(`pre_ms with a 2 s pane list: ${pre} ms`);
  assert.ok(pre >= 0 && pre < 1500, `the turn waited ${pre} ms before the model call (limit 300 ms for the learned-skills note)`);
});
