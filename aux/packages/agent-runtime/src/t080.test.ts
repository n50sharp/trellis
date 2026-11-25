// Card t_80b47a4a (e2e009 S5 prerequisites): mission_finding on a mission task turn (turn.run `mission`, ids from the node,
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
  const workspace = mkdtempSync(join(tmpdir(), "trellis-t080-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-t080-home-"));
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

describe("mission turn tools and steer", () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
  });
  const start = async () => {
    const h = await harness();
    cleanups.push(h.cleanup);
    return h;
  };

  test("a mission task turn can call mission_finding; the event carries the task's mission_id and task_id", async () => {
    const h = await start();
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-f", name: "mission_finding", input: { text: "price dropped to 9", matched_interest: "price" } }],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"] });
    const out = await h.turn("s-m", "t-1", "watch the price", { mission: { mission_id: "m-1", task_id: "task-1" } });
    assert.equal(out.stop_reason, "end");
    const tools = (h.fake.upstreamRequests[0]!.parsedBody!.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(tools.includes("mission_finding"), `tools: ${tools.join(",")}`);
    const ev = h.fake.ledgerEvents.find((e) => e.kind === "mission_finding");
    assert.ok(ev, "a mission_finding event was appended");
    const p = ev.payload as Record<string, unknown>;
    assert.equal(p.mission_id, "m-1");
    assert.equal(p.task_id, "task-1");
    assert.equal(p.text, "price dropped to 9");
    assert.equal(p.matched_interest, "price");
    assert.match(String(p.finding_id), /^f-/);
  });

  test("mission_finding evidence: page_text from the task's pane is stored as a blob and linked by sha256: ref", async () => {
    const snaps: string[] = [];
    const paneHost = {
      open: async () => ({ pane: {} }),
      snapshot: async (pane_id: string) => (snaps.push(pane_id), { text: "Prices: 9 (was 12)", url: "http://app.test/" }),
      act: async () => ({}),
      yieldLease: async () => ({}),
      list: () => [],
    };
    const h = await harness(profile(), paneHost);
    cleanups.push(h.cleanup);
    const puts: Array<Record<string, unknown>> = [];
    h.fake.setRpcHandler((method, params) => {
      if (method !== "blob.put") return RPC_UNHANDLED;
      puts.push(params);
      return { sha256: "a".repeat(64) };
    });
    h.fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-e", name: "mission_finding", input: { text: "price dropped", evidence: ["page_text"], matched_interest: "price" } }],
    });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["done"] });
    const out = await h.turn("s-e", "t-1", "watch the price", { mission: { mission_id: "m-1", task_id: "task-1", pane_id: "p-1" } });
    assert.equal(out.stop_reason, "end");
    assert.deepEqual(snaps, ["p-1"]);
    assert.equal(puts.length, 1);
    assert.equal(Buffer.from(String(puts[0]!.data), "base64").toString("utf8"), "Prices: 9 (was 12)");
    const ev = h.fake.ledgerEvents.find((e) => e.kind === "mission_finding");
    assert.ok(ev, "a mission_finding event was appended");
    assert.deepEqual((ev.payload as Record<string, unknown>).evidence_refs, [`sha256:${"a".repeat(64)}`]);
  });

  test("a turn without a mission does not offer mission_finding", async () => {
    const h = await start();
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["hi"] });
    await h.turn("s-n", "t-1", "hello");
    const tools = (h.fake.upstreamRequests[0]!.parsedBody!.tools as Array<{ name: string }>).map((t) => t.name);
    assert.ok(!tools.includes("mission_finding"));
  });

  test("turn.steer for a running turn reaches its next model call as a user message and is ledgered as steer", async () => {
    const h = await start();
    h.fake.enqueueStep({ type: "anthropic_tool_calls", delayMs: 400, calls: [{ id: "tc-1", name: "list_dir", input: { path: h.workspace } }] });
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    const run = h.turn("s-s", "t-1", "go");
    while (h.fake.upstreamRequests.length < 1) await new Promise((r) => setTimeout(r, 10));
    const ack = await h.auxBus.call<{ queued: string }>("turn.steer", { session_id: "s-s", text: "use the blue one", by: "owner" });
    assert.equal(ack.queued, "steer");
    // Ledgered on receipt, while the first model call is still running.
    assert.ok(h.fake.ledgerEvents.some((e) => e.kind === "steer"), "steer ledgered on receipt");
    assert.equal((await run).stop_reason, "end");
    assert.equal(h.fake.ledgerEvents.filter((e) => e.kind === "steer").length, 1, "one steer event");
    assert.ok(!userTexts(h, 0).some((t) => t.includes("use the blue one")), "not in the first call");
    assert.ok(userTexts(h, 1).some((t) => t.includes("use the blue one")), `second call saw: ${userTexts(h, 1).join(" | ")}`);
    const st = h.fake.ledgerEvents.find((e) => e.kind === "steer");
    assert.deepEqual({ text: (st?.payload as { text: string }).text, by: (st?.payload as { by: string }).by }, { text: "use the blue one", by: "owner" });
  });

  test("turn.steer with no running turn is kept as a follow_up and rides the next turn", async () => {
    const h = await start();
    const ack = await h.auxBus.call<{ queued: string }>("turn.steer", { session_id: "s-f", text: "also check the footer", by: "owner" });
    assert.equal(ack.queued, "follow_up");
    assert.ok(h.fake.ledgerEvents.some((e) => e.kind === "follow_up"));
    h.fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await h.turn("s-f", "t-1", "next task");
    assert.ok(userTexts(h, 0).some((t) => t.includes("also check the footer") && t.includes("next task")));
  });
});
