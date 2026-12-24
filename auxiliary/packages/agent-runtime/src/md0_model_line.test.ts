// v1.3.2 md0-a (docs/v1.3.2/v132-design.md md0-a; cause in docs/v1.3.2/md0-own-model.md Verdict 1-2): every turn's prompt
// names the model the turn runs on ("You are running on <model id>."), taken from the turn's own effectiveModel at each
// model call: the profile model, the model set by model.set, and a fallback model picked mid-turn.
// The system text is checked, not the whole body: the body's `model` field holds the id anyway.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream, type RecordedUpstreamRequest } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const deepseek = (id: string): CatalogModel => ({
  id,
  provider: "deepseek",
  api: "openai-completions",
  egress_profile: "openai",
  context_window: 1_000_000,
  max_output: 8192,
  cost: { input: 0.3, output: 1.2, cache_read: 0.03, cache_write: 0 },
  capabilities: ["tools"],
});

const FIRST = deepseek("deepseek-v4.1-flash");
const SECOND = deepseek("deepseek-v4.1-pro");
const CATALOG = [FIRST, SECOND];

async function createHarness(profileExtra: Partial<AgentProfile> = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-md0-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-md0-home-"));
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  const profile: AgentProfile = {
    persona: "You are a test agent.",
    role: "worker",
    model: "deepseek/deepseek-v4.1-flash",
    toolsets: ["files"],
    caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 60 },
    ...profileExtra,
  };
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    stateDir: home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [5, 5, 5],
  });
  return {
    fake,
    auxBus,
    runTurn: (p: { session_id: string; turn_id: string; text: string }) => auxBus.call<{ stop_reason: string }>("turn.run", p),
    async cleanup() {
      await runtime.close();
      await bus.close();
      await auxBus.close();
      core.close();
      await fake.close();
      rmSync(workspace, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    },
  };
}

/** The system text of one upstream request (OpenAI-style: the system/developer messages; Anthropic-style: `system`). */
function systemTextOf(req: RecordedUpstreamRequest): string {
  const body = req.parsedBody as { system?: unknown; messages?: Array<{ role?: string; content?: unknown }> } | undefined;
  assert.ok(body, "the request has a parsed body");
  if (body.system !== undefined) return JSON.stringify(body.system);
  const sys = (body.messages ?? []).filter((m) => m.role === "system" || m.role === "developer");
  return JSON.stringify(sys.map((m) => m.content));
}

const line = (m: CatalogModel) => `You are running on ${m.id}.`;
const reply = (text: string) => ({ type: "openai_text" as const, chunks: [text], usage: { prompt_tokens: 100, completion_tokens: 5 } });

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

describe("md0-a: the prompt names the turn's own model", () => {
  test("the profile model is named in the system text, and the text is the same on the next turn of that model", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep(reply("Hi."));
    h.fake.enqueueStep(reply("Still here."));
    assert.equal((await h.runTurn({ session_id: "s-md0-1", turn_id: "t-1", text: "Which model are you running on?" })).stop_reason, "end");
    assert.equal((await h.runTurn({ session_id: "s-md0-1", turn_id: "t-2", text: "And now, which model is it?" })).stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 2);
    const [a, b] = h.fake.upstreamRequests.map(systemTextOf);
    assert.ok(a!.includes(line(FIRST)), `system text names ${FIRST.id}: ${a!.slice(-300)}`);
    assert.equal(a, b, "same model, same system text: the frozen prefix stays stable between turns");
  });

  test("after model.set the next turn names the new model, not the first", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep(reply("Hi."));
    h.fake.enqueueStep(reply("Switched."));
    assert.equal((await h.runTurn({ session_id: "s-md0-2", turn_id: "t-1", text: "Which model are you running on?" })).stop_reason, "end");
    await h.auxBus.call("model.set", { scope: "session", session_id: "s-md0-2", model: SECOND.id });
    assert.equal((await h.runTurn({ session_id: "s-md0-2", turn_id: "t-2", text: "Which model are you running on now?" })).stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 2);
    const first = systemTextOf(h.fake.upstreamRequests[0]!);
    const second = systemTextOf(h.fake.upstreamRequests[1]!);
    assert.ok(first.includes(line(FIRST)), "turn 1 names the profile model");
    assert.ok(second.includes(line(SECOND)), `turn 2 names ${SECOND.id}: ${second.slice(-300)}`);
    assert.ok(!second.includes(line(FIRST)), "turn 2 does not name the first model");
  });

  test("a fallback model picked in a turn is the one named in its next call", async () => {
    const h = await createHarness({ fallback: [SECOND.id] });
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "http_error", status: 404, body: { error: { type: "not_found_error", message: "model not found" } } });
    h.fake.enqueueStep(reply("Answered on the fallback."));
    assert.equal((await h.runTurn({ session_id: "s-md0-3", turn_id: "t-1", text: "Which model are you running on?" })).stop_reason, "end");
    const reqs = h.fake.upstreamRequests;
    assert.equal(reqs.length, 2);
    assert.deepEqual(
      reqs.map((r) => (r.parsedBody as { model?: string }).model),
      [FIRST.id, SECOND.id],
      "the turn moved to the fallback model",
    );
    assert.ok(systemTextOf(reqs[0]!).includes(line(FIRST)), "the first call names the profile model");
    const fb = systemTextOf(reqs[1]!);
    assert.ok(fb.includes(line(SECOND)), `the fallback call names ${SECOND.id}: ${fb.slice(-300)}`);
    assert.ok(!fb.includes(line(FIRST)), "the fallback call does not name the first model");
  });
});
