// D73 (Kheira v1.0.2): a turn that runs inside an exploring session Kheira started (the explore mark at the start of its text)
// runs by TIME, not by steps: no tool_calls cap, no skill_manage (findings go to Learned skills with app_learn save), and a hard
// stop at the session's limit. Other turns keep the profile caps unchanged. Real runtime, fake core and upstream.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, mock, test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import { exploreMark, parseExploreMark, type AgentProfile, type CatalogModel, type TurnRunResult } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
];

const PROFILE: AgentProfile = {
  persona: "You are a helpful test agent.",
  role: "worker",
  model: "claude-test",
  toolsets: ["files", "skills"],
  caps: { turns: 30, tool_calls: 2, input_tokens: 1_000_000, wall_s: 600 },
};

async function createHarness() {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d73-ws-"));
  const stateDir = mkdtempSync(join(tmpdir(), "trellis-d73-state-"));
  writeFileSync(join(workspace, "f.txt"), "hello", "utf8");
  const fake = await startFakeCoreAndUpstream({ injectedApiKey: "sk-test-secret" });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: PROFILE, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home: stateDir, stateDir, coreEndpoint: fake.coreEndpoint, core, bus, profile: hello.profile, catalog: hello.catalog });
  return {
    fake,
    auxBus,
    stateDir,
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

const reads = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `tc-${i}`, name: "read_file", input: { path: "f.txt", limit: i + 1 } })); // distinct, so the identical-call loop guard stays out

/** The model asks for `n` file reads, one per model call, then answers. */
async function readTurn(text: string, n: number): Promise<TurnRunResult & { ran: number }> {
  const h = await createHarness();
  cleanups.push(() => h.cleanup());
  for (const c of reads(n)) h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ ...c }] });
  h.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"] });
  const res = (await h.auxBus.call("turn.run", { session_id: "s-1", turn_id: "t-1", text })) as TurnRunResult;
  const ran = h.fake.ledgerEvents.filter((e) => e.kind === "tool_result" && (e.payload as { ok?: boolean }).ok !== false).length;
  return { ...res, ran };
}

describe("D73: a turn inside an exploring session runs by time, not by steps", () => {
  test("the mark round trips and an ordinary text has none", () => {
    const m = exploreMark("s-9", 1_900_000_000_000);
    assert.deepEqual(parseExploreMark(`${m}\nKeep exploring`), { id: "s-9", until: 1_900_000_000_000 });
    assert.equal(parseExploreMark("explore this app"), undefined);
    assert.equal(parseExploreMark(undefined), undefined);
  });

  test("without the mark the profile's tool_calls cap (2) still ends the turn", async () => {
    // R125: this is an owner chat turn, so it may use 3x the cap (6 steps) before it stops.
    const res = await readTurn("read it a few times", 8);
    assert.equal(res.stop_reason, "tool_cap");
    assert.equal(res.ran, 6);
  });

  test("with the mark, the same 5 tool calls are NOT stopped by the cap", async () => {
    const res = await readTurn(`${exploreMark("s-1", Date.now() + 600_000)}\nexplore`, 5);
    assert.equal(res.stop_reason, "end");
  });

  test("with the mark, a tool call after the session's time limit is refused and ends the turn", async () => {
    const res = await readTurn(`${exploreMark("s-1", Date.now() - 1000)}\nexplore`, 5);
    assert.equal(res.stop_reason, "wall_cap");
  });

  test("with the mark, skill_manage is refused with 'save it with app_learn save'; without it the skill is written", async () => {
    const create = { action: "create", name: "page-map", content: "---\nname: page-map\ndescription: A page map.\n---\n\nStep 1.\n" };
    const h = await createHarness();
    cleanups.push(() => h.cleanup());
    h.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-sm", name: "skill_manage", input: create }] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.auxBus.call("turn.run", { session_id: "s-2", turn_id: "t-1", text: `${exploreMark("s-1", Date.now() + 600_000)}\nexplore` });
    const second = JSON.stringify(h.fake.upstreamRequests[1]!.parsedBody!.messages);
    assert.match(second, /app_learn save/);
    assert.match(second, /Learned skills/);
    assert.equal(existsSync(join(h.stateDir, "skills", "page-map")), false);

    await h.cleanup();
    cleanups.pop();
    const g = await createHarness();
    cleanups.push(() => g.cleanup());
    g.fake.enqueueStep({ type: "anthropic_tool_calls", calls: [{ id: "tc-sm", name: "skill_manage", input: create }] });
    g.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await g.auxBus.call("turn.run", { session_id: "s-3", turn_id: "t-1", text: "make a skill" });
    assert.doesNotMatch(JSON.stringify(g.fake.upstreamRequests[1]!.parsedBody!.messages), /app_learn save/);
  });
});
