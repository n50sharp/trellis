// Tests (specs/005-m1-agent-works-unattended/tasks.md; plan decisions 5, 6, 7; stories E20-S02, E20-S05,
// E06-S05; spec 005 scenarios 4, 6, 7): fallback chain from the profile, credential rotation on the core's cooldown
// hint, budget stop and fail-fast, budget warning once per period, cron run mode and per-job model restore.

import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { budgetStopLine, classifyProviderError } from "./errors.ts";
import { CRON_CLARIFY_REFUSAL, AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, RPC_UNHANDLED } from "./test-harness.ts";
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

async function harness(overrides: Partial<AgentProfile> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-t046-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-t046-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-t046" });
  const profile: AgentProfile = {
    persona: "You are a test agent.",
    role: "worker",
    model: "claude-test",
    fallback: ["claude-fallback"],
    toolsets: ["files", "planning", "interaction"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
    ...overrides,
  };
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
  const run = (p: Record<string, unknown>) =>
    auxBus.call<{ stop_reason: string; text?: string; usage: unknown }>("turn.run", p);
  const events = (type: string) =>
    auxBus.notifications.filter((n) => n.method === "event" && n.params.type === type).map((n) => n.params);
  return { fake, core, auxBus, runtime, cleanup, run, events };
}

const err503 = { type: "http_error" as const, status: 503, body: { type: "error", error: { type: "api_error", message: "service unavailable" } } };
const err404 = {
  type: "http_error" as const,
  status: 404,
  body: { type: "error", error: { type: "not_found_error", message: "model not found" } },
};
const coolDown = (extra: Record<string, unknown> = {}) => ({
  type: "http_error" as const,
  status: 429,
  headers: { "retry-after": "30" },
  body: {
    error: {
      code: "E_RATE_LIMITED",
      message: "every credential of anthropic is cooling down",
      retryable: true,
      details: { retry_after_s: 30, ...extra },
    },
  },
});
const capReached = {
  type: "http_error" as const,
  status: 402,
  body: {
    error: {
      code: "E_CAP_REACHED",
      message: "day budget reached: spent 5.0000 of 5.0000 USD",
      retryable: false,
      details: { budget: { period: "day", spent_usd: 5, limit_usd: 5 } },
    },
  },
};

describe("@trellis/agent-runtime T046", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  test("classifier: E_CAP_REACHED is a budget stop, E_RATE_LIMITED a cooldown rotation, plain 401 unchanged", () => {
    const base = { secretName: "anthropic", fallbackChain: [], triedModels: new Set<string>() };
    const msg = (errorMessage: string) => ({ role: "assistant", content: [], stopReason: "error", errorMessage }) as never;
    const cap = classifyProviderError(msg(`402 ${JSON.stringify(capReached.body)}`), { ...base, status: 402 });
    assert.equal(cap.kind, "budget_stop");
    assert.equal(cap.kind === "budget_stop" && cap.period, "day");
    const rl = classifyProviderError(msg(`429 ${JSON.stringify(coolDown().body)}`), { ...base, status: 429 });
    assert.equal(rl.kind === "provider" && rl.class, "rotate_credential");
    assert.equal(rl.kind === "provider" && rl.cooldown, true);
    const plain = classifyProviderError(msg(`401 {"type":"error","error":{"type":"authentication_error"}}`), { ...base, status: 401 });
    assert.equal(plain.kind === "provider" && plain.class, "rotate_credential");
    assert.equal(plain.kind === "provider" && plain.cooldown, undefined);
    assert.equal(budgetStopLine("month"), "Budget reached for month; ask the owner to raise the limit (trellis budget set)");
  });

  test("503 after the retries moves down the chain, keeps the prefix, records one fallback event", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    for (let i = 0; i < 4; i++) h.fake.enqueueStep(err503);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["answered by fallback"] });

    const res = await h.run({ session_id: "s-503", turn_id: "t1", text: "Hello there, please answer" });
    assert.equal(res.stop_reason, "end");
    const models = h.fake.upstreamRequests.map((r) => r.parsedBody!.model);
    assert.deepEqual(models, ["claude-test", "claude-test", "claude-test", "claude-test", "claude-fallback"]);
    const fb = h.fake.ledgerEvents.filter((e) => e.kind === "fallback");
    assert.equal(fb.length, 1);
    const p = fb[0]!.payload as Record<string, unknown>;
    assert.equal(p.lane, "main");
    assert.equal(p.from, "claude-test");
    assert.equal(p.to, "claude-fallback");
    assert.equal(p.class, "fallback");
    assert.match(String(p.reason), /503/);
    assert.equal(fb[0]!.session_id, "s-503");
    // md0-a: the fallback call names its own model; apart from that one line the system text and messages are unchanged
    const first = h.fake.upstreamRequests[0]!.parsedBody!;
    const last = h.fake.upstreamRequests.at(-1)!.parsedBody!;
    const firstSystem = JSON.stringify(first.system);
    const lastSystem = JSON.stringify(last.system);
    assert.match(firstSystem, /You are running on claude-test\./);
    assert.match(lastSystem, /You are running on claude-fallback\./);
    assert.doesNotMatch(lastSystem, /claude-test/);
    assert.equal(lastSystem.replace("You are running on claude-fallback.", "You are running on claude-test."), firstSystem);
    assert.deepEqual(last.messages, first.messages);
    assert.equal(res.text, undefined, "an interactive turn returns no text field");
  });

  test("exhausted chain ends the turn with the error event; each model is tried once", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(err404);
    h.fake.enqueueStep(err404);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["must not be reached"] });

    const res = await h.run({ session_id: "s-exh", turn_id: "t1", text: "Hello there, please answer" });
    assert.equal(res.stop_reason, "error");
    assert.equal(h.fake.upstreamRequests.length, 2);
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "fallback").length, 1);
    const err = h.events("error")[0]!.data as Record<string, unknown>;
    assert.equal(err.code, "E_PROVIDER");
    assert.equal(err.class, "fallback");
    assert.match(String(err.hint), /exhausted/);
  });

  test("a per-turn model outside the chain falls back to the profile model first", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "http_error", status: 404, body: { error: { type: "not_found_error", message: "model_not_found" } } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["profile model answered"] });
    const res = await h.run({ session_id: "s-pt", turn_id: "t1", text: "Hello there, please answer", model: "gpt-test" });
    assert.equal(res.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests[1]!.parsedBody!.model, "claude-test");
    const p = h.fake.ledgerEvents.find((e) => e.kind === "fallback")!.payload as Record<string, unknown>;
    assert.deepEqual([p.from, p.to], ["gpt-test", "claude-test"]);
  });

  test("429 with the core cooldown hint is retried once at once; a second one falls back", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(coolDown());
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["next credential worked"] });
    const t0 = performance.now();
    const res = await h.run({ session_id: "s-rot", turn_id: "t1", text: "Hello there, please answer" });
    assert.equal(res.stop_reason, "end");
    assert.ok(performance.now() - t0 < 5_000, "retried immediately, not after the 30 s retry-after");
    assert.equal(h.fake.upstreamRequests.length, 2);
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "fallback").length, 0);
    for (const r of h.fake.egressRequests) {
      for (const bad of ["authorization", "x-api-key", "api-key"]) assert.equal(r.headers[bad], undefined);
    }

    // second failure of the retry -> fallback; a budget warning in the details is noticed once per period
    const warn = { budget_state: "warning", budget: { period: "day", spent_usd: 4.1, limit_usd: 5 } };
    h.fake.enqueueStep(coolDown(warn));
    h.fake.enqueueStep(coolDown(warn));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["fallback model answered"] });
    const res2 = await h.run({ session_id: "s-rot2", turn_id: "t1", text: "Hello there, please answer" });
    assert.equal(res2.stop_reason, "end");
    assert.deepEqual(
      h.fake.upstreamRequests.slice(2).map((r) => r.parsedBody!.model),
      ["claude-test", "claude-test", "claude-fallback"],
    );
    const fb = h.fake.ledgerEvents.filter((e) => e.kind === "fallback");
    assert.equal(fb.length, 1);
    assert.equal((fb[0]!.payload as { class: string }).class, "fallback");
    const warnings = h.fake.ledgerEvents.filter(
      (e) => e.kind === "guard_notice" && /Budget warning for day/.test((e.payload as { detail: string }).detail),
    );
    assert.equal(warnings.length, 1, "one warning notice per period, not per call");
  });

  test("E_CAP_REACHED stops the turn without retry or fallback; the next turn fails fast until a budget_state clears", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(capReached);
    const line = "Budget reached for day; ask the owner to raise the limit (trellis budget set)";

    const res = await h.run({ session_id: "s-cap", turn_id: "t1", text: "Hello there, please answer" });
    assert.equal(res.stop_reason, "error");
    assert.equal(h.fake.upstreamRequests.length, 1, "no retry");
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "fallback" || e.kind === "model_change").length, 0);
    const guard = h.fake.ledgerEvents.filter((e) => e.kind === "guard_notice");
    assert.equal(guard.length, 1);
    assert.deepEqual(guard[0]!.payload, { kind: "budget", detail: line });
    const guardBus = h.events("guard_notice")[0]!;
    assert.deepEqual((guardBus.data as { budget: unknown }).budget, { period: "day", spent_usd: 5, limit_usd: 5 });
    const err = h.events("error")[0]!.data as Record<string, unknown>;
    assert.equal(err.code, "E_CAP_REACHED");
    assert.equal(err.message, line);
    assert.deepEqual(err.details, { budget: { period: "day", spent_usd: 5, limit_usd: 5 } });
    const lastMsg = h.events("message_end").at(-1)!.data as { content: Array<{ text: string }> };
    assert.equal(lastMsg.content[0]!.text, line);

    // fail fast: same line, no model call
    h.auxBus.notifications.length = 0;
    const res2 = await h.run({ session_id: "s-cap", turn_id: "t2", text: "Try again please now" });
    assert.equal(res2.stop_reason, "error");
    assert.equal(h.fake.upstreamRequests.length, 1, "no model call while stopped");
    assert.equal((h.events("error")[0]!.data as { message: string }).message, line);
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "guard_notice").length, 1, "the stop notice is not repeated");

    // cron runs fail fast too, and return the line as their text
    const res3 = await h.run({ session_id: "s-cap-cron", turn_id: "t3", text: "nightly job run", trigger: "cron" });
    assert.equal(res3.stop_reason, "error");
    assert.equal(res3.text, line);
    assert.equal(h.fake.upstreamRequests.length, 1);

    // the owner raises the limit: the core writes budget_state ok, the next turn calls the model again
    await h.core.ledgerAppend([
      {
        kind: "budget_state",
        agent_id: "test-agent",
        session_id: null,
        turn_id: null,
        sensitivity: "internal",
        payload: { agent_id: "test-agent", period: "day", spent_usd: 5, limit_usd: 10, state: "ok" },
      },
    ]);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["back in business"] });
    const res4 = await h.run({ session_id: "s-cap", turn_id: "t4", text: "Try again please now" });
    assert.equal(res4.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 2);
  });

  test("cron mode: clarify is refused, the final text is returned, the per-job model holds for that turn only", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({
      type: "openai_tool_calls",
      calls: [{ id: "tc-clar", name: "clarify", arguments: { question: "Which report do you want?" } }],
    });
    h.fake.enqueueStep({ type: "openai_text", chunks: ["Decided: ", "daily report written."] });

    const res = await h.run({ session_id: "s-cron", turn_id: "run-1", text: "Write the report", trigger: "cron", model: "gpt-test" });
    assert.equal(res.stop_reason, "end");
    assert.equal(res.text, "Decided: daily report written.");
    assert.equal(h.fake.upstreamRequests.length, 2);
    assert.ok(h.fake.upstreamRequests.every((r) => r.parsedBody!.model === "gpt-test"));
    const tr = h.fake.ledgerEvents.find((e) => e.kind === "tool_result")!.payload as { ok: boolean; content: unknown };
    assert.equal(tr.ok, false);
    assert.ok(JSON.stringify(tr.content).includes("unattended"), JSON.stringify(tr.content));
    assert.ok(JSON.stringify(h.fake.upstreamRequests[1]!.parsedBody).includes(CRON_CLARIFY_REFUSAL.slice(0, 40)));

    // the session default is restored afterwards
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["default model again"] });
    const res2 = await h.run({ session_id: "s-cron", turn_id: "t-2", text: "And now an interactive question" });
    assert.equal(res2.stop_reason, "end");
    assert.equal(h.fake.upstreamRequests[2]!.parsedBody!.model, "claude-test");
  });

  test("cron mode: a fallback during the job does not stick to the session", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(err404);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["fallback did the job"] });
    const res = await h.run({ session_id: "s-cron-fb", turn_id: "run-1", text: "Run the nightly job", trigger: "cron" });
    assert.equal(res.stop_reason, "end");
    assert.equal(res.text, "fallback did the job");
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["primary again"] });
    await h.run({ session_id: "s-cron-fb", turn_id: "t-2", text: "Interactive follow up" });
    assert.equal(h.fake.upstreamRequests[2]!.parsedBody!.model, "claude-test");
  });

  test("cron mode: escalate is sent with wait_ms 0 and the model is told the request is parked", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    const calls: Array<Record<string, unknown>> = [];
    h.fake.setRpcHandler((method, params) => {
      if (method !== "escalate") return RPC_UNHANDLED;
      calls.push(params);
      return { escalation_id: "esc-1", request_id: "req-1", state: "pending", op: "exec.raw", digest: "d" };
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [
        {
          id: "tc-esc",
          name: "escalate",
          input: { op: "exec.raw", args: { argv: ["/usr/bin/true"] }, justification: "the job needs it" },
        },
      ],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Requested; it is pending."] });
    const t0 = performance.now();
    const res = await h.run({ session_id: "s-cron-esc", turn_id: "run-1", text: "Restart the thing", trigger: "cron" });
    assert.equal(res.stop_reason, "end");
    assert.ok(performance.now() - t0 < 10_000);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]!.wait_ms, 0);
    const tr = h.fake.ledgerEvents.find((e) => e.kind === "tool_result")!.payload as { content: unknown };
    assert.match(JSON.stringify(tr.content), /parked/);
    assert.equal(res.text, "Requested; it is pending.");
  });
});
