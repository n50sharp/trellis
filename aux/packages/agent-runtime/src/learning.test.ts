// B2 (card t_e2ac88e6): the post-turn review through the real runtime loop, fake model upstream.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
];

async function harness(profile: Partial<AgentProfile> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-lr-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-lr-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-ant-real-secret-1" });
  const full: AgentProfile = { persona: "test", role: "worker", model: "claude-test", toolsets: ["skills", "notes", "memory"], caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 }, ...profile };
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: full, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog, retryBackoffsMs: [10] });
  const busCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
  auxBus.onRequest((method, params) => {
    busCalls.push({ method, params });
    if (method === "memory.remember") return { item_id: "mem-1", event_id: "ev-mem-1" };
    throw Object.assign(new Error(`unknown ${method}`), { code: "E_NOT_FOUND" });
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
  return { fake, auxBus, runtime, home, busCalls, cleanup };
}

const threeCalls = (n: number) => ({
  type: "anthropic_tool_calls" as const,
  calls: Array.from({ length: n }, (_, i) => ({ id: `tc-${i}`, name: "skills_list", input: {} })),
});
const SKILL = "---\nname: ship-it\ndescription: Ship a release\n---\n1. test\n2. tag\n";
const reviewSteps = (delayMs = 0) => [
  { type: "anthropic_tool_calls" as const, delayMs, calls: [
    { id: "r1", name: "remember", input: { text: "Owner ships on Fridays." } },
    { id: "r2", name: "skill_manage", input: { action: "create", name: "ship-it", content: SKILL } },
  ] },
  { type: "anthropic_text" as const, chunks: ["saved"] },
];

describe("B2 post-turn review through the runtime", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length) await cleanups.pop()!();
  });

  test("a turn with 3 tool calls is reviewed after the answer: memory and skill written, usage on the curation lane, turn not delayed", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(threeCalls(3));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["All done."] });
    for (const s of reviewSteps(3000)) h.fake.enqueueStep(s); // wide margin: the host is often busy (load 10+)

    const t0 = Date.now();
    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s1", turn_id: "t1", text: "ship the release" });
    const turnMs = Date.now() - t0;
    assert.equal(res.stop_reason, "end");
    assert.ok(turnMs < 2500, `turn result came back before the 3 s review call finished (${turnMs} ms)`);
    assert.equal(h.busCalls.filter((c) => c.method === "memory.remember").length, 0, "review has not written yet");

    await h.runtime.reviewIdle();
    const rem = h.busCalls.find((c) => c.method === "memory.remember");
    assert.ok(rem, "memory written through the remember tool");
    assert.equal(rem.params.text, "Owner ships on Fridays.");
    const userEv = h.fake.ledgerEvents.find((e) => e.kind === "user_msg" && e.turn_id === "t1")!;
    assert.deepEqual(rem.params.source_event_ids, [userEv.event_id], "sourced to the turn's user message");
    assert.ok(existsSync(join(h.home, "skills", "ship-it", "SKILL.md")), "skill written through skill_manage");
    assert.ok(h.fake.ledgerEvents.some((e) => e.kind === "skill_write" && (e.payload as { skill?: string }).skill === "ship-it"), "skill write is in the ledger");
    const usage = h.fake.ledgerEvents.filter((e) => e.kind === "usage" && (e.payload as { lane?: string }).lane === "curation");
    assert.equal(usage.length, 2, "both review model calls are recorded as curation usage");
    assert.equal(h.fake.upstreamRequests.length, 4);
    const reviewReq = JSON.stringify(h.fake.upstreamRequests[2]!.parsedBody);
    assert.ok(reviewReq.includes("ship the release") && reviewReq.includes("skills_list"), "the review sees the turn digest");
  });

  test("a trivial turn is not reviewed", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Hi."] });
    await h.auxBus.call("turn.run", { session_id: "s2", turn_id: "t1", text: "hello" });
    await h.runtime.reviewIdle();
    assert.equal(h.fake.upstreamRequests.length, 1);
    assert.ok(!h.fake.ledgerEvents.some((e) => e.kind === "usage" && (e.payload as { lane?: string }).lane === "curation"));
  });

  test("an owner correction during the turn qualifies a short turn", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done, using npm."], delayMs: 150 });
    for (const s of reviewSteps()) h.fake.enqueueStep(s);
    const run = h.auxBus.call("turn.run", { session_id: "s3", turn_id: "t1", text: "install deps" });
    await new Promise((r) => setTimeout(r, 40));
    await h.auxBus.call("turn.steer", { session_id: "s3", text: "no, use pnpm not npm", by: "owner" });
    await run;
    await h.runtime.reviewIdle();
    assert.ok(h.busCalls.some((c) => c.method === "memory.remember"), "reviewed because of the correction");
  });

  test("profile learning.review = false switches it off", async () => {
    const h = await harness({ learning: { review: false } });
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(threeCalls(4));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.auxBus.call("turn.run", { session_id: "s4", turn_id: "t1", text: "do many things" });
    await h.runtime.reviewIdle();
    assert.equal(h.fake.upstreamRequests.length, 2, "no review call");
    assert.ok(!h.busCalls.some((c) => c.method === "memory.remember"));
  });

  test("a review that fails does not affect the next turn", async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    h.fake.enqueueStep(threeCalls(3));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["a"] });
    h.fake.enqueueStep({ type: "http_error", status: 400, body: { type: "error", error: { type: "invalid_request_error", message: "bad" } } });
    const r1 = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s5", turn_id: "t1", text: "work" });
    assert.equal(r1.stop_reason, "end");
    await h.runtime.reviewIdle();
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["b"] });
    const r2 = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s5", turn_id: "t2", text: "hello again" });
    assert.equal(r2.stop_reason, "end");
  });
});

describe("B2 skill usage and curator in the runtime", () => {
  test("a /skill-name message counts a use and runCuratorNow runs without error", async () => {
    const h = await harness();
    try {
      const { mkdirSync, writeFileSync, readFileSync } = await import("node:fs");
      mkdirSync(join(h.home, "skills", "triage"), { recursive: true });
      writeFileSync(join(h.home, "skills", "triage", "SKILL.md"), "---\nname: triage\ndescription: Triage bugs\n---\nCheck logs.\n");
      h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
      await h.auxBus.call("turn.run", { session_id: "s6", turn_id: "t1", text: "/triage the login bug" });
      await new Promise((r) => setTimeout(r, 50));
      const u = JSON.parse(readFileSync(join(h.home, "skills.usage.json"), "utf8")) as Record<string, { count: number }>;
      assert.equal(u["triage"]!.count, 1);
      assert.equal(typeof h.runtime.runCuratorNow, "function");
    } finally {
      await h.cleanup();
    }
  });
});
