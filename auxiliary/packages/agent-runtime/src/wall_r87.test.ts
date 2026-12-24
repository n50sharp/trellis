// turn.run takes an optional wall_s. A mission task sizes it to its steps (about 10 min per step), so a
// 5-step task is no longer stopped at the agent's flat 600 s. Without wall_s the profile's caps.wall_s still applies,
// and a delegated child follows the parent turn's effective wall, not the profile's.
// Real runtime and fake core/upstream; Date.now is moved forward (a fake clock) so no test waits ten minutes.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, mock, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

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

function profileWith(wall_s: number): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "delegate"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s },
  };
}

async function createHarness(wall_s: number) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r87-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-r87-state-"));
  writeFileSync(join(workspace, "f.txt"), "hello", "utf8");
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const profile = profileWith(wall_s);
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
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
  mock.restoreAll();
  while (cleanups.length > 0) await cleanups.pop()!();
});

/** Fake clock: Date.now() reads the real time plus an offset the test moves forward. */
function fakeClock() {
  const real = Date.now.bind(Date);
  let offsetMs = 0;
  mock.method(Date, "now", () => real() + offsetMs);
  return {
    advance(seconds: number) {
      offsetMs += seconds * 1000;
    },
  };
}

/**
 * The model asks for read_file; the clock jumps `jumpS` seconds at the moment the fake upstream has the first model request.
 * The turn has taken its start time by then, and the fake sends nothing back before the step function returns, so the tool
 * call is always still to come, however slow the machine is.
 */
async function toolTurn(wall_s: number, params: { wall_s?: number }, jumpS: number): Promise<TurnRunResult> {
  const h = await createHarness(wall_s);
  cleanups.push(() => h.cleanup());
  const clock = fakeClock();
  const asked = Promise.withResolvers<void>();
  h.fake.enqueueStep(() => {
    clock.advance(jumpS);
    asked.resolve();
    return { type: "anthropic_tool_calls", calls: [{ id: "tc-1", name: "read_file", input: { path: "f.txt" } }] };
  });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"] });
  const run = h.auxBus.call("turn.run", { session_id: "s-1", turn_id: "t-1", text: "read it", ...params }) as Promise<TurnRunResult>;
  const timer = setTimeout(() => asked.reject(new Error("the fake upstream got no model request within 10 s")), 10_000);
  try {
    // The turn itself is in the race too: when it fails before it asks the model, that error is the one shown.
    await Promise.race([asked.promise, run]);
  } finally {
    clearTimeout(timer);
  }
  return run;
}

describe("R87: turn.run wall_s", () => {
  test("a turn with wall_s 1800 is not stopped at 700 s (the profile says 600) and is stopped at 1900 s", async () => {
    const ok = await toolTurn(600, { wall_s: 1800 }, 700);
    assert.equal(ok.stop_reason, "end");
    mock.restoreAll();
    while (cleanups.length > 0) await cleanups.pop()!();
    const stopped = await toolTurn(600, { wall_s: 1800 }, 1900);
    assert.equal(stopped.stop_reason, "wall_cap");
  });

  test("without wall_s the profile's cap applies (stopped at 700 s when the profile says 600)", async () => {
    const stopped = await toolTurn(600, {}, 700);
    assert.equal(stopped.stop_reason, "wall_cap");
    mock.restoreAll();
    while (cleanups.length > 0) await cleanups.pop()!();
    const ok = await toolTurn(600, {}, 500);
    assert.equal(ok.stop_reason, "end");
  });

  test("a real timer stops a streaming turn at wall_s even when the profile allows more", async () => {
    const h = await createHarness(60);
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["a", "b", "c", "d", "e"], delayMs: 50 });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-2", turn_id: "t-1", text: "slow", wall_s: 0.05 })) as TurnRunResult;
    assert.equal(res.stop_reason, "wall_cap");
  });

  test("a real timer lets a streaming turn run past the profile's small cap when wall_s is larger", async () => {
    const h = await createHarness(0.05);
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["a", "b", "c", "d", "e"], delayMs: 50 });
    const res = (await h.auxBus.call("turn.run", { session_id: "s-3", turn_id: "t-1", text: "slow", wall_s: 30 })) as TurnRunResult;
    assert.equal(res.stop_reason, "end");
  });
});

describe("R87: a delegate child respects the parent turn's effective wall", () => {
  async function delegateTurn(params: { wall_s?: number }, jumpS: number): Promise<TurnRunResult> {
    const h = await createHarness(600);
    cleanups.push(() => h.cleanup());
    const clock = fakeClock();
    // Parent asks for one child; the child reads a file after a short delay; the parent then answers.
    h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-d", name: "delegate_task", input: { goal: "Read the file" } }] });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-c", name: "read_file", input: { path: "f.txt" } }],
      delayMs: 200,
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["child done"] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["parent done"] });
    const run = h.auxBus.call("turn.run", { session_id: "s-d", turn_id: "t-d", text: "delegate", ...params }) as Promise<TurnRunResult>;
    // Once the child has started, the turn "has run" jumpS seconds.
    const deadline = Date.now() + 3000;
    while (h.fake.ledgerEvents.filter((e) => e.kind === "delegate_start" && e.turn_id === "t-d").length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 5));
    }
    clock.advance(jumpS);
    return run;
  }

  test("wall_s 1800 lets the child work at 700 s; without wall_s the profile's 600 s stops it", async () => {
    const ok = await delegateTurn({ wall_s: 1800 }, 700);
    assert.equal(ok.stop_reason, "end");
    mock.restoreAll();
    while (cleanups.length > 0) await cleanups.pop()!();
    const stopped = await delegateTurn({}, 700);
    assert.equal(stopped.stop_reason, "wall_cap");
  });

  test("wall_s 1800 still stops the child at 1900 s", async () => {
    const stopped = await delegateTurn({ wall_s: 1800 }, 1900);
    assert.equal(stopped.stop_reason, "wall_cap");
  });
});
