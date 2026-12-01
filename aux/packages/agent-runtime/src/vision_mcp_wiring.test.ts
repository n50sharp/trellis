// R24 C1 rework: a real AgentRuntime offers vision_analyze and the mcp__<server>__<tool> tools to the model.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { CoreClient } from "@trellis/aux-sdk";
import { connectBus } from "./bus.ts";
import { AgentRuntime } from "./loop.ts";
import { NO_VISION_FIRST_MESSAGE } from "../../tools/src/vision.ts";
import { startFakeCoreAndUpstream } from "./test-harness.ts";
import type { AgentProfile, CatalogModel } from "./types.ts";

const CATALOG: CatalogModel[] = [
  { id: "claude-test", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools", "image"] },
];

const SERVER = `
const rl = require("node:readline").createInterface({ input: process.stdin });
const send = (o) => process.stdout.write(JSON.stringify(o) + "\\n");
rl.on("line", (l) => { const m = JSON.parse(l);
  if (m.method === "initialize") send({ jsonrpc: "2.0", id: m.id, result: { protocolVersion: "2025-03-26", capabilities: {} } });
  else if (m.method === "tools/list") send({ jsonrpc: "2.0", id: m.id, result: { tools: [{ name: "hello", description: "Say hello", inputSchema: { type: "object", properties: { who: { type: "string" } } } }] } });
});`;

test("a real agent is offered vision_analyze and the MCP server's tools", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-c1-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-c1-home-"));
  const script = join(workspace, "srv.cjs");
  writeFileSync(script, SERVER);
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "claude-test",
    toolsets: ["vision", "mcp"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
    mcp_servers: [{ name: "demo", command: process.execPath, args: [script] }, { name: "dead", command: join(workspace, "missing") }],
  };
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("test-agent", "launch-1"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "test-agent", launch_id: "launch-1", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "test-agent", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    await (runtime as unknown as { mcp: { ready: Promise<unknown> } }).mcp.ready;
    fake.enqueueStep({ type: "anthropic_text", chunks: ["ok"] });
    await auxBus.call("turn.run", { session_id: "s1", turn_id: "t1", text: "hi" });
    const tools = ((fake.upstreamRequests[0]!.parsedBody!.tools as { name: string }[]) ?? []).map((t) => t.name);
    assert.ok(tools.includes("vision_analyze"), tools.join());
    assert.ok(tools.includes("mcp__demo__hello"), tools.join());
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});

// D16: assist-like profile with "vision" and no "web" still gets ToolContext.fetch (purpose "tool")
// so vision_analyze can fetch an https image through core egress without exposing web_fetch/web_search.
const PNG_1X1 = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

test("D16: AgentRuntime with vision and no web binds ctx.fetch for https vision_analyze", async () => {
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d16-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-d16-home-"));
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "claude-test",
    toolsets: ["memory", "history", "pane", "skills", "notes", "vision"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  fake.setWebHandler((reqPath) => {
    assert.equal(reqPath, "/cat.png");
    return { status: 200, headers: { "content-type": "image/png" }, body: PNG_1X1 as unknown as string };
  });
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "launch-d16"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: CATALOG }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "launch-d16", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: CATALOG, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-d16", name: "vision_analyze", input: { image: "https://images.example.test/cat.png", question: "what animal?" } }],
    });
    fake.enqueueStep({ type: "http_error", status: 200, body: JSON.stringify({ content: [{ type: "text", text: "a small cat" }] }) });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["It is a small cat."] });

    await auxBus.call("turn.run", { session_id: "s-d16", turn_id: "t-d16", text: "describe the image" });

    const tools = ((fake.upstreamRequests[0]!.parsedBody!.tools as { name: string }[]) ?? []).map((t) => t.name);
    assert.ok(tools.includes("vision_analyze"), tools.join());
    assert.ok(!tools.includes("web_fetch"), "assist-like profile must not get web_fetch");
    assert.ok(!tools.includes("web_search"), "assist-like profile must not get web_search");

    const imgEgress = fake.egressRequests.find((r) => r.url === "/egress/web/cat.png");
    assert.ok(imgEgress, `expected /egress/web/cat.png in ${JSON.stringify(fake.egressRequests.map((r) => r.url))}`);
    assert.equal(imgEgress.purpose, "tool");
    assert.equal(imgEgress.headers["x-trellis-target"], "https://images.example.test/cat.png");

    const visionReq = fake.upstreamRequests[1]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; source?: { media_type?: string; data?: string } }> }> } | undefined;
    const imgBlock = visionReq?.messages?.[0]?.content?.find((b) => b.type === "image");
    assert.ok(imgBlock, "vision_analyze must send fetched image to the vision model");
    assert.equal(imgBlock.source?.media_type, "image/png");
    assert.equal(imgBlock.source?.data, PNG_1X1.toString("base64"));

    const toolResultTurn = fake.upstreamRequests[2]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; is_error?: boolean; content?: string }> }> } | undefined;
    const tr = toolResultTurn?.messages?.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
    assert.ok(tr, "expected tool_result in follow-up turn");
    assert.notEqual(tr.is_error, true, `unexpected tool_result error: ${tr.content}`);
    assert.match(String(tr.content), /a small cat/);
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});

test("D25: AgentRuntime vision_analyze without an image-capable model answers one plain line", async () => {
  const textCatalog: CatalogModel[] = [
    { id: "text-only", provider: "anthropic", api: "anthropic-messages", egress_profile: "anthropic", context_window: 200_000, max_output: 4096, cost: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 }, capabilities: ["tools"] },
  ];
  const workspace = mkdtempSync(join(tmpdir(), "trellis-d25-ws-"));
  const home = mkdtempSync(join(tmpdir(), "trellis-d25-home-"));
  const profile: AgentProfile = {
    persona: "p",
    role: "worker",
    model: "text-only",
    toolsets: ["vision"],
    learning: { review: false },
    caps: { turns: 20, tool_calls: 40, input_tokens: 5_000_000, wall_s: 60 },
  };
  const fake = await startFakeCoreAndUpstream();
  const core = new CoreClient({ endpoint: fake.coreEndpoint });
  await core.hello();
  const [auxBus, bus] = await Promise.all([fake.attachBus("overlord-assist", "launch-d25"), connectBus(fake.coreEndpoint)]);
  auxBus.onHello(() => ({ profile, catalog: textCatalog }));
  await bus.request("bus.hello", { agent: "overlord-assist", launch_id: "launch-d25", version: "0.0.0" });
  const runtime = new AgentRuntime({ agentId: "overlord-assist", workspace, home, coreEndpoint: fake.coreEndpoint, core, bus, profile, catalog: textCatalog, retryBackoffsMs: [10] });
  try {
    fake.enqueueStep({
      type: "anthropic_tool_calls",
      calls: [{ id: "tc-d25", name: "vision_analyze", input: { image: "https://images.example.test/cat.png", question: "what animal?" } }],
    });
    fake.enqueueStep({ type: "anthropic_text", chunks: ["No image model is configured."] });

    await auxBus.call("turn.run", { session_id: "s-d25", turn_id: "t-d25", text: "describe the image" });

    const toolResultTurn = fake.upstreamRequests[1]?.parsedBody as { messages?: Array<{ content?: Array<{ type?: string; is_error?: boolean; content?: string }> }> } | undefined;
    const tr = toolResultTurn?.messages?.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).find((b) => b.type === "tool_result");
    assert.ok(tr, "expected tool_result in follow-up turn");
    assert.notEqual(tr.is_error, true);
    // R87: the first answer in a turn is the clear, final one.
    assert.equal(String(tr.content), NO_VISION_FIRST_MESSAGE);
  } finally {
    await runtime.close();
    bus.close();
    auxBus.close();
    await core.close();
    await fake.close();
    for (const d of [workspace, home]) rmSync(d, { recursive: true, force: true });
  }
});
