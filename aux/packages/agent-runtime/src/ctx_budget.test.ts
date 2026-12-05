// Card t_f786764d (v0.10.2 A1b; docs/harness-vs-hermes.md gap 2 + Addendum): B = 70% of the model's real window,
// a check before EVERY model call (mid-turn compaction), B recomputed on fallback, per-turn input cap scaling, and
// the context meter numbers. A live 1M-token request through the core egress is checked at release, not here.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const model = (id: string, context_window: number, max_output: number): CatalogModel => ({
  id,
  provider: "anthropic",
  api: "anthropic-messages",
  egress_profile: "anthropic",
  context_window,
  max_output,
  cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 },
  capabilities: ["tools"],
});

const CATALOG: CatalogModel[] = [
  model("big", 1_000_000, 64_000),
  model("small", 32_000, 1_000),
  model("mini", 10_000, 500),
  model("claude-compaction", 200_000, 4096),
  model("deepseek/deepseek-v4-flash-0731", 0, 0), // an old config without a window: the table says 1M
];

async function harness(profile: Partial<AgentProfile>, catalog: CatalogModel[] = CATALOG) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-a1b-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-a1b-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-a1b" });
  const full: AgentProfile = {
    persona: "You are a test agent.",
    role: "worker",
    model: "big",
    fallback: [],
    toolsets: ["files"],
    caps: { turns: 10, tool_calls: 40, wall_s: 60 },
    ...profile,
  };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: full, catalog }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [5, 5, 5],
  });
  const cleanup = async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  };
  const run = (turn: string, text = "go", session = "s1") =>
    auxBus.call<{ stop_reason: string }>("turn.run", { session_id: session, turn_id: turn, text });
  return { fake, runtime, run, cleanup, auxBus };
}

describe("A1b: context budget at 70% of the model's real window", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });

  test("meter numbers: B = 70% of (window - reply reserve), window and model, per model", async () => {
    const h = await harness({ model: "big" });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    assert.equal((await h.run("t1")).stop_reason, "end");
    const u = h.runtime.contextUsage("s1")!;
    assert.equal(u.model, "big");
    assert.equal(u.window, 1_000_000);
    assert.equal(u.budget, Math.floor(0.7 * (1_000_000 - 64_000)));
    assert.ok(u.used > 0 && u.used < u.budget);
    assert.equal(h.runtime.contextUsage("nope"), undefined);
  });

  test("an old config with no window takes the table's window (DeepSeek V4 Flash: 1M), not a typed 128k", async () => {
    const h = await harness({ model: "deepseek/deepseek-v4-flash-0731" });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.run("t1");
    const u = h.runtime.contextUsage("s1")!;
    assert.equal(u.window, 1_000_000);
    assert.ok(u.budget > 600_000, `budget ${u.budget}`);
  });

  test("a profile budget_cap can still lower B", async () => {
    const h = await harness({ model: "big", context: { budget_cap: 50_000 } });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.run("t1");
    assert.equal(h.runtime.contextUsage("s1")!.budget, 50_000);
  });

  test("preflight: the check runs before EVERY model call, so a turn compacts in the middle of its own tool loop", async () => {
    const h = await harness({
      model: "mini",
      context: { budget_cap: 1500, tail_floor: 100 },
      lanes: { compaction: { model: "claude-compaction", fallback: [] } },
      caps: { turns: 10, tool_calls: 40, input_tokens: 50_000_000, wall_s: 60 },
    });
    cleanups.push(h.cleanup);
    let mainCalls = 0;
    const order: string[] = [];
    for (let i = 0; i < 14; i++) {
      h.fake.enqueueStep((req) => {
        if (req.parsedBody?.model === "claude-compaction") {
          order.push("compaction");
          return {
            type: "anthropic_text",
            chunks: ["## Goal\nWrite files.\n## Decisions\nNone.\n## Open items\nNone.\n## Next actions\n- Continue"],
            usage: { input_tokens: 50, output_tokens: 20 },
          };
        }
        mainCalls++;
        order.push("main");
        if (mainCalls <= 4) {
          return {
            type: "anthropic_tool_calls",
            calls: [{ id: `tc-${mainCalls}`, name: "write_file", input: { path: `f${mainCalls}.txt`, content: `line ${mainCalls} `.repeat(500) } }],
          };
        }
        return { type: "anthropic_text", chunks: ["all written"] };
      });
    }
    const res = await h.run("t1", "write four files");
    assert.equal(res.stop_reason, "end");
    const firstCompaction = order.indexOf("compaction");
    assert.ok(firstCompaction > 0, `a compaction happened inside the turn: ${order.join(",")}`);
    assert.ok(order.slice(firstCompaction + 1).includes("main"), "model calls went on after the mid-turn compaction");
    const events = h.auxBus.notifications.filter((n) => n.method === "event" && n.params.type === "compaction");
    assert.ok(events.length >= 1);
  });

  test("fallback recomputes B for the model the turn fell back to", async () => {
    const h = await harness({ model: "big", fallback: ["small"] });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({
      type: "http_error",
      status: 404,
      body: { type: "error", error: { type: "not_found_error", message: "model not found" } },
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["from the small one"] });
    assert.equal((await h.run("t1")).stop_reason, "end");
    const u = h.runtime.contextUsage("s1")!;
    assert.equal(u.model, "small");
    assert.equal(u.window, 32_000);
    assert.equal(u.budget, Math.floor(0.7 * (32_000 - 1_000)), "B is the smaller model's, not the first model's");
  });

  test("per-turn input cap scales: 0.70 x window x model calls per turn, 3x for an owner turn (turns = 3, window 10k -> 21,000 x 3)", async () => {
    const h = await harness({ model: "mini", caps: { turns: 3, tool_calls: 40, wall_s: 60 } });
    cleanups.push(h.cleanup);
    for (let i = 1; i <= 3; i++) {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `f${i}.txt`, content: "x" } }],
        usage: { input_tokens: 22_000, output_tokens: 10 },
      });
    }
    // D108i: 22k, 44k, then 66k: over 3 x 21,000 only on the 3rd call.
    const res = await h.run("t1");
    assert.equal(res.stop_reason, "token_cap");
    const guard = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "guard_notice" && JSON.stringify(n.params).includes("input_tokens cap"));
    assert.ok(guard, "guard notice recorded");
    assert.match(JSON.stringify(guard!.params), /input_tokens cap \(63000\)/);
  });

  test("an explicit owner cap above the new default stays; the old 2,000,000 preset scales up with a 1M window", async () => {
    const h = await harness({ model: "mini", caps: { turns: 3, tool_calls: 40, input_tokens: 90_000, wall_s: 60 } });
    cleanups.push(h.cleanup);
    for (let i = 1; i <= 2; i++) {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `f${i}.txt`, content: "x" } }],
        usage: { input_tokens: 12_000, output_tokens: 10 },
      });
    }
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"], usage: { input_tokens: 12_000, output_tokens: 10 } });
    assert.equal((await h.run("t1")).stop_reason, "end", "36k used, under the owner's 90,000 (the scaled value would be 21,000)");

    const g = await harness({ model: "big", caps: { turns: 5, tool_calls: 40, input_tokens: 2_000_000, wall_s: 60 } });
    cleanups.push(g.cleanup);
    for (let i = 1; i <= 2; i++) {
      g.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `f${i}.txt`, content: "x" } }],
        usage: { input_tokens: 1_200_000, output_tokens: 10 },
      });
    }
    g.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"], usage: { input_tokens: 600_000, output_tokens: 10 } });
    assert.equal((await g.run("t1")).stop_reason, "end", "3.0M used: the old fixed 2,000,000 would have stopped it, the scaled cap is 0.7 x 1M x 5 = 3,500,000");
  });

  test("context meter feed: the runtime publishes a context_usage bus event at each turn start (used/budget/window/model)", async () => {
    const h = await harness({ model: "big" });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.run("t1");
    const evs = h.auxBus.notifications.filter((n) => n.method === "event" && n.params.type === "context_usage").map((n) => n.params);
    assert.ok(evs.length >= 1, "no context_usage event");
    const d = evs[0]!.data as { used: number; budget: number; window: number; model: string };
    assert.equal(d.model, "big");
    assert.equal(d.window, 1_000_000);
    assert.equal(d.budget, Math.floor(0.7 * (1_000_000 - 64_000)));
    assert.equal(typeof d.used, "number");
  });

  test("D5: a report after the model call carries the grown used, and the mission id when the turn works on a mission", async () => {
    const h = await harness({ model: "big" });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok, a reasonably long answer so the live view grows"] });
    await h.auxBus.call("turn.run", { session_id: "s-m", turn_id: "t1", text: "go", mission: { mission_id: "m-9", task_id: "task-1" } });
    const evs = h.auxBus.notifications.filter((n) => n.method === "event" && n.params.type === "context_usage").map((n) => n.params);
    assert.ok(evs.length >= 2, "one report before and one after the model call");
    const first = evs[0]!.data as { used: number; mission_id?: string };
    const last = evs[evs.length - 1]!.data as { used: number; mission_id?: string; model: string };
    assert.equal(last.mission_id, "m-9");
    assert.equal(evs[evs.length - 1]!.agent, "test-agent");
    assert.equal(evs[evs.length - 1]!.session_id, "s-m");
    assert.ok(last.used > first.used, `used grows after the call (${first.used} -> ${last.used})`);
  });

  test("D5: bus context.usage answers the default model with used 0 before any call, so the meter never has to guess", async () => {
    const h = await harness({ model: "big" });
    cleanups.push(h.cleanup);
    const u = await h.auxBus.call<{ used: number; budget: number; window: number; model: string }>("context.usage", {});
    assert.equal(u.used, 0);
    assert.equal(u.model, "big");
    assert.equal(u.window, 1_000_000);
    assert.equal(u.budget, Math.floor(0.7 * (1_000_000 - 64_000)));
  });
});
