// Runtime tests for C2 (v0.10.5): delegate_task and execute_code through AgentRuntime.
// Covers: 2 fake children in parallel + summaries + ledger under parent turn, depth limit (depth 1),
// Stop (turn.cancel) cancels running children, shared parent budget caps, and execute_code with D14 owner OK.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel, TurnRunResult } from "./types.ts";

const TEST_CATALOG: CatalogModel[] = [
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

function defaultProfile(overrides: Partial<AgentProfile> = {}): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "delegate", "code_exec"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
    ...overrides,
  };
}

async function createHarness(profileOverrides: Partial<AgentProfile> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c2-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-c2-state-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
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
    home: stateDir,
    stateDir,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: helloRes.profile,
    catalog: helloRes.catalog,
  });

  return {
    workspace,
    stateDir,
    fake,
    core,
    auxBus,
    bus,
    runtime,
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

describe("C2 runtime: delegate_task and execute_code", () => {
  test("delegate_task runs 2 fake children in parallel, returns summaries, enforces depth 1, and records ledger under parent turn", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());

    // Step 1: parent calls delegate_task with 2 tasks.
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        {
          id: "tc-del-1",
          name: "delegate_task",
          input: {
            tasks: [
              { goal: "Check part A", context: "ctx A" },
              { goal: "Check part B", context: "ctx B" },
            ],
          },
        },
      ],
      usage: { input_tokens: 100, output_tokens: 40 },
    });
    // Steps 2 & 3: the 2 children run in parallel and reply with summaries.
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Child summary one."],
      delayMs: 30,
      usage: { input_tokens: 50, output_tokens: 20 },
    });
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Child summary two."],
      delayMs: 30,
      usage: { input_tokens: 60, output_tokens: 25 },
    });
    // Step 4: parent receives both summaries and finishes.
    h.fake.enqueueStep({
      type: "anthropic_text",
      chunks: ["Combined both child summaries."],
      usage: { input_tokens: 120, output_tokens: 30 },
    });

    const result = (await h.auxBus.call("turn.run", {
      session_id: "s-del-1",
      turn_id: "t-del-1",
      text: "Run two parallel helpers",
    })) as TurnRunResult;

    assert.equal(result.stop_reason, "end");
    // Parent usage includes children's usage (100+50+60+120 = 330 input).
    assert.equal(result.usage.input, 330);

    // Depth limit: child upstream requests (indices 1 and 2) must NOT declare delegate_task.
    assert.equal(h.fake.upstreamRequests.length, 4);
    const parentTools = ((h.fake.upstreamRequests[0]!.parsedBody?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
    assert.ok(parentTools.includes("delegate_task"));
    for (const childReq of [h.fake.upstreamRequests[1]!, h.fake.upstreamRequests[2]!]) {
      const childTools = ((childReq.parsedBody?.tools as Array<{ name: string }>) ?? []).map((t) => t.name);
      assert.ok(!childTools.includes("delegate_task"), "child must not see delegate_task (depth 1)");
      assert.ok(childTools.includes("read_file"), "child keeps allowed subset of tools");
    }

    // Parent's 4th request (tool_result) contains both child summaries.
    const finalBody = JSON.stringify(h.fake.upstreamRequests[3]!.parsedBody);
    assert.match(finalBody, /Child summary one/);
    assert.match(finalBody, /Child summary two/);

    // Ledger records delegate_start and delegate_end under the parent turn.
    const starts = h.fake.ledgerEvents.filter((e) => e.kind === "delegate_start" && e.turn_id === "t-del-1");
    const ends = h.fake.ledgerEvents.filter((e) => e.kind === "delegate_end" && e.turn_id === "t-del-1");
    assert.equal(starts.length, 2);
    assert.equal(ends.length, 2);
    assert.ok(ends.every((e) => (e.payload as { status?: string }).status === "ok"));
  });

  test("Stop (turn.cancel) cancels running child sub-agents", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());

    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        {
          id: "tc-del-cancel",
          name: "delegate_task",
          input: {
            tasks: [{ goal: "Slow child 1" }, { goal: "Slow child 2" }],
          },
        },
      ],
    });
    // Both children take 2s unless aborted.
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["late 1"], delayMs: 2000 });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["late 2"], delayMs: 2000 });

    const turnPromise = h.auxBus.call("turn.run", {
      session_id: "s-cancel-1",
      turn_id: "t-cancel-1",
      text: "Delegate and cancel",
    }) as Promise<TurnRunResult>;

    // Wait until children have started (delegate_start in ledger), then cancel the parent turn.
    const deadline = Date.now() + 2000;
    while (
      h.fake.ledgerEvents.filter((e) => e.kind === "delegate_start" && e.turn_id === "t-cancel-1").length < 2 &&
      Date.now() < deadline
    ) {
      await new Promise((r) => setTimeout(r, 10));
    }

    const cancelRes = (await h.auxBus.call("turn.cancel", { session_id: "s-cancel-1" })) as { ok: boolean };
    assert.equal(cancelRes.ok, true);

    const res = await turnPromise;
    assert.equal(res.stop_reason, "cancelled");
    const ends = h.fake.ledgerEvents.filter((e) => e.kind === "delegate_end" && e.turn_id === "t-cancel-1");
    assert.equal(ends.length, 2);
    assert.ok(ends.every((e) => (e.payload as { status?: string }).status === "cancelled"));
  });

  test("delegate_task shares parent budget caps (tool_calls cap)", async () => {
    // R125: an owner chat turn may use 3x caps.tool_calls=2. Parent calls delegate_task (1), child runs 5 reads (6),
    // then child's 6th read (7th call of the turn) is blocked.
    const h = await createHarness({ caps: { turns: 10, tool_calls: 2, input_tokens: 1_000_000, wall_s: 60 } });
    cleanups.push(() => h.cleanup());
    // distinct files: identical reads would trip the loop guard
    for (let i = 1; i <= 6; i++) writeFileSync(join(h.workspace, `f${i}.txt`), "hello", "utf8");

    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-p1", name: "delegate_task", input: { goal: "Read six files" } }],
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [1, 2, 3, 4, 5, 6].map((i) => ({ id: `tc-c${i}`, name: "read_file", input: { path: `f${i}.txt` } })),
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done after cap"] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Parent done"] });

    const res = (await h.auxBus.call("turn.run", {
      session_id: "s-cap-1",
      turn_id: "t-cap-1",
      text: "Check shared cap",
    })) as TurnRunResult;

    assert.equal(res.stop_reason, "tool_cap");
    const end = h.fake.ledgerEvents.find((e) => e.kind === "delegate_end" && e.turn_id === "t-cap-1");
    assert.equal((end?.payload as { tool_calls?: number }).tool_calls, 5);
  });

  test("execute_code runs in workspace through runtime and honours D14 owner OK", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    writeFileSync(join(h.workspace, "item.txt"), "value-42", "utf8");

    // Policy asks for exec.run; escalate denies on first call, approves on second.
    let askCount = 0;
    h.fake.setRpcHandler((method, params) => {
      if (method === "policy.decide") {
        const action = (params as { action?: string }).action;
        if (action === "exec.run") return { decision: "ask", policy_ids: ["d14"], hardline: false };
        return { decision: "permit", policy_ids: ["test"], hardline: false };
      }
      if (method === "escalate") {
        askCount++;
        return { escalation_id: `esc-${askCount}`, state: askCount === 1 ? "denied" : "approved" };
      }
      if (method === "escalation.consume") return { ok: true };
      return RPC_UNHANDLED;
    });

    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        {
          id: "tc-exec-1",
          name: "execute_code",
          input: {
            language: "javascript",
            code: `const txt = await callTool("read_file", { path: "item.txt" }); console.log("got:" + txt.trim());`,
          },
        },
      ],
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        {
          id: "tc-exec-2",
          name: "execute_code",
          input: {
            language: "javascript",
            code: `const txt = await callTool("read_file", { path: "item.txt" }); console.log("got:" + txt.trim());`,
          },
        },
      ],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Ran after approval"] });

    const res = (await h.auxBus.call("turn.run", {
      session_id: "s-exec-1",
      turn_id: "t-exec-1",
      text: "Run execute_code",
    })) as TurnRunResult;

    assert.equal(res.stop_reason, "end");
    assert.equal(askCount, 2);
    // The 3rd upstream request has the approved execute_code result containing "got:1\tvalue-42".
    const thirdBody = JSON.stringify(h.fake.upstreamRequests[2]!.parsedBody);
    assert.match(thirdBody, /got:.*value-42/);
  });
});
