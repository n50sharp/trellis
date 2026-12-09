// C13b (Kheira v1.1.0, docs/78-v110-design.md 5.1 'Hooks' and 6.1): the live wiring of C13. A real turn that reads a text
// skill (skill_view) writes one `skill_run {skill_kind: text, via: turn}` with the turn's model, in the same never-awaited
// ledger append as its turn_outcome, after turn_end. The ToolContext the runtime hands its tools carries the turn's model
// (after a fallback, the new one), so run_skill's run meta has it too.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import type { ToolContext } from "@trellis/tools";
import type { SkillRunPayload, TurnOutcomePayload } from "../../aux-sdk/src/types.ts";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

function model(id: string): CatalogModel {
  return {
    id,
    provider: "anthropic",
    api: "anthropic-messages",
    egress_profile: "anthropic",
    context_window: 200_000,
    max_output: 4096,
    cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
    capabilities: ["tools"],
  };
}
const CATALOG: CatalogModel[] = [model("claude-test"), model("claude-fallback")];

const PROFILE: AgentProfile = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  fallback: ["claude-fallback"],
  toolsets: ["files", "skills"],
  caps: { turns: 10, tool_calls: 20, input_tokens: 1_000_000, wall_s: 600 },
};

type Ev = { kind: string; turn_id?: string | null };

async function createHarness() {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c13b-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c13b-home-"));
  mkdirSync(join(home, "skills", "release-check"), { recursive: true });
  writeFileSync(
    join(home, "skills", "release-check", "SKILL.md"),
    "---\nname: release-check\ndescription: Check a release before it ships.\n---\n\n1. Run the tests.\n2. Read the changelog.\n",
    "utf8",
  );
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "***" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  // what leaves the runtime, in order: turn_end (bus) and each ledger append (the kinds of one call together)
  const sent: string[] = [];
  const batches: string[][] = [];
  const notify = bus.notify.bind(bus);
  bus.notify = (method: string, params: unknown) => {
    const p = params as { type?: string; turn_id?: string };
    if (method === "event" && p.type === "turn_end") sent.push(`turn_end:${p.turn_id}`);
    notify(method, params);
  };
  const append = core.ledgerAppend.bind(core);
  core.ledgerAppend = ((...args: Parameters<typeof append>) => {
    const first = args[0] as unknown as readonly Ev[] | { events: readonly Ev[] };
    const evs = Array.isArray(first) ? (first as readonly Ev[]) : (first as { events: readonly Ev[] }).events;
    batches.push(evs.map((e) => e.kind));
    for (const e of evs) if (e.kind === "turn_outcome" || e.kind === "skill_run") sent.push(`${e.kind}:${e.turn_id}`);
    return append(...args);
  }) as typeof core.ledgerAppend;
  auxBus.onRequest((method) => {
    if (method === "memory.recall") return { hits: [] };
    throw Object.assign(new Error(`method not found: ${method}`), { code: "E_NOT_FOUND" });
  });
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
    retryBackoffsMs: [10, 20, 40],
  });
  /** The ToolContext the runtime built for a session (what every tool of that session gets, spread per call). */
  const toolCtxOf = (sessionId: string): ToolContext | undefined =>
    (runtime as unknown as { sessions: Map<string, { toolCtx?: ToolContext }> }).sessions.get(sessionId)?.toolCtx;
  return {
    fake,
    auxBus,
    sent,
    batches,
    toolCtxOf,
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

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()!();
});

async function waitFor(pred: () => boolean, ms = 3000): Promise<void> {
  const until = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 10));
  }
}

describe("C13b text skill runs and the turn's model in live turns", () => {
  test("a real turn that views a text skill writes one skill_run (text, via turn, the turn's model) with its turn_outcome, after turn_end", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    let modelSeenByTools: unknown;
    h.fake.enqueueStep(() => {
      // while the turn runs, the session's tool context says the turn's model, also after the per-call spread
      modelSeenByTools = { ...h.toolCtxOf("s-c13b")! }.model;
      return {
        type: "anthropic_tool_calls",
        calls: [
          { id: "tc-sv", name: "skill_view", input: { name: "release-check" } },
          { id: "tc-bad", name: "skill_view", input: { name: "never-written" } },
        ],
        usage: { input_tokens: 100, output_tokens: 10 },
      };
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["The release looks fine."], usage: { input_tokens: 150, output_tokens: 6 } });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Hello."], usage: { input_tokens: 90, output_tokens: 2 } });

    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s-c13b", turn_id: "t-1", text: "check the release before we ship it" });
    assert.equal(res.stop_reason, "end");
    assert.equal(modelSeenByTools, "claude-test", "ToolContext.model is the turn's model");

    const runs = () => h.fake.ledgerEvents.filter((e) => e.kind === "skill_run");
    await waitFor(() => runs().length >= 1);
    // a second turn without any skill writes no skill_run
    await h.auxBus.call("turn.run", { session_id: "s-c13b", turn_id: "t-2", text: "say hello to me please" });
    await waitFor(() => h.fake.ledgerEvents.some((e) => e.kind === "turn_outcome" && e.turn_id === "t-2"));

    assert.equal(runs().length, 1, "one skill_run: the skill that was read (the failed view is not a use), none for t-2");
    const ev = runs()[0]!;
    const p = ev.payload as SkillRunPayload;
    assert.equal(ev.turn_id, "t-1");
    assert.equal(ev.session_id, "s-c13b");
    assert.equal(ev.sensitivity, "internal");
    assert.equal(p.skill, "release-check");
    assert.equal(p.skill_kind, "text");
    assert.equal(p.via, "turn");
    assert.equal(p.result, "worked");
    assert.equal(p.model, "claude-test");
    assert.equal(p.turn_id, "t-1");
    assert.equal(p.agent_id, "test-agent");
    assert.equal(p.run_id, "t-1:release-check");
    assert.equal(p.fp, "");
    const outcome = h.fake.ledgerEvents.find((e) => e.kind === "turn_outcome" && e.turn_id === "t-1")!.payload as TurnOutcomePayload;
    assert.deepEqual(outcome.skills_used, ["release-check"]);
    assert.equal(p.ms, outcome.ms);
    // one ledger call holds both records, and it left after turn_end (never awaited by the reply)
    assert.ok(h.batches.some((b) => b.includes("turn_outcome") && b.includes("skill_run")), `same append: ${JSON.stringify(h.batches)}`);
    const endIdx = h.sent.indexOf("turn_end:t-1");
    assert.ok(endIdx >= 0 && h.sent.indexOf("skill_run:t-1") > endIdx, `skill_run after turn_end: ${h.sent.join(", ")}`);
    console.log(`MEMEVAL c13b_text_skill_runs=${runs().length} c13b_model=${p.model}`);
  });

  test("after a fallback the tools and the text skill run carry the model that answered", async () => {
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    let modelSeenByTools: unknown;
    h.fake.enqueueStep({ type: "http_error", status: 404, body: { type: "error", error: { type: "not_found_error", message: "model: claude-test not found" } } });
    h.fake.enqueueStep(() => {
      modelSeenByTools = { ...h.toolCtxOf("s-fb")! }.model;
      return { type: "anthropic_tool_calls", calls: [{ id: "tc-sv", name: "skill_view", input: { name: "release-check" } }] };
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["Done."] });
    const res = await h.auxBus.call<{ stop_reason: string }>("turn.run", { session_id: "s-fb", turn_id: "t-fb", text: "check the release before we ship it" });
    assert.equal(res.stop_reason, "end");
    assert.equal(modelSeenByTools, "claude-fallback");
    await waitFor(() => h.fake.ledgerEvents.some((e) => e.kind === "skill_run"));
    const p = h.fake.ledgerEvents.find((e) => e.kind === "skill_run")!.payload as SkillRunPayload;
    assert.equal(p.model, "claude-fallback");
  });
});
