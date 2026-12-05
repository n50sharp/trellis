// Tests for @trellis/agent-runtime (T026: specs/003-m1-agent-thinks/tasks.md).
// Covers: streaming text deltas, file write+read tool turn, parallel tool calls in call order,
// loop guard (3 identical calls -> guard_notice), ledger-first ordering, restart session rebuild from ledger.read,
// 429 retry + backoff, 401 rotate_credential hint, fallback on 404, compress on overflow, core error pass-through,
// turn/tool/token/wall caps, usage cost math (billed + estimated + cache split), model.set both scopes + per-turn override,
// no credential/authorization header reaching upstream, and child process main.ts lifecycle.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, type FakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const INJECTED_SECRET = "sk-ant-real-secret-99999";

const TEST_CATALOG: CatalogModel[] = [
  {
    id: "claude-test",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools", "reasoning"],
  },
  {
    id: "claude-fallback",
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 1, output: 5, cache_read: 0.1, cache_write: 1.25 },
    capabilities: ["tools"],
  },
  {
    id: "gpt-test",
    provider: "openai",
    api: "openai-completions",
    egress_profile: "openai",
    context_window: 128_000,
    max_output: 4096,
    cost: { input: 2, output: 8, cache_read: 0.5, cache_write: 0 },
    capabilities: ["tools"],
  },
];

function defaultProfile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    fallback: ["claude-fallback"],
    toolsets: ["files", "planning", "interaction"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
    ...overrides,
  };
}

async function createHarness(profileOverrides: Partial<AgentProfile> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-agent-ws-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: INJECTED_SECRET });
  const profile = defaultProfile(profileOverrides);

  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([
    fake.attachBus("test-agent", "launch-1"),
    connectBus(fake.coreEndpoint),
  ]);
  auxBus.onHello(() => ({ profile, catalog: TEST_CATALOG }));
  const helloRes = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
    agent: "test-agent",
    launch_id: "launch-1",
    version: "0.0.0",
  });

  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: helloRes.profile,
    catalog: helloRes.catalog,
    retryBackoffsMs: [20, 40, 80],
  });

  const cleanup = async () => {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    rmSync(workspace, { recursive: true, force: true });
  };

  return { workspace, fake, auxBus, core, bus, runtime, cleanup };
}

describe("@trellis/agent-runtime", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()!();
    }
  });

  test("streamed text arrives as several message_update events and no secret/auth header reaches upstream", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Hello ", "from ", "Trellis ", "runtime!"],
      usage: { input_tokens: 50, output_tokens: 12, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
    });

    const result = await h.auxBus.call<{ stop_reason: string; usage: { input: number; output: number } }>("turn.run", {
      session_id: "sess-stream",
      turn_id: "turn-1",
      text: "Say hello",
    });

    assert.equal(result.stop_reason, "end");
    const updates = h.auxBus.notifications.filter(
      (n) => n.method === "event" && n.params.type === "message_update",
    );
    assert.ok(updates.length >= 3, `expected >=3 message_update events, got ${updates.length}`);
    const joined = updates.map((u) => (u.params.data as { delta: string }).delta).join("");
    assert.equal(joined, "Hello from Trellis runtime!");

    // Check no credential header or placeholder key leaked from agent to core or upstream
    assert.equal(h.fake.egressRequests.length, 1);
    const egressHdrs = h.fake.egressRequests[0]!.headers;
    assert.equal(egressHdrs["x-trellis-purpose"], "model");
    for (const bad of ["authorization", "x-api-key", "api-key"]) {
      assert.equal(egressHdrs[bad], undefined, `${bad} sent from agent to core`);
    }
    const upReq = h.fake.upstreamRequests[0]!;
    assert.ok(!upReq.body.includes("trellis-core-injects-the-key"), "placeholder leaked in body");
    assert.equal(upReq.headers["x-api-key"], INJECTED_SECRET);
  });

  test("openai-completions adapter streams text and tool calls over core socket", async () => {
    const h = await createHarness({ model: "gpt-test" });
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "openai_text",
      chunks: ["OpenAI ", "chunk ", "stream."],
      usage: { prompt_tokens: 400, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 100 } },
    });

    const res = await h.auxBus.call<{ stop_reason: string; usage: { input: number; output: number; cache_read: number } }>(
      "turn.run",
      { session_id: "sess-oai", turn_id: "turn-1", text: "Hi OpenAI" },
    );
    assert.equal(res.stop_reason, "end");
    assert.equal(res.usage.input, 300);
    assert.equal(res.usage.cache_read, 100);
    assert.equal(res.usage.output, 20);
    const updates = h.auxBus.notifications.filter(
      (n) => n.method === "event" && n.params.type === "message_update",
    );
    assert.equal(updates.map((u) => (u.params.data as { delta: string }).delta).join(""), "OpenAI chunk stream.");
  });

  test("tool turn writes then reads a file inside workspace", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-write", name: "write_file", input: { path: "hello.txt", content: "world-123" } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-read", name: "read_file", input: { path: "hello.txt" } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Done reading hello.txt"],
    });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-tools",
      turn_id: "turn-1",
      text: "Write hello.txt then read it",
    });

    assert.equal(res.stop_reason, "end");
    assert.equal(readFileSync(join(h.workspace, "hello.txt"), "utf8"), "world-123");

    const toolStarts = h.auxBus.notifications.filter(
      (n) => n.method === "event" && n.params.type === "tool_execution_start",
    );
    assert.deepEqual(
      toolStarts.map((n) => (n.params.data as { tool: string }).tool),
      ["write_file", "read_file"],
    );
    // Verify the model saw the read_file output in request 3
    const req3Body = JSON.stringify(h.fake.upstreamRequests[2]!.parsedBody);
    assert.ok(req3Body.includes("world-123"));
  });

  test("two tool calls in one message execute in parallel and return results in call order", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // Pre-create two files so read_file (parallelSafe: true) runs concurrently
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-w1", name: "write_file", input: { path: "a.txt", content: "alpha" } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-w2", name: "write_file", input: { path: "b.txt", content: "beta" } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        { id: "tc-r1", name: "read_file", input: { path: "a.txt" } },
        { id: "tc-r2", name: "read_file", input: { path: "b.txt" } },
      ],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Both read"] });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-par",
      turn_id: "turn-1",
      text: "Read both",
    });
    assert.equal(res.stop_reason, "end");

    const toolResultEvents = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result");
    const lastTwo = toolResultEvents.slice(-2);
    // Note: tool_result message order in the LLM request must match call order (tc-r1 then tc-r2)
    const lastReqMessages = h.fake.upstreamRequests.at(-1)!.parsedBody!.messages as Array<{
      role: string;
      content: Array<{ type: string; tool_use_id?: string }>;
    }>;
    const toolResultMsg = lastReqMessages.filter((m) => m.role === "user").at(-1)!;
    const resultIds = toolResultMsg.content.filter((b) => b.type === "tool_result").map((b) => b.tool_use_id);
    assert.deepEqual(resultIds, ["tc-r1", "tc-r2"]);
    assert.equal(lastTwo.length, 2);
  });

  test("3 identical calls produce guard_notice and refuse the call", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    for (let i = 1; i <= 3; i++) {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: `tc-${i}`, name: "list_dir", input: { path: "." } }],
      });
    }
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Stopped spinning"] });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-loop",
      turn_id: "turn-1",
      text: "Spin",
    });
    assert.equal(res.stop_reason, "end");

    const guardLedger = h.fake.ledgerEvents.filter((e) => e.kind === "guard_notice");
    assert.equal(guardLedger.length, 1);
    assert.equal((guardLedger[0]!.payload as { kind: string }).kind, "loop");

    const guardBus = h.auxBus.notifications.filter(
      (n) => n.method === "event" && n.params.type === "guard_notice",
    );
    assert.equal(guardBus.length, 1);
    assert.equal(guardBus[0]!.params.ledger_event_id, guardLedger[0]!.event_id);
    assert.equal((guardBus[0]!.params.data as { kind: string }).kind, "loop");

    const thirdResult = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result")[2]!;
    assert.equal((thirdResult.payload as { ok: boolean }).ok, false);
  });

  test("ledger append happens BEFORE every matching bus event and ledger_event_id matches", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-1", name: "list_dir", input: { path: "." } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Final"],
    });

    await h.auxBus.call("turn.run", {
      session_id: "sess-order",
      turn_id: "turn-1",
      text: "Check order",
    });

    const busPairs: Array<[string, string]> = [
      ["tool_execution_start", "tool_call"],
      ["tool_execution_end", "tool_result"],
      ["message_end", "assistant_msg"],
    ];

    for (const [busType, ledgerKind] of busPairs) {
      const busIndices = h.fake.timeline
        .map((e, idx) => ({ e, idx }))
        .filter((x) => x.e.source === "bus" && x.e.kind === busType);
      assert.ok(busIndices.length >= 1, `expected bus event ${busType}`);
      for (const { e, idx } of busIndices) {
        assert.ok(e.event_id, `${busType} missing ledger_event_id`);
        const ledgerIdx = h.fake.timeline.findIndex(
          (l) => l.source === "ledger" && l.kind === ledgerKind && l.event_id === e.event_id,
        );
        assert.ok(ledgerIdx >= 0, `no matching ledger ${ledgerKind} for ${busType} (${e.event_id})`);
        assert.ok(
          ledgerIdx < idx,
          `ledger ${ledgerKind} (idx ${ledgerIdx}) must precede bus ${busType} (idx ${idx})`,
        );
      }
    }
  });

  test("restart rebuilds session history from ledger.read", async () => {
    const h1 = await createHarness();
    // Run turn 1 in process 1
    h1.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-1", name: "write_file", input: { path: "note.txt", content: "persisted-value" } }],
    });
    h1.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Saved note.txt"],
    });
    await h1.auxBus.call("turn.run", {
      session_id: "sess-resume",
      turn_id: "turn-1",
      text: "Remember persisted-value",
    });

    const savedEvents = [...h1.fake.ledgerEvents];
    const savedWorkspace = h1.workspace;
    // Close first runtime and fake, keeping workspace & ledger snapshot
    await h1.runtime.close();
    h1.bus.close();
    h1.auxBus.close();
    await h1.core.close();
    await h1.fake.close();

    // Start a brand-new fake core seeded with the ledger events + brand-new runtime
    const fake2 = await startFakeCoreAndUpstream({ initialLedger: savedEvents, injectedApiKey: INJECTED_SECRET });
    const profile = defaultProfile();
    const core2 = new CoreClient({ endpoint: fake2.coreEndpoint });
    await core2.hello();
    const [auxBus2, bus2] = await Promise.all([
      fake2.attachBus("test-agent", "launch-2"),
      connectBus(fake2.coreEndpoint),
    ]);
    auxBus2.onHello(() => ({ profile, catalog: TEST_CATALOG }));
    const hello2 = await bus2.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", {
      agent: "test-agent",
      launch_id: "launch-2",
      version: "0.0.0",
    });
    const runtime2 = new AgentRuntime({
      agentId: "test-agent",
      workspace: savedWorkspace,
      coreEndpoint: fake2.coreEndpoint,
      core: core2,
      bus: bus2,
      profile: hello2.profile,
      catalog: hello2.catalog,
    });
    cleanups.push(async () => {
      await runtime2.close();
      bus2.close();
      auxBus2.close();
      await core2.close();
      await fake2.close();
      rmSync(savedWorkspace, { recursive: true, force: true });
    });

    fake2.enqueueStep({ type: "anthropic_text", chunks: ["Yes, I saved note.txt"] });
    const res2 = await auxBus2.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-resume",
      turn_id: "turn-2",
      text: "What did you save?",
    });
    assert.equal(res2.stop_reason, "end");

    // Verify the model request after restart includes prior user_msg, tool_call, tool_result, assistant_msg
    const bodyStr = JSON.stringify(fake2.upstreamRequests[0]!.parsedBody);
    assert.ok(bodyStr.includes("Remember persisted-value"), "missing user_msg from prior session");
    assert.ok(bodyStr.includes("Saved note.txt"), "missing assistant_msg from prior session");
    assert.ok(bodyStr.includes("tc-1"), "missing tool_call/tool_result from prior session");
  });

  test("429 with retry-after is retried and then succeeds", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "http_error",
      status: 429,
      headers: { "retry-after": "1" },
      body: { type: "error", error: { type: "rate_limit_error", message: "rate limited" } },
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Recovered after 429"],
    });

    const t0 = performance.now();
    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-429",
      turn_id: "turn-1",
      text: "Retry test",
    });
    const elapsedMs = performance.now() - t0;

    assert.equal(res.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 2);
    assert.ok(elapsedMs >= 900, `expected >=900ms backoff honoring retry-after: 1, got ${elapsedMs}ms`);
    const updates = h.auxBus.notifications.filter(
      (n) => n.method === "event" && n.params.type === "message_update",
    );
    assert.equal(updates.map((u) => (u.params.data as { delta: string }).delta).join(""), "Recovered after 429");
  });

  test("401 stops with rotate_credential hint", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "http_error",
      status: 401,
      body: { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } },
    });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-401",
      turn_id: "turn-1",
      text: "Auth test",
    });

    assert.equal(res.stop_reason, "error");
    assert.equal(h.fake.upstreamRequests.length, 1);
    const errEvent = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "error");
    assert.ok(errEvent, "expected error bus event");
    const errData = errEvent.params.data as { code: string; class?: string; hint: string; message: string };
    assert.equal(errData.code, "E_PROVIDER");
    assert.equal(errData.class, "rotate_credential");
    assert.equal(errData.hint, "key rejected: run trellisd ctl secret rotate anthropic");
  });

  test("404 falls back to profile.fallback[] and writes model_change", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "http_error",
      status: 404,
      body: { type: "error", error: { type: "not_found_error", message: "model: claude-test not found" } },
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Answered by fallback"],
    });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-fallback",
      turn_id: "turn-1",
      text: "Fallback test",
    });

    assert.equal(res.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 2);
    assert.equal(h.fake.upstreamRequests[0]!.parsedBody!.model, "claude-test");
    assert.equal(h.fake.upstreamRequests[1]!.parsedBody!.model, "claude-fallback");
    const mc = h.fake.ledgerEvents.find((e) => e.kind === "model_change");
    assert.ok(mc, "expected model_change ledger event");
    assert.deepEqual(mc.payload, { scope: "session", from: "claude-test", to: "claude-fallback" });
  });

  test("context overflow classifies as compress and aborts cleanly", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    h.fake.enqueueStep({
      type: "http_error",
      status: 400,
      body: { type: "error", error: { type: "invalid_request_error", message: "prompt is too long: 210000 tokens > 200000 maximum" } },
    });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-overflow",
      turn_id: "turn-1",
      text: "Too long",
    });

    assert.equal(res.stop_reason, "error");
    const errEvent = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "error");
    assert.ok(errEvent);
    const data = errEvent.params.data as { code: string; class?: string };
    assert.equal(data.code, "E_PROVIDER");
    assert.equal(data.class, "compress");
  });

  test("core errors E_POLICY_FORBID, E_POLICY_ASK, E_STOPPED pass through with their own code", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    for (const code of ["E_POLICY_FORBID", "E_POLICY_ASK", "E_STOPPED"] as const) {
      h.auxBus.notifications.length = 0;
      h.fake.setEgressError(403, { error: { code, message: `core denied (${code})`, retryable: false } });
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: `sess-${code}`,
        turn_id: "turn-1",
        text: "Trigger core error",
      });
      assert.equal(res.stop_reason, "error");
      const errEvent = h.auxBus.notifications.find((n) => n.method === "event" && n.params.type === "error");
      assert.ok(errEvent, `expected error event for ${code}`);
      assert.equal((errEvent.params.data as { code: string }).code, code);
    }
  });

  test("turn cap stops the run, emits guard_notice kind cap, and explains in last assistant message", async () => {
    const h = await createHarness({ caps: { turns: 1, tool_calls: 10, input_tokens: 1_000_000, wall_s: 60 } });
    cleanups.push(h.cleanup);

    // D108i: an owner chat turn may use 3x caps.turns = 1, so the 3rd model call is the last.
    for (let i = 1; i <= 3; i++) {
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `t${i}.txt`, content: "x" } }],
      });
    }
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Should not reach model call 4"] });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-tcap",
      turn_id: "turn-1",
      text: "Hit turn cap",
    });

    assert.equal(res.stop_reason, "turn_cap");
    assert.equal(h.fake.upstreamRequests.length, 3);
    const guard = h.fake.ledgerEvents.find((e) => e.kind === "guard_notice");
    assert.ok(guard);
    assert.equal((guard.payload as { kind: string }).kind, "cap");
    const lastAssistant = h.fake.ledgerEvents.filter((e) => e.kind === "assistant_msg").at(-1)!;
    const text = ((lastAssistant.payload as { content: Array<{ text?: string }> }).content[0]?.text ?? "").toLowerCase();
    assert.ok(text.includes("turn") && text.includes("cap"), `expected cap explanation in ${text}`);
  });

  test("tool_calls, input_tokens, and wall_s caps each trigger their respective stop_reason", async () => {
    // 1. tool_cap
    {
      const h = await createHarness({ caps: { turns: 10, tool_calls: 1, input_tokens: 1_000_000, wall_s: 60 } });
      cleanups.push(h.cleanup);
      // R125: an owner chat turn may use 3x caps.tool_calls; the 4th call is the one that is blocked.
      h.fake.enqueueStep({
        type: "anthropic_tool_calls",
        calls: [
          { id: "tc-1", name: "list_dir", input: { path: "." } },
          { id: "tc-2", name: "write_file", input: { path: "x.txt", content: "hi" } },
          { id: "tc-3", name: "write_file", input: { path: "y.txt", content: "hi" } },
          { id: "tc-4", name: "write_file", input: { path: "z.txt", content: "hi" } },
        ],
      });
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: "sess-toolcap",
        turn_id: "turn-1",
        text: "Too many tools",
      });
      assert.equal(res.stop_reason, "tool_cap");
      assert.ok(existsSync(join(h.workspace, "y.txt")), "the 3rd call runs");
      assert.ok(!existsSync(join(h.workspace, "z.txt")), "the 4th call is blocked");
    }

    // 2. token_cap
    {
      const h = await createHarness({ caps: { turns: 10, tool_calls: 10, input_tokens: 50, wall_s: 60 } });
      cleanups.push(h.cleanup);
      // D108i: an owner chat turn may use 3x caps.input_tokens = 150; 60, 120, then 180 on the 3rd call.
      for (let i = 1; i <= 4; i++) {
        h.fake.enqueueStep({
          type: "anthropic_tool_calls",
          calls: [{ id: `tc-${i}`, name: "write_file", input: { path: `k${i}.txt`, content: "x" } }],
          usage: { input_tokens: 60, output_tokens: 10 },
        });
      }
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: "sess-tokcap",
        turn_id: "turn-1",
        text: "Too many tokens",
      });
      assert.equal(res.stop_reason, "token_cap");
      assert.equal(h.fake.upstreamRequests.length, 3);
    }

    // 3. wall_cap
    {
      const h = await createHarness({ caps: { turns: 10, tool_calls: 10, input_tokens: 1_000_000, wall_s: 0.05 } });
      cleanups.push(h.cleanup);
      h.fake.enqueueStep({
        type: "anthropic_text",
        chunks: ["a", "b", "c", "d", "e"],
        delayMs: 50,
      });
      const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
        session_id: "sess-wallcap",
        turn_id: "turn-1",
        text: "Slow stream",
      });
      assert.equal(res.stop_reason, "wall_cap");
    }
  });

  test("usage cost math with cache split (billed=true) and estimated chars/4 (billed=false)", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // Call 1: billed usage with cache_read + cache_write
    // claude-test prices per Mtok: input=3, output=15, cache_read=0.3, cache_write=3.75
    // input=100_000 (0.30), output=10_000 (0.15), cache_read=1_000_000 (0.30), cache_write=200_000 (0.75) => total = 1.50
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Billed reply"],
      usage: {
        input_tokens: 100_000,
        output_tokens: 10_000,
        cache_read_input_tokens: 1_000_000,
        cache_creation_input_tokens: 200_000,
      },
    });
    const res1 = await h.auxBus.call<{ stop_reason: string; usage: { input: number; output: number; cache_read: number; cache_write: number; cost: number } }>(
      "turn.run",
      { session_id: "sess-cost", turn_id: "turn-1", text: "Calculate cost" },
    );
    assert.equal(res1.stop_reason, "end");
    assert.equal(res1.usage.input, 100_000);
    assert.equal(res1.usage.output, 10_000);
    assert.equal(res1.usage.cache_read, 1_000_000);
    assert.equal(res1.usage.cache_write, 200_000);
    assert.ok(Math.abs(res1.usage.cost - 1.5) < 1e-9, `expected cost 1.5, got ${res1.usage.cost}`);

    const u1 = h.fake.ledgerEvents.find((e) => e.kind === "usage")!.payload as Record<string, unknown>;
    assert.equal(u1.provider, "anthropic");
    assert.equal(u1.model, "claude-test");
    assert.equal(u1.lane, "main");
    assert.equal(u1.billed, true);
    assert.ok(Math.abs(Number(u1.cost) - 1.5) < 1e-9);

    // Call 2: provider omits usage -> billed=false, estimated via chars/4
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["12345678"], // 8 chars -> 2 output tokens
      omitUsage: true,
    });
    const res2 = await h.auxBus.call<{ stop_reason: string; usage: { input: number; output: number; cost: number } }>(
      "turn.run",
      { session_id: "sess-cost", turn_id: "turn-2", text: "123456789012" },
    );
    assert.equal(res2.stop_reason, "end");
    const u2 = h.fake.ledgerEvents.filter((e) => e.kind === "usage")[1]!.payload as Record<string, unknown>;
    assert.equal(u2.billed, false);
    assert.equal(u2.output, 2);
    assert.ok((u2.input as number) > 0);
    assert.ok((u2.cost as number) > 0);
  });

  test("model.set both scopes (session and agent) + turn.run model override", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // 1. model.set scope=session for sess-A -> gpt-test
    const r1 = await h.auxBus.call<{ ok: boolean }>("model.set", {
      scope: "session",
      session_id: "sess-A",
      model: "gpt-test",
    });
    assert.equal(r1.ok, true);

    // 2. model.set scope=agent -> claude-fallback (sess-A keeps gpt-test; sess-B uses claude-fallback)
    const r2 = await h.auxBus.call<{ ok: boolean }>("model.set", {
      scope: "agent",
      model: "claude-fallback",
    });
    assert.equal(r2.ok, true);

    const modelChanges = h.fake.ledgerEvents.filter((e) => e.kind === "model_change");
    assert.equal(modelChanges.length, 2);
    assert.deepEqual(modelChanges[0]!.payload, { scope: "session", from: "claude-test", to: "gpt-test" });
    assert.equal(modelChanges[0]!.session_id, "sess-A");
    assert.deepEqual(modelChanges[1]!.payload, { scope: "agent", from: "claude-test", to: "claude-fallback" });

    // Run turn in sess-A -> uses gpt-test
    h.fake.enqueueStep({ type: "openai_text", chunks: ["From gpt-test"] });
    await h.auxBus.call("turn.run", { session_id: "sess-A", turn_id: "t1", text: "hi A" });
    assert.equal(h.fake.upstreamRequests.at(-1)!.parsedBody!.model, "gpt-test");

    // Run turn in sess-B -> uses claude-fallback (agent default)
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["From claude-fallback"] });
    await h.auxBus.call("turn.run", { session_id: "sess-B", turn_id: "t1", text: "hi B" });
    assert.equal(h.fake.upstreamRequests.at(-1)!.parsedBody!.model, "claude-fallback");

    // Run turn in sess-B with per-turn override -> uses claude-test for that turn only
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Override"] });
    await h.auxBus.call("turn.run", { session_id: "sess-B", turn_id: "t2", text: "override", model: "claude-test" });
    assert.equal(h.fake.upstreamRequests.at(-1)!.parsedBody!.model, "claude-test");

    // Next turn in sess-B reverts to claude-fallback, and no extra model_change was written
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Back to default"] });
    await h.auxBus.call("turn.run", { session_id: "sess-B", turn_id: "t3", text: "after override" });
    assert.equal(h.fake.upstreamRequests.at(-1)!.parsedBody!.model, "claude-fallback");
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "model_change").length, 2);
  });

  test("turn.cancel aborts running turn and clarify tool ends turn with question", async () => {
    const h = await createHarness();
    cleanups.push(h.cleanup);

    // clarify tool
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-clarify", name: "clarify", input: { question: "Which color?", options: ["Red", "Blue"] } }],
    });
    const clarifyRes = await h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-clarify",
      turn_id: "t1",
      text: "Paint it",
    });
    assert.equal(clarifyRes.stop_reason, "clarify");
    const lastAssistant = h.fake.ledgerEvents.filter((e) => e.kind === "assistant_msg").at(-1)!;
    assert.ok(JSON.stringify(lastAssistant.payload).includes("Which color?"));

    // turn.cancel
    h.auxBus.notifications.length = 0;
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: Array.from({ length: 50 }, (_, i) => `chunk-${i} `),
      delayMs: 30,
    });
    const turnPromise = h.auxBus.call<{ stop_reason: string }>("turn.run", {
      session_id: "sess-cancel",
      turn_id: "t1",
      text: "Long output",
    });
    await h.auxBus.waitForNotification(
      (n) => n.method === "event" && n.params.session_id === "sess-cancel" && n.params.type === "message_update",
    );
    const cancelRes = await h.auxBus.call<{ ok: boolean }>("turn.cancel", { session_id: "sess-cancel" });
    assert.equal(cancelRes.ok, true);
    const turned = await turnPromise;
    assert.equal(turned.stop_reason, "cancelled");
  });

  test("main.ts process entry connects over bus, runs a turn, and exits 0 when bus closes", async () => {
    const workspace = mkdtempSync(join(tmpdir(), "trellis-agent-proc-"));
    const fake = await startFakeCoreAndUpstream({ injectedApiKey: INJECTED_SECRET });
    const auxBusPromise = fake.attachBus("proc-agent", "launch-proc-1");

    const mainPath = fileURLToPath(new URL("./main.ts", import.meta.url));
    const child = spawn(process.execPath, [mainPath], {
      env: {
        ...process.env,
        TRELLIS_AGENT: "proc-agent",
        TRELLIS_CORE_SOCKET: fake.coreEndpoint,
        TRELLIS_WORKSPACE: workspace,
        TRELLIS_LAUNCH_ID: "launch-proc-1",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString("utf8")));
    const closed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
      child.once("close", (code, signal) => resolve({ code, signal }));
    });

    try {
      const auxBus = await auxBusPromise;
      auxBus.onHello((params) => {
        assert.equal(params.agent, "proc-agent");
        assert.equal(params.launch_id, "launch-proc-1");
        return { profile: defaultProfile(), catalog: TEST_CATALOG };
      });

      fake.enqueueStep({ type: "anthropic_text", chunks: ["Hello ", "subprocess"] });
      // Wait briefly for child to connect & finish bus.hello before sending turn.run, or retry briefly if not attached yet
      // Since bus.attach resolved only after bus.connect paired, the agent is ready as soon as bus.hello finishes.
      let res: { stop_reason: string } | undefined;
      for (let i = 0; i < 40; i++) {
        try {
          res = await auxBus.call<{ stop_reason: string }>("turn.run", {
            session_id: "sess-proc",
            turn_id: "t1",
            text: "hi subprocess",
          });
          break;
        } catch (err) {
          if (i === 39) throw err;
          await new Promise((r) => setTimeout(r, 25));
        }
      }
      assert.equal(res?.stop_reason, "end");

      // Closing the bus must make main.ts exit 0
      auxBus.close();
      const exitInfo = await closed;
      assert.equal(exitInfo.code, 0, `expected exit 0, got ${JSON.stringify(exitInfo)}; stderr=${stderr}`);
    } finally {
      child.kill();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
    }
  });
});
