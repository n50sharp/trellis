// R123 (chat commands /steer and /btw at the runtime): turn.steer reaches the running turn; turn.btw is a side answer.
// (harness copied from r123.test.ts) Card t_80b47a4a (e2e009 S5 prerequisites): mission_finding on a mission task turn (turn.run `mission`, ids from the node,
// not the model) and turn.steer (owner text reaches the next model call of the running turn; with no turn running it is
// a follow_up for the next turn). Real runtime, fake core and scripted upstream at the process edge.
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { RPC_UNHANDLED, startFakeCoreAndUpstream } from "./test-harness.ts";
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
];

function profile(extra: Record<string, unknown> = {}): AgentProfile {
  return {
    persona: "You are a helpful test agent.",
    role: "worker",
    model: "claude-test",
    toolsets: ["files", "terminal", "planning"],
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
    ...extra,
  } as AgentProfile;
}

async function harness(p: AgentProfile = profile(), paneHost?: unknown) {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-r123-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-r123-home-"));
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile: p, catalog: CATALOG }));
  const hello = await bus.request<{ profile: AgentProfile; catalog: CatalogModel[] }>("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({
    agentId: "test-agent",
    workspace,
    home,
    coreEndpoint: fake.coreEndpoint,
    core,
    bus,
    profile: hello.profile,
    catalog: hello.catalog,
    retryBackoffsMs: [10, 20, 40],
    ...(paneHost ? { paneHost: paneHost as never } : {}),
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
  const turn = (session_id: string, turn_id: string, text: string, extra: Record<string, unknown> = {}) =>
    auxBus.call<{ stop_reason: string }>("turn.run", { session_id, turn_id, text, ...extra });
  return { workspace, fake, auxBus, cleanup, turn };
}
type Harness = Awaited<ReturnType<typeof harness>>;
function userTexts(h: Harness, reqIndex: number): string[] {
  const msgs = h.fake.upstreamRequests[reqIndex]!.parsedBody!.messages as Array<{ role: string; content: unknown }>;
  const out: string[] = [];
  for (const m of msgs) {
    if (m.role !== "user") continue;
    if (typeof m.content === "string") out.push(m.content);
    else if (Array.isArray(m.content)) for (const b of m.content as Array<{ type: string; text?: string }>) if (b.type === "text" && b.text) out.push(b.text);
  }
  return out;
}


describe("R123 steer and btw", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });
  const start = async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    return h;
  };
  const waitReq = async (h: Harness, n: number) => {
    while (h.fake.upstreamRequests.length < n) await new Promise((r) => setTimeout(r, 10));
  };
  const allText = (h: Harness, i: number) => JSON.stringify(h.fake.upstreamRequests[i]!.parsedBody!.messages);

  test("(a) /steer during a running turn reaches that turn's next model call", async () => {
    const h = await start();
    h.fake.enqueueStep({ type: "anthropic_tool_calls", delayMs: 400, calls: [{ id: "tc-1", name: "list_dir", input: { path: h.workspace } }] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    const run = h.turn("s-a", "t-1", "go");
    await waitReq(h, 1);
    const ack = await h.auxBus.call<{ queued: string }>("turn.steer", { session_id: "s-a", text: "use the blue one", by: "owner" });
    assert.equal(ack.queued, "steer");
    assert.equal((await run).stop_reason, "end");
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "steer").length, 1);
    assert.ok(!userTexts(h, 0).some((t) => t.includes("use the blue one")), "not in the first call");
    assert.ok(userTexts(h, 1).some((t) => t.includes("use the blue one")), `second call saw: ${userTexts(h, 1).join(" | ")}`);
  });

  test("(b) turn.btw while a turn runs answers aside and the running task never sees it", async () => {
    const h = await start();
    h.fake.enqueueStep({ type: "anthropic_tool_calls", delayMs: 700, calls: [{ id: "tc-1", name: "list_dir", input: { path: h.workspace } }] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["the blue answer"] }); // the btw call (second request)
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["all done"] });
    const run = h.turn("s-b", "t-1", "build the quarterly report");
    await waitReq(h, 1);
    const out = await h.auxBus.call<{ ok: boolean; text: string }>("turn.btw", { session_id: "s-b", text: "which colour zebra?" });
    assert.equal(out.ok, true);
    assert.equal(out.text, "the blue answer");
    const btwReq = allText(h, 1);
    assert.ok(btwReq.includes("which colour zebra?"), "btw request holds the question");
    assert.ok(btwReq.includes("build the quarterly report"), "btw request holds the chat so far");
    assert.equal((await run).stop_reason, "end");
    assert.equal(h.fake.upstreamRequests.length, 3);
    const later = allText(h, 2);
    assert.ok(!later.includes("which colour zebra?"), "main later call has no btw question");
    assert.ok(!later.includes("the blue answer"), "main later call has no btw answer");
    for (const e of h.fake.ledgerEvents) {
      if (e.kind === "assistant_msg" || e.kind === "user_msg" || e.kind === "steer") {
        const s = JSON.stringify(e.payload);
        assert.ok(!s.includes("zebra") && !s.includes("the blue answer"), `${e.kind} carries btw text`);
      }
    }
    const usage = h.fake.ledgerEvents.filter((e) => e.kind === "usage" && (e.payload as { lane?: string }).lane === "btw");
    assert.equal(usage.length, 1, "one usage event with lane btw");
  });

  test("(c) turn.btw with empty text is rejected", async () => {
    const h = await start();
    await assert.rejects(h.auxBus.call("turn.btw", { session_id: "s-c", text: "   " }), (e: unknown) => /E_BAD_REQUEST|requires/.test(JSON.stringify(e) + String((e as Error)?.message)));
    await assert.rejects(h.auxBus.call("turn.btw", { session_id: "s-c" }));
  });

  test("(d) turn.btw with no turn running answers and leaves nothing in history", async () => {
    const h = await start();
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["side reply xyz"] });
    const out = await h.auxBus.call<{ ok: boolean; text: string }>("turn.btw", { session_id: "s-d", text: "quokka question?" });
    assert.equal(out.text, "side reply xyz");
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["fine"] });
    assert.equal((await h.turn("s-d", "t-1", "next task")).stop_reason, "end");
    const next = allText(h, 1);
    assert.ok(next.includes("next task"));
    assert.ok(!next.includes("quokka") && !next.includes("side reply xyz"));
  });
});
